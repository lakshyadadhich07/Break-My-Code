import { afterEach, describe, expect, it } from 'vitest';
import extractHandler from '../extract.ts';
import planTestsHandler from '../plan-tests.ts';
import coachHandler from '../coach.ts';
import judge0Handler from '../judge0.ts';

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

const ENV_VAR_NAMES = [
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'JUDGE0_API_URL',
  'JUDGE0_API_KEY',
];

describe('4E /api route size limits, rate limits, and env-var scrubbing', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('never leaks environment variable names in missing-config error responses', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.JUDGE0_API_URL;
    delete process.env.JUDGE0_API_KEY;

    const r1 = makeRes();
    await extractHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.0.0.1' }, body: { question: 'Sum n numbers' } },
      r1
    );
    const r2 = makeRes();
    await planTestsHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.2' },
        body: { inputFormatAndConstraints: '1 <= n <= 10', outputFormat: 'int' },
      },
      r2
    );
    const r3 = makeRes();
    await coachHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.3' },
        body: { mode: 'hint1', studentCode: 'print(1)' },
      },
      r3
    );
    const r4 = makeRes();
    await judge0Handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.4' },
        body: { action: 'compile', language: 'java', code: 'public class Main {}' },
      },
      r4
    );

    const rapidRes = makeRes();
    process.env.JUDGE0_API_URL = 'https://judge0-ce.p.rapidapi.com';
    await judge0Handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.0.5' },
        body: { action: 'compile', language: 'java', code: 'public class Main {}' },
      },
      rapidRes
    );

    for (const r of [r1, r2, r3, r4, rapidRes]) {
      expect(r.getStatus()).toBe(500);
      const text = JSON.stringify(r.getPayload());
      for (const name of ENV_VAR_NAMES) {
        expect(text).not.toContain(name);
      }
      expect(text).not.toContain('.env');
    }
  });

  it('rejects oversized payloads with 413 on every /api route', async () => {
    process.env.GEMINI_API_KEY = 'k';
    process.env.JUDGE0_API_URL = 'https://api.onlinecompiler.io';

    const oversizeSmall = JSON.stringify({ payload: 'a'.repeat(140 * 1024) });
    const r1 = makeRes();
    await extractHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.0.1.1' }, body: oversizeSmall },
      r1
    );
    expect(r1.getStatus()).toBe(413);

    const r2 = makeRes();
    await planTestsHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.0.1.2' }, body: oversizeSmall },
      r2
    );
    expect(r2.getStatus()).toBe(413);

    const r3 = makeRes();
    await coachHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.0.1.3' }, body: oversizeSmall },
      r3
    );
    expect(r3.getStatus()).toBe(413);

    const r4 = makeRes();
    await judge0Handler(
      {
        method: 'POST',
        headers: {
          'x-forwarded-for': '10.0.1.4',
          'content-length': String(4 * 1024 * 1024),
        },
        body: { action: 'compile', language: 'java', code: 'class Main {}' },
      },
      r4
    );
    expect(r4.getStatus()).toBe(413);
  });

  it('enforces per-IP rate limits across all four /api routes', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.JUDGE0_API_URL;

    // /api/extract (limit 20)
    for (let i = 0; i < 20; i++) {
      await extractHandler(
        { method: 'POST', headers: { 'x-forwarded-for': '10.0.2.1' }, body: { question: 'q' } },
        makeRes()
      );
    }
    const rExt = makeRes();
    await extractHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.0.2.1' }, body: { question: 'q' } },
      rExt
    );
    expect(rExt.getStatus()).toBe(429);

    // /api/plan-tests (limit 20)
    for (let i = 0; i < 20; i++) {
      await planTestsHandler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '10.0.2.2' },
          body: { inputFormatAndConstraints: 'n', outputFormat: 'int' },
        },
        makeRes()
      );
    }
    const rPlan = makeRes();
    await planTestsHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.2.2' },
        body: { inputFormatAndConstraints: 'n', outputFormat: 'int' },
      },
      rPlan
    );
    expect(rPlan.getStatus()).toBe(429);

    // /api/coach (limit 20)
    for (let i = 0; i < 20; i++) {
      await coachHandler(
        { method: 'POST', headers: { 'x-forwarded-for': '10.0.2.3' }, body: { mode: 'hint1' } },
        makeRes()
      );
    }
    const rCoach = makeRes();
    await coachHandler(
      { method: 'POST', headers: { 'x-forwarded-for': '10.0.2.3' }, body: { mode: 'hint1' } },
      rCoach
    );
    expect(rCoach.getStatus()).toBe(429);

    // /api/judge0 (limit 40)
    for (let i = 0; i < 40; i++) {
      await judge0Handler(
        {
          method: 'POST',
          headers: { 'x-forwarded-for': '10.0.2.4' },
          body: { action: 'compile', language: 'java', code: 'class Main {}' },
        },
        makeRes()
      );
    }
    const rJudge = makeRes();
    await judge0Handler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '10.0.2.4' },
        body: { action: 'compile', language: 'java', code: 'class Main {}' },
      },
      rJudge
    );
    expect(rJudge.getStatus()).toBe(429);
  });
});
