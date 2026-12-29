import Editor from '@monaco-editor/react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  FileText,
  Info,
  Loader2,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  LANGUAGE_OPTIONS,
  type ProblemInputState,
  type ReferenceMode,
  type SupportedLanguage,
  getLanguageLabel,
  getMonacoLanguage,
  getStarterCode,
} from '../lib/types';

interface AddCodeScreenProps {
  input: ProblemInputState;
  onChange: (next: ProblemInputState) => void;
  isExtracting: boolean;
  extractError: string | null;
  validationError: string | null;
  onExtractQuestion: () => Promise<boolean>;
  onStartBreakIt: () => void;
  onTryBuggyExample: () => void;
}

function isStarterOrEmpty(code: string, role: 'student' | 'correct'): boolean {
  const trimmed = code.trim();
  if (!trimmed) return true;
  return LANGUAGE_OPTIONS.some(
    (opt) => getStarterCode(opt.id, role).trim() === trimmed
  );
}

export function AddCodeScreen({
  input,
  onChange,
  isExtracting,
  extractError,
  validationError,
  onExtractQuestion,
  onStartBreakIt,
  onTryBuggyExample,
}: AddCodeScreenProps) {
  const handleStudentLangChange = (lang: SupportedLanguage) => {
    const nextCode = isStarterOrEmpty(input.studentCode, 'student')
      ? getStarterCode(lang, 'student')
      : input.studentCode;
    onChange({
      ...input,
      studentLang: lang,
      studentCode: nextCode,
    });
  };

  const handleCorrectLangChange = (lang: SupportedLanguage) => {
    const nextCode = isStarterOrEmpty(input.correctCode, 'correct')
      ? getStarterCode(lang, 'correct')
      : input.correctCode;
    onChange({
      ...input,
      correctLang: lang,
      correctCode: nextCode,
    });
  };

  const handleModeChange = (mode: ReferenceMode) => {
    onChange({
      ...input,
      mode,
    });
  };

  return (
    <div className="add-code-layout">
      <div className="add-code-intro">
        <div>
          <h1 className="page-title">Add your code and problem rules</h1>
          <p className="field-help">
            Paste your solution below, tell us how to check answers, and we will hunt for a small input that breaks it.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-coral"
          onClick={onTryBuggyExample}
        >
          <Zap size={15} />
          Try a buggy example
        </button>
      </div>

      <div className="setup-grid">
        {/* Left column: Student code + language */}
        <section className="setup-card" aria-labelledby="your-code-heading">
          <div className="card-header">
            <span id="your-code-heading" className="section-pill">
              <Code2 size={14} />
              YOUR CODE
            </span>
            <label className="inline-select-label" htmlFor="student-language">
              Language
              <select
                id="student-language"
                value={input.studentLang}
                onChange={(e) =>
                  handleStudentLangChange(e.target.value as SupportedLanguage)
                }
              >
                {LANGUAGE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="card-body">
            <div className="editor-frame">
              <Editor
                height="340px"
                language={getMonacoLanguage(input.studentLang)}
                theme="vs-dark"
                value={input.studentCode}
                onChange={(val) => onChange({ ...input, studentCode: val ?? '' })}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                }}
              />
            </div>
            <p className="field-help">
              Paste the {getLanguageLabel(input.studentLang)} solution you want to test. It should read from standard input.
            </p>
          </div>
        </section>

        {/* Right column: Mode toggle + mode-specific fields */}
        <section className="setup-card" aria-labelledby="check-mode-heading">
          <div className="card-header">
            <span id="check-mode-heading" className="section-pill">
              <FileText size={14} />
              HOW TO CHECK OUTPUTS
            </span>
          </div>

          <div className="card-body">
            <div
              className="mode-toggle-group"
              role="radiogroup"
              aria-label="Choose what you have"
            >
              <button
                type="button"
                role="radio"
                aria-checked={input.mode === 'correct_code'}
                className={`mode-toggle-btn ${
                  input.mode === 'correct_code' ? 'active' : ''
                }`}
                onClick={() => handleModeChange('correct_code')}
              >
                I have correct code
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={input.mode === 'full_question'}
                className={`mode-toggle-btn ${
                  input.mode === 'full_question' ? 'active' : ''
                }`}
                onClick={() => handleModeChange('full_question')}
              >
                I have the full question
              </button>
            </div>
            <p className="field-help">
              {input.mode === 'correct_code'
                ? 'Compare your program against a working (even slower) solution.'
                : 'Paste the full problem and we will extract the rules for you to confirm.'}
            </p>

            {input.mode === 'correct_code' ? (
              <div className="mode-fields">
                <div className="subcard-header-row">
                  <label className="field-label-inline" htmlFor="correct-language">
                    Working code ({getLanguageLabel(input.correctLang)})
                  </label>
                  <select
                    id="correct-language"
                    className="compact-select"
                    value={input.correctLang}
                    onChange={(e) =>
                      handleCorrectLangChange(e.target.value as SupportedLanguage)
                    }
                  >
                    {LANGUAGE_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="editor-frame">
                  <Editor
                    height="210px"
                    language={getMonacoLanguage(input.correctLang)}
                    theme="vs-dark"
                    value={input.correctCode}
                    onChange={(val) =>
                      onChange({ ...input, correctCode: val ?? '' })
                    }
                    options={{
                      minimap: { enabled: false },
                      fontSize: 13,
                      scrollBeyondLastLine: false,
                      automaticLayout: true,
                    }}
                  />
                </div>
                <p className="field-help">
                  Paste a trusted solution. If it crashes or times out, we report it as a working-solution issue, not your bug.
                </p>

                <div className="field-group">
                  <label className="field-label" htmlFor="input-format-constraints">
                    Input format and constraints
                  </label>
                  <textarea
                    id="input-format-constraints"
                    rows={3}
                    aria-describedby="input-format-help"
                    value={input.inputFormatAndConstraints}
                    onChange={(e) =>
                      onChange({
                        ...input,
                        inputFormatAndConstraints: e.target.value,
                      })
                    }
                    placeholder="Example: Line 1 has n (1 <= n <= 2*10^5). Line 2 has n integers a[i] (-10^4 <= a[i] <= 10^4)."
                  />
                  <p id="input-format-help" className="field-help">
                    Describe the input layout and valid number bounds.
                  </p>
                </div>

                <div className="field-group">
                  <label className="field-label" htmlFor="output-format">
                    Output format
                  </label>
                  <textarea
                    id="output-format"
                    rows={2}
                    aria-describedby="output-format-help"
                    value={input.outputFormat}
                    onChange={(e) =>
                      onChange({ ...input, outputFormat: e.target.value })
                    }
                    placeholder="Example: Print a single integer, the maximum sum of two distinct elements."
                  />
                  <p id="output-format-help" className="field-help">
                    Describe what each answer should look like.
                  </p>
                </div>

                <div className="field-group time-limit-group">
                  <label className="field-label" htmlFor="time-limit-sec">
                    Time limit (seconds)
                  </label>
                  <input
                    id="time-limit-sec"
                    type="number"
                    min={0.25}
                    max={30}
                    step={0.25}
                    aria-describedby="time-limit-help"
                    value={input.timeLimitSec}
                    onChange={(e) => {
                      const parsed = Number(e.target.value);
                      onChange({
                        ...input,
                        timeLimitSec:
                          Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
                      });
                    }}
                  />
                  <p id="time-limit-help" className="field-help">
                    Maximum time per test input. Defaults to 1 second.
                  </p>
                </div>
              </div>
            ) : (
              <div className="mode-fields">
                <div className="field-group">
                  <label className="field-label" htmlFor="full-question-box">
                    Full question
                  </label>
                  <textarea
                    id="full-question-box"
                    rows={7}
                    aria-describedby="full-question-help"
                    value={input.questionText}
                    onChange={(e) =>
                      onChange({
                        ...input,
                        questionText: e.target.value,
                        questionConfirmed: false,
                      })
                    }
                    placeholder="Example: Given an array of n integers (1 <= n <= 2*10^5, -10^4 <= a[i] <= 10^4), find the maximum sum of two elements at distinct indices. Input: Line 1 has n, Line 2 has a[1..n]. Output: Print one integer."
                  />
                  <p id="full-question-help" className="field-help">
                    Paste the complete problem statement, constraints, and any examples.
                  </p>
                </div>

                <div className="extract-action-row">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={isExtracting || !input.questionText.trim()}
                    onClick={() => {
                      void onExtractQuestion();
                    }}
                  >
                    {isExtracting ? (
                      <>
                        <Loader2 size={15} className="spin" />
                        Extracting rules…
                      </>
                    ) : (
                      <>
                        <Sparkles size={15} />
                        {input.questionExtracted
                          ? 'Re-extract rules'
                          : 'Extract input, output & time limit'}
                      </>
                    )}
                  </button>
                </div>

                {extractError && (
                  <div className="banner-error" role="alert">
                    <AlertTriangle size={16} />
                    <span>{extractError}</span>
                  </div>
                )}

                {input.questionExtracted && (
                  <div className="confirmation-box" aria-live="polite">
                    <div className="confirmation-header">
                      <span>Confirm extracted problem rules</span>
                      {input.questionConfirmed && (
                        <span className="status-pill status-ready">
                          <CheckCircle2 size={13} /> Confirmed
                        </span>
                      )}
                    </div>

                    {input.ambiguities.length > 0 && (
                      <div className="banner-warning" role="alert">
                        <AlertTriangle size={15} />
                        <div>
                          <strong>Clarify unclear constraints:</strong>
                          <ul className="ambiguity-list">
                            {input.ambiguities.map((item, idx) => (
                              <li key={idx}>{item}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    )}

                    <div className="field-group">
                      <label className="field-label" htmlFor="confirm-input-format">
                        Input format and constraints
                      </label>
                      <textarea
                        id="confirm-input-format"
                        rows={3}
                        value={input.inputFormatAndConstraints}
                        onChange={(e) =>
                          onChange({
                            ...input,
                            inputFormatAndConstraints: e.target.value,
                            questionConfirmed: true,
                          })
                        }
                      />
                      <p className="field-help">
                        Check or edit the extracted input layout and numeric bounds.
                      </p>
                    </div>

                    <div className="field-group">
                      <label className="field-label" htmlFor="confirm-output-format">
                        Output format
                      </label>
                      <textarea
                        id="confirm-output-format"
                        rows={2}
                        value={input.outputFormat}
                        onChange={(e) =>
                          onChange({
                            ...input,
                            outputFormat: e.target.value,
                            questionConfirmed: true,
                          })
                        }
                      />
                      <p className="field-help">
                        Check or edit what a valid program output looks like.
                      </p>
                    </div>

                    <div className="field-group time-limit-group">
                      <label className="field-label" htmlFor="confirm-time-limit">
                        Time limit (seconds)
                      </label>
                      <input
                        id="confirm-time-limit"
                        type="number"
                        min={0.25}
                        max={30}
                        step={0.25}
                        value={input.timeLimitSec}
                        onChange={(e) => {
                          const parsed = Number(e.target.value);
                          onChange({
                            ...input,
                            timeLimitSec:
                              Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
                            questionConfirmed: true,
                          });
                        }}
                      />
                      <p className="field-help">
                        Defaults to 1 second if the question did not specify one.
                      </p>
                    </div>

                    {!input.questionConfirmed && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() =>
                          onChange({ ...input, questionConfirmed: true })
                        }
                      >
                        <CheckCircle2 size={15} />
                        Confirm these rules look right
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </section>
      </div>

      {validationError && (
        <div className="banner-error" role="alert">
          <AlertTriangle size={16} />
          <span>{validationError}</span>
        </div>
      )}

      <div className="add-code-footer">
        <p className="disclosure-note">
          <Info size={15} />
          <span>
            Privacy notice: Your code and problem details are sent to Google Gemini (AI analysis) and an execution service to run tests.
          </span>
        </p>

        <button
          type="button"
          className="btn btn-primary btn-lg"
          disabled={isExtracting}
          onClick={onStartBreakIt}
        >
          {isExtracting ? (
            <>
              <Loader2 size={18} className="spin" />
              Reading question…
            </>
          ) : (
            <>
              <Zap size={18} />
              Break my code
            </>
          )}
        </button>
      </div>
    </div>
  );
}
