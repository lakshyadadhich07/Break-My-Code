import { describe, expect, it } from 'vitest';
import {
  canConfirmQuestionRules,
  normalizeTimeLimitSec,
  updateConfirmedQuestionField,
  validateExtractedQuestion,
} from '../questionExtractor';
import {
  BUGGY_EXAMPLE_STATE,
  BUGGY_JAVA_EXAMPLE_STATE,
  BUGGY_LEETCODE_EXAMPLE_STATE,
  LANGUAGE_OPTIONS,
  getStarterCode,
} from '../types';

describe('questionExtractor validation', () => {
  it('validates extracted fields and defaults timeLimitSec to 1 when missing or invalid', () => {
    const res = validateExtractedQuestion({
      inputFormatAndConstraints: '1 <= n <= 2*10^5, -10^4 <= a[i] <= 10^4',
      outputFormat: 'Single integer',
      timeLimitSec: null,
      ambiguities: ['Are elements distinct?', '  '],
      examplesDetected: true,
    });

    expect(res.inputFormatAndConstraints).toContain('2*10^5');
    expect(res.outputFormat).toBe('Single integer');
    expect(res.timeLimitSec).toBe(1);
    expect(res.ambiguities).toEqual(['Are elements distinct?']);
    expect(res.examplesDetected).toBe(true);
  });

  it('rejects empty or non-object extraction payloads', () => {
    expect(() => validateExtractedQuestion(null)).toThrow();
    expect(() => validateExtractedQuestion({})).toThrow();
    expect(() => validateExtractedQuestion([])).toThrow();
  });

  it('normalizes valid positive time limits cleanly', () => {
    expect(normalizeTimeLimitSec(2.5)).toBe(2.5);
    expect(normalizeTimeLimitSec('0')).toBe(1);
    expect(normalizeTimeLimitSec(-3)).toBe(1);
  });

  it('4B Fix 5: editing unrelated fields does not resolve ambiguities or auto-confirm rules', () => {
    const base = {
      ...BUGGY_EXAMPLE_STATE,
      ambiguities: ['Clarify whether elements can be negative.'],
      ambiguitiesResolved: false,
      questionConfirmed: false,
    };

    const afterTimeEdit = updateConfirmedQuestionField(base, { timeLimitSec: 2 });
    expect(afterTimeEdit.ambiguitiesResolved).toBe(false);
    expect(afterTimeEdit.questionConfirmed).toBe(false);
    expect(canConfirmQuestionRules(afterTimeEdit)).toBe(false);

    const afterExampleEdit = updateConfirmedQuestionField(afterTimeEdit, {
      examples: [{ input: '2\n1 3', output: '4' }],
      examplesDetected: true,
    });
    expect(afterExampleEdit.ambiguitiesResolved).toBe(false);
    expect(afterExampleEdit.questionConfirmed).toBe(false);

    // Explicit confirm button attempt while ambiguities are unresolved stays false
    const tryConfirmEarly = updateConfirmedQuestionField(afterExampleEdit, {
      questionConfirmed: true,
    });
    expect(tryConfirmEarly.questionConfirmed).toBe(false);

    // Explicitly marking ambiguities resolved unlocks confirmation
    const afterResolve = updateConfirmedQuestionField(afterExampleEdit, {
      ambiguitiesResolved: true,
      questionConfirmed: true,
    });
    expect(afterResolve.ambiguitiesResolved).toBe(true);
    expect(afterResolve.questionConfirmed).toBe(true);
  });
});

describe('language options and starter templates', () => {
  it('supports all four required languages with Java class Main', () => {
    expect(LANGUAGE_OPTIONS.map((l) => l.id)).toEqual([
      'python',
      'cpp',
      'java',
      'javascript',
    ]);
    expect(getStarterCode('java', 'student')).toContain('public class Main');
    expect(BUGGY_EXAMPLE_STATE.timeLimitSec).toBe(1);
    expect(BUGGY_EXAMPLE_STATE.mode).toBe('correct_code');
    expect(BUGGY_JAVA_EXAMPLE_STATE.studentLang).toBe('java');
    expect(BUGGY_JAVA_EXAMPLE_STATE.studentCode).toContain('public class Main');
    expect(BUGGY_JAVA_EXAMPLE_STATE.demoTestPlan?.supported).toBe(true);
    expect(BUGGY_LEETCODE_EXAMPLE_STATE.studentStyle).toBe('leetcode');
    expect(BUGGY_LEETCODE_EXAMPLE_STATE.signatureConfirmed).toBe(true);
    expect(BUGGY_LEETCODE_EXAMPLE_STATE.demoTestPlan?.supported).toBe(true);
  });
});
