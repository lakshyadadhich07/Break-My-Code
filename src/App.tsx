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
  type BatchRunOptions,
  Judge0QuotaError,
  Judge0ServiceError,
  SHRINK_RESERVE_RUNS,
  judge0Runner,
} from './lib/judge0Client';
import {
  detectCodeStyle,
  extractMethodSignature,
} from './lib/codeStyle';
import { buildLeetCodeDriver } from './lib/driverGenerator';
import {
  ERROR_CATEGORY_LABELS,
  type ErrorCategory,
  type FailureEvidence,
  classifyErrorCategory,
  getShrinkFailureSignature,
} from './lib/errorClassifier';
import { shrinkFailingInput, type ShrinkStep } from './lib/shrinker';
import { requestCoach, type CoachMode, type CoachResponse } from './lib/aiCoach';
import {
  type BugSession,
  loadHistory,
  saveSession,
  clearHistory,
} from './lib/history';
import {
  EMPTY_OUTPUT_MESSAGE,
  type OutputCheckerFn,
  classifyComparisonResult,
  evaluateCaseWithReference,
} from './lib/testRunner';
import {
  generateMaxStressCases,
  generateValidatedSuite,
  requestTestPlan,
  runCheckerInWorker,
  runValidatorInWorker,
} from './lib/testPlanner';
import { resolveBruteForceCode, verifyPlanExamples } from './lib/fullQuestion';
import { extractQuestionDetails } from './lib/questionExtractor';
import {
  BUGGY_EXAMPLE_STATE,
  type ProblemInputState,
  type SupportedLanguage,
  type TestPlan,
  type WorkflowStep,
  getStarterCode,
} from './lib/types';
import { AddCodeScreen } from './components/AddCodeScreen';
import { SpeedLabPanel } from './components/SpeedLabPanel';
import { PatternsPanel } from './components/PatternsPanel';
import './App.css';

const INITIAL_INPUT_STATE: ProblemInputState = {
  title: 'Custom Problem',
  studentCode: getStarterCode('python', 'student', 'codeforces'),
  studentLang: 'python',
  studentStyle: 'codeforces',
  studentStyleManual: false,
  mode: 'correct_code',
  correctCode: getStarterCode('python', 'correct', 'codeforces'),
  correctLang: 'python',
  correctStyle: 'codeforces',
  correctStyleManual: false,
  questionText: '',
  inputFormatAndConstraints: '',
  outputFormat: '',
  timeLimitSec: 1,
  examples: [],
  questionExtracted: false,
  questionConfirmed: false,
  ambiguities: [],
  examplesDetected: false,
  methodSignature: null,
  signatureConfirmed: false,
  demoTestPlan: null,
};

interface TestTile {
  id: string;
  label: string;
  kind: 'edge' | 'random' | 'stress';
  stdin: string;
  status: 'pending' | 'running' | 'pass' | 'fail' | 'empty_output';
}

interface AutopsyState {
  smallestStdin: string;
  userResult: RunResult;
  refResult: RunResult;
  category: ErrorCategory;
  categoryReason: string;
  unverifiedReference?: boolean;
  maxStressOnly?: boolean;
}

interface ReferenceProblemState {
  message: string;
  stdin: string;
  refResult: RunResult;
}

const STEPS: Array<{ id: WorkflowStep; num: string; label: string }> = [
  { id: 'add_code', num: '1', label: 'Add code' },
  { id: 'break_it', num: '2', label: 'Break it' },
  { id: 'understand', num: '3', label: 'Understand' },
];

function resolveExecutablePrograms(state: ProblemInputState): {
  ok: boolean;
  studentExecCode: string;
  studentLang: SupportedLanguage;
  refExecCode: string;
  refLang: SupportedLanguage;
  error?: string;
} {
  let studentExecCode = state.studentCode;
  if (state.studentStyle === 'leetcode') {
    const sig =
      state.methodSignature ??
      extractMethodSignature(state.studentCode, state.studentLang, state.outputFormat);
    if (!sig) {
      return {
        ok: false,
        studentExecCode: '',
        studentLang: state.studentLang,
        refExecCode: '',
        refLang: state.correctLang,
        error: 'Could not extract a LeetCode method signature from your code.',
      };
    }
    const built = buildLeetCodeDriver(state.studentCode, state.studentLang, sig);
    if (!built.supported) {
      return {
        ok: false,
        studentExecCode: '',
        studentLang: state.studentLang,
        refExecCode: '',
        refLang: state.correctLang,
        error: built.unsupportedReason || 'Unsupported LeetCode signature.',
      };
    }
    studentExecCode = built.wrappedCode;
  }

  if (state.mode === 'full_question') {
    return {
      ok: true,
      studentExecCode,
      studentLang: state.studentLang,
      refExecCode: '',
      refLang: 'python',
    };
  }

  let refExecCode = state.correctCode;
  if (state.correctStyle === 'leetcode') {
    const detectedRefSig = extractMethodSignature(
      state.correctCode,
      state.correctLang,
      state.outputFormat
    );
    const sig =
      detectedRefSig && detectedRefSig.unsupportedTypes.length === 0
        ? detectedRefSig
        : state.methodSignature;
    if (!sig) {
      return {
        ok: false,
        studentExecCode,
        studentLang: state.studentLang,
        refExecCode: '',
        refLang: state.correctLang,
        error: 'Could not extract a LeetCode method signature from the working code.',
      };
    }
    const builtRef = buildLeetCodeDriver(state.correctCode, state.correctLang, sig);
    if (!builtRef.supported) {
      return {
        ok: false,
        studentExecCode,
        studentLang: state.studentLang,
        refExecCode: '',
        refLang: state.correctLang,
        error: builtRef.unsupportedReason || 'Unsupported working-code LeetCode signature.',
      };
    }
    refExecCode = builtRef.wrappedCode;
  }

  return {
    ok: true,
    studentExecCode,
    studentLang: state.studentLang,
    refExecCode,
    refLang: state.correctLang,
  };
}

