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
} from './testPlanner.ts';
import type { QuestionExample, TestPlan } from './types.ts';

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
  if (studentStyle === 'leetcode' && sig && bfStyle === 'leetcode') {
    const bfSig = extractMethodSignature(bruteForceCode, 'python');
    const mergedSig: MethodSignature = {
      ...sig,
      className: bfSig ? bfSig.className : sig.className,
      methodName: bfSig?.methodName || sig.methodName,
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

  return { ok: true, code: bruteForceCode };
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

    const actualNorm = convertExampleOutputForDriver(bfRes.stdout, driverSig);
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
