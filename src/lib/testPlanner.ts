import { parseApiJsonResponse } from './apiResponse.ts';
import type { CodeStyle, MethodSignature } from './codeStyle.ts';
import type {
  QuestionExample,
  ReferenceMode,
  RunResult,
  SizeParamSpec,
  TestPlan,
  TestProfile,
} from './types.ts';

export interface GeneratedTestCase {
  id: string;
  label: string;
  kind: 'edge' | 'random' | 'stress';
  profile: TestProfile;
  seed: number;
  stdin: string;
}

export interface PlanTestsRequest {
  inputFormatAndConstraints: string;
  outputFormat: string;
  timeLimitSec: number;
  mode: ReferenceMode;
  studentStyle: CodeStyle;
  correctStyle: CodeStyle;
  methodSignature: MethodSignature | null;
  questionText?: string;
  examples?: QuestionExample[];
  previousFailureFeedback?: string;
}

const VALID_PROFILES = new Set<TestProfile>([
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
]);

const PROFILE_LABELS: Record<TestProfile, string> = {
  min: 'Min size',
  max: 'Max small size',
  all_equal: 'All equal',
  sorted: 'Sorted',
  reversed: 'Reversed',
  zero: 'Zeros',
  negatives: 'Negatives',
  duplicates: 'Duplicates',
  extremes: 'Extremes',
  random: 'Random',
};

export function validateTestPlan(raw: unknown): TestPlan {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Test planner returned an invalid JSON payload.');
  }
  const obj = raw as Record<string, unknown>;

  const constraintSummary =
    typeof obj.constraintSummary === 'string' ? obj.constraintSummary.trim() : '';
  const generatorCode =
    typeof obj.generatorCode === 'string' ? obj.generatorCode.trim() : '';
  const validatorCode =
    typeof obj.validatorCode === 'string' ? obj.validatorCode.trim() : '';
  const checkerCode =
    typeof obj.checkerCode === 'string' && obj.checkerCode.trim()
      ? obj.checkerCode.trim()
      : null;
  const bruteForceCode =
    typeof obj.bruteForceCode === 'string' && obj.bruteForceCode.trim()
      ? obj.bruteForceCode.trim()
      : null;

  let sizeParam: SizeParamSpec | null = null;
  if (obj.sizeParam && typeof obj.sizeParam === 'object' && !Array.isArray(obj.sizeParam)) {
    const sp = obj.sizeParam as Record<string, unknown>;
    const min = typeof sp.min === 'number' && Number.isFinite(sp.min) ? Math.max(0, Math.trunc(sp.min)) : 1;
    const max = typeof sp.max === 'number' && Number.isFinite(sp.max) ? Math.max(min, Math.trunc(sp.max)) : Math.max(min, 100);
    const defaultSmall =
      typeof sp.defaultSmall === 'number' && Number.isFinite(sp.defaultSmall)
        ? Math.max(min, Math.min(max, Math.trunc(sp.defaultSmall)))
        : Math.max(min, Math.min(max, 12));
    const defaultStress =
      typeof sp.defaultStress === 'number' && Number.isFinite(sp.defaultStress)
        ? Math.max(min, Math.min(max, Math.trunc(sp.defaultStress)))
        : max;
    sizeParam = {
      name: typeof sp.name === 'string' && sp.name.trim() ? sp.name.trim() : 'n',
      min,
      max,
      defaultSmall,
      defaultStress,
    };
  }

  const allowedProfiles = Array.isArray(obj.allowedProfiles)
    ? obj.allowedProfiles.filter(
        (p): p is TestProfile => typeof p === 'string' && VALID_PROFILES.has(p as TestProfile)
      )
    : [];

  const ambiguities = Array.isArray(obj.ambiguities)
    ? obj.ambiguities.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
    : [];

  const hasGen = generatorCode.includes('def generate');
  const hasVal = validatorCode.includes('def validate');
  const supported = Boolean(obj.supported) && hasGen && hasVal;
  const unsupportedReason =
    typeof obj.unsupportedReason === 'string' && obj.unsupportedReason.trim()
      ? obj.unsupportedReason.trim()
      : supported
        ? ''
        : 'No valid test generator and input validator could be built from these constraints.';

  return {
    constraintSummary,
    sizeParam,
    allowedProfiles: allowedProfiles.length > 0 ? allowedProfiles : ['random'],
    generatorCode,
    validatorCode,
    checkerCode,
    bruteForceCode,
    supported,
    unsupportedReason,
    ambiguities,
  };
}

