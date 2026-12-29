import type { RunResult } from './pyodideRunner';

export type CaseVerdictKind =
  | 'pass'
  | 'student_fail'
  | 'reference_problem'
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
 * Compare student and reference execution results without ever blaming a broken
 * reference solution on the student.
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

  if (rRes.error || rRes.timedOut) {
    const detail = rRes.error || 'Reference solution timed out.';
    return {
      kind: 'reference_problem',
      uRes,
      rRes,
      message: `Reference problem: ${detail}`,
    };
  }

  if (uRes.error || uRes.timedOut || uRes.stdout.trim() !== rRes.stdout.trim()) {
    return {
      kind: 'student_fail',
      uRes,
      rRes,
      message: uRes.error || 'Output differs from reference solution.',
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
  signal?: AbortSignal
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
  return classifyComparisonResult(uRes, rRes);
}
