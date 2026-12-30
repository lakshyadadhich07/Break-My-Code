import { describe, expect, it } from 'vitest';
import {
  parseApiJsonResponse,
  parseJsonFromResponseText,
} from '../apiResponse.ts';

describe('apiResponse non-JSON handling', () => {
  it('names the failing step when server returns an HTML timeout page', async () => {
    const res = new Response(
      '<html><head><title>504 Gateway Time-out</title></head><body><h1>504 Gateway Time-out</h1></body></html>',
      {
        status: 504,
        headers: { 'Content-Type': 'text/html' },
      }
    );
    const parsed = await parseApiJsonResponse(res, 'Test planning');
    expect(parsed.ok).toBe(false);
    expect(parsed.status).toBe(504);
    expect(parsed.data).toBeNull();
    expect(parsed.errorMessage).toContain('Test planning failed (HTTP 504)');
    expect(parsed.errorMessage).toContain('timed out and returned a non-JSON response');
    expect(parsed.errorMessage).toContain('504 Gateway Time-out');
  });

  it('names the failing step when HTTP 200 returns non-JSON text', async () => {
    const res = new Response('<html>An unexpected error occurred</html>', {
      status: 200,
      headers: { 'Content-Type': 'text/html' },
    });
    const parsed = await parseApiJsonResponse(res, 'Question extraction');
    expect(parsed.ok).toBe(false);
    expect(parsed.errorMessage).toContain('Question extraction failed (HTTP 200)');
    expect(parsed.errorMessage).toContain('non-JSON response');
  });

  it('preserves structured server JSON error messages alongside flags', async () => {
    const res = new Response(
      JSON.stringify({
        error: 'The code execution service timed out while running your tests.',
        serviceUnavailable: true,
      }),
      { status: 504, headers: { 'Content-Type': 'application/json' } }
    );
    const parsed = await parseApiJsonResponse<{ serviceUnavailable?: boolean }>(
      res,
      'Code execution'
    );
    expect(parsed.ok).toBe(false);
    expect(parsed.data?.serviceUnavailable).toBe(true);
    expect(parsed.errorMessage).toContain('timed out while running your tests');
  });

  it('strips markdown JSON fences in parseJsonFromResponseText and names step on invalid text', () => {
    const fenced = '```json\n{"supported":true,"count":2}\n```';
    expect(parseJsonFromResponseText(fenced, 'Test planning')).toEqual({
      supported: true,
      count: 2,
    });

    expect(() =>
      parseJsonFromResponseText('<html>502 Bad Gateway</html>', 'Code execution polling')
    ).toThrow(/Code execution polling failed: the service returned a non-JSON response/);
  });
});
