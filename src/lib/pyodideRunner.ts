export type WorkerStatus = 'idle' | 'loading' | 'ready' | 'error';

export interface RunResult {
  stdout: string;
  stderr: string;
  error: string | null;
  timedOut: boolean;
  durationMs: number;
}

type StatusListener = (status: WorkerStatus, error?: string) => void;

class PyodideRunner {
  private worker: Worker | null = null;
  private status: WorkerStatus = 'idle';
  private statusListeners = new Set<StatusListener>();
  private pending: {
    id: string;
    resolve: (res: RunResult) => void;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;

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

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(
        new URL('../workers/pyodideWorker.ts', import.meta.url),
        { type: 'module' }
      );
      this.worker.onmessage = (event) => {
        const data = event.data;
        if (data.type === 'status') {
          this.setStatus(data.status, data.error);
          return;
        }
        if (data.type === 'result' && this.pending && data.id === this.pending.id) {
          clearTimeout(this.pending.timer);
          const { resolve } = this.pending;
          this.pending = null;
          resolve({
            stdout: data.stdout,
            stderr: data.stderr,
            error: data.error,
            timedOut: false,
            durationMs: data.durationMs,
          });
        }
      };
      this.worker.onerror = (err) => {
        this.setStatus('error', err.message || 'Worker crashed');
        if (this.pending) {
          clearTimeout(this.pending.timer);
          const { resolve } = this.pending;
          this.pending = null;
          resolve({
            stdout: '',
            stderr: '',
            error: err.message || 'Worker crashed',
            timedOut: false,
            durationMs: 0,
          });
        }
      };
    }
    return this.worker;
  }

  public warmup(): void {
    const worker = this.ensureWorker();
    if (this.status === 'idle') {
      worker.postMessage({ type: 'init' });
    }
  }

  public terminate(): void {
    if (this.pending) {
      clearTimeout(this.pending.timer);
      this.pending = null;
    }
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
      this.setStatus('idle');
    }
  }

  public run(code: string, stdin: string, timeoutMs = 2500): Promise<RunResult> {
    return new Promise((resolve) => {
      // If a previous run is somehow still pending, terminate and reset
      if (this.pending) {
        this.terminate();
      }

      const worker = this.ensureWorker();
      const id = crypto.randomUUID();

      const timer = setTimeout(() => {
        if (this.pending && this.pending.id === id) {
          this.pending = null;
          this.terminate();
          resolve({
            stdout: '',
            stderr: '',
            error: `Execution timed out after ${timeoutMs} ms (worker terminated).`,
            timedOut: true,
            durationMs: timeoutMs,
          });
        }
      }, timeoutMs);

      this.pending = { id, resolve, timer };
      worker.postMessage({ id, type: 'run', code, stdin });
    });
  }
}

export const pyodideRunner = new PyodideRunner();
