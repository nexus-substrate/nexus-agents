/** The core barrel must not pull the adapter and routing graph at runtime. */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const VALUE_REEXPORT = /^\s*export\s+(?!type\b)[^;]*?from\s+'[^']*cli-adapters\/[^']*'/m;

function source(relative: string): string {
  return readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
}

describe('core barrel import graph', () => {
  it('re-exports only types from cli-adapters through core/routing', () => {
    const routing = source('./routing/index.ts');
    expect(routing).toContain("from '../../cli-adapters/");
    expect(VALUE_REEXPORT.test(routing)).toBe(false);
  });

  it('does not expose the router factory from the core barrel', async () => {
    const core: Record<string, unknown> = await import('./index.js');
    expect(Object.keys(core).length).toBeGreaterThan(0);
    expect(core).not.toHaveProperty('createCompositeRouter');
  });
});
