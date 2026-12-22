/** Shared, opt-in native inventory for both Codex transports. */
import { z } from 'zod';
import { execFile } from 'node:child_process';
import { listModelsForCli } from '../../config/models-dev-by-vendor.js';
import { isDynamicModelsEnabled } from '../../config/register-model-sources.js';
import { createLogger } from '../../core/logger.js';
import { buildChildEnv } from '../subprocess-env.js';
import type { CliModelInfo } from '../types-capability.js';

type Inventory = readonly CliModelInfo[];

const catalog = z.object({ models: z.array(z.unknown()) });
const visibleModel = z.object({
  visibility: z.literal('list'),
  slug: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/),
});

function parseCatalog(stdout: string): Inventory {
  const ids = new Set<string>();
  for (const entry of catalog.parse(JSON.parse(stdout)).models) {
    const model = visibleModel.safeParse(entry);
    if (model.success) ids.add(model.data.slug);
  }
  return [...ids].map((id) => ({ id, provider: 'openai' }));
}

function probe(env: NodeJS.ProcessEnv): Promise<Inventory> {
  return new Promise<string>((resolve, reject) => {
    const child = execFile(
      'codex',
      ['debug', 'models'],
      {
        env,
        timeout: 5000,
        killSignal: 'SIGKILL',
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
      },
      (error, stdout) => {
        if (error !== null) reject(new Error('Codex model probe failed'));
        else resolve(stdout);
      }
    );
    child.stdin?.end();
  }).then(parseCatalog);
}

let cache: { key: string; until: number; inventory: Promise<Inventory> } | undefined;

/** Keep native ordering. Existence does not establish availability for a completion. */
export function listCodexModels(): Promise<Inventory> {
  if (!isDynamicModelsEnabled()) return Promise.resolve(listModelsForCli('codex'));
  const env = buildChildEnv('codex');
  const key = JSON.stringify([env['CODEX_HOME'], env['HOME'], env['PATH'], process.cwd()]);
  if (cache?.key === key && Date.now() < cache.until) return cache.inventory;
  const inventory = probe(env)
    .catch((error: unknown): Inventory => {
      createLogger({ component: 'codex-discovery' }).warn('Codex inventory unavailable', {
        kind: error instanceof Error ? error.name : 'unknown',
      });
      if (cache?.inventory === inventory) cache.until = Date.now() + 30_000;
      throw new Error('Codex inventory unavailable');
    })
    .then((models) => {
      if (cache?.inventory === inventory)
        cache.until = Date.now() + (models.length ? 300_000 : 30_000);
      return models;
    });
  cache = { key, until: Infinity, inventory };
  return inventory;
}
