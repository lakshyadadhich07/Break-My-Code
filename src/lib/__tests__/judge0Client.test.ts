import { afterEach, describe, expect, it, vi } from 'vitest';
import { Judge0QuotaError, Judge0SessionRunner } from '../judge0Client.ts';

describe('Judge0SessionRunner batching, caching, and quota limits', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('caches repeated runs and compile checks without spending extra quota', async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init: RequestInit) => {
      const parsed = JSON.parse(String(init.body)) as {
        action: string;
        cases?: Array<{ id: string; stdin: string }>;
      };
      if (parsed.action === 'compile') {
        return {
          ok: true,
          json: async () => ({
            results: [
              {
                id: 'compile-check',
                stdout: '',
                stderr: '',
                compileOutput: '',
                error: null,
                compileError: false,
                timedOut: false,
                memoryLimitExceeded: false,
                durationMs: 0,
                memoryKb: 1024,
                statusId: 3,
                statusDescription: 'Accepted',
              },
            ],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          results: (parsed.cases || []).map((c) => ({
            id: c.id,
            stdout: `out:${c.stdin}`,
            stderr: '',
            compileOutput: '',
            error: null,
            compileError: false,
            timedOut: false,
            memoryLimitExceeded: false,
            durationMs: 12,
            memoryKb: 2048,
            statusId: 3,
            statusDescription: 'Accepted',
          })),
        }),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    const runner = new Judge0SessionRunner(10);
    await runner.compile('java', 'class Main {}', 1);
    await runner.compile('java', 'class Main {}', 1); // cached

    const batch1 = await runner.runBatch('java', 'class Main {}', ['1', '2', '1'], 1);
    expect(batch1.map((r) => r.stdout)).toEqual(['out:1', 'out:2', 'out:1']);

    const batch2 = await runner.runBatch('java', 'class Main {}', ['2', '1'], 1); // cached
    expect(batch2.map((r) => r.stdout)).toEqual(['out:2', 'out:1']);

    expect(fetchMock).toHaveBeenCalledTimes(2); // 1 compile + 1 batch of ['1', '2']
    expect(runner.getQuotaStatus().used).toBe(3); // 1 compile + 2 unique inputs
    expect(runner.getQuotaStatus().remaining).toBe(7);
  });

  it('throws Judge0QuotaError cleanly when session quota is used up', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          results: [
            {
              id: '0',
              stdout: 'ok',
              stderr: '',
              compileOutput: '',
              error: null,
              compileError: false,
              timedOut: false,
              memoryLimitExceeded: false,
              durationMs: 5,
              memoryKb: 1000,
              statusId: 3,
              statusDescription: 'Accepted',
            },
          ],
        }),
      })
    );

    const runner = new Judge0SessionRunner(2);
    await runner.runBatch('cpp', 'int main(){}', ['a', 'b'], 1);

    await expect(runner.runOne('cpp', 'int main(){}', 'c', 1)).rejects.toBeInstanceOf(
      Judge0QuotaError
    );
    expect(runner.getQuotaStatus().exhausted).toBe(true);
  });

  it('marks quota exhausted cleanly on 429 from server', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        json: async () => ({
          quotaExhausted: true,
          error: 'Judge0 quota reached',
        }),
      })
    );

    const runner = new Judge0SessionRunner(20);
    await expect(
      runner.compile('javascript', 'console.log(1)', 1)
    ).rejects.toThrow('Judge0 quota reached');
    expect(runner.getQuotaStatus().exhausted).toBe(true);
  });

  it('cancels cleanly when AbortSignal aborts', async () => {
    const controller = new AbortController();
    controller.abort();
    const runner = new Judge0SessionRunner(10);
    const res = await runner.runBatch('cpp', 'int main(){}', ['1'], 1, controller.signal);
    expect(res[0].cancelled).toBe(true);
  });
});