export async function requestTestPlan(
  req: PlanTestsRequest,
  signal?: AbortSignal
): Promise<TestPlan> {
  const res = await fetch('/api/plan-tests', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(req),
    signal,
  });

  const parsed = await parseApiJsonResponse(res, 'Test planning');
  if (!parsed.ok) {
    throw new Error(parsed.errorMessage || `Test planning failed (${res.status}).`);
  }
  return validateTestPlan(parsed.data);
}

function isJsonValueMatchingCanonicalType(val: unknown, canonicalType: string): boolean {
  switch (canonicalType) {
    case 'int':
      return typeof val === 'number' && Number.isInteger(val);
    case 'float':
      return typeof val === 'number' && Number.isFinite(val);
    case 'bool':
      return typeof val === 'boolean';
    case 'str':
      return typeof val === 'string';
    case 'list[int]':
    case 'ListNode':
      return Array.isArray(val) && val.every((x) => typeof x === 'number' && Number.isInteger(x));
    case 'list[float]':
      return Array.isArray(val) && val.every((x) => typeof x === 'number' && Number.isFinite(x));
    case 'list[bool]':
      return Array.isArray(val) && val.every((x) => typeof x === 'boolean');
    case 'list[str]':
      return Array.isArray(val) && val.every((x) => typeof x === 'string');
    case 'list[list[int]]':
      return (
        Array.isArray(val) &&
        val.every(
          (row) =>
            Array.isArray(row) && row.every((x) => typeof x === 'number' && Number.isInteger(x))
        )
      );
    case 'list[list[str]]':
      return (
        Array.isArray(val) &&
        val.every((row) => Array.isArray(row) && row.every((x) => typeof x === 'string'))
      );
    case 'TreeNode':
      return (
        Array.isArray(val) &&
        val.every((x) => x === null || (typeof x === 'number' && Number.isInteger(x)))
      );
    default:
      return true;
  }
}

/**
 * Verify that an input string strictly conforms to the one-JSON-argument-per-line
 * format expected by the LeetCode drivers. Mismatches must be reported as a
 * test generation problem, never blamed on the student.
 */
export function validateLeetCodeDriverInput(
  inputText: string,
  signature: MethodSignature
): { valid: boolean; reason: string } {
  const lines = inputText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== '');

  if (lines.length !== signature.params.length) {
    return {
      valid: false,
      reason: `Expected ${signature.params.length} JSON argument line(s) for ${signature.methodName}(${signature.params.map((p) => `${p.name}: ${p.type}`).join(', ')}), got ${lines.length}.`,
    };
  }

  for (let i = 0; i < signature.params.length; i++) {
    const param = signature.params[i];
    let parsed: unknown;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      return {
        valid: false,
        reason: `Parameter #${i + 1} (${param.name}: ${param.type}) is not valid JSON (${lines[i].slice(0, 60)}).`,
      };
    }
    if (!isJsonValueMatchingCanonicalType(parsed, param.type)) {
      return {
        valid: false,
        reason: `Parameter #${i + 1} (${param.name}) JSON value does not match expected type ${param.type}.`,
      };
    }
  }

  return { valid: true, reason: 'ok' };
}

export interface PythonExecRunner {
  run: (
    code: string,
    stdin: string,
    timeoutMs?: number,
    signal?: AbortSignal
  ) => Promise<RunResult>;
}

