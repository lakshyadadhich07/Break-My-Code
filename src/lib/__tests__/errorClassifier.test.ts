import { describe, expect, it } from 'vitest';
import {
  classifyErrorCategory,
  getShrinkFailureSignature,
} from '../errorClassifier';

describe('evidence-based classifyErrorCategory', () => {
  it('assigns compile, time_limit, memory_limit from judge evidence', () => {
    expect(classifyErrorCategory({ compileError: true }).category).toBe('compile_error');
    expect(classifyErrorCategory({ timedOut: true }).category).toBe('time_limit');
    expect(classifyErrorCategory({ memoryLimitExceeded: true }).category).toBe(
      'memory_limit'
    );
    expect(
      classifyErrorCategory({ measuredPeakKb: 600_000, memoryLimitKb: 524_288 }).category
    ).toBe('memory_limit');
    // Limits below 512 MB are not strictly enforced by the runner
    expect(
      classifyErrorCategory({ measuredPeakKb: 300_000, memoryLimitKb: 262_144 }).category
    ).toBe('uncertain');
  });

  it('separates out_of_bounds from bare segmentation faults (runtime_error)', () => {
    expect(
      classifyErrorCategory({ errorText: 'IndexError: list index out of range' }).category
    ).toBe('out_of_bounds');
    expect(
      classifyErrorCategory({
        errorText: 'Exception in thread "main" java.lang.ArrayIndexOutOfBoundsException: Index 5',
      }).category
    ).toBe('out_of_bounds');
    expect(
      classifyErrorCategory({
        stderr: 'ERROR: AddressSanitizer: heap-buffer-overflow on address 0x6020',
      }).category
    ).toBe('out_of_bounds');

    // Bare segmentation fault must be runtime_error, never out_of_bounds
    expect(
      classifyErrorCategory({ stderr: 'Segmentation fault (core dumped)' }).category
    ).toBe('runtime_error');
    expect(classifyErrorCategory({ errorText: 'SIGSEGV' }).category).toBe(
      'runtime_error'
    );
  });

  it('classifies overflow only when confirmed by sanitizer or value range evidence', () => {
    expect(
      classifyErrorCategory({
        stderr: 'runtime error: signed integer overflow: 200000 * 200000 cannot be represented in type int',
      }).category
    ).toBe('overflow');
    expect(classifyErrorCategory({ confirmedOverflow: true }).category).toBe('overflow');
  });

  it('requires ordinary valid tests to pass before calling a failure edge_case, else uncertain', () => {
    // Only boundary input ran; no ordinary input passed -> uncertain
    expect(
      classifyErrorCategory({
        failedOnlyOnBoundary: true,
        ordinaryInputsPassedCount: 0,
      }).category
    ).toBe('uncertain');

    // Ordinary inputs passed and boundary failed -> edge_case
    expect(
      classifyErrorCategory({
        failedOnlyOnBoundary: true,
        ordinaryInputsPassedCount: 2,
      }).category
    ).toBe('edge_case');

    // Ordinary input failed -> logic_error
    expect(
      classifyErrorCategory({
        failedOnOrdinaryInput: true,
        ordinaryInputsPassedCount: 0,
      }).category
    ).toBe('logic_error');

    // Both printed nothing -> uncertain
    expect(classifyErrorCategory({ emptyOutput: true }).category).toBe('uncertain');
  });

  it('produces consistent failure signatures for shrinking', () => {
    expect(getShrinkFailureSignature({ errorText: 'IndexError: out of range' })).toBe(
      'out_of_bounds'
    );
    expect(getShrinkFailureSignature({ failedOnOrdinaryInput: true })).toBe(
      'wrong_answer'
    );
  });
});
