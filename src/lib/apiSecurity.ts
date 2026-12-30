// Shared request size and per-IP rate limiting helpers for serverless API routes.

export interface ApiReqLike {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
}

export interface ApiResLike {
  status: (code: number) => ApiResLike;
  json: (data: unknown) => void;
}

export function extractClientIp(
  headers: Record<string, string | string[] | undefined>
): string {
  const forwarded = headers['x-forwarded-for'] ?? headers['x-real-ip'];
  const raw = Array.isArray(forwarded)
    ? forwarded[0]
    : forwarded?.split(',')[0]?.trim();
  return raw || 'local';
}

export function createRateLimiter(maxRequests: number, windowMs = 60_000) {
  const hits = new Map<string, number[]>();

  return function isRateLimited(ip: string): boolean {
    const now = Date.now();
    // Bound in-memory tracking map size across long-lived warm serverless instances
    if (hits.size > 1000) {
      for (const [key, ts] of hits.entries()) {
        if (ts.every((t) => now - t >= windowMs)) {
          hits.delete(key);
        }
      }
    }

    const active = (hits.get(ip) || []).filter((t) => now - t < windowMs);
    if (active.length >= maxRequests) {
      hits.set(ip, active);
      return true;
    }
    active.push(now);
    hits.set(ip, active);
    return false;
  };
}

/**
 * Parse and validate a JSON request body while strictly enforcing a byte-size ceiling.
 */
const textEncoder = new TextEncoder();

function utf8ByteLength(text: string): number {
  return textEncoder.encode(text).byteLength;
}

export function parseJsonBodyWithLimit(
  req: ApiReqLike,
  res: ApiResLike,
  maxBytes: number
): Record<string, unknown> | null {
  const rawContentLen = req.headers['content-length'];
  const contentLenStr = Array.isArray(rawContentLen)
    ? rawContentLen[0]
    : rawContentLen;
  if (contentLenStr) {
    const len = Number(contentLenStr);
    if (Number.isFinite(len) && len > maxBytes) {
      res.status(413).json({ error: 'Request payload is too large.' });
      return null;
    }
  }

  let bodyBytes = 0;
  let parsed: unknown;
  try {
    if (typeof req.body === 'string') {
      bodyBytes = utf8ByteLength(req.body);
      if (bodyBytes > maxBytes) {
        res.status(413).json({ error: 'Request payload is too large.' });
        return null;
      }
      parsed = JSON.parse(req.body);
    } else if (req.body && typeof req.body === 'object') {
      bodyBytes = utf8ByteLength(JSON.stringify(req.body));
      if (bodyBytes > maxBytes) {
        res.status(413).json({ error: 'Request payload is too large.' });
        return null;
      }
      parsed = req.body;
    } else {
      res.status(400).json({ error: 'Request body must be a JSON object.' });
      return null;
    }
  } catch {
    res.status(400).json({ error: 'Invalid JSON request body.' });
    return null;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    res.status(400).json({ error: 'Request body must be a JSON object.' });
    return null;
  }

  return parsed as Record<string, unknown>;
}
