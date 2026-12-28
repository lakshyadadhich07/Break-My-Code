import { useEffect, useRef, useState } from 'react';
import Editor from '@monaco-editor/react';
import { motion } from 'framer-motion';
import {
  Play,
  Square,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  Sliders,
  Code2,
  RefreshCw,
  Zap,
  Shrink,
  Lightbulb,
  Cpu,
  Gauge,
  History,
  BookmarkPlus,
  RotateCcw,
} from 'lucide-react';
import { pyodideRunner, type RunResult, type WorkerStatus } from './lib/pyodideRunner';
import {
  type ConstraintSchema,
  type ProblemSetup,
  generateInputFromSchema,
  generateTestSuite,
} from './lib/schema';
import { shrinkFailingInput, type ShrinkStep } from './lib/shrinker';
import { requestCoach, type CoachMode, type CoachResponse } from './lib/aiCoach';
import {
  type BugSession,
  type BugTag,
  loadHistory,
  saveSession,
  clearHistory,
} from './lib/history';
import { SetupPanel } from './components/SetupPanel';
import { SpeedLabPanel } from './components/SpeedLabPanel';
import { PatternsPanel } from './components/PatternsPanel';
import './App.css';

const DEFAULT_USER_CODE = `# Your solution (reads from stdin)
import sys

def solve():
    data = sys.stdin.read().strip().split()
    if not data:
        return
    n = int(data[0])
    nums = list(map(int, data[1:1+n]))
    # Buggy: assumes at least 2 elements and fails on n=1
    nums.sort()
    print(nums[-1] + nums[-2])

if __name__ == "__main__":
    solve()
`;

const DEFAULT_REF_CODE = `# Reference solution (slow but correct)
import sys

def solve():
    data = sys.stdin.read().strip().split()
    if not data:
        return
    n = int(data[0])
    nums = list(map(int, data[1:1+n]))
    if n < 2:
        print(nums[0] if n == 1 else 0)
        return
    best = None
    for i in range(n):
        for j in range(i + 1, n):
            s = nums[i] + nums[j]
            if best is None or s > best:
                best = s
    print(best)

if __name__ == "__main__":
    solve()
`;

const DEFAULT_PROBLEM: ProblemSetup = {
  title: 'Maximum Pair Sum',
  statement:
    'Given an array of n integers, find the maximum possible sum of two elements at distinct indices (or the single element if n = 1).',
  constraintsText: '1 <= n <= 10^5\n-10^9 <= a[i] <= 10^9',
  sampleInput: '4\n1 5 3 2',
  sampleOutput: '8',
  timeLimitSec: 2,
};

const DEFAULT_SCHEMA: ConstraintSchema = {
  fields: [
    {
      id: 'arr-1',
      name: 'nums',
      type: 'array',
      lengthMin: 1,
      lengthMax: 20,
      valMin: -20,
      valMax: 20,
      includeNPrefix: true,
      allowDuplicates: true,
    },
  ],
};

type Tab = 'setup' | 'arena' | 'speed' | 'patterns';

interface TestTile {
  id: string;
  label: string;
  kind: 'edge' | 'random';
  seed: number;
  stdin: string;
  status: 'pending' | 'running' | 'pass' | 'fail';
}

interface AutopsyState {
  seed: number;
  smallestStdin: string;
  userResult: RunResult;
  refResult: RunResult;
}

