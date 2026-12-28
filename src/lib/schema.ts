import { SeededRandom } from './seededRandom';

export type FieldType = 'int' | 'array' | 'string';
export type StringCharset = 'lowercase' | 'uppercase' | 'alphanumeric' | 'digits' | 'binary';

export interface IntFieldSchema {
  id: string;
  name: string;
  type: 'int';
  min: number;
  max: number;
}

export interface ArrayFieldSchema {
  id: string;
  name: string;
  type: 'array';
  lengthMin: number;
  lengthMax: number;
  valMin: number;
  valMax: number;
  includeNPrefix: boolean;
  allowDuplicates: boolean;
}

export interface StringFieldSchema {
  id: string;
  name: string;
  type: 'string';
  lengthMin: number;
  lengthMax: number;
  charset: StringCharset;
  includeNPrefix: boolean;
}

export type InputFieldSchema = IntFieldSchema | ArrayFieldSchema | StringFieldSchema;

export interface ConstraintSchema {
  fields: InputFieldSchema[];
}

export interface ProblemSetup {
  title: string;
  statement: string;
  constraintsText: string;
  sampleInput: string;
  sampleOutput: string;
  timeLimitSec: number;
}

export type EdgeCaseKind =
  | 'min_n'
  | 'max_n'
  | 'all_equal'
  | 'sorted'
  | 'reverse_sorted'
  | 'negatives'
  | 'zero'
  | 'duplicates'
  | 'extreme_values';

export interface GeneratedTestCase {
  id: string;
  label: string;
  kind: 'edge' | 'random';
  edgeKind?: EdgeCaseKind;
  seed: number;
  stdin: string;
}

