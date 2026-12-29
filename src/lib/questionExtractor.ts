export interface ExtractedQuestionDetails {
  inputFormatAndConstraints: string;
  outputFormat: string;
  timeLimitSec: number;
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

  return {
    inputFormatAndConstraints,
    outputFormat,
    timeLimitSec: normalizeTimeLimitSec(obj.timeLimitSec),
    ambiguities,
    examplesDetected: Boolean(obj.examplesDetected),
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

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      (data as { error?: string }).error || `Extraction failed (${res.status}).`
    );
  }

  return validateExtractedQuestion(data);
}
