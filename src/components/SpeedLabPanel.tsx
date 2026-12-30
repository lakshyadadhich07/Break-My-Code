import { useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
  ReferenceLine,
} from 'recharts';
import { Gauge, Play, Square, AlertTriangle, Cpu, Loader2 } from 'lucide-react';
import type { CoachResponse, TleRisk } from '../lib/aiCoach.ts';
import {
  type TimingPoint,
  type TimingSample,
  aggregateMedianTimings,
  buildDoublingBenchmarkSizes,
  computeUnifiedTleAnalysis,
  measureAdaptiveDoublingTimings,
} from '../lib/complexity.ts';
import {
  Judge0QuotaError,
  Judge0ServiceError,
  judge0Runner,
} from '../lib/judge0Client.ts';
import { pyodideRunner } from '../lib/pyodideRunner.ts';
import { runGeneratorInWorker, runValidatorInWorker } from '../lib/testPlanner.ts';
import type { RunResult, SupportedLanguage, TestPlan } from '../lib/types.ts';

interface SpeedLabPanelProps {
  executableCode: string;
  language: SupportedLanguage;
  isDriverReady: boolean;
  driverError?: string;
  testPlan: TestPlan | null;
  timeLimitSec: number;
  constraintsText: string;
  initialSamples?: TimingSample[];
  benchmarkNote?: string | null;
  maxStressResult?: RunResult | null;
  suiteTimedOut?: boolean;
  failsCorrectness?: boolean;
  aiAnalysis?: CoachResponse | null;
  aiAnalysisLoading?: boolean;
  aiAnalysisError?: string | null;
  onQuotaUpdate?: () => void;
  onSamplesChange?: (samples: TimingSample[]) => void;
  onRequestAiAnalysis?: (points: TimingPoint[]) => void;
}

function tleRiskBadge(
  risk: TleRisk,
  speedOnly: boolean
): { label: string; cls: string } {
  if (speedOnly) {
    switch (risk) {
      case 'likely_pass':
        return { label: 'Within limit (speed only)', cls: 'verdict-risky' };
      case 'risky':
        return { label: 'Risky runtime (speed only)', cls: 'verdict-risky' };
      case 'likely_tle':
        return { label: 'Likely TLE (speed only)', cls: 'verdict-fail' };
      default:
        return { label: 'Uncertain (speed only)', cls: 'verdict-unknown' };
    }
  }
  switch (risk) {
    case 'likely_pass':
      return { label: 'Likely Passes', cls: 'verdict-pass' };
    case 'risky':
      return { label: 'Risky', cls: 'verdict-risky' };
    case 'likely_tle':
      return { label: 'Likely TLE', cls: 'verdict-fail' };
    default:
      return { label: 'Uncertain', cls: 'verdict-unknown' };
  }
}

