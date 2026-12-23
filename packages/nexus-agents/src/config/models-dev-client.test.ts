import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import { MAX_CATALOG_PAYLOAD_BYTES } from './model-catalog-ssrf.js';
import { fetchCatalog, fetchCatalogUpdate, MODELS_DEV_URL } from './models-dev-client.js';

const raw = '{"vendor":{"models":{"demo":{"id":"demo","cost":{"cache_write":10}}}}}\n';

function respond(response: Response): Mock<typeof fetch> {
  const request = vi.fn<typeof fetch>().mockResolvedValue(response);
  vi.stubGlobal('fetch', request);
  return request;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('models.dev conditional HTTP', () => {
  it('retains the exact price JSON alongside the parsed catalog and response tag', async () => {
    const request = respond(new Response(raw, { headers: { etag: 'W/"v2"' } }));
    const result = await fetchCatalogUpdate('"v1"');
    expect(request).toHaveBeenCalledWith(
      MODELS_DEV_URL,
      expect.objectContaining({
        redirect: 'error',
        headers: { 'If-None-Match': '"v1"' },
      })
    );
    expect(result).toEqual({
      status: 200,
      raw,
      catalog: { vendor: { models: { demo: { id: 'demo', cost: {} } } } },
      etag: 'W/"v2"',
    });
  });

  it('ignores unsafe validators and never accepts a 304 without a usable validator', async () => {
    const request = respond(new Response(null, { status: 304 }));
    await expect(fetchCatalogUpdate('*')).rejects.toThrow(/304/);
    expect(request.mock.calls[0]?.[1]?.headers).toBeUndefined();
    await expect(fetchCatalogUpdate('W/"v1"')).resolves.toEqual({ status: 304 });
    await expect(fetchCatalog()).rejects.toThrow(/304/);
  });

  it('rejects contradictory validators on a 304 and accepts weak equivalence', async () => {
    respond(new Response(null, { status: 304, headers: { etag: 'W/"v2"' } }));
    await expect(fetchCatalogUpdate('"v1"')).rejects.toThrow(/validator mismatch/);
    await expect(fetchCatalogUpdate('"v2"')).resolves.toEqual({ status: 304 });
  });

  it('parses HTTP dates as well as numeric Retry-After delays', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const future = new Date(60000).toUTCString();
    respond(new Response(null, { status: 429, headers: { 'retry-after': future } }));
    await expect(fetchCatalogUpdate()).resolves.toEqual({ status: 429, retryAfterMs: 60000 });
  });

  it.each(['not quoted', '"' + 'x'.repeat(255) + '"'])(
    'drops malformed or oversized server tags',
    async (etag) => {
      respond(new Response(raw, { headers: { etag } }));
      expect(await fetchCatalogUpdate()).not.toHaveProperty('etag');
    }
  );

  it.each([
    ['12', 12000],
    ['0', 0],
    ['-8', undefined],
    ['999999999999999999999999', undefined],
  ] as const)('records Retry-After %s without automatic retries', async (value, retryAfterMs) => {
    const request = respond(new Response(null, { status: 429, headers: { 'Retry-After': value } }));
    expect(await fetchCatalogUpdate()).toEqual({ status: 429, retryAfterMs });
    expect(request).toHaveBeenCalledTimes(1);
    await expect(fetchCatalog()).rejects.toThrow(/429/);
  });

  it.each([206, 302, 503])('rejects HTTP %i', async (status) => {
    respond(new Response(raw, { status }));
    await expect(fetchCatalogUpdate()).rejects.toThrow(String(status));
  });

  it.each(['{}', '{"provider":{"models":{}}}', 'not JSON', '{"provider":"bad"}'])(
    'rejects invalid or empty data %s',
    async (text) => {
      respond(new Response(text));
      await expect(fetchCatalogUpdate()).rejects.toThrow();
    }
  );

  it('bounds streamed bytes even with a small declared content length', async () => {
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(MAX_CATALOG_PAYLOAD_BYTES / 2 + 1));
        controller.enqueue(new Uint8Array(MAX_CATALOG_PAYLOAD_BYTES / 2));
      },
      cancel,
    });
    respond(new Response(stream, { headers: { 'content-length': '42' } }));
    await expect(fetchCatalogUpdate()).rejects.toThrow(/oversized/i);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('aborts a slow fetch at five seconds', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('timeout'));
            });
          })
      )
    );
    const result = expect(fetchCatalogUpdate()).rejects.toThrow('timeout');
    await vi.advanceTimersByTimeAsync(5000);
    await result;
  });
});