export async function runGeneratorInWorker(
  runner: PythonExecRunner,
  generatorCode: string,
  seed: number,
  size: number,
  profile: TestProfile,
  signal?: AbortSignal
): Promise<{ inputText: string | null; error: string | null; cancelled?: boolean }> {
  const harness = `
import json, random
${generatorCode}

__bmc_out = generate(${Math.trunc(seed)}, ${Math.trunc(size)}, ${JSON.stringify(profile)})
if not isinstance(__bmc_out, str):
    __bmc_out = str(__bmc_out)
print(__bmc_out, end="")
`;
  const res = await runner.run(harness, '', 2000, signal);
  if (res.cancelled) {
    return { inputText: null, error: res.error, cancelled: true };
  }
  if (res.error) {
    return { inputText: null, error: `Generator error: ${res.error}` };
  }
  return { inputText: res.stdout, error: null };
}

export async function runValidatorInWorker(
  runner: PythonExecRunner,
  validatorCode: string,
  inputText: string,
  signal?: AbortSignal
): Promise<{ valid: boolean; reason: string; error: string | null; cancelled?: boolean }> {
  const harness = `
import json, sys
${validatorCode}

__bmc_raw = sys.stdin.read()
__bmc_res = validate(__bmc_raw)
if isinstance(__bmc_res, tuple) and len(__bmc_res) >= 1:
    __bmc_ok = bool(__bmc_res[0])
    __bmc_msg = str(__bmc_res[1]) if len(__bmc_res) > 1 else ("ok" if __bmc_ok else "Invalid input")
else:
    __bmc_ok = bool(__bmc_res)
    __bmc_msg = "ok" if __bmc_ok else "Invalid input"
print(json.dumps({"valid": __bmc_ok, "reason": __bmc_msg}))
`;
  const res = await runner.run(harness, inputText, 2000, signal);
  if (res.cancelled) {
    return { valid: false, reason: 'Cancelled', error: res.error, cancelled: true };
  }
  if (res.error) {
    return {
      valid: false,
      reason: `Validator crashed: ${res.error}`,
      error: res.error,
    };
  }
  try {
    const parsed = JSON.parse(res.stdout.trim()) as { valid?: boolean; reason?: string };
    return {
      valid: Boolean(parsed.valid),
      reason: typeof parsed.reason === 'string' ? parsed.reason : '',
      error: null,
    };
  } catch {
    return {
      valid: false,
      reason: 'Validator did not produce valid status output.',
      error: 'Invalid validator output',
    };
  }
}

export async function runCheckerInWorker(
  runner: PythonExecRunner,
  checkerCode: string,
  inputText: string,
  studentStdout: string,
  referenceStdout: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; reason: string; error: string | null; cancelled?: boolean }> {
  const harness = `
import json, sys
${checkerCode}

__bmc_payload = json.loads(sys.stdin.read())
__bmc_res = check(__bmc_payload["input"], __bmc_payload["student"], __bmc_payload["reference"])
if isinstance(__bmc_res, tuple) and len(__bmc_res) >= 1:
    __bmc_ok = bool(__bmc_res[0])
    __bmc_msg = str(__bmc_res[1]) if len(__bmc_res) > 1 else ("ok" if __bmc_ok else "Wrong answer")
else:
    __bmc_ok = bool(__bmc_res)
    __bmc_msg = "ok" if __bmc_ok else "Wrong answer"
print(json.dumps({"ok": __bmc_ok, "reason": __bmc_msg}))
`;
  const payload = JSON.stringify({
    input: inputText,
    student: studentStdout,
    reference: referenceStdout,
  });
  const res = await runner.run(harness, payload, 2000, signal);
  if (res.cancelled) {
    return { ok: false, reason: 'Cancelled', error: res.error, cancelled: true };
  }
  if (res.error) {
    return { ok: false, reason: `Checker crashed: ${res.error}`, error: res.error };
  }
  try {
    const parsed = JSON.parse(res.stdout.trim()) as { ok?: boolean; reason?: string };
    return {
      ok: Boolean(parsed.ok),
      reason: typeof parsed.reason === 'string' ? parsed.reason : '',
      error: null,
    };
  } catch {
    return {
      ok: false,
      reason: 'Checker returned invalid output.',
      error: 'Invalid checker output',
    };
  }
}

