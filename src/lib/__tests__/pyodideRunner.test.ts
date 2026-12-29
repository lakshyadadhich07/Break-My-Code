import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PyodideRunner, type WorkerLike } from '../pyodideRunner';

interface FakeWorkerController {
  worker: WorkerLike;
  messages: unknown[];
  terminated: boolean;
  emitStatus: (status: 'idle' | 'loading' | 'ready' | 'error', error?: string) => void;
  emitStarted: (id: string) => void;
  emitResult: (id: string, stdout: string, error?: string | null, durationMs?: number) => void;
}

function createMockWorkerFactory(): {
  factory: () => WorkerLike;
  controllers: FakeWorkerController[];
} {
  const controllers: FakeWorkerController[] = [];

  const factory = (): WorkerLike => {
    const controller: FakeWorkerController = {
      messages: [],
      terminated: false,
      emitStatus(status, error) {
        worker.onmessage?.({ data: { type: 'status', status, error } } as MessageEvent);
      },
      emitStarted(id) {
        worker.onmessage?.({ data: { type: 'started', id } } as MessageEvent);
      },
      emitResult(id, stdout, error = null, durationMs = 5) {
        worker.onmessage?.({
          data: { type: 'result', id, stdout, stderr: '', error, durationMs },
        } as MessageEvent);
      },
      worker: {
        onmessage: null,
        onerror: null,
        postMessage(msg: unknown) {
          controller.messages.push(msg);
        },
        terminate() {
          controller.terminated = true;
        },
      },
    };
    const { worker } = controller;
    controllers.push(controller);
    return worker;
  };

  return { factory, controllers };
}

describe('PyodideRunner timer and cancellation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not start the execution timer until runtime reports started', async () => {
    const { factory, controllers } = createMockWorkerFactory();
    const runner = new PyodideRunner(factory, 20_000);

    const runPromise = runner.run('print(1)', '', 100);
    const ctrl = controllers[0];
    const runMsg = ctrl.messages[0] as { id: string; type: string };
    expect(runMsg.type).toBe('run');

    ctrl.emitStatus('loading');
    // Advance well past execution timeout (100ms) while runtime is still initializing
    await vi.advanceTimersByTimeAsync(1500);
    expect(ctrl.terminated).toBe(false);

    // Now runtime finishes loading and actually starts executing
    ctrl.emitStatus('ready');
    ctrl.emitStarted(runMsg.id);

    // Still within execution window (80ms < 100ms)
    await vi.advanceTimersByTimeAsync(80);
    expect(ctrl.terminated).toBe(false);

    ctrl.emitResult(runMsg.id, '1\n', null, 80);
    const res = await runPromise;

    expect(res.timedOut).toBe(false);
    expect(res.cancelled).toBe(false);
    expect(res.error).toBeNull();
    expect(res.stdout).toBe('1\n');
  });

  it('times out after started if execution exceeds timeoutMs', async () => {
    const { factory, controllers } = createMockWorkerFactory();
    const runner = new PyodideRunner(factory, 20_000);

    const runPromise = runner.run('while True: pass', '', 200);
    const ctrl = controllers[0];
    const runMsg = ctrl.messages[0] as { id: string };

    ctrl.emitStatus('ready');
    ctrl.emitStarted(runMsg.id);

    await vi.advanceTimersByTimeAsync(205);
    const res = await runPromise;

    expect(res.timedOut).toBe(true);
    expect(res.error).toContain('200 ms');
    expect(ctrl.terminated).toBe(true);
  });

  it('resolves every pending promise with cancelled=true when terminate() is called during loading or running', async () => {
    const { factory, controllers } = createMockWorkerFactory();
    const runner = new PyodideRunner(factory, 20_000);

    // Case 1: Stop while runtime is still loading
    const p1 = runner.run('print(1)', '', 1000);
    controllers[0].emitStatus('loading');
    runner.terminate();
    const r1 = await p1;
    expect(r1.cancelled).toBe(true);
    expect(controllers[0].terminated).toBe(true);

    // Case 2: Stop mid-execution after started
    const p2 = runner.run('print(2)', '', 1000);
    const runMsg2 = controllers[1].messages[0] as { id: string };
    controllers[1].emitStatus('ready');
    controllers[1].emitStarted(runMsg2.id);
    runner.terminate();
    const r2 = await p2;
    expect(r2.cancelled).toBe(true);
    expect(controllers[1].terminated).toBe(true);
  });

  it('resolves immediately when AbortSignal aborts before or during run', async () => {
    const { factory, controllers } = createMockWorkerFactory();
    const runner = new PyodideRunner(factory, 20_000);

    const preAborted = new AbortController();
    preAborted.abort();
    const rPre = await runner.run('print(1)', '', 500, preAborted.signal);
    expect(rPre.cancelled).toBe(true);
    expect(controllers).toHaveLength(0);

    const midAbort = new AbortController();
    const pMid = runner.run('print(2)', '', 500, midAbort.signal);
    midAbort.abort();
    const rMid = await pMid;
    expect(rMid.cancelled).toBe(true);
    expect(controllers[0].terminated).toBe(true);
  });
});
