import { describe, expect, it } from 'vitest';
import type { RunResult } from '../pyodideRunner';
import type { ConstraintSchema } from '../schema';
import { shrinkFailingInput } from '../shrinker';
import { classifyComparisonResult, evaluateCaseWithReference } from '../testRunner';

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

describe('classifyComparisonResult and evaluateCaseWithReference', () => {
  it('reports reference_problem when the reference solution crashes or times out, never blaming the student', () => {
    const student = makeResult({ stdout: '42\n' });
    const brokenRef = makeResult({ error: 'ZeroDivisionError: division by zero' });

    const cmp = classifyComparisonResult(student, brokenRef);
    expect(cmp.kind).toBe('reference_problem');
    expect(cmp.message).toContain('Reference problem');

    const timeoutRef = makeResult({ timedOut: true, error: 'Execution timed out after 1000 ms.' });
    const cmpTimeout = classifyComparisonResult(student, timeoutRef);
    expect(cmpTimeout.kind).toBe('reference_problem');
  });

  it('reports reference_problem even if student output differs or errors too when reference fails', () => {
    const studentErr = makeResult({ error: 'IndexError: list index out of range' });
    const brokenRef = makeResult({ error: 'SyntaxError: invalid syntax' });

    const cmp = classifyComparisonResult(studentErr, brokenRef);
    expect(cmp.kind).toBe('reference_problem');
  });

  it('reports student_fail only when reference succeeds and student fails or mismatches', () => {
    const okRef = makeResult({ stdout: '10\n' });
    const wrongStudent = makeResult({ stdout: '9\n' });
    const cmpWrong = classifyComparisonResult(wrongStudent, okRef);
    expect(cmpWrong.kind).toBe('student_fail');

    const crashStudent = makeResult({ error: 'IndexError' });
    const cmpCrash = classifyComparisonResult(crashStudent, okRef);
    expect(cmpCrash.kind).toBe('student_fail');
  });

  it('reports pass when both succeed with matching trimmed output', () => {
    const cmp = classifyComparisonResult(
      makeResult({ stdout: '42 \n' }),
      makeResult({ stdout: '42' })
    );
    expect(cmp.kind).toBe('pass');
  });

  it('evaluates via runner and stops cleanly when aborted', async () => {
    const controller = new AbortController();
    let calls = 0;
    const runner = async (code: string) => {
      calls++;
      if (code === 'user') {
        controller.abort();
        return makeResult({ cancelled: true, error: 'Execution stopped by user.' });
      }
      return makeResult({ stdout: '1' });
    };

    const res = await evaluateCaseWithReference(
      runner,
      'user',
      'ref',
      '1\n1',
      1000,
      controller.signal
    );
    expect(res.kind).toBe('cancelled');
    expect(calls).toBe(1);
  });
});

describe('shrinkFailingInput cancellation', () => {
  it('stops shrinking immediately when AbortSignal is aborted', async () => {
    const schema: ConstraintSchema = {
      fields: [
        {
          id: 'arr',
          name: 'a',
          type: 'array',
          lengthMin: 1,
          lengthMax: 100,
          valMin: 1,
          valMax: 100,
          includeNPrefix: true,
          allowDuplicates: true,
        },
      ],
    };

    const controller = new AbortController();
    let evaluations = 0;
    const result = await shrinkFailingInput(
      '6\n1 2 3 4 5 6',
      schema,
      async () => {
        evaluations++;
        controller.abort();
        return true;
      },
      undefined,
      controller.signal
    );

    expect(result.cancelled).toBe(true);
    expect(evaluations).toBe(1);
  });
});
