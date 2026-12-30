import type { CoachResponse, ConfidenceLevel, TleRisk } from './aiCoach.ts';
import type { MethodSignature } from './codeStyle.ts';
import {
  type PythonExecRunner,
  runGeneratorInWorker,
  runValidatorInWorker,
  validateLeetCodeDriverInput,
} from './testPlanner.ts';
import type { RunResult, SizeParamSpec, SupportedLanguage, TestPlan } from './types.ts';

export interface TimingSample {
  n: number;
  durationMs: number;
}

export interface TimingPoint {
  n: number;
  durationMs: number;
  runs: number;
}

export type GrowthModelId = 'O(n)' | 'O(n log n)' | 'O(n^2)' | 'O(n^3)' | 'O(2^n)';

export interface GrowthModelFit {
  id: GrowthModelId;
  baselineMs: number;
  slope: number;
  rSquared: number;
  signalNrmse: number;
  fitsData: boolean;
  /** Predicted runtime in ms at sizeParam.max (null if overflows / unrealistic / does not fit). */
  predictedMaxMs: number | null;
  /** Normalized root-mean-square error against signal above baseline. */
  normalizedError: number;
}

export interface UnifiedTleAnalysis {
  points: TimingPoint[];
  maxN: number;
  timeLimitSec: number;
  bestFitModel: GrowthModelId | null;
  empiricalFitLabel: string;
  modelFits: GrowthModelFit[];
  extrapolatedMaxMs: number | null;
  extrapolatedRangeMs: [number, number] | null;
  empiricalRisk: TleRisk;
  empiricalConfidence: ConfidenceLevel;
  aiRisk: TleRisk;
  aiConfidence: ConfidenceLevel | '';
  finalVerdict: TleRisk;
  finalConfidence: ConfidenceLevel;
  measuredMaxTimeout: boolean;
  signalsDisagree: boolean;
  disagreementReason: string | null;
  cannotSeparateReason: string | null;
  multipleSizeVariables: string[];
  speedOnly: boolean;
  summary: string;
}

export interface OutputDiffSummary {
  hasDifference: boolean;
  summary: string;
  firstDiffLineIndex: number | null;
  expectedLine: string;
  actualLine: string;
}

/**
 * Pick initial doubling sizes inside [min, max] when static batch sizes are needed
 * (e.g. single-batch server execution within Judge0 budget).
 */
export function buildDoublingBenchmarkSizes(
  sizeParam: SizeParamSpec | null
): number[] {
  if (!sizeParam) return [];
  const minN = Math.max(1, sizeParam.min);
  const maxN = Math.max(minN, sizeParam.max);

  if (maxN <= 32) {
    const raw = [
      minN,
      Math.max(minN, Math.round(maxN * 0.25)),
      Math.max(minN, Math.round(maxN * 0.5)),
      maxN,
    ];
    return [...new Set(raw)].sort((a, b) => a - b);
  }

  // Span broadly up to 12,800 so compiled programs rise above startup overhead too.
  const cap = Math.min(maxN, 12_800);
  const candidates = [200, 800, 3200, 12_800]
    .map((s) => Math.max(minN, Math.min(cap, s)))
    .filter((s, idx, arr) => arr.indexOf(s) === idx && s <= cap);

  if (candidates.length >= 3) {
    return candidates;
  }

  const fallback = [
    minN,
    Math.max(minN, Math.round(cap * 0.25)),
    Math.max(minN, Math.round(cap * 0.5)),
    cap,
  ];
  return [...new Set(fallback)].sort((a, b) => a - b);
}

/**
 * Build adaptive candidate sizes growing by ~2x until constrained by maxN.
 */
export function buildAdaptiveDoublingSequence(
  sizeParam: SizeParamSpec | null
): number[] {
  if (!sizeParam) return [];
  const minN = Math.max(1, sizeParam.min);
  const maxN = Math.max(minN, sizeParam.max);

  if (maxN <= 32) {
    return buildDoublingBenchmarkSizes(sizeParam);
  }

  const seq: number[] = [];
  let cur = Math.max(minN, Math.min(maxN, 200));
  const hardCap = Math.min(maxN, 102_400);
  while (cur <= hardCap) {
    if (seq[seq.length - 1] !== cur) {
      seq.push(cur);
    }
    if (cur >= hardCap) break;
    cur = Math.min(hardCap, cur * 2);
  }
  return seq;
}