export function App() {
  const [activeTab, setActiveTab] = useState<Tab>('setup');
  const [problem, setProblem] = useState<ProblemSetup>(DEFAULT_PROBLEM);
  const [schema, setSchema] = useState<ConstraintSchema>(DEFAULT_SCHEMA);
  const [seed, setSeed] = useState<number>(42);

  const [userCode, setUserCode] = useState(DEFAULT_USER_CODE);
  const [refCode, setRefCode] = useState(DEFAULT_REF_CODE);
  const [stdin, setStdin] = useState(DEFAULT_PROBLEM.sampleInput);
  const [timeoutMs, setTimeoutMs] = useState(2500);

  const [workerStatus, setWorkerStatus] = useState<WorkerStatus>(pyodideRunner.getStatus());
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);

  const [userResult, setUserResult] = useState<RunResult | null>(null);
  const [refResult, setRefResult] = useState<RunResult | null>(null);

  const [testTiles, setTestTiles] = useState<TestTile[]>([]);
  const [shrinkSteps, setShrinkSteps] = useState<ShrinkStep[]>([]);
  const [isShrinking, setIsShrinking] = useState(false);
  const [autopsy, setAutopsy] = useState<AutopsyState | null>(null);
  const abortRef = useRef(false);

  const [coachResponses, setCoachResponses] = useState<Partial<Record<CoachMode, CoachResponse>>>({});
  const [coachLoading, setCoachLoading] = useState<CoachMode | null>(null);
  const [coachError, setCoachError] = useState<string | null>(null);

  const [history, setHistory] = useState<BugSession[]>(() => loadHistory());
  const [selectedBugTag, setSelectedBugTag] = useState<BugTag>('boundary');
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    const unsub = pyodideRunner.onStatusChange((status, err) => {
      setWorkerStatus(status);
      setWorkerError(err ?? null);
    });
    pyodideRunner.warmup();
    return unsub;
  }, []);

  const checkCaseFails = async (
    testStdin: string
  ): Promise<{ fails: boolean; uRes: RunResult; rRes: RunResult }> => {
    const uRes = await pyodideRunner.run(userCode, testStdin, timeoutMs);
    const rRes = await pyodideRunner.run(refCode, testStdin, timeoutMs);
    const fails =
      Boolean(uRes.error) ||
      Boolean(rRes.error) ||
      uRes.stdout.trim() !== rRes.stdout.trim();
    return { fails, uRes, rRes };
  };

  const handleRunBoth = async () => {
    setIsRunning(true);
    setUserResult(null);
    setRefResult(null);
    try {
      const uRes = await pyodideRunner.run(userCode, stdin, timeoutMs);
      setUserResult(uRes);
      const rRes = await pyodideRunner.run(refCode, stdin, timeoutMs);
      setRefResult(rRes);
    } finally {
      setIsRunning(false);
    }
  };

  const handleBreakIt = async () => {
    abortRef.current = false;
    setIsRunning(true);
    setAutopsy(null);
    setShrinkSteps([]);
    setCoachResponses({});
    setCoachError(null);
    setUserResult(null);
    setRefResult(null);

    const suite = generateTestSuite(schema, seed, 12);
    const initialTiles: TestTile[] = suite.map((t) => ({
      id: t.id,
      label: t.label,
      kind: t.kind,
      seed: t.seed,
      stdin: t.stdin,
      status: 'pending',
    }));
    setTestTiles(initialTiles);

    try {
      for (let i = 0; i < suite.length; i++) {
        if (abortRef.current) break;
        const tc = suite[i];
        setTestTiles((prev) =>
          prev.map((t, idx) => (idx === i ? { ...t, status: 'running' } : t))
        );

        const { fails, uRes, rRes } = await checkCaseFails(tc.stdin);
        if (abortRef.current) break;

        setTestTiles((prev) =>
          prev.map((t, idx) =>
            idx === i ? { ...t, status: fails ? 'fail' : 'pass' } : t
          )
        );

        if (fails) {
          setIsShrinking(true);
          let latestU = uRes;
          let latestR = rRes;

          const { smallestStdin } = await shrinkFailingInput(
            tc.stdin,
            schema,
            async (candidateStdin) => {
              if (abortRef.current) return false;
              const res = await checkCaseFails(candidateStdin);
              if (res.fails) {
                latestU = res.uRes;
                latestR = res.rRes;
              }
              return res.fails;
            },
            (step) => {
              setShrinkSteps((prev) => [...prev, step]);
            }
          );

          setIsShrinking(false);
          setAutopsy({
            seed: tc.seed,
            smallestStdin,
            userResult: latestU,
            refResult: latestR,
          });
          setStdin(smallestStdin);
          break;
        }
      }
    } finally {
      setIsRunning(false);
      setIsShrinking(false);
    }
  };

  const handleStop = () => {
    abortRef.current = true;
    pyodideRunner.terminate();
    setIsRunning(false);
    setIsShrinking(false);
  };

  const handleLoadBuggyExample = () => {
    setProblem(DEFAULT_PROBLEM);
    setSchema(DEFAULT_SCHEMA);
    setUserCode(DEFAULT_USER_CODE);
    setRefCode(DEFAULT_REF_CODE);
    setStdin(DEFAULT_PROBLEM.sampleInput);
    setUserResult(null);
    setRefResult(null);
    setTestTiles([]);
    setShrinkSteps([]);
    setAutopsy(null);
    setActiveTab('arena');
  };

  const handleGenerateIntoStdin = () => {
    const nextSeed = Math.floor(Math.random() * 100000) + 1;
    setSeed(nextSeed);
    setStdin(generateInputFromSchema(schema, nextSeed, 'random'));
  };

  const handleAskCoach = async (mode: CoachMode) => {
    setCoachLoading(mode);
    setCoachError(null);
    try {
      const res = await requestCoach({
        mode,
        problemStatement: problem.statement,
        constraints: problem.constraintsText,
        timeLimitSec: problem.timeLimitSec,
        studentCode: userCode,
        smallestFailingCase: autopsy
          ? {
              stdin: autopsy.smallestStdin,
              expectedOutput: autopsy.refResult.stdout,
              actualOutput: autopsy.userResult.stdout,
              error: autopsy.userResult.error,
            }
          : undefined,
      });
      setCoachResponses((prev) => ({ ...prev, [mode]: res }));
    } catch (err) {
      setCoachError(err instanceof Error ? err.message : 'Failed to reach AI coach');
    } finally {
      setCoachLoading(null);
    }
  };

  const outputsMatch =
    userResult &&
    refResult &&
    !userResult.error &&
    !refResult.error &&
    userResult.stdout.trim() === refResult.stdout.trim();

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">&lt;/&gt;</div>
          <div className="brand-text">
            <span className="brand-title">Break My Code</span>
            <span className="brand-sub">SyntaxHacks 2026 · Debugging Playground</span>
          </div>
        </div>

        <nav className="tab-nav">
          <button
            className={`tab-btn ${activeTab === 'setup' ? 'active' : ''}`}
            onClick={() => setActiveTab('setup')}
          >
            <Sliders size={14} />
            01 Setup
          </button>
          <button
            className={`tab-btn ${activeTab === 'arena' ? 'active' : ''}`}
            onClick={() => setActiveTab('arena')}
          >
            <Code2 size={14} />
            02 Arena
          </button>
          <button
            className={`tab-btn ${activeTab === 'speed' ? 'active' : ''}`}
            onClick={() => setActiveTab('speed')}
          >
            <Gauge size={14} />
            03 Speed Lab
          </button>
          <button
            className={`tab-btn ${activeTab === 'patterns' ? 'active' : ''}`}
            onClick={() => setActiveTab('patterns')}
          >
            <History size={14} />
            04 My Patterns
          </button>
        </nav>

        <div className="topbar-actions">
          <div className={`status-pill status-${workerStatus}`}>
            {workerStatus === 'loading' && <Loader2 size={14} className="spin" />}
            {workerStatus === 'ready' && <CheckCircle2 size={14} />}
            {workerStatus === 'error' && <AlertTriangle size={14} />}
            <span>
              {workerStatus === 'idle' && 'Python Idle'}
              {workerStatus === 'loading' && 'Loading Pyodide…'}
              {workerStatus === 'ready' && 'Python Ready'}
              {workerStatus === 'error' && 'Worker Error'}
            </span>
          </div>

          <button className="btn btn-coral" onClick={handleLoadBuggyExample}>
            <Zap size={15} />
            Try a buggy example
          </button>

          <button
            className="btn btn-secondary"
            onClick={() => {
              setTestTiles([]);
              setShrinkSteps([]);
              setAutopsy(null);
              setUserResult(null);
              setRefResult(null);
              setCoachResponses({});
              setCoachError(null);
            }}
          >
            <RotateCcw size={14} />
            Reset
          </button>
        </div>
      </header>

      <div className="pitch-banner">
        “Don’t just tell me it’s wrong. Show me the smallest case that proves it.”
      </div>

      {workerError && (
        <div className="banner-error">
          <AlertTriangle size={16} />
          <span>Pyodide failed to load: {workerError}</span>
        </div>
      )}

      <main className="main-content">
        {activeTab === 'setup' ? (
          <SetupPanel
            problem={problem}
            onProblemChange={setProblem}
            schema={schema}
            onSchemaChange={setSchema}
            seed={seed}
            onSeedChange={setSeed}
            onGoToArena={() => setActiveTab('arena')}
          />
        ) : activeTab === 'patterns' ? (
          <PatternsPanel
            history={history}
            onReopenSession={(s) => {
              setUserCode(s.userCode);
              setRefCode(s.refCode);
              setStdin(s.smallestStdin);
              setSeed(s.seed);
              setActiveTab('arena');
            }}
            onClearHistory={() => {
              clearHistory();
              setHistory([]);
            }}
          />
        ) : activeTab === 'speed' ? (
          <SpeedLabPanel
            userCode={userCode}
            schema={schema}
            timeLimitSec={problem.timeLimitSec}
            seed={seed}
          />
        ) : (
          <>
            <section className="editors-grid">
              <div className="editor-card">
                <div className="card-header">
                  <span>Your Solution (Python)</span>
                </div>
                <div className="editor-wrap">
                  <Editor
                    height="300px"
                    defaultLanguage="python"
                    theme="vs-dark"
                    value={userCode}
                    onChange={(val) => setUserCode(val ?? '')}
                    options={{
                      minimap: { enabled: false },
                      fontSize: 13,
                      scrollBeyondLastLine: false,
                      automaticLayout: true,
                    }}
                  />
                </div>
              </div>

              <div className="editor-card">
                <div className="card-header">
                  <span>Reference Solution (Slow but Correct)</span>
                </div>
                <div className="editor-wrap">
                  <Editor
                    height="300px"
                    defaultLanguage="python"
                    theme="vs-dark"
                    value={refCode}
                    onChange={(val) => setRefCode(val ?? '')}
                    options={{
                      minimap: { enabled: false },
                      fontSize: 13,
                      scrollBeyondLastLine: false,
                      automaticLayout: true,
                    }}
                  />
                </div>
              </div>
            </section>

            <section className="controls-bar">
              <div className="stdin-box">
                <div className="stdin-label-row">
                  <label htmlFor="stdin-input">Test Input (stdin)</label>
                  <button
                    type="button"
                    className="chip-btn"
                    onClick={handleGenerateIntoStdin}
                  >
                    <RefreshCw size={12} /> Generate from schema
                  </button>
                </div>
                <textarea
                  id="stdin-input"
                  rows={3}
                  value={stdin}
                  onChange={(e) => setStdin(e.target.value)}
                  placeholder="Paste sample input here..."
                />
              </div>

              <div className="run-controls">
                <label className="timeout-label">
                  Timeout (ms)
                  <input
                    type="number"
                    min={500}
                    max={10000}
                    step={500}
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(Number(e.target.value) || 2500)}
                  />
                </label>

                {!isRunning ? (
                  <>
                    <button className="btn btn-secondary" onClick={handleRunBoth}>
                      <Play size={16} />
                      Run Once
                    </button>
                    <button className="btn btn-primary" onClick={handleBreakIt}>
                      <Zap size={16} />
                      Break it
                    </button>
                  </>
                ) : (
                  <button className="btn btn-coral" onClick={handleStop}>
                    <Square size={16} />
                    Stop
                  </button>
                )}
              </div>
            </section>

            {testTiles.length > 0 && (
              <section className="tiles-section">
                <div className="results-header">
                  <h2>Test Suite (Edge Cases &amp; Random)</h2>
                </div>
                <div className="tiles-grid">
                  {testTiles.map((tile) => (
                    <motion.div
                      key={tile.id}
                      layout
                      initial={{ opacity: 0, scale: 0.95 }}
                      animate={{ opacity: 1, scale: 1 }}
                      className={`test-tile tile-${tile.status}`}
                    >
                      <span className="tile-label">{tile.label}</span>
                      <span className="tile-status">
                        {tile.status === 'running' && <Loader2 size={13} className="spin" />}
                        {tile.status === 'pass' && <CheckCircle2 size={13} />}
                        {tile.status === 'fail' && <XCircle size={13} />}
                      </span>
                    </motion.div>
                  ))}
                </div>
              </section>
            )}

            {(shrinkSteps.length > 0 || isShrinking) && (
              <section className="shrinker-section">
                <div className="results-header">
                  <h2>
                    <Shrink size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
                    Shrinker ({shrinkSteps.length} {shrinkSteps.length === 1 ? 'step' : 'steps'})
                  </h2>
                  {isShrinking && (
                    <span className="status-pill status-loading">
                      <Loader2 size={13} className="spin" /> Shrinking failing input…
                    </span>
                  )}
                </div>
                <div className="shrink-progress-bar">
                  <div
                    className="shrink-progress-fill"
                    style={{ width: isShrinking ? '65%' : '100%' }}
                  />
                </div>
                <div className="shrink-steps-list">
                  {shrinkSteps.map((s) => (
                    <motion.div
                      key={s.step}
                      initial={{ opacity: 0, x: -10 }}
                      animate={{ opacity: 1, x: 0 }}
                      className="shrink-step-card"
                    >
                      <div className="shrink-step-meta">
                        <span>Step {s.step}</span>
                        <span>{s.description}</span>
                      </div>
                      <pre className="shrink-step-pre">{s.stdin}</pre>
                    </motion.div>
                  ))}
                </div>
              </section>
            )}

            {autopsy && (
              <section className="autopsy-section">
                <div className="results-header">
                  <h2>Autopsy (Smallest Failing Case · seed {autopsy.seed})</h2>
                </div>
                <div className="autopsy-input-box">
                  <div className="card-header">Smallest Failing Input</div>
                  <pre className="stdout-pre" style={{ padding: 12 }}>
                    {autopsy.smallestStdin}
                  </pre>
                </div>
                <div className="results-grid">
                  <ResultCard title="Your Output" result={autopsy.userResult} />
                  <ResultCard
                    title="Expected Output (Reference)"
                    result={autopsy.refResult}
                  />
                </div>

                <div className="save-session-bar">
                  <select
                    value={selectedBugTag}
                    onChange={(e) => setSelectedBugTag(e.target.value as BugTag)}
                  >
                    <option value="boundary">boundary</option>
                    <option value="overflow or large values">overflow or large values</option>
                    <option value="off by one">off by one</option>
                    <option value="initialisation">initialisation</option>
                    <option value="wrong greedy choice">wrong greedy choice</option>
                    <option value="too slow">too slow</option>
                  </select>
                  <button
                    className="btn btn-secondary"
                    onClick={() => {
                      const next = saveSession({
                        id: `sess-${Date.now()}`,
                        timestamp: Date.now(),
                        problemTitle: problem.title,
                        smallestStdin: autopsy.smallestStdin,
                        seed: autopsy.seed,
                        bugTag: selectedBugTag,
                        userCode,
                        refCode,
                      });
                      setHistory(next);
                      setSavedNotice(true);
                      setTimeout(() => setSavedNotice(false), 2500);
                    }}
                  >
                    <BookmarkPlus size={15} />
                    {savedNotice ? 'Saved to My Patterns!' : 'Save to My Patterns'}
                  </button>
                </div>

                <div className="coach-box">
                  <div className="coach-actions">
                    <button
                      className="btn btn-secondary"
                      disabled={coachLoading !== null}
                      onClick={() => handleAskCoach('hint1')}
                    >
                      <Lightbulb size={15} />
                      {coachLoading === 'hint1' ? 'Loading…' : 'Hint 1'}
                    </button>
                    {coachResponses.hint1 && (
                      <button
                        className="btn btn-secondary"
                        disabled={coachLoading !== null}
                        onClick={() => handleAskCoach('hint2')}
                      >
                        <Lightbulb size={15} />
                        {coachLoading === 'hint2' ? 'Loading…' : 'Hint 2'}
                      </button>
                    )}
                    {coachResponses.hint2 && (
                      <button
                        className="btn btn-secondary"
                        disabled={coachLoading !== null}
                        onClick={() => handleAskCoach('hint3')}
                      >
                        <Lightbulb size={15} />
                        {coachLoading === 'hint3' ? 'Loading…' : 'Hint 3'}
                      </button>
                    )}
                    {coachResponses.hint3 && (
                      <button
                        className="btn btn-primary"
                        disabled={coachLoading !== null}
                        onClick={() => handleAskCoach('solution')}
                      >
                        {coachLoading === 'solution' ? 'Loading…' : 'Show Solution'}
                      </button>
                    )}
                    <button
                      className="btn btn-secondary"
                      disabled={coachLoading !== null}
                      onClick={() => handleAskCoach('analysis')}
                    >
                      <Cpu size={15} />
                      {coachLoading === 'analysis' ? 'Analyzing…' : 'Analyze Complexity'}
                    </button>
                  </div>

                  {coachError && (
                    <div className="banner-error">
                      <AlertTriangle size={15} />
                      <span>{coachError}</span>
                    </div>
                  )}

                  {(['hint1', 'hint2', 'hint3', 'solution', 'analysis'] as CoachMode[]).map(
                    (m) => {
                      const r = coachResponses[m];
                      if (!r) return null;
                      return (
                        <div key={m} className="coach-card">
                          <div className="card-header">
                            <span>{m.toUpperCase()}</span>
                            {r.confidence && (
                              <span className="timing">confidence: {r.confidence}</span>
                            )}
                          </div>
                          <div className="coach-card-body">
                            <p>{r.message}</p>
                            {m === 'analysis' && (
                              <div className="analysis-meta">
                                {r.time_complexity && (
                                  <span>Time: {r.time_complexity}</span>
                                )}
                                {r.space_complexity && (
                                  <span>Space: {r.space_complexity}</span>
                                )}
                                {r.tle_risk && <span>TLE Risk: {r.tle_risk}</span>}
                                {r.lines?.length > 0 && (
                                  <span>Dominant lines: {r.lines.join(', ')}</span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    }
                  )}
                </div>
              </section>
            )}

            {(userResult || refResult) && !autopsy && (
              <section className="results-section">
                <div className="results-header">
                  <h2>Single Run Results</h2>
                  {userResult && refResult && (
                    <div
                      className={`verdict-pill ${
                        outputsMatch ? 'verdict-pass' : 'verdict-fail'
                      }`}
                    >
                      {outputsMatch ? (
                        <>
                          <CheckCircle2 size={15} /> Outputs Match
                        </>
                      ) : (
                        <>
                          <XCircle size={15} /> Mismatch or Error
                        </>
                      )}
                    </div>
                  )}
                </div>

                <div className="results-grid">
                  <ResultCard title="Your Output" result={userResult} />
                  <ResultCard title="Expected Output (Reference)" result={refResult} />
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function ResultCard({ title, result }: { title: string; result: RunResult | null }) {
  if (!result) {
    return (
      <div className="result-card">
        <div className="card-header">{title}</div>
        <div className="result-body muted">Waiting…</div>
      </div>
    );
  }

  return (
    <div className={`result-card ${result.error ? 'result-error' : ''}`}>
      <div className="card-header">
        <span>{title}</span>
        <span className="timing">{result.durationMs} ms</span>
      </div>
      <div className="result-body">
        {result.error ? (
          <pre className="error-pre">{result.error}</pre>
        ) : (
          <pre className="stdout-pre">{result.stdout || '(empty stdout)'}</pre>
        )}
        {result.stderr && <pre className="stderr-pre">{result.stderr}</pre>}
      </div>
    </div>
  );
}

export default App;
