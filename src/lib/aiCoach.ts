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

export interface CoachResponse {
  mode: string;
  message: string;
  time_complexity: string;
  space_complexity: string;
  tle_risk: 'likely_pass' | 'risky' | 'likely_tle' | 'unknown' | '';
  lines: number[];
  edge_cases: string[];
  bug_tag: string;
  confidence: 'low' | 'medium' | 'high' | '';
}

export async function requestCoach(payload: CoachRequest): Promise<CoachResponse> {
  const res = await fetch('/api/coach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      (data as { error?: string }).error || `Coach request failed (${res.status})`
    );
  }
  return data as CoachResponse;
}
