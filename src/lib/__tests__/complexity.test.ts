import { describe, expect, it } from 'vitest';
import {
  aggregateMedianTimings,
  buildDoublingBenchmarkSizes,
  computeOutputDiff,
  computeUnifiedTleAnalysis,
  detectMultipleSizeVariables,
  measureAdaptiveDoublingTimings,
} from '../complexity.ts';
import type { PythonExecRunner } from '../testPlanner.ts';
import { DEMO_MAX_PAIR_SUM_PLAN } from '../types.ts';

describe('4C/4E-pre complexity, baseline subtraction, uncertain separation, and speed-only TLE rules', () => {
  it('picks bounded doubling sizes and aggregates medians across repeats', () => {
    expect(
      buildDoublingBenchmarkSizes({
        name: 'n',
        min: 1,
        max: 200000,
        defaultSmall: 10,
        defaultStress: 5000,
      })
    ).toEqual([200, 800, 3200, 12800]);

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

  it('subtracts startup baseline and classifies O(n^2) cleanly without false O(n)', () => {
    // T(n) = 18 ms baseline + 0.000025 * n^2
    const points = [
      { n: 200, durationMs: 19, runs: 2 },
      { n: 400, durationMs: 22, runs: 2 },
      { n: 800, durationMs: 34, runs: 2 },
      { n: 1600, durationMs: 82, runs: 2 },
      { n: 3200, durationMs: 274, runs: 2 },
    ];
    const analysis = computeUnifiedTleAnalysis({
      points,
      maxN: 200000,
      timeLimitSec: 1,
      language: 'python',
      constraintsText: '1 <= n <= 2*10^5',
    });

    expect(analysis.bestFitModel).toBe('O(n^2)');
    expect(analysis.empiricalConfidence).toBe('high');
    expect(analysis.finalVerdict).toBe('likely_tle');

    // Models that do not fit must NOT provide predictions
    const linearFit = analysis.modelFits.find((f) => f.id === 'O(n)')!;
    expect(linearFit.fitsData).toBe(false);
    expect(linearFit.predictedMaxMs).toBeNull();
  });

  it('shows uncertain and never high confidence from tiny or inseparable timings', () => {
    const tiny = computeUnifiedTleAnalysis({
      points: [
        { n: 50, durationMs: 10, runs: 2 },
        { n: 100, durationMs: 11, runs: 2 },
        { n: 200, durationMs: 12, runs: 2 },
        { n: 400, durationMs: 14, runs: 2 },
      ],
      maxN: 200000,
      timeLimitSec: 1,
      language: 'python',
      constraintsText: '1 <= n <= 2*10^5',
    });

    expect(tiny.bestFitModel).toBeNull();
    expect(tiny.empiricalConfidence).toBe('low');
    expect(tiny.finalConfidence).not.toBe('high');
    expect(tiny.cannotSeparateReason).toContain('baseline');
    // No predictions shown when nothing fits
    expect(tiny.modelFits.filter((f) => f.fitsData)).toHaveLength(0);
    expect(tiny.extrapolatedMaxMs).toBeNull();

    // Noisy intermediate points where O(n) and O(n log n) both fit with ~2-3% error (inseparable)
    const inseparable = computeUnifiedTleAnalysis({
      points: [
        { n: 200, durationMs: 10, runs: 2 },
        { n: 400, durationMs: 17, runs: 2 },
        { n: 800, durationMs: 28, runs: 2 },
        { n: 1600, durationMs: 58, runs: 2 },
      ],
      maxN: 200000,
      timeLimitSec: 1,
      language: 'python',
      constraintsText: '1 <= n <= 2*10^5',
    });
    expect(inseparable.bestFitModel).toBeNull();
    expect(inseparable.empiricalFitLabel).toBe('O(n) to O(n log n)');
    expect(inseparable.extrapolatedRangeMs).not.toBeNull();
    expect(inseparable.empiricalConfidence).toBe('low');
    expect(inseparable.cannotSeparateReason).toContain('O(n) to O(n log n)');
  });

  it('grows adaptive benchmark sizes beyond small inputs until rising above startup overhead', async () => {
    const runner: PythonExecRunner = {
      run: async (code, stdin) => {
        if (code.includes('generate(')) {
          const match = code.match(/generate\(\d+,\s*(\d+)/);
          const n = match ? Number(match[1]) : 100;
          return {
            stdout: `${n}\n` + '1 '.repeat(Math.min(n, 10)).trim(),
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 1,
          };
        }
        if (code.includes('validate(')) {
          return {
            stdout: JSON.stringify({ valid: true, reason: 'ok' }),
            stderr: '',
            error: null,
            timedOut: false,
            durationMs: 1,
          };
        }
        const n = Number(stdin.split('\n')[0]);
        const ms = 15 + Math.round(0.000025 * n * n);
        return {
          stdout: '2\n',
          stderr: '',
          error: null,
          timedOut: false,
          durationMs: ms,
        };
      },
    };

    const res = await measureAdaptiveDoublingTimings({
      runner,
      plan: DEMO_MAX_PAIR_SUM_PLAN,
      executableCode: 'print(2)',
      timeLimitSec: 1,
      totalBudgetMs: 1500,
      targetSignalMs: 120,
    });

    const pts = aggregateMedianTimings(res.samples);
    expect(pts[0].n).toBe(200);
    expect(pts[pts.length - 1].n).toBeGreaterThanOrEqual(1600);
    const analysis = computeUnifiedTleAnalysis({
      points: pts,
      maxN: 200000,
      timeLimitSec: 1,
      language: 'python',
      constraintsText: '1 <= n <= 2*10^5',
    });
    expect(analysis.bestFitModel).toBe('O(n^2)');
  });

  it('labels TLE verdict as speed only when the code fails correctness', () => {
    const analysis = computeUnifiedTleAnalysis({
      points: [
        { n: 200, durationMs: 10, runs: 2 },
        { n: 800, durationMs: 11, runs: 2 },
        { n: 3200, durationMs: 14, runs: 2 },
      ],
      maxN: 200000,
      timeLimitSec: 1,
      language: 'python',
      constraintsText: '1 <= n <= 2*10^5',
      failsCorrectness: true,
      aiAnalysis: {
        mode: 'analysis',
        message: 'Linear scan.',
        time_complexity: 'O(n)',
        space_complexity: 'O(1)',
        tle_risk: 'likely_pass',
        lines: [3],
        edge_cases: [],
        bug_tag: '',
        confidence: 'medium',
      },
    });

    expect(analysis.speedOnly).toBe(true);
    expect(analysis.summary).toContain('Speed only');
  });

  it('measured timeout beats optimistic estimates and flags disagreement', () => {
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
        { n: 200, durationMs: 10, runs: 2 },
        { n: 800, durationMs: 16, runs: 2 },
        { n: 3200, durationMs: 40, runs: 2 },
        { n: 12800, durationMs: 136, runs: 2 },
      ],
      maxN: 200000,
      timeLimitSec: 5,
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
