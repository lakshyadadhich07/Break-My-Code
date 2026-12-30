import {
  type CodeStyle,
  type MethodSignature,
  detectCodeStyle,
  extractMethodSignature,
} from './codeStyle.ts';
import { buildPythonLeetCodeDriver } from './driverGenerator.ts';
import {
  type PythonExecRunner,
  runCheckerInWorker,
  runValidatorInWorker,
  validateLeetCodeDriverInput,
} from './testPlanner.ts';
import {
  type OutputCheckerFn,
  classifyComparisonResult,
} from './testRunner.ts';
import type { QuestionExample, RunResult, TestPlan } from './types.ts';

function splitTopLevelAssignments(raw: string): string[] {
  const parts: string[] = [];
  let current = '';
  let depth = 0;
  let inQuote: '"' | "'" | null = null;
  let escaped = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inQuote) {
      current += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      inQuote = ch;
      current += ch;
      continue;
    }
    if (ch === '[' || ch === '{' || ch === '(') {
      depth++;
      current += ch;
      continue;
    }
    if (ch === ']' || ch === '}' || ch === ')') {
      depth = Math.max(0, depth - 1);
      current += ch;
      continue;
    }

    if ((ch === ',' || ch === '\n') && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) parts.push(current.trim());
  return parts;
}

