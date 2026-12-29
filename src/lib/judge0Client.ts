import type { RunResult } from './pyodideRunner.ts';
import type { SupportedLanguage } from './types.ts';

export const DEFAULT_MAX_SESSION_RUNS = 60;
const MAX_BATCH_SIZE = 20;

export class Judge0QuotaError extends Error {
  public readonly quotaExhausted: boolean = true;
  constructor(message: string) {
    super(message);
    this.name = 'Judge0QuotaError';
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

  private ensureQuotaFor(count: number): void {
    if (this.apiQuotaExhausted) {
      throw new Judge0QuotaError(
        'Judge0 execution quota is exhausted for now. Wait for your Judge0 quota to reset or reset later.'
      );
    }
    const remaining = this.maxRuns - this.runsUsed;
    if (count > remaining) {
      throw new Judge0QuotaError(
        `Session execution limit reached (${this.runsUsed}/${this.maxRuns} server runs used). Reset the session to start a new run budget.`
      );
    }
  }

  private async postJudge0(
    payload: unknown,
    signal?: AbortSignal
  ): Promise<{ results: Judge0ApiCaseResult[] }> {
    const res = await fetch('/api/judge0', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });

    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
      quotaExhausted?: boolean;
      results?: Judge0ApiCaseResult[];
    };

    if (!res.ok) {
      if (res.status === 429 || data.quotaExhausted) {
        this.apiQuotaExhausted = true;
        throw new Judge0QuotaError(
          data.error ||
            'Execution quota is used up on Judge0. Wait for quota reset or check your API plan.'
        );
      }
      throw new Error(data.error || `Server execution error (${res.status}).`);
    }

    if (!Array.isArray(data.results)) {
      throw new Error('Server returned invalid execution payload.');
    }

    return { results: data.results };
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

    this.ensureQuotaFor(1);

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
    signal?: AbortSignal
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
      this.ensureQuotaFor(uncached.length);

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
                  error: 'Missing execution result from Judge0.',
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
