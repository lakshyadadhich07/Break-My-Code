import { ERROR_CATEGORY_LABELS, type ErrorCategory } from './errorClassifier';

export type BugTag = ErrorCategory;

export interface BugSession {
  id: string;
  timestamp: number;
  problemTitle: string;
  smallestStdin: string;
  bugTag: ErrorCategory;
  userCode: string;
  refCode: string;
}

const STORAGE_KEY = 'bmc_bug_history_v1';

const VALID_CATEGORIES = new Set<ErrorCategory>(
  Object.keys(ERROR_CATEGORY_LABELS) as ErrorCategory[]
);

function normalizeCategory(raw: unknown): ErrorCategory {
  if (typeof raw === 'string' && VALID_CATEGORIES.has(raw as ErrorCategory)) {
    return raw as ErrorCategory;
  }
  return 'uncertain';
}

export function loadHistory(): BugSession[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((item) => {
      const obj = item as Record<string, unknown>;
      return {
        id: typeof obj.id === 'string' ? obj.id : `sess-${Date.now()}`,
        timestamp: typeof obj.timestamp === 'number' ? obj.timestamp : Date.now(),
        problemTitle:
          typeof obj.problemTitle === 'string' ? obj.problemTitle : 'Saved Problem',
        smallestStdin:
          typeof obj.smallestStdin === 'string' ? obj.smallestStdin : '',
        bugTag: normalizeCategory(obj.bugTag),
        userCode: typeof obj.userCode === 'string' ? obj.userCode : '',
        refCode: typeof obj.refCode === 'string' ? obj.refCode : '',
      };
    });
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

const PRACTICE_SUGGESTIONS: Record<ErrorCategory, string> = {
  compile_error: 'Check syntax, imports, and method signatures carefully before running.',
  time_limit: 'Analyze loop nesting against maximum input bounds and avoid quadratic scans.',
  memory_limit: 'Reduce extra array/matrix allocations and avoid storing unnecessary copies.',
  out_of_bounds: 'Check array indexing on empty, single-element, and last-element cases.',
  overflow: 'Check integer ranges (e.g. 32-bit int vs 64-bit long long) before multiplying or summing.',
  edge_case: 'Verify min-size, all-equal, zero, negative, and extreme-value inputs.',
  logic_error: 'Trace your core algorithm on small ordinary inputs and check off-by-one/invariant logic.',
  runtime_error: 'Check null/None pointers, division by zero, recursion depth, and malformed reads.',
  uncertain: 'Verify output printing, constraints, and run additional test inputs to isolate the cause.',
};

export interface MistakePattern {
  tag: ErrorCategory;
  label: string;
  count: number;
  sessions: BugSession[];
  suggestion: string;
}

export function getRecurringPatterns(history: BugSession[]): MistakePattern[] {
  if (history.length < 3) return [];
  const grouped = new Map<ErrorCategory, BugSession[]>();
  for (const s of history) {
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
      suggestion: PRACTICE_SUGGESTIONS[tag],
    }))
    .sort((a, b) => b.count - a.count);
}
