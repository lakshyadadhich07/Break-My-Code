import { ERROR_CATEGORY_LABELS, type ErrorCategory } from './errorClassifier.ts';
import type { CoachResponse } from './aiCoach.ts';

export type BugTag = ErrorCategory;

export interface BugSession {
  id: string;
  timestamp: number;
  problemTitle: string;
  smallestStdin: string;
  bugTag: ErrorCategory;
  userCode: string;
  refCode: string;
  fingerprint?: string;
}

export interface CategoryChartDatum {
  category: ErrorCategory;
  label: string;
  count: number;
  percentage: number;
  color: string;
}

const STORAGE_KEY = 'bmc_bug_history_v1';
const INSIGHTS_CACHE_KEY = 'bmc_insights_cache_v1';
const MAX_HISTORY_ITEMS = 50;

const VALID_CATEGORIES = new Set<ErrorCategory>(
  Object.keys(ERROR_CATEGORY_LABELS) as ErrorCategory[]
);

const CATEGORY_COLORS: Record<ErrorCategory, string> = {
  logic_error: '#ff665a', // coral
  edge_case: '#ffe500', // yellow
  time_limit: '#a855f7', // purple
  out_of_bounds: '#38bdf8', // blue
  overflow: '#ff665a',
  runtime_error: '#a855f7',
  compile_error: '#38bdf8',
  memory_limit: '#34d399', // green
  uncertain: '#ffe500',
};

export function normalizeCategory(raw: unknown): ErrorCategory {
  if (typeof raw !== 'string') return 'uncertain';
  const trimmed = raw.trim().toLowerCase();
  if (VALID_CATEGORIES.has(trimmed as ErrorCategory)) {
    return trimmed as ErrorCategory;
  }
  // Support older saved sessions that might use legacy pre-4A tag names
  if (trimmed === 'off_by_one' || trimmed === 'off-by-one' || trimmed === 'boundary') {
    return 'edge_case';
  }
  if (trimmed === 'tle') return 'time_limit';
  if (trimmed === 'mle') return 'memory_limit';
  return 'uncertain';
}

export function normalizeCodeForFingerprint(code: string): string {
  return code
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .trim();
}

/**
 * Deterministic fingerprint combining normalized student code and bug category
 * so re-running the same bug on the same code is never counted twice.
 */
export function computeBugFingerprint(bugTag: ErrorCategory, userCode: string): string {
  const normalized = `${bugTag}::${normalizeCodeForFingerprint(userCode)}`;
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `${bugTag}-${(hash >>> 0).toString(16)}`;
}

function hydrateSession(raw: unknown): BugSession | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const bugTag = normalizeCategory(obj.bugTag);
  const userCode = typeof obj.userCode === 'string' ? obj.userCode : '';
  const fingerprint =
    typeof obj.fingerprint === 'string' && obj.fingerprint.trim()
      ? obj.fingerprint.trim()
      : computeBugFingerprint(bugTag, userCode);

  return {
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id : `sess-${Date.now()}`,
    timestamp:
      typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp)
        ? obj.timestamp
        : Date.now(),
    problemTitle:
      typeof obj.problemTitle === 'string' && obj.problemTitle.trim()
        ? obj.problemTitle
        : 'Saved Problem',
    smallestStdin: typeof obj.smallestStdin === 'string' ? obj.smallestStdin : '',
    bugTag,
    userCode,
    refCode: typeof obj.refCode === 'string' ? obj.refCode : '',
    fingerprint,
  };
}

export function loadHistory(): BugSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(hydrateSession)
      .filter((s): s is BugSession => s !== null);
  } catch {
    return [];
  }
}

function persistHistory(sessions: BugSession[]): BugSession[] {
  const capped = sessions.slice(0, MAX_HISTORY_ITEMS);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(capped));
  } catch {
    // Ignore storage quota errors
  }
  return capped;
}

/**
 * Return unique failing sessions deduplicated by (bugTag + normalized userCode).
 * Keeps the most recent copy when older storage contains duplicates.
 */
export function deduplicateBugSessions(history: BugSession[]): BugSession[] {
  const seen = new Set<string>();
  const unique: BugSession[] = [];
  for (const s of history) {
    const fp = s.fingerprint || computeBugFingerprint(s.bugTag, s.userCode);
    if (seen.has(fp)) continue;
    seen.add(fp);
    unique.push(s.fingerprint ? s : { ...s, fingerprint: fp });
  }
  return unique;
}

export function saveSession(session: BugSession): BugSession[] {
  return saveDistinctRunSessions([session]);
}

/**
 * Save one session per distinct category discovered in a run.
 * Deduplicates against existing history using each session's fingerprint so
 * re-running the same bug on the same code updates the existing entry rather
 * than creating a duplicate count.
 */
