import type { CodeStyle, MethodSignature } from './codeStyle.ts';

export interface RunResult {
  stdout: string;
  stderr: string;
  error: string | null;
  timedOut: boolean;
  cancelled?: boolean;
  compileError?: boolean;
  memoryLimitExceeded?: boolean;
  memoryKb?: number | null;
  durationMs: number;
}

export type SupportedLanguage = 'python' | 'cpp' | 'java' | 'javascript';

export type ReferenceMode = 'correct_code' | 'full_question';

export type WorkflowStep = 'add_code' | 'break_it' | 'understand';

export type TestProfile =
  | 'min'
  | 'max'
  | 'all_equal'
  | 'sorted'
  | 'reversed'
  | 'zero'
  | 'negatives'
  | 'duplicates'
  | 'extremes'
  | 'random';

export interface SizeParamSpec {
  name: string;
  min: number;
  max: number;
  defaultSmall: number;
  defaultStress: number;
}

export interface TestPlan {
  constraintSummary: string;
  sizeParam: SizeParamSpec | null;
  allowedProfiles: TestProfile[];
  generatorCode: string;
  validatorCode: string;
  checkerCode: string | null;
  bruteForceCode: string | null;
  supported: boolean;
  unsupportedReason: string;
  ambiguities: string[];
}

export interface LanguageOption {
  id: SupportedLanguage;
  label: string;
  monacoId: string;
}

export const LANGUAGE_OPTIONS: LanguageOption[] = [
  { id: 'python', label: 'Python', monacoId: 'python' },
  { id: 'cpp', label: 'C++', monacoId: 'cpp' },
  { id: 'java', label: 'Java', monacoId: 'java' },
  { id: 'javascript', label: 'JavaScript', monacoId: 'javascript' },
];

export interface QuestionExample {
  input: string;
  output: string;
}

export interface ProblemInputState {
  title: string;
  studentCode: string;
  studentLang: SupportedLanguage;
  studentStyle: CodeStyle;
  studentStyleManual: boolean;
  mode: ReferenceMode;
  correctCode: string;
  correctLang: SupportedLanguage;
  correctStyle: CodeStyle;
  correctStyleManual: boolean;
  questionText: string;
  inputFormatAndConstraints: string;
  outputFormat: string;
  timeLimitSec: number;
  examples: QuestionExample[];
  questionExtracted: boolean;
  questionConfirmed: boolean;
  ambiguities: string[];
  ambiguitiesResolved: boolean;
  examplesDetected: boolean;
  methodSignature: MethodSignature | null;
  signatureConfirmed: boolean;
  /** Pre-authored plan ONLY for the built-in buggy demo; cleared on any user edit. */
  demoTestPlan: TestPlan | null;
}

export function getMonacoLanguage(lang: SupportedLanguage): string {
  return LANGUAGE_OPTIONS.find((opt) => opt.id === lang)?.monacoId ?? 'python';
}

export function getLanguageLabel(lang: SupportedLanguage): string {
  return LANGUAGE_OPTIONS.find((opt) => opt.id === lang)?.label ?? 'Python';
}

export function getStarterCode(
  lang: SupportedLanguage,
  role: 'student' | 'correct',
  style: CodeStyle = 'codeforces'
): string {
  const comment =
    role === 'student'
      ? style === 'leetcode'
        ? 'Write or paste your LeetCode Solution class or function'
        : 'Write or paste your solution (reads from program input)'
      : style === 'leetcode'
        ? 'Write or paste a working LeetCode Solution class or function'
        : 'Write or paste a working solution to compare against';

  if (style === 'leetcode') {
    switch (lang) {
      case 'python':
        return `# ${comment}\nfrom typing import List\n\nclass Solution:\n    def solve(self, nums: List[int]) -> int:\n        return 0\n`;
      case 'cpp':
        return `// ${comment}\nclass Solution {\npublic:\n    int solve(vector<int>& nums) {\n        return 0;\n    }\n};\n`;
      case 'java':
        return `// ${comment}\nclass Solution {\n    public int solve(int[] nums) {\n        return 0;\n    }\n}\n`;
      case 'javascript':
        return `// ${comment}\n/**\n * @param {number[]} nums\n * @return {number}\n */\nvar solve = function(nums) {\n    return 0;\n};\n`;
    }
  }

  switch (lang) {
    case 'python':
      return `# ${comment}\nimport sys\n\ndef solve():\n    data = sys.stdin.read().strip().split()\n    if not data:\n        return\n\nif __name__ == "__main__":\n    solve()\n`;
    case 'cpp':
      return `// ${comment}\n#include <bits/stdc++.h>\nusing namespace std;\n\nint main() {\n    ios::sync_with_stdio(false);\n    cin.tie(nullptr);\n    \n    return 0;\n}\n`;
    case 'java':
      return `// ${comment}\nimport java.io.*;\nimport java.util.*;\n\npublic class Main {\n    public static void main(String[] args) throws Exception {\n        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));\n        \n    }\n}\n`;
    case 'javascript':
      return `// ${comment}\nconst fs = require('fs');\nconst tokens = fs.readFileSync(0, 'utf8').trim().split(/\\s+/);\n`;
  }
}

