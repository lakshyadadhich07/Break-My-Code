import Editor from '@monaco-editor/react';
import {
  AlertTriangle,
  CheckCircle2,
  Code2,
  FileText,
  Info,
  Loader2,
  Plus,
  Sparkles,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  type CodeStyle,
  type MethodSignature,
  collectUnsupportedTypes,
  detectCodeStyle,
  extractMethodSignature,
} from '../lib/codeStyle';
import {
  canConfirmQuestionRules,
  updateConfirmedQuestionField,
} from '../lib/questionExtractor';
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
  onInvalidatePlan: () => void;
  isExtracting: boolean;
  isPlanning: boolean;
  extractError: string | null;
  validationError: string | null;
  onExtractQuestion: () => Promise<boolean>;
  onStartBreakIt: () => void;
  onTryBuggyExample: (variant?: 'python' | 'java' | 'leetcode') => void;
}

const TYPE_CHOICES = [
  'int',
  'float',
  'bool',
  'str',
  'list[int]',
  'list[float]',
  'list[bool]',
  'list[str]',
  'list[list[int]]',
  'list[list[str]]',
  'ListNode',
  'TreeNode',
  'void',
];

function isStarterOrEmpty(code: string, role: 'student' | 'correct'): boolean {
  const trimmed = code.trim();
  if (!trimmed) return true;
  return LANGUAGE_OPTIONS.some(
    (opt) =>
      getStarterCode(opt.id, role, 'codeforces').trim() === trimmed ||
      getStarterCode(opt.id, role, 'leetcode').trim() === trimmed
  );
}

function deriveActiveSignature(
  next: ProblemInputState
): { sig: MethodSignature | null; confirmed: boolean } {
  const sourceCode =
    next.studentStyle === 'leetcode'
      ? next.studentCode
      : next.mode === 'correct_code' && next.correctStyle === 'leetcode'
        ? next.correctCode
        : '';
  const sourceLang =
    next.studentStyle === 'leetcode' ? next.studentLang : next.correctLang;

  if (!sourceCode) return { sig: null, confirmed: false };
  const extracted = extractMethodSignature(
    sourceCode,
    sourceLang,
    next.outputFormat
  );
  return { sig: extracted, confirmed: false };
}

