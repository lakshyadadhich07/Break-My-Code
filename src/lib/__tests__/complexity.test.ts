import { describe, expect, it } from 'vitest';
import {
  aggregateMedianTimings,
  buildDoublingBenchmarkSizes,
  computeOutputDiff,
  computeUnifiedTleAnalysis,
  detectMultipleSizeVariables,
} from '../complexity.ts';

describe('4C complexity, TLE verdict, and output diff helpers', () => {
  it('picks bounded doubling sizes and aggregates medians across repeats', () => {
    expect(
      buildDoublingBenchmarkSizes({
        name: 'n',
        min: 1,
        max: 200000,
        defaultSmall: 10,
        defaultStress: 5000,
      })
    ).toEqual([50, 100, 200, 400]);

    const medians = aggregateMedianTimings([
      { n: 100, durationMs: 30 },
      { n: 50, durationMs: 12 },
      { n: 100, durationMs: 18 },
      { n: 100, durationMs: 22 },
      { n: 50, durationMs: 10 },
    ]);
    expect(medians).toEqual([
      { n: 50, durationMs: 11, runs: 2 },
      { n: 100, durationMs: 22, runs: 3 },
    ]);
  });

  it('marks O(n^2) at n=2*10^5 with 1s limit as likely_tle even without measured timeout', () => {
    const analysis = computeUnifiedTleAnalysis({
      points: [
        { n: 50, durationMs: 2, runs: 2 },
        { n: 100, durationMs: 8, runs: 2 },
        { n: 200, durationMs: 32, runs: 2 },
        { n: 400, durationMs: 128, runs: 2 },
      ],
      maxN: 200000,
      timeLimitSec: 1,
      language: 'python',
      constraintsText: '1 <= n <= 2*10^5',
      aiAnalysis: {
        mode: 'analysis',
        message: 'Nested loops scale quadratically.',
        time_complexity: 'O(n^2)',
        space_complexity: 'O(1)',
        tle_risk: 'likely_tle',
        lines: [5, 6],
        edge_cases: [],
        bug_tag: '',
        confidence: 'high',
      },
    });

    expect(analysis.bestFitModel).toBe('O(n^2)');
    expect(analysis.finalVerdict).toBe('likely_tle');
    expect(analysis.finalConfidence).toBe('high');
  });

  it('measured timeout at max constraints beats optimistic estimates and flags disagreement', () => {
    const analysis = computeUnifiedTleAnalysis({
      points: [
        { n: 50, durationMs: 5, runs: 2 },
        { n: 100, durationMs: 6, runs: 2 },
      ],
      maxN: 200000,
      timeLimitSec: 1,
      language: 'cpp',
      constraintsText: '1 <= n <= 2*10^5',
      measuredMaxStressResult: {
        stdout: '',
        stderr: '',
        error: 'Time limit exceeded',
        timedOut: true,
        durationMs: 1050,
      },
      aiAnalysis: {
        mode: 'analysis',
        message: 'Single pass.',
        time_complexity: 'O(n)',
        space_complexity: 'O(1)',
        tle_risk: 'likely_pass',
        lines: [4],
        edge_cases: [],
        bug_tag: '',
        confidence: 'high',
      },
    });

    expect(analysis.measuredMaxTimeout).toBe(true);
    expect(analysis.finalVerdict).toBe('likely_tle');
    expect(analysis.finalConfidence).toBe('high');
    expect(analysis.signalsDisagree).toBe(true);
    expect(analysis.disagreementReason).toContain('timed out');
  });

  it('detects multiple size variables and flags disagreements between AI and empirical curves', () => {
    expect(detectMultipleSizeVariables('1 <= n, m <= 1000, a[n][m]')).toEqual(['n', 'm']);

    const analysis = computeUnifiedTleAnalysis({
      points: [
        { n: 50, durationMs: 10, runs: 2 },
        { n: 200, durationMs: 11, runs: 2 },
        { n: 800, durationMs: 12, runs: 2 },
        { n: 1600, durationMs: 14, runs: 2 },
      ],
      maxN: 200000,
      timeLimitSec: 2,
      language: 'cpp',
      constraintsText: '1 <= n <= 2*10^5, 1 <= m <= 2*10^5',
      aiAnalysis: {
        mode: 'analysis',
        message: 'Quadratic nested loops.',
        time_complexity: 'O(n^2)',
        space_complexity: 'O(1)',
        tle_risk: 'likely_tle',
        lines: [3, 4],
        edge_cases: [],
        bug_tag: '',
        confidence: 'high',
      },
    });

    expect(analysis.multipleSizeVariables).toEqual(['n', 'm']);
    expect(analysis.signalsDisagree).toBe(true);
    expect(analysis.disagreementReason).toBeTruthy();
  });

  it('computes concise first-line output differences', () => {
    const diff = computeOutputDiff('10\n20\n', '10\n25\n');
    expect(diff.hasDifference).toBe(true);
    expect(diff.firstDiffLineIndex).toBe(1);
    expect(diff.summary).toContain('line 2');
    expect(diff.summary).toContain('20');
    expect(diff.summary).toContain('25');
  });
});
