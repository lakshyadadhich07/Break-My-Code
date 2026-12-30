// Serverless Judge0 proxy & batch execution handler.
// Keeps execution credentials strictly on the server.
import {
  parseJsonFromResponseText,
  readUpstreamJson,
} from '../src/lib/apiResponse.js';
import {
  type ApiReqLike,
  type ApiResLike,
  createRateLimiter,
  extractClientIp,
  parseJsonBodyWithLimit,
} from '../src/lib/apiSecurity.js';
import { reorderJavaForSingleFileRunner } from '../src/lib/javaReorder.js';

type SupportedLanguage = 'python' | 'cpp' | 'java' | 'javascript';

interface BatchCaseInput {
  id: string;
  stdin: string;
}

export interface Judge0CaseResult {
  id: string;
  stdout: string;
  stderr: string;
  compileOutput: string;
  error: string | null;
  compileError: boolean;
  timedOut: boolean;
  memoryLimitExceeded: boolean;
  memoryApproximate: boolean;
  durationMs: number;
  memoryKb: number | null;
  statusId: number;
  statusDescription: string;
}

interface Judge0SubmissionResponse {
  token?: string;
  stdout?: string | null;
  stderr?: string | null;
  compile_output?: string | null;
  message?: string | null;
  time?: string | null;
  memory?: number | null;
  status?: {
    id?: number;
    description?: string;
  };
}

const DEFAULT_LANG_IDS: Record<SupportedLanguage, number> = {
  java: 62,
  cpp: 54,
  javascript: 63,
  python: 71,
};

const MAX_CODE_CHARS = 60_000;
const MAX_STDIN_CHARS = 2_500_000;
const MAX_BATCH_CASES = 20;
const MAX_REQUEST_BYTES = 3 * 1024 * 1024;
const POLL_MAX_WAIT_MS = 25_000;
const ENFORCED_MEMORY_MIN_KB = 524_288; // 512 MB

const TRANSIENT_STATUSES = new Set([429, 502, 503]);
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BACKOFF_BASE_MS = 350;

const isRateLimited = createRateLimiter(40, 60_000);
const languageCache = new Map<string, Record<SupportedLanguage, number>>();

export function buildJudge0Headers(
  apiUrl: string,
  apiKey: string
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  let host = '';
  try {
    host = new URL(apiUrl).hostname.toLowerCase();
  } catch {
    host = '';
  }

  if (host === 'rapidapi.com' || host.endsWith('.rapidapi.com')) {
    if (apiKey) {
      headers['X-RapidAPI-Key'] = apiKey;
    }
    headers['X-RapidAPI-Host'] = host;
  } else if (apiKey) {
    headers['X-Auth-Token'] = apiKey;
  }

  return headers;
}

