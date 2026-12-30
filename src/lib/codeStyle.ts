import type { SupportedLanguage } from './types.ts';

export type CodeStyle = 'codeforces' | 'leetcode';

export interface ParamSpec {
  name: string;
  type: string;
  rawType?: string;
}

export interface MethodSignature {
  className: string | null;
  methodName: string;
  params: ParamSpec[];
  returnType: string;
  rawReturnType?: string;
  inPlaceParamIndex: number | null;
  anyOrder: boolean;
  unsupportedTypes: string[];
}

const SUPPORTED_CANONICAL_TYPES = new Set([
  'int',
  'float',
  'bool',
  'str',
  'list[int]',
  'list[float]',
  'list[bool]',
  'list[str]',
  'list[list[int]]',
  'list[list[str]]',
  'ListNode',
  'TreeNode',
  'void',
]);

export function normalizeTypeName(rawType: string): string {
  const t = rawType
    .trim()
    .replace(/\bOptional\s*\[\s*([^\]]+)\s*\]/g, '$1')
    .replace(/const\s+/g, '')
    .replace(/[&*]+/g, '')
    .replace(/\s+/g, ' ');

  if (!t || t === 'None' || t === 'void') return 'void';

  const lower = t.toLowerCase();
  if (lower === 'int' || lower === 'long' || lower === 'long long' || lower === 'number') {
    return 'int';
  }
  if (lower === 'float' || lower === 'double') return 'float';
  if (lower === 'bool' || lower === 'boolean') return 'bool';
  if (lower === 'str' || lower === 'string' || lower === 'char') return 'str';

  if (
    lower === 'list[int]' ||
    lower === 'vector<int>' ||
    lower === 'vector<long long>' ||
    lower === 'int[]' ||
    lower === 'list<integer>' ||
    lower === 'number[]' ||
    lower === 'array<number>' ||
    lower === 'array<int>' ||
    lower === 'array<integer>'
  ) {
    return 'list[int]';
  }
  if (
    lower === 'list[float]' ||
    lower === 'vector<double>' ||
    lower === 'double[]' ||
    lower === 'list<double>'
  ) {
    return 'list[float]';
  }
  if (
    lower === 'list[bool]' ||
    lower === 'vector<bool>' ||
    lower === 'boolean[]' ||
    lower === 'bool[]' ||
    lower === 'array<boolean>'
  ) {
    return 'list[bool]';
  }
  if (
    lower === 'list[str]' ||
    lower === 'vector<string>' ||
    lower === 'string[]' ||
    lower === 'list<string>' ||
    lower === 'array<string>'
  ) {
    return 'list[str]';
  }
  if (
    lower === 'list[list[int]]' ||
    lower === 'vector<vector<int>>' ||
    lower === 'vector<vector<long long>>' ||
    lower === 'int[][]' ||
    lower === 'number[][]' ||
    lower === 'list<list<integer>>' ||
    lower === 'array<number[]>' ||
    lower === 'array<array<number>>' ||
    lower === 'array<int[]>'
  ) {
    return 'list[list[int]]';
  }
  if (
    lower === 'list[list[str]]' ||
    lower === 'vector<vector<string>>' ||
    lower === 'string[][]' ||
    lower === 'list<list<string>>' ||
    lower === 'array<string[]>' ||
    lower === 'array<array<string>>'
  ) {
    return 'list[list[str]]';
  }
  if (lower === 'listnode') return 'ListNode';
  if (lower === 'treenode') return 'TreeNode';

  return t;
}

export function isSupportedCanonicalType(normalizedType: string): boolean {
  return SUPPORTED_CANONICAL_TYPES.has(normalizedType);
}

export function collectUnsupportedTypes(
  params: ParamSpec[],
  returnType: string
): string[] {
  const unsupported: string[] = [];
  for (const p of params) {
    const norm = normalizeTypeName(p.type);
    if (norm === 'void' || !isSupportedCanonicalType(norm)) {
      unsupported.push(`${p.name}: ${p.type}`);
    }
  }
  const normRet = normalizeTypeName(returnType);
  if (!isSupportedCanonicalType(normRet)) {
    unsupported.push(`return: ${returnType}`);
  }
  return unsupported;
}

