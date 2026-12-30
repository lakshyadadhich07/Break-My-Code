import { parseApiJsonResponse } from './apiResponse.ts';
import type { RunResult } from './pyodideRunner.ts';
import type { SupportedLanguage } from './types.ts';

export const DEFAULT_MAX_SESSION_RUNS = 60;
export const SHRINK_RESERVE_RUNS = 20;
const MAX_BATCH_SIZE = 20;
const CLIENT_RETRY_STATUSES = new Set([429, 502, 503]);

export class Judge0QuotaError extends Error {
  public readonly quotaExhausted: boolean = true;
  constructor(message: string) {
    super(message);
    this.name = 'Judge0QuotaError';
  }
}

export class Judge0ServiceError extends Error {
  public readonly serviceUnavailable: boolean = true;
  constructor(message: string) {
    super(message);
    this.name = 'Judge0ServiceError';
  }
}

interface Judge0ApiCaseResult {
  id: string;
  stdout: string;
  stderr: string;
  compileOutput: string;
  error: string | null;
  compileError: boolean;
  timedOut: boolean;
  memoryLimitExceeded: boolean;
  memoryApproximate?: boolean;
  durationMs: number;
  memoryKb: number | null;
  statusId: number;
  statusDescription: string;
}

function mapApiCaseToRunResult(c: Judge0ApiCaseResult): RunResult {
  return {
    stdout: c.stdout ?? '',
    stderr: c.stderr ?? '',
    error: c.error ?? null,
    timedOut: Boolean(c.timedOut),
    cancelled: false,
    compileError: Boolean(c.compileError),
    memoryLimitExceeded: Boolean(c.memoryLimitExceeded),
    memoryKb: typeof c.memoryKb === 'number' ? c.memoryKb : null,
    durationMs: typeof c.durationMs === 'number' ? c.durationMs : 0,
  };
}