export const DEMO_MAX_PAIR_SUM_PLAN: TestPlan = {
  constraintSummary: 'n in [1, 200000]; array a of length n with a[i] in [-10000, 10000].',
  sizeParam: {
    name: 'n',
    min: 1,
    max: 200000,
    defaultSmall: 10,
    defaultStress: 5000,
  },
  allowedProfiles: [
    'min',
    'max',
    'all_equal',
    'sorted',
    'reversed',
    'zero',
    'negatives',
    'duplicates',
    'extremes',
    'random',
  ],
  generatorCode: `import random

def generate(seed: int, size: int, profile: str) -> str:
    rng = random.Random(seed)
    lo, hi = -10000, 10000
    n = max(1, min(200000, int(size)))
    if profile == "min":
        n = 1
    elif profile == "max":
        n = max(2, n)
    if profile == "all_equal":
        v = rng.randint(lo, hi)
        arr = [v] * n
    elif profile == "zero":
        arr = [0] * n
    elif profile == "negatives":
        arr = [rng.randint(lo, -1) for _ in range(n)]
    elif profile == "extremes":
        arr = [lo if rng.random() < 0.5 else hi for _ in range(n)]
    elif profile == "duplicates" and n >= 2:
        pool = [rng.randint(lo, hi), rng.randint(lo, hi)]
        arr = [rng.choice(pool) for _ in range(n)]
    else:
        arr = [rng.randint(lo, hi) for _ in range(n)]
    if profile == "sorted":
        arr.sort()
    elif profile == "reversed":
        arr.sort(reverse=True)
    return f"{n}\\n" + " ".join(map(str, arr))
`,
  validatorCode: `def validate(input_text: str):
    tokens = input_text.strip().split()
    if not tokens:
        return (False, "Empty input")
    try:
        n = int(tokens[0])
    except Exception:
        return (False, "First token n is not an integer")
    if n < 1 or n > 200000:
        return (False, f"n={n} outside [1, 200000]")
    if len(tokens) != 1 + n:
        return (False, f"Expected {n} elements after n, got {len(tokens) - 1}")
    for i, tok in enumerate(tokens[1:]):
        try:
            val = int(tok)
        except Exception:
            return (False, f"Element {i} is not an integer")
        if val < -10000 or val > 10000:
            return (False, f"Element {i}={val} outside [-10000, 10000]")
    return (True, "ok")
`,
  checkerCode: null,
  bruteForceCode: null,
  supported: true,
  unsupportedReason: '',
  ambiguities: [],
};

