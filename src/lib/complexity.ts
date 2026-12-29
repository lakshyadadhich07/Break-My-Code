import type { CoachResponse, ConfidenceLevel, TleRisk } from './aiCoach.ts';
import type { RunResult, SizeParamSpec, SupportedLanguage } from './types.ts';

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
  /** Predicted runtime in ms at sizeParam.max (null if overflows / unrealistic for large n). */
  predictedMaxMs: number | null;
  /** Normalized root-mean-square error against measured points. */
  normalizedError: number;
}

export interface UnifiedTleAnalysis {
  points: TimingPoint[];
  maxN: number;
  timeLimitSec: number;
  bestFitModel: GrowthModelId | null;
  modelFits: GrowthModelFit[];
  extrapolatedMaxMs: number | null;
  empiricalRisk: TleRisk;
  empiricalConfidence: ConfidenceLevel;
  aiRisk: TleRisk;
  aiConfidence: ConfidenceLevel | '';
  finalVerdict: TleRisk;
  finalConfidence: ConfidenceLevel;
  measuredMaxTimeout: boolean;
  signalsDisagree: boolean;
  disagreementReason: string | null;
  multipleSizeVariables: string[];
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
 * Pick doubling sizes inside [min, max] suitable for empirical complexity probing.
 * Limits sizes for exponential / tiny problems cleanly.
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

  const cap = Math.min(maxN, 1600);
  const candidates = [50, 100, 200, 400, 800, 1600]
    .map((s) => Math.max(minN, Math.min(cap, s)))
    .filter((s, idx, arr) => arr.indexOf(s) === idx && s <= cap);

