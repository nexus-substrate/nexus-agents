/** Per-user models.dev cache. Only the admitted projection reaches the registry. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, lstat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { createLogger } from '../core/logger.js';
import { withFileLock } from '../utils/file-lock.js';
import { parseBoolEnv } from './defaults-env.js';
import {
  filterAdmittedModels,
  parseModelsDevCatalog,
  type ModelsDevCatalog,
} from './model-catalog-admission.js';
import { MAX_CATALOG_PAYLOAD_BYTES } from './model-catalog-ssrf.js';
import { fetchCatalogUpdate, MAX_CATALOG_ETAG_LENGTH } from './models-dev-client.js';
import {
  loadModelsDevSnapshot,
  setLiveSnapshot,
  type ModelsDevSnapshotLoadResult,
} from './models-dev-snapshot-loader.js';
import { detectSandbox } from './sandbox-detection.js';
import { nexusSharedPath } from './nexus-data-dir.js';

const HOUR = 3600000;
const metadata = z.object({
  next: z.number(),
  rateLimitedUntil: z.number().optional(),
  validatedAt: z.number().optional(),
  etag: z.string().max(MAX_CATALOG_ETAG_LENGTH).optional(),
  digest: z.string().optional(),
  pendingDigest: z.string().optional(),
});
type Metadata = z.infer<typeof metadata>;
type Publish = (s: ModelsDevSnapshotLoadResult) => Promise<void>;
const digest = (raw: string): string => createHash('sha256').update(raw).digest('hex');

export function refreshEnabled(): boolean {
  if (process.env['NEXUS_MODELS_DEV_REFRESH'] !== undefined)
    return parseBoolEnv('NEXUS_MODELS_DEV_REFRESH', false);
  return !detectSandbox().active && parseBoolEnv('NEXUS_DYNAMIC_MODELS', false);
}

function validateEntry(entry: ModelsDevSnapshotLoadResult['entries'][number]): void {
  for (const value of [entry.contextWindow, entry.maxOutputTokens]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
      throw new Error('Invalid model limit');
  }
  if (entry.pricing && (entry.pricing.inputPer1M < 0 || entry.pricing.outputPer1M < 0))
    throw new Error('Invalid model price');
  if (/[\x00-\x1f\x7f]/u.test(entry.id) || entry.id.startsWith('-'))
    throw new Error('Invalid model id');
}

// Compare successive user downloads by identity. The bundled catalog can
// be several releases older, so its cold-start check uses size only.
const coreProviders = ['openai', 'anthropic', 'google'] as const;
type Projection = ModelsDevSnapshotLoadResult & {
  readonly coverage: ReadonlyMap<string, ReadonlySet<string>>;
};

function checkRetention(previous: Projection | undefined, next: Projection): void {
  if (!previous) return;
  for (const [provider, ids] of previous.coverage) {
    const current = next.coverage.get(provider);
    const kept = [...ids].filter((id) => current?.has(id) === true);
    if (kept.length * 2 < ids.size) throw new Error('Unexpected models.dev catalog contraction');
  }
}

function project(catalog: ModelsDevCatalog, path: string, previousSize = 0): Projection {
  const coverage = new Map<string, Set<string>>();
  for (const vendor of coreProviders) {
    const ids = new Set(Object.values(catalog[vendor]?.models ?? {}).map((model) => model.id));
    if (!ids.size) throw new Error('Incomplete models.dev catalog');
    coverage.set(vendor, ids);
  }
  const { admittedEntries: entries, gatewaysByModel } = filterAdmittedModels(catalog, {
    configuredGateways: ['claude', 'codex', 'gemini', 'opencode'],
  });
  if (entries.length * 2 < previousSize)
    throw new Error('Unexpected models.dev catalog contraction');
  entries.forEach(validateEntry);
  coverage.set('all', new Set(entries.map((e) => e.id)));
  return { entries, gatewaysByModel, status: 'loaded', path, coverage };
}

async function atomic(path: string, data: string): Promise<void> {
  const temp = path + '.' + randomUUID();
  await writeFile(temp, data, { mode: 0o600, flag: 'wx' });
  try {
    await rename(temp, path);
  } catch (error) {
    await unlink(temp);
    throw error;
  }
}

async function read(path: string, max: number): Promise<string | undefined> {
  try {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.size > max) return undefined;
    return await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

async function readMetadata(path: string): Promise<Metadata> {
  const data = await read(path, 4096);
  try {
    return metadata.parse(JSON.parse(data ?? '{}'));
  } catch {
    return { next: 0 };
  }
}

function cached(raw: string, path: string): Projection | undefined {
  try {
    const parsed = parseModelsDevCatalog(JSON.parse(raw));
    return parsed.ok ? project(parsed.data, path) : undefined;
  } catch {
    return undefined;
  }
}

function shouldWait(
  previous: Metadata,
  valid: ModelsDevSnapshotLoadResult | undefined,
  now: number
): boolean {
  if ((previous.rateLimitedUntil ?? 0) > now) return true;
  return (
    (valid !== undefined || previous.digest === undefined) &&
    previous.next > now &&
    previous.next <= now + 24 * HOUR
  );
}

// Only reuse a validator with its exact bytes. The pending digest permits
// recovery after the body rename even if the metadata commit never ran.
async function readPrevious(
  path: string,
  state: string
): Promise<{ previous: Metadata; valid?: Projection }> {
  const meta = await readMetadata(state);
  const raw = await read(path, MAX_CATALOG_PAYLOAD_BYTES);
  if (raw === undefined) return { previous: meta };
  const hash = digest(raw);
  if (hash !== meta.digest && hash !== meta.pendingDigest) return { previous: meta };
  const valid = cached(raw, path);
  if (!valid) return { previous: meta };
  const previous = hash === meta.digest ? meta : { digest: hash, next: 0 };
  return { previous, valid };
}

async function update(
  dir: string,
  publish: Publish,
  clock: () => number,
  minimum: () => number
): Promise<void> {
  const path = join(dir, 'models.dev.json');
  const state = join(dir, 'refresh.json');
  const { previous, valid } = await readPrevious(path, state);
  const now = clock();
  if (shouldWait(previous, valid, now)) {
    if (valid) await publish(valid);
    return;
  }
  const prior = valid ? previous : {};
  const defer = (delay: number): Promise<void> =>
    atomic(state, JSON.stringify({ ...prior, next: now + delay }));
  // Reserve a retry window before connecting so short-lived CLIs cannot hammer the API.
  await defer(HOUR / 4);
  const result = await fetchCatalogUpdate(valid ? previous.etag : undefined);
  const checkedAt = clock();
  if ('retryAfterMs' in result) {
    const next = checkedAt + Math.max(HOUR / 4, result.retryAfterMs ?? HOUR);
    await atomic(state, JSON.stringify({ ...prior, next, rateLimitedUntil: next }));
    return;
  }
  if (result.status === 304) {
    await atomic(
      state,
      JSON.stringify({ ...prior, validatedAt: checkedAt, next: checkedAt + 6 * HOUR })
    );
    return;
  }
  const snapshot = project(result.catalog, path, valid?.entries.length ?? minimum());
  checkRetention(valid, snapshot);
  const pendingDigest = digest(result.raw);
  await atomic(state, JSON.stringify({ ...prior, next: now + HOUR / 4, pendingDigest }));
  await atomic(path, result.raw);
  await atomic(
    state,
    JSON.stringify({
      validatedAt: checkedAt,
      digest: pendingDigest,
      etag: result.etag,
      next: checkedAt + 6 * HOUR,
    })
  );
  await publish(snapshot);
}

async function prepareRefresh(
  dir: string,
  publish: Publish,
  clock: () => number = Date.now,
  minimum: () => number = () => 0
): Promise<(() => Promise<void>) | undefined> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // Readers can use a verified body even while a different process fetches.
  // Re-read under the writer lock before deciding whether to contact the API.
  const { previous, valid } = await readPrevious(
    join(dir, 'models.dev.json'),
    join(dir, 'refresh.json')
  );
  if (valid) {
    await publish(valid);
    if (shouldWait(previous, valid, clock())) return;
  }
  return () => withFileLock(join(dir, 'refresh.lock'), () => update(dir, publish, clock, minimum));
}

export async function refreshModelsDev(...args: Parameters<typeof prepareRefresh>): Promise<void> {
  const updateCache = await prepareRefresh(...args);
  await updateCache?.();
}

interface RefreshHandle {
  readonly timer: NodeJS.Timeout;
  /** Resolves after local publication, before waiting for any writer or network. */
  readonly localReady: Promise<void>;
}