function encodeBase64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function decodeBase64(b64: string | null | undefined): string {
  if (!b64) return '';
  try {
    return Buffer.from(b64, 'base64').toString('utf8');
  } catch {
    return String(b64);
  }
}

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseRetryAfterMs(headerVal: string | null): number | null {
  if (!headerVal) return null;
  const secs = Number(headerVal.trim());
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.min(3000, Math.round(secs * 1000));
  }
  return null;
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit,
  options: RetryOptions = {}
): Promise<Response> {
  const maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
  const baseDelayMs = options.baseDelayMs ?? DEFAULT_BACKOFF_BASE_MS;
  const sleep = options.sleepFn ?? defaultSleep;

  let lastError: unknown = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, init);
      if (!TRANSIENT_STATUSES.has(res.status) || attempt === maxRetries) {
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

async function resolveLanguageIds(
  baseUrl: string,
  headers: Record<string, string>,
  retryOpts?: RetryOptions
): Promise<Record<SupportedLanguage, number>> {
  const cached = languageCache.get(baseUrl);
  if (cached) return cached;

  const resolved: Record<SupportedLanguage, number> = { ...DEFAULT_LANG_IDS };
  try {
    const res = await fetchWithRetry(
      `${baseUrl}/languages`,
      { headers },
      { maxRetries: 1, baseDelayMs: 250, ...retryOpts }
    );
    if (res.ok) {
      const langs = await readUpstreamJson<
        Array<{
          id?: number;
          name?: string;
          is_archived?: boolean;
        }>
      >(res, 'Code execution language lookup');
      if (Array.isArray(langs)) {
        const active = langs.filter((l) => typeof l.id === 'number' && !l.is_archived);
        const extractVersion = (name: string): number => {
          const m = name.match(/(\d+(?:\.\d+)?)/);
          return m ? Number(m[1]) : 0;
        };
        const pick = (patterns: RegExp[]) => {
          for (const pat of patterns) {
            const matches = active
              .filter((l) => typeof l.name === 'string' && pat.test(l.name))
              .sort((a, b) => extractVersion(a.name || '') - extractVersion(b.name || ''));
            if (matches.length > 0) {
              return matches[matches.length - 1].id as number;
            }
          }
          return null;
        };

        resolved.java = pick([/^Java\s*\(OpenJDK/i, /^Java\b/i]) ?? resolved.java;
        resolved.cpp = pick([/^C\+\+\s*\(GCC/i, /^C\+\+/i]) ?? resolved.cpp;
        resolved.javascript =
          pick([/^JavaScript\s*\(Node\.js/i, /^JavaScript\b/i]) ?? resolved.javascript;
        resolved.python = pick([/^Python\s*\(3\./i, /^Python\b/i]) ?? resolved.python;
        languageCache.set(baseUrl, resolved);
      }
    }
  } catch {
    // Fallback to standard Judge0 CE IDs
  }
  return resolved;
}

export function mapJudge0SubmissionToResult(
  id: string,
  sub: Judge0SubmissionResponse,
  memoryLimitKb?: number
): Judge0CaseResult {
  const stdout = decodeBase64(sub.stdout);
  const stderr = decodeBase64(sub.stderr);
  const compileOutput = decodeBase64(sub.compile_output);
  const message = decodeBase64(sub.message);

  const statusId = sub.status?.id ?? 0;
  const statusDescription = sub.status?.description ?? 'Unknown';
  const durationMs =
    typeof sub.time === 'string' && Number.isFinite(Number(sub.time))
      ? Math.round(Number(sub.time) * 1000 * 100) / 100
      : 0;
  const memoryKb = typeof sub.memory === 'number' ? sub.memory : null;

  const compileError = statusId === 6;
  const timedOut = statusId === 5;
  // Memory limits below 512 MB are not enforced by this runner; never report <512 MB peak comparisons as exact verdicts.
  const exceedsEnforcedLimit =
    typeof memoryLimitKb === 'number' &&
    memoryLimitKb >= ENFORCED_MEMORY_MIN_KB &&
    memoryKb !== null &&
    memoryKb > memoryLimitKb;
  const memoryLimitExceeded =
    exceedsEnforcedLimit ||
    /memory limit/i.test(statusDescription) ||
    /bad_alloc|OutOfMemoryError/i.test(stderr);

  let error: string | null = null;
  if (compileError) {
    error = compileOutput.trim() || statusDescription;
  } else if (timedOut) {
    error = `Time Limit Exceeded (${statusDescription})`;
  } else if (memoryLimitExceeded) {
    error = `Memory Limit Exceeded (${memoryKb ?? '?'} KB reported; approximate — limits below 512 MB are not enforced)`;
  } else if (statusId !== 3 && statusId !== 4) {
    const parts = [statusDescription, stderr.trim(), message.trim()].filter(Boolean);
    error = parts.join('\n') || `Runtime Error (status ${statusId})`;
  }

  return {
    id,
    stdout,
    stderr,
    compileOutput,
    error,
    compileError,
    timedOut,
    memoryLimitExceeded,
    memoryApproximate: true,
    durationMs,
    memoryKb,
    statusId,
    statusDescription,
  };
}

function isQuotaStatus(status: number, bodyText: string): boolean {
  if (status === 429) return true;
  return /quota|rate\s*limit|exceeded.*monthly|too many requests|limit reached/i.test(
    bodyText
  );
}

function sendTransientFailure(
  res: ApiResLike,
  status: number,
  bodyText: string,
  context: string
) {
  if (isQuotaStatus(status, bodyText)) {
    return res.status(429).json({
      error:
        'The code execution service is busy or out of quota. Wait a short while and try again.',
      quotaExhausted: true,
    });
  }
  if (status === 502 || status === 503 || status === 504) {
    return res.status(503).json({
      error: `The code execution service is temporarily unavailable (${status} during ${context}). Your code was not judged — please try again shortly.`,
      serviceUnavailable: true,
    });
  }
  const cleanSnippet = bodyText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
  return res.status(502).json({
    error: `Code execution service error (${status} during ${context})${cleanSnippet ? `: ${cleanSnippet}` : '.'}`,
    serviceUnavailable: true,
  });
}

export default async function handler(req: ApiReqLike, res: ApiResLike) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const ip = extractClientIp(req.headers);

  if (isRateLimited(ip)) {
    return res.status(429).json({
      error: 'Too many execution requests. Wait a minute and try again.',
      quotaExhausted: true,
    });
  }

  const body = parseJsonBodyWithLimit(req, res, MAX_REQUEST_BYTES);
  if (!body) return;

  const rawUrl = process.env.JUDGE0_API_URL?.trim();
  if (!rawUrl) {
    return res.status(500).json({
      error:
        'The remote code runner is not configured on this server yet. Python still runs directly in your browser.',
    });
  }
  const baseUrl = rawUrl.replace(/\/+$/, '');
  const apiKey = process.env.JUDGE0_API_KEY?.trim() || '';
  const language = body.language as SupportedLanguage;
  if (!['python', 'cpp', 'java', 'javascript'].includes(language)) {
    return res.status(400).json({ error: 'Unsupported execution language.' });
  }

  const code = typeof body.code === 'string' ? body.code : '';
  if (!code.trim() || code.length > MAX_CODE_CHARS) {
    return res.status(400).json({
      error: `Source code must be between 1 and ${MAX_CODE_CHARS} characters.`,
    });
  }

  const action = body.action === 'compile' ? 'compile' : 'run_batch';
  const rawCases =
    action === 'compile'
      ? [{ id: 'compile-check', stdin: '' }]
      : Array.isArray(body.cases)
        ? body.cases
        : [];

  if (rawCases.length === 0 || rawCases.length > MAX_BATCH_CASES) {
    return res.status(400).json({
      error: `Provide between 1 and ${MAX_BATCH_CASES} test cases per batch.`,
    });
  }

  const cases: BatchCaseInput[] = [];
  for (let i = 0; i < rawCases.length; i++) {
    const item = rawCases[i] as Record<string, unknown>;
    const stdin = typeof item?.stdin === 'string' ? item.stdin : '';
    if (stdin.length > MAX_STDIN_CHARS) {
      return res.status(400).json({ error: 'Test input exceeds maximum size.' });
    }
    cases.push({
      id: typeof item?.id === 'string' ? item.id : `case-${i}`,
      stdin,
    });
  }

  const rawLimit = typeof body.timeLimitSec === 'number' ? body.timeLimitSec : 1;
  const cpuTimeLimit = Number.isFinite(rawLimit)
    ? Math.max(0.25, Math.min(10, rawLimit))
    : 1;
  const wallTimeLimit = Math.min(15, Math.max(cpuTimeLimit + 2, cpuTimeLimit * 2));
  const rawMemLimitKb =
    typeof body.memoryLimitKb === 'number' && Number.isFinite(body.memoryLimitKb)
      ? Math.trunc(body.memoryLimitKb)
      : undefined;
  // Do not pass memory_limit below 512 MB since hosted service does not enforce smaller limits.
  const enforcedMemoryLimitKb =
    rawMemLimitKb !== undefined && rawMemLimitKb >= ENFORCED_MEMORY_MIN_KB
      ? Math.min(1_048_576, rawMemLimitKb)
      : undefined;

  let headers: Record<string, string>;
  try {
    headers = buildJudge0Headers(baseUrl, apiKey);
  } catch {
    return res.status(500).json({ error: 'The remote code runner URL configuration is invalid.' });
  }

  const host = new URL(baseUrl).hostname.toLowerCase();
  if ((host === 'rapidapi.com' || host.endsWith('.rapidapi.com')) && !apiKey) {
    return res.status(500).json({
      error: 'The remote code runner credentials are not configured on this server.',
    });
  }

  try {
    const langIds = await resolveLanguageIds(baseUrl, headers);
    const languageId = langIds[language];
    const normalizedCode =
      language === 'java' ? reorderJavaForSingleFileRunner(code) : code;

    const submissionsPayload = {
      submissions: cases.map((c) => ({
        language_id: languageId,
        source_code: encodeBase64(normalizedCode),
        stdin: encodeBase64(c.stdin),
        cpu_time_limit: cpuTimeLimit,
        wall_time_limit: wallTimeLimit,
        ...(enforcedMemoryLimitKb ? { memory_limit: enforcedMemoryLimitKb } : {}),
      })),
    };

    const submitRes = await fetchWithRetry(
      `${baseUrl}/submissions/batch?base64_encoded=true`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(submissionsPayload),
      }
    );

    if (!submitRes.ok) {
      const errText = await submitRes.text();
      return sendTransientFailure(res, submitRes.status, errText, 'submission');
    }

    let tokenObjs: Array<{ token?: string }>;
    if (typeof submitRes.text === 'function') {
      const submitText = await submitRes.text();
      try {
        tokenObjs = parseJsonFromResponseText<Array<{ token?: string }>>(
          submitText,
          'Code execution submission'
        );
      } catch {
        return sendTransientFailure(res, submitRes.status || 502, submitText, 'submission (non-JSON response)');
      }
    } else {
      tokenObjs = (await submitRes.json()) as Array<{ token?: string }>;
    }
    if (!Array.isArray(tokenObjs)) {
      return res.status(503).json({
        error: 'Code execution submission failed: upstream service returned an unexpected non-array JSON response.',
        serviceUnavailable: true,
      });
    }
    const tokens = tokenObjs.map((t) => t.token).filter((t): t is string => Boolean(t));
    if (tokens.length !== cases.length) {
      return res.status(503).json({
        error: 'The code execution service returned an incomplete batch response. Try again.',
        serviceUnavailable: true,
      });
    }

    const deadline = Date.now() + POLL_MAX_WAIT_MS;
    let pollDelayMs = 250;
    let latestSubs: Judge0SubmissionResponse[] = [];

    while (Date.now() < deadline) {
      const pollRes = await fetchWithRetry(
        `${baseUrl}/submissions/batch?tokens=${encodeURIComponent(tokens.join(','))}&base64_encoded=true&fields=token,stdout,stderr,compile_output,message,time,memory,status`,
        { method: 'GET', headers }
      );

      if (!pollRes.ok) {
        const errText = await pollRes.text();
        return sendTransientFailure(res, pollRes.status, errText, 'polling');
      }

      let pollData: { submissions?: Judge0SubmissionResponse[] };
      if (typeof pollRes.text === 'function') {
        const pollText = await pollRes.text();
        try {
          pollData = parseJsonFromResponseText<{
            submissions?: Judge0SubmissionResponse[];
          }>(pollText, 'Code execution polling');
        } catch {
          return sendTransientFailure(res, pollRes.status || 502, pollText, 'polling (non-JSON response)');
        }
      } else {
        pollData = (await pollRes.json()) as {
          submissions?: Judge0SubmissionResponse[];
        };
      }
      latestSubs = pollData.submissions ?? [];
      const stillPending =
        latestSubs.length < tokens.length ||
        latestSubs.some((s) => (s.status?.id ?? 0) <= 2);

      if (!stillPending) {
        break;
      }

      await new Promise((r) => setTimeout(r, pollDelayMs));
      pollDelayMs = Math.min(1000, Math.round(pollDelayMs * 1.35));
    }

    if (
      latestSubs.length < tokens.length ||
      latestSubs.some((s) => (s.status?.id ?? 0) <= 2)
    ) {
      return res.status(504).json({
        error: 'The code execution service timed out while running your tests. Please try again.',
        serviceUnavailable: true,
      });
    }

    const tokenToSub = new Map<string, Judge0SubmissionResponse>();
    for (const s of latestSubs) {
      if (s.token) tokenToSub.set(s.token, s);
    }

    const results: Judge0CaseResult[] = cases.map((c, idx) => {
      const sub = tokenToSub.get(tokens[idx]) ?? latestSubs[idx] ?? {};
      return mapJudge0SubmissionToResult(c.id, sub, enforcedMemoryLimitKb);
    });

    return res.status(200).json({ results, languageId });
  } catch (err) {
    return res.status(503).json({
      error:
        err instanceof Error
          ? `Could not reach the code execution service (${err.message}). Your code was not judged.`
          : 'Unexpected code execution service error.',
      serviceUnavailable: true,
    });
  }
}
