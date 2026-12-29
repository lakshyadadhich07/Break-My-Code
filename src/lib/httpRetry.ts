export interface HttpRetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

const TRANSIENT_HTTP_STATUSES = new Set([429, 502, 503]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(4000, Math.round(secs * 1000));
  }
  return null;
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: HttpRetryOptions = {}
): Promise<Response> {
  const maxRetries = options.maxRetries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 500;
  const sleep = options.sleepFn ?? defaultSleep;

  let lastError: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (!TRANSIENT_HTTP_STATUSES.has(res.status) || attempt === maxRetries) {
        return res;
      }
      const retryAfter = parseRetryAfterMs(res.headers?.get?.('retry-after') ?? null);
      const delay = retryAfter ?? baseDelayMs * Math.pow(2, attempt);
      await sleep(delay);
    } catch (err) {
      lastError = err;
      if (attempt === maxRetries) throw err;
      await sleep(baseDelayMs * Math.pow(2, attempt));
    }
  }
  throw lastError instanceof Error ? lastError : new Error('Request failed after retries');
}
