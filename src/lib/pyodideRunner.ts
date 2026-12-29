export type WorkerStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface RunResult {
  stdout: string;
  stderr: string;
  error: string | null;
  timedOut: boolean;
  cancelled?: boolean;
  compileError?: boolean;
  memoryLimitExceeded?: boolean;
  memoryKb?: number | null;
  durationMs: number;
}

export interface WorkerLike {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage: (msg: unknown) => void;
  terminate: () => void;
}

type StatusListener = (status: WorkerStatus, error?: string) => void;

const DEFAULT_INIT_TIMEOUT_MS = 45_000;

export class PyodideRunner {
  private worker: WorkerLike | null = null;
  private status: WorkerStatus = 'idle';
  private statusListeners = new Set<StatusListener>();
  private workerFactory: () => WorkerLike;
  private initTimeoutMs: number;
  private pending: {
    id: string;
    resolve: (res: RunResult) => void;
    execTimer: ReturnType<typeof setTimeout> | null;
    initTimer: ReturnType<typeof setTimeout> | null;
    timeoutMs: number;
    cleanupAbort: () => void;
  } | null = null;

  constructor(
    workerFactory?: () => WorkerLike,
    initTimeoutMs = DEFAULT_INIT_TIMEOUT_MS
  ) {
    this.workerFactory =
      workerFactory ??
      (() =>
        new Worker(new URL('../workers/pyodideWorker.ts', import.meta.url), {
          type: 'module',
        }));
    this.initTimeoutMs = initTimeoutMs;
  }

  private setStatus(status: WorkerStatus, error?: string) {
    this.status = status;
    this.statusListeners.forEach((cb) => cb(status, error));
  }

  public getStatus(): WorkerStatus {
    return this.status;
  }

  public onStatusChange(cb: StatusListener): () => void {
    this.statusListeners.add(cb);
    cb(this.status);
    return () => {
      this.statusListeners.delete(cb);
    };
  }

  private clearPendingTimers(
    pending: NonNullable<PyodideRunner['pending']>
  ): void {
    if (pending.execTimer !== null) {
      clearTimeout(pending.execTimer);
      pending.execTimer = null;
    }
    if (pending.initTimer !== null) {
      clearTimeout(pending.initTimer);
      pending.initTimer = null;
    }
    pending.cleanupAbort();
  }

  private resolvePending(result: RunResult): void {
    if (!this.pending) return;
    const current = this.pending;
    this.pending = null;
    this.clearPendingTimers(current);
    current.resolve(result);
  }

  private ensureWorker(): WorkerLike {
    if (!this.worker) {
      this.worker = this.workerFactory();
      this.worker.onmessage = (event: MessageEvent) => {
        const data = event.data;
        if (data.type === 'status') {
          this.setStatus(data.status, data.error);
          if (data.status === 'error' && this.pending) {
            this.resolvePending({
              stdout: '',
              stderr: '',
              error: data.error || 'Pyodide failed to load.',
              timedOut: false,
              cancelled: false,
              durationMs: 0,
            });
          }
          return;
        }
        if (data.type === 'started' && this.pending && data.id === this.pending.id) {
          // Start execution timer ONLY once the runtime is ready and execution begins.
          const current = this.pending;
          if (current.initTimer !== null) {
            clearTimeout(current.initTimer);
            current.initTimer = null;
          }
          if (current.execTimer === null) {
            const { id, timeoutMs } = current;
            current.execTimer = setTimeout(() => {
              if (this.pending && this.pending.id === id) {
                this.resolvePending({
                  stdout: '',
                  stderr: '',
                  error: `Execution timed out after ${timeoutMs} ms (worker terminated).`,
                  timedOut: true,
                  cancelled: false,
                  durationMs: timeoutMs,
                });
                this.destroyWorkerOnly();
              }
            }, timeoutMs);
          }
          return;
        }
        if (data.type === 'result' && this.pending && data.id === this.pending.id) {
          this.resolvePending({
            stdout: data.stdout,
            stderr: data.stderr,
            error: data.error,
            timedOut: false,
            cancelled: false,
            durationMs: data.durationMs,
          });
        }
      };
      this.worker.onerror = (err: ErrorEvent) => {
        this.setStatus('error', err.message || 'Worker crashed');
        this.resolvePending({
          stdout: '',
          stderr: '',
          error: err.message || 'Worker crashed',
          timedOut: false,
          cancelled: false,
          durationMs: 0,
        });
      };
    }
    return this.worker;
  }

  private destroyWorkerOnly(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.setStatus('idle');
    }
  }

  public warmup(): void {
    const worker = this.ensureWorker();
    if (this.status === 'idle') {
      worker.postMessage({ type: 'init' });
    }
  }

  public terminate(reason = 'Execution stopped by user.'): void {
    if (this.pending) {
      this.resolvePending({
        stdout: '',
        stderr: '',
        error: reason,
        timedOut: false,
        cancelled: true,
        durationMs: 0,
      });
    }
    this.destroyWorkerOnly();
  }

  public run(
    code: string,
    stdin: string,
    timeoutMs = 2500,
    signal?: AbortSignal
  ): Promise<RunResult> {
    if (signal?.aborted) {
      return Promise.resolve({
        stdout: '',
        stderr: '',
        error: 'Execution stopped by user.',
        timedOut: false,
        cancelled: true,
        durationMs: 0,
      });
    }

    return new Promise((resolve) => {
      // Cancel and resolve any previous pending run cleanly before starting a new one.
      if (this.pending) {
        this.terminate('Superseded by a newer execution.');
      }

      const worker = this.ensureWorker();
      const id = crypto.randomUUID();

      const onAbort = () => {
        if (this.pending && this.pending.id === id) {
          this.terminate('Execution stopped by user.');
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const initTimer =
        this.status === 'ready'
          ? null
          : setTimeout(() => {
              if (this.pending && this.pending.id === id && this.pending.execTimer === null) {
                this.resolvePending({
                  stdout: '',
                  stderr: '',
                  error: `Python runtime initialization timed out after ${this.initTimeoutMs} ms.`,
                  timedOut: true,
                  cancelled: false,
                  durationMs: 0,
                });
                this.destroyWorkerOnly();
              }
            }, this.initTimeoutMs);

      this.pending = {
        id,
        resolve,
        execTimer: null,
        initTimer,
        timeoutMs,
        cleanupAbort: () => {
          signal?.removeEventListener('abort', onAbort);
        },
      };
      worker.postMessage({ id, type: 'run', code, stdin });
    });
  }
}

export const pyodideRunner = new PyodideRunner();
