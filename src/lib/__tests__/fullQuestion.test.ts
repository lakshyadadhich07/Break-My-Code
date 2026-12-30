import { describe, expect, it } from 'vitest';
import { extractMethodSignature } from '../codeStyle.ts';
import {
  convertExampleInputForDriver,
  convertExampleOutputForDriver,
  evaluateStudentExamples,
  resolveBruteForceCode,
  verifyPlanExamples,
} from '../fullQuestion.ts';
import { validateExtractedQuestion } from '../questionExtractor.ts';
import { generateMaxStressCases, type PythonExecRunner } from '../testPlanner.ts';
import { classifyComparisonResult } from '../testRunner.ts';
import { DEMO_MAX_PAIR_SUM_PLAN } from '../types.ts';

describe('4B example conversion and extraction validation', () => {
  it('converts LeetCode assignment examples and Python literals to driver JSON-per-line', () => {
    const sig = extractMethodSignature(
      'class Solution:\n    def twoSum(self, nums: List[int], target: int) -> List[int]:\n        pass',
      'python'
    )!;
    expect(
      convertExampleInputForDriver('Input: nums = [2, 7, 11, 15], target = 9', sig)
    ).toBe('[2,7,11,15]\n9');
    expect(convertExampleOutputForDriver('Output: [0, 1]', sig)).toBe('[0,1]');

    const treeSig = extractMethodSignature(
      'class Solution:\n    def level(self, root: Optional[TreeNode], flag: bool, s: str) -> List[List[str]]:\n        pass',
      'python',
      'Return in any order'
    )!;
    expect(
      convertExampleInputForDriver("root = [1, None, 2], flag = True, s = 'hi'", treeSig)
    ).toBe('[1,null,2]\ntrue\n"hi"');
    expect(
      convertExampleOutputForDriver("[['tea', 'eat'], ['bat']]", treeSig)
    ).toBe('[["bat"],["eat","tea"]]');
  });

  it('preserves Codeforces examples untouched and validates extracted examples + suggestedSignature', () => {
    expect(convertExampleInputForDriver('4\n1 5 3 2', null)).toBe('4\n1 5 3 2');

    const extracted = validateExtractedQuestion({
      inputFormatAndConstraints: 'Line 1: n',
      outputFormat: 'Single integer',
      timeLimitSec: 1,
      examples: [{ input: '3\n1 2 3', output: '6' }],
      suggestedSignature: {
        methodName: 'solve',
        params: [{ name: 'nums', type: 'List[int]' }],
        returnType: 'int',
      },
      ambiguities: [],
    });
    expect(extracted.examples).toEqual([{ input: '3\n1 2 3', output: '6' }]);
    expect(extracted.examplesDetected).toBe(true);
    expect(extracted.suggestedSignature?.methodName).toBe('solve');
    expect(extracted.suggestedSignature?.params[0].type).toBe('list[int]');
  });
});

