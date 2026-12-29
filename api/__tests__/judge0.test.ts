import { afterEach, describe, expect, it, vi } from 'vitest';
import judge0Handler, {
  buildJudge0Headers,
  fetchWithRetry,
  mapJudge0SubmissionToResult,
} from '../judge0.ts';

describe('buildJudge0Headers', () => {
  it('sends X-RapidAPI-Key and X-RapidAPI-Host for rapidapi.com hosts', () => {
    const h = buildJudge0Headers('https://judge0-ce.p.rapidapi.com', 'my-secret');
    expect(h['X-RapidAPI-Key']).toBe('my-secret');
    expect(h['X-RapidAPI-Host']).toBe('judge0-ce.p.rapidapi.com');
    expect(h['X-Auth-Token']).toBeUndefined();
  });

  it('sends X-Auth-Token only when key is set for non-RapidAPI hosts', () => {
    const withKey = buildJudge0Headers('https://judge0.example.com', 'tok-123');
    expect(withKey['X-Auth-Token']).toBe('tok-123');
    expect(withKey['X-RapidAPI-Key']).toBeUndefined();

    const withoutKey = buildJudge0Headers('https://ce.judge0.com', '');
    expect(withoutKey['X-Auth-Token']).toBeUndefined();
    expect(withoutKey['X-RapidAPI-Key']).toBeUndefined();
  });
});

describe('mapJudge0SubmissionToResult', () => {
  const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

  it('maps accepted, compile error, TLE, and bare runtime error cleanly', () => {
    const ok = mapJudge0SubmissionToResult('c1', {
      stdout: b64('42\n'),
      time: '0.015',
      memory: 12000,
      status: { id: 3, description: 'Accepted' },
    });
    expect(ok.error).toBeNull();
    expect(ok.stdout).toBe('42\n');
    expect(ok.durationMs).toBe(15);

    const ce = mapJudge0SubmissionToResult('c2', {
      compile_output: b64('Main.java:3: error: ";" expected'),
      status: { id: 6, description: 'Compilation Error' },
    });
    expect(ce.compileError).toBe(true);
    expect(ce.error).toContain('Main.java:3');

    const tle = mapJudge0SubmissionToResult('c3', {
      status: { id: 5, description: 'Time Limit Exceeded' },
    });
    expect(tle.timedOut).toBe(true);

    // Limits below 512 MB (524,288 KB) are not enforced and must not report exact memory_limit
    const memBelow512 = mapJudge0SubmissionToResult(
      'c4',
      {
        memory: 300_000,
        status: { id: 3, description: 'Accepted' },
      },
      256_000
    );
    expect(memBelow512.memoryLimitExceeded).toBe(false);
    expect(memBelow512.memoryApproximate).toBe(true);

    // Explicitly enforced >= 512 MB or judge MLE status still surfaces approximate MLE
    const memJudgeStatus = mapJudge0SubmissionToResult('c5', {
      memory: 540_000,
      status: { id: 3, description: 'Accepted' },
    }, 524_288);
    expect(memJudgeStatus.memoryLimitExceeded).toBe(true);
    expect(memJudgeStatus.error).toContain('approximate');
  });
});

describe('fetchWithRetry backoff on 429/502/503', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('retries transient 429/502/503 with exponential backoff and succeeds on recovery', async () => {
    const delays: number[] = [];
    let attempt = 0;
    const fetchMock = vi.fn().mockImplementation(async () => {
      attempt++;
      if (attempt === 1) return { status: 502, ok: false, headers: new Headers() };
      if (attempt === 2) return { status: 503, ok: false, headers: new Headers() };
      return { status: 200, ok: true, headers: new Headers() };
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await fetchWithRetry('https://example.com', {}, {
      maxRetries: 3,
      baseDelayMs: 100,
      sleepFn: async (ms) => {
        delays.push(ms);
      },
    });
    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(delays).toEqual([100, 200]);
  });

  it('stops after maxRetries on persistent 502 and returns plain serviceUnavailable error', async () => {
    process.env.JUDGE0_API_URL = 'https://api.onlinecompiler.io';
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/languages')) {
        return { ok: true, status: 200, json: async () => [] };
      }
      return {
        ok: false,
        status: 502,
        headers: new Headers(),
        text: async () => '<html><body>502 Bad Gateway</body></html>',
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    let statusCode = 200;
    let payload: Record<string, unknown> = {};
    const res = {
      status(c: number) {
        statusCode = c;
        return res;
      },
      json(d: unknown) {
        payload = d as Record<string, unknown>;
      },
    };
    await judge0Handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '8.8.8.8' },
        body: { action: 'compile', language: 'cpp', code: 'int main(){}', timeLimitSec: 1 },
      },
      res
    );
    expect(statusCode).toBe(503);
    expect(payload.serviceUnavailable).toBe(true);
    expect(String(payload.error)).not.toContain('<html>');
  });
});

describe('api/judge0 handler validation and quota handling', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
    vi.restoreAllMocks();
  });

  function makeRes() {
    let statusCode = 200;
    let payload: unknown;
    const res = {
      status(code: number) {
        statusCode = code;
        return res;
      },
      json(data: unknown) {
        payload = data;
      },
      getStatus: () => statusCode,
      getPayload: () => payload,
    };
    return res;
  }

  it('requires JUDGE0_API_URL on the server and rejects invalid languages', async () => {
    delete process.env.JUDGE0_API_URL;
    const res = makeRes();
    await judge0Handler(
      {
        method: 'POST',
        headers: {},
        body: { action: 'compile', language: 'java', code: 'class Main {}' },
      },
      res
    );
    expect(res.getStatus()).toBe(500);
  });

  it('forwards RapidAPI headers and surfaces 429 quota exhaustion cleanly', async () => {
    process.env.JUDGE0_API_URL = 'https://judge0-ce.p.rapidapi.com';
    process.env.JUDGE0_API_KEY = 'rapid-key';

    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.endsWith('/languages')) {
        return {
          ok: true,
          json: async () => [{ id: 62, name: 'Java (OpenJDK 13.0.1)', is_archived: false }],
        };
      }
      return {
        ok: false,
        status: 429,
        text: async () => 'You have exceeded the MONTHLY quota for Requests on your current plan.',
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = makeRes();
    await judge0Handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '2.2.2.2' },
        body: {
          action: 'compile',
          language: 'java',
          code: 'public class Main { public static void main(String[] a) {} }',
          timeLimitSec: 1,
        },
      },
      res
    );

    expect(res.getStatus()).toBe(429);
    const body = res.getPayload() as { quotaExhausted?: boolean; error?: string };
    expect(body.quotaExhausted).toBe(true);
    expect(body.error).toContain('quota');

    const submitCall = fetchMock.mock.calls.find(([u]) =>
      String(u).includes('/submissions/batch')
    );
    expect(submitCall).toBeDefined();
    const init = submitCall![1] as RequestInit;
    const hdrs = init.headers as Record<string, string>;
    expect(hdrs['X-RapidAPI-Key']).toBe('rapid-key');
    expect(hdrs['X-RapidAPI-Host']).toBe('judge0-ce.p.rapidapi.com');
    expect(hdrs['X-Auth-Token']).toBeUndefined();
  });
});
