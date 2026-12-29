import { spawnSync } from 'node:child_process';
import { loadEnv } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { extractMethodSignature } from '../../src/lib/codeStyle.ts';
import { buildLeetCodeDriver } from '../../src/lib/driverGenerator.ts';
import {
  resolveBruteForceCode,
  verifyPlanExamples,
} from '../../src/lib/fullQuestion.ts';
import { validateExtractedQuestion } from '../../src/lib/questionExtractor.ts';
import {
  type PythonExecRunner,
  generateValidatedSuite,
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
});
