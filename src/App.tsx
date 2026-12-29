import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  Play,
  Square,
  CheckCircle2,
  XCircle,
  Loader2,
  AlertTriangle,
  Zap,
  Shrink,
  Lightbulb,
  Cpu,
  RotateCcw,
  ArrowRight,
  ArrowLeft,
} from 'lucide-react';
import { pyodideRunner, type RunResult, type WorkerStatus } from './lib/pyodideRunner';
import {
  type ConstraintSchema,
  generateInputFromSchema,
  generateTestSuite,
  parseConstraintsHeuristic,
} from './lib/schema';
import { shrinkFailingInput, type ShrinkStep } from './lib/shrinker';
import { requestCoach, type CoachMode, type CoachResponse } from './lib/aiCoach';
import {
  type BugSession,
  loadHistory,
  saveSession,
  clearHistory,
} from './lib/history';
import {
  classifyComparisonResult,
  evaluateCaseWithReference,
} from './lib/testRunner';
import { extractQuestionDetails } from './lib/questionExtractor';
import {
  BUGGY_EXAMPLE_STATE,
  type ProblemInputState,
  type WorkflowStep,
  getLanguageLabel,
  getStarterCode,
} from './lib/types';
import { AddCodeScreen } from './components/AddCodeScreen';
import { SpeedLabPanel } from './components/SpeedLabPanel';
import { PatternsPanel } from './components/PatternsPanel';
import './App.css';

const INTERNAL_GENERATOR_SEED = 42;

const INITIAL_INPUT_STATE: ProblemInputState = {
  title: 'Custom Problem',
  studentCode: getStarterCode('python', 'student'),
  studentLang: 'python',
  mode: 'correct_code',
  correctCode: getStarterCode('python', 'correct'),
  correctLang: 'python',
  questionText: '',
  inputFormatAndConstraints: '',
  outputFormat: '',
  timeLimitSec: 1,
  questionExtracted: false,
  questionConfirmed: false,
  ambiguities: [],
  examplesDetected: false,
};

interface TestTile {
  id: string;
  label: string;
  kind: 'edge' | 'random';
  stdin: string;
  status: 'pending' | 'running' | 'pass' | 'fail';
}

interface AutopsyState {
  smallestStdin: string;
  userResult: RunResult;
  refResult: RunResult;
  inferredCategory: 'boundary' | 'off by one';
}

interface ReferenceProblemState {
  message: string;
  stdin: string;
  refResult: RunResult;
}

function buildInternalSchema(constraintsText: string): ConstraintSchema {
  const parsed = parseConstraintsHeuristic(constraintsText);
  return {
    fields: [
      {
        id: 'arr-1',
        name: 'nums',
        type: 'array',
        lengthMin: parsed.lengthMin ?? 1,
        lengthMax: parsed.lengthMax ?? 20,
        valMin: parsed.valMin ?? -20,
        valMax: parsed.valMax ?? 20,
        includeNPrefix: true,
        allowDuplicates: true,
      },
    ],
  };
}

const STEPS: Array<{ id: WorkflowStep; num: string; label: string }> = [
  { id: 'add_code', num: '1', label: 'Add code' },
  { id: 'break_it', num: '2', label: 'Break it' },
  { id: 'understand', num: '3', label: 'Understand' },
];

