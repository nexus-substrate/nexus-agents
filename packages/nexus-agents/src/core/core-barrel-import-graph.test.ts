/** The core barrel's static value-import graph must stay clear of cli-adapters. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const srcRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STATEMENT = /^[ \t]*(import|export)\b([^'"]*?)\bfrom\s*['"](\.[^'"]+)['"]/gm;
const SIDE_EFFECT = /^[ \t]*import\s*['"](\.[^'"]+)['"]/gm;

/** A clause loads its module at runtime unless every binding in it is a type. */
function isTypeOnly(clause: string): boolean {
  const text = clause.trim();
  if (text.startsWith('type ') || text.startsWith('type{')) return true;
  const braces = /^\{([\s\S]*)\}$/.exec(text);
  if (braces === null) return false;
  const names = (braces[1] ?? '').split(',').map((name) => name.trim());
  const bindings = names.filter((name) => name !== '');
  return bindings.length > 0 && bindings.every((name) => name.startsWith('type '));
}

function resolveModule(from: string, specifier: string): string | undefined {
  const base = resolve(dirname(from), specifier.replace(/\.js$/, ''));
  return [`${base}.ts`, resolve(base, 'index.ts')].find((candidate) => existsSync(candidate));
}

function valueImports(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  const specifiers: string[] = [];
  for (const match of source.matchAll(STATEMENT)) {
    if (!isTypeOnly(match[2] ?? '') && match[3] !== undefined) specifiers.push(match[3]);
  }
  for (const match of source.matchAll(SIDE_EFFECT)) {
    if (match[1] !== undefined) specifiers.push(match[1]);
  }
  return specifiers.flatMap((specifier) => resolveModule(file, specifier) ?? []);
}

function valueClosure(entry: string): Set<string> {
  const seen = new Set<string>([entry]);
  const queue = [entry];
  for (let file = queue.pop(); file !== undefined; file = queue.pop()) {
    for (const next of valueImports(file)) {
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

describe('core barrel import graph', () => {
  const closure = valueClosure(resolve(srcRoot, 'core/index.ts'));
  const modules = [...closure].map((file) => relative(srcRoot, file).split(sep).join('/'));

  it('walks a real graph', () => {
    expect(modules).toContain('core/logger.ts');
    expect(modules.length).toBeGreaterThan(20);
  });

  it('reaches no cli-adapters module through value imports', () => {
    expect(modules.filter((file) => file.startsWith('cli-adapters/'))).toEqual([]);
  });

  it('sees a value import when one exists', () => {
    const router = valueImports(resolve(srcRoot, 'cli-adapters/composite-router.ts'));
    expect(router.length).toBeGreaterThan(0);
  });

  it('does not expose the router factory from the core barrel', async () => {
    const core: Record<string, unknown> = await import('./index.js');
    expect(Object.keys(core).length).toBeGreaterThan(0);
    expect(core).not.toHaveProperty('createCompositeRouter');
  });
});
