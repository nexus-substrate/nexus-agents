/** Serialize registry read-modify-write operations across CLI and MCP processes. */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { join } from 'node:path';
import { resolveInsideRoot } from '../security/safe-path.js';
import { withFileLock } from '../utils/file-lock.js';
import { REGISTRY_PATH, getProjectRoot } from './research-helpers-io.js';

export async function withRegistryWrite<T>(
  rootDir: string | undefined,
  operation: () => Promise<T>
): Promise<T> {
  const root = rootDir ?? getProjectRoot();
  const dir = resolveInsideRoot(join(root, REGISTRY_PATH), root);
  if (dir === null) throw new Error('Invalid registry path');
  await fs.access(join(root, 'docs'));
  await fs.mkdir(dir, { recursive: true });
  return withFileLock(join(dir, '.research.lock'), operation);
}

/** Publish only a complete file. The temporary file lives on the same filesystem. */
export async function replaceRegistry(file: string, content: string): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, content, { flag: 'wx', encoding: 'utf-8' });
    await fs.rename(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true });
    throw error;
  }
}
