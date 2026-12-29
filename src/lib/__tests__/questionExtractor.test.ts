import { describe, expect, it } from 'vitest';
import {
  normalizeTimeLimitSec,
  validateExtractedQuestion,
} from '../questionExtractor';
import {
  BUGGY_EXAMPLE_STATE,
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
  });
});
