import { describe, expect, it } from 'vitest';
import type { RunResult } from '../pyodideRunner';
import { shrinkFailingInput } from '../shrinker';
import {
  EMPTY_OUTPUT_MESSAGE,
  classifyComparisonResult,
  evaluateCaseWithReference,
  findTimeoutCutoffIndex,
  runSequentialSuiteWithTimeoutCutoff,
} from '../testRunner';

function makeResult(overrides: Partial<RunResult>): RunResult {
  return {
    stdout: '',
    stderr: '',
    error: null,
    timedOut: false,
    cancelled: false,
    durationMs: 10,
    ...overrides,
  };
}

describe('classifyComparisonResult and empty output protection', () => {
  it('never marks a test as passed when both outputs are empty', () => {
    const cmp = classifyComparisonResult(
      makeResult({ stdout: '' }),
      makeResult({ stdout: '   \n' })
    );
    expect(cmp.kind).toBe('empty_output');
    expect(cmp.message).toBe(EMPTY_OUTPUT_MESSAGE);
  });

  it('reports student_fail when only student output is empty and reference_problem when only ref is empty', () => {
    const studentEmpty = classifyComparisonResult(
      makeResult({ stdout: '' }),
      makeResult({ stdout: '42\n' })
    );
    expect(studentEmpty.kind).toBe('student_fail');

    const refEmpty = classifyComparisonResult(
      makeResult({ stdout: '42\n' }),
      makeResult({ stdout: '' })
    );
    expect(refEmpty.kind).toBe('reference_problem');
  });

  it('reports reference_problem when reference crashes or times out', () => {
    const student = makeResult({ stdout: '42\n' });
    const brokenRef = makeResult({ error: 'ZeroDivisionError' });
    expect(classifyComparisonResult(student, brokenRef).kind).toBe(
      'reference_problem'
    );

    const timeoutRef = makeResult({ timedOut: true, error: 'Timed out' });
    expect(classifyComparisonResult(student, timeoutRef).kind).toBe(
      'reference_problem'
    );
  });

  it('supports custom output checker when multiple answers are valid', async () => {
    const runner = async (code: string) =>
      makeResult({ stdout: code === 'user' ? '2 1\n' : '1 2\n' });

    const cmp = await evaluateCaseWithReference(
      runner,
      'user',
      'ref',
      '2\n1 2',
      1000,
      undefined,
      async (_stdin, sOut, rOut) => ({
        ok: sOut.trim().split(/\s+/).sort().join(' ') === rOut.trim().split(/\s+/).sort().join(' '),
        reason: 'Permutation matches',
      })
    );
    expect(cmp.kind).toBe('pass');
  });
});

describe('validator-gated shrinkFailingInput', () => {
  it('rejects candidates that fail the validator before calling isSameFailure', async () => {
    const checkedFailures: string[] = [];
    const result = await shrinkFailingInput('4\n10 20 30 40', {
      validate: async (candidate) => {
        const toks = candidate.trim().split(/\s+/).map(Number);
        // Must have n >= 1 and exact length 1 + n
        return toks.length >= 2 && toks[0] >= 1 && toks.length === 1 + toks[0];
      },
      isSameFailure: async (candidate) => {
        checkedFailures.push(candidate);
        const toks = candidate.trim().split(/\s+/).map(Number);
        return toks[0] >= 1 && toks.slice(1).includes(20);
      },
      maxRuns: 40,
    });

    // Every candidate passed to isSameFailure must have passed validate()
    for (const c of checkedFailures) {
      const toks = c.trim().split(/\s+/).map(Number);
      expect(toks.length).toBe(1 + toks[0]);
    }
    expect(result.smallestStdin).toBe('1\n20');
  });

  it('shrinks JSON-line inputs while enforcing maxRuns and AbortSignal', async () => {
    const controller = new AbortController();
    let validateCalls = 0;

    const aborted = await shrinkFailingInput('[1, 2, 3, 4]\n5', {
      validate: async () => {
        validateCalls++;
        controller.abort();
        return true;
      },
      isSameFailure: async () => true,
      signal: controller.signal,
      maxRuns: 10,
    });
    expect(aborted.cancelled).toBe(true);
    expect(validateCalls).toBe(1);

    // Without abort, respects maxRuns cap
    let cappedCalls = 0;
    const capped = await shrinkFailingInput('[10, 20, 30, 40, 50, 60]', {
      validate: async () => true,
      isSameFailure: async () => false,
      maxRuns: 5,
    });
    cappedCalls = capped.runsUsed;
    expect(cappedCalls).toBe(5);
    expect(capped.smallestStdin).toBe('[10, 20, 30, 40, 50, 60]');
  });
});

describe('infinite-loop timeout cutoff', () => {
  it('stops after 2 timeouts and marks remaining sequential tests as skipped', async () => {
    let studentCalls = 0;
    let refCalls = 0;
    const items = Array.from({ length: 8 }, (_, idx) => ({
      id: `t-${idx + 1}`,
      label: `Test ${idx + 1}`,
      stdin: `${idx + 1}`,
      needsRef: true,
    }));

    const outcome = await runSequentialSuiteWithTimeoutCutoff({
      items,
      limitMs: 1000,
      maxTimeouts: 2,
      runStudent: async (stdin) => {
        studentCalls++;
        if (stdin === '1') {
          return makeResult({ stdout: '1\n', durationMs: 5 });
        }
        return makeResult({ timedOut: true, error: 'Timed out', durationMs: 1000 });
      },
      runRef: async () => {
        refCalls++;
        return makeResult({ stdout: '1\n', durationMs: 3 });
      },
    });

    expect(studentCalls).toBe(3);
    expect(refCalls).toBe(1);
    expect(outcome.stoppedByTimeouts).toBe(true);
    expect(outcome.timeoutCount).toBe(2);
    expect(outcome.skippedIndices).toEqual([3, 4, 5, 6, 7]);
  });

  it('finds batch timeout cutoff index at the 2nd timeout', () => {
    expect(
      findTimeoutCutoffIndex([
        makeResult({ stdout: '1' }),
        makeResult({ timedOut: true }),
        makeResult({ stdout: '2' }),
        makeResult({ timedOut: true }),
        makeResult({ timedOut: true }),
      ])
    ).toBe(3);
  });
});