export function SpeedLabPanel({
  executableCode,
  language,
  isDriverReady,
  driverError,
  testPlan,
  timeLimitSec,
  constraintsText,
  initialSamples = [],
  benchmarkNote,
  maxStressResult,
  suiteTimedOut = false,
  failsCorrectness = false,
  aiAnalysis,
  aiAnalysisLoading = false,
  aiAnalysisError,
  onQuotaUpdate,
  onSamplesChange,
  onRequestAiAnalysis,
}: SpeedLabPanelProps) {
  const [localBench, setLocalBench] = useState<{
    source: TimingSample[];
    data: TimingSample[];
  } | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const samples =
    localBench && localBench.source === initialSamples ? localBench.data : initialSamples;

  const maxConstraintN = useMemo(() => {
    if (testPlan?.sizeParam) {
      return Math.max(10, testPlan.sizeParam.max);
    }
    return 100000;
  }, [testPlan]);

  const [customSlider, setCustomSlider] = useState<{
    forMax: number;
    value: number;
  } | null>(null);
  const sliderN =
    customSlider && customSlider.forMax === maxConstraintN
      ? customSlider.value
      : maxConstraintN;

  const benchSizes = useMemo(
    () => buildDoublingBenchmarkSizes(testPlan?.sizeParam ?? null),
    [testPlan]
  );

  const points = useMemo(() => aggregateMedianTimings(samples), [samples]);

  const unified = useMemo(
    () =>
      computeUnifiedTleAnalysis({
        points,
        maxN: maxConstraintN,
        timeLimitSec,
        language,
        constraintsText,
        measuredMaxStressResult: maxStressResult,
        suiteTimedOut,
        failsCorrectness,
        aiAnalysis,
      }),
    [
      points,
      maxConstraintN,
      timeLimitSec,
      language,
      constraintsText,
      maxStressResult,
      suiteTimedOut,
      failsCorrectness,
      aiAnalysis,
    ]
  );

  const sliderEstimate = useMemo(() => {
    if (sliderN === maxConstraintN) {
      return {
        single: unified.extrapolatedMaxMs,
        range: unified.extrapolatedRangeMs,
      };
    }
    const sliderAnalysis = computeUnifiedTleAnalysis({
      points,
      maxN: sliderN,
      timeLimitSec,
      language,
      constraintsText,
      measuredMaxStressResult: null,
      suiteTimedOut: false,
      failsCorrectness,
      aiAnalysis,
    });
    return {
      single: sliderAnalysis.extrapolatedMaxMs,
      range: sliderAnalysis.extrapolatedRangeMs,
    };
  }, [
    sliderN,
    maxConstraintN,
    unified.extrapolatedMaxMs,
    unified.extrapolatedRangeMs,
    points,
    timeLimitSec,
    language,
    constraintsText,
    failsCorrectness,
    aiAnalysis,
  ]);

  const runBenchmark = async () => {
    if (!isDriverReady) {
      setError(
        driverError || 'Confirm your LeetCode signature or fix unsupported types first.'
      );
      return;
    }

    if (!testPlan || !testPlan.supported || !testPlan.sizeParam) {
      setError(
        'No valid test generator and size parameter are available yet. Run "Break my code" first.'
      );
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setError(null);
    setLocalBench({ source: initialSamples, data: [] });

    try {
      let measured: TimingSample[] = [];
      if (language === 'python') {
        const adaptive = await measureAdaptiveDoublingTimings({
          runner: pyodideRunner,
          plan: testPlan,
          executableCode,
          timeLimitSec,
          signal: controller.signal,
          onSample: (partial) => {
            setLocalBench({ source: initialSamples, data: partial });
          },
        });
        if (controller.signal.aborted || adaptive.cancelled) return;
        measured = adaptive.samples;
        if (adaptive.stoppedEarlyReason) {
          setError(adaptive.stoppedEarlyReason);
        }
        setLocalBench({ source: initialSamples, data: measured });
      } else {
        const inputs: Array<{ size: number; stdin: string }> = [];
        for (const size of benchSizes) {
          for (let rep = 0; rep < 2; rep++) {
            if (controller.signal.aborted) break;
            const seed = 700 + size * 10 + rep;
            const gen = await runGeneratorInWorker(
              pyodideRunner,
              testPlan.generatorCode,
              seed,
              size,
              'random',
              controller.signal
            );
            if (controller.signal.aborted || gen.cancelled) return;
            if (gen.error || gen.inputText === null || gen.inputText.length > 2_400_000) {
              continue;
            }
            const val = await runValidatorInWorker(
              pyodideRunner,
              testPlan.validatorCode,
              gen.inputText,
              controller.signal
            );
            if (controller.signal.aborted || val.cancelled) return;
            if (!val.valid) continue;
            inputs.push({ size, stdin: gen.inputText });
          }
        }
        if (controller.signal.aborted || inputs.length === 0) return;

        const batchResults = await judge0Runner.runBatch(
          language,
          executableCode,
          inputs.map((i) => i.stdin),
          Math.max(1, timeLimitSec),
          controller.signal
        );
        onQuotaUpdate?.();
        for (let idx = 0; idx < batchResults.length; idx++) {
          const r = batchResults[idx];
          if (r.cancelled) break;
          if (r.error) {
            setError(`Failed at size=${inputs[idx].size}: ${r.error}`);
            break;
          }
          measured.push({ n: inputs[idx].size, durationMs: r.durationMs });
        }
        setLocalBench({ source: initialSamples, data: measured });
      }

      if (measured.length > 0) {
        onSamplesChange?.(measured);
        onRequestAiAnalysis?.(aggregateMedianTimings(measured));
      }
    } catch (err) {
      if (err instanceof Judge0QuotaError || err instanceof Judge0ServiceError) {
        onQuotaUpdate?.();
        setError(err.message);
      } else if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Benchmark failed.');
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setIsRunning(false);
    }
  };

  const handleStopBenchmark = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    pyodideRunner.terminate();
    setIsRunning(false);
  };

  const badge = tleRiskBadge(unified.finalVerdict, unified.speedOnly);
  const isLinearLogLinearRange = unified.empiricalFitLabel === 'O(n) to O(n log n)';
  const fittingModels = unified.bestFitModel
    ? unified.modelFits.filter((fit) => fit.fitsData && fit.id === unified.bestFitModel)
    : isLinearLogLinearRange
      ? []
      : unified.modelFits.filter((fit) => fit.fitsData);
  const limitMs = Math.round(timeLimitSec * 1000);
  const maxY = Math.max(
    limitMs * 1.15,
    ...points.map((p) => p.durationMs * 1.15),
    100
  );

  return (
    <section className="speed-lab-grid" aria-label="Time and space complexity analysis">
      <div className="setup-card">
        <div className="card-header">
          <span className="section-pill">
            <Gauge size={14} />
            RUNTIME GRAPH ({language === 'python' ? 'BROWSER PYTHON' : `${language.toUpperCase()} VIA SERVER JUDGE`})
          </span>
          {!isRunning ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={runBenchmark}
            >
              <Play size={15} /> {points.length > 0 ? 'Re-run Benchmark' : 'Run Benchmark'}
            </button>
          ) : (
            <button type="button" className="btn btn-coral" onClick={handleStopBenchmark}>
              <Square size={15} /> Stop
            </button>
          )}
        </div>

        <div className="card-body">
          <p className="muted" style={{ margin: 0, fontSize: '0.84rem' }}>
            {language === 'python'
              ? 'Median runtime across repeated doubling sizes in browser Python (Pyodide). Curve shape reflects growth rate.'
              : 'Median runtime measured on the server judge across repeated validated doubling sizes.'}
          </p>

          {benchmarkNote && (
            <div className="banner-warning" role="status">
              <AlertTriangle size={15} />
              <span>{benchmarkNote}</span>
            </div>
          )}

          {error && (
            <div className="banner-error" role="alert">
              <AlertTriangle size={15} />
              <span>{error}</span>
            </div>
          )}

          <div style={{ width: '100%', height: 260 }}>
            {points.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={points} margin={{ top: 10, right: 16, left: 4, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#d4d4d8" />
                  <XAxis dataKey="n" stroke="#171717" fontSize={12} />
                  <YAxis stroke="#171717" fontSize={12} unit=" ms" domain={[0, Math.ceil(maxY)]} />
                  <Tooltip
                    formatter={(val: unknown) => [`${val} ms`, 'Median runtime']}
                    labelFormatter={(n: unknown) => `Size = ${n}`}
                    contentStyle={{
                      background: '#ffffff',
                      border: '2px solid #171717',
                      borderRadius: 10,
                      boxShadow: '3px 3px 0px #171717',
                    }}
                  />
                  <ReferenceLine
                    y={limitMs}
                    stroke="#ff665a"
                    strokeWidth={2}
                    strokeDasharray="6 4"
                    label={{
                      value: `Limit (${limitMs} ms)`,
                      fill: '#171717',
                      fontSize: 11,
                      fontWeight: 700,
                      position: 'insideTopRight',
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="durationMs"
                    stroke="#a855f7"
                    strokeWidth={3}
                    dot={{ r: 5, fill: '#ffe500', stroke: '#171717', strokeWidth: 2 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            ) : (
              <div className="loading-box" style={{ height: '100%', justifyContent: 'center' }}>
                Click &ldquo;Run Benchmark&rdquo; to measure runtime across doubling input sizes.
              </div>
            )}
          </div>

          {(unified.modelFits.length > 0 || unified.cannotSeparateReason) && (
            <div className="complexity-fits-row">
              <span className="detect-pill">
                Empirical fit: {unified.empiricalFitLabel} (confidence:{' '}
                {unified.bestFitModel ? unified.empiricalConfidence : 'low'})
              </span>
              {isLinearLogLinearRange && unified.extrapolatedRangeMs && (
                <span className="detect-pill">
                  O(n) to O(n log n) @ max: {unified.extrapolatedRangeMs[0].toLocaleString()}–
                  {unified.extrapolatedRangeMs[1].toLocaleString()} ms
                </span>
              )}
              {fittingModels.map((fit) => (
                <span key={fit.id} className="detect-pill">
                  {fit.id} @ max:{' '}
                  {fit.predictedMaxMs !== null
                    ? `${fit.predictedMaxMs.toLocaleString()} ms`
                    : 'overflow'}
                </span>
              ))}
            </div>
          )}

          {unified.cannotSeparateReason && (
            <p className="field-help">{unified.cannotSeparateReason}</p>
          )}
        </div>
      </div>

      <div className="setup-card">
        <div className="card-header">
          <span className="section-pill">
            <Cpu size={14} />
            COMPLEXITY &amp; TLE VERDICT
          </span>
          <span className={`verdict-pill ${badge.cls}`}>
            {badge.label} (confidence: {unified.finalConfidence})
          </span>
        </div>

        <div className="card-body">
          <p style={{ margin: 0, fontWeight: 700, fontSize: '0.92rem' }}>
            {unified.summary}
          </p>

          {unified.speedOnly && (
            <div className="banner-warning" role="status">
              <AlertTriangle size={15} />
              <span>
                <strong>Speed only:</strong> This timing verdict checks speed, not correctness — your code currently fails test cases.
              </span>
            </div>
          )}

          {unified.signalsDisagree && unified.disagreementReason && (
            <div className="banner-warning" role="status">
              <AlertTriangle size={15} />
              <span>
                <strong>Signals disagree:</strong> {unified.disagreementReason}
              </span>
            </div>
          )}

          {unified.multipleSizeVariables.length >= 2 && (
            <div className="banner-warning" role="status">
              <AlertTriangle size={15} />
              <span>
                Multiple size variables detected ({unified.multipleSizeVariables.join(', ')}). Runtime measurements scale the primary size variable.
              </span>
            </div>
          )}

          <div className="coach-card" style={{ boxShadow: 'none' }}>
            <div className="card-header">
              <span>AI Code Complexity</span>
              {aiAnalysisLoading ? (
                <span className="timing">
                  <Loader2 size={13} className="spin" /> Analyzing…
                </span>
              ) : aiAnalysis?.confidence ? (
                <span className="timing">confidence: {aiAnalysis.confidence}</span>
              ) : null}
            </div>
            <div className="coach-card-body">
              {aiAnalysis ? (
                <>
                  <div className="analysis-meta">
                    {aiAnalysis.time_complexity && <span>Time: {aiAnalysis.time_complexity}</span>}
                    {aiAnalysis.space_complexity && <span>Space: {aiAnalysis.space_complexity}</span>}
                    {aiAnalysis.lines?.length > 0 && (
                      <span>Dominant lines: {aiAnalysis.lines.join(', ')}</span>
                    )}
                  </div>
                  {aiAnalysis.message && <p style={{ marginTop: 8 }}>{aiAnalysis.message}</p>}
                </>
              ) : aiAnalysisError ? (
                <p className="muted" style={{ margin: 0 }}>
                  AI complexity estimate unavailable ({aiAnalysisError}). Showing empirical timing analysis only.
                </p>
              ) : (
                <p className="muted" style={{ margin: 0 }}>
                  Complexity estimate runs automatically after test execution.
                </p>
              )}
            </div>
          </div>

          <label className="field-label">
            Explore size {testPlan?.sizeParam?.name ?? 'n'} = {sliderN.toLocaleString()} (max{' '}
            {maxConstraintN.toLocaleString()})
            <input
              type="range"
              min={Math.min(10, maxConstraintN)}
              max={maxConstraintN}
              step={Math.max(1, Math.floor(maxConstraintN / 100))}
              value={Math.min(sliderN, maxConstraintN)}
              onChange={(e) =>
                setCustomSlider({ forMax: maxConstraintN, value: Number(e.target.value) })
              }
            />
          </label>

          <div className="verdict-summary-box">
            <div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                Extrapolated Time ({sliderN.toLocaleString()})
              </div>
              <div style={{ fontSize: '1.3rem', fontWeight: 700 }}>
                {sliderEstimate.range
                  ? `${sliderEstimate.range[0].toLocaleString()}–${sliderEstimate.range[1].toLocaleString()} ms`
                  : sliderEstimate.single !== null
                    ? `${sliderEstimate.single.toLocaleString()} ms`
                    : '—'}
              </div>
            </div>
            <div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                Time Limit: {timeLimitSec}s ({limitMs.toLocaleString()} ms)
              </div>
              <div className={`verdict-pill ${badge.cls}`} style={{ marginTop: 4 }}>
                {badge.label}
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