async function compileProgram(
  lang: SupportedLanguage,
  code: string,
  timeLimitSec: number,
  signal?: AbortSignal
): Promise<RunResult> {
  if (lang === 'python') {
    const syntaxCheck = `import sys\ntry:\n    compile(${JSON.stringify(code)}, "<solution>", "exec")\nexcept SyntaxError as e:\n    print(f"SyntaxError: {e}", file=sys.stderr)\n    sys.exit(1)\n`;
    const res = await pyodideRunner.run(syntaxCheck, '', 2000, signal);
    if (res.cancelled) return res;
    if (res.error || res.stderr.trim()) {
      return {
        ...res,
        compileError: true,
        error: res.stderr.trim() || res.error || 'Python syntax error',
      };
    }
    return res;
  }

  return judge0Runner.compile(lang, code, timeLimitSec, signal);
}

async function runSingleProgram(
  lang: SupportedLanguage,
  code: string,
  stdin: string,
  timeLimitSec: number,
  signal?: AbortSignal
): Promise<RunResult> {
  if (lang === 'python') {
    return pyodideRunner.run(
      code,
      stdin,
      Math.max(250, Math.round(timeLimitSec * 1000)),
      signal
    );
  }
  return judge0Runner.runOne(lang, code, stdin, timeLimitSec, signal);
}

async function runBatchProgram(
  lang: SupportedLanguage,
  code: string,
  stdins: string[],
  timeLimitSec: number,
  signal?: AbortSignal,
  batchOpts?: BatchRunOptions
): Promise<RunResult[]> {
  if (lang === 'python') {
    const out: RunResult[] = [];
    const limitMs = Math.max(250, Math.round(timeLimitSec * 1000));
    for (const s of stdins) {
      if (signal?.aborted) break;
      out.push(await pyodideRunner.run(code, s, limitMs, signal));
    }
    return out;
  }
  return judge0Runner.runBatch(
    languageOrThrow(lang),
    code,
    stdins,
    timeLimitSec,
    signal,
    batchOpts
  );
}

function languageOrThrow(lang: SupportedLanguage): SupportedLanguage {
  return lang;
}