function cancelledRunResult(): RunResult {
  return {
    stdout: '',
    stderr: '',
    error: 'Execution stopped by user.',
    timedOut: false,
    cancelled: true,
    durationMs: 0,
  };
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface BatchRunOptions {
  /** Number of server runs to keep reserved (e.g. for shrinking) rather than spending on initial batches. */
  reserveRuns?: number;
}

export class Judge0SessionRunner {
  private maxRuns: number;
  private runsUsed = 0;
  private apiQuotaExhausted = false;
  private cache = new Map<string, RunResult>();
  private compileCache = new Map<string, RunResult>();

  constructor(maxRuns = DEFAULT_MAX_SESSION_RUNS) {
    this.maxRuns = Math.max(1, maxRuns);
  }

  public getQuotaStatus(): {
    used: number;
    limit: number;
    remaining: number;
    exhausted: boolean;
  } {
    const remaining = Math.max(0, this.maxRuns - this.runsUsed);
    return {
      used: this.runsUsed,
      limit: this.maxRuns,
      remaining,
      exhausted: this.apiQuotaExhausted || remaining === 0,
    };
  }

  /**
   * Number of test cases an initial suite can run while reserving enough runs for shrinking.
   */
  public getAvailableSuiteCases(
    judge0ProgramCount: number,
    reserveForShrink = SHRINK_RESERVE_RUNS
  ): number {
    if (judge0ProgramCount <= 0) return Number.MAX_SAFE_INTEGER;
    const remaining = Math.max(0, this.maxRuns - this.runsUsed);
    const usable = Math.max(0, remaining - Math.max(0, reserveForShrink));
    return Math.floor(usable / judge0ProgramCount);
  }

  public resetSession(maxRuns = DEFAULT_MAX_SESSION_RUNS): void {
    this.maxRuns = Math.max(1, maxRuns);
    this.runsUsed = 0;
    this.apiQuotaExhausted = false;
    this.cache.clear();
    this.compileCache.clear();
  }

  private cacheKey(
    language: SupportedLanguage,
    code: string,
    stdin: string,
    timeLimitSec: number
  ): string {
    return `${language}::${timeLimitSec}::${code}::${stdin}`;
  }

  private ensureQuotaFor(count: number, reserveRuns = 0): void {
    if (this.apiQuotaExhausted) {
      throw new Judge0QuotaError(
        'The code execution service quota is exhausted for now. Wait for reset and try again.'
      );
    }
    const remaining = this.maxRuns - this.runsUsed;
    const spendable = Math.max(0, remaining - Math.max(0, reserveRuns));
    if (count > spendable) {
      if (reserveRuns > 0 && count <= remaining) {
        throw new Judge0QuotaError(
          `Not enough run budget remaining without using the ${reserveRuns}-run shrink reserve (${remaining}/${this.maxRuns} left). Reset the run budget to start fresh.`
        );
      }
      throw new Judge0QuotaError(
        `Session execution limit reached (${this.runsUsed}/${this.maxRuns} server runs used). Reset the run budget to continue.`
      );
    }
  }

  private async postJudge0(
    payload: unknown,
    signal?: AbortSignal
  ): Promise<{ results: Judge0ApiCaseResult[] }> {
    const maxClientRetries = 2;

    for (let attempt = 0; attempt <= maxClientRetries; attempt++) {
      if (signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }

      const res = await fetch('/api/judge0', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal,
      });

      const parsed = await parseApiJsonResponse<{
        error?: string;
        quotaExhausted?: boolean;
        serviceUnavailable?: boolean;
        results?: Judge0ApiCaseResult[];
      }>(res, 'Code execution');
      const data = parsed.data ?? {};

      if (res.ok) {
        if (!parsed.ok || !Array.isArray(data.results)) {
          throw new Judge0ServiceError(
            parsed.errorMessage ||
              'Code execution returned a non-JSON or unexpected response. Your code was not judged.'
          );
        }
        return { results: data.results };
      }

      if (CLIENT_RETRY_STATUSES.has(res.status) && attempt < maxClientRetries) {
        await abortableSleep(500 * Math.pow(2, attempt), signal);
        continue;
      }

      if (res.status === 429 || data.quotaExhausted) {
        this.apiQuotaExhausted = true;
        throw new Judge0QuotaError(
          parsed.errorMessage ||
            'The execution service quota is used up. Wait briefly and try again.'
        );
      }

      if (res.status >= 500 || data.serviceUnavailable || !parsed.data) {
        throw new Judge0ServiceError(
          parsed.errorMessage ||
            'The code execution service is temporarily unavailable. Your code was not judged — please try again.'
        );
      }

      throw new Error(parsed.errorMessage || `Code execution request error (${res.status}).`);
    }

    throw new Judge0ServiceError(
      'The code execution service did not respond after retries. Your code was not judged.'
    );
  }

  public async compile(
    language: SupportedLanguage,
    code: string,
    timeLimitSec: number,
    signal?: AbortSignal
  ): Promise<RunResult> {
    if (signal?.aborted) return cancelledRunResult();

    const key = `${language}::${code}`;
    const cached = this.compileCache.get(key);
    if (cached) return cached;

    this.ensureQuotaFor(1, 0);

    try {
      const { results } = await this.postJudge0(
        { action: 'compile', language, code, timeLimitSec },
        signal
      );
      this.runsUsed += 1;
      const mapped = results[0]
        ? mapApiCaseToRunResult(results[0])
        : {
            stdout: '',
            stderr: '',
            error: 'No compile result returned.',
            timedOut: false,
            compileError: true,
            durationMs: 0,
          };
      this.compileCache.set(key, mapped);
      return mapped;
    } catch (err) {
      if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
        return cancelledRunResult();
      }
      throw err;
    }
  }

  public async runBatch(
    language: SupportedLanguage,
    code: string,
    stdins: string[],
    timeLimitSec: number,
    signal?: AbortSignal,
    options: BatchRunOptions = {}
  ): Promise<RunResult[]> {
    if (signal?.aborted) {
      return stdins.map(() => cancelledRunResult());
    }

    const out: Array<RunResult | null> = new Array(stdins.length).fill(null);
    const uncached: Array<{ index: number; stdin: string; key: string }> = [];
    const seenInRequest = new Set<string>();

    for (let i = 0; i < stdins.length; i++) {
      const key = this.cacheKey(language, code, stdins[i], timeLimitSec);
      const hit = this.cache.get(key);
      if (hit) {
        out[i] = hit;
      } else if (!seenInRequest.has(key)) {
        seenInRequest.add(key);
        uncached.push({ index: i, stdin: stdins[i], key });
      }
    }

    if (uncached.length > 0) {
      this.ensureQuotaFor(uncached.length, options.reserveRuns ?? 0);

      for (let start = 0; start < uncached.length; start += MAX_BATCH_SIZE) {
        if (signal?.aborted) {
          return stdins.map((_, idx) => out[idx] ?? cancelledRunResult());
        }

        const chunk = uncached.slice(start, start + MAX_BATCH_SIZE);
        try {
          const { results } = await this.postJudge0(
            {
              action: 'run_batch',
              language,
              code,
              timeLimitSec,
              cases: chunk.map((c) => ({ id: String(c.index), stdin: c.stdin })),
            },
            signal
          );
          this.runsUsed += chunk.length;

          chunk.forEach((item, idx) => {
            const mapped = results[idx]
              ? mapApiCaseToRunResult(results[idx])
              : {
                  stdout: '',
                  stderr: '',
                  error: 'Missing execution result from execution service.',
                  timedOut: false,
                  durationMs: 0,
                };
            this.cache.set(item.key, mapped);
          });
        } catch (err) {
          if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
            return stdins.map((_, idx) => out[idx] ?? cancelledRunResult());
          }
          throw err;
        }
      }
    }

    return stdins.map((stdin, idx) => {
      if (out[idx]) return out[idx] as RunResult;
      const key = this.cacheKey(language, code, stdin, timeLimitSec);
      return (
        this.cache.get(key) ?? {
          stdout: '',
          stderr: '',
          error: 'Execution result missing.',
          timedOut: false,
          durationMs: 0,
        }
      );
    });
  }

  public async runOne(
    language: SupportedLanguage,
    code: string,
    stdin: string,
    timeLimitSec: number,
    signal?: AbortSignal
  ): Promise<RunResult> {
    const res = await this.runBatch(language, code, [stdin], timeLimitSec, signal);
    return res[0];
  }
}

export const judge0Runner = new Judge0SessionRunner();
