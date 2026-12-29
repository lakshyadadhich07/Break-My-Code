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
