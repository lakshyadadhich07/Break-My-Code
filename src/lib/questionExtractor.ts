import { parseApiJsonResponse } from './apiResponse.ts';
import {
  type MethodSignature,
  collectUnsupportedTypes,
  detectAnyOrderHint,
  normalizeTypeName,
} from './codeStyle.ts';
import type { ProblemInputState, QuestionExample } from './types.ts';

export interface ExtractedQuestionDetails {
  inputFormatAndConstraints: string;
  outputFormat: string;
  timeLimitSec: number;
  examples: QuestionExample[];
  suggestedSignature: MethodSignature | null;
  ambiguities: string[];
  examplesDetected: boolean;
}

const MAX_FIELD_LEN = 4000;

function cleanString(value: unknown, fallback = ''): string {
  if (typeof value !== 'string') return fallback;
  return value.trim().slice(0, MAX_FIELD_LEN);
}

export function normalizeTimeLimitSec(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) return 1;
  return Math.max(0.25, Math.min(30, Math.round(num * 100) / 100));
}

export function validateExtractedQuestion(raw: unknown): ExtractedQuestionDetails {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Extraction response was not a valid JSON object.');
  }

  const obj = raw as Record<string, unknown>;
  const inputFormatAndConstraints = cleanString(obj.inputFormatAndConstraints);
  const outputFormat = cleanString(obj.outputFormat);

  if (!inputFormatAndConstraints && !outputFormat) {
    throw new Error(
      'Could not extract input/output format from the question. Please check the problem text and try again.'
    );
  }

  const ambiguities = Array.isArray(obj.ambiguities)
    ? obj.ambiguities
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim().slice(0, 300))
        .slice(0, 5)
    : [];

  const examples: QuestionExample[] = Array.isArray(obj.examples)
    ? obj.examples
        .filter(
          (ex): ex is Record<string, unknown> =>
            Boolean(ex) && typeof ex === 'object' && !Array.isArray(ex)
        )
        .map((ex) => ({
          input: cleanString(ex.input),
          output: cleanString(ex.output),
        }))
        .filter((ex) => ex.input.length > 0 || ex.output.length > 0)
        .slice(0, 6)
    : [];

  let suggestedSignature: MethodSignature | null = null;
  if (
    obj.suggestedSignature &&
    typeof obj.suggestedSignature === 'object' &&
    !Array.isArray(obj.suggestedSignature)
  ) {
    const s = obj.suggestedSignature as Record<string, unknown>;
    if (typeof s.methodName === 'string' && s.methodName.trim()) {
      const params = Array.isArray(s.params)
        ? s.params
            .filter(
              (p): p is Record<string, unknown> =>
                Boolean(p) && typeof p === 'object'
            )
            .map((p) => {
              const rawType = typeof p.type === 'string' ? p.type.trim() : 'unknown';
              return {
                name: typeof p.name === 'string' && p.name.trim() ? p.name.trim() : 'arg',
                type: normalizeTypeName(rawType),
                rawType,
              };
            })
        : [];
      const rawReturn =
        typeof s.returnType === 'string' && s.returnType.trim()
          ? s.returnType.trim()
          : 'unknown';
      const returnType = normalizeTypeName(rawReturn);
      const anyOrder = Boolean(s.anyOrder) || detectAnyOrderHint(outputFormat);
      suggestedSignature = {
        className: 'Solution',
        methodName: s.methodName.trim(),
        params,
        returnType,
        rawReturnType: rawReturn,
        inPlaceParamIndex: returnType === 'void' && params.length > 0 ? 0 : null,
        anyOrder,
        unsupportedTypes: collectUnsupportedTypes(params, returnType),
      };
    }
  }

  return {
    inputFormatAndConstraints,
    outputFormat,
    timeLimitSec: normalizeTimeLimitSec(obj.timeLimitSec),
    examples,
    suggestedSignature,
    ambiguities,
    examplesDetected: examples.length > 0 || Boolean(obj.examplesDetected),
  };
}

export async function extractQuestionDetails(
  question: string,
  signal?: AbortSignal
): Promise<ExtractedQuestionDetails> {
  const trimmed = question.trim();
  if (!trimmed) {
    throw new Error('Paste the full question before extracting details.');
  }

  const res = await fetch('/api/extract', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: trimmed }),
    signal,
  });

  const parsed = await parseApiJsonResponse(res, 'Question extraction');
  if (!parsed.ok) {
    throw new Error(parsed.errorMessage || `Question extraction failed (${res.status}).`);
  }

  return validateExtractedQuestion(parsed.data);
}

export function canConfirmQuestionRules(state: ProblemInputState): boolean {
  return state.ambiguities.length === 0 || state.ambiguitiesResolved;
}

/**
 * Apply an edit to an extracted question confirmation field.
 * Preserves unresolved ambiguities when unrelated fields (or any rule edits
 * prior to explicit clarification) are modified.
 */
export function updateConfirmedQuestionField(
  state: ProblemInputState,
  patch: {
    inputFormatAndConstraints?: string;
    outputFormat?: string;
    timeLimitSec?: number;
    examples?: QuestionExample[];
    examplesDetected?: boolean;
    ambiguitiesResolved?: boolean;
    questionConfirmed?: boolean;
  }
): ProblemInputState {
  const nextAmbiguitiesResolved =
    state.ambiguities.length === 0
      ? true
      : patch.ambiguitiesResolved !== undefined
        ? patch.ambiguitiesResolved
        : state.ambiguitiesResolved;

  const canConfirm = state.ambiguities.length === 0 || nextAmbiguitiesResolved;
  const nextConfirmed =
    patch.questionConfirmed !== undefined
      ? canConfirm && patch.questionConfirmed
      : state.questionConfirmed && canConfirm;

  return {
    ...state,
    ...(patch.inputFormatAndConstraints !== undefined
      ? { inputFormatAndConstraints: patch.inputFormatAndConstraints }
      : {}),
    ...(patch.outputFormat !== undefined ? { outputFormat: patch.outputFormat } : {}),
    ...(patch.timeLimitSec !== undefined ? { timeLimitSec: patch.timeLimitSec } : {}),
    ...(patch.examples !== undefined ? { examples: patch.examples } : {}),
    ...(patch.examplesDetected !== undefined
      ? { examplesDetected: patch.examplesDetected }
      : {}),
    ambiguitiesResolved: nextAmbiguitiesResolved,
    questionConfirmed: nextConfirmed,
  };
}
