import { describe, expect, it } from 'vitest';
import { extractMethodSignature } from '../codeStyle';
import {
  generateValidatedSuite,
  validateLeetCodeDriverInput,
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

  it('rejects generated LeetCode inputs that violate driver JSON format as a test generation problem', async () => {
    const sig = extractMethodSignature(
      'class Solution:\n    def kthDistinct(self, arr: List[str], k: int) -> str:\n        pass',
      'python'
    )!;

    expect(validateLeetCodeDriverInput('["d","b","a"]\n2', sig).valid).toBe(true);
    expect(validateLeetCodeDriverInput('3\nd b a\n2', sig).valid).toBe(false);
    expect(validateLeetCodeDriverInput("['d','b','a']\n2", sig).valid).toBe(false);

    const gridSig = extractMethodSignature(
      'class Solution:\n    def transpose(self, matrix: List[List[int]]) -> List[List[int]]:\n        pass',
      'python'
    )!;
    expect(validateLeetCodeDriverInput('[[1,2],[3,4]]', gridSig).valid).toBe(true);
    expect(validateLeetCodeDriverInput('[1,2,3,4]', gridSig).valid).toBe(false);

    const badGeneratorRunner: PythonExecRunner = {
      run: async (code) => {
        if (code.includes('generate(')) {
          return {
            stdout: '3\nd b a\n2\n',
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 1,
          };
        }
        return {
          stdout: JSON.stringify({ valid: true, reason: 'ok' }),
          stderr: '',
          error: null,
          timedOut: false,
          durationMs: 1,
        };
      },
    };

    const res = await generateValidatedSuite(
      badGeneratorRunner,
      {
        ...DEMO_MAX_PAIR_SUM_PLAN,
        allowedProfiles: ['min', 'random'],
      },
      10,
      1,
      undefined,
      sig
    );

    expect(res.cases).toHaveLength(0);
    expect(res.formatMismatchCount).toBe(2);
    expect(res.error).toContain('Test generation problem:');
    expect(res.error).toContain('LeetCode driver JSON format');
  });
});
