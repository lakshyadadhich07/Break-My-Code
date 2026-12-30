import type { RunResult } from './types.ts';

export type CaseVerdictKind =
  | 'pass'
  | 'student_fail'
  | 'reference_problem'
  | 'empty_output'
  | 'cancelled';

export interface CaseComparisonResult {
  kind: CaseVerdictKind;
  uRes: RunResult;
  rRes: RunResult;
  message: string | null;
}

export type CodeRunnerFn = (
  code: string,
  stdin: string,
  timeoutMs: number,
  signal?: AbortSignal
) => Promise<RunResult>;

export type OutputCheckerFn = (
  stdin: string,
  studentStdout: string,
  refStdout: string,
  signal?: AbortSignal
) => Promise<{ ok: boolean; reason: string; error?: string | null; cancelled?: boolean }>;

export const EMPTY_OUTPUT_MESSAGE =
  'Nothing was printed by either solution. Check that your code reads input, calls its function (or switch to LeetCode style if using class Solution), and prints the answer.';

function cancelledResult(): RunResult {
  return {
    stdout: '',
    stderr: '',
    error: 'Execution stopped by user.',
    timedOut: false,
    cancelled: true,
    durationMs: 0,
  };
}

/**
 * Compare student and working-solution execution results.
 * - Never blames a broken reference solution on the student.
 * - Never marks a test as passed when both outputs are empty (unless an empty
 *   string return `""` is explicitly valid and printed as a newline).
 */
export function classifyComparisonResult(
  uRes: RunResult,
  rRes: RunResult,
  options?: { allowEmptyStringResult?: boolean }
): CaseComparisonResult {
  if (uRes.cancelled || rRes.cancelled) {
    return {
      kind: 'cancelled',
      uRes,
      rRes,
      message: 'Execution stopped by user.',
    };
  }

  if (rRes.compileError) {
    return {
      kind: 'reference_problem',
      uRes,
      rRes,
      message: `Reference problem (compile error): ${rRes.error || 'Working solution failed to compile.'}`,
    };
  }

  if (rRes.error || rRes.timedOut) {
    const detail = rRes.error || 'Working solution timed out.';
    return {
      kind: 'reference_problem',
      uRes,
      rRes,
      message: `Reference problem: ${detail}`,
    };
  }

  if (uRes.error || uRes.timedOut) {
    return {
      kind: 'student_fail',
      uRes,
      rRes,
      message: uRes.error || 'Program timed out.',
    };
  }

  const studentOut = uRes.stdout.trim();
  const refOut = rRes.stdout.trim();

  if (studentOut === '' && refOut === '') {
    if (
      options?.allowEmptyStringResult &&
      uRes.stdout.includes('\n') &&
      rRes.stdout.includes('\n')
    ) {
      return {
        kind: 'pass',
        uRes,
        rRes,
        message: null,
      };
    }
    return {
      kind: 'empty_output',
      uRes,
      rRes,
      message: EMPTY_OUTPUT_MESSAGE,
    };
  }

  if (studentOut === '' && refOut !== '') {
    return {
      kind: 'student_fail',
      uRes,
      rRes,
      message:
        'Nothing was printed by your code while the working solution printed an answer. Check your print statement or entry point.',
    };
  }

  if (refOut === '' && studentOut !== '') {
    return {
      kind: 'reference_problem',
      uRes,
      rRes,
      message:
        'Reference problem: Nothing was printed by the working solution.',
    };
  }

  if (studentOut !== refOut) {
    return {
      kind: 'student_fail',
      uRes,
      rRes,
      message: 'Your output differs from the working solution output.',
    };
  }

  return {
    kind: 'pass',
    uRes,
    rRes,
    message: null,
  };
}

