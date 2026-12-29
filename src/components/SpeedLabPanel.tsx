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
import { pyodideRunner } from '../lib/pyodideRunner';
import { type ConstraintSchema, generateInputFromSchema } from '../lib/schema';

interface TimingPoint {
  n: number;
  durationMs: number;
}

interface SpeedLabPanelProps {
  userCode: string;
  schema: ConstraintSchema;
  timeLimitSec: number;
  seed: number;
}

const BENCH_SIZES = [50, 100, 200, 400, 800];

export function SpeedLabPanel({
  userCode,
  schema,
  timeLimitSec,
  seed,
}: SpeedLabPanelProps) {
  const [timings, setTimings] = useState<TimingPoint[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const maxConstraintN = useMemo(() => {
    const arrField = schema.fields.find((f) => f.type === 'array' || f.type === 'string');
    if (arrField && (arrField.type === 'array' || arrField.type === 'string')) {
      return Math.max(100, arrField.lengthMax);
    }
    return 100000;
  }, [schema]);

  const [sliderN, setSliderN] = useState<number>(Math.min(10000, maxConstraintN));

  const runBenchmark = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsRunning(true);
    setError(null);
    setTimings([]);

    const results: TimingPoint[] = [];
    try {
      for (const size of BENCH_SIZES) {
        if (controller.signal.aborted) break;
        const sizedSchema: ConstraintSchema = {
          fields: schema.fields.map((f) =>
            f.type === 'array' || f.type === 'string'
              ? { ...f, lengthMin: size, lengthMax: size }
              : f
          ),
        };
        const input = generateInputFromSchema(sizedSchema, seed + size, 'random');
        const res = await pyodideRunner.run(userCode, input, 3000, controller.signal);
        if (controller.signal.aborted || res.cancelled) {
          break;
        }
        if (res.error) {
          setError(`Failed at n=${size}: ${res.error}`);
          break;
        }
        results.push({ n: size, durationMs: res.durationMs });
        setTimings([...results]);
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

  // Simple power-law / linear-or-quadratic fit from measured points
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

    // Browser Python is ~5x slower than native/server Python; scale conservatively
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
            SPEED LAB (BROWSER PYTHON BENCHMARK)
          </span>
          {!isRunning ? (
            <button className="btn btn-primary" onClick={runBenchmark}>
              <Play size={15} /> Run Benchmark
            </button>
          ) : (
            <button className="btn btn-coral" onClick={handleStopBenchmark}>
              <Square size={15} /> Stop
            </button>
          )}
        </div>

        <div className="card-body">
          <p className="muted" style={{ margin: 0, fontSize: '0.85rem' }}>
            Note: Browser Python (Pyodide) is slower than a real judge. Use the curve
            shape and verdict as a guide, not exact judge milliseconds.
          </p>

          {error && (
            <div className="banner-error">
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
                Click “Run Benchmark” to measure runtime across input sizes.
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
            Input Size n = {sliderN.toLocaleString()} (max {maxConstraintN.toLocaleString()})
            <input
              type="range"
              min={10}
              max={maxConstraintN}
              step={Math.max(1, Math.floor(maxConstraintN / 100))}
              value={sliderN}
              onChange={(e) => setSliderN(Number(e.target.value))}
            />
          </label>

          <div className="verdict-summary-box">
            <div>
              <div className="muted" style={{ fontSize: '0.8rem' }}>
                Estimated Browser Time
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
