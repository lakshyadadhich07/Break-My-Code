import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  aggregateDistinctBugsByCategory,
  buildRunCategoryDonutData,
  clearHistory,
  deduplicateBugSessions,
  getPastBugTagsForInsights,
  getRecurringPatterns,
  loadCachedInsights,
  loadHistory,
  saveCachedInsights,
  saveDistinctRunSessions,
  saveSession,
} from '../history.ts';

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v);
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => store.clear(),
  };
}

describe('4D charts, distinct bug counting, and legacy history rules', () => {
  let prevStorage: unknown;

  beforeEach(() => {
    prevStorage = (globalThis as { localStorage?: unknown }).localStorage;
    (globalThis as { localStorage?: unknown }).localStorage = createMemoryStorage();
  });

  afterEach(() => {
    (globalThis as { localStorage?: unknown }).localStorage = prevStorage;
  });

  it('builds run Donut data with labels, counts, percentages, and empty state', () => {
    expect(buildRunCategoryDonutData([])).toEqual([]);

    const donut = buildRunCategoryDonutData([
      'logic_error',
      'edge_case',
      'logic_error',
      'time_limit',
    ]);
    expect(donut).toHaveLength(3);
    expect(donut[0]).toMatchObject({
      category: 'logic_error',
      label: 'Logic error',
      count: 2,
      percentage: 50,
    });
    expect(donut.reduce((sum, d) => sum + d.count, 0)).toBe(4);
  });

  it('saves one session per distinct category found in a run', () => {
    const saved = saveDistinctRunSessions([
      {
        id: 's1',
        timestamp: 100,
        problemTitle: 'Pair Sum',
        smallestStdin: '1\n5',
        bugTag: 'out_of_bounds',
        userCode: 'print(a[1])',
        refCode: 'print(a[0])',
      },
      {
        id: 's2',
        timestamp: 101,
        problemTitle: 'Pair Sum',
        smallestStdin: '2\n1 2',
        bugTag: 'out_of_bounds', // duplicate category in same run
        userCode: 'print(a[1])',
        refCode: 'print(a[0])',
      },
      {
        id: 's3',
        timestamp: 102,
        problemTitle: 'Pair Sum',
        smallestStdin: '200000\n...',
        bugTag: 'time_limit', // distinct second category in same run
        userCode: 'print(a[1])',
        refCode: 'print(a[0])',
      },
    ]);

    expect(saved).toHaveLength(2);
    expect(saved.map((s) => s.bugTag).sort()).toEqual(['out_of_bounds', 'time_limit']);
  });

  it('does not double-count re-running the same bug on the same code', () => {
    saveSession({
      id: 'run1',
      timestamp: 100,
      problemTitle: 'Two Sum',
      smallestStdin: '2\n1 2',
      bugTag: 'logic_error',
      userCode: 'def solve():\n    return 0\n',
      refCode: '',
    });

    // Re-running exact same code (with minor trailing whitespace diff) and same bugTag
    const afterRerun = saveSession({
      id: 'run2',
      timestamp: 200,
      problemTitle: 'Two Sum',
      smallestStdin: '3\n1 2 3',
      bugTag: 'logic_error',
      userCode: 'def solve():   \r\n    return 0',
      refCode: '',
    });

    expect(afterRerun).toHaveLength(1);
    const bar = aggregateDistinctBugsByCategory(afterRerun);
    expect(bar).toHaveLength(1);
    expect(bar[0].count).toBe(1);

    // Different code with the same bug category counts as a second distinct bug
    const afterNewCode = saveSession({
      id: 'run3',
      timestamp: 300,
      problemTitle: 'Subarray Sum',
      smallestStdin: '2\n-1 5',
      bugTag: 'logic_error',
      userCode: 'def solve():\n    return -1',
      refCode: '',
    });

    const bar2 = aggregateDistinctBugsByCategory(afterNewCode);
    expect(bar2[0].count).toBe(2);
  });

  it('loads older saved sessions lacking fingerprints or using legacy category names', () => {
    const legacySessions = [
      {
        id: 'old-1',
        timestamp: 50,
        problemTitle: 'Legacy Boundary',
        smallestStdin: '1\n0',
        bugTag: 'boundary', // legacy pre-4A name
        userCode: 'print(0)',
        refCode: 'print(1)',
      },
      {
        id: 'old-2-dup',
        timestamp: 60,
        problemTitle: 'Legacy Boundary Rerun',
        smallestStdin: '1\n0',
        bugTag: 'edge_case',
        userCode: 'print(0)',
        refCode: 'print(1)',
      },
      {
        id: 'old-3-minimal',
        // Missing optional fields should still hydrate cleanly
        bugTag: 'tle',
        userCode: 'for i in range(n): pass',
      },
    ];
    localStorage.setItem('bmc_bug_history_v1', JSON.stringify(legacySessions));

    const loaded = loadHistory();
    expect(loaded).toHaveLength(3);
    expect(loaded[0].bugTag).toBe('edge_case');
    expect(loaded[0].fingerprint).toBeTruthy();
    expect(loaded[2].bugTag).toBe('time_limit');
    expect(loaded[2].problemTitle).toBe('Saved Problem');

    // Old duplicate (boundary vs edge_case on same userCode) deduplicates cleanly in bar counts
    const unique = deduplicateBugSessions(loaded);
    expect(unique).toHaveLength(2);
  });

  it('extracts pastBugTags, returns top 2 patterns after 3 distinct sessions, and caches insights', () => {
    saveSession({
      id: 'a',
      timestamp: 1,
      problemTitle: 'P1',
      smallestStdin: '1',
      bugTag: 'edge_case',
      userCode: 'c1',
      refCode: '',
    });
    saveSession({
      id: 'b',
      timestamp: 2,
      problemTitle: 'P2',
      smallestStdin: '2',
      bugTag: 'edge_case',
      userCode: 'c2',
      refCode: '',
    });
    expect(getRecurringPatterns(loadHistory())).toEqual([]);

    saveSession({
      id: 'c',
      timestamp: 3,
      problemTitle: 'P3',
      smallestStdin: '3',
      bugTag: 'logic_error',
      userCode: 'c3',
      refCode: '',
    });
    saveSession({
      id: 'd',
      timestamp: 4,
      problemTitle: 'P4',
      smallestStdin: '4',
      bugTag: 'time_limit',
      userCode: 'c4',
      refCode: '',
    });

    const history = loadHistory();
    const tags = getPastBugTagsForInsights(history);
    expect(tags).toHaveLength(4);

    const patterns = getRecurringPatterns(history);
    expect(patterns.length).toBeLessThanOrEqual(2);
    expect(patterns[0].tag).toBe('edge_case');
    expect(patterns[0].count).toBe(2);
    expect(patterns[0].practiceTask).toBeTruthy();

    saveCachedInsights(tags, {
      mode: 'insights',
      message: 'Watch edge cases.',
      time_complexity: '',
      space_complexity: '',
      tle_risk: '',
      lines: [],
      edge_cases: [],
      bug_tag: '',
      confidence: 'high',
      patterns: [
        {
          tag: 'edge_case',
          label: 'Edge case',
          count: 2,
          evidence: 'Missed n=1 twice.',
          practiceTask: 'Test min bounds first.',
        },
      ],
    });
    const hit = loadCachedInsights(tags);
    expect(hit?.patterns?.[0].label).toBe('Edge case');

    clearHistory();
    expect(loadHistory()).toEqual([]);
    expect(loadCachedInsights(tags)).toBeNull();
  });
});
