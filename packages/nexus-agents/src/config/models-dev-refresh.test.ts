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
    vi.stubEnv('NEXUS_SANDBOX', undefined);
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
    await Promise.all([
      refreshModelsDev(dir, publish, () => hour),
      refreshModelsDev(dir, publish, () => hour),
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]?.[0].entries).toHaveLength(3);
    expect(readFileSync(join(dir, 'models.dev.json'), 'utf8')).toEqual(raw);
    await refreshModelsDev(dir, publish, () => 8 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).get('if-none-match')).toBe(tag);
    await refreshModelsDev(dir, publish, () => 9 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('serves cached entries before a 429 and respects Retry-After', async () => {
    fetcher
      .mockResolvedValueOnce(respond())
      .mockResolvedValueOnce(
        new Response(null, { status: 429, headers: { 'retry-after': '3600' } })
      );
    await refreshModelsDev(dir, publish, () => hour);
    publish.mockClear();
    await refreshModelsDev(dir, publish, () => 8 * hour);
    expect(publish).toHaveBeenCalled();
    await refreshModelsDev(dir, publish, () => 8.5 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('preserves the previous response on an incomplete catalog', async () => {
    fetcher
      .mockResolvedValueOnce(respond())
      .mockResolvedValueOnce(new Response(JSON.stringify({ openai: catalog['openai'] })));
    await refreshModelsDev(dir, publish, () => hour);
    await expect(refreshModelsDev(dir, publish, () => 8 * hour)).rejects.toThrow();
    expect(readFileSync(join(dir, 'models.dev.json'), 'utf8')).toBe(raw);
  });
  it('does not revalidate corrupt local bytes with the old ETag', async () => {
    fetcher.mockImplementation(() => Promise.resolve(respond()));
    await refreshModelsDev(dir, publish, () => hour);
    writeFileSync(join(dir, 'models.dev.json'), '{bad');
    await refreshModelsDev(dir, publish, () => 2 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(new Headers(fetcher.mock.calls[1]?.[1]?.headers).has('if-none-match')).toBe(false);
  });
});

it('does not infer network permission from discovery in a declared sandbox', () => {
  vi.stubEnv('NEXUS_DYNAMIC_MODELS', '1');
  vi.stubEnv('NEXUS_SANDBOX', 'ci-restricted');
  vi.stubEnv('NEXUS_MODELS_DEV_REFRESH', undefined);
  expect(refreshEnabled()).toBe(false);
});

it('keeps last successful validation on a transport failure and updates on 304', async () => {
  const checked = (): unknown =>
    (JSON.parse(readFileSync(join(dir, 'refresh.json'), 'utf8')) as { validatedAt: unknown })
      .validatedAt;
  fetcher
    .mockResolvedValueOnce(respond())
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(new Response(null, { status: 304 }));
  await refreshModelsDev(dir, publish, () => hour);
  expect(checked()).toBe(hour);
  await expect(refreshModelsDev(dir, publish, () => 8 * hour)).rejects.toThrow('offline');
  expect(checked()).toBe(hour);
  await refreshModelsDev(dir, publish, () => 9 * hour);
  expect(checked()).toBe(9 * hour);
});

it('keeps the last catalog after a large partial response affecting every provider', async () => {
  const wider = Object.fromEntries(
    ['openai', 'anthropic', 'google'].map((id) => [
      id,
      {
        id,
        models: Object.fromEntries(
          [1, 2, 3, 4].map((n) => [id + String(n), { id: id + String(n) }])
        ),
      },
    ])
  );
  const prior = JSON.stringify(wider);
  fetcher.mockResolvedValueOnce(new Response(prior)).mockResolvedValueOnce(respond());
  await refreshModelsDev(dir, publish, () => hour);
  await expect(refreshModelsDev(dir, publish, () => 8 * hour)).rejects.toThrow();
  expect(readFileSync(join(dir, 'models.dev.json'), 'utf8')).toBe(prior);
});

it('publishes a newly discovered reply limit and resets the vendor list without a restart', async () => {
  const { getDefaultRegistry, setDefaultRegistry } = await import('./model-registry.js');
  const { setLiveSnapshot } = await import('./models-dev-snapshot-loader.js');
  const { listModelsByVendor, resetModelsDevByVendorCache } =
    await import('./models-dev-by-vendor.js');
  const { voteReplyTokens } = await import('./vote-reply-budget.js');
  const { startModelRefresh } = await import('./models-dev-refresh.js');
  vi.stubEnv('NEXUS_DATA_DIR', dir);
  vi.stubEnv('NEXUS_MODELS_DEV_REFRESH', 'true');
  const { getGlobalRegistry } = await import('../adapters/unified-registry.js');
  const adapters = getGlobalRegistry();
  const registry = getDefaultRegistry();
  const id = 'test-new-variant';
  expect(voteReplyTokens(id, registry, 16000)).toBe(4000);
  expect(listModelsByVendor('openai')).not.toContainEqual({ id });
  fetcher.mockResolvedValueOnce(
    new Response(
      JSON.stringify({
        ...catalog,
        openai: {
          models: {
            ...Object.fromEntries(
              Array.from({ length: 150 }, (_, i) => [String(i), { id: 'fixture' + String(i) }])
            ),
            [id]: { id, limit: { context: 128000, output: 20000 } },
          },
        },
      })
    )
  );
  const loader = await import('./models-dev-snapshot-loader.js');
  const bundled = vi.spyOn(loader, 'loadModelsDevSnapshot');
  const cold = startModelRefresh();
  try {
    expect(bundled).not.toHaveBeenCalled();
    await cold?.localReady;
    expect(voteReplyTokens(id, getDefaultRegistry(), 16000)).toBe(4000);
    await vi.waitFor(
      () => {
        expect(voteReplyTokens(id, getDefaultRegistry(), 16000)).toBe(16000);
      },
      {
        timeout: 5000,
      }
    );
    expect(listModelsByVendor('openai')).toContainEqual({ id });
    expect(getGlobalRegistry()).toBe(adapters);
    // Simulate the next CLI invocation before its first ballot.
    setLiveSnapshot(undefined);
    setDefaultRegistry(registry);
    expect(voteReplyTokens(id, getDefaultRegistry(), 16000)).toBe(4000);
    const warm = startModelRefresh();
    try {
      await warm?.localReady;
      expect(voteReplyTokens(id, getDefaultRegistry(), 16000)).toBe(16000);
      expect(fetcher).toHaveBeenCalledOnce();
    } finally {
      clearInterval(warm?.timer);
    }
  } finally {
    bundled.mockRestore();
    clearInterval(cold?.timer);
    setLiveSnapshot(undefined);
    resetModelsDevByVendorCache();
    setDefaultRegistry(registry);
  }
}, 10000);
it('recovers after interruption between raw replacement and metadata commit', async () => {
  const { createHash } = await import('node:crypto');
  const sha = (s: string): string => createHash('sha256').update(s).digest('hex');
  writeFileSync(join(dir, 'models.dev.json'), raw);
  writeFileSync(
    join(dir, 'refresh.json'),
    JSON.stringify({ digest: sha(raw + ' '), etag: tag, next: 0, pendingDigest: sha(raw) })
  );
  fetcher.mockRejectedValueOnce(new Error('offline'));
  await expect(refreshModelsDev(dir, publish, () => hour)).rejects.toThrow('offline');
  expect(publish).toHaveBeenCalledOnce();
  expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).has('if-none-match')).toBe(false);
});

it('compares a first download with the bundled coverage floor', async () => {
  fetcher.mockResolvedValueOnce(respond());
  await expect(
    refreshModelsDev(
      dir,
      publish,
      () => hour,
      () => 100
    )
  ).rejects.toThrow('contraction');
  expect(publish).not.toHaveBeenCalled();
});

it.each([429, 503])(
  'honors a two-day Retry-After on HTTP %i across restarts and cache loss',
  async (status) => {
    fetcher
      .mockResolvedValueOnce(respond())
      .mockResolvedValueOnce(new Response(null, { status, headers: { 'retry-after': '172800' } }))
      .mockResolvedValueOnce(respond());
    await refreshModelsDev(dir, publish, () => hour);
    await refreshModelsDev(dir, publish, () => 8 * hour);
    await refreshModelsDev(dir, publish, () => 33 * hour);
    rmSync(join(dir, 'models.dev.json'));
    await refreshModelsDev(dir, publish, () => 55 * hour);
    expect(fetcher).toHaveBeenCalledTimes(2);
    await refreshModelsDev(dir, publish, () => 57 * hour);
    expect(fetcher).toHaveBeenCalledTimes(3);
  }
);

it('does not let unrelated additions hide the loss of previously admitted ids', async () => {
  const feed = (offset: number): string =>
    JSON.stringify(
      Object.fromEntries(
        ['openai', 'anthropic', 'google'].map((id) => [
          id,
          {
            id,
            models: Object.fromEntries(
              [0, 1, 2, 3].map((i) => {
                const name = id + String(i === 0 ? 0 : i + offset);
                return [name, { id: name }];
              })
            ),
          },
        ])
      )
    );
  const prior = feed(0);
  fetcher.mockResolvedValueOnce(new Response(prior)).mockResolvedValueOnce(new Response(feed(4)));
  await refreshModelsDev(dir, publish, () => hour);
  await expect(refreshModelsDev(dir, publish, () => 8 * hour)).rejects.toThrow('contraction');
  expect(readFileSync(join(dir, 'models.dev.json'), 'utf8')).toBe(prior);
});

it('starts the retry window at response time even after waiting for cache access', async () => {
  fetcher
    .mockResolvedValueOnce(respond())
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '3600' } }));
  await refreshModelsDev(dir, publish, () => hour);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(8 * hour);
  try {
    publish.mockImplementationOnce(() => {
      clock.mockReturnValue(8 * hour + 4000);
      return Promise.resolve();
    });
    await refreshModelsDev(dir, publish);
    clock.mockReturnValue(9 * hour + 3000);
    await refreshModelsDev(dir, publish);
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    clock.mockRestore();
  }
});