/**
 * Adaptively run repeated doubling-size benchmarks in Python/Pyodide, growing
 * input size until signal rises cleanly above startup overhead or a time budget
 * is reached.
 */
export async function measureAdaptiveDoublingTimings(params: {
  runner: PythonExecRunner;
  plan: TestPlan;
  executableCode: string;
  timeLimitSec: number;
  signal?: AbortSignal;
  totalBudgetMs?: number;
  targetSignalMs?: number;
  strictLeetCodeSignature?: MethodSignature | null;
  onSample?: (samples: TimingSample[]) => void;
}): Promise<{
  samples: TimingSample[];
  stoppedEarlyReason: string | null;
  timedOut: boolean;
  cancelled: boolean;
}> {
  const {
    runner,
    plan,
    executableCode,
    timeLimitSec,
    signal,
    totalBudgetMs = 2400,
    targetSignalMs = 120,
    strictLeetCodeSignature = null,
    onSample,
  } = params;

  const sizes = buildAdaptiveDoublingSequence(plan.sizeParam);
  const samples: TimingSample[] = [];
  const perRunTimeoutMs = Math.min(1200, Math.max(400, Math.round(timeLimitSec * 1000)));

  let cumulativeExecMs = 0;
  let baselineMedianMs: number | null = null;
  let distinctSizesRun = 0;

  for (const sz of sizes) {
    if (signal?.aborted) {
      return { samples, stoppedEarlyReason: 'Cancelled', timedOut: false, cancelled: true };
    }

    const sizeMedians: number[] = [];
    for (let rep = 0; rep < 2; rep++) {
      if (signal?.aborted) {
        return { samples, stoppedEarlyReason: 'Cancelled', timedOut: false, cancelled: true };
      }
      const gen = await runGeneratorInWorker(
        runner,
        plan.generatorCode,
        700 + sz * 10 + rep,
        sz,
        'random',
        signal
      );
      if (gen.cancelled) {
        return { samples, stoppedEarlyReason: 'Cancelled', timedOut: false, cancelled: true };
      }
      if (gen.error || gen.inputText === null || gen.inputText.length > 2_400_000) {
        continue;
      }
      if (
        strictLeetCodeSignature &&
        !validateLeetCodeDriverInput(gen.inputText, strictLeetCodeSignature).valid
      ) {
        continue;
      }
      const val = await runValidatorInWorker(
        runner,
        plan.validatorCode,
        gen.inputText,
        signal
      );
      if (val.cancelled) {
        return { samples, stoppedEarlyReason: 'Cancelled', timedOut: false, cancelled: true };
      }
      if (val.error || !val.valid) {
        continue;
      }

      const res = await runner.run(executableCode, gen.inputText, perRunTimeoutMs, signal);
      if (res.cancelled) {
        return { samples, stoppedEarlyReason: 'Cancelled', timedOut: false, cancelled: true };
      }

      cumulativeExecMs += res.durationMs;
      samples.push({ n: sz, durationMs: res.durationMs });
      sizeMedians.push(res.durationMs);
      onSample?.([...samples]);

      if (res.timedOut) {
        return {
          samples,
          stoppedEarlyReason: `Timed out at benchmark size ${sz}.`,
          timedOut: true,
          cancelled: false,
        };
      }
      if (res.error) {
        return {
          samples,
          stoppedEarlyReason: `Runtime error at benchmark size ${sz}: ${res.error}`,
          timedOut: false,
          cancelled: false,
        };
      }
      if (cumulativeExecMs >= totalBudgetMs) {
        break;
      }
    }

    if (sizeMedians.length > 0) {
      distinctSizesRun++;
      const med =
        sizeMedians.reduce((a, b) => a + b, 0) / sizeMedians.length;
      if (baselineMedianMs === null) {
        baselineMedianMs = med;
      }
      const signalAboveBaseline = Math.max(0, med - baselineMedianMs);

      if (cumulativeExecMs >= totalBudgetMs) {
        return {
          samples,
          stoppedEarlyReason: null,
          timedOut: false,
          cancelled: false,
        };
      }

      if (
        distinctSizesRun >= 4 &&
        (signalAboveBaseline >= targetSignalMs || med >= 220)
      ) {
        return {
          samples,
          stoppedEarlyReason: null,
          timedOut: false,
          cancelled: false,
        };
      }
    }
  }

  return { samples, stoppedEarlyReason: null, timedOut: false, cancelled: false };
}