export async function generateValidatedSuite(
  runner: PythonExecRunner,
  plan: TestPlan,
  baseSeed = 101,
  randomCount = 6,
  signal?: AbortSignal,
  strictLeetCodeSignature?: MethodSignature | null
): Promise<{
  cases: GeneratedTestCase[];
  rejectedCount: number;
  formatMismatchCount: number;
  error: string | null;
  cancelled?: boolean;
}> {
  if (!plan.supported || !plan.generatorCode.trim() || !plan.validatorCode.trim()) {
    return {
      cases: [],
      rejectedCount: 0,
      formatMismatchCount: 0,
      error:
        plan.unsupportedReason ||
        'No valid generator and validator exist for this problem.',
    };
  }

  const smallSize = plan.sizeParam ? plan.sizeParam.defaultSmall : 1;
  const minSize = plan.sizeParam ? plan.sizeParam.min : 1;
  const maxSmallSize = plan.sizeParam
    ? Math.min(plan.sizeParam.max, Math.max(minSize, 100))
    : 1;

  const edgeProfiles = plan.allowedProfiles.filter((p) => p !== 'random');
  const requests: Array<{ profile: TestProfile; kind: 'edge' | 'random'; size: number; label: string; seed: number }> = [];

  edgeProfiles.forEach((profile, idx) => {
    const size =
      profile === 'min'
        ? minSize
        : profile === 'max'
          ? maxSmallSize
          : smallSize;
    requests.push({
      profile,
      kind: 'edge',
      size,
      label: PROFILE_LABELS[profile],
      seed: baseSeed + idx + 1,
    });
  });

  for (let i = 0; i < randomCount; i++) {
    const sz =
      plan.sizeParam && plan.sizeParam.max > minSize
        ? Math.min(
            plan.sizeParam.max,
            minSize + ((i * 3 + 2) % Math.max(1, smallSize - minSize + 4))
          )
        : smallSize;
    requests.push({
      profile: 'random',
      kind: 'random',
      size: sz,
      label: `Random #${i + 1}`,
      seed: baseSeed + 100 + i,
    });
  }

  const cases: GeneratedTestCase[] = [];
  let rejectedCount = 0;
  let formatMismatchCount = 0;
  let lastFormatMismatchReason = '';

  for (let idx = 0; idx < requests.length; idx++) {
    if (signal?.aborted) {
      return { cases, rejectedCount, formatMismatchCount, error: 'Cancelled', cancelled: true };
    }
    const req = requests[idx];
    const gen = await runGeneratorInWorker(
      runner,
      plan.generatorCode,
      req.seed,
      req.size,
      req.profile,
      signal
    );
    if (gen.cancelled) {
      return { cases, rejectedCount, formatMismatchCount, error: 'Cancelled', cancelled: true };
    }
    if (gen.error || gen.inputText === null) {
      return {
        cases: [],
        rejectedCount,
        formatMismatchCount,
        error: gen.error || 'Generator failed to produce test input.',
      };
    }

    if (strictLeetCodeSignature) {
      const driverCheck = validateLeetCodeDriverInput(
        gen.inputText,
        strictLeetCodeSignature
      );
      if (!driverCheck.valid) {
        formatMismatchCount++;
        lastFormatMismatchReason = driverCheck.reason;
        continue;
      }
    }

    const val = await runValidatorInWorker(
      runner,
      plan.validatorCode,
      gen.inputText,
      signal
    );
    if (val.cancelled) {
      return { cases, rejectedCount, formatMismatchCount, error: 'Cancelled', cancelled: true };
    }
    if (val.error) {
      return {
        cases: [],
        rejectedCount,
        formatMismatchCount,
        error: val.error,
      };
    }
    if (!val.valid) {
      rejectedCount++;
      continue;
    }

    cases.push({
      id: `${req.kind}-${req.profile}-${idx}`,
      label: req.label,
      kind: req.kind,
      profile: req.profile,
      seed: req.seed,
      stdin: gen.inputText,
    });
  }

  if (formatMismatchCount > 0 && cases.length === 0) {
    return {
      cases: [],
      rejectedCount,
      formatMismatchCount,
      error: `Test generation problem: generated inputs did not match the LeetCode driver JSON format (${lastFormatMismatchReason}).`,
    };
  }

  if (cases.length === 0) {
    return {
      cases: [],
      rejectedCount,
      formatMismatchCount,
      error: `All generated test inputs were rejected by the input validator (${rejectedCount} rejected). Review the input format and constraints or clarify ambiguities.`,
    };
  }

  return { cases, rejectedCount, formatMismatchCount, error: null };
}

