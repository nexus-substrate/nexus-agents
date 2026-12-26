import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** Supply the real workspace binding to isolated governor target fixtures. */
export function addCouncilWorkspace(root: string): void {
  for (const path of [
    'packages/nexus-agents/package.json',
    'packages/nexus-council/package.json',
    'pnpm-lock.yaml',
  ]) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    copyFileSync(join(import.meta.dirname, '../..', path), target);
  }
}