  if (candidates.length >= 3) {
    return candidates.slice(0, 4);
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

  // Match bound comparisons referencing variables like `1 <= m <= 10^5` or `n, m <=`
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

function fitSingleModel(
  model: GrowthModelId,
  points: TimingPoint[],
  maxN: number
): GrowthModelFit | null {
  const basisVals: number[] = [];
  for (const p of points) {
    const b = evalBasis(model, p.n);
    if (b === null || !Number.isFinite(b)) return null;
    basisVals.push(b);
  }

  // Fit T(n) = baseline + slope * f(n) with baseline = min(observed) >= 0 clamped
  const minObs = Math.min(...points.map((p) => p.durationMs));
  const minBasis = basisVals[0];
  let num = 0;
  let den = 0;
  for (let i = 0; i < points.length; i++) {
    const db = Math.max(0, basisVals[i] - minBasis);
    const dt = Math.max(0, points[i].durationMs - minObs);
    num += db * dt;
    den += db * db;
  }
  const slope = den > 0 ? num / den : 0;

  let sqErr = 0;
  const meanY =
    points.reduce((acc, p) => acc + p.durationMs, 0) / Math.max(1, points.length);
  for (let i = 0; i < points.length; i++) {
    const pred = minObs + slope * Math.max(0, basisVals[i] - minBasis);
    const diff = pred - points[i].durationMs;
    sqErr += diff * diff;
  }
  const rmse = Math.sqrt(sqErr / Math.max(1, points.length));
  const normalizedError = rmse / Math.max(1, meanY);

  const maxBasis = evalBasis(model, maxN);
  const predictedMaxMs =
    maxBasis === null
      ? model === 'O(2^n)' && slope > 0
        ? Number.POSITIVE_INFINITY
        : null
      : Math.round(minObs + slope * Math.max(0, maxBasis - minBasis));

  return {
    id: model,
    predictedMaxMs:
      predictedMaxMs !== null && Number.isFinite(predictedMaxMs) ? predictedMaxMs : null,
    normalizedError,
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
  aiAnalysis?: CoachResponse | null;
}): UnifiedTleAnalysis {
  const {
    points,
    maxN,
    timeLimitSec,
    language,
    constraintsText,
    measuredMaxStressResult,
    aiAnalysis,
  } = params;

  const limitMs = Math.max(250, timeLimitSec * 1000);
  const measuredMaxTimeout = Boolean(measuredMaxStressResult?.timedOut);
  const multipleSizeVariables = detectMultipleSizeVariables(constraintsText);

  const models: GrowthModelId[] = ['O(n)', 'O(n log n)', 'O(n^2)', 'O(n^3)', 'O(2^n)'];
  const modelFits: GrowthModelFit[] = [];

  if (points.length >= 2) {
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

  // Pick lowest normalized error, preferring simpler model if near-tie
  const sortedFits = [...modelFits].sort((a, b) => a.normalizedError - b.normalizedError);
  const bestFit = spreadMs >= 4 && sortedFits.length > 0 ? sortedFits[0] : null;
  const extrapolatedMaxMs = bestFit?.predictedMaxMs ?? null;

  let empiricalConfidence: ConfidenceLevel = 'low';
  if (points.length >= 4 && spreadMs >= 15 && sizeSpread >= 4 && multipleSizeVariables.length === 0) {
    empiricalConfidence = 'high';
  } else if (points.length >= 3 && spreadMs >= 5 && sizeSpread >= 2) {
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
  } else if (bestFit?.id === 'O(2^n)' && maxN > 30) {
    empiricalRisk = 'likely_tle';
  } else if (points.length > 0 && maxTime > limitMs * 0.9) {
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
    disagreementReason = `Measured execution at max size (n=${maxN.toLocaleString()}) timed out, overriding the ${aiRisk.replace('_', ' ')} static estimate.`;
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
    disagreementReason = `Measured timings suggest ${empiricalRisk.replace('_', ' ')} (best fit ${bestFit?.id ?? 'flat'}), while static analysis (${aiAnalysis?.time_complexity || 'unknown'}) suggests ${aiRisk.replace('_', ' ')}.`;
  }

  let finalVerdict: TleRisk = 'unknown';
  let finalConfidence: ConfidenceLevel = 'low';

  if (measuredMaxTimeout) {
    // Hard rule: a measured timeout at maximum size beats any estimate.
    finalVerdict = 'likely_tle';
    finalConfidence = 'high';
  } else if (measuredMaxStressResult && !measuredMaxStressResult.error && measuredMaxStressResult.durationMs > 0) {
    // We have a real run at max size that did NOT time out
    if (measuredMaxStressResult.durationMs >= limitMs * 0.75 || aiRisk === 'likely_tle') {
      finalVerdict = 'risky';
      finalConfidence = signalsDisagree ? 'low' : 'medium';
    } else {
      finalVerdict = empiricalRisk === 'risky' || aiRisk === 'risky' ? 'risky' : 'likely_pass';
      finalConfidence = signalsDisagree ? 'medium' : 'high';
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
      empiricalConfidence === 'high' || aiConfidence === 'high'
        ? 'high'
        : empiricalConfidence === 'medium' || aiConfidence === 'medium'
          ? 'medium'
          : 'low';
  } else if (aiRisk !== 'unknown') {
    finalVerdict = aiRisk;
    finalConfidence = aiConfidence || 'medium';
  } else if (empiricalRisk !== 'unknown') {
    finalVerdict = empiricalRisk;
    finalConfidence = empiricalConfidence;
  }

  const summary = measuredMaxTimeout
    ? `Timed out at maximum size (n=${maxN.toLocaleString()}) against the ${timeLimitSec}s limit.`
    : finalVerdict === 'likely_tle'
      ? `Estimated to exceed the ${timeLimitSec}s time limit at n=${maxN.toLocaleString()}.`
      : finalVerdict === 'risky'
        ? `Close to the ${timeLimitSec}s time limit at n=${maxN.toLocaleString()}.`
        : finalVerdict === 'likely_pass'
          ? `Expected to pass well within the ${timeLimitSec}s time limit at n=${maxN.toLocaleString()}.`
          : 'Not enough timing or complexity data yet to determine time-limit risk.';

  return {
    points,
    maxN,
    timeLimitSec,
    bestFitModel: bestFit?.id ?? null,
    modelFits,
    extrapolatedMaxMs,
    empiricalRisk,
    empiricalConfidence,
    aiRisk,
    aiConfidence,
    finalVerdict,
    finalConfidence,
    measuredMaxTimeout,
    signalsDisagree,
    disagreementReason,
    multipleSizeVariables,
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
