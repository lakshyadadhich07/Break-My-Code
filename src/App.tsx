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
  saveDistinctRunSessions,
  clearHistory,
} from './lib/history';
import {
  EMPTY_OUTPUT_MESSAGE,
  type OutputCheckerFn,
  classifyComparisonResult,
  findTimeoutCutoffIndex,
  runSequentialSuiteWithTimeoutCutoff,
} from './lib/testRunner';
import {
  type TimingPoint,
  type TimingSample,
  aggregateMedianTimings,
  buildDoublingBenchmarkSizes,
  computeOutputDiff,
  computeUnifiedTleAnalysis,
  measureAdaptiveDoublingTimings,
} from './lib/complexity';
import {
  generateMaxStressCases,
  generateValidatedSuite,
  requestTestPlan,
  runCheckerInWorker,
  runGeneratorInWorker,
  runValidatorInWorker,
  validateLeetCodeDriverInput,
} from './lib/testPlanner';
import {
  evaluateStudentExamples,
  resolveBruteForceCode,
  verifyPlanExamples,
} from './lib/fullQuestion';
import { extractQuestionDetails } from './lib/questionExtractor';
import {
  BUGGY_EXAMPLE_STATE,
  BUGGY_JAVA_EXAMPLE_STATE,
  BUGGY_LEETCODE_EXAMPLE_STATE,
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
  ambiguitiesResolved: true,
  examplesDetected: false,
  methodSignature: null,
  signatureConfirmed: false,
  demoTestPlan: null,
};

interface TestTile {
  id: string;
  label: string;
  kind: 'example' | 'edge' | 'random' | 'stress';
  stdin: string;
  status: 'pending' | 'running' | 'pass' | 'fail' | 'empty_output' | 'skipped';
}

interface AutopsyState {
  smallestStdin: string;
  userResult: RunResult;
  refResult: RunResult;
  category: ErrorCategory;
  categoryReason: string;
  failedExampleNumber?: number;
  unverifiedReference?: boolean;
  maxStressOnly?: boolean;
}

interface ReferenceProblemState {
  message: string;
  stdin: string;
  refResult: RunResult;
}

interface SubmissionVerdictState {
  headline: string;
  isPass: boolean;
  passedCount: number;
  failedCount: number;
  skippedCount: number;
  totalCount: number;
  failedExampleNumber?: number;
  unverifiedReference?: boolean;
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
  const [submissionVerdict, setSubmissionVerdict] = useState<SubmissionVerdictState | null>(null);
  const [runFailingCategories, setRunFailingCategories] = useState<ErrorCategory[]>([]);
  const [timingSamples, setTimingSamples] = useState<TimingSample[]>([]);
  const [benchmarkNote, setBenchmarkNote] = useState<string | null>(null);
  const [maxStressResult, setMaxStressResult] = useState<RunResult | null>(null);
  const [suiteTimedOut, setSuiteTimedOut] = useState<boolean>(false);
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
    setSubmissionVerdict(null);
    setRunFailingCategories([]);
    setTimingSamples([]);
    setBenchmarkNote(null);
    setMaxStressResult(null);
    setSuiteTimedOut(false);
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

