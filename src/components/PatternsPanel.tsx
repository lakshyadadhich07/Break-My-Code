import { useEffect, useMemo, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  LabelList,
} from 'recharts';
import {
  History,
  Trash2,
  ArrowUpRight,
  PieChart as PieIcon,
  BarChart3,
  Sparkles,
  Loader2,
  AlertTriangle,
} from 'lucide-react';
import { type CoachResponse, requestCoach } from '../lib/aiCoach';
import { ERROR_CATEGORY_LABELS, type ErrorCategory } from '../lib/errorClassifier';
import {
  type BugSession,
  aggregateDistinctBugsByCategory,
  buildRunCategoryDonutData,
  deduplicateBugSessions,
  getInsightsCacheKey,
  getPastBugTagsForInsights,
  getRecurringPatterns,
  loadCachedInsights,
  normalizeCategory,
  saveCachedInsights,
} from '../lib/history';

interface PatternsPanelProps {
  runFailingCategories: ErrorCategory[];
  history: BugSession[];
  onReopenSession: (session: BugSession) => void;
  onClearHistory: () => void;
}

export function PatternsPanel({
  runFailingCategories,
  history,
  onReopenSession,
  onClearHistory,
}: PatternsPanelProps) {
  const donutData = useMemo(
    () => buildRunCategoryDonutData(runFailingCategories),
    [runFailingCategories]
  );

  const distinctHistory = useMemo(
    () => deduplicateBugSessions(history),
    [history]
  );

  const barData = useMemo(
    () => aggregateDistinctBugsByCategory(distinctHistory),
    [distinctHistory]
  );

  const pastBugTags = useMemo(
    () => getPastBugTagsForInsights(distinctHistory),
    [distinctHistory]
  );

  const cacheKey = useMemo(
    () => getInsightsCacheKey(pastBugTags),
    [pastBugTags]
  );

  const cachedResponse = useMemo(
    () => loadCachedInsights(pastBugTags),
    [pastBugTags]
  );

  const [fetchedInsights, setFetchedInsights] = useState<{
    key: string;
    response: CoachResponse | null;
    error: string | null;
  } | null>(null);
  const [insightsLoading, setInsightsLoading] = useState(false);
  const inFlightKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (pastBugTags.length < 3 || cachedResponse) return;
    if (fetchedInsights?.key === cacheKey) return;
    if (inFlightKeyRef.current === cacheKey) return;

    const controller = new AbortController();
    inFlightKeyRef.current = cacheKey;

    const loadTimer = setTimeout(() => {
      if (!controller.signal.aborted) {
        setInsightsLoading(true);
      }
    }, 0);

    requestCoach(
      {
        mode: 'insights',
        problemStatement: 'Cross-session recurring bug insights',
        constraints: '',
        timeLimitSec: 1,
        studentCode: '',
        pastBugTags,
      },
      controller.signal
    )
      .then((res) => {
        if (controller.signal.aborted) return;
        saveCachedInsights(pastBugTags, res);
        setFetchedInsights({ key: cacheKey, response: res, error: null });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setFetchedInsights({
          key: cacheKey,
          response: null,
          error:
            err instanceof Error ? err.message : 'Could not load AI insights.',
        });
      })
      .finally(() => {
        clearTimeout(loadTimer);
        if (inFlightKeyRef.current === cacheKey) {
          inFlightKeyRef.current = null;
        }
        if (!controller.signal.aborted) {
          setInsightsLoading(false);
        }
      });

    return () => {
      clearTimeout(loadTimer);
      controller.abort();
      if (inFlightKeyRef.current === cacheKey) {
        inFlightKeyRef.current = null;
      }
    };
  }, [pastBugTags, cacheKey, cachedResponse, fetchedInsights?.key]);

  const activeInsights =
    cachedResponse ??
    (fetchedInsights?.key === cacheKey ? fetchedInsights.response : null);
  const insightsError =
    fetchedInsights?.key === cacheKey ? fetchedInsights.error : null;

  const localFallbackPatterns = useMemo(
    () => getRecurringPatterns(distinctHistory).slice(0, 2),
    [distinctHistory]
  );

  const displayedPatterns = useMemo(() => {
    if (distinctHistory.length < 3) return [];

    const trueCounts = new Map<ErrorCategory, number>();
    const sessionsByTag = new Map<ErrorCategory, BugSession[]>();
    for (const s of distinctHistory) {
      trueCounts.set(s.bugTag, (trueCounts.get(s.bugTag) ?? 0) + 1);
      const list = sessionsByTag.get(s.bugTag) ?? [];
      list.push(s);
      sessionsByTag.set(s.bugTag, list);
    }

    if (activeInsights?.patterns && activeInsights.patterns.length > 0) {
      return activeInsights.patterns.slice(0, 2).map((p, idx) => {
        const mappedCat = normalizeCategory(p.tag || p.label);
        const realCount = trueCounts.get(mappedCat) || p.count;
        const label =
          p.label.trim() ||
          ERROR_CATEGORY_LABELS[mappedCat] ||
          `Pattern #${idx + 1}`;
        return {
          key: `${mappedCat}-${idx}`,
          tag: mappedCat,
          label,
          count: realCount,
          evidence:
            p.evidence.trim() ||
            `Observed across ${realCount} distinct failing submission${realCount === 1 ? '' : 's'}.`,
          practiceTask:
            p.practiceTask.trim() ||
            localFallbackPatterns.find((lp) => lp.tag === mappedCat)
              ?.practiceTask ||
            localFallbackPatterns[0]?.practiceTask ||
            'Write small boundary tests before submitting your next solution.',
          sessions: sessionsByTag.get(mappedCat) ?? [],
        };
      });
    }

    return localFallbackPatterns.slice(0, 2).map((lp) => ({
      key: lp.tag,
      tag: lp.tag,
      label: lp.label,
      count: lp.count,
      evidence:
        activeInsights?.message?.trim() ||
        `Occurred in ${lp.count} of ${distinctHistory.length} distinct failing sessions.`,
      practiceTask: lp.practiceTask,
      sessions: lp.sessions,
    }));
  }, [distinctHistory, activeInsights, localFallbackPatterns]);

  return (
    <div className="patterns-shell">
      <div className="charts-grid">
        {/* Donut Chart: Failing tests in this run by error category */}
        <section className="setup-card" aria-label="Failing tests in this run">
          <div className="card-header">
            <span className="section-pill">
              <PieIcon size={14} />
              THIS RUN BY CATEGORY
            </span>
            <span className="detect-pill">
              {runFailingCategories.length}{' '}
              {runFailingCategories.length === 1 ? 'failure' : 'failures'}
            </span>
          </div>
          <div className="card-body">
            {donutData.length === 0 ? (
              <div className="chart-empty-state">
                <strong>No failures in this run</strong>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.84rem' }}>
                  No failing student tests occurred in this run (skipped checks and service errors are excluded).
                </p>
              </div>
            ) : (
              <div className="donut-layout">
                <div className="donut-canvas-wrap">
                  <ResponsiveContainer width="100%" height={200}>
                    <PieChart>
                      <Pie
                        data={donutData}
                        dataKey="count"
                        nameKey="label"
                        cx="50%"
                        cy="50%"
                        innerRadius={44}
                        outerRadius={74}
                        paddingAngle={3}
                        stroke="#171717"
                        strokeWidth={2}
                        label={({ value }) => `${value}`}
                        labelLine={false}
                      >
                        {donutData.map((entry) => (
                          <Cell key={entry.category} fill={entry.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(val: unknown, name: unknown) => [
                          `${val} failing test(s)`,
                          String(name),
                        ]}
                        contentStyle={{
                          background: '#ffffff',
                          border: '2px solid #171717',
                          borderRadius: 10,
                          boxShadow: '3px 3px 0px #171717',
                        }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                </div>

                <ul className="chart-legend-list" aria-label="Run failure counts">
                  {donutData.map((d) => (
                    <li key={d.category} className="chart-legend-item">
                      <span
                        className="legend-swatch"
                        style={{ backgroundColor: d.color }}
                        aria-hidden="true"
                      />
                      <span className="legend-label">{d.label}</span>
                      <span className="detect-pill">
                        {d.count} ({d.percentage}%)
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>

        {/* Bar Chart: Distinct bugs by category across saved sessions */}
        <section className="setup-card" aria-label="Distinct bugs across saved sessions">
          <div className="card-header">
            <span className="section-pill">
              <BarChart3 size={14} />
              SAVED BUGS BY CATEGORY
            </span>
            <span className="detect-pill">
              {distinctHistory.length} distinct{' '}
              {distinctHistory.length === 1 ? 'bug' : 'bugs'}
            </span>
          </div>
          <div className="card-body">
            {barData.length === 0 ? (
              <div className="chart-empty-state">
                <strong>No history yet</strong>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: '0.84rem' }}>
                  Run buggy code to start tracking distinct bug categories across sessions.
                </p>
              </div>
            ) : (
              <>
                <div style={{ width: '100%', height: 210 }}>
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={barData}
                      margin={{ top: 20, right: 12, left: -12, bottom: 8 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" stroke="#d4d4d8" />
                      <XAxis dataKey="label" stroke="#171717" fontSize={11} />
                      <YAxis
                        stroke="#171717"
                        fontSize={12}
                        allowDecimals={false}
                      />
                      <Tooltip
                        formatter={(val: unknown) => [
                          `${val} distinct bug(s)`,
                          'Saved bugs',
                        ]}
                        contentStyle={{
                          background: '#ffffff',
                          border: '2px solid #171717',
                          borderRadius: 10,
                          boxShadow: '3px 3px 0px #171717',
                        }}
                      />
                      <Bar
                        dataKey="count"
                        stroke="#171717"
                        strokeWidth={2}
                        radius={[6, 6, 0, 0]}
                      >
                        {barData.map((entry) => (
                          <Cell key={entry.category} fill={entry.color} />
                        ))}
                        <LabelList
                          dataKey="count"
                          position="top"
                          style={{
                            fill: '#171717',
                            fontWeight: 800,
                            fontSize: 12,
                          }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>

                <ul className="chart-legend-list" aria-label="Distinct bug counts">
                  {barData.map((d) => (
                    <li key={d.category} className="chart-legend-item">
                      <span
                        className="legend-swatch"
                        style={{ backgroundColor: d.color }}
                        aria-hidden="true"
                      />
                      <span className="legend-label">{d.label}</span>
                      <span className="detect-pill">
                        {d.count} {d.count === 1 ? 'bug' : 'bugs'}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </section>
      </div>

      <div className="results-header">
        <h2>
          <Sparkles size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
          Mistake Insights ({distinctHistory.length} distinct{' '}
          {distinctHistory.length === 1 ? 'session' : 'sessions'})
        </h2>
        {history.length > 0 && (
          <button type="button" className="btn btn-secondary" onClick={onClearHistory}>
            <Trash2 size={14} /> Clear History
          </button>
        )}
      </div>

      {distinctHistory.length < 3 ? (
        <div className="setup-card">
          <div className="card-body">
            <p className="muted" style={{ margin: 0 }}>
              Record at least 3 distinct failing sessions to unlock AI mistake
              patterns and practice tasks. ({distinctHistory.length}/3 recorded)
            </p>
          </div>
        </div>
      ) : (
        <>
          {insightsLoading && (
            <div className="loading-box">
              <Loader2 size={15} className="spin" />
              <span>Identifying recurring mistake patterns…</span>
            </div>
          )}

          {insightsError && (
            <div className="banner-warning" role="status">
              <AlertTriangle size={15} />
              <span>
                AI insights unavailable ({insightsError}). Showing category counts from saved sessions.
              </span>
            </div>
          )}

          <div className="patterns-grid">
            {displayedPatterns.map((p, idx) => (
              <motion.div
                key={p.key}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ delay: idx * 0.05 }}
                className="setup-card"
              >
                <div className="card-header">
                  <span>{p.label}</span>
                  <span className="brand-badge">{p.count}×</span>
                </div>
                <div className="card-body">
                  <p style={{ margin: 0, fontSize: '0.88rem' }}>{p.evidence}</p>
                  <div className="practice-task-box">
                    <strong>Practice task:</strong> {p.practiceTask}
                  </div>
                  {p.sessions.length > 0 && (
                    <div className="pattern-cases">
                      {p.sessions.slice(0, 3).map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          className="chip-btn"
                          onClick={() => onReopenSession(s)}
                        >
                          {s.problemTitle}
                          <ArrowUpRight size={12} />
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </motion.div>
            ))}
          </div>
        </>
      )}

      {distinctHistory.length > 0 && (
        <div className="setup-card">
          <div className="card-header">
            <span>
              <History size={14} style={{ verticalAlign: 'middle', marginRight: 6 }} />
              Recent Saved Bugs
            </span>
            <span className="detect-pill">Showing up to 8</span>
          </div>
          <div className="card-body">
            {distinctHistory.slice(0, 8).map((s) => (
              <div key={s.id} className="history-row">
                <div>
                  <strong>{s.problemTitle}</strong>{' '}
                  <span className="brand-badge">{ERROR_CATEGORY_LABELS[s.bugTag]}</span>
                </div>
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => onReopenSession(s)}
                >
                  Reopen <ArrowUpRight size={12} />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
