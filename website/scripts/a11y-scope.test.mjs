import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pathsInSitemap, scopeFromChangedFiles, SECTION_INDEX_PATHS } from './a11y-scope.mjs';

const SECTIONS = ['/docs/concepts/', '/docs/how-to/', '/docs/reference/', '/docs/start-here/'];

test('the section index paths are the four the site builds', () => {
  assert.deepEqual(SECTION_INDEX_PATHS, SECTIONS);
});

test('no changed files is unmeasured, so the scan is full', () => {
  assert.deepEqual(scopeFromChangedFiles([]), {
    mode: 'full',
    reason: 'no changed files were reported',
  });
});

test('a changed docs page maps to its page, the home page and the section indexes', () => {
  assert.deepEqual(scopeFromChangedFiles(['docs/simplification/STATE.md']), {
    mode: 'changed',
    paths: ['/', ...SECTIONS, '/docs/simplification/state/'].sort(),
  });
});

test('two changed pages give one list without repeats', () => {
  const scope = scopeFromChangedFiles(['docs/ENTRYPOINTS.md', 'docs/guides/SETUP.md', 'docs/ENTRYPOINTS.md']);
  assert.deepEqual(scope.paths, ['/', ...SECTIONS, '/docs/entrypoints/', '/docs/guides/setup/'].sort());
});

test('files that do not feed the site are ignored beside a docs change', () => {
  const scope = scopeFromChangedFiles(['scripts/x.ts', 'docs/guides/SETUP.md', '.changeset/a.md']);
  assert.deepEqual(scope, { mode: 'changed', paths: ['/', ...SECTIONS, '/docs/guides/setup/'].sort() });
});

test('only files that do not feed the site is unmeasured, so the scan is full', () => {
  assert.deepEqual(scopeFromChangedFiles(['scripts/x.ts']), {
    mode: 'full',
    reason: 'no changed file feeds the site',
  });
});

for (const file of [
  'website/src/layouts/Base.astro',
  'website/package.json',
  '.github/workflows/deploy-website.yml',
  'docs/api/index.md',
  'docs/images/diagram.svg',
  'docs/architecture/data.json',
  'packages/nexus-agents/src/index.ts',
  'packages/nexus-agents/package.json',
]) {
  test(`${file} cannot be mapped to pages, so the scan is full`, () => {
    const scope = scopeFromChangedFiles(['docs/guides/SETUP.md', file]);
    assert.equal(scope.mode, 'full');
    assert.ok(scope.reason.includes(file));
  });
}

test('a file name git had to quote makes the scan full, not skipped', () => {
  const scope = scopeFromChangedFiles(['docs/guides/SETUP.md', '"docs/caf\\303\\251.md"']);
  assert.equal(scope.mode, 'full');
  assert.match(scope.reason, /quoted file name/);
});

test('every candidate must be in the sitemap, or the scan is full', () => {
  const sitemap = ['/', ...SECTIONS, '/docs/guides/setup/'];
  assert.deepEqual(pathsInSitemap(['/', '/docs/guides/setup/'], sitemap), {
    mode: 'changed',
    paths: ['/', '/docs/guides/setup/'],
  });
  const missing = pathsInSitemap(['/', '/docs/guides/renamed/'], sitemap);
  assert.equal(missing.mode, 'full');
  assert.match(missing.reason, /\/docs\/guides\/renamed\//);
});

test('a missing section index also makes the scan full', () => {
  const scope = pathsInSitemap(['/', ...SECTIONS, '/docs/x/'], ['/', '/docs/x/']);
  assert.equal(scope.mode, 'full');
  assert.match(scope.reason, /\/docs\/concepts\//);
});

test('an empty candidate list is unmeasured, so the scan is full', () => {
  assert.equal(pathsInSitemap([], ['/']).mode, 'full');
});