  const runAiComplexityAnalysis = async (
    stateSnapshot: ProblemInputState,
    measuredTimings: TimingPoint[],
    autopsySnapshot: AutopsyState | null,
    signal?: AbortSignal
  ) => {
    setCoachLoading('analysis');
    setCoachError(null);
    try {
      const res = await requestCoach(
        {
          mode: 'analysis',
          problemStatement:
            stateSnapshot.mode === 'full_question'
              ? stateSnapshot.questionText
              : `Output format: ${stateSnapshot.outputFormat}`,
          constraints: stateSnapshot.inputFormatAndConstraints,
          timeLimitSec: stateSnapshot.timeLimitSec,
          studentCode: stateSnapshot.studentCode,
          smallestFailingCase: autopsySnapshot
            ? {
                stdin: autopsySnapshot.smallestStdin,
                expectedOutput: autopsySnapshot.refResult.stdout,
                actualOutput: autopsySnapshot.userResult.stdout,
                error: autopsySnapshot.userResult.error,
              }
            : undefined,
          measuredTimings: measuredTimings.map((t) => ({ n: t.n, durationMs: t.durationMs })),
        },
        signal
      );
      if (!signal?.aborted) {
        setCoachResponses((prev) => ({ ...prev, analysis: res }));
      }
    } catch (err) {
      if (!signal?.aborted) {
        setCoachError(err instanceof Error ? err.message : 'Failed to analyze complexity.');
      }
    } finally {
      if (!signal?.aborted) {
        setCoachLoading(null);
      }
    }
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
          ambiguitiesResolved: extracted.ambiguities.length === 0,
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
      const msg = prepared.error ?? 'Execution is not supported for this configuration yet.';
      setRunnerNotice(msg);
      setSubmissionVerdict({
        headline: msg,
        isPass: false,
        passedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        totalCount: 0,
      });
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
    } else if (activePlan && activePlan.supported) {
      plan = activePlan;
    } else {
      setIsPlanning(true);
      setProgressText('Planning generator, validator, and reference from your rules…');
      try {
        plan = await fetchPlan();
      } catch (err) {
        if (!signal.aborted) {
          const msg = `No valid input generator could be created (${err instanceof Error ? err.message : 'Planner failed'}). Never testing with a guessed format.`;
          setRunnerNotice(msg);
          setProgressText('Stopped: no valid generator.');
          setSubmissionVerdict({
            headline: msg,
            isPass: false,
            passedCount: 0,
            failedCount: 0,
            skippedCount: 0,
            totalCount: 0,
          });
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
      const msg =
        reasons ||
        'No valid generator and validator exist for this input format. Clarify the input format and constraints in Step 1.';
      setRunnerNotice(msg);
      setProgressText('Stopped: generator unavailable or ambiguous.');
      setSubmissionVerdict({
        headline: msg,
        isPass: false,
        passedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        totalCount: 0,
      });
      setIsRunning(false);
      return;
    }

    let finalRefCode = prepared.refExecCode;
    let isUnverifiedRef = false;
    let convertedExamples: Array<{ input: string; expectedOutput: string }> = [];

    if (stateToRun.mode === 'full_question') {
      const failBruteForcePrep = (reason: string) => {
        setRunnerNotice(reason);
        setReferenceProblem({
          message: reason,
          stdin: stateToRun.examples[0]?.input ?? '(brute-force preparation)',
          refResult: {
            stdout: '',
            stderr: reason,
            error: reason,
            timedOut: false,
            durationMs: 0,
          },
        });
        setSubmissionVerdict({
          headline: `Reference problem: ${reason}`,
          isPass: false,
          passedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          totalCount: 0,
        });
        setProgressText('Stopped: brute-force reference could not be prepared.');
        setIsRunning(false);
      };

      if (!plan.bruteForceCode) {
        failBruteForcePrep(
          'Test planner did not provide a Python brute-force solution for this question.'
        );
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
          setProgressText('Example check failed — regenerating brute force & validator once…');
          setIsPlanning(true);
          try {
            plan = await fetchPlan(exCheck.details);
          } catch (err) {
            failBruteForcePrep(
              `Example verification failed (${exCheck.details}), and regeneration failed (${err instanceof Error ? err.message : 'error'}).`
            );
            setIsPlanning(false);
            return;
          } finally {
            setIsPlanning(false);
          }
          if (!plan.supported || !plan.bruteForceCode) {
            failBruteForcePrep(
              `Example verification failed (${exCheck.details}), and the regenerated plan did not include a valid brute force.`
            );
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
            failBruteForcePrep(
              `Reference failed question examples even after regenerating once: ${exCheck.details}`
            );
            return;
          }
        }
        convertedExamples = exCheck.convertedExamples;
      } else {
        isUnverifiedRef = true;
      }

      const bfResolved = resolveBruteForceCode(
        plan.bruteForceCode!,
        stateToRun.studentStyle,
        stateToRun.methodSignature
      );
      if (!bfResolved.ok) {
        failBruteForcePrep(bfResolved.error || 'Could not wrap brute-force reference.');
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
        const compileAutopsy: AutopsyState = {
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
        };
        setAutopsy(compileAutopsy);
        setRunFailingCategories(['compile_error']);
        setHistory(
          saveDistinctRunSessions([
            {
              id: `sess-${Date.now()}-compile_error`,
              timestamp: Date.now(),
              problemTitle: stateToRun.title || 'Custom Problem',
              smallestStdin: compileAutopsy.smallestStdin,
              bugTag: 'compile_error',
              userCode: stateToRun.studentCode,
              refCode: finalRefCode,
            },
          ])
        );
        setSubmissionVerdict({
          headline: 'Your code failed to compile (Compile error).',
          isPass: false,
          passedCount: 0,
          failedCount: 1,
          skippedCount: 0,
          totalCount: 1,
          unverifiedReference: isUnverifiedRef,
        });
        setProgressText('Compilation failed. Open Understand to inspect the compiler error.');
        setStep('understand');
        void runAiComplexityAnalysis(stateToRun, [], compileAutopsy, signal);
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
        const msg = `Reference problem (compile error): ${refCompile.error || 'Working solution failed to compile.'}`;
        setReferenceProblem({
          message: msg,
          stdin: '(compilation stage)',
          refResult: refCompile,
        });
        setRunnerNotice(msg);
        setSubmissionVerdict({
          headline: `${msg} Your code was not blamed.`,
          isPass: false,
          passedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          totalCount: 0,
        });
        setProgressText('Stopped: working solution failed to compile (reference problem).');
        setStep('understand');
        return;
      }

      // 3. Build unified suite: question examples FIRST, then generated edge & random cases
      const strictLeetCodeSig =
        stateToRun.studentStyle === 'leetcode' &&
        (stateToRun.mode === 'full_question' || stateToRun.correctStyle === 'leetcode') &&
        stateToRun.methodSignature
          ? stateToRun.methodSignature
          : null;
      const allowEmptyStringResult =
        stateToRun.studentStyle === 'leetcode' &&
        stateToRun.methodSignature?.returnType === 'str';

      setProgressText('Generating and validating test inputs…');
      const suiteResult = await generateValidatedSuite(
        pyodideRunner,
        plan,
        101,
        6,
        signal,
        strictLeetCodeSig
      );
      if (signal.aborted || suiteResult.cancelled) {
        setProgressText('Stopped.');
        return;
      }
      if (suiteResult.formatMismatchCount > 0 && suiteResult.cases.length === 0) {
        const msg =
          suiteResult.error ||
          'Test generation problem: generated inputs did not match the LeetCode driver JSON format. Your code was not blamed.';
        setRunnerNotice(msg);
        setReferenceProblem({
          message: msg,
          stdin: '(test generation)',
          refResult: {
            stdout: '',
            stderr: msg,
            error: msg,
            timedOut: false,
            durationMs: 0,
          },
        });
        setSubmissionVerdict({
          headline: `${msg} Your code was not blamed.`,
          isPass: false,
          passedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          totalCount: 0,
        });
        setProgressText('Stopped: test generation problem.');
        setStep('understand');
        return;
      }
      if (convertedExamples.length === 0 && (suiteResult.error || suiteResult.cases.length === 0)) {
        const msg =
          suiteResult.error ||
          'No generated input passed the validator. Adjust your input format and try again.';
        setRunnerNotice(msg);
        setSubmissionVerdict({
          headline: msg,
          isPass: false,
          passedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          totalCount: 0,
        });
        setProgressText('Stopped: no valid test inputs.');
        return;
      }

      // Generate max-size stress case for BOTH correct_code and full_question modes
      let stressSkippedReason: string | null = null;
      let stressCase: { id: string; label: string; stdin: string } | null = null;
      const stressRes = await generateMaxStressCases(
        pyodideRunner,
        plan,
        501,
        1,
        signal,
        strictLeetCodeSig
      );
      if (signal.aborted || stressRes.cancelled) {
        setProgressText('Stopped.');
        return;
      }
      if (stressRes.cases.length > 0) {
        stressCase = stressRes.cases[0];
      } else if (stressRes.skippedReason) {
        stressSkippedReason = stressRes.skippedReason;
      }

      // Judge0 budget allocation: prioritize all question examples + reserve shrink & max-stress runs
      const studentNeedsJudge0 = prepared.studentLang !== 'python';
      const refNeedsJudge0 = prepared.refLang !== 'python';
      let generatedCases = suiteResult.cases;
      let keptExamples = convertedExamples;

      if (studentNeedsJudge0 || refNeedsJudge0) {
        const qs = judge0Runner.getQuotaStatus();
        const spendableForSuite = Math.max(0, qs.remaining - SHRINK_RESERVE_RUNS);
        const exampleUnitCost = studentNeedsJudge0 ? 1 : 0;
        const generatedUnitCost = (studentNeedsJudge0 ? 1 : 0) + (refNeedsJudge0 ? 1 : 0);

        if (qs.remaining <= 0) {
          setRunnerNotice(
            `Execution budget used up (${qs.used}/${qs.limit}). Reset the run budget to start testing.`
          );
          setProgressText('Stopped: execution budget low.');
          return;
        }

        const totalExamplesCost = keptExamples.length * exampleUnitCost;
        if (totalExamplesCost > spendableForSuite && spendableForSuite === 0 && qs.remaining < SHRINK_RESERVE_RUNS) {
          setRunnerNotice(
            `Not enough server runs left (${qs.remaining}/${qs.limit} left, ${SHRINK_RESERVE_RUNS} reserved for shrinking). Reset the run budget to start testing.`
          );
          setProgressText('Stopped: execution budget low.');
          return;
        }

        const maxExamplesByBudget =
          exampleUnitCost > 0
            ? Math.max(0, Math.floor(Math.max(spendableForSuite, 1) / exampleUnitCost))
            : keptExamples.length;
        if (keptExamples.length > maxExamplesByBudget) {
          keptExamples = keptExamples.slice(0, maxExamplesByBudget);
        }

        const remainingAfterExamples = Math.max(
          0,
          spendableForSuite - keptExamples.length * exampleUnitCost - (stressCase && studentNeedsJudge0 ? 1 : 0)
        );
        const maxGenByBudget =
          generatedUnitCost > 0
            ? Math.floor(remainingAfterExamples / generatedUnitCost)
            : generatedCases.length;

        if (maxGenByBudget <= 0 && keptExamples.length === 0) {
          setRunnerNotice(
            `Not enough server runs left (${qs.remaining}/${qs.limit} left, ${SHRINK_RESERVE_RUNS} reserved for shrinking). Reset the run budget to start testing.`
          );
          setProgressText('Stopped: execution budget low.');
          return;
        }

        if (generatedCases.length > maxGenByBudget) {
          generatedCases = generatedCases.slice(0, Math.max(0, maxGenByBudget));
          setRunnerNotice(
            `Running ${keptExamples.length} example(s) and ${generatedCases.length} of ${suiteResult.cases.length} generated tests to keep ${SHRINK_RESERVE_RUNS} server runs reserved for shrinking.`
          );
        }
      }

      const exampleTiles: TestTile[] = keptExamples.map((ex, idx) => ({
        id: `example-${idx + 1}`,
        label: `Example ${idx + 1}`,
        kind: 'example',
        stdin: ex.input,
        status: 'pending',
      }));
      const generatedTiles: TestTile[] = generatedCases.map((t) => ({
        id: t.id,
        label: t.label,
        kind: t.kind === 'stress' ? 'stress' : t.kind,
        stdin: t.stdin,
        status: 'pending',
      }));
      const initialTiles: TestTile[] = [...exampleTiles, ...generatedTiles];
      setTestTiles(initialTiles);
      if (initialTiles.length > 0) {
        setCustomTestInput(initialTiles[0].stdin);
      }

      const checkerFn: OutputCheckerFn | undefined = plan.checkerCode
        ? async (stdin, sOut, rOut, sig) =>
            runCheckerInWorker(pyodideRunner, plan.checkerCode!, stdin, sOut, rOut, sig)
        : undefined;

      // 4. Execute ALL examples + ALL generated tests (do NOT stop on first failure!)
      const allStudentStdins = [
        ...keptExamples.map((ex) => ex.input),
        ...generatedCases.map((g) => g.stdin),
      ];
      const genStdins = generatedCases.map((g) => g.stdin);

      const useBatchMode = studentNeedsJudge0 || refNeedsJudge0;
      const limitMs = Math.max(250, Math.round(stateToRun.timeLimitSec * 1000));

      let allStudentResults: Array<RunResult | null> = [];
      let genRefResults: Array<RunResult | null> = [];
      let stoppedByTimeouts = false;
      const skippedTileIndices = new Set<number>();

      if (useBatchMode) {
        setProgressText(`Running all ${allStudentStdins.length} tests in batch…`);
        setTestTiles((prev) => prev.map((t) => ({ ...t, status: 'running' })));
        const reserveForRef = refNeedsJudge0 ? genStdins.length : 0;
        const batchStudent = await runBatchProgram(
          prepared.studentLang,
          prepared.studentExecCode,
          allStudentStdins,
          stateToRun.timeLimitSec,
          signal,
          { reserveRuns: SHRINK_RESERVE_RUNS + reserveForRef }
        );
        refreshQuota();
        if (signal.aborted) {
          setProgressText('Stopped.');
          return;
        }

        const cutoffIdx = findTimeoutCutoffIndex(batchStudent, 2);
        if (cutoffIdx !== null) {
          stoppedByTimeouts = true;
          for (let i = 0; i < batchStudent.length; i++) {
            if (i > cutoffIdx) {
              skippedTileIndices.add(i);
            } else {
              allStudentResults[i] = batchStudent[i];
            }
          }
          // Only run reference on executed generated tests up to cutoffIdx that did not time out
          const neededGenStdins: string[] = [];
          const neededGenIndices: number[] = [];
          for (let j = 0; j < genStdins.length; j++) {
            const tileIdx = keptExamples.length + j;
            if (tileIdx > cutoffIdx) continue;
            if (allStudentResults[tileIdx]?.timedOut) {
              genRefResults[j] = {
                stdout: '(Not run — student solution timed out)',
                stderr: '',
                error: null,
                timedOut: false,
                durationMs: 0,
              };
            } else {
              neededGenStdins.push(genStdins[j]);
              neededGenIndices.push(j);
            }
          }
          if (neededGenStdins.length > 0) {
            const refOut = await runBatchProgram(
              prepared.refLang,
              finalRefCode,
              neededGenStdins,
              stateToRun.timeLimitSec,
              signal,
              { reserveRuns: SHRINK_RESERVE_RUNS }
            );
            refreshQuota();
            neededGenIndices.forEach((origIdx, pos) => {
              genRefResults[origIdx] = refOut[pos];
            });
          }
        } else {
          allStudentResults = batchStudent;
          if (genStdins.length > 0) {
            genRefResults = await runBatchProgram(
              prepared.refLang,
              finalRefCode,
              genStdins,
              stateToRun.timeLimitSec,
              signal,
              { reserveRuns: SHRINK_RESERVE_RUNS }
            );
            refreshQuota();
            if (signal.aborted) {
              setProgressText('Stopped.');
              return;
            }
          }
        }
      } else {
        const seqOutcome = await runSequentialSuiteWithTimeoutCutoff({
          items: initialTiles.map((t, idx) => ({
            id: t.id,
            label: t.label,
            stdin: t.stdin,
            needsRef: idx >= keptExamples.length,
          })),
          limitMs,
          maxTimeouts: 2,
          signal,
          runStudent: (stdin, lim, sig) =>
            pyodideRunner.run(prepared.studentExecCode, stdin, lim, sig),
          runRef: (stdin, lim, sig) => pyodideRunner.run(finalRefCode, stdin, lim, sig),
          onProgress: (idx, item) => {
            setProgressText(`Testing ${idx + 1} of ${initialTiles.length} (${item.label})`);
            setTestTiles((prev) =>
              prev.map((t, k) => (k === idx ? { ...t, status: 'running' } : t))
            );
          },
        });
        if (seqOutcome.cancelled || signal.aborted) {
          setProgressText('Stopped.');
          return;
        }
        allStudentResults = seqOutcome.studentResults;
        genRefResults = seqOutcome.refResults.slice(keptExamples.length);
        stoppedByTimeouts = seqOutcome.stoppedByTimeouts;
        for (const idx of seqOutcome.skippedIndices) {
          skippedTileIndices.add(idx);
        }
      }

      if (signal.aborted) {
        setProgressText('Stopped.');
        return;
      }

      if (stoppedByTimeouts) {
        setSuiteTimedOut(true);
      }

      // 5. Evaluate executed examples FIRST ("fails Example N", never reports pass if an example fails)
      const executedExamples: Array<{ input: string; expectedOutput: string }> = [];
      const executedExResults: RunResult[] = [];
      const executedExIndices: number[] = [];

      for (let i = 0; i < keptExamples.length; i++) {
        if (skippedTileIndices.has(i) || !allStudentResults[i]) continue;
        executedExamples.push(keptExamples[i]);
        executedExResults.push(allStudentResults[i]!);
        executedExIndices.push(i);
      }

      const exampleEvals = await evaluateStudentExamples(
        executedExamples,
        executedExResults,
        stateToRun.studentStyle,
        stateToRun.methodSignature,
        checkerFn,
        signal
      );
      if (signal.aborted) {
        setProgressText('Stopped.');
        return;
      }

      let passedCount = 0;
      let failedCount = 0;
      let skippedCount = skippedTileIndices.size;
      if (skippedTileIndices.size > 0) {
        setTestTiles((prev) =>
          prev.map((t, k) => (skippedTileIndices.has(k) ? { ...t, status: 'skipped' } : t))
        );
      }

      let ordinaryPassedCount = 0;
      let failedOnOrdinaryInput = false;

      const runCategories: ErrorCategory[] = [];
      const distinctCategoryFailures = new Map<
        ErrorCategory,
        { stdin: string; userResult: RunResult; refResult: RunResult }
      >();

      let firstExampleFailure: (typeof exampleEvals)[number] | null = null;
      let firstEmptyOutput: { stdin: string; message: string; exampleNum?: number } | null = null;

      for (let idx = 0; idx < exampleEvals.length; idx++) {
        const ev = exampleEvals[idx];
        const tileIdx = executedExIndices[idx];
        if (ev.kind === 'pass') {
          passedCount++;
          ordinaryPassedCount++;
          setTestTiles((prev) =>
            prev.map((t, k) => (k === tileIdx ? { ...t, status: 'pass' } : t))
          );
        } else if (ev.kind === 'empty_output') {
          failedCount++;
          const exCat = classifyErrorCategory({ emptyOutput: true }).category;
          runCategories.push(exCat);
          if (!distinctCategoryFailures.has(exCat)) {
            distinctCategoryFailures.set(exCat, {
              stdin: ev.stdin,
              userResult: ev.uRes,
              refResult: ev.rRes,
            });
          }
          if (!firstEmptyOutput) {
            firstEmptyOutput = {
              stdin: ev.stdin,
              message: ev.message || EMPTY_OUTPUT_MESSAGE,
              exampleNum: ev.exampleNumber,
            };
          }
          if (!firstExampleFailure) firstExampleFailure = ev;
          setTestTiles((prev) =>
            prev.map((t, k) => (k === tileIdx ? { ...t, status: 'empty_output' } : t))
          );
        } else if (ev.kind === 'student_fail') {
          failedCount++;
          failedOnOrdinaryInput = true;
          const exCat = classifyErrorCategory({
            compileError: ev.uRes.compileError,
            timedOut: ev.uRes.timedOut,
            memoryLimitExceeded: ev.uRes.memoryLimitExceeded,
            measuredPeakKb: ev.uRes.memoryKb ?? undefined,
            errorText: ev.uRes.error,
            stderr: ev.uRes.stderr,
            failedOnOrdinaryInput: true,
          }).category;
          runCategories.push(exCat);
          if (!distinctCategoryFailures.has(exCat)) {
            distinctCategoryFailures.set(exCat, {
              stdin: ev.stdin,
              userResult: ev.uRes,
              refResult: ev.rRes,
            });
          }
          if (!firstExampleFailure) firstExampleFailure = ev;
          setTestTiles((prev) =>
            prev.map((t, k) => (k === tileIdx ? { ...t, status: 'fail' } : t))
          );
        }
      }

      // 6. Evaluate ALL generated edge & random cases
      let firstGeneratedFailure: {
        tc: (typeof generatedCases)[number];
        uRes: RunResult;
        rRes: RunResult;
      } | null = null;
      let firstReferenceProblem: {
        message: string;
        stdin: string;
        refResult: RunResult;
      } | null = null;

      const measuredSamples: TimingSample[] = [];
      const genEvaluated: Array<{
        tc: (typeof generatedCases)[number];
        tileIdx: number;
        cmp: ReturnType<typeof classifyComparisonResult>;
      }> = [];

      const genStudentResults = allStudentResults.slice(keptExamples.length);
      for (let j = 0; j < generatedCases.length; j++) {
        if (signal.aborted) break;
        const tc = generatedCases[j];
        const tileIdx = keptExamples.length + j;
        if (skippedTileIndices.has(tileIdx)) continue;
        const uRes = genStudentResults[j];
        const rRes = genRefResults[j];
        if (!uRes || !rRes || uRes.cancelled || rRes.cancelled) continue;

        let cmp = classifyComparisonResult(uRes, rRes, {
          allowEmptyStringResult,
        });
        if (
          checkerFn &&
          (cmp.kind === 'student_fail' || cmp.kind === 'pass') &&
          !uRes.error &&
          !uRes.timedOut &&
          uRes.stdout.trim() !== '' &&
          rRes.stdout.trim() !== ''
        ) {
          const checked = await checkerFn(tc.stdin, uRes.stdout, rRes.stdout, signal);
          if (!checked.error && !checked.cancelled) {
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
        genEvaluated.push({ tc, tileIdx, cmp });
        if (cmp.kind === 'pass' && tc.kind === 'random') {
          ordinaryPassedCount++;
        } else if (cmp.kind === 'student_fail' && tc.kind === 'random') {
          failedOnOrdinaryInput = true;
        }
      }

      for (const item of genEvaluated) {
        const { tc, tileIdx, cmp } = item;
        if (cmp.kind === 'pass') {
          passedCount++;
          setTestTiles((prev) =>
            prev.map((t, k) => (k === tileIdx ? { ...t, status: 'pass' } : t))
          );
        } else if (cmp.kind === 'empty_output') {
          failedCount++;
          const emptyCat = classifyErrorCategory({ emptyOutput: true }).category;
          runCategories.push(emptyCat);
          if (!distinctCategoryFailures.has(emptyCat)) {
            distinctCategoryFailures.set(emptyCat, {
              stdin: tc.stdin,
              userResult: cmp.uRes,
              refResult: cmp.rRes,
            });
          }
          if (!firstEmptyOutput) {
            firstEmptyOutput = {
              stdin: tc.stdin,
              message: cmp.message ?? EMPTY_OUTPUT_MESSAGE,
            };
          }
          setTestTiles((prev) =>
            prev.map((t, k) => (k === tileIdx ? { ...t, status: 'empty_output' } : t))
          );
        } else if (cmp.kind === 'reference_problem') {
          if (!firstReferenceProblem) {
            firstReferenceProblem = {
              message: cmp.message ?? 'Working solution failed.',
              stdin: tc.stdin,
              refResult: cmp.rRes,
            };
          }
          setTestTiles((prev) =>
            prev.map((t, k) => (k === tileIdx ? { ...t, status: 'skipped' } : t))
          );
          skippedCount++;
        } else if (cmp.kind === 'student_fail') {
          failedCount++;
          const caseCat = classifyErrorCategory({
            compileError: cmp.uRes.compileError,
            timedOut: cmp.uRes.timedOut,
            memoryLimitExceeded: cmp.uRes.memoryLimitExceeded,
            measuredPeakKb: cmp.uRes.memoryKb ?? undefined,
            errorText: cmp.uRes.error,
            stderr: cmp.uRes.stderr,
            failedOnOrdinaryInput: tc.kind === 'random' || failedOnOrdinaryInput,
            failedOnlyOnBoundary: tc.kind === 'edge' && !failedOnOrdinaryInput,
            ordinaryInputsPassedCount: ordinaryPassedCount,
          }).category;
          runCategories.push(caseCat);
          if (!distinctCategoryFailures.has(caseCat)) {
            distinctCategoryFailures.set(caseCat, {
              stdin: tc.stdin,
              userResult: cmp.uRes,
              refResult: cmp.rRes,
            });
          }
          if (!firstGeneratedFailure) {
            firstGeneratedFailure = { tc, uRes: cmp.uRes, rRes: cmp.rRes };
          }
          setTestTiles((prev) =>
            prev.map((t, k) => (k === tileIdx ? { ...t, status: 'fail' } : t))
          );
        }
      }

      // 7. Max-size time and crash check in BOTH full_question AND correct_code modes
      let measuredMaxResult: RunResult | null = null;
      let maxStressFailedAutopsy: AutopsyState | null = null;

      if (stoppedByTimeouts) {
        if (stressCase) {
          stressSkippedReason =
            'Max-size stress test was skipped because 2 small tests timed out.';
        }
      } else if (stressCase && !signal.aborted) {
        const canRunStressOnJudge0 =
          !studentNeedsJudge0 || judge0Runner.getQuotaStatus().remaining >= 1;
        if (!canRunStressOnJudge0) {
          stressSkippedReason =
            'Max-size stress test was skipped: not enough server runs remained in the session budget.';
        } else {
          setTestTiles((prev) => [
            ...prev,
            {
              id: stressCase!.id,
              label: stressCase!.label,
              kind: 'stress',
              stdin: stressCase!.stdin,
              status: 'running',
            },
          ]);
          setProgressText(`Running ${stressCase.label} (time limit & crash check only)…`);
          try {
            const uStress = await runSingleProgram(
              prepared.studentLang,
              prepared.studentExecCode,
              stressCase.stdin,
              stateToRun.timeLimitSec,
              signal
            );
            refreshQuota();
            if (!signal.aborted && !uStress.cancelled) {
              measuredMaxResult = uStress;
              setMaxStressResult(uStress);
              setStressNote(
                stateToRun.mode === 'full_question'
                  ? `Maximum-size test (${stressCase.label}) checked for time limit and crashes only (correctness was not checked here because the reference is a slow brute force).`
                  : `Maximum-size test (${stressCase.label}) checked your code for time limit and crashes only (working-solution comparison skipped at max constraints).`
              );
              const stressFailed =
                Boolean(uStress.error) || uStress.timedOut || Boolean(uStress.memoryLimitExceeded);
              setTestTiles((prev) =>
                prev.map((t) =>
                  t.id === stressCase!.id ? { ...t, status: stressFailed ? 'fail' : 'pass' } : t
                )
              );
              if (stressFailed) {
                failedCount++;
                const stressCat = classifyErrorCategory({
                  timedOut: uStress.timedOut,
                  memoryLimitExceeded: uStress.memoryLimitExceeded,
                  measuredPeakKb: uStress.memoryKb ?? undefined,
                  errorText: uStress.error,
                  stderr: uStress.stderr,
                });
                const stressExpectedStub: RunResult = {
                  stdout: '(Not checked — reference skipped at maximum constraints)',
                  stderr: '',
                  error: null,
                  timedOut: false,
                  durationMs: 0,
                };
                runCategories.push(stressCat.category);
                if (!distinctCategoryFailures.has(stressCat.category)) {
                  distinctCategoryFailures.set(stressCat.category, {
                    stdin: stressCase.stdin,
                    userResult: uStress,
                    refResult: stressExpectedStub,
                  });
                }
                maxStressFailedAutopsy = {
                  smallestStdin: stressCase.stdin,
                  userResult: uStress,
                  refResult: stressExpectedStub,
                  category: stressCat.category,
                  categoryReason: `${stressCat.reason} (Max-size stress check — correctness not checked here.)`,
                  unverifiedReference: isUnverifiedRef,
                  maxStressOnly: true,
                };
              } else {
                passedCount++;
              }
            }
          } catch (err) {
            if (err instanceof Judge0QuotaError || err instanceof Judge0ServiceError) {
              stressSkippedReason = `Max-size stress test (${stressCase.label}) was skipped: ${err.message}`;
              setTestTiles((prev) =>
                prev.map((t) => (t.id === stressCase!.id ? { ...t, status: 'skipped' } : t))
              );
            } else {
              throw err;
            }
          }
        }
      }

      if (stressSkippedReason) {
        skippedCount++;
        setStressNote(stressSkippedReason);
        setTestTiles((prev) => {
          if (prev.some((t) => t.id === stressCase?.id)) return prev;
          return [
            ...prev,
            {
              id: 'stress-max-skipped',
              label: 'Max stress (skipped)',
              kind: 'stress',
              stdin: '',
              status: 'skipped',
            },
          ];
        });
      }

      // 8. Shrink ONLY the first failure (staying within Judge0 run budget)
      let finalAutopsy: AutopsyState | null = null;

      if (firstExampleFailure && firstExampleFailure.kind === 'student_fail') {
        const exFail = firstExampleFailure;
        const finalClassified = classifyErrorCategory({
          compileError: exFail.uRes.compileError,
          timedOut: exFail.uRes.timedOut,
          memoryLimitExceeded: exFail.uRes.memoryLimitExceeded,
          measuredPeakKb: exFail.uRes.memoryKb ?? undefined,
          errorText: exFail.uRes.error,
          stderr: exFail.uRes.stderr,
          failedOnOrdinaryInput: true,
        });
        finalAutopsy = {
          smallestStdin: exFail.stdin,
          userResult: exFail.uRes,
          refResult: exFail.rRes,
          category: finalClassified.category,
          categoryReason: `Your code fails Example ${exFail.exampleNumber}: ${finalClassified.reason}`,
          failedExampleNumber: exFail.exampleNumber,
          unverifiedReference: isUnverifiedRef,
        };
      } else if (firstGeneratedFailure) {
        const { tc, uRes, rRes } = firstGeneratedFailure;
        const initialEvidence: FailureEvidence = {
          compileError: uRes.compileError,
          timedOut: uRes.timedOut,
          memoryLimitExceeded: uRes.memoryLimitExceeded,
          measuredPeakKb: uRes.memoryKb ?? undefined,
          errorText: uRes.error,
          stderr: uRes.stderr,
          failedOnOrdinaryInput,
          failedOnlyOnBoundary: tc.kind === 'edge' && !failedOnOrdinaryInput,
          ordinaryInputsPassedCount: ordinaryPassedCount,
        };
        const targetSig = getShrinkFailureSignature(initialEvidence);

        setIsShrinking(true);
        setProgressText(`Shrinking first failing case (${tc.label})…`);
        let latestU = uRes;
        let latestR = rRes;

        const judge0Sides = (studentNeedsJudge0 ? 1 : 0) + (refNeedsJudge0 ? 1 : 0);
        const shrinkMaxRuns =
          judge0Sides > 0
            ? Math.max(
                0,
                Math.min(
                  15,
                  Math.floor(judge0Runner.getQuotaStatus().remaining / judge0Sides)
                )
              )
            : 40;

        let shrinkSmallest = tc.stdin;
        // For infinite loops (2+ timeouts), pick the shortest failing input without burning seconds in shrink loops
        if (shrinkMaxRuns > 0 && !(stoppedByTimeouts && uRes.timedOut)) {
          try {
            const shrinkRes = await shrinkFailingInput(tc.stdin, {
              validate: async (candidateStdin) => {
                if (
                  strictLeetCodeSig &&
                  !validateLeetCodeDriverInput(candidateStdin, strictLeetCodeSig).valid
                ) {
                  return false;
                }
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

                let candCmp = classifyComparisonResult(uCandidate, rCandidate, {
                  allowEmptyStringResult,
                });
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
        }
        setIsShrinking(false);

        if (signal.aborted) {
          setProgressText('Stopped.');
          return;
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
        finalAutopsy = {
          smallestStdin: shrinkSmallest,
          userResult: latestU,
          refResult: latestR,
          category: finalClassified.category,
          categoryReason: finalClassified.reason,
          unverifiedReference: isUnverifiedRef,
        };
      } else if (maxStressFailedAutopsy) {
        finalAutopsy = maxStressFailedAutopsy;
      }

      setRunFailingCategories(runCategories);

      if (finalAutopsy) {
        setAutopsy(finalAutopsy);
        setCustomTestInput(finalAutopsy.smallestStdin);
        distinctCategoryFailures.set(finalAutopsy.category, {
          stdin: finalAutopsy.smallestStdin,
          userResult: finalAutopsy.userResult,
          refResult: finalAutopsy.refResult,
        });
      }

      if (distinctCategoryFailures.size > 0) {
        const now = Date.now();
        const sessionsToSave: BugSession[] = Array.from(
          distinctCategoryFailures.entries()
        ).map(([cat, sample], idx) => ({
          id: `sess-${now}-${cat}-${idx}`,
          timestamp: now + idx,
          problemTitle: stateToRun.title || 'Custom Problem',
          smallestStdin: sample.stdin,
          bugTag: cat,
          userCode: stateToRun.studentCode,
          refCode: finalRefCode,
        }));
        setHistory(saveDistinctRunSessions(sessionsToSave));
      }

      if (firstReferenceProblem && !finalAutopsy) {
        setReferenceProblem(firstReferenceProblem);
      }

      if (firstEmptyOutput && !finalAutopsy) {
        setEmptyOutputNotice(firstEmptyOutput.message);
        setCustomTestInput(firstEmptyOutput.stdin);
      }

      // 9. Measure runtime at adaptive doubling sizes (skipped if infinite loop timed out on small tests)
      if (stoppedByTimeouts) {
        setBenchmarkNote(
          'Runtime scaling benchmark was skipped after 2 small tests timed out.'
        );
      } else if (!signal.aborted && plan.sizeParam) {
        setProgressText('Measuring runtime across doubling input sizes…');

        if (prepared.studentLang === 'python') {
          const adaptive = await measureAdaptiveDoublingTimings({
            runner: pyodideRunner,
            plan,
            executableCode: prepared.studentExecCode,
            timeLimitSec: stateToRun.timeLimitSec,
            signal,
            strictLeetCodeSignature: strictLeetCodeSig,
          });
          if (signal.aborted || adaptive.cancelled) {
            setProgressText('Stopped.');
            return;
          }
          measuredSamples.push(...adaptive.samples);
          if (adaptive.stoppedEarlyReason) {
            setBenchmarkNote(adaptive.stoppedEarlyReason);
          }
        } else {
          const benchSizes = buildDoublingBenchmarkSizes(plan.sizeParam);
          const benchInputs: Array<{ size: number; stdin: string }> = [];
          for (const sz of benchSizes) {
            for (let rep = 0; rep < 2; rep++) {
              if (signal.aborted) break;
              const gen = await runGeneratorInWorker(
                pyodideRunner,
                plan.generatorCode,
                700 + sz * 10 + rep,
                sz,
                'random',
                signal
              );
              if (signal.aborted || gen.cancelled) break;
              if (gen.error || gen.inputText === null || gen.inputText.length > 2_400_000) {
                continue;
              }
              if (
                strictLeetCodeSig &&
                !validateLeetCodeDriverInput(gen.inputText, strictLeetCodeSig).valid
              ) {
                continue;
              }
              const val = await runValidatorInWorker(
                pyodideRunner,
                plan.validatorCode,
                gen.inputText,
                signal
              );
              if (!val.cancelled && !val.error && val.valid) {
                benchInputs.push({ size: sz, stdin: gen.inputText });
              }
            }
          }

          if (!signal.aborted && benchInputs.length > 0) {
            const remaining = judge0Runner.getQuotaStatus().remaining;
            if (remaining < 2) {
              setBenchmarkNote(
                'Doubling-size server benchmark was skipped to stay within the session run budget; showing suite timings instead.'
              );
            } else {
              const allowedInputs = benchInputs.slice(0, remaining);
              if (allowedInputs.length < benchInputs.length) {
                setBenchmarkNote(
                  `Measured ${allowedInputs.length} of ${benchInputs.length} benchmark points to stay within the session Judge0 budget.`
                );
              }
              try {
                const bRes = await judge0Runner.runBatch(
                  prepared.studentLang,
                  prepared.studentExecCode,
                  allowedInputs.map((b) => b.stdin),
                  stateToRun.timeLimitSec,
                  signal
                );
                refreshQuota();
                for (let idx = 0; idx < bRes.length; idx++) {
                  if (bRes[idx].cancelled) break;
                  measuredSamples.push({
                    n: allowedInputs[idx].size,
                    durationMs: bRes[idx].durationMs,
                  });
                }
              } catch (err) {
                if (err instanceof Judge0QuotaError || err instanceof Judge0ServiceError) {
                  setBenchmarkNote(`Doubling-size server benchmark skipped: ${err.message}`);
                } else {
                  throw err;
                }
              }
            }
          }
        }
      }

      if (signal.aborted) {
        setProgressText('Stopped.');
        return;
      }

      setTimingSamples(measuredSamples);
      const medianPoints = aggregateMedianTimings(measuredSamples);
      const totalCount = passedCount + failedCount + skippedCount;
      const exampleFailedNum = firstExampleFailure?.exampleNumber;

      const codeFailedCorrectness = Boolean(
        exampleFailedNum ||
          firstGeneratedFailure ||
          firstEmptyOutput ||
          (finalAutopsy && !finalAutopsy.maxStressOnly)
      );
      const preAnalysis = computeUnifiedTleAnalysis({
        points: medianPoints,
        maxN: plan.sizeParam?.max ?? 100000,
        timeLimitSec: stateToRun.timeLimitSec,
        language: prepared.studentLang,
        constraintsText: stateToRun.inputFormatAndConstraints,
        measuredMaxStressResult: measuredMaxResult,
        suiteTimedOut: stoppedByTimeouts,
        failsCorrectness: codeFailedCorrectness,
        aiAnalysis: null,
      });
      let headline: string;
      let isPass = false;

      if (exampleFailedNum) {
        headline = `Your code fails Example ${exampleFailedNum}${finalAutopsy ? ` (${ERROR_CATEGORY_LABELS[finalAutopsy.category]})` : ''}${isUnverifiedRef ? ' (unverified reference)' : ''}.`;
      } else if (finalAutopsy) {
        headline = `Your code failed ${failedCount} of ${Math.max(1, totalCount)} checks — ${ERROR_CATEGORY_LABELS[finalAutopsy.category]}${isUnverifiedRef ? ' (unverified reference)' : ''}.`;
      } else if (firstEmptyOutput) {
        headline = `Nothing was printed by either solution${firstEmptyOutput.exampleNum ? ` (fails Example ${firstEmptyOutput.exampleNum})` : ''}.`;
      } else if (firstReferenceProblem) {
        headline = `A problem occurred in the reference solution (${firstReferenceProblem.message}); your code was not marked failed.`;
      } else if (stressSkippedReason) {
        isPass = true;
        headline = `All ${passedCount} executed checks passed, though the max-size check was skipped${isUnverifiedRef ? ' (unverified reference)' : ''}.`;
      } else {
        isPass = true;
        const tlePhrase =
          preAnalysis.finalVerdict === 'likely_tle'
            ? 'is likely to exceed the time limit'
            : preAnalysis.finalVerdict === 'risky'
              ? 'is close to the time limit'
              : 'looks fast enough for the time limit';
        headline = `All ${passedCount} checks passed${keptExamples.length > 0 ? ` (including ${keptExamples.length} example${keptExamples.length === 1 ? '' : 's'})` : ''}, and your solution ${tlePhrase}${isUnverifiedRef ? ' (unverified reference)' : ''}.`;
      }

      setSubmissionVerdict({
        headline,
        isPass,
        passedCount,
        failedCount,
        skippedCount,
        totalCount,
        failedExampleNumber: exampleFailedNum,
        unverifiedReference: isUnverifiedRef,
      });
      setProgressText(headline);
      setStep('understand');

      // Kick off AI complexity analysis asynchronously using real measured timings
      void runAiComplexityAnalysis(stateToRun, medianPoints, finalAutopsy, signal);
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
      if (inputState.ambiguities.length > 0 && !inputState.ambiguitiesResolved) {
        setInputValidationError(
          'Clarify the flagged ambiguities in the rules and check the confirmation box before continuing.'
        );
        return;
      }
      if (!inputState.questionConfirmed) {
        setInputValidationError(
          'Confirm the extracted input format, output format, and time limit before continuing.'
        );
        return;
      }
    }

    setStep('break_it');
    await runBreakPipeline(inputState);
  };

  const handleTryBuggyExample = (variant: 'python' | 'java' | 'leetcode' = 'python') => {
    runAbortRef.current?.abort();
    runAbortRef.current = null;
    setExtractError(null);
    setInputValidationError(null);
    const chosen =
      variant === 'java'
        ? BUGGY_JAVA_EXAMPLE_STATE
        : variant === 'leetcode'
          ? BUGGY_LEETCODE_EXAMPLE_STATE
          : BUGGY_EXAMPLE_STATE;
    setInputState(chosen);
    setActivePlan(chosen.demoTestPlan);
    setStep('break_it');
    void runBreakPipeline(chosen);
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
        measuredTimings:
          timingSamples.length > 0
            ? aggregateMedianTimings(timingSamples).map((t) => ({
                n: t.n,
                durationMs: t.durationMs,
              }))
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
            onTryBuggyExample={(variant) => handleTryBuggyExample(variant)}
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
                  See report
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
                        {tile.status === 'skipped' && <AlertTriangle size={13} />}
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
                Test new code
                <ArrowRight size={15} />
              </button>
            </div>

            {/* 1. Verdict in one sentence */}
            {submissionVerdict && (
              <section className="verdict-hero-card" aria-label="Submission verdict">
                <div className="verdict-hero-top">
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span
                      className={`verdict-pill ${
                        submissionVerdict.isPass ? 'verdict-pass' : 'verdict-fail'
                      }`}
                    >
                      {submissionVerdict.isPass ? 'Checks Passed' : 'Needs Attention'}
                    </span>
                    {submissionVerdict.failedExampleNumber && (
                      <span className="verdict-pill verdict-fail">
                        fails Example {submissionVerdict.failedExampleNumber}
                      </span>
                    )}
                    {submissionVerdict.unverifiedReference && (
                      <span className="verdict-pill verdict-risky">unverified reference</span>
                    )}
                  </div>
                  <div className="report-stats-row">
                    <span className="detect-pill">Passed: {submissionVerdict.passedCount}</span>
                    <span className="detect-pill">Failed: {submissionVerdict.failedCount}</span>
                    {submissionVerdict.skippedCount > 0 && (
                      <span className="detect-pill">Skipped: {submissionVerdict.skippedCount}</span>
                    )}
                  </div>
                </div>
                <p className="verdict-headline">{submissionVerdict.headline}</p>
              </section>
            )}

            {unverifiedReference && (
              <div className="banner-warning" role="status">
                <AlertTriangle size={16} />
                <span>
                  <strong>Unverified reference:</strong> No sample examples were included in the question, so all verdicts carry the &ldquo;unverified reference&rdquo; label.
                </span>
              </div>
            )}

            {stressNote && (
              <div className="banner-warning" role="status">
                <AlertTriangle size={16} />
                <span>{stressNote}</span>
              </div>
            )}

            {runnerNotice && !autopsy && (
              <div className="banner-warning" role="status">
                <AlertTriangle size={16} />
                <span>{runnerNotice}</span>
              </div>
            )}

            {referenceProblem && !autopsy && (
              <section className="results-section" aria-live="polite">
                <div className="banner-error" role="alert">
                  <AlertTriangle size={16} />
                  <div>
                    <strong>Reference problem:</strong> {referenceProblem.message} Your code was not blamed for this failure.
                  </div>
                </div>
              </section>
            )}

            {/* 2 & 3. Smallest failing input, expected/actual output, difference, and 3 hint levels */}
            {autopsy ? (
              <section className="autopsy-section">
                <div className="results-header">
                  <h2>
                    Smallest Failing Case — {ERROR_CATEGORY_LABELS[autopsy.category]}
                    {autopsy.failedExampleNumber ? ` (fails Example ${autopsy.failedExampleNumber})` : ''}
                    {autopsy.unverifiedReference ? ' (unverified reference)' : ''}
                  </h2>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <span className="verdict-pill verdict-fail">
                      {ERROR_CATEGORY_LABELS[autopsy.category]}
                    </span>
                    {autopsy.failedExampleNumber && (
                      <span className="verdict-pill verdict-fail">
                        fails Example {autopsy.failedExampleNumber}
                      </span>
                    )}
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
                  <ResultCard
                    title={
                      autopsy.maxStressOnly
                        ? 'Expected Output (Max-size stress check)'
                        : 'Expected Output (Reference)'
                    }
                    result={autopsy.refResult}
                  />
                  <ResultCard title="Your Output" result={autopsy.userResult} />
                </div>

                {!autopsy.userResult.error &&
                  !autopsy.userResult.compileError &&
                  !autopsy.maxStressOnly && (
                    <div className="diff-highlight-box">
                      Difference:{' '}
                      {
                        computeOutputDiff(
                          autopsy.refResult.stdout,
                          autopsy.userResult.stdout
                        ).summary
                      }
                    </div>
                  )}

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
                  </div>

                  {coachError && (
                    <div className="banner-error" role="alert">
                      <AlertTriangle size={15} />
                      <span>{coachError}</span>
                    </div>
                  )}

                  {(['hint1', 'hint2', 'hint3', 'solution'] as CoachMode[]).map(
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

            {/* 4. Time and space complexity, runtime graph, and TLE verdict (always shown!) */}
            <SpeedLabPanel
              executableCode={benchmarkPrepared.code}
              language={inputState.studentLang}
              isDriverReady={benchmarkPrepared.runnable}
              driverError={benchmarkPrepared.error}
              testPlan={activePlan}
              timeLimitSec={inputState.timeLimitSec}
              constraintsText={inputState.inputFormatAndConstraints}
              initialSamples={timingSamples}
              benchmarkNote={benchmarkNote}
              maxStressResult={maxStressResult}
              suiteTimedOut={suiteTimedOut}
              failsCorrectness={Boolean(
                (autopsy && !autopsy.maxStressOnly) ||
                  emptyOutputNotice ||
                  (submissionVerdict && submissionVerdict.failedExampleNumber)
              )}
              aiAnalysis={coachResponses.analysis ?? null}
              aiAnalysisLoading={coachLoading === 'analysis'}
              aiAnalysisError={coachError}
              onQuotaUpdate={refreshQuota}
              onSamplesChange={setTimingSamples}
              onRequestAiAnalysis={(pts: TimingPoint[]) => {
                void runAiComplexityAnalysis(inputState, pts, autopsy);
              }}
            />

            <PatternsPanel
              runFailingCategories={runFailingCategories}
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