export const BUGGY_EXAMPLE_STATE: ProblemInputState = {
  title: 'Maximum Pair Sum',
  studentCode: `# Your solution (reads from program input)
import sys

def solve():
    data = sys.stdin.read().strip().split()
    if not data:
        return
    n = int(data[0])
    nums = list(map(int, data[1:1+n]))
    # Buggy: assumes at least 2 elements and crashes on n = 1
    nums.sort()
    print(nums[-1] + nums[-2])

if __name__ == "__main__":
    solve()
`,
  studentLang: 'python',
  studentStyle: 'codeforces',
  studentStyleManual: false,
  mode: 'correct_code',
  correctCode: `# Working solution (handles n = 1)
import sys

def solve():
    data = sys.stdin.read().strip().split()
    if not data:
        return
    n = int(data[0])
    nums = list(map(int, data[1:1+n]))
    if n < 2:
        print(nums[0] if n == 1 else 0)
        return
    best = None
    for i in range(n):
        for j in range(i + 1, n):
            s = nums[i] + nums[j]
            if best is None or s > best:
                best = s
    print(best)

if __name__ == "__main__":
    solve()
`,
  correctLang: 'python',
  correctStyle: 'codeforces',
  correctStyleManual: false,
  questionText:
    'Given an array of n integers, find the maximum possible sum of two elements at distinct indices (or the single element if n = 1).\n\nInput:\nLine 1: n (1 <= n <= 2*10^5)\nLine 2: n integers a[i] (-10^4 <= a[i] <= 10^4)\n\nOutput:\nPrint a single integer: the maximum sum.',
  inputFormatAndConstraints:
    'Line 1 contains n (1 <= n <= 2*10^5). Line 2 contains n integers a[i] (-10^4 <= a[i] <= 10^4).',
  outputFormat:
    'Print a single integer: the maximum sum of two distinct-index elements (or a[0] if n = 1).',
  timeLimitSec: 1,
  examples: [],
  questionExtracted: true,
  questionConfirmed: true,
  ambiguities: [],
  ambiguitiesResolved: true,
  examplesDetected: false,
  methodSignature: null,
  signatureConfirmed: false,
  demoTestPlan: DEMO_MAX_PAIR_SUM_PLAN,
};

export const BUGGY_JAVA_EXAMPLE_STATE: ProblemInputState = {
  title: 'Maximum Pair Sum (Java)',
  studentCode: `import java.io.*;
import java.util.*;

public class Main {
    public static void main(String[] args) throws Exception {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
        String line1 = br.readLine();
        if (line1 == null || line1.trim().isEmpty()) return;
        int n = Integer.parseInt(line1.trim());
        StringTokenizer st = new StringTokenizer(br.readLine());
        int[] a = new int[n];
        for (int i = 0; i < n; i++) {
            a[i] = Integer.parseInt(st.nextToken());
        }
        if (n == 1) {
            System.out.println(a[0]);
            return;
        }
        // Buggy: initializes top two values to 0 instead of minimum integer
        int max1 = 0, max2 = 0;
        for (int x : a) {
            if (x >= max1) {
                max2 = max1;
                max1 = x;
            } else if (x > max2) {
                max2 = x;
            }
        }
        System.out.println(max1 + max2);
    }
}
`,
  studentLang: 'java',
  studentStyle: 'codeforces',
  studentStyleManual: false,
  mode: 'correct_code',
  correctCode: `# Working solution (handles n = 1 and negative numbers)
import sys

def solve():
    data = sys.stdin.read().strip().split()
    if not data:
        return
    n = int(data[0])
    nums = list(map(int, data[1:1+n]))
    if n < 2:
        print(nums[0] if n == 1 else 0)
        return
    nums.sort()
    print(nums[-1] + nums[-2])

if __name__ == "__main__":
    solve()
`,
  correctLang: 'python',
  correctStyle: 'codeforces',
  correctStyleManual: false,
  questionText: BUGGY_EXAMPLE_STATE.questionText,
  inputFormatAndConstraints: BUGGY_EXAMPLE_STATE.inputFormatAndConstraints,
  outputFormat: BUGGY_EXAMPLE_STATE.outputFormat,
  timeLimitSec: 1,
  examples: [],
  questionExtracted: true,
  questionConfirmed: true,
  ambiguities: [],
  ambiguitiesResolved: true,
  examplesDetected: false,
  methodSignature: null,
  signatureConfirmed: false,
  demoTestPlan: DEMO_MAX_PAIR_SUM_PLAN,
};

