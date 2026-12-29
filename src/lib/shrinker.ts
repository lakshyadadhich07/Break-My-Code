import { type ConstraintSchema } from './schema';

export interface ShrinkStep {
  step: number;
  stdin: string;
  description: string;
}

interface ParsedArray {
  type: 'array';
  lengthMin: number;
  valMin: number;
  valMax: number;
  includeNPrefix: boolean;
  values: number[];
}

interface ParsedInt {
  type: 'int';
  min: number;
  max: number;
  value: number;
}

interface ParsedString {
  type: 'string';
  lengthMin: number;
  includeNPrefix: boolean;
  value: string;
}

type ParsedField = ParsedArray | ParsedInt | ParsedString;

function parseStdinWithSchema(stdin: string, schema: ConstraintSchema): ParsedField[] | null {
  const tokens = stdin.trim().split(/\s+/).filter(Boolean);
  let idx = 0;
  const parsed: ParsedField[] = [];

  for (const field of schema.fields) {
    if (field.type === 'int') {
      if (idx >= tokens.length) return null;
      const v = Number(tokens[idx++]);
      if (Number.isNaN(v)) return null;
      parsed.push({ type: 'int', min: field.min, max: field.max, value: v });
    } else if (field.type === 'array') {
      let n: number;
      if (field.includeNPrefix) {
        if (idx >= tokens.length) return null;
        n = Number(tokens[idx++]);
        if (Number.isNaN(n) || n < 0) return null;
      } else {
        n = tokens.length - idx;
      }
      const values: number[] = [];
      for (let i = 0; i < n; i++) {
        if (idx >= tokens.length) return null;
        const v = Number(tokens[idx++]);
        if (Number.isNaN(v)) return null;
        values.push(v);
      }
      parsed.push({
        type: 'array',
        lengthMin: field.lengthMin,
        valMin: field.valMin,
        valMax: field.valMax,
        includeNPrefix: field.includeNPrefix,
        values,
      });
    } else if (field.type === 'string') {
      let n: number | null = null;
      if (field.includeNPrefix) {
        if (idx >= tokens.length) return null;
        n = Number(tokens[idx++]);
      }
      const str = idx < tokens.length ? tokens[idx++] : '';
      parsed.push({
        type: 'string',
        lengthMin: field.lengthMin,
        includeNPrefix: field.includeNPrefix,
        value: n !== null ? str.slice(0, n) : str,
      });
    }
  }

  return parsed;
}

function serializeParsed(fields: ParsedField[]): string {
  const lines: string[] = [];
  for (const f of fields) {
    if (f.type === 'int') {
      lines.push(String(f.value));
    } else if (f.type === 'array') {
      if (f.includeNPrefix) lines.push(String(f.values.length));
      lines.push(f.values.join(' '));
    } else if (f.type === 'string') {
      if (f.includeNPrefix) lines.push(String(f.value.length));
      lines.push(f.value);
    }
  }
  return lines.join('\n');
}

function cloneFields(fields: ParsedField[]): ParsedField[] {
  return fields.map((f) =>
    f.type === 'array' ? { ...f, values: [...f.values] } : { ...f }
  );
}

