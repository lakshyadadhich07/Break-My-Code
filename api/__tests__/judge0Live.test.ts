import { loadEnv } from 'vite';
import { beforeAll, describe, expect, it } from 'vitest';
import { extractMethodSignature } from '../../src/lib/codeStyle.ts';
import { buildLeetCodeDriver } from '../../src/lib/driverGenerator.ts';
import judge0Handler, { type Judge0CaseResult } from '../judge0.ts';

async function callServerJudge0(
  language: 'java' | 'cpp' | 'javascript' | 'python',
  code: string,
  stdin: string
): Promise<{ status: number; body: { results?: Judge0CaseResult[]; error?: string } }> {
  let status = 200;
  let payload: { results?: Judge0CaseResult[]; error?: string } = {};
  const res = {
    status(c: number) {
      status = c;
      return res;
    },
    json(d: unknown) {
      payload = d as { results?: Judge0CaseResult[]; error?: string };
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
        cases: [{ id: 'live-1', stdin }],
        timeLimitSec: 3,
      },
    },
    res
  );
  return { status, body: payload };
}

describe('Real Judge0 server calls (Java -> C++ -> JavaScript -> Python)', () => {
  let targetHost = '';

  beforeAll(() => {
    const env = loadEnv('development', process.cwd(), '');
    if (!process.env.JUDGE0_API_URL && env.JUDGE0_API_URL) {
      process.env.JUDGE0_API_URL = env.JUDGE0_API_URL;
    }
    if (!process.env.JUDGE0_API_KEY && env.JUDGE0_API_KEY) {
      process.env.JUDGE0_API_KEY = env.JUDGE0_API_KEY;
    }
    if (!process.env.JUDGE0_API_URL) {
      process.env.JUDGE0_API_URL = 'https://ce.judge0.com';
    }
    targetHost = new URL(process.env.JUDGE0_API_URL).hostname;
    console.info(`[judge0Live] Testing real Judge0 calls against host: ${targetHost}`);
  });

  // 1. JAVA FIRST (Codeforces class Main + LeetCode class Solution driver)
  it('1. runs Java Codeforces (class Main) and Java LeetCode driver via Judge0', async () => {
    const cfJava = `import java.util.*;
class Main {
    public static void main(String[] args) {
        Scanner sc = new Scanner(System.in);
        int n = sc.nextInt();
        int sum = 0;
        for (int i = 0; i < n; i++) sum += sc.nextInt();
        System.out.println(sum);
    }
}`;
    const cfRes = await callServerJudge0('java', cfJava, '3\n10 20 30');
    expect(cfRes.status).toBe(200);
    expect(cfRes.body.results?.[0].error).toBeNull();
    expect(cfRes.body.results?.[0].stdout.trim()).toBe('60');

    const lcJava = `class Solution {
    public int[] twoSum(int[] nums, int target) {
        for (int i = 0; i < nums.length; i++)
            for (int j = i + 1; j < nums.length; j++)
                if (nums[i] + nums[j] == target) return new int[]{i, j};
        return new int[]{};
    }
}`;
    const sig = extractMethodSignature(lcJava, 'java')!;
    const wrapped = buildLeetCodeDriver(lcJava, 'java', sig);
    expect(wrapped.supported).toBe(true);
    const lcRes = await callServerJudge0('java', wrapped.wrappedCode, '[2,7,11,15]\n9');
    expect(lcRes.status).toBe(200);
    expect(lcRes.body.results?.[0].error).toBeNull();
    expect(lcRes.body.results?.[0].stdout.trim()).toBe('[0,1]');

    // Codeforces Java with FastScanner before Main and a nested helper class inside Main above main()
    const cfWithHelpers = `import java.io.*;
import java.util.*;

class FastScanner {
    private final Scanner sc = new Scanner(System.in);
    int nextInt() { return sc.nextInt(); }
}

public class Main {
    static class Pair {
        int a, b;
        Pair(int a, int b) { this.a = a; this.b = b; }
        int sum() { return a + b; }
    }
    static final int BONUS = 2;
    public static void main(String[] args) {
        FastScanner fs = new FastScanner();
        Pair p = new Pair(fs.nextInt(), fs.nextInt());
        System.out.println(p.sum() + BONUS);
    }
}`;
    const helperRes = await callServerJudge0('java', cfWithHelpers, '19 21');
    expect(helperRes.status).toBe(200);
    expect(helperRes.body.results?.[0].error).toBeNull();
    expect(helperRes.body.results?.[0].stdout.trim()).toBe('42');
  }, 45_000);

  // 2. C++ SECOND (Codeforces + LeetCode class Solution driver)
  it('2. runs C++ Codeforces and C++ LeetCode driver via Judge0', async () => {
    const cfCpp = `#include <iostream>
using namespace std;
int main() {
    int a, b;
    cin >> a >> b;
    cout << (a + b) << "\\n";
    return 0;
}`;
    const cfRes = await callServerJudge0('cpp', cfCpp, '15 27');
    expect(cfRes.status).toBe(200);
    expect(cfRes.body.results?.[0].error).toBeNull();
    expect(cfRes.body.results?.[0].stdout.trim()).toBe('42');

    const lcCpp = `class Solution {
public:
    void sortColors(vector<int>& nums) {
        sort(nums.begin(), nums.end());
    }
};`;
    const sig = extractMethodSignature(lcCpp, 'cpp')!;
    const wrapped = buildLeetCodeDriver(lcCpp, 'cpp', sig);
    expect(wrapped.supported).toBe(true);
    const lcRes = await callServerJudge0('cpp', wrapped.wrappedCode, '[2,0,2,1,1,0]');
    expect(lcRes.status).toBe(200);
    expect(lcRes.body.results?.[0].error).toBeNull();
    expect(lcRes.body.results?.[0].stdout.trim()).toBe('[0,0,1,1,2,2]');
  }, 30_000);

  // 3. JAVASCRIPT THIRD (Codeforces + LeetCode function driver)
  it('3. runs JavaScript Codeforces and JavaScript LeetCode driver via Judge0', async () => {
    const cfJs = `const fs = require('fs');
const toks = fs.readFileSync(0, 'utf8').trim().split(/\\s+/).map(Number);
console.log(toks[0] * toks[1]);`;
    const cfRes = await callServerJudge0('javascript', cfJs, '6 7');
    expect(cfRes.status).toBe(200);
    expect(cfRes.body.results?.[0].error).toBeNull();
    expect(cfRes.body.results?.[0].stdout.trim()).toBe('42');

    const lcJs = `/**
 * @param {number[]} nums
 * @param {number} target
 * @return {number[]}
 */
var twoSum = function(nums, target) {
    for (let i = 0; i < nums.length; i++)
        for (let j = i + 1; j < nums.length; j++)
            if (nums[i] + nums[j] === target) return [i, j];
    return [];
};`;
    const sig = extractMethodSignature(lcJs, 'javascript')!;
    const wrapped = buildLeetCodeDriver(lcJs, 'javascript', sig);
    expect(wrapped.supported).toBe(true);
    const lcRes = await callServerJudge0('javascript', wrapped.wrappedCode, '[3,2,4]\n6');
    expect(lcRes.status).toBe(200);
    expect(lcRes.body.results?.[0].error).toBeNull();
    expect(lcRes.body.results?.[0].stdout.trim()).toBe('[1,2]');
  }, 30_000);

  // 4. PYTHON (sys.stdin.buffer & sys.exit(0) + LeetCode driver)
  it('4. runs Python (sys.stdin.buffer & sys.exit(0)) and Python LeetCode driver via Judge0', async () => {
    const cfPy = `import sys
data = sys.stdin.buffer.read().decode().strip().split()
print(int(data[0]) + int(data[1]))
sys.exit(0)`;
    const cfRes = await callServerJudge0('python', cfPy, '19 23');
    expect(cfRes.status).toBe(200);
    expect(cfRes.body.results?.[0].error).toBeNull();
    expect(cfRes.body.results?.[0].stdout.trim()).toBe('42');

    const lcPy = `class Solution:
    def twoSum(self, nums: List[int], target: int) -> List[int]:
        seen = {}
        for i, x in enumerate(nums):
            if target - x in seen:
                return [seen[target - x], i]
            seen[x] = i
        return []`;
    const sig = extractMethodSignature(lcPy, 'python')!;
    const wrapped = buildLeetCodeDriver(lcPy, 'python', sig);
    expect(wrapped.supported).toBe(true);
    const lcRes = await callServerJudge0('python', wrapped.wrappedCode, '[2,7,11,15]\n9');
    expect(lcRes.status).toBe(200);
    expect(lcRes.body.results?.[0].error).toBeNull();
    expect(lcRes.body.results?.[0].stdout.trim()).toBe('[0,1]');
  }, 30_000);

  it('5. compiles and runs C++ LeetCode driver using unordered_map, map, set, stack, and priority_queue via Judge0', async () => {
    const stlCpp = `class Solution {
public:
    int combineContainers(vector<int>& nums) {
        unordered_map<int, int> freq;
        map<int, int> ordered;
        set<int> uniq;
        stack<int> st;
        priority_queue<int> pq;
        for (int x : nums) {
            freq[x]++;
            ordered[x]++;
            uniq.insert(x);
            st.push(x);
            pq.push(x);
        }
        return static_cast<int>(freq.size() + ordered.size() + uniq.size()) + st.top() + pq.top();
    }
};`;
    const sig = extractMethodSignature(stlCpp, 'cpp')!;
    const wrapped = buildLeetCodeDriver(stlCpp, 'cpp', sig);
    expect(wrapped.supported).toBe(true);
    expect(wrapped.wrappedCode).toContain('#include <bits/stdc++.h>');
    expect(wrapped.wrappedCode).toContain('using namespace std;');

    const res = await callServerJudge0('cpp', wrapped.wrappedCode, '[3,1,3,2]');
    expect(res.status).toBe(200);
    expect(res.body.results?.[0].error).toBeNull();
    // 3 unique keys * 3 containers (9) + st.top() (2) + pq.top() (3) = 14
    expect(res.body.results?.[0].stdout.trim()).toBe('14');
  }, 30_000);
});
