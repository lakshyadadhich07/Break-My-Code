import { describe, expect, it } from 'vitest';
import { parseConstraintsHeuristic, parseNumericToken } from '../schema';

describe('parseNumericToken', () => {
  it('evaluates negative base powers using standard math precedence', () => {
    expect(parseNumericToken('-10^4')).toBe(-10000);
    expect(parseNumericToken('-10^9')).toBe(-1000000000);
    expect(parseNumericToken('10^4')).toBe(10000);
  });

  it('evaluates multiplier powers with or without spaces and scientific notation', () => {
    expect(parseNumericToken('2*10^5')).toBe(200000);
    expect(parseNumericToken('2 * 10^5')).toBe(200000);
    expect(parseNumericToken('2 × 10^5')).toBe(200000);
    expect(parseNumericToken('-3 * 10^4')).toBe(-30000);
    expect(parseNumericToken('2e5')).toBe(200000);
    expect(parseNumericToken('1,000,000')).toBe(1000000);
  });
});

describe('parseConstraintsHeuristic', () => {
  it('parses 1 <= n <= 2*10^5 and -10^4 to 10^4 accurately', () => {
    const parsed = parseConstraintsHeuristic('1 <= n <= 2*10^5, elements -10^4 to 10^4');
    expect(parsed.lengthMin).toBe(1);
    expect(parsed.lengthMax).toBe(200000);
    expect(parsed.valMin).toBe(-10000);
    expect(parsed.valMax).toBe(10000);
  });

  it('parses spaced expressions and alternative array variable names', () => {
    const parsed = parseConstraintsHeuristic(
      '2 <= N <= 2 * 10^5\n-10^9 <= nums[i] <= 10^9'
    );
    expect(parsed.lengthMin).toBe(2);
    expect(parsed.lengthMax).toBe(200000);
    expect(parsed.valMin).toBe(-1000000000);
    expect(parsed.valMax).toBe(1000000000);
  });

  it('parses upper-only n constraint like n <= 2*10^5', () => {
    const parsed = parseConstraintsHeuristic('n <= 2*10^5, -10^4 <= a[i] <= 10^4');
    expect(parsed.lengthMax).toBe(200000);
    expect(parsed.valMin).toBe(-10000);
    expect(parsed.valMax).toBe(10000);
  });
});