/**
 * Collapse repeated timings per n into median points sorted by n.
 */
export function aggregateMedianTimings(samples: TimingSample[]): TimingPoint[] {
  const byN = new Map<number, number[]>();
  for (const s of samples) {
    if (!Number.isFinite(s.n) || !Number.isFinite(s.durationMs) || s.n <= 0) continue;
    const list = byN.get(s.n) ?? [];
    list.push(Math.max(0, s.durationMs));
    byN.set(s.n, list);
  }

  const points: TimingPoint[] = [];
  for (const [n, durations] of [...byN.entries()].sort((a, b) => a[0] - b[0])) {
    const sorted = [...durations].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    const median =
      sorted.length % 2 === 1
        ? sorted[mid]
        : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
    points.push({ n, durationMs: median, runs: sorted.length });
  }
  return points;
}

/**
 * Detect whether the constraints mention multiple independent size variables
 * (such as n and m, rows and cols, V and E).
 */
export function detectMultipleSizeVariables(constraints: string): string[] {
  if (!constraints.trim()) return [];
  const candidates: Array<{ name: string; pattern: RegExp }> = [
    { name: 'n', pattern: /\bn\b/ },
    { name: 'm', pattern: /\bm\b/ },
    { name: 'k', pattern: /\bk\b/ },
    { name: 'q', pattern: /\bq\b/ },
    { name: 'rows', pattern: /\brows?\b/i },
    { name: 'cols', pattern: /\bcols?(?:umns?)?\b/i },
    { name: 'V', pattern: /\b[Vv]\b/ },
    { name: 'E', pattern: /\b[Ee]\b/ },
  ];

  const boundMatches = new Set<string>();
  for (const c of candidates) {
    const boundRegex = new RegExp(
      `(?:<=|<|>=|>|=)\\s*${c.pattern.source}|${c.pattern.source}\\s*(?:<=|<|>=|>|,)`,
      c.pattern.flags
    );
    if (boundRegex.test(constraints)) {
      boundMatches.add(c.name);
    }
  }
  return boundMatches.size >= 2 ? [...boundMatches] : [];
}

function evalBasis(model: GrowthModelId, n: number): number | null {
  const safeN = Math.max(1, n);
  switch (model) {
    case 'O(n)':
      return safeN;
    case 'O(n log n)':
      return safeN * Math.max(1, Math.log2(safeN));
    case 'O(n^2)':
      return safeN * safeN;
    case 'O(n^3)':
      return safeN * safeN * safeN;
    case 'O(2^n)':
      if (safeN > 40) return null;
      return Math.pow(2, safeN);
  }
}

const MIN_SIGNAL_SPREAD_MS = 20;
const HIGH_CONFIDENCE_SIGNAL_MS = 60;