export function AddCodeScreen({
  input,
  onChange,
  onInvalidatePlan,
  isExtracting,
  isPlanning,
  extractError,
  validationError,
  onExtractQuestion,
  onStartBreakIt,
  onTryBuggyExample,
}: AddCodeScreenProps) {
  const anyLeetCode =
    input.studentStyle === 'leetcode' ||
    (input.mode === 'correct_code' && input.correctStyle === 'leetcode');

  const handleStudentLangChange = (lang: SupportedLanguage) => {
    const nextCode = isStarterOrEmpty(input.studentCode, 'student')
      ? getStarterCode(lang, 'student', input.studentStyle)
      : input.studentCode;
    const nextStyle = input.studentStyleManual
      ? input.studentStyle
      : detectCodeStyle(nextCode, lang);
    const updated: ProblemInputState = {
      ...input,
      studentLang: lang,
      studentCode: nextCode,
      studentStyle: nextStyle,
      demoTestPlan: null,
    };
    if (nextStyle !== input.studentStyle) onInvalidatePlan();
    const { sig, confirmed } = deriveActiveSignature(updated);
    onChange({ ...updated, methodSignature: sig, signatureConfirmed: confirmed });
  };

  const handleStudentCodeChange = (code: string) => {
    const nextStyle = input.studentStyleManual
      ? input.studentStyle
      : detectCodeStyle(code, input.studentLang);
    const updated: ProblemInputState = {
      ...input,
      studentCode: code,
      studentStyle: nextStyle,
      demoTestPlan: null,
    };
    if (nextStyle !== input.studentStyle) onInvalidatePlan();
    const { sig, confirmed } = deriveActiveSignature(updated);
    onChange({ ...updated, methodSignature: sig, signatureConfirmed: confirmed });
  };

  const handleStudentStyleToggle = (style: CodeStyle) => {
    if (style !== input.studentStyle) onInvalidatePlan();
    const nextCode = isStarterOrEmpty(input.studentCode, 'student')
      ? getStarterCode(input.studentLang, 'student', style)
      : input.studentCode;
    const updated: ProblemInputState = {
      ...input,
      studentStyle: style,
      studentStyleManual: true,
      studentCode: nextCode,
      demoTestPlan: null,
    };
    const { sig, confirmed } = deriveActiveSignature(updated);
    onChange({ ...updated, methodSignature: sig, signatureConfirmed: confirmed });
  };

  const handleCorrectLangChange = (lang: SupportedLanguage) => {
    onInvalidatePlan();
    const nextCode = isStarterOrEmpty(input.correctCode, 'correct')
      ? getStarterCode(lang, 'correct', input.correctStyle)
      : input.correctCode;
    const nextStyle = input.correctStyleManual
      ? input.correctStyle
      : detectCodeStyle(nextCode, lang);
    const updated: ProblemInputState = {
      ...input,
      correctLang: lang,
      correctCode: nextCode,
      correctStyle: nextStyle,
      demoTestPlan: null,
    };
    const { sig, confirmed } = deriveActiveSignature(updated);
    onChange({ ...updated, methodSignature: sig, signatureConfirmed: confirmed });
  };

  const handleCorrectCodeChange = (code: string) => {
    onInvalidatePlan();
    const nextStyle = input.correctStyleManual
      ? input.correctStyle
      : detectCodeStyle(code, input.correctLang);
    const updated: ProblemInputState = {
      ...input,
      correctCode: code,
      correctStyle: nextStyle,
      demoTestPlan: null,
    };
    const { sig, confirmed } = deriveActiveSignature(updated);
    onChange({ ...updated, methodSignature: sig, signatureConfirmed: confirmed });
  };

  const handleCorrectStyleToggle = (style: CodeStyle) => {
    onInvalidatePlan();
    const nextCode = isStarterOrEmpty(input.correctCode, 'correct')
      ? getStarterCode(input.correctLang, 'correct', style)
      : input.correctCode;
    const updated: ProblemInputState = {
      ...input,
      correctStyle: style,
      correctStyleManual: true,
      correctCode: nextCode,
      demoTestPlan: null,
    };
    const { sig, confirmed } = deriveActiveSignature(updated);
    onChange({ ...updated, methodSignature: sig, signatureConfirmed: confirmed });
  };

  const handleModeChange = (mode: ReferenceMode) => {
    onInvalidatePlan();
    onChange({
      ...input,
      mode,
      demoTestPlan: null,
    });
  };

  const updateSignature = (nextSig: MethodSignature) => {
    onInvalidatePlan();
    const normalized: MethodSignature = {
      ...nextSig,
      unsupportedTypes: collectUnsupportedTypes(nextSig.params, nextSig.returnType),
    };
    onChange({
      ...input,
      methodSignature: normalized,
      signatureConfirmed: false,
    });
  };

  const studentDetected = detectCodeStyle(input.studentCode, input.studentLang);
  const correctDetected = detectCodeStyle(input.correctCode, input.correctLang);

  return (
    <div className="add-code-layout">
      <div className="add-code-intro">
        <div>
          <h1 className="page-title">Add your code and problem rules</h1>
          <p className="field-help">
            Paste your solution below, pick full-program or class-method style, and we will build tests to find a minimal failing case.
          </p>
        </div>
        <div className="example-presets-row">
          <button
            type="button"
            className="btn btn-coral"
            onClick={() => onTryBuggyExample('python')}
          >
            <Zap size={15} />
            Try a buggy example
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() => onTryBuggyExample('java')}
          >
            Try Java example
          </button>
          <button
            type="button"
            className="chip-btn"
            onClick={() => onTryBuggyExample('leetcode')}
          >
            Try LeetCode example
          </button>
        </div>
      </div>

      <div className="setup-grid">
        {/* Left column: Student code + language + style */}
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
            <div className="style-toggle-bar">
              <div
                className="style-toggle-group"
                role="radiogroup"
                aria-label="Your code style"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={input.studentStyle === 'codeforces'}
                  className={`style-toggle-btn ${
                    input.studentStyle === 'codeforces' ? 'active' : ''
                  }`}
                  onClick={() => handleStudentStyleToggle('codeforces')}
                >
                  Codeforces (Full program)
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={input.studentStyle === 'leetcode'}
                  className={`style-toggle-btn ${
                    input.studentStyle === 'leetcode' ? 'active' : ''
                  }`}
                  onClick={() => handleStudentStyleToggle('leetcode')}
                >
                  LeetCode (class Solution / function)
                </button>
              </div>
              <span className="detect-pill">
                {input.studentStyleManual
                  ? `Manual (detected: ${studentDetected})`
                  : `Auto-detected: ${studentDetected}`}
              </span>
            </div>

            <div className="editor-frame">
              <Editor
                height="320px"
                language={getMonacoLanguage(input.studentLang)}
                theme="vs-dark"
                value={input.studentCode}
                onChange={(val) => handleStudentCodeChange(val ?? '')}
                options={{
                  minimap: { enabled: false },
                  fontSize: 13,
                  scrollBeyondLastLine: false,
                  automaticLayout: true,
                }}
              />
            </div>
            <p className="field-help">
              {input.studentStyle === 'codeforces'
                ? `Full ${getLanguageLabel(input.studentLang)} program reading standard input and printing to standard output.`
                : `Paste your ${getLanguageLabel(input.studentLang)} class Solution or function without reading input yourself.`}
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
                ? 'Compare your program against a working solution (it may use Codeforces or LeetCode style independently).'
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

                <div className="style-toggle-bar">
                  <div
                    className="style-toggle-group"
                    role="radiogroup"
                    aria-label="Working code style"
                  >
                    <button
                      type="button"
                      role="radio"
                      aria-checked={input.correctStyle === 'codeforces'}
                      className={`style-toggle-btn ${
                        input.correctStyle === 'codeforces' ? 'active' : ''
                      }`}
                      onClick={() => handleCorrectStyleToggle('codeforces')}
                    >
                      Codeforces
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={input.correctStyle === 'leetcode'}
                      className={`style-toggle-btn ${
                        input.correctStyle === 'leetcode' ? 'active' : ''
                      }`}
                      onClick={() => handleCorrectStyleToggle('leetcode')}
                    >
                      LeetCode
                    </button>
                  </div>
                  <span className="detect-pill">
                    {input.correctStyleManual
                      ? `Manual (detected: ${correctDetected})`
                      : `Auto: ${correctDetected}`}
                  </span>
                </div>

                <div className="editor-frame">
                  <Editor
                    height="200px"
                    language={getMonacoLanguage(input.correctLang)}
                    theme="vs-dark"
                    value={input.correctCode}
                    onChange={(val) => handleCorrectCodeChange(val ?? '')}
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
                    onChange={(e) => {
                      onInvalidatePlan();
                      onChange({
                        ...input,
                        inputFormatAndConstraints: e.target.value,
                        demoTestPlan: null,
                      });
                    }}
                    placeholder="Example: Line 1 has n (1 <= n <= 2*10^5). Line 2 has n integers a[i] (-10^4 <= a[i] <= 10^4)."
                  />
                  <p id="input-format-help" className="field-help">
                    Describe the input layout and valid number bounds so we can generate a matching generator and validator.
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
                    onChange={(e) => {
                      onInvalidatePlan();
                      onChange({
                        ...input,
                        outputFormat: e.target.value,
                        demoTestPlan: null,
                      });
                    }}
                    placeholder="Example: Print a single integer, the maximum sum (or elements in any order)."
                  />
                  <p id="output-format-help" className="field-help">
                    Describe what each answer should look like (mention if any order or multiple answers are allowed).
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
                    onChange={(e) => {
                      onInvalidatePlan();
                      onChange({
                        ...input,
                        questionText: e.target.value,
                        questionConfirmed: false,
                        ambiguitiesResolved: false,
                        demoTestPlan: null,
                      });
                    }}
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
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                          <div>
                            <strong>Clarify unclear constraints:</strong>
                            <ul className="ambiguity-list">
                              {input.ambiguities.map((item, idx) => (
                                <li key={idx}>{item}</li>
                              ))}
                            </ul>
                          </div>
                          <label className="checkbox-label">
                            <input
                              type="checkbox"
                              checked={input.ambiguitiesResolved}
                              onChange={(e) => {
                                onInvalidatePlan();
                                onChange(
                                  updateConfirmedQuestionField(input, {
                                    ambiguitiesResolved: e.target.checked,
                                  })
                                );
                              }}
                            />
                            I updated the rules below to resolve these ambiguities
                          </label>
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
                        onChange={(e) => {
                          onInvalidatePlan();
                          onChange(
                            updateConfirmedQuestionField(input, {
                              inputFormatAndConstraints: e.target.value,
                            })
                          );
                        }}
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
                        onChange={(e) => {
                          onInvalidatePlan();
                          onChange(
                            updateConfirmedQuestionField(input, {
                              outputFormat: e.target.value,
                            })
                          );
                        }}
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
                          onChange(
                            updateConfirmedQuestionField(input, {
                              timeLimitSec:
                                Number.isFinite(parsed) && parsed > 0 ? parsed : 1,
                            })
                          );
                        }}
                      />
                      <p className="field-help">
                        Defaults to 1 second if the question did not specify one.
                      </p>
                    </div>

                    <div className="field-group">
                      <div className="subcard-header-row">
                        <span className="field-label-inline">
                          Extracted examples ({input.examples.length})
                        </span>
                        <button
                          type="button"
                          className="chip-btn"
                          onClick={() => {
                            onInvalidatePlan();
                            onChange(
                              updateConfirmedQuestionField(input, {
                                examples: [...input.examples, { input: '', output: '' }],
                                examplesDetected: true,
                              })
                            );
                          }}
                        >
                          <Plus size={12} /> Add example
                        </button>
                      </div>

                      {input.examples.length === 0 ? (
                        <p className="field-help">
                          No examples found in the question. Without examples, all verdicts will be labeled &ldquo;unverified reference&rdquo;.
                        </p>
                      ) : (
                        <div className="examples-list">
                          {input.examples.map((ex, exIdx) => (
                            <div key={exIdx} className="example-pair-box">
                              <div className="subcard-header-row">
                                <span className="detect-pill">Example #{exIdx + 1}</span>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  aria-label={`Remove example ${exIdx + 1}`}
                                  onClick={() => {
                                    onInvalidatePlan();
                                    const nextExamples = input.examples.filter(
                                      (_, idx) => idx !== exIdx
                                    );
                                    onChange(
                                      updateConfirmedQuestionField(input, {
                                        examples: nextExamples,
                                        examplesDetected: nextExamples.length > 0,
                                      })
                                    );
                                  }}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                              <div className="two-col">
                                <label className="field-label">
                                  Example input
                                  <textarea
                                    rows={2}
                                    value={ex.input}
                                    onChange={(e) => {
                                      onInvalidatePlan();
                                      const nextExamples = input.examples.map((item, idx) =>
                                        idx === exIdx
                                          ? { ...item, input: e.target.value }
                                          : item
                                      );
                                      onChange(
                                        updateConfirmedQuestionField(input, {
                                          examples: nextExamples,
                                        })
                                      );
                                    }}
                                  />
                                </label>
                                <label className="field-label">
                                  Expected output
                                  <textarea
                                    rows={2}
                                    value={ex.output}
                                    onChange={(e) => {
                                      onInvalidatePlan();
                                      const nextExamples = input.examples.map((item, idx) =>
                                        idx === exIdx
                                          ? { ...item, output: e.target.value }
                                          : item
                                      );
                                      onChange(
                                        updateConfirmedQuestionField(input, {
                                          examples: nextExamples,
                                        })
                                      );
                                    }}
                                  />
                                </label>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {!input.questionConfirmed && (
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={!canConfirmQuestionRules(input)}
                        onClick={() =>
                          onChange(
                            updateConfirmedQuestionField(input, {
                              questionConfirmed: true,
                            })
                          )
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

      {anyLeetCode && (
        <section className="confirmation-box" aria-live="polite">
          <div className="confirmation-header">
            <span>LeetCode Method Signature Confirmation</span>
            {input.signatureConfirmed && (
              <span className="status-pill status-ready">
                <CheckCircle2 size={13} /> Signature Confirmed
              </span>
            )}
          </div>

          {!input.methodSignature ? (
            <div className="banner-warning" role="alert">
              <AlertTriangle size={15} />
              <span>
                Could not detect a method signature automatically. Ensure your code has a class Solution method or top-level function, or switch to Codeforces style.
              </span>
            </div>
          ) : (
            <div className="mode-fields">
              {input.methodSignature.unsupportedTypes.length > 0 && (
                <div className="banner-error" role="alert">
                  <AlertTriangle size={15} />
                  <span>
                    Unsupported type(s): {input.methodSignature.unsupportedTypes.join(', ')}. Supported types: int, float, bool, str, list[int/float/bool/str], list[list[int/str]], ListNode, TreeNode, void.
                  </span>
                </div>
              )}

              <div className="sig-grid">
                <label className="field-label">
                  Class Name (blank for standalone function)
                  <input
                    type="text"
                    value={input.methodSignature.className ?? ''}
                    placeholder="Solution"
                    onChange={(e) =>
                      updateSignature({
                        ...input.methodSignature!,
                        className: e.target.value.trim() || null,
                      })
                    }
                  />
                </label>
                <label className="field-label">
                  Method Name
                  <input
                    type="text"
                    value={input.methodSignature.methodName}
                    onChange={(e) =>
                      updateSignature({
                        ...input.methodSignature!,
                        methodName: e.target.value.trim(),
                      })
                    }
                  />
                </label>
                <label className="field-label">
                  Return Type
                  <select
                    value={
                      TYPE_CHOICES.includes(input.methodSignature.returnType)
                        ? input.methodSignature.returnType
                        : '__custom__'
                    }
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val === '__custom__') return;
                      updateSignature({
                        ...input.methodSignature!,
                        returnType: val,
                        inPlaceParamIndex:
                          val === 'void' && input.methodSignature!.params.length > 0
                            ? input.methodSignature!.inPlaceParamIndex ?? 0
                            : null,
                      });
                    }}
                  >
                    {!TYPE_CHOICES.includes(input.methodSignature.returnType) && (
                      <option value="__custom__">
                        {input.methodSignature.returnType} (unsupported)
                      </option>
                    )}
                    {TYPE_CHOICES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="sig-params-list">
                {input.methodSignature.params.map((p, idx) => (
                  <div key={`${p.name}-${idx}`} className="sig-param-row">
                    <span className="mono" style={{ fontWeight: 700 }}>
                      {p.name}
                    </span>
                    <select
                      aria-label={`Type for ${p.name}`}
                      value={TYPE_CHOICES.includes(p.type) ? p.type : '__custom__'}
                      onChange={(e) => {
                        const val = e.target.value;
                        if (val === '__custom__') return;
                        const nextParams = input.methodSignature!.params.map((item, j) =>
                          j === idx ? { ...item, type: val } : item
                        );
                        updateSignature({
                          ...input.methodSignature!,
                          params: nextParams,
                        });
                      }}
                    >
                      {!TYPE_CHOICES.includes(p.type) && (
                        <option value="__custom__">{p.type} (unsupported)</option>
                      )}
                      {TYPE_CHOICES.filter((t) => t !== 'void').map((t) => (
                        <option key={t} value={t}>
                          {t}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>

              <div className="sig-options-row">
                {input.methodSignature.returnType === 'void' &&
                  input.methodSignature.params.length > 0 && (
                    <label className="inline-select-label">
                      In-place modified argument
                      <select
                        value={input.methodSignature.inPlaceParamIndex ?? 0}
                        onChange={(e) =>
                          updateSignature({
                            ...input.methodSignature!,
                            inPlaceParamIndex: Number(e.target.value),
                          })
                        }
                      >
                        {input.methodSignature.params.map((p, idx) => (
                          <option key={p.name} value={idx}>
                            {p.name} ({p.type})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={input.methodSignature.anyOrder}
                    onChange={(e) =>
                      updateSignature({
                        ...input.methodSignature!,
                        anyOrder: e.target.checked,
                      })
                    }
                  />
                  Accept list results in any order
                </label>

                {!input.signatureConfirmed && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={input.methodSignature.unsupportedTypes.length > 0}
                    onClick={() => onChange({ ...input, signatureConfirmed: true })}
                  >
                    <CheckCircle2 size={15} />
                    Confirm method signature
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}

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
            Privacy notice: Your code and problem details are sent to Google Gemini (AI analysis) and OnlineCompiler.io (code execution).
          </span>
        </p>

        <button
          type="button"
          className="btn btn-primary btn-lg"
          disabled={isExtracting || isPlanning}
          onClick={onStartBreakIt}
        >
          {isExtracting ? (
            <>
              <Loader2 size={18} className="spin" />
              Reading question…
            </>
          ) : isPlanning ? (
            <>
              <Loader2 size={18} className="spin" />
              Building generator &amp; validator…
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
