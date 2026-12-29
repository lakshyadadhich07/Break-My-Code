export type ErrorCategory =
  | 'compile_error'
  | 'time_limit'
  | 'memory_limit'
  | 'out_of_bounds'
  | 'overflow'
  | 'edge_case'
  | 'logic_error'
  | 'runtime_error'
  | 'uncertain';

export const ERROR_CATEGORY_LABELS: Record<ErrorCategory, string> = {
  compile_error: 'Compile error',
  time_limit: 'Time limit',
  memory_limit: 'Memory limit',
  out_of_bounds: 'Out of bounds',
  overflow: 'Overflow',
  edge_case: 'Edge case',
  logic_error: 'Logic error',
  runtime_error: 'Runtime error',
  uncertain: 'Uncertain',
};

export const MIN_ENFORCED_MEMORY_LIMIT_KB = 524_288; // 512 MB

export interface FailureEvidence {
  compileError?: boolean;
  timedOut?: boolean;
  memoryLimitExceeded?: boolean;
  measuredPeakKb?: number;
  memoryLimitKb?: number;
  errorText?: string | null;
  stderr?: string;
  confirmedOverflow?: boolean;
  emptyOutput?: boolean;
  failedOnOrdinaryInput?: boolean;
  failedOnlyOnBoundary?: boolean;
  ordinaryInputsPassedCount?: number;
}

const OUT_OF_BOUNDS_PATTERNS = [
  /\bIndexError\b/,
  /\bArrayIndexOutOfBoundsException\b/,
  /\bStringIndexOutOfBoundsException\b/,
  /\bIndexOutOfBoundsException\b/,
  /std::out_of_range/i,
  /index\s+-?\d+\s+is\s+out\s+of\s+bounds/i,
  /AddressSanitizer:\s*(?:heap-buffer-overflow|stack-buffer-overflow|global-buffer-overflow|container-overflow)/i,
  /runtime error:\s*index\s+-?\d+\s+out\s+of\s+bounds/i,
];

const OVERFLOW_PATTERNS = [
  /\bOverflowError\b/,
  /runtime error:\s*signed integer overflow/i,
  /runtime error:\s*unsigned integer overflow/i,
];

const BARE_SEGFAULT_PATTERNS = [
  /segmentation fault/i,
  /\bSIGSEGV\b/,
];

export function classifyErrorCategory(evidence: FailureEvidence): {
  category: ErrorCategory;
  reason: string;
} {
  if (evidence.compileError) {
    return {
      category: 'compile_error',
      reason: 'Compilation failed with a compiler error status.',
    };
  }

  if (evidence.timedOut) {
    return {
      category: 'time_limit',
      reason: 'Program exceeded the time limit on a valid input.',
    };
  }

  if (
    evidence.memoryLimitExceeded ||
    (typeof evidence.measuredPeakKb === 'number' &&
      typeof evidence.memoryLimitKb === 'number' &&
      evidence.memoryLimitKb >= MIN_ENFORCED_MEMORY_LIMIT_KB &&
      evidence.measuredPeakKb > evidence.memoryLimitKb)
  ) {
    return {
      category: 'memory_limit',
      reason:
        'Memory limit status or out-of-memory failure reported (approximate; limits below 512 MB are not enforced).',
    };
  }

  const combinedErr = `${evidence.errorText ?? ''}\n${evidence.stderr ?? ''}`.trim();

  if (combinedErr) {
    if (OUT_OF_BOUNDS_PATTERNS.some((re) => re.test(combinedErr))) {
      return {
        category: 'out_of_bounds',
        reason: 'Crash output identifies an out-of-bounds index access.',
      };
    }

    if (OVERFLOW_PATTERNS.some((re) => re.test(combinedErr))) {
      return {
        category: 'overflow',
        reason: 'Runtime or sanitizer error confirmed integer overflow.',
      };
    }

    if (BARE_SEGFAULT_PATTERNS.some((re) => re.test(combinedErr))) {
      return {
        category: 'runtime_error',
        reason: 'Bare segmentation fault without sanitizer out-of-bounds evidence.',
      };
    }

    return {
      category: 'runtime_error',
      reason: 'Program crashed with a runtime error.',
    };
  }

  if (evidence.confirmedOverflow) {
    return {
      category: 'overflow',
      reason: 'Values exceeded the data type range.',
    };
  }

  if (evidence.emptyOutput) {
    return {
      category: 'uncertain',
      reason: 'Nothing was printed by either solution, so categories cannot be separated.',
    };
  }

  if (evidence.failedOnOrdinaryInput) {
    return {
      category: 'logic_error',
      reason: 'Program produced wrong output on an ordinary valid input.',
    };
  }

  if (
    evidence.failedOnlyOnBoundary &&
    (evidence.ordinaryInputsPassedCount ?? 0) > 0
  ) {
    return {
      category: 'edge_case',
      reason: `Program passed ${evidence.ordinaryInputsPassedCount} ordinary valid input(s) and failed only on boundary inputs.`,
    };
  }

  return {
    category: 'uncertain',
    reason: 'Available evidence does not clearly separate failure categories.',
  };
}

/**
 * Outcome bucket used during shrinking to ensure each candidate fails in the
 * same failure mode/category as the initial failing test.
 */
export function getShrinkFailureSignature(evidence: FailureEvidence): string {
  const { category } = classifyErrorCategory(evidence);
  if (category === 'edge_case' || category === 'logic_error' || category === 'uncertain') {
    return evidence.emptyOutput ? 'empty_output' : 'wrong_answer';
  }
  return category;
}