export function App() {
  const [step, setStep] = useState<WorkflowStep>('add_code');
  const [inputState, setInputState] = useState<ProblemInputState>(INITIAL_INPUT_STATE);
  const [activePlan, setActivePlan] = useState<TestPlan | null>(null);

  const [isExtracting, setIsExtracting] = useState(false);
  const [isPlanning, setIsPlanning] = useState(false);
  const [extractError, setExtractError] = useState<string | null>(null);
  const [inputValidationError, setInputValidationError] = useState<string | null>(null);

  const [customTestInput, setCustomTestInput] = useState('');
  const [workerStatus, setWorkerStatus] = useState<WorkerStatus>(pyodideRunner.getStatus());
  const [workerError, setWorkerError] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [progressText, setProgressText] = useState<string>('');
  const [runnerNotice, setRunnerNotice] = useState<string | null>(null);
  const [emptyOutputNotice, setEmptyOutputNotice] = useState<string | null>(null);
  const [unverifiedReference, setUnverifiedReference] = useState<boolean>(false);
  const [stressNote, setStressNote] = useState<string | null>(null);
  const [quotaStatus, setQuotaStatus] = useState(() => judge0Runner.getQuotaStatus());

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

  const refreshQuota = () => {
    setQuotaStatus(judge0Runner.getQuotaStatus());
  };

  const benchmarkPrepared = useMemo(() => {
    if (inputState.studentStyle === 'codeforces') {
      return {
        runnable: true,
        code: inputState.studentCode,
        error: undefined as string | undefined,
      };
    }
    if (!inputState.methodSignature) {
      return {
        runnable: false,
        code: '',
        error: 'Method signature not extracted yet.',
      };
    }
    const built = buildLeetCodeDriver(
      inputState.studentCode,
      inputState.studentLang,
      inputState.methodSignature
    );
    return {
      runnable: built.supported,
      code: built.wrappedCode,
      error: built.unsupportedReason,
    };
  }, [inputState]);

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
    setEmptyOutputNotice(null);
    setUnverifiedReference(false);
    setStressNote(null);
  };

  const handleExtractQuestion = async (stateSnapshot = inputState): Promise<boolean> => {
    setExtractError(null);
    setInputValidationError(null);
    setIsExtracting(true);
    try {
      const extracted = await extractQuestionDetails(stateSnapshot.questionText);
      setActivePlan(null);
      setInputState((prev) => {
        const shouldAdoptSig =
          prev.studentStyle === 'leetcode' &&
          extracted.suggestedSignature !== null &&
          (!prev.methodSignature ||
            prev.methodSignature.params.some((p) => p.type === 'unknown') ||
            prev.methodSignature.returnType === 'unknown');
        return {
          ...prev,
          inputFormatAndConstraints: extracted.inputFormatAndConstraints,
          outputFormat: extracted.outputFormat,
          timeLimitSec: extracted.timeLimitSec,
          examples: extracted.examples,
          ambiguities: extracted.ambiguities,
          examplesDetected: extracted.examplesDetected,
          methodSignature: shouldAdoptSig
            ? extracted.suggestedSignature
            : prev.methodSignature,
          signatureConfirmed: shouldAdoptSig ? false : prev.signatureConfirmed,
          questionExtracted: true,
          questionConfirmed: extracted.ambiguities.length === 0,
          demoTestPlan: null,
        };
      });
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
    resetRunOutputs();

    const prepared = resolveExecutablePrograms(stateToRun);
    if (!prepared.ok) {
      setRunnerNotice(prepared.error ?? 'Execution is not supported for this configuration yet.');
      return;
    }

    setIsRunning(true);

    // 1. Obtain validated test plan (+ example verification in full_question mode)
    const fetchPlan = async (feedback?: string): Promise<TestPlan> => {
      return requestTestPlan(
        {
          inputFormatAndConstraints: stateToRun.inputFormatAndConstraints,
          outputFormat: stateToRun.outputFormat,
          timeLimitSec: stateToRun.timeLimitSec,
          mode: stateToRun.mode,
          studentStyle: stateToRun.studentStyle,
          correctStyle:
            stateToRun.mode === 'full_question'
              ? stateToRun.studentStyle
              : stateToRun.correctStyle,
          methodSignature: stateToRun.methodSignature,
          questionText:
            stateToRun.mode === 'full_question' ? stateToRun.questionText : undefined,
          examples:
            stateToRun.mode === 'full_question' ? stateToRun.examples : undefined,
          previousFailureFeedback: feedback,
        },
        signal
      );
    };

    let plan: TestPlan;
    if (stateToRun.demoTestPlan) {
      plan = stateToRun.demoTestPlan;
    } else {
      setIsPlanning(true);
      setProgressText('Planning generator, validator, and reference from your rules…');
      try {
        plan = await fetchPlan();
      } catch (err) {
        if (!signal.aborted) {
          setRunnerNotice(
            `No valid input generator could be created (${err instanceof Error ? err.message : 'Planner failed'}). Never testing with a guessed format.`
          );
          setProgressText('Stopped: no valid generator.');
        }
        setIsPlanning(false);
        setIsRunning(false);
        return;
      } finally {
        setIsPlanning(false);
      }
    }

    if (signal.aborted) {
      setIsRunning(false);
      return;
    }

    if (!plan.supported || plan.ambiguities.length > 0) {
      const reasons = [
        plan.unsupportedReason,
        ...plan.ambiguities.map((a) => `Clarify: ${a}`),
      ]
        .filter(Boolean)
        .join(' ');
      setRunnerNotice(
        reasons ||
          'No valid generator and validator exist for this input format. Clarify the input format and constraints in Step 1.'
      );
      setProgressText('Stopped: generator unavailable or ambiguous.');
      setIsRunning(false);
      return;
    }

    let finalRefCode = prepared.refExecCode;
    let isUnverifiedRef = false;

    if (stateToRun.mode === 'full_question') {
      if (!plan.bruteForceCode) {
        setRunnerNotice(
          'Test planner did not provide a Python brute-force solution for this question.'
        );
        setProgressText('Stopped: missing brute-force reference.');
        setIsRunning(false);
        return;
      }

      if (stateToRun.examples.length > 0) {
        setProgressText('Verifying brute force and validator against question examples…');
        let exCheck = await verifyPlanExamples(
          pyodideRunner,
          plan,
          stateToRun.examples,
          stateToRun.studentStyle,
          stateToRun.methodSignature,
          signal
        );
        if (exCheck.cancelled || signal.aborted) {
          setProgressText('Stopped.');
          setIsRunning(false);
          return;
        }
        if (!exCheck.ok) {
          // Trust rule: regenerate once with failure feedback, then stop and explain if still failing.
          setProgressText('Example check failed — regenerating brute force & validator once…');
          setIsPlanning(true);
          try {
            plan = await fetchPlan(exCheck.details);
          } catch (err) {
            setRunnerNotice(
              `Example verification failed (${exCheck.details}), and regeneration failed (${err instanceof Error ? err.message : 'error'}).`
            );
            setProgressText('Stopped: reference failed examples.');
            setIsPlanning(false);
            setIsRunning(false);
            return;
          } finally {
            setIsPlanning(false);
          }
          if (!plan.supported || !plan.bruteForceCode) {
            setRunnerNotice(
              `Example verification failed (${exCheck.details}), and the regenerated plan was incomplete.`
            );
            setProgressText('Stopped: reference failed examples.');
            setIsRunning(false);
            return;
          }
          exCheck = await verifyPlanExamples(
            pyodideRunner,
            plan,
            stateToRun.examples,
            stateToRun.studentStyle,
            stateToRun.methodSignature,
            signal
          );
          if (exCheck.cancelled || signal.aborted) {
            setProgressText('Stopped.');
            setIsRunning(false);
            return;
          }
          if (!exCheck.ok) {
            setRunnerNotice(
              `Reference failed question examples even after regenerating once: ${exCheck.details} Review the extracted examples and constraints.`
            );
            setProgressText('Stopped: reference problem on examples.');
            setIsRunning(false);
            return;
          }
        }
      } else {
        isUnverifiedRef = true;
      }

      const bfResolved = resolveBruteForceCode(
        plan.bruteForceCode!,
        stateToRun.studentStyle,
        stateToRun.methodSignature
      );
      if (!bfResolved.ok) {
        setRunnerNotice(bfResolved.error || 'Could not wrap brute-force reference.');
        setProgressText('Stopped: brute-force driver error.');
        setIsRunning(false);
        return;
      }
      finalRefCode = bfResolved.code;
    }

    setUnverifiedReference(isUnverifiedRef);
    setActivePlan(plan);

    try {
      // 2. Compile both programs first
      setProgressText('Step 1: Checking compilation of both programs…');
      const studentCompile = await compileProgram(
        prepared.studentLang,
        prepared.studentExecCode,
        stateToRun.timeLimitSec,
        signal
      );
      refreshQuota();
      if (signal.aborted || studentCompile.cancelled) {
        setProgressText('Stopped.');
        return;
      }
      if (studentCompile.compileError) {
        const compEv: FailureEvidence = {
          compileError: true,
          errorText: studentCompile.error,
          stderr: studentCompile.stderr,
        };
        const cat = classifyErrorCategory(compEv);
        setAutopsy({
          smallestStdin: '(compilation stage — no test input run)',
          userResult: studentCompile,
          refResult: {
            stdout: '',
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 0,
          },
          category: cat.category,
          categoryReason: cat.reason,
        });
        setProgressText('Compilation failed. Open Understand to inspect the compiler error.');
        return;
      }

      const refCompile = await compileProgram(
        prepared.refLang,
        finalRefCode,
        stateToRun.timeLimitSec,
        signal
      );
      refreshQuota();
      if (signal.aborted || refCompile.cancelled) {
        setProgressText('Stopped.');
        return;
      }
      if (refCompile.compileError) {
        setReferenceProblem({
          message: `Reference problem (compile error): ${refCompile.error || 'Working solution failed to compile.'}`,
          stdin: '(compilation stage)',
          refResult: refCompile,
        });
        setProgressText('Stopped: working solution failed to compile (reference problem).');
        return;
      }

      // 3. Generate & validate tests inside Pyodide
      setProgressText('Generating and validating test inputs…');
      const suiteResult = await generateValidatedSuite(
        pyodideRunner,
        plan,
        101,
        6,
        signal
      );
      if (signal.aborted || suiteResult.cancelled) {
        setProgressText('Stopped.');
        return;
      }
      if (suiteResult.error || suiteResult.cases.length === 0) {
        setRunnerNotice(
          suiteResult.error ||
            'No generated input passed the validator. Adjust your input format and try again.'
        );
        setProgressText('Stopped: no valid test inputs.');
        return;
      }

      let suite = suiteResult.cases;
      const judge0Sides =
        (prepared.studentLang !== 'python' ? 1 : 0) +
        (prepared.refLang !== 'python' ? 1 : 0);

      if (judge0Sides > 0) {
        const availableCases = judge0Runner.getAvailableSuiteCases(
          judge0Sides,
          SHRINK_RESERVE_RUNS
        );
        if (availableCases <= 0) {
          const qs = judge0Runner.getQuotaStatus();
          setRunnerNotice(
            `Not enough server runs left (${qs.remaining}/${qs.limit} left, ${SHRINK_RESERVE_RUNS} reserved for shrinking). Reset the run budget to start testing.`
          );
          setProgressText('Stopped: execution budget low.');
          return;
        }
        if (suite.length > availableCases) {
          suite = suite.slice(0, availableCases);
          setRunnerNotice(
            `Running ${suite.length} of ${suiteResult.cases.length} tests to keep ${SHRINK_RESERVE_RUNS} server runs reserved for shrinking.`
          );
        }
      }

      setCustomTestInput(suite[0].stdin);
      const initialTiles: TestTile[] = suite.map((t) => ({
        id: t.id,
        label: t.label,
        kind: t.kind,
        stdin: t.stdin,
        status: 'pending',
      }));
      setTestTiles(initialTiles);

      const checkerFn: OutputCheckerFn | undefined = plan.checkerCode
        ? async (stdin, sOut, rOut, sig) =>
            runCheckerInWorker(pyodideRunner, plan.checkerCode!, stdin, sOut, rOut, sig)
        : undefined;

      // 4. Execute suite (batch for Judge0 languages, sequential with live UI for Pyodide)
      const useBatchMode =
        prepared.studentLang !== 'python' || prepared.refLang !== 'python';

      let studentResults: RunResult[];
      let refResults: RunResult[];

      if (useBatchMode) {
        setProgressText(`Running ${suite.length} tests in batch…`);
        setTestTiles((prev) => prev.map((t) => ({ ...t, status: 'running' })));
        const stdins = suite.map((s) => s.stdin);
        const reserveForRef = prepared.refLang !== 'python' ? suite.length : 0;
        studentResults = await runBatchProgram(
          prepared.studentLang,
          prepared.studentExecCode,
          stdins,
          stateToRun.timeLimitSec,
          signal,
          { reserveRuns: SHRINK_RESERVE_RUNS + reserveForRef }
        );
        refreshQuota();
        if (signal.aborted) {
          setProgressText('Stopped.');
          return;
        }
        refResults = await runBatchProgram(
          prepared.refLang,
          finalRefCode,
          stdins,
          stateToRun.timeLimitSec,
          signal,
          { reserveRuns: SHRINK_RESERVE_RUNS }
        );
        refreshQuota();
        if (signal.aborted) {
          setProgressText('Stopped.');
          return;
        }
      } else {
        studentResults = [];
        refResults = [];
      }

      let ordinaryPassedCount = 0;
      let stoppedOnSmallSuite = false;

      for (let i = 0; i < suite.length; i++) {
        if (signal.aborted) break;
        const tc = suite[i];

        let cmp;
        if (useBatchMode) {
          const uRes = studentResults[i];
          const rRes = refResults[i];
          cmp = classifyComparisonResult(uRes, rRes);
          if (
            checkerFn &&
            (cmp.kind === 'student_fail' || cmp.kind === 'pass') &&
            !uRes.error &&
            !uRes.timedOut &&
            uRes.stdout.trim() !== '' &&
            rRes.stdout.trim() !== ''
          ) {
            const checked = await checkerFn(tc.stdin, uRes.stdout, rRes.stdout, signal);
            if (!checked.error) {
              cmp = checked.ok
                ? { kind: 'pass', uRes, rRes, message: null }
                : {
                    kind: 'student_fail',
                    uRes,
                    rRes,
                    message: checked.reason || 'Output failed custom multi-answer check.',
                  };
            }
          }
        } else {
          setProgressText(`Testing ${i + 1} of ${suite.length} (${tc.label})`);
          setTestTiles((prev) =>
            prev.map((t, idx) => (idx === i ? { ...t, status: 'running' } : t))
          );
          cmp = await evaluateCaseWithReference(
            (c, input, limitMs, sig) => pyodideRunner.run(c, input, limitMs, sig),
            prepared.studentExecCode,
            finalRefCode,
            tc.stdin,
            Math.max(250, Math.round(stateToRun.timeLimitSec * 1000)),
            signal,
            checkerFn
          );
          studentResults[i] = cmp.uRes;
          refResults[i] = cmp.rRes;
        }

        if (signal.aborted || cmp.kind === 'cancelled') {
          setProgressText('Stopped.');
          setTestTiles((prev) =>
            prev.map((t, idx) => (idx === i ? { ...t, status: 'pending' } : t))
          );
          break;
        }

        if (cmp.kind === 'empty_output') {
          stoppedOnSmallSuite = true;
          setTestTiles((prev) =>
            prev.map((t, idx) => (idx === i ? { ...t, status: 'empty_output' } : t))
          );
          setEmptyOutputNotice(cmp.message ?? EMPTY_OUTPUT_MESSAGE);
          setCustomTestInput(tc.stdin);
          setProgressText('Nothing was printed by either solution.');
          break;
        }

        if (cmp.kind === 'reference_problem') {
          stoppedOnSmallSuite = true;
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

        if (cmp.kind === 'pass') {
          if (tc.kind === 'random') ordinaryPassedCount++;
          setTestTiles((prev) =>
            prev.map((t, idx) => (idx === i ? { ...t, status: 'pass' } : t))
          );
          if (i === suite.length - 1) {
            setProgressText(`Passed all ${suite.length} validated tests.`);
          }
          continue;
        }

        // cmp.kind === 'student_fail'
        stoppedOnSmallSuite = true;
        setTestTiles((prev) =>
          prev.map((t, idx) => (idx === i ? { ...t, status: 'fail' } : t))
        );

        let failedOnOrdinaryInput = tc.kind === 'random';
        const isCrashOrTimeout =
          Boolean(cmp.uRes.error) || cmp.uRes.timedOut || Boolean(cmp.uRes.memoryLimitExceeded);

        if (!isCrashOrTimeout && tc.kind === 'edge' && ordinaryPassedCount === 0) {
          for (let j = 0; j < suite.length; j++) {
            if (suite[j].kind !== 'random') continue;
            if (useBatchMode && studentResults[j] && refResults[j]) {
              const ordCmp = classifyComparisonResult(studentResults[j], refResults[j]);
              if (ordCmp.kind === 'pass') ordinaryPassedCount++;
              else if (ordCmp.kind === 'student_fail') {
                failedOnOrdinaryInput = true;
                break;
              }
            } else if (!useBatchMode) {
              const ordCmp = await evaluateCaseWithReference(
                (c, input, limitMs, sig) => pyodideRunner.run(c, input, limitMs, sig),
                prepared.studentExecCode,
                finalRefCode,
                suite[j].stdin,
                Math.max(250, Math.round(stateToRun.timeLimitSec * 1000)),
                signal,
                checkerFn
              );
              if (ordCmp.kind === 'pass') ordinaryPassedCount++;
              else if (ordCmp.kind === 'student_fail') {
                failedOnOrdinaryInput = true;
                break;
              }
              if (ordinaryPassedCount >= 2) break;
            }
          }
        }

        const initialEvidence: FailureEvidence = {
          compileError: cmp.uRes.compileError,
          timedOut: cmp.uRes.timedOut,
          memoryLimitExceeded: cmp.uRes.memoryLimitExceeded,
          measuredPeakKb: cmp.uRes.memoryKb ?? undefined,
          errorText: cmp.uRes.error,
          stderr: cmp.uRes.stderr,
          failedOnOrdinaryInput,
          failedOnlyOnBoundary: tc.kind === 'edge' && !failedOnOrdinaryInput,
          ordinaryInputsPassedCount: ordinaryPassedCount,
        };
        const targetSig = getShrinkFailureSignature(initialEvidence);

        setIsShrinking(true);
        setProgressText(`Found failing case (${tc.label}) — shrinking with validator…`);
        let latestU = cmp.uRes;
        let latestR = cmp.rRes;

        const shrinkMaxRuns = useBatchMode
          ? Math.max(
              1,
              Math.min(
                15,
                Math.floor(judge0Runner.getQuotaStatus().remaining / Math.max(1, judge0Sides))
              )
            )
          : 40;
        let shrinkSmallest = tc.stdin;
        try {
          const shrinkRes = await shrinkFailingInput(tc.stdin, {
            validate: async (candidateStdin) => {
              const val = await runValidatorInWorker(
                pyodideRunner,
                plan.validatorCode,
                candidateStdin,
                signal
              );
              return !val.error && !val.cancelled && val.valid;
            },
            isSameFailure: async (candidateStdin) => {
              if (signal.aborted) return false;
              const uCandidate = await runSingleProgram(
                prepared.studentLang,
                prepared.studentExecCode,
                candidateStdin,
                stateToRun.timeLimitSec,
                signal
              );
              refreshQuota();
              if (signal.aborted || uCandidate.cancelled) return false;
              const rCandidate = await runSingleProgram(
                prepared.refLang,
                finalRefCode,
                candidateStdin,
                stateToRun.timeLimitSec,
                signal
              );
              refreshQuota();
              if (signal.aborted || rCandidate.cancelled) return false;

              let candCmp = classifyComparisonResult(uCandidate, rCandidate);
              if (
                checkerFn &&
                (candCmp.kind === 'student_fail' || candCmp.kind === 'pass') &&
                !uCandidate.error &&
                !uCandidate.timedOut &&
                uCandidate.stdout.trim() !== '' &&
                rCandidate.stdout.trim() !== ''
              ) {
                const checked = await checkerFn(
                  candidateStdin,
                  uCandidate.stdout,
                  rCandidate.stdout,
                  signal
                );
                if (!checked.error) {
                  candCmp = checked.ok
                    ? { kind: 'pass', uRes: uCandidate, rRes: rCandidate, message: null }
                    : {
                        kind: 'student_fail',
                        uRes: uCandidate,
                        rRes: rCandidate,
                        message: checked.reason || 'Mismatch',
                      };
                }
              }

              if (candCmp.kind !== 'student_fail') return false;
              const candSig = getShrinkFailureSignature({
                compileError: uCandidate.compileError,
                timedOut: uCandidate.timedOut,
                memoryLimitExceeded: uCandidate.memoryLimitExceeded,
                measuredPeakKb: uCandidate.memoryKb ?? undefined,
                errorText: uCandidate.error,
                stderr: uCandidate.stderr,
                failedOnOrdinaryInput: true,
              });
              if (candSig === targetSig) {
                latestU = uCandidate;
                latestR = rCandidate;
                return true;
              }
              return false;
            },
            onStep: (s) => {
              if (!signal.aborted) {
                setShrinkSteps((prev) => [...prev, s]);
              }
            },
            signal,
            maxRuns: shrinkMaxRuns,
          });
          shrinkSmallest = shrinkRes.smallestStdin;
        } catch (err) {
          if (err instanceof Judge0QuotaError || err instanceof Judge0ServiceError) {
            setRunnerNotice(
              `${err.message} Showing the smallest failing case found before the runner stopped.`
            );
          } else {
            throw err;
          }
        }

        setIsShrinking(false);
        if (signal.aborted) {
          setProgressText('Stopped.');
          break;
        }

        const finalEvidence: FailureEvidence = {
          compileError: latestU.compileError,
          timedOut: latestU.timedOut,
          memoryLimitExceeded: latestU.memoryLimitExceeded,
          measuredPeakKb: latestU.memoryKb ?? undefined,
          errorText: latestU.error,
          stderr: latestU.stderr,
          failedOnOrdinaryInput,
          failedOnlyOnBoundary: tc.kind === 'edge' && !failedOnOrdinaryInput,
          ordinaryInputsPassedCount: ordinaryPassedCount,
        };
        const finalClassified = classifyErrorCategory(finalEvidence);

        setAutopsy({
          smallestStdin: shrinkSmallest,
          userResult: latestU,
          refResult: latestR,
          category: finalClassified.category,
          categoryReason: finalClassified.reason,
          unverifiedReference: isUnverifiedRef,
        });
        setCustomTestInput(shrinkSmallest);
        setProgressText(
          isUnverifiedRef
            ? 'Found smallest valid failing input (unverified reference). Open Understand for report and hints.'
            : 'Found smallest valid failing input. Open Understand for report and hints.'
        );

        const updatedHistory = saveSession({
          id: `sess-${Date.now()}`,
          timestamp: Date.now(),
          problemTitle: stateToRun.title || 'Custom Problem',
          smallestStdin: shrinkSmallest,
          bugTag: finalClassified.category,
          userCode: stateToRun.studentCode,
          refCode: finalRefCode,
        });
        setHistory(updatedHistory);
        break;
      }

      // 5. In full_question mode, run maximum-size stress check on student's code ONLY
      // (checking time limit & crashes only, never running slow brute force at max constraints).
      if (
        !signal.aborted &&
        !stoppedOnSmallSuite &&
        stateToRun.mode === 'full_question' &&
        plan.sizeParam &&
        plan.sizeParam.max > 100
      ) {
          const stressRes = await generateMaxStressCases(pyodideRunner, plan, 501, 1, signal);
          if (!signal.aborted && !stressRes.cancelled && stressRes.cases.length > 0) {
            const st = stressRes.cases[0];
            setTestTiles((prev) => [
              ...prev,
              { id: st.id, label: st.label, kind: 'stress', stdin: st.stdin, status: 'running' },
            ]);
            setProgressText(`Running ${st.label} (timeout & crash check only)…`);
            const uStress = await runSingleProgram(
              prepared.studentLang,
              prepared.studentExecCode,
              st.stdin,
              stateToRun.timeLimitSec,
              signal
            );
            refreshQuota();
            if (!signal.aborted && !uStress.cancelled) {
              setStressNote(
                'Maximum-size test checked for time limit and crashes only (correctness was not checked here because the reference is a slow brute force).'
              );
              const stressFailed =
                Boolean(uStress.error) || uStress.timedOut || Boolean(uStress.memoryLimitExceeded);
              setTestTiles((prev) =>
                prev.map((t) =>
                  t.id === st.id ? { ...t, status: stressFailed ? 'fail' : 'pass' } : t
                )
              );
              if (stressFailed) {
                const stressCat = classifyErrorCategory({
                  timedOut: uStress.timedOut,
                  memoryLimitExceeded: uStress.memoryLimitExceeded,
                  measuredPeakKb: uStress.memoryKb ?? undefined,
                  errorText: uStress.error,
                  stderr: uStress.stderr,
                });
                setAutopsy({
                  smallestStdin: st.stdin,
                  userResult: uStress,
                  refResult: {
                    stdout: '(Not checked — slow brute force skipped at maximum constraints)',
                    stderr: '',
                    error: null,
                    timedOut: false,
                    durationMs: 0,
                  },
                  category: stressCat.category,
                  categoryReason: `${stressCat.reason} (Max-size stress check — correctness not checked here.)`,
                  unverifiedReference: isUnverifiedRef,
                  maxStressOnly: true,
                });
                setProgressText(
                  isUnverifiedRef
                    ? 'Failed max-size stress check (unverified reference).'
                    : 'Failed max-size stress check.'
                );
              } else {
                setProgressText(
                  isUnverifiedRef
                    ? 'Passed all checks including max-size stress (unverified reference).'
                    : 'Passed all checks including max-size stress.'
                );
              }
            }
          }
      }
    } catch (err) {
      refreshQuota();
      setTestTiles((prev) =>
        prev.map((t) => (t.status === 'running' ? { ...t, status: 'pending' } : t))
      );
      if (err instanceof Judge0QuotaError) {
        setRunnerNotice(err.message);
        setProgressText('Execution quota used up.');
      } else if (err instanceof Judge0ServiceError) {
        setRunnerNotice(err.message);
        setProgressText('Execution service unavailable — your code was not judged.');
      } else if (!signal.aborted) {
        setRunnerNotice(
          err instanceof Error
            ? `Execution service error: ${err.message}. Your code was not judged.`
            : 'Execution service failed.'
        );
        setProgressText('Stopped due to service error.');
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

    const anyLeetCode =
      inputState.studentStyle === 'leetcode' ||
      (inputState.mode === 'correct_code' && inputState.correctStyle === 'leetcode');

    if (anyLeetCode) {
      if (!inputState.methodSignature) {
        setInputValidationError(
          'Could not detect a LeetCode method signature. Add a class Solution method or switch to Codeforces style.'
        );
        return;
      }
      if (inputState.methodSignature.unsupportedTypes.length > 0) {
        setInputValidationError(
          `Cannot run unsupported LeetCode type(s): ${inputState.methodSignature.unsupportedTypes.join(', ')}.`
        );
        return;
      }
      if (!inputState.signatureConfirmed) {
        setInputValidationError(
          'Confirm the extracted LeetCode method signature (parameters, return type, and in-place/any-order options) before running tests.'
        );
        return;
      }
    }

    if (inputState.mode === 'correct_code') {
      if (!inputState.correctCode.trim()) {
        setInputValidationError(
          'Paste a working solution to compare outputs against, or switch to "I have the full question".'
        );
        return;
      }
      if (!inputState.inputFormatAndConstraints.trim()) {
        setInputValidationError(
          'Describe the input format and constraints so we can build a valid generator and validator.'
        );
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
    setActivePlan(BUGGY_EXAMPLE_STATE.demoTestPlan);
    setStep('break_it');
    void runBreakPipeline(BUGGY_EXAMPLE_STATE);
  };

  const handleRunSingleInput = async () => {
    const prepared = resolveExecutablePrograms(inputState);
    if (!prepared.ok) {
      setRunnerNotice(prepared.error ?? 'Execution is not supported for this configuration yet.');
      return;
    }

    let refExecCode = prepared.refExecCode;
    let isUnverified = false;
    if (inputState.mode === 'full_question') {
      if (!activePlan?.bruteForceCode) {
        setRunnerNotice(
          'Click "Break my code" first so the planner generates and verifies the brute-force reference.'
        );
        return;
      }
      const bfResolved = resolveBruteForceCode(
        activePlan.bruteForceCode,
        inputState.studentStyle,
        inputState.methodSignature
      );
      if (!bfResolved.ok) {
        setRunnerNotice(bfResolved.error || 'Could not wrap brute-force reference.');
        return;
      }
      refExecCode = bfResolved.code;
      isUnverified = inputState.examples.length === 0;
    }
    setUnverifiedReference(isUnverified);

    const signal = createRunSignal();
    setIsRunning(true);
    setUserResult(null);
    setRefResult(null);
    setReferenceProblem(null);
    setRunnerNotice(null);
    setEmptyOutputNotice(null);
    try {
      const uRes = await runSingleProgram(
        prepared.studentLang,
        prepared.studentExecCode,
        customTestInput,
        inputState.timeLimitSec,
        signal
      );
      refreshQuota();
      if (signal.aborted || uRes.cancelled) return;
      setUserResult(uRes);

      const rRes = await runSingleProgram(
        prepared.refLang,
        refExecCode,
        customTestInput,
        inputState.timeLimitSec,
        signal
      );
      refreshQuota();
      if (signal.aborted || rRes.cancelled) return;
      setRefResult(rRes);

      const cmp = classifyComparisonResult(uRes, rRes);
      if (cmp.kind === 'reference_problem') {
        setReferenceProblem({
          message: cmp.message ?? 'Working solution failed.',
          stdin: customTestInput,
          refResult: rRes,
        });
      } else if (cmp.kind === 'empty_output') {
        setEmptyOutputNotice(cmp.message ?? EMPTY_OUTPUT_MESSAGE);
      }
    } catch (err) {
      refreshQuota();
      if (err instanceof Judge0QuotaError || err instanceof Judge0ServiceError) {
        setRunnerNotice(err.message);
      } else if (!signal.aborted) {
        setRunnerNotice(err instanceof Error ? err.message : 'Single run failed.');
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
    setIsPlanning(false);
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
              judge0Runner.resetSession();
              refreshQuota();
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
            onInvalidatePlan={() => setActivePlan(null)}
            isExtracting={isExtracting}
            isPlanning={isPlanning}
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

              <span className="detect-pill">
                Server runs: {quotaStatus.used}/{quotaStatus.limit}
              </span>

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

            {quotaStatus.exhausted && (
              <div className="banner-error" role="alert">
                <AlertTriangle size={16} />
                <div>
                  <strong>Execution quota used up:</strong> No more server test runs remain in this session ({quotaStatus.used}/{quotaStatus.limit}).
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    judge0Runner.resetSession();
                    refreshQuota();
                    setRunnerNotice(null);
                  }}
                >
                  Reset run budget
                </button>
              </div>
            )}

            {unverifiedReference && (
              <div className="banner-warning" role="status">
                <AlertTriangle size={16} />
                <span>
                  <strong>Unverified reference:</strong> No sample examples were included in the question, so the generated brute-force reference could not be checked against known answers.
                </span>
              </div>
            )}

            {stressNote && (
              <div className="banner-warning" role="status">
                <AlertTriangle size={16} />
                <span>{stressNote}</span>
              </div>
            )}

            {runnerNotice && (
              <div className="banner-warning" role="status">
                <AlertTriangle size={16} />
                <span>{runnerNotice}</span>
              </div>
            )}

            {emptyOutputNotice && (
              <div className="banner-error" role="alert">
                <AlertTriangle size={16} />
                <div>
                  <strong>Nothing was printed:</strong> {emptyOutputNotice}
                </div>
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
                        {(tile.status === 'fail' || tile.status === 'empty_output') && (
                          <XCircle size={13} />
                        )}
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
                          {unverifiedReference ? ' (unverified reference)' : ''}
                        </>
                      ) : singleComparison.kind === 'empty_output' ? (
                        <>
                          <AlertTriangle size={15} /> Nothing was printed
                        </>
                      ) : singleComparison.kind === 'reference_problem' ? (
                        <>
                          <AlertTriangle size={15} /> Reference problem
                        </>
                      ) : (
                        <>
                          <XCircle size={15} /> Mismatch or Error
                          {unverifiedReference ? ' (unverified reference)' : ''}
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
                  <h2>
                    Smallest Failing Case — {ERROR_CATEGORY_LABELS[autopsy.category]}
                    {autopsy.unverifiedReference ? ' (unverified reference)' : ''}
                  </h2>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <span className="verdict-pill verdict-fail">
                      {ERROR_CATEGORY_LABELS[autopsy.category]}
                    </span>
                    {autopsy.unverifiedReference && (
                      <span className="verdict-pill verdict-risky">
                        unverified reference
                      </span>
                    )}
                  </div>
                </div>
                <p className="field-help">{autopsy.categoryReason}</p>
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
                    {emptyOutputNotice
                      ? emptyOutputNotice
                      : testTiles.length > 0
                        ? 'No failing test case was found in this run.'
                        : 'Run tests in Step 2 ("Break it") to see the failing case, hints, and runtime breakdown here.'}
                  </p>
                </div>
              </div>
            )}

            <SpeedLabPanel
              executableCode={benchmarkPrepared.code}
              language={inputState.studentLang}
              isDriverReady={benchmarkPrepared.runnable}
              driverError={benchmarkPrepared.error}
              testPlan={activePlan}
              timeLimitSec={inputState.timeLimitSec}
              onQuotaUpdate={refreshQuota}
            />

            <PatternsPanel
              history={history}
              onReopenSession={(s) => {
                const studentStyle = detectCodeStyle(s.userCode, 'python');
                const correctStyle = detectCodeStyle(s.refCode, 'python');
                setInputState((prev) => ({
                  ...prev,
                  title: s.problemTitle,
                  studentCode: s.userCode,
                  studentLang: 'python',
                  studentStyle,
                  studentStyleManual: false,
                  mode: 'correct_code',
                  correctCode: s.refCode,
                  correctLang: 'python',
                  correctStyle,
                  correctStyleManual: false,
                  demoTestPlan: null,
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
        <span className="timing">
          {result.durationMs} ms
          {typeof result.memoryKb === 'number'
            ? ` · ~${Math.round(result.memoryKb)} KB (approx.)`
            : ''}
        </span>
      </div>
      <div className="result-body">
        {result.error ? (
          <pre className="error-pre">{result.error}</pre>
        ) : (
          <pre className="stdout-pre">{result.stdout || '(nothing printed)'}</pre>
        )}
        {result.stderr && <pre className="stderr-pre">{result.stderr}</pre>}
      </div>
    </div>
  );
}

export default App;
