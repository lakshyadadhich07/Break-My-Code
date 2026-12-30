export interface ParsedApiResponse<T> {
  ok: boolean;
  status: number;
  data: T | null;
  rawText: string;
  errorMessage: string | null;
}

function sanitizeNonJsonSnippet(rawText: string): string {
  return rawText
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 180);
}

/**
 * Strip optional markdown code fences before parsing an upstream LLM/API JSON text body.
 */
export function parseJsonFromResponseText<T = unknown>(
  rawText: string,
  stepName: string
): T {
  const trimmed = rawText.trim();
  const unfenced = trimmed
    .replace(/^```(?:json)?\s*\r?\n?/i, '')
    .replace(/\r?\n?```\s*$/i, '')
    .trim();

  if (!unfenced) {
    throw new Error(
      `${stepName} failed: the service returned an empty non-JSON response.`
    );
  }

  try {
    return JSON.parse(unfenced) as T;
  } catch {
    const snippet = sanitizeNonJsonSnippet(trimmed);
    throw new Error(
      `${stepName} failed: the service returned a non-JSON response${snippet ? ` (${snippet})` : '.'}`
    );
  }
}

/**
 * Read JSON safely from an upstream Response, preferring .text() (so HTML/non-JSON
 * bodies produce clear step-named errors) and falling back to .json() when mocks
 * only implement .json().
 */
export async function readUpstreamJson<T = unknown>(
  res: Response,
  stepName: string
): Promise<T> {
  if (typeof res.text === 'function') {
    const text = await res.text();
    return parseJsonFromResponseText<T>(text, stepName);
  }
  if (typeof res.json === 'function') {
    return (await res.json()) as T;
  }
  throw new Error(`${stepName} failed: unreadable upstream response.`);
}

/**
 * Read a fetch() Response safely so HTML error pages, 502/504 timeouts,
 * or invalid JSON responses produce a clear error naming the failing step.
 */
export async function parseApiJsonResponse<T = Record<string, unknown>>(
  res: Response,
  stepName: string
): Promise<ParsedApiResponse<T>> {
  let rawText = '';
  let data: T | null = null;
  const statusLabel = typeof res.status === 'number' ? `HTTP ${res.status}` : 'error';

  if (typeof res.text === 'function') {
    try {
      rawText = await res.text();
    } catch {
      return {
        ok: false,
        status: res.status,
        data: null,
        rawText: '',
        errorMessage: `${stepName} failed (${statusLabel}): could not read the server response.`,
      };
    }

    try {
      data = rawText.trim() ? (JSON.parse(rawText) as T) : null;
    } catch {
      const snippet = sanitizeNonJsonSnippet(rawText);
      const kindHint =
        res.status === 504 || /timeout|timed out/i.test(rawText)
          ? 'timed out and returned a non-JSON response'
          : 'returned a non-JSON response (for example an HTML error page or gateway error)';
      return {
        ok: false,
        status: res.status,
        data: null,
        rawText,
        errorMessage: `${stepName} failed (${statusLabel}): the server ${kindHint}${snippet ? `: ${snippet}` : '.'}`,
      };
    }
  } else if (typeof res.json === 'function') {
    try {
      data = (await res.json()) as T;
    } catch {
      return {
        ok: false,
        status: res.status,
        data: null,
        rawText: '',
        errorMessage: `${stepName} failed (${statusLabel}): could not parse the server JSON response.`,
      };
    }
  } else {
    return {
      ok: false,
      status: res.status,
      data: null,
      rawText: '',
      errorMessage: `${stepName} failed (${statusLabel}): could not read the server response.`,
    };
  }

  if (!res.ok) {
    const serverError =
      data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      typeof (data as Record<string, unknown>).error === 'string'
        ? ((data as Record<string, unknown>).error as string).trim()
        : '';
    return {
      ok: false,
      status: res.status,
      data,
      rawText,
      errorMessage: serverError || `${stepName} failed (${statusLabel}).`,
    };
  }

  if (data === null || typeof data !== 'object') {
    return {
      ok: false,
      status: res.status,
      data: null,
      rawText,
      errorMessage: `${stepName} failed (${statusLabel}): the server returned an empty or unexpected JSON payload.`,
    };
  }

  return {
    ok: true,
    status: res.status,
    data,
    rawText,
    errorMessage: null,
  };
}