function fitSingleModel(
  model: GrowthModelId,
  points: TimingPoint[],
  maxN: number
): GrowthModelFit | null {
  if (points.length < 3) return null;

  const xs: number[] = [];
  const ys: number[] = [];
  for (const p of points) {
    const b = evalBasis(model, p.n);
    if (b === null || !Number.isFinite(b)) return null;
    xs.push(b);
    ys.push(p.durationMs);
  }

  const k = points.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / k;
  const meanY = ys.reduce((a, b) => a + b, 0) / k;

  let cov = 0;
  let varX = 0;
  let sst = 0;
  for (let i = 0; i < k; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    cov += dx * dy;
    varX += dx * dx;
    sst += dy * dy;
  }

  // Two-parameter OLS T(n) = baseline + slope * f(n), clamped to non-negative overhead and slope
  let slope = varX > 0 ? Math.max(0, cov / varX) : 0;
  let baselineMs = meanY - slope * meanX;
  if (baselineMs < 0) {
    baselineMs = 0;
    let xx = 0;
    let xy = 0;
    for (let i = 0; i < k; i++) {
      xx += xs[i] * xs[i];
      xy += xs[i] * ys[i];
    }
    slope = xx > 0 ? Math.max(0, xy / xx) : 0;
  }

  let sse = 0;
  for (let i = 0; i < k; i++) {
    const pred = baselineMs + slope * xs[i];
    const diff = pred - ys[i];
    sse += diff * diff;
  }

  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);
  const spreadMs = maxY - minY;
  const rmse = Math.sqrt(sse / k);
  const signalNrmse = spreadMs > 0 ? rmse / spreadMs : 1;
  const rSquared = sst > 0 ? Math.max(0, 1 - sse / sst) : 0;

  const maxBasis = evalBasis(model, maxN);
  const rawPredMax =
    maxBasis === null
      ? model === 'O(2^n)' && slope > 0
        ? Number.POSITIVE_INFINITY
        : null
      : Math.round(baselineMs + slope * maxBasis);

  const finitePred =
    rawPredMax !== null && Number.isFinite(rawPredMax) ? rawPredMax : null;

  const fitsData =
    spreadMs >= MIN_SIGNAL_SPREAD_MS &&
    slope > 0 &&
    rSquared >= 0.96 &&
    signalNrmse <= 0.03 &&
    (finitePred !== null || model === 'O(2^n)');

  return {
    id: model,
    baselineMs: Math.round(baselineMs * 10) / 10,
    slope,
    rSquared: Math.round(rSquared * 1000) / 1000,
    signalNrmse: Math.round(signalNrmse * 1000) / 1000,
    fitsData,
    predictedMaxMs: fitsData ? finitePred : null,
    normalizedError: Math.round(signalNrmse * 1000) / 1000,
  };
}

/**
 * Estimate TLE risk heuristically from a big-O complexity string and maxN.
 */
export function estimateRiskFromComplexityString(
  complexity: string,
  maxN: number,
  timeLimitSec: number,
  language: SupportedLanguage
): TleRisk {
  const c = complexity.toLowerCase().replace(/\s+/g, '');
  if (!c) return 'unknown';

  const opsBudget =
    (language === 'python' || language === 'javascript' ? 1.2e7 : 6e7) *
    Math.max(0.25, timeLimitSec);

  let estOps: number | null = null;
  if (/2\^n|2\*\*n|exponential|n!/.test(c)) {
    estOps = maxN > 30 ? 1e18 : Math.pow(2, maxN);
  } else if (/n\^3|n³|n\*n\*n/.test(c)) {
    estOps = Math.pow(maxN, 3);
  } else if (/n\^2|n²|n\*n|n\*m/.test(c)) {
    estOps = maxN * maxN;
  } else if (/nlogn|n\*log/.test(c)) {
    estOps = maxN * Math.max(1, Math.log2(Math.max(2, maxN)));
  } else if (/o\(1\)|o\(logn\)|o\(n\)/.test(c)) {
    estOps = maxN;
  }

  if (estOps === null) return 'unknown';
  if (estOps >= opsBudget * 1.5) return 'likely_tle';
  if (estOps >= opsBudget * 0.25) return 'risky';
  return 'likely_pass';
}