export function saveDistinctRunSessions(sessions: BugSession[]): BugSession[] {
  if (sessions.length === 0) return loadHistory();

  // Deduplicate within the incoming batch by category first
  const seenCats = new Set<ErrorCategory>();
  const perCategoryBatch: BugSession[] = [];
  for (const s of sessions) {
    const cat = normalizeCategory(s.bugTag);
    if (seenCats.has(cat)) continue;
    seenCats.add(cat);
    const fp = computeBugFingerprint(cat, s.userCode);
    perCategoryBatch.push({ ...s, bugTag: cat, fingerprint: fp });
  }

  const existing = loadHistory();
  const incomingFingerprints = new Set(perCategoryBatch.map((s) => s.fingerprint!));
  const remaining = existing.filter((s) => {
    const fp = s.fingerprint || computeBugFingerprint(s.bugTag, s.userCode);
    return !incomingFingerprints.has(fp);
  });

  return persistHistory([...perCategoryBatch, ...remaining]);
}

export function clearHistory(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(INSIGHTS_CACHE_KEY);
  } catch {
    // Ignore
  }
}

/**
 * Aggregate failing test categories in a single run into Donut chart slices.
 */
export function buildRunCategoryDonutData(
  failingCategories: ErrorCategory[]
): CategoryChartDatum[] {
  if (failingCategories.length === 0) return [];
  const counts = new Map<ErrorCategory, number>();
  for (const cat of failingCategories) {
    const norm = normalizeCategory(cat);
    counts.set(norm, (counts.get(norm) ?? 0) + 1);
  }
  const total = failingCategories.length;
  return Array.from(counts.entries())
    .map(([category, count]) => ({
      category,
      label: ERROR_CATEGORY_LABELS[category],
      count,
      percentage: Math.round((count / total) * 100),
      color: CATEGORY_COLORS[category],
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/**
 * Aggregate distinct bugs by category across saved sessions for the Bar chart.
 */
export function aggregateDistinctBugsByCategory(
  history: BugSession[]
): CategoryChartDatum[] {
  const unique = deduplicateBugSessions(history);
  if (unique.length === 0) return [];
  const counts = new Map<ErrorCategory, number>();
  for (const s of unique) {
    counts.set(s.bugTag, (counts.get(s.bugTag) ?? 0) + 1);
  }
  const total = unique.length;
  return Array.from(counts.entries())
    .map(([category, count]) => ({
      category,
      label: ERROR_CATEGORY_LABELS[category],
      count,
      percentage: Math.round((count / total) * 100),
      color: CATEGORY_COLORS[category],
    }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

export function getPastBugTagsForInsights(history: BugSession[]): ErrorCategory[] {
  return deduplicateBugSessions(history).map((s) => s.bugTag);
}

const PRACTICE_SUGGESTIONS: Record<ErrorCategory, string> = {
  compile_error: 'Practice checking imports, types, and class Main signatures before running tests.',
  time_limit: 'Solve two array/prefix-sum problems converting an O(n^2) loop into O(n log n) or O(n).',
  memory_limit: 'Solve a DP or graph problem reducing 2D table space to a 1D rolling array.',
  out_of_bounds: 'Practice boundary indexing on n=0, n=1, and sliding-window end pointers.',
  overflow: 'Practice spotting products or sums exceeding 32-bit int and promoting intermediates to 64-bit.',
  edge_case: 'Write boundary tests first for minimum size, all-equal, negatives, and extreme bounds.',
  logic_error: 'Trace your loop invariant step by step on a tiny 3-element hand-crafted example.',
  runtime_error: 'Audit base cases, null/None checks, and zero divisors before returning results.',
  uncertain: 'Verify output formatting and print small intermediate states to isolate the discrepancy.',
};

export interface MistakePattern {
  tag: ErrorCategory;
  label: string;
  count: number;
  sessions: BugSession[];
  practiceTask: string;
}

export function getRecurringPatterns(history: BugSession[]): MistakePattern[] {
  const unique = deduplicateBugSessions(history);
  if (unique.length < 3) return [];
  const grouped = new Map<ErrorCategory, BugSession[]>();
  for (const s of unique) {
    const list = grouped.get(s.bugTag) || [];
    list.push(s);
    grouped.set(s.bugTag, list);
  }
  return Array.from(grouped.entries())
    .map(([tag, sessions]) => ({
      tag,
      label: ERROR_CATEGORY_LABELS[tag],
      count: sessions.length,
      sessions,
      practiceTask: PRACTICE_SUGGESTIONS[tag],
    }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 2);
}

export function getInsightsCacheKey(pastBugTags: ErrorCategory[]): string {
  const counts = new Map<ErrorCategory, number>();
  for (const tag of pastBugTags) {
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([tag, count]) => `${tag}:${count}`)
    .join(',');
}

export function loadCachedInsights(
  pastBugTags: ErrorCategory[]
): CoachResponse | null {
  if (pastBugTags.length < 3) return null;
  const key = getInsightsCacheKey(pastBugTags);
  try {
    const raw = localStorage.getItem(INSIGHTS_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Record<string, CoachResponse>;
    return parsed[key] ?? null;
  } catch {
    return null;
  }
}

export function saveCachedInsights(
  pastBugTags: ErrorCategory[],
  response: CoachResponse
): void {
  if (pastBugTags.length < 3) return;
  const key = getInsightsCacheKey(pastBugTags);
  try {
    const raw = localStorage.getItem(INSIGHTS_CACHE_KEY);
    const prev =
      raw && typeof JSON.parse(raw) === 'object' ? (JSON.parse(raw) as Record<string, CoachResponse>) : {};
    const next = { ...prev, [key]: response };
    localStorage.setItem(INSIGHTS_CACHE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}
