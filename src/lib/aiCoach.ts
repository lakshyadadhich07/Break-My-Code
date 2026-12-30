import { parseApiJsonResponse } from './apiResponse.ts';

export type CoachMode =
  | 'hint1'
  | 'hint2'
  | 'hint3'
  | 'solution'
  | 'analysis'
  | 'insights';

export interface CoachRequest {
  mode: CoachMode;
  problemStatement: string;
  constraints: string;
  timeLimitSec: number;
  studentCode: string;
  smallestFailingCase?: {
    stdin: string;
    expectedOutput: string;
    actualOutput: string;
    error: string | null;
  };
  measuredTimings?: Array<{ n: number; durationMs: number }>;
  pastBugTags?: string[];
}

export type TleRisk = 'likely_pass' | 'risky' | 'likely_tle' | 'unknown';
export type ConfidenceLevel = 'low' | 'medium' | 'high';

export interface InsightPattern {
  tag: string;
  label: string;
  count: number;
  evidence: string;
  practiceTask: string;
}

export interface CoachResponse {
  mode: string;
  message: string;
  time_complexity: string;
  space_complexity: string;
  tle_risk: TleRisk | '';
  lines: number[];
  edge_cases: string[];
  bug_tag: string;
  confidence: ConfidenceLevel | '';
  patterns?: InsightPattern[];
}

function normalizeTleRisk(val: unknown): TleRisk | '' {
  if (
    val === 'likely_pass' ||
    val === 'risky' ||
    val === 'likely_tle' ||
    val === 'unknown'
  ) {
    return val;
  }
  return '';
}

function normalizeConfidence(val: unknown): ConfidenceLevel | '' {
  if (val === 'low' || val === 'medium' || val === 'high') {
    return val;
  }
  return '';
}

export async function requestCoach(
  payload: CoachRequest,
  signal?: AbortSignal
): Promise<CoachResponse> {
  const res = await fetch('/api/coach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });

  const parsed = await parseApiJsonResponse<Record<string, unknown>>(
    res,
    'AI coach analysis'
  );
  if (!parsed.ok || !parsed.data) {
    throw new Error(parsed.errorMessage || `Coach request failed (${res.status})`);
  }
  const data = parsed.data;
  return {
    mode: typeof data.mode === 'string' ? data.mode : payload.mode,
    message: typeof data.message === 'string' ? data.message : '',
    time_complexity: typeof data.time_complexity === 'string' ? data.time_complexity : '',
    space_complexity: typeof data.space_complexity === 'string' ? data.space_complexity : '',
    tle_risk: normalizeTleRisk(data.tle_risk),
    lines: Array.isArray(data.lines)
      ? data.lines.filter((n): n is number => typeof n === 'number' && Number.isFinite(n))
      : [],
    edge_cases: Array.isArray(data.edge_cases)
      ? data.edge_cases.filter((s): s is string => typeof s === 'string')
      : [],
    bug_tag: typeof data.bug_tag === 'string' ? data.bug_tag : '',
    confidence: normalizeConfidence(data.confidence),
    patterns: Array.isArray(data.patterns)
      ? data.patterns
          .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object')
          .slice(0, 2)
          .map((p) => ({
            tag: typeof p.tag === 'string' ? p.tag : '',
            label: typeof p.label === 'string' ? p.label : '',
            count:
              typeof p.count === 'number' && Number.isFinite(p.count) && p.count >= 0
                ? Math.round(p.count)
                : 0,
            evidence: typeof p.evidence === 'string' ? p.evidence : '',
            practiceTask: typeof p.practiceTask === 'string' ? p.practiceTask : '',
          }))
      : [],
  };
}
