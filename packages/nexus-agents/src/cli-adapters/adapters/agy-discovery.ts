/** One bounded inventory per process, shared by explicit discovery and unpinned read-only analysis. */
import { execFileSync } from 'node:child_process';
import { GEMINI_CLI_COMMAND } from '../cli-error-envelope.js';
import { buildChildEnv } from '../subprocess-env.js';
import { createLogger } from '../../core/logger.js';

export function parseAgyModels(table: string): readonly string[] {
  const ids = new Set<string>();
  for (const row of table.split(/\r?\n/)) {
    const [id, label] = row.split('\t');
    if (id === undefined || (label?.trim() ?? '') === '' || id.length > 128) continue;
    if (/^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(id) && !id.includes('orchestrator'))
      ids.add(id);
  }
  return [...ids];
}

let inventory: readonly string[] | undefined;

export function discoverAgyModels(): readonly string[] {
  if (inventory !== undefined) return inventory;
  try {
    inventory = parseAgyModels(
      execFileSync(GEMINI_CLI_COMMAND, ['models'], {
        encoding: 'utf8',
        env: buildChildEnv('gemini'),
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 5000,
        killSignal: 'SIGKILL',
        maxBuffer: 256 * 1024,
      })
    );
  } catch (error: unknown) {
    createLogger({ component: 'agy-discovery' }).warn('agy models failed', {
      kind: error instanceof Error ? error.name : 'unknown',
    });
    inventory = [];
  }
  return inventory;
}