export function detectAnyOrderHint(hintText: string): boolean {
  return /\b(any\s+order|in\s+any\s+order|order\s+does\s+not\s+matter|arbitrary\s+order)\b/i.test(
    hintText
  );
}

export function detectCodeStyle(code: string, lang: SupportedLanguage): CodeStyle {
  const trimmed = code.trim();
  if (!trimmed) return 'codeforces';

  if (lang === 'python') {
    const hasStdin =
      /\bsys\.stdin\b|\binput\s*\(|\bif\s+__name__\s*==\s*['"]__main__['"]/.test(
        trimmed
      );
    const hasSolutionClass = /^\s*class\s+Solution\b/m.test(trimmed);
    const hasTopLevelDefWithArgs =
      /^\s*def\s+(?!solve\b|main\b)[A-Za-z_]\w*\s*\([^)]+\)/m.test(trimmed);
    if (hasSolutionClass) return 'leetcode';
    if (!hasStdin && hasTopLevelDefWithArgs) return 'leetcode';
    return 'codeforces';
  }

  if (lang === 'cpp') {
    const hasMain = /\bint\s+main\s*\(/.test(trimmed);
    const hasCinCout = /\b(std::)?(cin|cout|scanf|printf)\b/.test(trimmed);
    if (/\bclass\s+Solution\b/.test(trimmed) && !hasMain) return 'leetcode';
    if (!hasMain && !hasCinCout && /\bpublic\s*:/.test(trimmed)) return 'leetcode';
    return 'codeforces';
  }

  if (lang === 'java') {
    const hasMain = /\bpublic\s+static\s+void\s+main\s*\(/.test(trimmed);
    if (/\bclass\s+Solution\b/.test(trimmed) && !hasMain) return 'leetcode';
    return 'codeforces';
  }

  // javascript
  const hasNodeIo = /\bfs\.readFileSync\b|\bprocess\.stdin\b|\breadline\b/.test(trimmed);
  const hasLeetCodeFn =
    /^\s*(?:var|let|const)\s+[A-Za-z_]\w*\s*=\s*function\s*\(|^\s*function\s+(?!solve\b|main\b)[A-Za-z_]\w*\s*\(/m.test(
      trimmed
    );
  if (hasLeetCodeFn && !hasNodeIo) return 'leetcode';
  return 'codeforces';
}

function splitTopLevelCommas(raw: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const ch of raw) {
    if (ch === '[' || ch === '<' || ch === '(') depth++;
    else if (ch === ']' || ch === '>' || ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      if (current.trim()) parts.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

function parsePythonMethodSignature(
  code: string,
  anyOrder: boolean
): MethodSignature | null {
  const classMatch = code.match(/class\s+Solution(?:\s*\([^)]*\))?\s*:/);
  const defRe =
    /def\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*(?:->\s*([^:\n#]+))?\s*:/g;

  const matches = [...code.matchAll(defRe)];
  if (matches.length === 0) return null;

  // Prefer non-dunder public method inside class Solution, or first non-dunder function
  const picked =
    matches.find((m) => !m[1].startsWith('__')) ?? matches[0];

  const methodName = picked[1];
  const rawParams = splitTopLevelCommas(picked[2] || '').filter(
    (p) => p !== 'self' && !p.startsWith('self:')
  );

  const params: ParamSpec[] = rawParams.map((p) => {
    const noDefault = p.split('=')[0].trim();
    const colonIdx = noDefault.indexOf(':');
    if (colonIdx === -1) {
      return { name: noDefault.replace(/^\*+/, ''), type: 'unknown' };
    }
    const name = noDefault.slice(0, colonIdx).trim().replace(/^\*+/, '');
    const rawType = noDefault.slice(colonIdx + 1).trim();
    return { name, type: normalizeTypeName(rawType), rawType };
  });

  const rawReturn = picked[3] ? picked[3].trim() : 'unknown';
  const returnType =
    rawReturn === 'unknown' ? 'unknown' : normalizeTypeName(rawReturn);
  const inPlaceParamIndex =
    returnType === 'void' && params.length > 0 ? 0 : null;

  return {
    className: classMatch ? 'Solution' : null,
    methodName,
    params,
    returnType,
    rawReturnType: rawReturn,
    inPlaceParamIndex,
    anyOrder,
    unsupportedTypes: collectUnsupportedTypes(params, returnType),
  };
}

const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'synchronized']);

function parseCppOrJavaMethodSignature(
  code: string,
  anyOrder: boolean
): MethodSignature | null {
  const classMatch = code.match(/\bclass\s+Solution\b/);
  const fnRe =
    /\b([A-Za-z_][\w<>[\]*&\s]*?)\s+([A-Za-z_]\w*)\s*\(([^)]*)\)\s*\{/g;
  const matches = [...code.matchAll(fnRe)].filter(
    (m) => !CONTROL_KEYWORDS.has(m[2]) && m[2] !== 'main' && m[2] !== 'Solution'
  );
  const fnMatch = matches[0];
  if (!fnMatch) return null;

  const rawReturnType = fnMatch[1]
    .replace(/\b(public|private|protected|static|final|inline|virtual)\b/g, '')
    .trim();
  const returnType = normalizeTypeName(rawReturnType);
  const methodName = fnMatch[2];
  const rawParams = splitTopLevelCommas(fnMatch[3] || '');
  const params: ParamSpec[] = rawParams.map((p) => {
    const cleaned = p.trim();
    const lastSpace = cleaned.search(/\s+[&*]*[A-Za-z_]\w*\s*$/);
    let rawType = '';
    let name = 'arg';
    if (lastSpace !== -1) {
      rawType = cleaned.slice(0, lastSpace).trim();
      name = cleaned.slice(lastSpace).trim().replace(/^[&*]+/, '');
    } else {
      const tokens = cleaned.split(/\s+/);
      name = (tokens.pop() || 'arg').replace(/^[&*]+/, '');
      rawType = tokens.join(' ');
    }
    // Move trailing pointer/ref symbols attached to var name (e.g. "TreeNode *root") back cleanly
    if (rawType.endsWith('*') || rawType.endsWith('&')) {
      // ok
    }
    return { name, type: normalizeTypeName(rawType), rawType };
  });

  const inPlaceParamIndex =
    returnType === 'void' && params.length > 0 ? 0 : null;

  return {
    className: classMatch ? 'Solution' : null,
    methodName,
    params,
    returnType,
    rawReturnType,
    inPlaceParamIndex,
    anyOrder,
    unsupportedTypes: collectUnsupportedTypes(params, returnType),
  };
}

function parseJsMethodSignature(
  code: string,
  anyOrder: boolean
): MethodSignature | null {
  const fnMatch = code.match(
    /(?:var|let|const)\s+([A-Za-z_]\w*)\s*=\s*function\s*\(([^)]*)\)|function\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/
  );
  if (!fnMatch) return null;

  const methodName = fnMatch[1] || fnMatch[3];
  const rawArgList = fnMatch[2] ?? fnMatch[4] ?? '';
  const argNames = splitTopLevelCommas(rawArgList).map((s) => s.trim());

  // Extract JSDoc @param / @return annotations if present
  const paramTypeMap = new Map<string, string>();
  const paramTagRe = /@param\s*\{([^}]+)\}\s*\[?(\w+)\]?/g;
  for (const m of code.matchAll(paramTagRe)) {
    paramTypeMap.set(m[2], normalizeTypeName(m[1]));
  }
  const retMatch = code.match(/@returns?\s*\{([^}]+)\}/);
  const returnType = retMatch ? normalizeTypeName(retMatch[1]) : 'unknown';

  const params: ParamSpec[] = argNames.map((name) => ({
    name,
    type: paramTypeMap.get(name) ?? 'unknown',
  }));
  const inPlaceParamIndex =
    returnType === 'void' && params.length > 0 ? 0 : null;

  return {
    className: null,
    methodName,
    params,
    returnType,
    inPlaceParamIndex,
    anyOrder,
    unsupportedTypes: collectUnsupportedTypes(params, returnType),
  };
}

export function extractMethodSignature(
  code: string,
  lang: SupportedLanguage,
  outputFormatHint = ''
): MethodSignature | null {
  const anyOrder = detectAnyOrderHint(outputFormatHint);
  if (lang === 'python') return parsePythonMethodSignature(code, anyOrder);
  if (lang === 'cpp' || lang === 'java') return parseCppOrJavaMethodSignature(code, anyOrder);
  return parseJsMethodSignature(code, anyOrder);
}
