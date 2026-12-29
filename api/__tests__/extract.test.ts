import { afterEach, describe, expect, it, vi } from 'vitest';
import extractHandler from '../extract.ts';

describe('api/extract serverless handler', () => {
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

  it('rejects missing question or oversized bodies cleanly', async () => {
    process.env.GEMINI_API_KEY = 'test-key';
    const resEmpty = makeRes();
    await extractHandler(
      { method: 'POST', headers: {}, body: { question: '   ' } },
      resEmpty
    );
    expect(resEmpty.getStatus()).toBe(400);

    const resHuge = makeRes();
    await extractHandler(
      { method: 'POST', headers: {}, body: { question: 'x'.repeat(30_005) } },
      resHuge
    );
    expect(resHuge.getStatus()).toBe(400);
  });

  it('calls gemini-3.5-flash-lite by default without temperature and wraps question as data', async () => {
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
                    inputFormatAndConstraints: '1 <= n <= 2*10^5',
                    outputFormat: 'One integer',
                    timeLimitSec: 1,
                    ambiguities: [],
                    examplesDetected: false,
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
    await extractHandler(
      {
        method: 'POST',
        headers: { 'x-forwarded-for': '1.2.3.4' },
        body: { question: 'Find max sum. 1 <= n <= 2*10^5.' },
      },
      res
    );

    expect(res.getStatus()).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('gemini-3.5-flash-lite:generateContent');
    const reqBody = JSON.parse(String(init.body));
    expect(reqBody.generationConfig.temperature).toBeUndefined();
    expect(reqBody.contents[0].parts[0].text).toContain('<QUESTION_DATA>');
  });
});
