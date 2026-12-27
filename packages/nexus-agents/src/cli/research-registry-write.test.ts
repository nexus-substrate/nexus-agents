import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  addSourceToRegistry,
  insertSourceToRegistry,
  loadSourcesRegistry,
} from './research-helpers-sources-io.js';
import { executeImport } from './research-import-command.js';
import { REGISTRY_PATH, loadPapersRegistry } from './research-helpers-io.js';

describe('research registry persistence', () => {
  let root: string;
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'nexus-research-'));
    await fs.mkdir(join(root, 'docs'));
  });
  afterEach(async () => fs.rm(root, { recursive: true, force: true }));

  it('preserves distinct sources across competing adds and rejects aliases', async () => {
    const source = {
      name: 'Repo',
      type: 'open_source_repo' as const,
      url: 'https://github.com/org/repo',
    };
    const first = await addSourceToRegistry('org-repo', source, root);
    expect(first.ok).toBe(true);
    const conflict = await addSourceToRegistry(
      'org-repo',
      { ...source, url: source.url + '/issues/1' },
      root
    );
    expect(conflict).toMatchObject({ ok: false, error: { code: 'CONFLICT' } });
    const results = await Promise.all(
      ['a', 'b', 'c'].map((id) =>
        addSourceToRegistry(id, { ...source, url: source.url + '/' + id }, root)
      )
    );
    expect(results.every((r) => r.ok)).toBe(true);
    const stored = await loadSourcesRegistry(root);
    if (!stored.ok) throw new Error('Cannot read sources');
    expect(stored.value.sources['org-repo']).toEqual(source);
    expect(Object.keys(stored.value.sources).sort()).toEqual(['a', 'b', 'c', 'org-repo']);
  });

  it('accepts one concurrent insert and preserves its metadata', async () => {
    const result = await Promise.all(
      ['A', 'B'].map((name) =>
        insertSourceToRegistry(
          'source',
          {
            name,
            type: 'research_blog',
            url: 'https://example.org/source',
          },
          root
        )
      )
    );
    expect(result.filter((r) => r.ok)).toHaveLength(1);
    expect(result.filter((r) => !r.ok)).toEqual([
      expect.objectContaining({ error: expect.objectContaining({ code: 'CONFLICT' }) }),
    ]);
  });

  it('previews a fresh registry without creating files and preserves both concurrent imports', async () => {
    const paths = await Promise.all(
      ['a', 'b'].map(async (id) => {
        const file = join(root, id + '.csv');
        await fs.writeFile(
          file,
          'title,url,type,topic,description\n' +
            id +
            ',https://example.org/' +
            id +
            ',paper,memory,desc'
        );
        return file;
      })
    );
    const csvPath = paths[0];
    if (csvPath === undefined) throw new Error('Missing fixture');
    expect((await executeImport({ csvPath, rootDir: root, dryRun: true })).added).toBe(1);
    await expect(fs.stat(join(root, REGISTRY_PATH))).rejects.toMatchObject({ code: 'ENOENT' });
    const results = await Promise.all(
      paths.map((path) => executeImport({ csvPath: path, rootDir: root }))
    );
    expect(results.map((result) => result.added)).toEqual([1, 1]);
    const stored = await loadPapersRegistry(root);
    if (!stored.ok) throw new Error('Cannot read papers');
    expect(Object.keys(stored.value.papers).sort()).toEqual(['a', 'b']);
  });
});