function normalizePythonLiteralToJson(expr: string): string {
  const trimmed = expr.trim().replace(/^[A-Za-z_]\w*\s*=\s*/, '').trim();
  // Replace Python single-quoted strings and True/False/None tokens outside double quotes cleanly
  let out = '';
  let i = 0;
  while (i < trimmed.length) {
    const ch = trimmed[i];
    if (ch === '"') {
      out += ch;
      i++;
      while (i < trimmed.length) {
        out += trimmed[i];
        if (trimmed[i] === '\\' && i + 1 < trimmed.length) {
          out += trimmed[i + 1];
          i += 2;
        } else if (trimmed[i] === '"') {
          i++;
          break;
        } else {
          i++;
        }
      }
      continue;
    }
    if (ch === "'") {
      // Convert single-quoted literal to double-quoted JSON string
      let inner = '';
      i++;
      while (i < trimmed.length) {
        if (trimmed[i] === '\\' && i + 1 < trimmed.length) {
          const nxt = trimmed[i + 1];
          inner += nxt === "'" ? "'" : '\\' + nxt;
          i += 2;
        } else if (trimmed[i] === "'") {
          i++;
          break;
        } else {
          if (trimmed[i] === '"') inner += '\\"';
          else inner += trimmed[i];
          i++;
        }
      }
      out += `"${inner}"`;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let word = '';
      while (i < trimmed.length && /[A-Za-z0-9_]/.test(trimmed[i])) {
        word += trimmed[i++];
      }
      if (word === 'True') out += 'true';
      else if (word === 'False') out += 'false';
      else if (word === 'None' || word === 'null') out += 'null';
      else out += word;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function convertExampleInputForDriver(
  rawInput: string,
  sig: MethodSignature | null
): string {
  const cleaned = rawInput.replace(/^\s*Input:\s*/i, '').replace(/\r\n/g, '\n').trim();
  if (!sig) return cleaned;

  const parts = splitTopLevelAssignments(cleaned).map(normalizePythonLiteralToJson);
  if (parts.length === sig.params.length && parts.length > 0) {
    const formatted = parts.map((p, idx) => {
      try {
        const val = JSON.parse(p);
        return JSON.stringify(val);
      } catch {
        const paramType = sig.params[idx]?.type;
        if (paramType === 'str' && !p.startsWith('"')) {
          return JSON.stringify(p);
        }
        return p;
      }
    });
    return formatted.join('\n');
  }

  // Already multi-line JSON or token input
  const lines = cleaned
    .split('\n')
    .map((l) => normalizePythonLiteralToJson(l))
    .filter(Boolean);
  return lines.join('\n');
}

function canonicalSortAnyOrder(val: unknown): unknown {
  if (!Array.isArray(val)) return val;
  const normalized = val.map((item) =>
    Array.isArray(item)
      ? [...item].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
      : item
  );
  return [...normalized].sort((a, b) =>
    JSON.stringify(a).localeCompare(JSON.stringify(b))
  );
}

export function convertExampleOutputForDriver(
  rawOutput: string,
  sig: MethodSignature | null
): string {
  const cleaned = rawOutput.replace(/^\s*Output:\s*/i, '').replace(/\r\n/g, '\n').trim();
  if (!sig) {
    return cleaned
      .split('\n')
      .map((l) => l.trimEnd())
      .join('\n')
      .trim();
  }

  const normalized = normalizePythonLiteralToJson(cleaned);
  try {
    let parsed = JSON.parse(normalized) as unknown;
    if (sig.returnType === 'str' && typeof parsed === 'string') {
      return parsed;
    }
    if (
      (sig.returnType === 'int' || sig.returnType === 'float') &&
      typeof parsed === 'number'
    ) {
      return String(parsed);
    }
    if (sig.anyOrder && Array.isArray(parsed)) {
      parsed = canonicalSortAnyOrder(parsed);
    }
    return JSON.stringify(parsed);
  } catch {
    return cleaned;
  }
}

/**
 * Normalize already-executed driver stdout for comparison against expected example outputs.
 * Unlike example text (`"a"`, `""`), driver stdout for `str` returns is raw text followed
 * by a trailing newline and must not be re-parsed as JSON (so `"123"` or `""` stay intact).
 */
export function normalizeDriverOutputForComparison(
  rawStdout: string,
  sig: MethodSignature | null
): string {
  if (sig?.returnType === 'str') {
    return rawStdout.replace(/\r\n/g, '\n').replace(/\n+$/, '');
  }
  return convertExampleOutputForDriver(rawStdout, sig);
}

export function resolveBruteForceCode(
  bruteForceCode: string,
  studentStyle: CodeStyle,
  sig: MethodSignature | null
): { ok: boolean; code: string; error?: string } {
  if (!bruteForceCode.trim()) {
    return {
      ok: false,
      code: '',
      error: 'Test planner did not return a Python brute-force solution.',
    };
  }

  const bfStyle = detectCodeStyle(bruteForceCode, 'python');
  if (studentStyle === 'leetcode') {
    if (!sig) {
      return {
        ok: false,
        code: '',
        error:
          'Cannot prepare the brute-force reference because no LeetCode method signature was detected.',
      };
    }
    if (bfStyle !== 'leetcode') {
      return {
        ok: false,
        code: '',
        error:
          'Generated Python brute force reads stdin instead of defining a LeetCode method/Solution class.',
      };
    }
    const bfSig = extractMethodSignature(bruteForceCode, 'python');
    if (!bfSig) {
      return {
        ok: false,
        code: '',
        error:
          'Could not find a callable method inside the generated Python brute-force code.',
      };
    }
    const mergedSig: MethodSignature = {
      ...sig,
      className: bfSig.className,
      methodName: bfSig.methodName || sig.methodName,
    };
    const built = buildPythonLeetCodeDriver(bruteForceCode, mergedSig);
    if (!built.supported) {
      return {
        ok: false,
        code: '',
        error: built.unsupportedReason || 'Brute-force signature is unsupported.',
      };
    }
    return { ok: true, code: built.wrappedCode };
  }

  if (bfStyle === 'leetcode') {
    return {
      ok: false,
      code: '',
      error:
        'Generated Python brute force was written as a LeetCode class/function instead of reading standard input.',
    };
  }

  return { ok: true, code: bruteForceCode };
}

export interface StudentExampleEvalResult {
  exampleNumber: number;
  kind: 'pass' | 'student_fail' | 'empty_output' | 'cancelled';
  stdin: string;
  expectedOutput: string;
  actualOutput: string;
  uRes: RunResult;
  rRes: RunResult;
  failLabel: string | null;
  message: string | null;
}

/**
 * Evaluate student execution results on every converted question example.
 * Failures are explicitly tagged with "fails Example N" so they are never
 * concealed or reported as a pass.
 */
export async function evaluateStudentExamples(
  examples: Array<{ input: string; expectedOutput: string }>,
  studentResults: RunResult[],
  studentStyle: CodeStyle,
  sig: MethodSignature | null,
  checkerFn?: OutputCheckerFn,
  signal?: AbortSignal
): Promise<StudentExampleEvalResult[]> {
  const driverSig = studentStyle === 'leetcode' ? sig : null;
  const out: StudentExampleEvalResult[] = [];

  for (let i = 0; i < examples.length; i++) {
    const exampleNumber = i + 1;
    const ex = examples[i];
    const uRes = studentResults[i];
    const allowEmptyStr = driverSig?.returnType === 'str';
    const rRes: RunResult = {
      stdout:
        allowEmptyStr && ex.expectedOutput === '' ? '\n' : ex.expectedOutput,
      stderr: '',
      error: null,
      timedOut: false,
      durationMs: 0,
    };

    if (signal?.aborted || !uRes || uRes.cancelled) {
      out.push({
        exampleNumber,
        kind: 'cancelled',
        stdin: ex.input,
        expectedOutput: ex.expectedOutput,
        actualOutput: '',
        uRes: uRes ?? {
          stdout: '',
          stderr: '',
          error: 'Cancelled',
          timedOut: false,
          cancelled: true,
          durationMs: 0,
        },
        rRes,
        failLabel: null,
        message: 'Stopped.',
      });
      continue;
    }

    const actualNorm = normalizeDriverOutputForComparison(uRes.stdout, driverSig);
    const normalizedStudentRes: RunResult = {
      ...uRes,
      stdout:
        allowEmptyStr && actualNorm === '' && uRes.stdout.includes('\n')
          ? '\n'
          : actualNorm,
    };

    let cmp = classifyComparisonResult(normalizedStudentRes, rRes, {
      allowEmptyStringResult: allowEmptyStr,
    });
    if (
      checkerFn &&
      (cmp.kind === 'student_fail' || cmp.kind === 'pass') &&
      !uRes.error &&
      !uRes.timedOut &&
      uRes.stdout.trim() !== '' &&
      ex.expectedOutput.trim() !== ''
    ) {
      const checked = await checkerFn(ex.input, uRes.stdout, ex.expectedOutput, signal);
      if (checked.cancelled) {
        out.push({
          exampleNumber,
          kind: 'cancelled',
          stdin: ex.input,
          expectedOutput: ex.expectedOutput,
          actualOutput: actualNorm,
          uRes,
          rRes,
          failLabel: null,
          message: 'Stopped.',
        });
        continue;
      }
      if (!checked.error) {
        cmp = checked.ok
          ? { kind: 'pass', uRes: normalizedStudentRes, rRes, message: null }
          : {
              kind: 'student_fail',
              uRes: normalizedStudentRes,
              rRes,
              message:
                checked.reason || `Output failed checker on Example ${exampleNumber}.`,
            };
      }
    }

    if (cmp.kind === 'pass') {
      out.push({
        exampleNumber,
        kind: 'pass',
        stdin: ex.input,
        expectedOutput: ex.expectedOutput,
        actualOutput: actualNorm,
        uRes,
        rRes,
        failLabel: null,
        message: null,
      });
      continue;
    }

    if (cmp.kind === 'empty_output') {
      const failLabel = `fails Example ${exampleNumber}`;
      out.push({
        exampleNumber,
        kind: 'empty_output',
        stdin: ex.input,
        expectedOutput: ex.expectedOutput,
        actualOutput: actualNorm,
        uRes,
        rRes,
        failLabel,
        message: `Your code ${failLabel}: nothing was printed for Example ${exampleNumber}.`,
      });
      continue;
    }

    const failLabel = `fails Example ${exampleNumber}`;
    const detail = uRes.compileError
      ? uRes.error || 'compile error'
      : uRes.timedOut
        ? 'timed out'
        : uRes.error
          ? uRes.error
          : `expected "${ex.expectedOutput || '(empty)'}", got "${actualNorm || '(empty)'}"`;
    out.push({
      exampleNumber,
      kind: 'student_fail',
      stdin: ex.input,
      expectedOutput: ex.expectedOutput,
      actualOutput: actualNorm,
      uRes,
      rRes,
      failLabel,
      message: `Your code ${failLabel}: ${detail}.`,
    });
  }

  return out;
}

export async function verifyPlanExamples(
  runner: PythonExecRunner,
  plan: TestPlan,
  examples: QuestionExample[],
  studentStyle: CodeStyle,
  sig: MethodSignature | null,
  signal?: AbortSignal
): Promise<{
  ok: boolean;
  details: string;
  convertedExamples: Array<{ input: string; expectedOutput: string }>;
  cancelled?: boolean;
}> {
  const driverSig = studentStyle === 'leetcode' ? sig : null;
  const convertedExamples = examples.map((ex) => ({
    input: convertExampleInputForDriver(ex.input, driverSig),
    expectedOutput: convertExampleOutputForDriver(ex.output, driverSig),
  }));

  if (convertedExamples.length === 0) {
    return { ok: true, details: 'No examples provided.', convertedExamples };
  }

  if (!plan.bruteForceCode) {
    return {
      ok: false,
      details: 'No brute-force reference was generated to verify examples.',
      convertedExamples,
    };
  }

  const resolved = resolveBruteForceCode(plan.bruteForceCode, studentStyle, sig);
  if (!resolved.ok) {
    return {
      ok: false,
      details: resolved.error || 'Could not prepare brute-force solution.',
      convertedExamples,
    };
  }

  for (let i = 0; i < convertedExamples.length; i++) {
    if (signal?.aborted) {
      return { ok: false, details: 'Cancelled', convertedExamples, cancelled: true };
    }

    const ex = convertedExamples[i];
    if (driverSig) {
      const formatCheck = validateLeetCodeDriverInput(ex.input, driverSig);
      if (!formatCheck.valid) {
        return {
          ok: false,
          details: `Example #${i + 1} could not be formatted for the LeetCode driver: ${formatCheck.reason}`,
          convertedExamples,
        };
      }
    }

    const val = await runValidatorInWorker(
      runner,
      plan.validatorCode,
      ex.input,
      signal
    );
    if (val.cancelled) {
      return { ok: false, details: 'Cancelled', convertedExamples, cancelled: true };
    }
    if (val.error || !val.valid) {
      return {
        ok: false,
        details: `Validator rejected Example #${i + 1}: ${val.reason || val.error || 'Invalid input'}.`,
        convertedExamples,
      };
    }

    const bfRes = await runner.run(resolved.code, ex.input, 4000, signal);
    if (bfRes.cancelled) {
      return { ok: false, details: 'Cancelled', convertedExamples, cancelled: true };
    }
    if (bfRes.error || bfRes.timedOut) {
      return {
        ok: false,
        details: `Brute-force failed on Example #${i + 1}: ${bfRes.error || 'Timed out'}.`,
        convertedExamples,
      };
    }

    const actualNorm = normalizeDriverOutputForComparison(bfRes.stdout, driverSig);
    if (plan.checkerCode) {
      const checked = await runCheckerInWorker(
        runner,
        plan.checkerCode,
        ex.input,
        bfRes.stdout,
        ex.expectedOutput,
        signal
      );
      if (checked.cancelled) {
        return { ok: false, details: 'Cancelled', convertedExamples, cancelled: true };
      }
      if (checked.error || !checked.ok) {
        return {
          ok: false,
          details: `Example #${i + 1} output did not pass checker: ${checked.reason || checked.error || `got "${actualNorm}", expected "${ex.expectedOutput}"`}.`,
          convertedExamples,
        };
      }
    } else if (actualNorm !== ex.expectedOutput) {
      return {
        ok: false,
        details: `Example #${i + 1} mismatch: brute force produced "${actualNorm || '(empty)'}", expected "${ex.expectedOutput || '(empty)'}".`,
        convertedExamples,
      };
    }
  }

  return {
    ok: true,
    details: `Verified validator and brute-force output against ${convertedExamples.length} example(s).`,
    convertedExamples,
  };
}
