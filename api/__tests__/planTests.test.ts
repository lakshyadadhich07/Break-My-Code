import { afterEach, describe, expect, it, vi } from 'vitest';
import planTestsHandler from '../plan-tests.ts';

describe('api/plan-tests serverless handler', () => {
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

  it('rejects missing inputFormatAndConstraints with 400', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const res = makeRes();
    await planTestsHandler(
      {
        method: 'POST',
        headers: {},
        body: { inputFormatAndConstraints: '   ', outputFormat: 'int' },
      },
      res
    );
    expect(res.getStatus()).toBe(400);
  });

  it('calls gemini-3.5-flash-lite without temperature and validates returned generator & validator', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    delete process.env.GEMINI_MODEL;

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        candidates: [
          {
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    constraintSummary: 'Tree with n nodes and n-1 edges',
                    sizeParam: {
                      name: 'n',
                      min: 2,
                      max: 100000,
                      defaultSmall: 8,
                      defaultStress: 5000,
                    },
                    allowedProfiles: ['min', 'random'],
                    generatorCode: 'def generate(seed, size, profile):\n    return "2\\n1 2"',
                    validatorCode: 'def validate(s):\n    return (True, "ok")',
                    checkerCode: null,
                    bruteForceCode: null,
                    supported: true,
                    unsupportedReason: '',
                    ambiguities: [],
                  }),
                },
              ],
            },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = makeRes();
    await planTestsHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '9.8.7.6' },
        body: {
          inputFormatAndConstraints: 'Line 1: n. Next n-1 lines: edge u v.',
          outputFormat: 'Single integer diameter',
          timeLimitSec: 1,
          mode: 'correct_code',
          studentStyle: 'codeforces',
          correctStyle: 'codeforces',
        },
      },
      res
    );

    expect(res.getStatus()).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('gemini-3.5-flash-lite:generateContent');
    const reqBody = JSON.parse(String(init.body));
    expect(reqBody.generationConfig.temperature).toBeUndefined();
    expect(reqBody.contents[0].parts[0].text).toContain('<PROBLEM_DATA>');

    const out = res.getPayload() as { supported: boolean; sizeParam: { name: string } };
    expect(out.supported).toBe(true);
    expect(out.sizeParam.name).toBe('n');
  });
});
