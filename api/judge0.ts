// Serverless Judge0 proxy & batch execution handler.
// Keeps JUDGE0_API_URL and JUDGE0_API_KEY strictly on the server.
import { reorderJavaForSingleFileRunner } from '../src/lib/javaReorder.ts';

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

interface ReqLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

interface ResLike {
  status: (code: number) => ResLike;
  json: (data: unknown) => void;
}

const DEFAULT_LANG_IDS: Record<SupportedLanguage, number> = {
  java: 62,
  cpp: 54,
  javascript: 63,
  python: 71,
};

const MAX_CODE_CHARS = 60_000;
const MAX_STDIN_CHARS = 250_000;
const MAX_BATCH_CASES = 20;
const POLL_MAX_WAIT_MS = 25_000;

const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX = 40;
const ipHits = new Map<string, number[]>();
const languageCache = new Map<string, Record<SupportedLanguage, number>>();

function isRateLimited(ip: string): boolean {
  const now = Date.now();
  const timestamps = (ipHits.get(ip) || []).filter(
    (t) => now - t < RATE_LIMIT_WINDOW_MS
  );
  if (timestamps.length >= RATE_LIMIT_MAX) {
    ipHits.set(ip, timestamps);
    return true;
  }
  timestamps.push(now);
  ipHits.set(ip, timestamps);
  return false;
}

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

async function resolveLanguageIds(
  baseUrl: string,
  headers: Record<string, string>
): Promise<Record<SupportedLanguage, number>> {
  const cached = languageCache.get(baseUrl);
  if (cached) return cached;

  const resolved: Record<SupportedLanguage, number> = { ...DEFAULT_LANG_IDS };
  try {
    const res = await fetch(`${baseUrl}/languages`, { headers });
    if (res.ok) {
      const langs = (await res.json()) as Array<{
        id?: number;
        name?: string;
        is_archived?: boolean;
      }>;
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
  const memoryLimitExceeded =
    (typeof memoryLimitKb === 'number' &&
      memoryLimitKb > 0 &&
      memoryKb !== null &&
      memoryKb > memoryLimitKb) ||
    /memory limit/i.test(statusDescription) ||
    /bad_alloc|OutOfMemoryError/i.test(stderr);

  let error: string | null = null;
  if (compileError) {
    error = compileOutput.trim() || statusDescription;
  } else if (timedOut) {
    error = `Time Limit Exceeded (${statusDescription})`;
  } else if (memoryLimitExceeded) {
    error = `Memory Limit Exceeded (${memoryKb ?? '?'} KB)`;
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

export default async function handler(req: ReqLike, res: ResLike) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const forwarded = req.headers['x-forwarded-for'];
  const ip = Array.isArray(forwarded)
    ? forwarded[0]
    : forwarded?.split(',')[0]?.trim() || 'local';

  if (isRateLimited(ip)) {
    return res.status(429).json({
      error: 'Too many execution requests. Wait a minute and try again.',
      quotaExhausted: true,
    });
  }

  const rawUrl = process.env.JUDGE0_API_URL?.trim();
  if (!rawUrl) {
    return res.status(500).json({
      error:
        'Server is missing JUDGE0_API_URL. Add JUDGE0_API_URL (and JUDGE0_API_KEY if needed) to .env.',
    });
  }
  const baseUrl = rawUrl.replace(/\/+$/, '');
  const apiKey = process.env.JUDGE0_API_KEY?.trim() || '';

  let parsedBody: unknown;
  try {
    parsedBody = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
  } catch {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }

  if (!parsedBody || typeof parsedBody !== 'object' || Array.isArray(parsedBody)) {
    return res.status(400).json({ error: 'Request body must be a JSON object.' });
  }

  const body = parsedBody as Record<string, unknown>;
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
  const memoryLimitKb =
    typeof body.memoryLimitKb === 'number' && Number.isFinite(body.memoryLimitKb)
      ? Math.max(16_384, Math.min(512_000, Math.trunc(body.memoryLimitKb)))
      : undefined;

  let headers: Record<string, string>;
  try {
    headers = buildJudge0Headers(baseUrl, apiKey);
  } catch {
    return res.status(500).json({ error: 'JUDGE0_API_URL is not a valid URL.' });
  }

  const host = new URL(baseUrl).hostname.toLowerCase();
  if ((host === 'rapidapi.com' || host.endsWith('.rapidapi.com')) && !apiKey) {
    return res.status(500).json({
      error: 'JUDGE0_API_KEY is required when using a RapidAPI Judge0 endpoint.',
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
        ...(memoryLimitKb ? { memory_limit: memoryLimitKb } : {}),
      })),
    };

    const submitRes = await fetch(
      `${baseUrl}/submissions/batch?base64_encoded=true`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify(submissionsPayload),
      }
    );

    if (!submitRes.ok) {
      const errText = await submitRes.text();
      if (isQuotaStatus(submitRes.status, errText)) {
        return res.status(429).json({
          error:
            'Execution quota is used up on Judge0. Wait for quota reset or check your API key.',
          quotaExhausted: true,
        });
      }
      return res.status(502).json({
        error: `Judge0 submission failed (${submitRes.status}): ${errText.slice(0, 400)}`,
      });
    }

    const tokenObjs = (await submitRes.json()) as Array<{ token?: string }>;
    const tokens = tokenObjs.map((t) => t.token).filter((t): t is string => Boolean(t));
    if (tokens.length !== cases.length) {
      return res.status(502).json({
        error: 'Judge0 did not return tokens for all submitted test cases.',
      });
    }

    const deadline = Date.now() + POLL_MAX_WAIT_MS;
    let pollDelayMs = 250;
    let latestSubs: Judge0SubmissionResponse[] = [];

    while (Date.now() < deadline) {
      const pollRes = await fetch(
        `${baseUrl}/submissions/batch?tokens=${encodeURIComponent(tokens.join(','))}&base64_encoded=true&fields=token,stdout,stderr,compile_output,message,time,memory,status`,
        { method: 'GET', headers }
      );

      if (!pollRes.ok) {
        const errText = await pollRes.text();
        if (isQuotaStatus(pollRes.status, errText)) {
          return res.status(429).json({
            error:
              'Execution quota is used up while waiting for Judge0 results.',
            quotaExhausted: true,
          });
        }
        return res.status(502).json({
          error: `Judge0 poll failed (${pollRes.status}): ${errText.slice(0, 400)}`,
        });
      }

      const pollData = (await pollRes.json()) as {
        submissions?: Judge0SubmissionResponse[];
      };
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
        error: 'Judge0 execution timed out while waiting in queue.',
      });
    }

    const tokenToSub = new Map<string, Judge0SubmissionResponse>();
    for (const s of latestSubs) {
      if (s.token) tokenToSub.set(s.token, s);
    }

    const results: Judge0CaseResult[] = cases.map((c, idx) => {
      const sub = tokenToSub.get(tokens[idx]) ?? latestSubs[idx] ?? {};
      return mapJudge0SubmissionToResult(c.id, sub, memoryLimitKb);
    });

    return res.status(200).json({ results, languageId });
  } catch (err) {
    return res.status(500).json({
      error: err instanceof Error ? err.message : 'Unexpected Judge0 error',
    });
  }
}
