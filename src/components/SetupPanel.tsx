import { useMemo, useState } from 'react';
import { RefreshCw, Plus, Trash2, Wand2, ArrowRight, Check } from 'lucide-react';
import {
  type ConstraintSchema,
  type InputFieldSchema,
  type ProblemSetup,
  type StringCharset,
  generateInputFromSchema,
  parseConstraintsHeuristic,
} from '../lib/schema';

interface SetupPanelProps {
  problem: ProblemSetup;
  onProblemChange: (next: ProblemSetup) => void;
  schema: ConstraintSchema;
  onSchemaChange: (next: ConstraintSchema) => void;
  seed: number;
  onSeedChange: (next: number) => void;
  onGoToArena: () => void;
}

export function SetupPanel({
  problem,
  onProblemChange,
  schema,
  onSchemaChange,
  seed,
  onSeedChange,
  onGoToArena,
}: SetupPanelProps) {
  const [parseNotice, setParseNotice] = useState<string | null>(null);

  const liveSample = useMemo(
    () => generateInputFromSchema(schema, seed, 'random'),
    [schema, seed]
  );

  const handleParseConstraints = () => {
    const parsed = parseConstraintsHeuristic(problem.constraintsText);
    if (Object.keys(parsed).length === 0) {
      setParseNotice('Could not auto-detect n or a[i] ranges. Adjust the form below.');
      return;
    }
    const updatedFields = schema.fields.map((f) => {
      if (f.type === 'array') {
        return {
          ...f,
          lengthMin: parsed.lengthMin ?? f.lengthMin,
          lengthMax: parsed.lengthMax ?? f.lengthMax,
          valMin: parsed.valMin ?? f.valMin,
          valMax: parsed.valMax ?? f.valMax,
        };
      }
      return f;
    });
    onSchemaChange({ fields: updatedFields });
    setParseNotice('Updated array constraints from text.');
  };

  const addField = (type: InputFieldSchema['type']) => {
    const id = `f-${Date.now()}`;
    let newField: InputFieldSchema;
    if (type === 'int') {
      newField = { id, name: 'k', type: 'int', min: 1, max: 100 };
    } else if (type === 'array') {
      newField = {
        id,
        name: 'nums',
        type: 'array',
        lengthMin: 2,
        lengthMax: 20,
        valMin: -100,
        valMax: 100,
        includeNPrefix: true,
        allowDuplicates: true,
      };
    } else {
      newField = {
        id,
        name: 's',
        type: 'string',
        lengthMin: 1,
        lengthMax: 15,
        charset: 'lowercase',
        includeNPrefix: false,
      };
    }
    onSchemaChange({ fields: [...schema.fields, newField] });
  };

  const updateField = (id: string, patch: Partial<InputFieldSchema>) => {
    onSchemaChange({
      fields: schema.fields.map((f) =>
        f.id === id ? ({ ...f, ...patch } as InputFieldSchema) : f
      ),
    });
  };

  const removeField = (id: string) => {
    onSchemaChange({ fields: schema.fields.filter((f) => f.id !== id) });
  };

  const sampleLines = liveSample ? liveSample.split('\n') : [];

  return (
    <div className="setup-grid">
      <div className="setup-card">
        <div className="card-header">
          <span className="section-pill">1. PROBLEM DETAILS</span>
        </div>
        <div className="card-body">
          <label className="field-label">
            Problem Statement
            <textarea
              rows={4}
              value={problem.statement}
              onChange={(e) => onProblemChange({ ...problem, statement: e.target.value })}
              placeholder="Paste the problem statement..."
            />
          </label>

          <div className="constraints-row">
            <label className="field-label" style={{ flex: 1 }}>
              Constraints
              <textarea
                rows={2}
                value={problem.constraintsText}
                onChange={(e) => {
                  setParseNotice(null);
                  onProblemChange({ ...problem, constraintsText: e.target.value });
                }}
                placeholder="e.g. 2 <= n <= 10^5, -10^9 <= a[i] <= 10^9"
              />
            </label>
            <button
              type="button"
              className="btn btn-purple"
              onClick={handleParseConstraints}
              title="Extract ranges from constraints text"
            >
              <Wand2 size={15} />
              Parse
            </button>
          </div>
          {parseNotice && <div className="hint-text">{parseNotice}</div>}

          <div className="two-col">
            <label className="field-label">
              Sample Input
              <textarea
                rows={3}
                value={problem.sampleInput}
                onChange={(e) => onProblemChange({ ...problem, sampleInput: e.target.value })}
              />
            </label>
            <label className="field-label">
              Sample Output
              <textarea
                rows={3}
                value={problem.sampleOutput}
                onChange={(e) => onProblemChange({ ...problem, sampleOutput: e.target.value })}
              />
            </label>
          </div>

          <label className="field-label" style={{ maxWidth: 200 }}>
            Time Limit (seconds)
            <input
              type="number"
              min={0.5}
              max={10}
              step={0.5}
              value={problem.timeLimitSec}
              onChange={(e) =>
                onProblemChange({ ...problem, timeLimitSec: Number(e.target.value) || 2 })
              }
            />
          </label>
        </div>
      </div>

      <div className="setup-card">
        <div className="card-header">
          <span className="section-pill">2. INPUT SCHEMA &amp; LIVE GENERATOR</span>
          <div className="chip-group">
            <button type="button" className="chip-btn" onClick={() => addField('int')}>
              <Plus size={13} /> Int
            </button>
            <button
              type="button"
              className="chip-btn chip-btn-purple"
              onClick={() => addField('array')}
            >
              <Plus size={13} /> Array
            </button>
            <button type="button" className="chip-btn" onClick={() => addField('string')}>
              <Plus size={13} /> String
            </button>
          </div>
        </div>

        <div className="card-body">
          {schema.fields.length === 0 && (
            <div className="muted">No input fields yet. Add an Int, Array, or String above.</div>
          )}

          {schema.fields.map((field) => (
            <div key={field.id} className="schema-field-box">
              <div className="schema-field-top">
                <span className="field-type-badge">{field.type.toUpperCase()}</span>
                <input
                  className="field-name-input"
                  value={field.name}
                  onChange={(e) => updateField(field.id, { name: e.target.value })}
                  aria-label="Field name"
                />
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => removeField(field.id)}
                  title="Remove field"
                >
                  <Trash2 size={14} />
                </button>
              </div>

              {field.type === 'int' && (
                <div className="two-col">
                  <label className="field-label">
                    Min
                    <input
                      type="number"
                      value={field.min}
                      onChange={(e) => updateField(field.id, { min: Number(e.target.value) })}
                    />
                  </label>
                  <label className="field-label">
                    Max
                    <input
                      type="number"
                      value={field.max}
                      onChange={(e) => updateField(field.id, { max: Number(e.target.value) })}
                    />
                  </label>
                </div>
              )}

              {field.type === 'array' && (
                <div className="schema-controls">
                  <div className="two-col">
                    <label className="field-label">
                      Length Min ({field.lengthMin})
                      <input
                        type="range"
                        min={0}
                        max={50}
                        value={field.lengthMin}
                        onChange={(e) =>
                          updateField(field.id, { lengthMin: Number(e.target.value) })
                        }
                      />
                    </label>
                    <label className="field-label">
                      Length Max ({field.lengthMax})
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        value={field.lengthMax}
                        onChange={(e) =>
                          updateField(field.id, { lengthMax: Number(e.target.value) || 1 })
                        }
                      />
                    </label>
                  </div>
                  <div className="two-col">
                    <label className="field-label">
                      Value Min
                      <input
                        type="number"
                        value={field.valMin}
                        onChange={(e) => updateField(field.id, { valMin: Number(e.target.value) })}
                      />
                    </label>
                    <label className="field-label">
                      Value Max
                      <input
                        type="number"
                        value={field.valMax}
                        onChange={(e) => updateField(field.id, { valMax: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <div className="chip-group">
                    <button
                      type="button"
                      className={`chip-toggle ${field.includeNPrefix ? 'active' : ''}`}
                      onClick={() =>
                        updateField(field.id, { includeNPrefix: !field.includeNPrefix })
                      }
                    >
                      {field.includeNPrefix && <Check size={14} />}
                      Print n first
                    </button>
                    <button
                      type="button"
                      className={`chip-toggle ${field.allowDuplicates ? 'active' : ''}`}
                      onClick={() =>
                        updateField(field.id, { allowDuplicates: !field.allowDuplicates })
                      }
                    >
                      {field.allowDuplicates && <Check size={14} />}
                      Allow duplicates
                    </button>
                  </div>
                </div>
              )}

              {field.type === 'string' && (
                <div className="schema-controls">
                  <div className="two-col">
                    <label className="field-label">
                      Length Min
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={field.lengthMin}
                        onChange={(e) =>
                          updateField(field.id, { lengthMin: Number(e.target.value) || 0 })
                        }
                      />
                    </label>
                    <label className="field-label">
                      Length Max
                      <input
                        type="number"
                        min={1}
                        max={100000}
                        value={field.lengthMax}
                        onChange={(e) =>
                          updateField(field.id, { lengthMax: Number(e.target.value) || 1 })
                        }
                      />
                    </label>
                  </div>
                  <div className="two-col">
                    <label className="field-label">
                      Charset
                      <select
                        value={field.charset}
                        onChange={(e) =>
                          updateField(field.id, { charset: e.target.value as StringCharset })
                        }
                      >
                        <option value="lowercase">a-z</option>
                        <option value="uppercase">A-Z</option>
                        <option value="alphanumeric">a-z A-Z 0-9</option>
                        <option value="digits">0-9</option>
                        <option value="binary">0 / 1</option>
                      </select>
                    </label>
                    <div className="chip-group" style={{ alignItems: 'flex-end' }}>
                      <button
                        type="button"
                        className={`chip-toggle ${field.includeNPrefix ? 'active' : ''}`}
                        onClick={() =>
                          updateField(field.id, { includeNPrefix: !field.includeNPrefix })
                        }
                      >
                        {field.includeNPrefix && <Check size={14} />}
                        Print n first
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          ))}

          <div className="live-preview-box">
            <div className="live-preview-header">
              <span>Live Sample Input (seed: {seed})</span>
              <button
                type="button"
                className="chip-btn"
                onClick={() => onSeedChange(Math.floor(Math.random() * 100000) + 1)}
              >
                <RefreshCw size={13} /> Regenerate
              </button>
            </div>
            <div className="token-chips-wrap">
              {sampleLines.length === 0 ? (
                <span className="muted">(empty)</span>
              ) : (
                sampleLines.map((line, lineIdx) => {
                  const tokens = line.trim().split(/\s+/).filter(Boolean);
                  if (tokens.length <= 1) {
                    return (
                      <div key={lineIdx} className="token-row mono" style={{ fontWeight: 700 }}>
                        {line}
                      </div>
                    );
                  }
                  return (
                    <div key={lineIdx} className="token-row">
                      {tokens.map((tok, tIdx) => (
                        <span key={tIdx} className={`num-chip chip-c${tIdx % 5}`}>
                          {tok}
                        </span>
                      ))}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <button type="button" className="btn btn-primary btn-lg" onClick={onGoToArena}>
            Go to Arena
            <ArrowRight size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}