const CHARSETS: Record<StringCharset, string> = {
  lowercase: 'abcdefghijklmnopqrstuvwxyz',
  uppercase: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
  alphanumeric: 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789',
  digits: '0123456789',
  binary: '01',
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function generateInputFromSchema(
  schema: ConstraintSchema,
  seed: number,
  mode: EdgeCaseKind | 'random' = 'random'
): string {
  const rng = new SeededRandom(seed);
  const lines: string[] = [];

  for (const field of schema.fields) {
    if (field.type === 'int') {
      let val = rng.int(field.min, field.max);
      if (mode === 'min_n') val = field.min;
      else if (mode === 'max_n') val = field.max;
      else if (mode === 'zero' && field.min <= 0 && field.max >= 0) val = 0;
      else if (mode === 'extreme_values') val = rng.next() < 0.5 ? field.min : field.max;
      lines.push(String(val));
    } else if (field.type === 'array') {
      const lenMin = Math.max(0, field.lengthMin);
      const lenMax = Math.max(lenMin, Math.min(field.lengthMax, 200)); // cap random small tests at 200
      let n = rng.int(lenMin, Math.min(lenMax, Math.max(lenMin, 20)));
      if (mode === 'min_n') n = lenMin;
      else if (mode === 'max_n') n = Math.min(field.lengthMax, 100);

      const arr: number[] = [];
      if (n > 0) {
        if (mode === 'all_equal') {
          const v = rng.int(field.valMin, field.valMax);
          for (let i = 0; i < n; i++) arr.push(v);
        } else if (mode === 'zero' && field.valMin <= 0 && field.valMax >= 0) {
          for (let i = 0; i < n; i++) arr.push(0);
        } else if (mode === 'negatives' && field.valMin < 0) {
          const hi = Math.min(field.valMax, -1);
          for (let i = 0; i < n; i++) arr.push(rng.int(field.valMin, hi));
        } else if (mode === 'extreme_values') {
          for (let i = 0; i < n; i++) {
            arr.push(rng.next() < 0.5 ? field.valMin : field.valMax);
          }
        } else if (mode === 'duplicates' && field.allowDuplicates && n >= 2) {
          const pool = [
            rng.int(field.valMin, field.valMax),
            rng.int(field.valMin, field.valMax),
          ];
          for (let i = 0; i < n; i++) arr.push(rng.choice(pool));
        } else {
          for (let i = 0; i < n; i++) {
            arr.push(rng.int(field.valMin, field.valMax));
          }
        }

        if (!field.allowDuplicates && mode !== 'all_equal' && mode !== 'zero') {
          // Best-effort uniqueness within range
          const seen = new Set<number>();
          for (let i = 0; i < arr.length; i++) {
            let v = arr[i];
            let tries = 0;
            while (seen.has(v) && tries < 20) {
              v = rng.int(field.valMin, field.valMax);
              tries++;
            }
            seen.add(v);
            arr[i] = v;
          }
        }

        if (mode === 'sorted') arr.sort((a, b) => a - b);
        else if (mode === 'reverse_sorted') arr.sort((a, b) => b - a);
      }

      if (field.includeNPrefix) {
        lines.push(String(n));
      }
      lines.push(arr.join(' '));
    } else if (field.type === 'string') {
      const lenMin = Math.max(0, field.lengthMin);
      const lenMax = Math.max(lenMin, Math.min(field.lengthMax, 200));
      let n = rng.int(lenMin, Math.min(lenMax, Math.max(lenMin, 20)));
      if (mode === 'min_n') n = lenMin;
      else if (mode === 'max_n') n = Math.min(field.lengthMax, 100);

      const chars = CHARSETS[field.charset] || CHARSETS.lowercase;
      let s = '';
      if (mode === 'all_equal' && n > 0) {
        const c = chars[rng.int(0, chars.length - 1)];
        s = c.repeat(n);
      } else {
        for (let i = 0; i < n; i++) {
          s += chars[rng.int(0, chars.length - 1)];
        }
      }

      if (field.includeNPrefix) {
        lines.push(String(n));
      }
      lines.push(s);
    }
  }

  return lines.join('\n');
}

export function generateTestSuite(
  schema: ConstraintSchema,
  baseSeed: number,
  randomCount = 12
): GeneratedTestCase[] {
  const edgeKinds: { kind: EdgeCaseKind; label: string }[] = [
    { kind: 'min_n', label: 'Min size' },
    { kind: 'max_n', label: 'Max small size' },
    { kind: 'all_equal', label: 'All equal' },
    { kind: 'sorted', label: 'Sorted' },
    { kind: 'reverse_sorted', label: 'Reverse sorted' },
    { kind: 'negatives', label: 'Negatives' },
    { kind: 'zero', label: 'Zeros' },
    { kind: 'duplicates', label: 'Duplicates' },
    { kind: 'extreme_values', label: 'Extreme values' },
  ];

  const cases: GeneratedTestCase[] = [];

  edgeKinds.forEach((edge, idx) => {
    const seed = baseSeed + idx + 1;
    cases.push({
      id: `edge-${edge.kind}`,
      label: edge.label,
      kind: 'edge',
      edgeKind: edge.kind,
      seed,
      stdin: generateInputFromSchema(schema, seed, edge.kind),
    });
  });

  for (let i = 0; i < randomCount; i++) {
    const seed = baseSeed + 100 + i;
    cases.push({
      id: `rand-${i + 1}`,
      label: `Random #${i + 1}`,
      kind: 'random',
      seed,
      stdin: generateInputFromSchema(schema, seed, 'random'),
    });
  }

  return cases;
}

export function parseConstraintsHeuristic(text: string): Partial<ArrayFieldSchema> {
  const lower = text.toLowerCase();
  const result: Partial<ArrayFieldSchema> = {};

  // Match patterns like "1 <= n <= 10^5" or "2 ≤ n ≤ 1000"
  const nMatch = lower.match(/(\d+)\s*(?:<=|≤)\s*n\s*(?:<=|≤)\s*(\d+(?:\^\d+)?)/);
  if (nMatch) {
    result.lengthMin = clamp(parseInt(nMatch[1], 10), 0, 100000);
    result.lengthMax = parsePower(nMatch[2]);
  }

  // Match patterns like "-10^9 <= a[i] <= 10^9"
  const vMatch = lower.match(/(-?\d+(?:\^\d+)?)\s*(?:<=|≤)\s*a\[?i\]?\s*(?:<=|≤)\s*(-?\d+(?:\^\d+)?)/);
  if (vMatch) {
    result.valMin = parsePower(vMatch[1]);
    result.valMax = parsePower(vMatch[2]);
  }

  return result;
}

function parsePower(token: string): number {
  if (token.includes('^')) {
    const [base, exp] = token.split('^').map(Number);
    if (!Number.isNaN(base) && !Number.isNaN(exp)) {
      return Math.pow(base, exp);
    }
  }
  const n = Number(token);
  return Number.isNaN(n) ? 100 : n;
}
