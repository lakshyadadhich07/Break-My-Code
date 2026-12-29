/// <reference lib="webworker" />

interface RunMessage {
  id: string;
  type: 'run';
  code: string;
  stdin: string;
}

interface InitMessage {
  type: 'init';
}

type WorkerInMessage = RunMessage | InitMessage;

interface PyodideInterface {
  runPythonAsync: (code: string) => Promise<unknown>;
  globals: {
    set: (key: string, value: unknown) => void;
    delete: (key: string) => void;
  };
}

let pyodidePromise: Promise<PyodideInterface> | null = null;

async function getPyodide(): Promise<PyodideInterface> {
  if (!pyodidePromise) {
    self.postMessage({ type: 'status', status: 'loading' });
    pyodidePromise = (async () => {
      const { loadPyodide } = await import(
        /* @vite-ignore */ 'https://cdn.jsdelivr.net/pyodide/v0.27.2/full/pyodide.mjs'
      );
      const pyodide: PyodideInterface = await loadPyodide({
        indexURL: 'https://cdn.jsdelivr.net/pyodide/v0.27.2/full/',
      });
      self.postMessage({ type: 'status', status: 'ready' });
      return pyodide;
    })().catch((err) => {
      pyodidePromise = null;
      self.postMessage({
        type: 'status',
        status: 'error',
        error: err instanceof Error ? err.message : String(err),
      });
      throw err;
    });
  }
  return pyodidePromise;
}

self.onmessage = async (event: MessageEvent<WorkerInMessage>) => {
  const msg = event.data;

  if (msg.type === 'init') {
    try {
      await getPyodide();
    } catch {
      // Status error already posted
    }
    return;
  }

  if (msg.type === 'run') {
    const { id, code, stdin } = msg;
    try {
      const pyodide = await getPyodide();
      pyodide.globals.set('__bmc_code__', code);
      pyodide.globals.set('__bmc_stdin__', stdin);

      // Signal that runtime is ready and execution is starting so host starts timeout only now.
      self.postMessage({ id, type: 'started' });

      const start = performance.now();
      const rawResult = await pyodide.runPythonAsync(`
import sys, io, traceback

_orig_stdin = sys.stdin
_orig_stdout = sys.stdout
_orig_stderr = sys.stderr

sys.stdin = io.TextIOWrapper(io.BytesIO(__bmc_stdin__.encode("utf-8")), encoding="utf-8")
_out = io.StringIO()
_err = io.StringIO()
sys.stdout = _out
sys.stderr = _err

_error_msg = None
try:
    _ns = {"__name__": "__main__"}
    exec(compile(__bmc_code__, "<user_code>", "exec"), _ns)
except SystemExit as _se:
    if _se.code not in (None, 0):
        _error_msg = f"Program exited with code {_se.code}"
except Exception:
    _error_msg = traceback.format_exc()
finally:
    sys.stdin = _orig_stdin
    sys.stdout = _orig_stdout
    sys.stderr = _orig_stderr

(_out.getvalue(), _err.getvalue(), _error_msg)
`);
      const durationMs = Math.round((performance.now() - start) * 100) / 100;

      pyodide.globals.delete('__bmc_code__');
      pyodide.globals.delete('__bmc_stdin__');

      // rawResult is a PyProxy tuple; convert to JS array
      const resultTuple = (rawResult as { toJs: () => [string, string, string | null]; destroy?: () => void });
      const [stdout, stderr, error] = resultTuple.toJs();
      if (typeof resultTuple.destroy === 'function') {
        resultTuple.destroy();
      }

      self.postMessage({
        id,
        type: 'result',
        stdout: stdout ?? '',
        stderr: stderr ?? '',
        error: error ?? null,
        durationMs,
      });
    } catch (err) {
      self.postMessage({
        id,
        type: 'result',
        stdout: '',
        stderr: '',
        error: err instanceof Error ? err.message : String(err),
        durationMs: 0,
      });
    }
  }
};
