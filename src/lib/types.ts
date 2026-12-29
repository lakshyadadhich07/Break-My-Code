export type SupportedLanguage = 'python' | 'cpp' | 'java' | 'javascript';

export type ReferenceMode = 'correct_code' | 'full_question';

export type WorkflowStep = 'add_code' | 'break_it' | 'understand';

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

export interface ProblemInputState {
  title: string;
  studentCode: string;
  studentLang: SupportedLanguage;
  mode: ReferenceMode;
  correctCode: string;
  correctLang: SupportedLanguage;
  questionText: string;
  inputFormatAndConstraints: string;
  outputFormat: string;
  timeLimitSec: number;
  questionExtracted: boolean;
  questionConfirmed: boolean;
  ambiguities: string[];
  examplesDetected: boolean;
}

export function getMonacoLanguage(lang: SupportedLanguage): string {
  return LANGUAGE_OPTIONS.find((opt) => opt.id === lang)?.monacoId ?? 'python';
}

export function getLanguageLabel(lang: SupportedLanguage): string {
  return LANGUAGE_OPTIONS.find((opt) => opt.id === lang)?.label ?? 'Python';
}

export function getStarterCode(
  lang: SupportedLanguage,
  role: 'student' | 'correct'
): string {
  const comment =
    role === 'student'
      ? 'Write or paste your solution (reads from program input)'
      : 'Write or paste a working solution to compare against';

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
  mode: 'correct_code',
  correctCode: `# Working solution (slower, handles n = 1)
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
  questionText:
    'Given an array of n integers, find the maximum possible sum of two elements at distinct indices (or the single element if n = 1).\n\nInput:\nLine 1: n (1 <= n <= 2*10^5)\nLine 2: n integers a[i] (-10^4 <= a[i] <= 10^4)\n\nOutput:\nPrint a single integer: the maximum sum.',
  inputFormatAndConstraints:
    'Line 1 contains n (1 <= n <= 2*10^5). Line 2 contains n integers a[i] (-10^4 <= a[i] <= 10^4).',
  outputFormat:
    'Print a single integer: the maximum sum of two distinct-index elements (or a[0] if n = 1).',
  timeLimitSec: 1,
  questionExtracted: true,
  questionConfirmed: true,
  ambiguities: [],
  examplesDetected: false,
};
