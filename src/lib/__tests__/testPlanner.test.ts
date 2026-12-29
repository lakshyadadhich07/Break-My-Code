import { describe, expect, it } from 'vitest';
import {
  generateValidatedSuite,
  validateTestPlan,
  type PythonExecRunner,
} from '../testPlanner';
import { DEMO_MAX_PAIR_SUM_PLAN } from '../types';

describe('validateTestPlan', () => {
  it('marks plan unsupported if generator or validator is missing', () => {
    const plan = validateTestPlan({
      constraintSummary: 'Tree with n nodes',
      sizeParam: { name: 'n', min: 1, max: 100, defaultSmall: 8, defaultStress: 100 },
      allowedProfiles: ['min', 'random'],
      generatorCode: '',
      validatorCode: 'def validate(x): return (True, "ok")',
      supported: true,
    });
    expect(plan.supported).toBe(false);
    expect(plan.unsupportedReason).toBeTruthy();
  });

  it('validates a complete AI test plan cleanly', () => {
    const plan = validateTestPlan(DEMO_MAX_PAIR_SUM_PLAN);
    expect(plan.supported).toBe(true);
    expect(plan.sizeParam?.name).toBe('n');
    expect(plan.sizeParam?.max).toBe(200000);
  });
});

describe('generateValidatedSuite', () => {
  it('stops cleanly and never guesses when plan is unsupported', async () => {
    const runner: PythonExecRunner = {
      run: async () => ({
        stdout: '',
        stderr: '',
        error: null,
        timedOut: false,
        durationMs: 1,
      }),
    };

    const res = await generateValidatedSuite(runner, {
      constraintSummary: '',
      sizeParam: null,
      allowedProfiles: ['random'],
      generatorCode: '',
      validatorCode: '',
      checkerCode: null,
      bruteForceCode: null,
      supported: false,
      unsupportedReason: 'Format missing graph edge definition.',
      ambiguities: [],
    });

    expect(res.cases).toHaveLength(0);
    expect(res.error).toContain('Format missing graph edge definition');
  });

  it('rejects any generated input where validator returns valid=false', async () => {
    let callIdx = 0;
    const runner: PythonExecRunner = {
      run: async (code) => {
        if (code.includes('generate(')) {
          callIdx++;
          return {
            stdout: callIdx === 1 ? 'BAD_INPUT' : '1\n5',
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 1,
          };
        }
        // Validator call
        return {
          stdout:
            callIdx === 1
              ? JSON.stringify({ valid: false, reason: 'Bad format' })
              : JSON.stringify({ valid: true, reason: 'ok' }),
          stderr: '',
          error: null,
          timedOut: false,
          durationMs: 1,
        };
      },
    };

    const res = await generateValidatedSuite(
      runner,
      {
        ...DEMO_MAX_PAIR_SUM_PLAN,
        allowedProfiles: ['min', 'random'],
      },
      10,
      1
    );

    expect(res.error).toBeNull();
    expect(res.rejectedCount).toBe(1);
    expect(res.cases).toHaveLength(1);
    expect(res.cases[0].stdin).toBe('1\n5');
  });
});
