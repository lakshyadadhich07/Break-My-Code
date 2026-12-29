import { useMemo, useRef, useState } from 'react';
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid,
} from 'recharts';
import { Gauge, Play, Square, AlertTriangle } from 'lucide-react';
import {
  Judge0QuotaError,
  Judge0ServiceError,
  judge0Runner,
} from '../lib/judge0Client.ts';
import { pyodideRunner } from '../lib/pyodideRunner.ts';
import { runGeneratorInWorker, runValidatorInWorker } from '../lib/testPlanner.ts';
import type { SupportedLanguage, TestPlan } from '../lib/types.ts';

interface TimingPoint {
  n: number;
  durationMs: number;
}

interface SpeedLabPanelProps {
  executableCode: string;
  language: SupportedLanguage;
  isDriverReady: boolean;
  driverError?: string;
  testPlan: TestPlan | null;
  timeLimitSec: number;
  onQuotaUpdate?: () => void;
}

export function SpeedLabPanel({
  executableCode,
  language,
  isDriverReady,
  driverError,
  testPlan,
  timeLimitSec,
  onQuotaUpdate,
}: SpeedLabPanelProps) {
  const [timings, setTimings] = useState<TimingPoint[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const maxConstraintN = useMemo(() => {
    if (testPlan?.sizeParam) {
      return Math.max(10, testPlan.sizeParam.max);
    }
    return 100000;
  }, [testPlan]);

  const [sliderN, setSliderN] = useState<number>(Math.min(10000, maxConstraintN));

  const benchSizes = useMemo(() => {
    if (!testPlan?.sizeParam) return [];
    const minN = Math.max(1, testPlan.sizeParam.min);
    const maxN = Math.min(testPlan.sizeParam.max, 800);
    const base = [50, 100, 200, 400, 800]
      .map((s) => Math.max(minN, Math.min(maxN, s)))
      .filter((v, idx, arr) => arr.indexOf(v) === idx);
    return base.length > 0 ? base : [minN];
  }, [testPlan]);

  const runBenchmark = async () => {
    if (!isDriverReady) {
      setError(
        driverError || 'Confirm your LeetCode signature or fix unsupported types first.'
      );
      return;
    }

    if (!testPlan || !testPlan.supported || !testPlan.sizeParam) {
      setError(
        'No valid test generator and size parameter are available for this problem yet. Run "Break it" first to build a validated generator.'
      );
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setError(null);
    setTimings([]);

    try {
      const inputs: Array<{ size: number; stdin: string }> = [];
      for (const size of benchSizes) {
        if (controller.signal.aborted) break;

        const gen = await runGeneratorInWorker(
          pyodideRunner,
          testPlan.generatorCode,
          42 + size,
          size,
          'random',
          controller.signal
        );
        if (controller.signal.aborted || gen.cancelled) return;
        if (gen.error || gen.inputText === null) {
          setError(gen.error || `Failed to generate benchmark input at size=${size}`);
          return;
        }

        const val = await runValidatorInWorker(
          pyodideRunner,
          testPlan.validatorCode,
          gen.inputText,
          controller.signal
        );
        if (controller.signal.aborted || val.cancelled) return;
        if (!val.valid) {
          setError(`Generated benchmark input at size=${size} failed validation: ${val.reason}`);
          return;
        }

        inputs.push({ size, stdin: gen.inputText });
      }

      if (controller.signal.aborted || inputs.length === 0) return;

      if (language === 'python') {
        const results: TimingPoint[] = [];
        for (const item of inputs) {
          if (controller.signal.aborted) break;
          const res = await pyodideRunner.run(
            executableCode,
            item.stdin,
            Math.max(1000, timeLimitSec * 1000),
            controller.signal
          );
          if (controller.signal.aborted || res.cancelled) break;
          if (res.error) {
            setError(`Failed at size=${item.size}: ${res.error}`);
            break;
          }
          results.push({ n: item.size, durationMs: res.durationMs });
          setTimings([...results]);
        }
      } else {
        const batchResults = await judge0Runner.runBatch(
          language,
          executableCode,
          inputs.map((i) => i.stdin),
          Math.max(1, timeLimitSec),
          controller.signal
        );
        onQuotaUpdate?.();
        const points: TimingPoint[] = [];
        for (let idx = 0; idx < batchResults.length; idx++) {
          const r = batchResults[idx];
          if (r.cancelled) break;
          if (r.error) {
            setError(`Failed at size=${inputs[idx].size}: ${r.error}`);
            break;
          }
          points.push({ n: inputs[idx].size, durationMs: r.durationMs });
        }
        setTimings(points);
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

  const { estimatedMs, verdict, verdictClass } = useMemo(() => {
    if (timings.length < 2) {
      return {
        estimatedMs: null,
        verdict: 'Run benchmark to estimate',
        verdictClass: 'verdict-unknown',
      };
    }

    const first = timings[0];
    const last = timings[timings.length - 1];
    const ratioN = Math.max(1.1, last.n / Math.max(1, first.n));
    const ratioT = Math.max(1, last.durationMs) / Math.max(1, first.durationMs);
    const exponent = Math.max(0.5, Math.min(2.5, Math.log(ratioT) / Math.log(ratioN)));

    const rawEst = last.durationMs * Math.pow(sliderN / last.n, exponent);
    const estMs = Math.round(rawEst);
    const limitMs = timeLimitSec * 1000;

    if (estMs < limitMs * 0.5) {
      return { estimatedMs: estMs, verdict: 'Likely Passes', verdictClass: 'verdict-pass' };
    }
    if (estMs < limitMs * 1.5) {
      return { estimatedMs: estMs, verdict: 'Risky', verdictClass: 'verdict-risky' };
    }
    return { estimatedMs: estMs, verdict: 'Likely TLE', verdictClass: 'verdict-fail' };
  }, [timings, sliderN, timeLimitSec]);

  return (
    <div className="speed-lab-grid">
      <div className="setup-card">
        <div className="card-header">
          <span className="section-pill">
            <Gauge size={14} />
            SPEED LAB ({language === 'python' ? 'BROWSER PYTHON' : `${language.toUpperCase()} VIA SERVER JUDGE`})
          </span>
          {!isRunning ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={runBenchmark}
            >
              <Play size={15} /> Run Benchmark
            </button>
          ) : (
            <button type="button" className="btn btn-coral" onClick={handleStopBenchmark}>
              <Square size={15} /> Stop
            </button>
          )}
        </div>

        <div className="card-body">
          <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
            {language === 'python'
              ? 'Note: Browser Python (Pyodide) is slower than a real judge. Use the curve shape and verdict as a guide.'
              : 'Measured on the server judge across validated input sizes.'}
          </p>

          {error && (
            <div className="banner-error" role="alert">
              <AlertTriangle size={15} />
              <span>{error}</span>
            </div>
          )}

          <div style={{ width: '100%', height: 260 }}>
            {timings.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={timings}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#d4d4d8" />
                  <XAxis dataKey="n" stroke="#171717" fontSize={12} />
                  <YAxis stroke="#171717" fontSize={12} unit=" ms" />
                  <Tooltip
                    contentStyle={{
                      background: '#ffffff',
                      border: '2px solid #171717',
                      borderRadius: 10,
                      boxShadow: '3px 3px 0px #171717',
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
                Click “Run Benchmark” to measure runtime across validated input sizes.
              </div>
            )}
          </div>
        </div>
      </div>

      <div className="setup-card">
        <div className="card-header">
          <span className="section-pill">EXTRAPOLATE TO MAX CONSTRAINTS</span>
        </div>
        <div className="card-body">
          <label className="field-label">
            Input Size {testPlan?.sizeParam?.name ?? 'n'} = {sliderN.toLocaleString()} (max{' '}
            {maxConstraintN.toLocaleString()})
            <input
              type="range"
              min={10}
              max={maxConstraintN}
              step={Math.max(1, Math.floor(maxConstraintN / 100))}
              value={Math.min(sliderN, maxConstraintN)}
              onChange={(e) => setSliderN(Number(e.target.value))}
            />
          </label>

          <div className="verdict-summary-box">
            <div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                Estimated Time
              </div>
              <div style={{ fontSize: '1.4rem', fontWeight: 700 }}>
                {estimatedMs !== null ? `${estimatedMs.toLocaleString()} ms` : '—'}
              </div>
            </div>
            <div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                Time Limit: {timeLimitSec}s
              </div>
              <div className={`verdict-pill ${verdictClass}`} style={{ marginTop: 4 }}>
                {verdict}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