export async function shrinkFailingInput(
  initialStdin: string,
  schema: ConstraintSchema,
  isFailing: (stdin: string) => Promise<boolean>,
  onStep?: (step: ShrinkStep) => void,
  signal?: AbortSignal
): Promise<{ smallestStdin: string; steps: ShrinkStep[]; cancelled?: boolean }> {
  const steps: ShrinkStep[] = [
    { step: 0, stdin: initialStdin, description: 'Initial failing input' },
  ];
  onStep?.(steps[0]);

  if (signal?.aborted) {
    return { smallestStdin: initialStdin, steps, cancelled: true };
  }

  const parsed = parseStdinWithSchema(initialStdin, schema);
  if (!parsed) {
    return { smallestStdin: initialStdin, steps };
  }

  let current = parsed;
  let currentStdin = initialStdin;
  let stepNum = 1;

  const tryCandidate = async (candidate: ParsedField[], description: string): Promise<boolean> => {
    if (signal?.aborted) return false;
    const nextStdin = serializeParsed(candidate);
    if (nextStdin === currentStdin) return false;
    const fails = await isFailing(nextStdin);
    if (signal?.aborted) return false;
    if (fails) {
      current = candidate;
      currentStdin = nextStdin;
      const step: ShrinkStep = { step: stepNum++, stdin: nextStdin, description };
      steps.push(step);
      onStep?.(step);
      return true;
    }
    return false;
  };

  // Phase 1: Remove elements from arrays and strings (delta-debugging style)
  for (let fi = 0; fi < current.length; fi++) {
    if (signal?.aborted) return { smallestStdin: currentStdin, steps, cancelled: true };
    const field = current[fi];
    if (field.type === 'array') {
      let chunkSize = Math.max(1, Math.floor(field.values.length / 2));
      while (chunkSize >= 1 && (current[fi] as ParsedArray).values.length > field.lengthMin) {
        if (signal?.aborted) return { smallestStdin: currentStdin, steps, cancelled: true };
        let removedAny = false;
        const arrField = current[fi] as ParsedArray;
        for (let start = 0; start < arrField.values.length; start += chunkSize) {
          if (signal?.aborted) return { smallestStdin: currentStdin, steps, cancelled: true };
          if (arrField.values.length - chunkSize < field.lengthMin) break;
          const nextArr = [
            ...arrField.values.slice(0, start),
            ...arrField.values.slice(start + chunkSize),
          ];
          const cand = cloneFields(current);
          (cand[fi] as ParsedArray).values = nextArr;
          if (
            await tryCandidate(
              cand,
              `Removed ${chunkSize} element(s) (${nextArr.length} left)`
            )
          ) {
            removedAny = true;
            break;
          }
        }
        if (!removedAny) {
          chunkSize = Math.floor(chunkSize / 2);
        }
      }
    } else if (field.type === 'string') {
      let chunkSize = Math.max(1, Math.floor(field.value.length / 2));
      while (chunkSize >= 1 && (current[fi] as ParsedString).value.length > field.lengthMin) {
        if (signal?.aborted) return { smallestStdin: currentStdin, steps, cancelled: true };
        let removedAny = false;
        const strField = current[fi] as ParsedString;
        for (let start = 0; start < strField.value.length; start += chunkSize) {
          if (signal?.aborted) return { smallestStdin: currentStdin, steps, cancelled: true };
          if (strField.value.length - chunkSize < field.lengthMin) break;
          const nextStr =
            strField.value.slice(0, start) + strField.value.slice(start + chunkSize);
          const cand = cloneFields(current);
          (cand[fi] as ParsedString).value = nextStr;
          if (
            await tryCandidate(
              cand,
              `Shortened string to ${nextStr.length} chars`
            )
          ) {
            removedAny = true;
            break;
          }
        }
        if (!removedAny) {
          chunkSize = Math.floor(chunkSize / 2);
        }
      }
    }
  }

  // Phase 2: Reduce integer values toward 0 (or min if 0 is out of range)
  for (let fi = 0; fi < current.length; fi++) {
    if (signal?.aborted) return { smallestStdin: currentStdin, steps, cancelled: true };
    const field = current[fi];
    if (field.type === 'int') {
      const target = field.min <= 0 && field.max >= 0 ? 0 : field.min;
      const curVal = (current[fi] as ParsedInt).value;
      if (curVal !== target) {
        const cand = cloneFields(current);
        (cand[fi] as ParsedInt).value = target;
        await tryCandidate(cand, `Reduced integer to ${target}`);
      }
    } else if (field.type === 'array') {
      const target = field.valMin <= 0 && field.valMax >= 0 ? 0 : field.valMin;
      const arrLen = (current[fi] as ParsedArray).values.length;
      for (let i = 0; i < arrLen; i++) {
        if (signal?.aborted) return { smallestStdin: currentStdin, steps, cancelled: true };
        const curVal = (current[fi] as ParsedArray).values[i];
        if (curVal === target) continue;
        const mid = Math.trunc((curVal + target) / 2);
        for (const tryVal of [target, mid]) {
          if (signal?.aborted) return { smallestStdin: currentStdin, steps, cancelled: true };
          if (tryVal < field.valMin || tryVal > field.valMax || tryVal === curVal) continue;
          const cand = cloneFields(current);
          (cand[fi] as ParsedArray).values[i] = tryVal;
          if (await tryCandidate(cand, `Reduced element [${i}] to ${tryVal}`)) {
            break;
          }
        }
      }
    }
  }

  return { smallestStdin: currentStdin, steps, cancelled: signal?.aborted };
}