/**
 * Generate validated maximum-constraint stress cases to test student runtime/TLE
 * and crashes without running a slow brute-force reference on large inputs.
 */
export async function generateMaxStressCases(
  runner: PythonExecRunner,
  plan: TestPlan,
  baseSeed = 501,
  count = 1,
  signal?: AbortSignal,
  strictLeetCodeSignature?: MethodSignature | null
): Promise<{
  cases: GeneratedTestCase[];
  skippedReason: string | null;
  error: string | null;
  cancelled?: boolean;
}> {
  if (!plan.supported || !plan.generatorCode.trim() || !plan.validatorCode.trim()) {
    return {
      cases: [],
      skippedReason:
        'Max-size stress check was skipped: generator or validator is unavailable.',
      error: null,
    };
  }

  if (!plan.sizeParam) {
    return {
      cases: [],
      skippedReason:
        'Max-size stress check was skipped: no single scaling size parameter was identified.',
      error: null,
    };
  }

  if (plan.sizeParam.max <= 100) {
    return { cases: [], skippedReason: null, error: null };
  }

  const maxSize = Math.min(plan.sizeParam.max, 200_000);
  const cases: GeneratedTestCase[] = [];
  let lastFailureReason: string | null = null;

  for (let i = 0; i < count; i++) {
    if (signal?.aborted) {
      return { cases, skippedReason: 'Max-size stress check was cancelled.', error: 'Cancelled', cancelled: true };
    }
    const seed = baseSeed + i;
    const gen = await runGeneratorInWorker(
      runner,
      plan.generatorCode,
      seed,
      maxSize,
      'max',
      signal
    );
    if (gen.cancelled) {
      return { cases, skippedReason: 'Max-size stress check was cancelled.', error: 'Cancelled', cancelled: true };
    }
    if (gen.error || gen.inputText === null) {
      lastFailureReason = gen.error || 'Generator returned no max-size input.';
      continue;
    }
    if (gen.inputText.length > 2_400_000) {
      lastFailureReason = `Generated max-size input (${plan.sizeParam.name}=${maxSize}) exceeded the 2.4 MB execution payload cap.`;
      continue;
    }
    if (strictLeetCodeSignature) {
      const driverCheck = validateLeetCodeDriverInput(
        gen.inputText,
        strictLeetCodeSignature
      );
      if (!driverCheck.valid) {
        lastFailureReason = `Test generation problem: generated max-size input did not match the LeetCode driver format (${driverCheck.reason})`;
        continue;
      }
    }

    const val = await runValidatorInWorker(
      runner,
      plan.validatorCode,
      gen.inputText,
      signal
    );
    if (val.cancelled) {
      return { cases, skippedReason: 'Max-size stress check was cancelled.', error: 'Cancelled', cancelled: true };
    }
    if (val.error) {
      lastFailureReason = `Validator errored on max-size input: ${val.error}`;
      continue;
    }
    if (!val.valid) {
      lastFailureReason = `Validator rejected generated max-size input (${plan.sizeParam.name}=${maxSize}): ${val.reason || 'invalid format'}.`;
      continue;
    }

    cases.push({
      id: `stress-max-${i}`,
      label: `Max stress (${plan.sizeParam.name}=${maxSize})`,
      kind: 'stress',
      profile: 'max',
      seed,
      stdin: gen.inputText,
    });
  }

  if (cases.length === 0) {
    return {
      cases,
      skippedReason: `Max-size stress check (${plan.sizeParam.name}=${maxSize}) was skipped: ${lastFailureReason || 'could not generate a valid max-size input.'}`,
      error: null,
    };
  }

  return { cases, skippedReason: null, error: null };
}
