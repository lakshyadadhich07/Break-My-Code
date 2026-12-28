export type BugTag =
  | 'boundary'
  | 'overflow or large values'
  | 'off by one'
  | 'initialisation'
  | 'wrong greedy choice'
  | 'too slow';

export interface BugSession {
  id: string;
  timestamp: number;
  problemTitle: string;
  smallestStdin: string;
  seed: number;
  bugTag: BugTag;
  userCode: string;
  refCode: string;
}

const STORAGE_KEY = 'bmc_bug_history_v1';

export function loadHistory(): BugSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveSession(session: BugSession): BugSession[] {
  const history = loadHistory();
  const next = [session, ...history].slice(0, 50);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function clearHistory(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

const PRACTICE_SUGGESTIONS: Record<BugTag, string> = {
  boundary: 'Test n = 0, n = 1, and empty/single-element inputs before submitting.',
  'overflow or large values': 'Check extreme min/max constraints and negative values.',
  'off by one': 'Trace loop bounds (0-indexed vs 1-indexed) on a 2-element array.',
  initialisation: 'Verify initial accumulator values (e.g. None vs 0 vs -inf).',
  'wrong greedy choice': 'Test your greedy rule against a brute-force solution on small arrays.',
  'too slow': 'Check nested loops against n <= 10^5 in Speed Lab.',
};

export interface MistakePattern {
  tag: BugTag;
  count: number;
  sessions: BugSession[];
  suggestion: string;
}

export function getRecurringPatterns(history: BugSession[]): MistakePattern[] {
  if (history.length < 3) return [];
  const grouped = new Map<BugTag, BugSession[]>();
  for (const s of history) {
    const list = grouped.get(s.bugTag) || [];
    list.push(s);
    grouped.set(s.bugTag, list);
  }
  return Array.from(grouped.entries())
    .map(([tag, sessions]) => ({
      tag,
      count: sessions.length,
      sessions,
      suggestion: PRACTICE_SUGGESTIONS[tag],
    }))
    .sort((a, b) => b.count - a.count);
}