export function startModelRefresh(): RefreshHandle | undefined {
  if (!refreshEnabled()) return undefined;
  const minimum = (): number => loadModelsDevSnapshot().entries.length;
  const logger = createLogger({ component: 'models-dev-refresh' });
  let current: ModelsDevSnapshotLoadResult | undefined;
  const publish: Publish = async (snapshot) => {
    if (current && JSON.stringify(current.entries) === JSON.stringify(snapshot.entries)) return;
    const { replaceCatalogMetadata } = await import('./model-registry.js');
    const { resetModelsDevByVendorCache } = await import('./models-dev-by-vendor.js');
    replaceCatalogMetadata(snapshot.entries);
    setLiveSnapshot(snapshot);
    resetModelsDevByVendorCache();

    current = snapshot;
  };
  const warn = (error: unknown): void => {
    logger.warn('Catalog refresh failed; keeping available models', {
      kind: error instanceof Error ? error.name : 'unknown',
    });
  };
  const dir = nexusSharedPath('models-dev');
  const localReady = prepareRefresh(dir, publish, Date.now, minimum)
    .then((updateCache) => {
      void updateCache?.().catch(warn);
    })
    .catch(warn);
  const timer = setInterval(() => {
    void refreshModelsDev(dir, publish, Date.now, minimum).catch(warn);
  }, HOUR / 4).unref();
  return { timer, localReady };
}
