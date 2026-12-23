import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshModelsDev, refreshEnabled } from './models-dev-refresh.js';
import type { ModelsDevSnapshotLoadResult } from './models-dev-snapshot-loader.js';
const catalog = Object.fromEntries(
  ['openai', 'anthropic', 'google'].map((id) => [
    id,
    { id, models: { [id]: { id, limit: { output: 16000, context: 128000 } } } },
  ])
);
const raw = JSON.stringify(catalog);
const tag = '"revision"';
const respond = (): Response => new Response(raw, { headers: { etag: tag } });
const publish = vi
  .fn<(value: ModelsDevSnapshotLoadResult) => Promise<void>>()
  .mockResolvedValue(undefined);
const fetcher = vi.fn<typeof fetch>();
let dir: string;
const hour = 3600000;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'nexus-models-'));
  vi.stubGlobal('fetch', fetcher);
  fetcher.mockReset();
  publish.mockClear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
describe('user models.dev refresh', () => {
  it('respects explicit opt out even with discovery enabled', () => {
    vi.stubEnv('NEXUS_DYNAMIC_MODELS', 'true');
    vi.stubEnv('NEXUS_MODELS_DEV_REFRESH', undefined);
    expect(refreshEnabled()).toBe(true);
    vi.stubEnv('NEXUS_MODELS_DEV_REFRESH', 'false');
    expect(refreshEnabled()).toBe(false);
  });
  it('coalesces competing refreshes, reuses a fresh file and revalidates expired data', async () => {
    fetcher
      .mockResolvedValueOnce(respond())
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    await Promise.all([refreshModelsDev(dir, publish, hour), refreshModelsDev(dir, publish, hour)]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]?.[0].entries).toHaveLength(3);
    expect(readFileSync(join(dir, 'models.dev.json'), 'utf8')).toEqual(raw);
    await refreshModelsDev(dir, publish, 8 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('if-none-match')).toBe(tag);
    await refreshModelsDev(dir, publish, 9 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('serves cached entries before a 429 and respects Retry-After', async () => {
    fetcher
      .mockResolvedValueOnce(respond())
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { 'retry-after': '3600' } })
      );
    await refreshModelsDev(dir, publish, hour);
    publish.mockClear();
    await refreshModelsDev(dir, publish, 8 * hour);
    expect(publish).toHaveBeenCalled();
    await refreshModelsDev(dir, publish, 8.5 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('preserves the previous response on an incomplete catalog', async () => {
    fetcher
      .mockResolvedValueOnce(respond())
      .mockResolvedValueOnce(new Response(JSON.stringify({ openai: catalog['openai'] })));
    await refreshModelsDev(dir, publish, hour);
    await expect(refreshModelsDev(dir, publish, 8 * hour)).rejects.toThrow();
    expect(readFileSync(join(dir, 'models.dev.json'), 'utf8')).toBe(raw);
  });
  it('does not revalidate corrupt local bytes with the old ETag', async () => {
    fetcher.mockImplementation(() => Promise.resolve(respond()));
    await refreshModelsDev(dir, publish, hour);
    writeFileSync(join(dir, 'models.dev.json'), '{bad');
    await refreshModelsDev(dir, publish, 2 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).has('if-none-match')).toBe(false);
  });
});