export const DEMO_LEETCODE_MAX_SUBARRAY_PLAN: TestPlan = {
  constraintSummary: 'nums array of length n in [1, 100000] with nums[i] in [-10000, 10000].',
  sizeParam: {
    name: 'n',
    min: 1,
    max: 100000,
    defaultSmall: 10,
    defaultStress: 5000,
  },
  allowedProfiles: [
    'min',
    'max',
    'all_equal',
    'sorted',
    'reversed',
    'zero',
    'negatives',
    'duplicates',
    'extremes',
    'random',
  ],
  generatorCode: `import json, random

def generate(seed: int, size: int, profile: str) -> str:
    rng = random.Random(seed)
    lo, hi = -10000, 10000
    n = max(1, min(100000, int(size)))
    if profile == "min":
        n = 1
    elif profile == "max":
        n = max(2, n)
    if profile == "all_equal":
        v = rng.randint(lo, hi)
        arr = [v] * n
    elif profile == "zero":
        arr = [0] * n
    elif profile == "negatives":
        arr = [rng.randint(lo, -1) for _ in range(n)]
    elif profile == "extremes":
        arr = [lo if rng.random() < 0.5 else hi for _ in range(n)]
    elif profile == "duplicates" and n >= 2:
        pool = [rng.randint(lo, hi), rng.randint(lo, hi)]
        arr = [rng.choice(pool) for _ in range(n)]
    else:
        arr = [rng.randint(lo, hi) for _ in range(n)]
    if profile == "sorted":
        arr.sort()
    elif profile == "reversed":
        arr.sort(reverse=True)
    return json.dumps(arr)
`,
  validatorCode: `import json

def validate(input_text: str):
    lines = [l for l in input_text.strip().splitlines() if l.strip()]
    if len(lines) != 1:
        return (False, "Expected 1 JSON line for nums")
    try:
        arr = json.loads(lines[0])
    except Exception:
        return (False, "Invalid JSON array")
    if not isinstance(arr, list):
        return (False, "nums must be a JSON list")
    if len(arr) < 1 or len(arr) > 100000:
        return (False, f"len(nums)={len(arr)} outside [1, 100000]")
    for i, val in enumerate(arr):
        if isinstance(val, bool) or not isinstance(val, int):
            return (False, f"Element {i} is not an integer")
        if val < -10000 or val > 10000:
            return (False, f"Element {i}={val} outside [-10000, 10000]")
    return (True, "ok")
`,
  checkerCode: null,
  bruteForceCode: null,
  supported: true,
  unsupportedReason: '',
  ambiguities: [],
};

export const BUGGY_LEETCODE_EXAMPLE_STATE: ProblemInputState = {
  title: 'Maximum Subarray (LeetCode)',
  studentCode: `from typing import List

class Solution:
    def maxSubArray(self, nums: List[int]) -> int:
        # Buggy: resets best to 0, which returns 0 when all elements are negative
        best = 0
        cur = 0
        for x in nums:
            cur = max(0, cur + x)
            best = max(best, cur)
        return best
`,
  studentLang: 'python',
  studentStyle: 'leetcode',
  studentStyleManual: false,
  mode: 'correct_code',
  correctCode: `from typing import List

class Solution:
    def maxSubArray(self, nums: List[int]) -> int:
        best = nums[0]
        cur = nums[0]
        for x in nums[1:]:
            cur = max(x, cur + x)
            best = max(best, cur)
        return best
`,
  correctLang: 'python',
  correctStyle: 'leetcode',
  correctStyleManual: false,
  questionText:
    'Given an integer array nums (1 <= len(nums) <= 10^5, -10^4 <= nums[i] <= 10^4), find the contiguous subarray with the largest sum and return its sum.',
  inputFormatAndConstraints:
    'Single JSON list nums of length n (1 <= n <= 10^5) with -10^4 <= nums[i] <= 10^4.',
  outputFormat: 'Return a single integer: the maximum subarray sum.',
  timeLimitSec: 1,
  examples: [],
  questionExtracted: true,
  questionConfirmed: true,
  ambiguities: [],
  ambiguitiesResolved: true,
  examplesDetected: false,
  methodSignature: {
    className: 'Solution',
    methodName: 'maxSubArray',
    params: [{ name: 'nums', type: 'list[int]' }],
    returnType: 'int',
    inPlaceParamIndex: null,
    anyOrder: false,
    unsupportedTypes: [],
  },
  signatureConfirmed: true,
  demoTestPlan: DEMO_LEETCODE_MAX_SUBARRAY_PLAN,
};
