import { motion } from 'framer-motion';
import { History, Trash2, ArrowUpRight } from 'lucide-react';
import { ERROR_CATEGORY_LABELS } from '../lib/errorClassifier';
import { type BugSession, getRecurringPatterns } from '../lib/history';

interface PatternsPanelProps {
  history: BugSession[];
  onReopenSession: (session: BugSession) => void;
  onClearHistory: () => void;
}

export function PatternsPanel({
  history,
  onReopenSession,
  onClearHistory,
}: PatternsPanelProps) {
  const patterns = getRecurringPatterns(history);

  return (
    <div className="patterns-shell">
      <div className="results-header">
        <h2>
          <History size={16} style={{ verticalAlign: 'middle', marginRight: 6 }} />
          My Patterns ({history.length} saved {history.length === 1 ? 'session' : 'sessions'})
        </h2>
        {history.length > 0 && (
          <button className="btn btn-secondary" onClick={onClearHistory}>
            <Trash2 size={14} /> Clear History
          </button>
        )}
      </div>

      {history.length < 3 ? (
        <div className="setup-card">
          <div className="card-body">
            <p className="muted" style={{ margin: 0 }}>
              Save or run at least 3 failing sessions to unlock recurring mistake
              patterns and practice suggestions. ({history.length}/3 recorded)
            </p>
          </div>
        </div>
      ) : (
        <div className="patterns-grid">
          {patterns.map((p, idx) => (
            <motion.div
              key={p.tag}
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
                <p style={{ margin: 0, fontSize: '0.88rem' }}>{p.suggestion}</p>
                <div className="pattern-cases">
                  {p.sessions.slice(0, 3).map((s) => (
                    <button
                      key={s.id}
                      className="chip-btn"
                      onClick={() => onReopenSession(s)}
                    >
                      {s.problemTitle}
                      <ArrowUpRight size={12} />
                    </button>
                  ))}
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      )}

      {history.length > 0 && (
        <div className="setup-card">
          <div className="card-header">Recent Saved Cases</div>
          <div className="card-body">
            {history.slice(0, 8).map((s) => (
              <div key={s.id} className="history-row">
                <div>
                  <strong>{s.problemTitle}</strong>{' '}
                  <span className="brand-badge">{ERROR_CATEGORY_LABELS[s.bugTag]}</span>
                </div>
                <button className="chip-btn" onClick={() => onReopenSession(s)}>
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
