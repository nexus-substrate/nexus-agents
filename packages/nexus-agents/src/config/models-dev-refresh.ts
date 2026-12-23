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
import { setLiveSnapshot, type ModelsDevSnapshotLoadResult } from './models-dev-snapshot-loader.js';
import { nexusSharedPath } from './nexus-data-dir.js';

const HOUR = 3600000;
const metadata = z.object({
  next: z.number(),
  etag: z.string().max(MAX_CATALOG_ETAG_LENGTH).optional(),
  digest: z.string().optional(),
});
type Metadata = z.infer<typeof metadata>;
type Publish = (s: ModelsDevSnapshotLoadResult) => Promise<void>;
const digest = (raw: string): string => createHash('sha256').update(raw).digest('hex');

export function refreshEnabled(): boolean {
  if (process.env['NEXUS_MODELS_DEV_REFRESH'] !== undefined)
    return parseBoolEnv('NEXUS_MODELS_DEV_REFRESH', false);
  return parseBoolEnv('NEXUS_DYNAMIC_MODELS', false);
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

function project(catalog: ModelsDevCatalog, path: string): ModelsDevSnapshotLoadResult {
  for (const vendor of ['openai', 'anthropic', 'google']) {
    if (!Object.keys(catalog[vendor]?.models ?? {}).length)
      throw new Error('Incomplete models.dev catalog');
  }
  const { admittedEntries: entries, gatewaysByModel } = filterAdmittedModels(catalog, {
    configuredGateways: ['claude', 'codex', 'gemini', 'opencode'],
  });
  entries.forEach(validateEntry);
  return { entries, gatewaysByModel, status: 'loaded', path };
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

function cached(raw: string, path: string): ModelsDevSnapshotLoadResult | undefined {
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
  return (
    (valid !== undefined || previous.digest === undefined) &&
    previous.next > now &&
    previous.next <= now + 24 * HOUR
  );
}

async function update(dir: string, publish: Publish, now: number): Promise<void> {
  const path = join(dir, 'models.dev.json');
  const state = join(dir, 'refresh.json');
  const previous = await readMetadata(state);
  const raw = await read(path, MAX_CATALOG_PAYLOAD_BYTES);
  const valid =
    raw !== undefined && previous.digest === digest(raw) ? cached(raw, path) : undefined;
  if (valid) await publish(valid);
  if (shouldWait(previous, valid, now)) return;
  const prior = valid ? previous : {};
  const defer = (delay: number): Promise<void> =>
    atomic(state, JSON.stringify({ ...prior, next: now + delay }));
  // Reserve a retry window before connecting so short-lived CLIs cannot hammer the API.
  await defer(HOUR / 4);
  const result = await fetchCatalogUpdate(valid ? previous.etag : undefined);
  if (result.status === 429) {
    await defer(Math.min(24 * HOUR, Math.max(HOUR / 4, result.retryAfterMs ?? HOUR)));
    return;
  }
  if (result.status === 304) {
    await defer(6 * HOUR);
    return;
  }
  const snapshot = project(result.catalog, path);
  await atomic(path, result.raw);
  await atomic(
    state,
    JSON.stringify({ digest: digest(result.raw), etag: result.etag, next: now + 6 * HOUR })
  );
  await publish(snapshot);
}

export async function refreshModelsDev(
  dir: string,
  publish: Publish,
  now = Date.now()
): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await withFileLock(join(dir, 'refresh.lock'), () => update(dir, publish, now));
}

export function startModelRefresh(): void {
  if (!refreshEnabled()) return;
  const logger = createLogger({ component: 'models-dev-refresh' });
  let current: ModelsDevSnapshotLoadResult | undefined;
  const publish: Publish = async (snapshot) => {
    if (current && JSON.stringify(current.entries) === JSON.stringify(snapshot.entries)) return;
    const { reloadDefaultRegistry } = await import('./model-registry.js');
    const { resetModelsDevByVendorCache } = await import('./models-dev-by-vendor.js');
    setLiveSnapshot(snapshot);
    resetModelsDevByVendorCache();
    await reloadDefaultRegistry();
    current = snapshot;
  };
  const tick = (): void => {
    void refreshModelsDev(nexusSharedPath('models-dev'), publish).catch((error: unknown) => {
      logger.warn('Catalog refresh failed; keeping available models', {
        kind: error instanceof Error ? error.name : 'unknown',
      });
    });
  };
  tick();
  setInterval(tick, HOUR / 4).unref();
}