export function App() {
  const [step, setStep] = useState<WorkflowStep>('add_code');
  const [inputState, setInputState] = useState<ProblemInputState>(INITIAL_INPUT_STATE);

  const [isExtracting, setIsExtracting] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [inputValidationError, setInputValidationError] = useState<string | null>(null);

  const [customTestInput, setCustomTestInput] = useState('');
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus>(pyodideRunner.getStatus());
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [progressText, setProgressText] = useState<string>('');
  const [runnerNotice, setRunnerNotice] = useState<string | null>(null);

  const [userResult, setUserResult] = useState<RunResult | null>(null);
  const [refResult, setRefResult] = useState<RunResult | null>(null);

  const [testTiles, setTestTiles] = useState<TestTile[]>([]);
  const [shrinkSteps, setShrinkSteps] = useState<ShrinkStep[]>([]);
  const [isShrinking, setIsShrinking] = useState(false);
  const [autopsy, setAutopsy] = useState<AutopsyState | null>(null);
  const [referenceProblem, setReferenceProblem] = useState<ReferenceProblemState | null>(null);
  const runAbortRef = useRef<AbortController | null>(null);

  const [coachResponses, setCoachResponses] = useState<Partial<Record<CoachMode, CoachResponse>>>({});
  const [coachLoading, setCoachLoading] = useState<CoachMode | null>(null);
  const [coachError, setCoachError] = useState<string | null>(null);

  const [history, setHistory] = useState<BugSession[]>(() => loadHistory());

  const internalSchema = useMemo(
    () => buildInternalSchema(inputState.inputFormatAndConstraints),
    [inputState.inputFormatAndConstraints]
  );

  const effectiveTimeoutMs = useMemo(
    () => Math.max(250, Math.round(inputState.timeLimitSec * 1000)),
    [inputState.timeLimitSec]
  );

  useEffect(() => {
    const unsub = pyodideRunner.onStatusChange((status, err) => {
      setWorkerStatus(status);
      setWorkerError(err ?? null);
    });
    pyodideRunner.warmup();
    return unsub;
  }, []);

  const createRunSignal = (): AbortSignal => {
    runAbortRef.current?.abort();
    const controller = new AbortController();
    runAbortRef.current = controller;
    return controller.signal;
  };

  const resetRunOutputs = () => {
    setTestTiles([]);
    setShrinkSteps([]);
    setAutopsy(null);
    setReferenceProblem(null);
    setUserResult(null);
    setRefResult(null);
    setCoachResponses({});
    setCoachError(null);
    setProgressText('');
    setRunnerNotice(null);
  };

  const handleExtractQuestion = async (stateSnapshot = inputState): Promise<boolean> => {
    setExtractError(null);
    setInputValidationError(null);
    setIsExtracting(true);
    try {
      const extracted = await extractQuestionDetails(stateSnapshot.questionText);
      setInputState((prev) => ({
        ...prev,
        inputFormatAndConstraints: extracted.inputFormatAndConstraints,
        outputFormat: extracted.outputFormat,
        timeLimitSec: extracted.timeLimitSec,
        ambiguities: extracted.ambiguities,
        examplesDetected: extracted.examplesDetected,
        questionExtracted: true,
        questionConfirmed: extracted.ambiguities.length === 0,
      }));
      return true;
    } catch (err) {
      setExtractError(
        err instanceof Error
          ? err.message
          : 'Failed to read the question. Check your connection or switch to "I have correct code".'
      );
      return false;
    } finally {
      setIsExtracting(false);
    }
  };

  const runBreakPipeline = async (stateToRun: ProblemInputState) => {
    const signal = createRunSignal();
    const schemaToRun = buildInternalSchema(stateToRun.inputFormatAndConstraints);
    const timeoutMs = Math.max(250, Math.round(stateToRun.timeLimitSec * 1000));

    resetRunOutputs();
    setCustomTestInput((prev) =>
      prev.trim() ? prev : generateInputFromSchema(schemaToRun, INTERNAL_GENERATOR_SEED, 'random')
    );

    if (stateToRun.mode === 'full_question') {
      setRunnerNotice(
        'Automatic brute-force generation from a full question will be added in Phase 4. Switch to "I have correct code" or click "Try a buggy example" to run live Python comparisons now.'
      );
      return;
    }

    if (stateToRun.studentLang !== 'python' || stateToRun.correctLang !== 'python') {
      setRunnerNotice(
        `Multi-language execution (${getLanguageLabel(stateToRun.studentLang)} / ${getLanguageLabel(stateToRun.correctLang)}) via Judge0 will be enabled in Phase 3. Python solutions run in your browser right now.`
      );
      return;
    }

    setIsRunning(true);

    const suite = generateTestSuite(schemaToRun, INTERNAL_GENERATOR_SEED, 12);
    const initialTiles: TestTile[] = suite.map((t) => ({
      id: t.id,
      label: t.label,
      kind: t.kind,
      stdin: t.stdin,
      status: 'pending',
    }));
    setTestTiles(initialTiles);

    const runCode = (code: string, input: string, limit: number, sig?: AbortSignal) =>
      pyodideRunner.run(code, input, limit, sig);

    try {
      for (let i = 0; i < suite.length; i++) {
        if (signal.aborted) break;
        const tc = suite[i];
        setProgressText(`Testing ${i + 1} of ${suite.length} (${tc.label})`);
        setTestTiles((prev) =>
          prev.map((t, idx) => (idx === i ? { ...t, status: 'running' } : t))
        );

        const cmp = await evaluateCaseWithReference(
          runCode,
          stateToRun.studentCode,
          stateToRun.correctCode,
          tc.stdin,
          timeoutMs,
          signal
        );

        if (signal.aborted || cmp.kind === 'cancelled') {
          setProgressText('Stopped.');
          setTestTiles((prev) =>
            prev.map((t, idx) => (idx === i ? { ...t, status: 'pending' } : t))
          );
          break;
        }

        if (cmp.kind === 'reference_problem') {
          setTestTiles((prev) =>
            prev.map((t, idx) => (idx === i ? { ...t, status: 'pending' } : t))
          );
          setReferenceProblem({
            message: cmp.message ?? 'Working solution failed.',
            stdin: tc.stdin,
            refResult: cmp.rRes,
          });
          setCustomTestInput(tc.stdin);
          setProgressText('Stopped: issue found in the working solution (reference problem).');
          break;
        }

        const fails = cmp.kind === 'student_fail';
        setTestTiles((prev) =>
          prev.map((t, idx) =>
            idx === i ? { ...t, status: fails ? 'fail' : 'pass' } : t
          )
        );

        if (fails) {
          setIsShrinking(true);
          setProgressText(`Found failing case (${tc.label}) — shrinking to smallest input…`);
          let latestU = cmp.uRes;
          let latestR = cmp.rRes;

          const { smallestStdin } = await shrinkFailingInput(
            tc.stdin,
            schemaToRun,
            async (candidateStdin) => {
              if (signal.aborted) return false;
              const res = await evaluateCaseWithReference(
                runCode,
                stateToRun.studentCode,
                stateToRun.correctCode,
                candidateStdin,
                timeoutMs,
                signal
              );
              if (signal.aborted || res.kind === 'cancelled') return false;
              if (res.kind === 'reference_problem') return false;
              if (res.kind === 'student_fail') {
                latestU = res.uRes;
                latestR = res.rRes;
                return true;
              }
              return false;
            },
            (s) => {
              if (!signal.aborted) {
                setShrinkSteps((prev) => [...prev, s]);
              }
            },
            signal
          );

          setIsShrinking(false);
          if (signal.aborted) {
            setProgressText('Stopped.');
            break;
          }

          const inferredCategory = tc.kind === 'edge' ? 'boundary' : 'off by one';
          setAutopsy({
            smallestStdin,
            userResult: latestU,
            refResult: latestR,
            inferredCategory,
          });
          setCustomTestInput(smallestStdin);
          setProgressText('Found smallest failing input. Open Understand to inspect the report and hints.');

          const updatedHistory = saveSession({
            id: `sess-${Date.now()}`,
            timestamp: Date.now(),
            problemTitle: stateToRun.title || 'Custom Problem',
            smallestStdin,
            seed: INTERNAL_GENERATOR_SEED,
            bugTag: inferredCategory,
            userCode: stateToRun.studentCode,
            refCode: stateToRun.correctCode,
          });
          setHistory(updatedHistory);
          break;
        }

        if (i === suite.length - 1) {
          setProgressText(`Passed all ${suite.length} generated tests.`);
        }
      }
    } finally {
      if (runAbortRef.current?.signal === signal) {
        runAbortRef.current = null;
      }
      setIsRunning(false);
      setIsShrinking(false);
    }
  };

  const handleStartBreakIt = async () => {
    setInputValidationError(null);

    if (!inputState.studentCode.trim()) {
      setInputValidationError('Paste your solution before running tests.');
      return;
    }

    if (inputState.mode === 'correct_code') {
      if (!inputState.correctCode.trim()) {
        setInputValidationError('Paste a working solution to compare outputs against, or switch to "I have the full question".');
        return;
      }
      if (!inputState.inputFormatAndConstraints.trim()) {
        setInputValidationError('Describe the input format and constraints so we know what valid inputs look like.');
        return;
      }
      if (!inputState.outputFormat.trim()) {
        setInputValidationError('Describe the expected output format.');
        return;
      }
    } else {
      if (!inputState.questionText.trim()) {
        setInputValidationError('Paste the full question first.');
        return;
      }
      if (!inputState.questionExtracted) {
        const ok = await handleExtractQuestion(inputState);
        if (ok) {
          setInputValidationError(
            'Review the extracted rules below and confirm them, then click "Break my code" again.'
          );
        }
        return;
      }
      if (!inputState.questionConfirmed) {
        setInputValidationError(
          'Confirm the extracted input format, output format, and time limit (or clarify any flagged ambiguities) before continuing.'
        );
        return;
      }
    }

    setStep('break_it');
    await runBreakPipeline(inputState);
  };

  const handleTryBuggyExample = () => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setExtractError(null);
    setInputValidationError(null);
    setInputState(BUGGY_EXAMPLE_STATE);
    setStep('break_it');
    void runBreakPipeline(BUGGY_EXAMPLE_STATE);
  };

  const handleRunSingleInput = async () => {
    if (inputState.mode === 'full_question') {
      setRunnerNotice(
        'Full-question brute-force comparison will be enabled in Phase 4. Switch to "I have correct code" to test single inputs right now.'
      );
      return;
    }
    if (inputState.studentLang !== 'python' || inputState.correctLang !== 'python') {
      setRunnerNotice(
        `Server execution for ${getLanguageLabel(inputState.studentLang)} / ${getLanguageLabel(inputState.correctLang)} will be enabled in Phase 3.`
      );
      return;
    }

    const signal = createRunSignal();
    setIsRunning(true);
    setUserResult(null);
    setRefResult(null);
    setReferenceProblem(null);
    setRunnerNotice(null);
    try {
      const uRes = await pyodideRunner.run(
        inputState.studentCode,
        customTestInput,
        effectiveTimeoutMs,
        signal
      );
      if (signal.aborted || uRes.cancelled) return;
      setUserResult(uRes);

      const rRes = await pyodideRunner.run(
        inputState.correctCode,
        customTestInput,
        effectiveTimeoutMs,
        signal
      );
      if (signal.aborted || rRes.cancelled) return;
      setRefResult(rRes);

      if (rRes.error || rRes.timedOut) {
        const cmp = classifyComparisonResult(uRes, rRes);
        setReferenceProblem({
          message: cmp.message ?? 'Working solution failed.',
          stdin: customTestInput,
          refResult: rRes,
        });
      }
    } finally {
      if (runAbortRef.current?.signal === signal) {
        runAbortRef.current = null;
      }
      setIsRunning(false);
    }
  };

  const handleStop = () => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    pyodideRunner.terminate();
    setIsRunning(false);
    setIsShrinking(false);
    setProgressText('Stopped.');
  };

  const handleAskCoach = async (mode: CoachMode) => {
    setCoachLoading(mode);
    setCoachError(null);
    try {
      const res = await requestCoach({
        mode,
        problemStatement:
          inputState.mode === 'full_question'
            ? inputState.questionText
            : `Output format: ${inputState.outputFormat}`,
        constraints: inputState.inputFormatAndConstraints,
        timeLimitSec: inputState.timeLimitSec,
        studentCode: inputState.studentCode,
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

  const singleComparison =
    userResult && refResult
      ? classifyComparisonResult(userResult, refResult)
      : null;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">&lt;/&gt;</div>
          <div className="brand-text">
            <span className="brand-title">Break My Code</span>
            <span className="brand-sub">Find the smallest case that breaks your code</span>
          </div>
        </div>

        <nav className="progress-stepper" aria-label="Workflow steps">
          {STEPS.map((s, idx) => {
            const isCurrent = step === s.id;
            const currentIdx = STEPS.findIndex((item) => item.id === step);
            const isDone = idx < currentIdx;
            return (
              <button
                key={s.id}
                type="button"
                aria-current={isCurrent ? 'step' : undefined}
                className={`step-pill ${isCurrent ? 'active' : ''} ${
                  isDone ? 'done' : ''
                }`}
                onClick={() => setStep(s.id)}
              >
                <span className="step-num">{s.num}</span>
                <span>{s.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="topbar-actions">
          <div className={`status-pill status-${workerStatus}`}>
            {workerStatus === 'loading' && <Loader2 size={14} className="spin" />}
            {workerStatus === 'ready' && <CheckCircle2 size={14} />}
            {workerStatus === 'error' && <AlertTriangle size={14} />}
            <span>
              {workerStatus === 'idle' && 'Python Idle'}
              {workerStatus === 'loading' && 'Loading Python…'}
              {workerStatus === 'ready' && 'Python Ready'}
              {workerStatus === 'error' && 'Worker Error'}
            </span>
          </div>

          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              handleStop();
              resetRunOutputs();
              setStep('add_code');
            }}
          >
            <RotateCcw size={14} />
            Reset
          </button>
        </div>
      </header>

      {workerError && (
        <div className="banner-error" role="alert">
          <AlertTriangle size={16} />
          <span>Browser Python runtime failed to load: {workerError}</span>
        </div>
      )}

      <main className="main-content">
        {step === 'add_code' && (
          <AddCodeScreen
            input={inputState}
            onChange={(next) => {
              setInputValidationError(null);
              setInputState(next);
            }}
            isExtracting={isExtracting}
            extractError={extractError}
            validationError={inputValidationError}
            onExtractQuestion={() => handleExtractQuestion(inputState)}
            onStartBreakIt={() => {
              void handleStartBreakIt();
            }}
            onTryBuggyExample={handleTryBuggyExample}
          />
        )}

        {step === 'break_it' && (
          <div className="step-stack">
            <div className="step-top-row">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setStep('add_code')}
              >
                <ArrowLeft size={15} />
                Back to Add code
              </button>

              <div className="step-status-wrap" aria-live="polite">
                {progressText && <span className="progress-badge">{progressText}</span>}
              </div>

              {isRunning ? (
                <button type="button" className="btn btn-coral" onClick={handleStop}>
                  <Square size={16} />
                  Stop
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setStep('understand')}
                >
                  Understand results
                  <ArrowRight size={16} />
                </button>
              )}
            </div>

            {runnerNotice && (
              <div className="banner-warning" role="status">
                <AlertTriangle size={16} />
                <span>{runnerNotice}</span>
              </div>
            )}

            {referenceProblem && (
              <section className="results-section" aria-live="polite">
                <div className="banner-error" role="alert">
                  <AlertTriangle size={16} />
                  <div>
                    <strong>Reference problem:</strong> {referenceProblem.message} Your code was not blamed for this failure.
                  </div>
                </div>
                <div className="results-grid">
                  <div className="result-card">
                    <div className="card-header">Program Input That Failed Working Solution</div>
                    <div className="result-body">
                      <pre className="stdout-pre">{referenceProblem.stdin || '(empty input)'}</pre>
                    </div>
                  </div>
                  <ResultCard title="Working Solution Output" result={referenceProblem.refResult} />
                </div>
              </section>
            )}

            {testTiles.length > 0 && (
              <section className="tiles-section">
                <div className="results-header">
                  <h2>Generated Checks</h2>
                  {!isRunning && (
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => {
                        void runBreakPipeline(inputState);
                      }}
                    >
                      <Zap size={14} />
                      Run checks again
                    </button>
                  )}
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
                    Minimal Input Finder ({shrinkSteps.length}{' '}
                    {shrinkSteps.length === 1 ? 'step' : 'steps'})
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

            <section className="controls-bar">
              <div className="stdin-box">
                <div className="stdin-label-row">
                  <label htmlFor="program-input-box">Try one program input</label>
                  <span className="muted" style={{ fontSize: '0.78rem' }}>
                    Time limit: {inputState.timeLimitSec}s
                  </span>
                </div>
                <textarea
                  id="program-input-box"
                  rows={3}
                  value={customTestInput}
                  onChange={(e) => setCustomTestInput(e.target.value)}
                  placeholder="Paste one test input here to check your output vs the working solution..."
                />
              </div>
              <div className="run-controls">
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={isRunning}
                  onClick={() => {
                    void handleRunSingleInput();
                  }}
                >
                  <Play size={15} />
                  Run this input
                </button>
              </div>
            </section>

            {(userResult || refResult) && !autopsy && !referenceProblem && (
              <section className="results-section">
                <div className="results-header">
                  <h2>Single Input Results</h2>
                  {singleComparison && (
                    <div
                      className={`verdict-pill ${
                        singleComparison.kind === 'pass'
                          ? 'verdict-pass'
                          : 'verdict-fail'
                      }`}
                    >
                      {singleComparison.kind === 'pass' ? (
                        <>
                          <CheckCircle2 size={15} /> Outputs Match
                        </>
                      ) : singleComparison.kind === 'reference_problem' ? (
                        <>
                          <AlertTriangle size={15} /> Reference problem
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
                  <ResultCard title="Expected Output (Working Solution)" result={refResult} />
                </div>
              </section>
            )}
          </div>
        )}

        {step === 'understand' && (
          <div className="step-stack">
            <div className="step-top-row">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setStep('break_it')}
              >
                <ArrowLeft size={15} />
                Back to Break it
              </button>

              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setStep('add_code')}
              >
                Test another solution
                <ArrowRight size={15} />
              </button>
            </div>

            {autopsy ? (
              <section className="autopsy-section">
                <div className="results-header">
                  <h2>Smallest Failing Case</h2>
                </div>
                <div className="autopsy-input-box">
                  <div className="card-header">Smallest Failing Program Input</div>
                  <pre className="stdout-pre" style={{ padding: 12 }}>
                    {autopsy.smallestStdin}
                  </pre>
                </div>
                <div className="results-grid">
                  <ResultCard title="Your Output" result={autopsy.userResult} />
                  <ResultCard
                    title="Expected Output (Working Solution)"
                    result={autopsy.refResult}
                  />
                </div>

                <div className="coach-box">
                  <div className="coach-actions">
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={coachLoading !== null}
                      onClick={() => handleAskCoach('hint1')}
                    >
                      <Lightbulb size={15} />
                      {coachLoading === 'hint1' ? 'Loading…' : 'Hint 1'}
                    </button>
                    {coachResponses.hint1 && (
                      <button
                        type="button"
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
                        type="button"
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
                        type="button"
                        className="btn btn-primary"
                        disabled={coachLoading !== null}
                        onClick={() => handleAskCoach('solution')}
                      >
                        {coachLoading === 'solution' ? 'Loading…' : 'Show Fix'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={coachLoading !== null}
                      onClick={() => handleAskCoach('analysis')}
                    >
                      <Cpu size={15} />
                      {coachLoading === 'analysis' ? 'Analyzing…' : 'Analyze Complexity'}
                    </button>
                  </div>

                  {coachError && (
                    <div className="banner-error" role="alert">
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
                            <span>{m === 'solution' ? 'SUGGESTED FIX' : m.toUpperCase()}</span>
                            {r.confidence && (
                              <span className="timing">confidence: {r.confidence}</span>
                            )}
                          </div>
                          <div className="coach-card-body">
                            <p>{r.message}</p>
                            {m === 'analysis' && (
                              <div className="analysis-meta">
                                {r.time_complexity && <span>Time: {r.time_complexity}</span>}
                                {r.space_complexity && <span>Space: {r.space_complexity}</span>}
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
            ) : (
              <div className="setup-card">
                <div className="card-body">
                  <p className="muted" style={{ margin: 0 }}>
                    {testTiles.length > 0
                      ? 'No failing test case was found in this run.'
                      : 'Run tests in Step 2 ("Break it") to see the failing case, hints, and runtime breakdown here.'}
                  </p>
                </div>
              </div>
            )}

            <SpeedLabPanel
              userCode={inputState.studentCode}
              schema={internalSchema}
              timeLimitSec={inputState.timeLimitSec}
              seed={INTERNAL_GENERATOR_SEED}
            />

            <PatternsPanel
              history={history}
              onReopenSession={(s) => {
                setInputState((prev) => ({
                  ...prev,
                  title: s.problemTitle,
                  studentCode: s.userCode,
                  studentLang: 'python',
                  mode: 'correct_code',
                  correctCode: s.refCode,
                  correctLang: 'python',
                }));
                setCustomTestInput(s.smallestStdin);
                setStep('add_code');
              }}
              onClearHistory={() => {
                clearHistory();
                setHistory([]);
              }}
            />
          </div>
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
          <pre className="stdout-pre">{result.stdout || '(empty output)'}</pre>
        )}
        {result.stderr && <pre className="stderr-pre">{result.stderr}</pre>}
      </div>
    </div>
  );
}

export default App;