export function computeUnifiedTleAnalysis(params: {
  points: TimingPoint[];
  maxN: number;
  timeLimitSec: number;
  language: SupportedLanguage;
  constraintsText: string;
  measuredMaxStressResult?: RunResult | null;
  suiteTimedOut?: boolean;
  failsCorrectness?: boolean;
  aiAnalysis?: CoachResponse | null;
}): UnifiedTleAnalysis {
  const {
    points,
    maxN,
    timeLimitSec,
    language,
    constraintsText,
    measuredMaxStressResult,
    suiteTimedOut = false,
    failsCorrectness = false,
    aiAnalysis,
  } = params;

  const limitMs = Math.max(250, timeLimitSec * 1000);
  const measuredMaxTimeout =
    Boolean(measuredMaxStressResult?.timedOut) || Boolean(suiteTimedOut);
  const multipleSizeVariables = detectMultipleSizeVariables(constraintsText);

  const models: GrowthModelId[] = ['O(n)', 'O(n log n)', 'O(n^2)', 'O(n^3)', 'O(2^n)'];
  const modelFits: GrowthModelFit[] = [];

  if (points.length >= 3) {
    for (const m of models) {
      const fit = fitSingleModel(m, points, maxN);
      if (fit) modelFits.push(fit);
    }
  }

  const minTime = points.length ? Math.min(...points.map((p) => p.durationMs)) : 0;
  const maxTime = points.length ? Math.max(...points.map((p) => p.durationMs)) : 0;
  const spreadMs = maxTime - minTime;
  const sizeSpread =
    points.length >= 2 ? points[points.length - 1].n / Math.max(1, points[0].n) : 1;

  const validFits = modelFits
    .filter((f) => f.fitsData)
    .sort((a, b) => a.signalNrmse - b.signalNrmse);

  let bestFit: GrowthModelFit | null = null;
  let empiricalFitLabel = 'Uncertain';
  let extrapolatedRangeMs: [number, number] | null = null;
  let cannotSeparateReason: string | null = null;

  if (points.length >= 3 && spreadMs < MIN_SIGNAL_SPREAD_MS) {
    cannotSeparateReason =
      `Timings rose only ${Math.round(spreadMs)} ms above baseline (< ${MIN_SIGNAL_SPREAD_MS} ms), which cannot separate complexity curves from startup overhead.`;
  } else if (validFits.length >= 2) {
    const first = validFits[0];
    const second = validFits[1];
    const errorGap = second.signalNrmse - first.signalNrmse;
    const errorRatio = second.signalNrmse / Math.max(0.005, first.signalNrmse);
    if (errorGap < 0.035 && errorRatio < 1.8) {
      const pairIds = new Set([first.id, second.id]);
      if (pairIds.has('O(n)') && pairIds.has('O(n log n)')) {
        empiricalFitLabel = 'O(n) to O(n log n)';
        if (first.predictedMaxMs !== null && second.predictedMaxMs !== null) {
          extrapolatedRangeMs = [
            Math.min(first.predictedMaxMs, second.predictedMaxMs),
            Math.max(first.predictedMaxMs, second.predictedMaxMs),
          ];
        }
        cannotSeparateReason =
          'Measured timings fall in the O(n) to O(n log n) range and cannot cleanly separate those two.';
      } else {
        cannotSeparateReason = `Measured timings cannot clearly separate ${first.id} from ${second.id}.`;
      }
    } else {
      bestFit = first;
      empiricalFitLabel = first.id;
    }
  } else if (validFits.length === 1) {
    bestFit = validFits[0];
    empiricalFitLabel = validFits[0].id;
  } else if (points.length >= 3 && spreadMs >= MIN_SIGNAL_SPREAD_MS) {
    cannotSeparateReason = 'None of the standard complexity curves fit the measured timings closely.';
  }

  const extrapolatedMaxMs = bestFit?.predictedMaxMs ?? null;

  let empiricalConfidence: ConfidenceLevel = 'low';
  if (
    bestFit !== null &&
    points.length >= 4 &&
    spreadMs >= HIGH_CONFIDENCE_SIGNAL_MS &&
    sizeSpread >= 4 &&
    multipleSizeVariables.length === 0
  ) {
    empiricalConfidence = 'high';
  } else if (
    bestFit !== null &&
    points.length >= 3 &&
    spreadMs >= MIN_SIGNAL_SPREAD_MS &&
    sizeSpread >= 2
  ) {
    empiricalConfidence = 'medium';
  }

  let empiricalRisk: TleRisk = 'unknown';
  if (measuredMaxTimeout) {
    empiricalRisk = 'likely_tle';
    empiricalConfidence = 'high';
  } else if (extrapolatedMaxMs !== null) {
    if (extrapolatedMaxMs >= limitMs * 0.9) empiricalRisk = 'likely_tle';
    else if (extrapolatedMaxMs >= limitMs * 0.45) empiricalRisk = 'risky';
    else empiricalRisk = 'likely_pass';
  } else if (extrapolatedRangeMs !== null) {
    const [loMs, hiMs] = extrapolatedRangeMs;
    if (loMs >= limitMs * 0.9) empiricalRisk = 'likely_tle';
    else if (hiMs < limitMs * 0.45) empiricalRisk = 'likely_pass';
    else empiricalRisk = 'risky';
  } else if (bestFit?.id === 'O(2^n)' && maxN > 30) {
    empiricalRisk = 'likely_tle';
  }

  // Reconcile AI complexity vs empirical risk
  const aiHeuristicRisk = aiAnalysis?.time_complexity
    ? estimateRiskFromComplexityString(
        aiAnalysis.time_complexity,
        maxN,
        timeLimitSec,
        language
      )
    : 'unknown';
  const rawAiRisk =
    aiAnalysis?.tle_risk && aiAnalysis.tle_risk !== 'unknown'
      ? aiAnalysis.tle_risk
      : aiHeuristicRisk;
  const aiRisk: TleRisk =
    aiHeuristicRisk === 'likely_tle' && rawAiRisk === 'likely_pass'
      ? 'likely_tle'
      : rawAiRisk;
  const aiConfidence = aiAnalysis?.confidence || '';

  let signalsDisagree = false;
  let disagreementReason: string | null = null;

  if (measuredMaxTimeout && (aiRisk === 'likely_pass' || aiRisk === 'risky')) {
    signalsDisagree = true;
    disagreementReason = `Measured execution timed out against the ${timeLimitSec}s limit, overriding the ${aiRisk.replace('_', ' ')} static estimate.`;
  } else if (
    measuredMaxStressResult &&
    !measuredMaxStressResult.timedOut &&
    !measuredMaxStressResult.error &&
    aiRisk === 'likely_tle'
  ) {
    signalsDisagree = true;
    disagreementReason = `The code completed within the limit at max size (${measuredMaxStressResult.durationMs} ms), while AI complexity analysis flagged ${aiAnalysis?.time_complexity || 'high complexity'} as likely TLE.`;
  } else if (
    empiricalRisk !== 'unknown' &&
    aiRisk !== 'unknown' &&
    ((empiricalRisk === 'likely_pass' && aiRisk === 'likely_tle') ||
      (empiricalRisk === 'likely_tle' && aiRisk === 'likely_pass'))
  ) {
    signalsDisagree = true;
    disagreementReason = `Measured timings suggest ${empiricalRisk.replace('_', ' ')} (best fit ${bestFit?.id ?? 'uncertain'}), while static analysis (${aiAnalysis?.time_complexity || 'unknown'}) suggests ${aiRisk.replace('_', ' ')}.`;
  }

  let finalVerdict: TleRisk = 'unknown';
  let finalConfidence: ConfidenceLevel = 'low';

  if (measuredMaxTimeout) {
    // Hard rule: a measured timeout beats any estimate.
    finalVerdict = 'likely_tle';
    finalConfidence = 'high';
  } else if (
    measuredMaxStressResult &&
    !measuredMaxStressResult.error &&
    measuredMaxStressResult.durationMs > 0
  ) {
    if (measuredMaxStressResult.durationMs >= limitMs * 0.75 || aiRisk === 'likely_tle') {
      finalVerdict = 'risky';
      finalConfidence = signalsDisagree ? 'low' : 'medium';
    } else {
      finalVerdict = empiricalRisk === 'risky' || aiRisk === 'risky' ? 'risky' : 'likely_pass';
      finalConfidence = signalsDisagree
        ? 'medium'
        : empiricalConfidence === 'high' || aiRisk !== 'unknown'
          ? 'high'
          : 'medium';
    }
  } else if (aiRisk === 'likely_tle' || empiricalRisk === 'likely_tle') {
    finalVerdict = 'likely_tle';
    finalConfidence =
      signalsDisagree
        ? 'low'
        : empiricalRisk === 'likely_tle' && aiRisk === 'likely_tle'
          ? 'high'
          : aiConfidence || empiricalConfidence;
  } else if (aiRisk !== 'unknown' && empiricalRisk !== 'unknown') {
    finalVerdict = aiRisk === 'risky' || empiricalRisk === 'risky' ? 'risky' : 'likely_pass';
    finalConfidence =
      empiricalConfidence === 'high' && aiConfidence === 'high'
        ? 'high'
        : empiricalConfidence === 'medium' || aiConfidence === 'medium' || aiConfidence === 'high'
          ? 'medium'
          : 'low';
  } else if (aiRisk !== 'unknown') {
    finalVerdict = aiRisk;
    // Never upgrade tiny empirical timings to high confidence if AI wasn't high
    finalConfidence = aiConfidence === 'high' ? 'high' : aiConfidence || 'medium';
  } else if (empiricalRisk !== 'unknown') {
    finalVerdict = empiricalRisk;
    finalConfidence = empiricalConfidence;
  }

  const speedNotePrefix = failsCorrectness ? 'Speed only (code fails correctness): ' : '';
  const summary = measuredMaxTimeout
    ? `${speedNotePrefix}Timed out against the ${timeLimitSec}s time limit.`
    : finalVerdict === 'likely_tle'
      ? `${speedNotePrefix}Estimated to exceed the ${timeLimitSec}s time limit at n=${maxN.toLocaleString()}.`
      : finalVerdict === 'risky'
        ? `${speedNotePrefix}Close to the ${timeLimitSec}s time limit at n=${maxN.toLocaleString()}.`
        : finalVerdict === 'likely_pass'
          ? `${speedNotePrefix}Expected to run within the ${timeLimitSec}s time limit at n=${maxN.toLocaleString()}.`
          : `${speedNotePrefix}Not enough timing separation yet to determine time-limit risk confidently.`;

  return {
    points,
    maxN,
    timeLimitSec,
    bestFitModel: bestFit?.id ?? null,
    empiricalFitLabel,
    modelFits,
    extrapolatedMaxMs,
    extrapolatedRangeMs,
    empiricalRisk,
    empiricalConfidence,
    aiRisk,
    aiConfidence,
    finalVerdict,
    finalConfidence,
    measuredMaxTimeout,
    signalsDisagree,
    disagreementReason,
    cannotSeparateReason,
    multipleSizeVariables,
    speedOnly: Boolean(failsCorrectness),
    summary,
  };
}

/**
 * Compute a concise, human-readable line-level difference between expected and actual output.
 */
export function computeOutputDiff(
  expectedRaw: string,
  actualRaw: string
): OutputDiffSummary {
  const expLines = expectedRaw.replace(/\r\n/g, '\n').trimEnd().split('\n');
  const actLines = actualRaw.replace(/\r\n/g, '\n').trimEnd().split('\n');
  const maxLen = Math.max(expLines.length, actLines.length);

  for (let i = 0; i < maxLen; i++) {
    const exp = expLines[i] ?? '';
    const act = actLines[i] ?? '';
    if (exp.trimEnd() !== act.trimEnd()) {
      return {
        hasDifference: true,
        summary: `First difference on line ${i + 1}: expected "${exp || '(missing line)'}", got "${act || '(missing line)'}".`,
        firstDiffLineIndex: i,
        expectedLine: exp,
        actualLine: act,
      };
    }
  }

  return {
    hasDifference: false,
    summary: 'Outputs match line for line.',
    firstDiffLineIndex: null,
    expectedLine: '',
    actualLine: '',
  };
}
