import type { RunResult } from './pyodideRunner';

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
 * - Never marks a test as passed when both outputs are empty.
 */
export function classifyComparisonResult(
  uRes: RunResult,
  rRes: RunResult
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
  checker?: OutputCheckerFn
): Promise<CaseComparisonResult> {
  if (signal?.aborted) {
    const c = cancelledResult();
    return classifyComparisonResult(c, c);
  }

  const uRes = await runFn(userCode, stdin, timeoutMs, signal);
  if (signal?.aborted || uRes.cancelled) {
    return classifyComparisonResult(uRes, cancelledResult());
  }

  const rRes = await runFn(refCode, stdin, timeoutMs, signal);
  if (signal?.aborted || rRes.cancelled) {
    return classifyComparisonResult(uRes, rRes);
  }

  const base = classifyComparisonResult(uRes, rRes);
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
      return classifyComparisonResult(uRes, cancelledResult());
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