export async function evaluateCaseWithReference(
  runFn: CodeRunnerFn,
  userCode: string,
  refCode: string,
  stdin: string,
  timeoutMs: number,
  signal?: AbortSignal,
  checker?: OutputCheckerFn,
  compareOptions?: { allowEmptyStringResult?: boolean }
): Promise<CaseComparisonResult> {
  if (signal?.aborted) {
    const c = cancelledResult();
    return classifyComparisonResult(c, c, compareOptions);
  }

  const uRes = await runFn(userCode, stdin, timeoutMs, signal);
  if (signal?.aborted || uRes.cancelled) {
    return classifyComparisonResult(uRes, cancelledResult(), compareOptions);
  }

  const rRes = await runFn(refCode, stdin, timeoutMs, signal);
  if (signal?.aborted || rRes.cancelled) {
    return classifyComparisonResult(uRes, rRes, compareOptions);
  }

  const base = classifyComparisonResult(uRes, rRes, compareOptions);
  if (
    checker &&
    (base.kind === 'student_fail' || base.kind === 'pass') &&
    !uRes.error &&
    !uRes.timedOut &&
    uRes.stdout.trim() !== '' &&
    rRes.stdout.trim() !== ''
  ) {
    const checked = await checker(stdin, uRes.stdout, rRes.stdout, signal);
    if (signal?.aborted || checked.cancelled) {
      return classifyComparisonResult(uRes, cancelledResult(), compareOptions);
    }
    if (!checked.error) {
      if (checked.ok) {
        return { kind: 'pass', uRes, rRes, message: null };
      }
      return {
        kind: 'student_fail',
        uRes,
        rRes,
        message: checked.reason || 'Output failed custom multi-answer check.',
      };
    }
  }

  return base;
}

export interface SequentialSuiteItem {
  id: string;
  label: string;
  stdin: string;
  needsRef: boolean;
}

export interface SequentialSuiteOutcome {
  studentResults: Array<RunResult | null>;
  refResults: Array<RunResult | null>;
  skippedIndices: number[];
  timeoutCount: number;
  stoppedByTimeouts: boolean;
  cancelled: boolean;
}

/**
 * Execute sequential test items, stopping immediately after `maxTimeouts`
 * timeouts and marking all remaining tests as skipped so infinite loops finish
 * in seconds.
 */
export async function runSequentialSuiteWithTimeoutCutoff(params: {
  items: SequentialSuiteItem[];
  limitMs: number;
  maxTimeouts?: number;
  signal?: AbortSignal;
  runStudent: (stdin: string, limitMs: number, signal?: AbortSignal) => Promise<RunResult>;
  runRef: (stdin: string, limitMs: number, signal?: AbortSignal) => Promise<RunResult>;
  onProgress?: (index: number, item: SequentialSuiteItem) => void;
}): Promise<SequentialSuiteOutcome> {
  const {
    items,
    limitMs,
    maxTimeouts = 2,
    signal,
    runStudent,
    runRef,
    onProgress,
  } = params;

  const studentResults: Array<RunResult | null> = new Array(items.length).fill(null);
  const refResults: Array<RunResult | null> = new Array(items.length).fill(null);
  const skippedIndices: number[] = [];
  let timeoutCount = 0;
  let stoppedByTimeouts = false;

  for (let i = 0; i < items.length; i++) {
    if (signal?.aborted) {
      return {
        studentResults,
        refResults,
        skippedIndices,
        timeoutCount,
        stoppedByTimeouts,
        cancelled: true,
      };
    }

    const item = items[i];
    onProgress?.(i, item);

    const uRes = await runStudent(item.stdin, limitMs, signal);
    if (signal?.aborted || uRes.cancelled) {
      return {
        studentResults,
        refResults,
        skippedIndices,
        timeoutCount,
        stoppedByTimeouts,
        cancelled: true,
      };
    }
    studentResults[i] = uRes;

    if (uRes.timedOut) {
      timeoutCount++;
      refResults[i] = {
        stdout: '(Not run — student solution timed out)',
        stderr: '',
        error: null,
        timedOut: false,
        durationMs: 0,
      };
      if (timeoutCount >= maxTimeouts) {
        stoppedByTimeouts = true;
        for (let k = i + 1; k < items.length; k++) {
          skippedIndices.push(k);
        }
        break;
      }
      continue;
    }

    if (item.needsRef) {
      const rRes = await runRef(item.stdin, limitMs, signal);
      if (signal?.aborted || rRes.cancelled) {
        return {
          studentResults,
          refResults,
          skippedIndices,
          timeoutCount,
          stoppedByTimeouts,
          cancelled: true,
        };
      }
      refResults[i] = rRes;
    }
  }

  return {
    studentResults,
    refResults,
    skippedIndices,
    timeoutCount,
    stoppedByTimeouts,
    cancelled: false,
  };
}

/**
 * Find the cutoff index for batch results once `maxTimeouts` timeouts have been observed.
 */
export function findTimeoutCutoffIndex(
  results: Array<RunResult | null | undefined>,
  maxTimeouts = 2
): number | null {
  let seen = 0;
  for (let i = 0; i < results.length; i++) {
    if (results[i]?.timedOut) {
      seen++;
      if (seen >= maxTimeouts) {
        return i;
      }
    }
  }
  return null;
}