describe('4B full-question trust rules', () => {
  it('wraps Python LeetCode bruteForceCode when studentStyle is leetcode', () => {
    const sig = extractMethodSignature(
      'class Solution:\n    def solve(self, nums: List[int]) -> int:\n        pass',
      'python'
    )!;
    const resolved = resolveBruteForceCode(
      'class Solution:\n    def solve(self, nums):\n        return sum(nums)',
      'leetcode',
      sig
    );
    expect(resolved.ok).toBe(true);
    expect(resolved.code).toContain('__bmc_driver_main');
  });

  it('rejects examples when validator rejects input or brute force disagrees', async () => {
    const badValidatorRunner: PythonExecRunner = {
      run: async () => ({
        stdout: JSON.stringify({ valid: false, reason: 'n out of range' }),
        stderr: '',
        error: null,
        timedOut: false,
        durationMs: 1,
      }),
    };

    const planWithBf = {
      ...DEMO_MAX_PAIR_SUM_PLAN,
      bruteForceCode: 'print(8)',
    };

    const resValFail = await verifyPlanExamples(
      badValidatorRunner,
      planWithBf,
      [{ input: '4\n1 5 3 2', output: '8' }],
      'codeforces',
      null
    );
    expect(resValFail.ok).toBe(false);
    expect(resValFail.details).toContain('Validator rejected Example #1');

    const mismatchRunner: PythonExecRunner = {
      run: async (code) => {
        if (code.includes('validate(')) {
          return {
            stdout: JSON.stringify({ valid: true, reason: 'ok' }),
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 1,
          };
        }
        return {
          stdout: '999\n',
          stderr: '',
          error: null,
          timedOut: false,
          durationMs: 1,
        };
      },
    };
    const resBfMismatch = await verifyPlanExamples(
      mismatchRunner,
      planWithBf,
      [{ input: '4\n1 5 3 2', output: '8' }],
      'codeforces',
      null
    );
    expect(resBfMismatch.ok).toBe(false);
    expect(resBfMismatch.details).toContain('mismatch');
  });

  it('uses custom checkerCode during example verification for multiple valid answers', async () => {
    const runner: PythonExecRunner = {
      run: async (code) => {
        if (code.includes('validate(')) {
          return {
            stdout: JSON.stringify({ valid: true, reason: 'ok' }),
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 1,
          };
        }
        if (code.includes('check(')) {
          return {
            stdout: JSON.stringify({ ok: true, reason: 'Valid permutation' }),
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 1,
          };
        }
        return {
          stdout: '2 1\n',
          stderr: '',
          error: null,
          timedOut: false,
          durationMs: 1,
        };
      },
    };

    const res = await verifyPlanExamples(
      runner,
      {
        ...DEMO_MAX_PAIR_SUM_PLAN,
        bruteForceCode: 'print("2 1")',
        checkerCode: 'def check(i, s, r): return (True, "ok")',
      },
      [{ input: '2', output: '1 2' }],
      'codeforces',
      null
    );
    expect(res.ok).toBe(true);
  });

  it('never blames brute-force crash or timeout on the student', () => {
    const cmp = classifyComparisonResult(
      { stdout: '8\n', stderr: '', error: null, timedOut: false, durationMs: 5 },
      { stdout: '', stderr: 'ZeroDivisionError', error: 'ZeroDivisionError', timedOut: false, durationMs: 5 }
    );
    expect(cmp.kind).toBe('reference_problem');
  });

  it('generates max-size stress cases validated by validator when sizeParam.max > 100', async () => {
    const runner: PythonExecRunner = {
      run: async (code) => {
        if (code.includes('generate(')) {
          return {
            stdout: '200000\n' + '1 '.repeat(200).trim(),
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 5,
          };
        }
        return {
          stdout: JSON.stringify({ valid: true, reason: 'ok' }),
          stderr: '',
          error: null,
          timedOut: false,
          durationMs: 2,
        };
      },
    };
    const res = await generateMaxStressCases(runner, DEMO_MAX_PAIR_SUM_PLAN, 501, 1);
    expect(res.cases).toHaveLength(1);
    expect(res.cases[0].kind).toBe('stress');
    expect(res.skippedReason).toBeNull();
  });

  it('4B Fix 1: evaluates every question example and labels failures as "fails Example N"', async () => {
    const results = await evaluateStudentExamples(
      [
        { input: '3\n1 2 3', expectedOutput: '5' },
        { input: '1\n7', expectedOutput: '7' },
        { input: '2\n-1 -2', expectedOutput: '-3' },
      ],
      [
        { stdout: '5\n', stderr: '', error: null, timedOut: false, durationMs: 4 },
        { stdout: '', stderr: 'IndexError: list index out of range', error: 'IndexError', timedOut: false, durationMs: 3 },
        { stdout: '', stderr: '', error: null, timedOut: false, durationMs: 2 },
      ],
      'codeforces',
      null
    );

    expect(results).toHaveLength(3);
    expect(results[0].kind).toBe('pass');
    expect(results[1].kind).toBe('student_fail');
    expect(results[1].failLabel).toBe('fails Example 2');
    expect(results[1].message).toContain('fails Example 2');
    expect(results[2].kind).toBe('student_fail');
    expect(results[2].failLabel).toBe('fails Example 3');
  });

  it('4B Fix 2: reports a skipped reason if max-size stress case cannot be validated', async () => {
    const failingValidator: PythonExecRunner = {
      run: async (code) => {
        if (code.includes('generate(')) {
          return {
            stdout: '200000\n1 2',
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 2,
          };
        }
        return {
          stdout: JSON.stringify({ valid: false, reason: 'array length mismatch' }),
          stderr: '',
          error: null,
          timedOut: false,
          durationMs: 2,
        };
      },
    };
    const res = await generateMaxStressCases(failingValidator, DEMO_MAX_PAIR_SUM_PLAN, 501, 1);
    expect(res.cases).toHaveLength(0);
    expect(res.skippedReason).toContain('was skipped');
    expect(res.skippedReason).toContain('array length mismatch');
  });

  it('4B Fix 4: returns explicit reason when brute-force reference cannot be prepared', () => {
    const sig = extractMethodSignature(
      'class Solution:\n    def twoSum(self, nums: List[int], target: int) -> List[int]:\n        pass',
      'python'
    )!;
    const wrongStyle = resolveBruteForceCode(
      'import sys\ndata = sys.stdin.read().split()\nprint(data)',
      'leetcode',
      sig
    );
    expect(wrongStyle.ok).toBe(false);
    expect(wrongStyle.error).toContain('reads stdin instead of defining a LeetCode method');

    const bfClassForCf = resolveBruteForceCode(
      'class Solution:\n    def solve(self, nums):\n        return 0',
      'codeforces',
      null
    );
    expect(bfClassForCf.ok).toBe(false);
    expect(bfClassForCf.error).toContain('LeetCode class/function instead of reading standard input');
  });

  it('allows valid empty string "" returns on LeetCode str problems (e.g. kthDistinct Example 3)', async () => {
    const sig = extractMethodSignature(
      'class Solution:\n    def kthDistinct(self, arr: List[str], k: int) -> str:\n        pass',
      'python'
    )!;
    const converted = [
      {
        input: convertExampleInputForDriver('arr = ["d","b","c","b","c","a"], k = 2', sig),
        expectedOutput: convertExampleOutputForDriver('"a"', sig),
      },
      {
        input: convertExampleInputForDriver('arr = ["a","b","a"], k = 3', sig),
        expectedOutput: convertExampleOutputForDriver('""', sig),
      },
    ];
    expect(converted[1].input).toBe('["a","b","a"]\n3');
    expect(converted[1].expectedOutput).toBe('');

    const evals = await evaluateStudentExamples(
      converted,
      [
        { stdout: 'a\n', stderr: '', error: null, timedOut: false, durationMs: 1 },
        { stdout: '\n', stderr: '', error: null, timedOut: false, durationMs: 1 },
      ],
      'leetcode',
      sig
    );
    expect(evals[0].kind).toBe('pass');
    expect(evals[1].kind).toBe('pass');

    const cmpGen = classifyComparisonResult(
      { stdout: '\n', stderr: '', error: null, timedOut: false, durationMs: 1 },
      { stdout: '\n', stderr: '', error: null, timedOut: false, durationMs: 1 },
      { allowEmptyStringResult: true }
    );
    expect(cmpGen.kind).toBe('pass');
  });
});
