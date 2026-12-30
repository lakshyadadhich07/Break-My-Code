import { spawnSync } from 'node:child_process';
import { loadEnv } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { extractMethodSignature } from '../../src/lib/codeStyle.ts';
import { buildLeetCodeDriver } from '../../src/lib/driverGenerator.ts';
import {
  evaluateStudentExamples,
  resolveBruteForceCode,
  verifyPlanExamples,
} from '../../src/lib/fullQuestion.ts';
import { validateExtractedQuestion } from '../../src/lib/questionExtractor.ts';
import {
  type PythonExecRunner,
  generateValidatedSuite,
  validateLeetCodeDriverInput,
  validateTestPlan,
} from '../../src/lib/testPlanner.ts';
import { classifyComparisonResult } from '../../src/lib/testRunner.ts';
import extractHandler from '../extract.ts';
import judge0Handler, { type Judge0CaseResult } from '../judge0.ts';
import planTestsHandler from '../plan-tests.ts';

const localPythonRunner: PythonExecRunner = {
  run: async (code: string, stdin: string) => {
    const start = Date.now();
    const res = spawnSync('python', ['-c', code], {
      input: stdin,
      encoding: 'utf8',
      timeout: 5000,
    });
    const durationMs = Date.now() - start;
    if (res.error) {
      return {
        stdout: '',
        stderr: '',
        error: res.error.message,
        timedOut: false,
        durationMs,
      };
    }
    if (res.status !== 0) {
      return {
        stdout: res.stdout || '',
        stderr: res.stderr || '',
        error: res.stderr || `Exited with status ${res.status}`,
        timedOut: false,
        durationMs,
      };
    }
    return {
      stdout: res.stdout || '',
      stderr: res.stderr || '',
      error: null,
      timedOut: false,
      durationMs,
    };
  },
};

async function invokeExtract(question: string) {
  let status = 200;
  let body: unknown = {};
  const res = {
    status(c: number) {
      status = c;
      return res;
    },
    json(d: unknown) {
      body = d;
    },
  };
  await extractHandler(
    { method: 'POST', headers: { 'x-forwarded-for': '127.0.0.1' }, body: { question } },
    res
  );
  if (status !== 200) {
    throw new Error(`/api/extract failed (${status}): ${JSON.stringify(body)}`);
  }
  return validateExtractedQuestion(body);
}

async function invokePlanTests(payload: Record<string, unknown>) {
  let status = 200;
  let body: unknown = {};
  const res = {
    status(c: number) {
      status = c;
      return res;
    },
    json(d: unknown) {
      body = d;
    },
  };
  await planTestsHandler(
    { method: 'POST', headers: { 'x-forwarded-for': '127.0.0.1' }, body: payload },
    res
  );
  if (status !== 200) {
    throw new Error(`/api/plan-tests failed (${status}): ${JSON.stringify(body)}`);
  }
  return validateTestPlan(body);
}

async function invokeJudge0(
  language: 'java' | 'cpp' | 'javascript' | 'python',
  code: string,
  stdins: string[]
): Promise<Judge0CaseResult[]> {
  let status = 200;
  let body: { results?: Judge0CaseResult[]; error?: string } = {};
  const res = {
    status(c: number) {
      status = c;
      return res;
    },
    json(d: unknown) {
      body = d as { results?: Judge0CaseResult[]; error?: string };
    },
  };
  await judge0Handler(
    {
      method: 'POST',
      headers: { 'x-forwarded-for': '127.0.0.1' },
      body: {
        action: 'run_batch',
        language,
        code,
        cases: stdins.map((s, i) => ({ id: String(i), stdin: s })),
        timeLimitSec: 3,
      },
    },
    res
  );
  if (status !== 200 || !body.results) {
    throw new Error(`/api/judge0 failed (${status}): ${body.error}`);
  }
  return body.results;
}