it('uses the bundle size only on cold start and keeps verified user data across upgrades', async () => {
  fetcher.mockResolvedValueOnce(respond());
  await refreshModelsDev(
    dir,
    publish,
    () => hour,
    () => 6
  );
  publish.mockClear();
  await refreshModelsDev(
    dir,
    publish,
    () => hour * 2,
    () => 7
  );
  expect(publish).toHaveBeenCalledOnce();
  expect(fetcher).toHaveBeenCalledOnce();
  fetcher.mockResolvedValueOnce(respond());
  await refreshModelsDev(
    dir,
    publish,
    () => hour * 8,
    () => 7
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('publishes stale data in another process while revalidation is pending', async () => {
  const pending = Promise.withResolvers<Response>();
  fetcher.mockResolvedValueOnce(respond()).mockReturnValueOnce(pending.promise);
  await refreshModelsDev(dir, publish, () => hour);
  const first = refreshModelsDev(dir, publish, () => 8 * hour);
  await vi.waitFor(() => {
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  const other = vi.fn<Parameters<typeof refreshModelsDev>[1]>().mockResolvedValue(undefined);
  const second = refreshModelsDev(dir, other, () => 8 * hour);
  try {
    await vi.waitFor(() => {
      expect(other).toHaveBeenCalled();
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally {
    pending.resolve(new Response(null, { status: 304 }));
    await Promise.all([first, second]);
  }
});

it('tracks each provider separately when providers share the same model IDs', async () => {
  const records = Object.fromEntries(['one', 'two', 'three', 'four'].map((id) => [id, { id }]));
  const prior = JSON.stringify({
    openai: { models: records },
    google: { models: records },
    anthropic: catalog['anthropic'],
  });
  const next = JSON.stringify({
    openai: { models: records },
    google: { models: { one: { id: 'one' } } },
    anthropic: catalog['anthropic'],
  });
  fetcher.mockResolvedValueOnce(new Response(prior)).mockResolvedValueOnce(new Response(next));
  await refreshModelsDev(dir, publish, () => hour);
  await expect(refreshModelsDev(dir, publish, () => 8 * hour)).rejects.toThrow('contraction');
  expect(readFileSync(join(dir, 'models.dev.json'), 'utf8')).toBe(prior);
});