describe('4B Live Gemini + Judge0 Full Question Flow (3 questions)', () => {
  beforeAll(() => {
    const env = loadEnv('development', process.cwd(), '');
    for (const key of ['GEMINI_API_KEY', 'GEMINI_MODEL', 'JUDGE0_API_URL', 'JUDGE0_API_KEY']) {
      if (!process.env[key] && env[key]) {
        process.env[key] = env[key];
      }
    }
    expect(process.env.GEMINI_API_KEY).toBeTruthy();
    expect(process.env.JUDGE0_API_URL).toBeTruthy();
    console.info(
      `[fullQuestionLive] Gemini model=${process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite'}, Judge0=${new URL(process.env.JUDGE0_API_URL!).hostname}`
    );
  });

  it('1. Codeforces-style question with examples (Java student vs Python brute force)', async () => {
    const question = `Maximum Subarray Difference
Given an array of n integers, print the maximum absolute difference |a[i] - a[j]| over any two indices i and j.

Input:
Line 1 contains n (2 <= n <= 10^5).
Line 2 contains n integers a[i] (-10^4 <= a[i] <= 10^4).

Output:
Print a single integer.

Example Input:
4
1 9 3 -2

Example Output:
11`;

    const extracted = await invokeExtract(question);
    expect(extracted.examples.length).toBeGreaterThanOrEqual(1);
    expect(extracted.timeLimitSec).toBe(1);

    let plan = await invokePlanTests({
      inputFormatAndConstraints: extracted.inputFormatAndConstraints,
      outputFormat: extracted.outputFormat,
      timeLimitSec: extracted.timeLimitSec,
      mode: 'full_question',
      studentStyle: 'codeforces',
      correctStyle: 'codeforces',
      questionText: question,
      examples: extracted.examples,
    });
    expect(plan.supported).toBe(true);
    expect(plan.bruteForceCode).toBeTruthy();

    let verified = await verifyPlanExamples(
      localPythonRunner,
      plan,
      extracted.examples,
      'codeforces',
      null
    );
    if (!verified.ok) {
      plan = await invokePlanTests({
        inputFormatAndConstraints: extracted.inputFormatAndConstraints,
        outputFormat: extracted.outputFormat,
        timeLimitSec: extracted.timeLimitSec,
        mode: 'full_question',
        studentStyle: 'codeforces',
        correctStyle: 'codeforces',
        questionText: question,
        examples: extracted.examples,
        previousFailureFeedback: verified.details,
      });
      verified = await verifyPlanExamples(
        localPythonRunner,
        plan,
        extracted.examples,
        'codeforces',
        null
      );
    }
    expect(verified.ok).toBe(true);

    const suite = await generateValidatedSuite(localPythonRunner, plan, 101, 2);
    expect(suite.error).toBeNull();
    expect(suite.cases.length).toBeGreaterThan(0);

    const studentJava = `import java.util.*;
public class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        int n = sc.nextInt();
        int mn = Integer.MAX_VALUE, mx = Integer.MIN_VALUE;
        for (int i = 0; i < n; i++) {
            int v = sc.nextInt();
            mn = Math.min(mn, v);
            mx = Math.max(mx, v);
        }
        System.out.println(mx - mn);
    }
}`;
    const testCases = suite.cases.slice(0, 4);
    const bf = resolveBruteForceCode(plan.bruteForceCode!, 'codeforces', null);
    expect(bf.ok).toBe(true);

    const judgeResults = await invokeJudge0(
      'java',
      studentJava,
      testCases.map((c) => c.stdin)
    );
    for (let i = 0; i < testCases.length; i++) {
      const bfRes = await localPythonRunner.run(bf.code, testCases[i].stdin, 3000);
      const cmp = classifyComparisonResult(
        {
          stdout: judgeResults[i].stdout,
          stderr: judgeResults[i].stderr,
          error: judgeResults[i].error,
          timedOut: judgeResults[i].timedOut,
          durationMs: judgeResults[i].durationMs,
        },
        bfRes
      );
      expect(cmp.kind).toBe('pass');
    }
  }, 60_000);

  it('2. LeetCode-style question with examples (JavaScript student vs Python brute force)', async () => {
    const question = `Two Sum
Given an array of integers nums (2 <= len(nums) <= 10^4, -10^6 <= nums[i] <= 10^6) and an integer target (-10^6 <= target <= 10^6), return indices of the two numbers such that they add up to target. You may assume each input has exactly one solution, and you may not use the same element twice.

Example 1:
Input: nums = [2, 7, 11, 15], target = 9
Output: [0, 1]`;

    const extracted = await invokeExtract(question);
    expect(extracted.examples.length).toBeGreaterThanOrEqual(1);

    const studentJs = `/**
 * @param {number[]} nums
 * @param {number} target
 * @return {number[]}
 */
var twoSum = function(nums, target) {
    const seen = new Map();
    for (let i = 0; i < nums.length; i++) {
        const need = target - nums[i];
        if (seen.has(need)) return [seen.get(need), i];
        seen.set(nums[i], i);
    }
    return [];
};`;
    const sig = extractMethodSignature(studentJs, 'javascript', extracted.outputFormat)!;
    const wrappedJs = buildLeetCodeDriver(studentJs, 'javascript', sig);
    expect(wrappedJs.supported).toBe(true);

    let plan = await invokePlanTests({
      inputFormatAndConstraints: extracted.inputFormatAndConstraints,
      outputFormat: extracted.outputFormat,
      timeLimitSec: extracted.timeLimitSec,
      mode: 'full_question',
      studentStyle: 'leetcode',
      correctStyle: 'leetcode',
      methodSignature: sig,
      questionText: question,
      examples: extracted.examples,
    });
    expect(plan.supported).toBe(true);

    let verified = await verifyPlanExamples(
      localPythonRunner,
      plan,
      extracted.examples,
      'leetcode',
      sig
    );
    if (!verified.ok) {
      plan = await invokePlanTests({
        inputFormatAndConstraints: extracted.inputFormatAndConstraints,
        outputFormat: extracted.outputFormat,
        timeLimitSec: extracted.timeLimitSec,
        mode: 'full_question',
        studentStyle: 'leetcode',
        correctStyle: 'leetcode',
        methodSignature: sig,
        questionText: question,
        examples: extracted.examples,
        previousFailureFeedback: verified.details,
      });
      verified = await verifyPlanExamples(
        localPythonRunner,
        plan,
        extracted.examples,
        'leetcode',
        sig
      );
    }
    expect(verified.ok).toBe(true);

    const suite = await generateValidatedSuite(localPythonRunner, plan, 202, 2);
    expect(suite.error).toBeNull();
    const testCases = suite.cases.slice(0, 3);
    const bf = resolveBruteForceCode(plan.bruteForceCode!, 'leetcode', sig);
    expect(bf.ok).toBe(true);

    const jsResults = await invokeJudge0(
      'javascript',
      wrappedJs.wrappedCode,
      testCases.map((c) => c.stdin)
    );
    for (let i = 0; i < testCases.length; i++) {
      const bfRes = await localPythonRunner.run(bf.code, testCases[i].stdin, 3000);
      const cmp = classifyComparisonResult(
        {
          stdout: jsResults[i].stdout,
          stderr: jsResults[i].stderr,
          error: jsResults[i].error,
          timedOut: jsResults[i].timedOut,
          durationMs: jsResults[i].durationMs,
        },
        bfRes
      );
      expect(cmp.kind).toBe('pass');
    }
  }, 60_000);

  it('3. Question with NO examples labels verdicts unverified reference (C++ student)', async () => {
    const question = `Sum of Squares
Given an integer n (1 <= n <= 50) followed by n integers a[i] (-100 <= a[i] <= 100), print the sum of squares of all elements.
Input format: Line 1 has n. Line 2 has n space-separated integers.
Output format: Print one integer.`;

    const extracted = await invokeExtract(question);
    expect(extracted.examples).toEqual([]);
    expect(extracted.examplesDetected).toBe(false);

    const plan = await invokePlanTests({
      inputFormatAndConstraints: extracted.inputFormatAndConstraints,
      outputFormat: extracted.outputFormat,
      timeLimitSec: extracted.timeLimitSec,
      mode: 'full_question',
      studentStyle: 'codeforces',
      correctStyle: 'codeforces',
      questionText: question,
      examples: [],
    });
    expect(plan.supported).toBe(true);
    expect(plan.bruteForceCode).toBeTruthy();

    const suite = await generateValidatedSuite(localPythonRunner, plan, 303, 2);
    expect(suite.error).toBeNull();
    const testCases = suite.cases.slice(0, 3);

    const studentCpp = `#include <iostream>
using namespace std;
int main() {
    int n; cin >> n;
    long long ans = 0;
    for (int i = 0; i < n; i++) {
        long long x; cin >> x;
        ans += x * x;
    }
    cout << ans << "\\n";
    return 0;
}`;
    const cppResults = await invokeJudge0(
      'cpp',
      studentCpp,
      testCases.map((c) => c.stdin)
    );
    const bf = resolveBruteForceCode(plan.bruteForceCode!, 'codeforces', null);
    for (let i = 0; i < testCases.length; i++) {
      const bfRes = await localPythonRunner.run(bf.code, testCases[i].stdin, 3000);
      const cmp = classifyComparisonResult(
        {
          stdout: cppResults[i].stdout,
          stderr: cppResults[i].stderr,
          error: cppResults[i].error,
          timedOut: cppResults[i].timedOut,
          durationMs: cppResults[i].durationMs,
        },
        bfRes
      );
      expect(cmp.kind).toBe('pass');
    }
  }, 60_000);

  it('4. LeetCode kthDistinct (string[], int -> string including "") passes extraction, planning, format check, and Judge0/Python across all 4 languages', async () => {
    const question = `2053. Kth Distinct String in an Array
A distinct string is a string that is present only once in an array.
Given an array of strings arr, and an integer k, return the kth distinct string present in arr. If there are fewer than k distinct strings, return an empty string "".
Example 1: Input: arr = ["d","b","c","b","c","a"], k = 2 Output: "a"
Example 2: Input: arr = ["aaa","aa","a"], k = 1 Output: "aaa"
Example 3: Input: arr = ["a","b","a"], k = 3 Output: ""
Constraints: 1 <= k <= arr.length <= 1000, 1 <= arr[i].length <= 5, arr[i] consists of lowercase English letters.`;

    const extracted = await invokeExtract(question);
    expect(extracted.examples.length).toBeGreaterThanOrEqual(3);
    expect(extracted.suggestedSignature?.methodName).toBe('kthDistinct');

    const sig = extracted.suggestedSignature!;
    const plan = await invokePlanTests({
      inputFormatAndConstraints: extracted.inputFormatAndConstraints,
      outputFormat: extracted.outputFormat,
      timeLimitSec: extracted.timeLimitSec,
      mode: 'full_question',
      studentStyle: 'leetcode',
      correctStyle: 'leetcode',
      methodSignature: sig,
      questionText: question,
      examples: extracted.examples,
    });
    expect(plan.supported).toBe(true);
    expect(plan.bruteForceCode).toBeTruthy();

    const exCheck = await verifyPlanExamples(
      localPythonRunner,
      plan,
      extracted.examples,
      'leetcode',
      sig
    );
    expect(exCheck.ok).toBe(true);

    const suite = await generateValidatedSuite(
      localPythonRunner,
      plan,
      404,
      3,
      undefined,
      sig
    );
    expect(suite.error).toBeNull();
    expect(suite.cases.length).toBeGreaterThan(0);
    for (const c of suite.cases) {
      expect(validateLeetCodeDriverInput(c.stdin, sig).valid).toBe(true);
    }

    const bf = resolveBruteForceCode(plan.bruteForceCode!, 'leetcode', sig);
    expect(bf.ok).toBe(true);
    const stdins = [
      ...exCheck.convertedExamples.map((e) => e.input),
      ...suite.cases.slice(0, 2).map((c) => c.stdin),
    ];

    const studentSolutions = {
      python: `class Solution:\n    def kthDistinct(self, arr: List[str], k: int) -> str:\n        counts = {}\n        for s in arr: counts[s] = counts.get(s, 0) + 1\n        for s in arr:\n            if counts[s] == 1:\n                k -= 1\n                if k == 0: return s\n        return ""`,
      java: `class Solution {\n    public String kthDistinct(String[] arr, int k) {\n        Map<String, Integer> m = new HashMap<>();\n        for (String s : arr) m.put(s, m.getOrDefault(s, 0) + 1);\n        for (String s : arr) if (m.get(s) == 1 && --k == 0) return s;\n        return "";\n    }\n}`,
      cpp: `class Solution {\npublic:\n    string kthDistinct(vector<string>& arr, int k) {\n        unordered_map<string, int> m;\n        for (auto& s : arr) m[s]++;\n        for (auto& s : arr) if (m[s] == 1 && --k == 0) return s;\n        return "";\n    }\n};`,
      javascript: `/**\n * @param {string[]} arr\n * @param {number} k\n * @return {string}\n */\nvar kthDistinct = function(arr, k) {\n    const m = new Map();\n    for (const s of arr) m.set(s, (m.get(s) || 0) + 1);\n    for (const s of arr) if (m.get(s) === 1 && --k === 0) return s;\n    return "";\n};`,
    } as const;

    const bfGeneratedOuts = await Promise.all(
      suite.cases.slice(0, 2).map((c) => localPythonRunner.run(bf.code, c.stdin, 3000))
    );

    for (const lang of ['python', 'java', 'cpp', 'javascript'] as const) {
      const code = studentSolutions[lang];
      const lSig = extractMethodSignature(code, lang)!;
      const drv = buildLeetCodeDriver(code, lang, lSig);
      expect(drv.supported).toBe(true);

      const results =
        lang === 'python'
          ? await Promise.all(stdins.map((s) => localPythonRunner.run(drv.wrappedCode, s, 3000)))
          : (await invokeJudge0(lang, drv.wrappedCode, stdins)).map((r) => ({
              stdout: r.stdout,
              stderr: r.stderr,
              error: r.error,
              timedOut: r.timedOut,
              durationMs: r.durationMs,
            }));

      const exEvals = await evaluateStudentExamples(
        exCheck.convertedExamples,
        results.slice(0, exCheck.convertedExamples.length),
        'leetcode',
        lSig
      );
      for (const ev of exEvals) {
        expect(ev.kind).toBe('pass');
      }

      for (let i = 0; i < bfGeneratedOuts.length; i++) {
        const cmp = classifyComparisonResult(
          results[exCheck.convertedExamples.length + i],
          bfGeneratedOuts[i],
          { allowEmptyStringResult: true }
        );
        expect(cmp.kind).toBe('pass');
      }
    }
  }, 120_000);

  it('5. LeetCode two strings (str, str -> bool) and 2D int[][] matrix (list[list[int]] -> int) pass extraction, planning, format validation, and Judge0 across languages', async () => {
    // A: Two string arguments (Valid Anagram)
    const strQuestion = `242. Valid Anagram
Given two strings s and t, return true if t is an anagram of s, and false otherwise.
Example 1: Input: s = "anagram", t = "nagaram" Output: true
Example 2: Input: s = "rat", t = "car" Output: false
Constraints: 1 <= s.length, t.length <= 50000, s and t consist of lowercase English letters.`;

    const extStr = await invokeExtract(strQuestion);
    const sigStr = extStr.suggestedSignature!;
    const planStr = await invokePlanTests({
      inputFormatAndConstraints: extStr.inputFormatAndConstraints,
      outputFormat: extStr.outputFormat,
      timeLimitSec: 1,
      mode: 'full_question',
      studentStyle: 'leetcode',
      correctStyle: 'leetcode',
      methodSignature: sigStr,
      questionText: strQuestion,
      examples: extStr.examples,
    });
    expect(planStr.supported).toBe(true);
    const strExCheck = await verifyPlanExamples(
      localPythonRunner,
      planStr,
      extStr.examples,
      'leetcode',
      sigStr
    );
    expect(strExCheck.ok).toBe(true);
    const strSuite = await generateValidatedSuite(
      localPythonRunner,
      planStr,
      505,
      2,
      undefined,
      sigStr
    );
    expect(strSuite.error).toBeNull();
    for (const c of strSuite.cases) {
      expect(validateLeetCodeDriverInput(c.stdin, sigStr).valid).toBe(true);
    }

    const anagramCpp = `class Solution {\npublic:\n    bool isAnagram(string s, string t) {\n        if (s.size() != t.size()) return false;\n        int c[26] = {};\n        for (char ch : s) c[ch-'a']++;\n        for (char ch : t) if (--c[ch-'a'] < 0) return false;\n        return true;\n    }\n};`;
    const cppDrv = buildLeetCodeDriver(anagramCpp, 'cpp', extractMethodSignature(anagramCpp, 'cpp')!);
    expect(cppDrv.supported).toBe(true);
    const strStdins = strExCheck.convertedExamples.map((e) => e.input);
    const cppRes = await invokeJudge0('cpp', cppDrv.wrappedCode, strStdins);
    expect(cppRes[0].error).toBeNull();
    expect(cppRes[0].stdout.trim()).toBe('true');
    expect(cppRes[1].stdout.trim()).toBe('false');

    // B: 2D int[][] matrix (Matrix Diagonal Sum)
    const gridQuestion = `1572. Matrix Diagonal Sum
Given a square matrix mat, return the sum of the matrix diagonals.
Only include the sum of all the elements on the primary diagonal and all the elements on the secondary diagonal that are not part of the primary diagonal.
Example 1: Input: mat = [[1,2,3],[4,5,6],[7,8,9]] Output: 25
Example 2: Input: mat = [[5]] Output: 5
Constraints: n == mat.length == mat[i].length, 1 <= n <= 100, 1 <= mat[i][j] <= 100.`;

    const extGrid = await invokeExtract(gridQuestion);
    const sigGrid = extGrid.suggestedSignature!;
    const planGrid = await invokePlanTests({
      inputFormatAndConstraints: extGrid.inputFormatAndConstraints,
      outputFormat: extGrid.outputFormat,
      timeLimitSec: 1,
      mode: 'full_question',
      studentStyle: 'leetcode',
      correctStyle: 'leetcode',
      methodSignature: sigGrid,
      questionText: gridQuestion,
      examples: extGrid.examples,
    });
    expect(planGrid.supported).toBe(true);
    const gridExCheck = await verifyPlanExamples(
      localPythonRunner,
      planGrid,
      extGrid.examples,
      'leetcode',
      sigGrid
    );
    expect(gridExCheck.ok).toBe(true);
    const gridSuite = await generateValidatedSuite(
      localPythonRunner,
      planGrid,
      606,
      2,
      undefined,
      sigGrid
    );
    expect(gridSuite.error).toBeNull();
    for (const c of gridSuite.cases) {
      expect(validateLeetCodeDriverInput(c.stdin, sigGrid).valid).toBe(true);
    }

    const diagJs = `/**\n * @param {number[][]} mat\n * @return {number}\n */\nvar diagonalSum = function(mat) {\n    let s = 0, n = mat.length;\n    for (let i = 0; i < n; i++) {\n        s += mat[i][i];\n        if (i !== n - 1 - i) s += mat[i][n - 1 - i];\n    }\n    return s;\n};`;
    const diagSig = extractMethodSignature(diagJs, 'javascript')!;
    expect(diagSig.unsupportedTypes).toEqual([]);
    const jsDrv = buildLeetCodeDriver(diagJs, 'javascript', diagSig);
    expect(jsDrv.supported).toBe(true);
    const gridStdins = gridExCheck.convertedExamples.map((e) => e.input);
    const jsRes = await invokeJudge0('javascript', jsDrv.wrappedCode, gridStdins);
    expect(jsRes[0].error).toBeNull();
    expect(jsRes[0].stdout.trim()).toBe('25');
    expect(jsRes[1].stdout.trim()).toBe('5');
  }, 120_000);
});
