import assert from 'node:assert/strict';
import axeCore from 'axe-core';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { auditSite, collectSitemapUrls, startStaticServer } from './a11y-check.mjs';
import { THEME_STORAGE_KEY } from '../src/lib/theme.ts';

const accessiblePage = '<!doctype html><html lang="en"><head><title>Fixture</title></head><body><main><h1>Fixture</h1><p>Readable content</p></main></body></html>';

async function fixture(t, { empty = false, missing = false, inaccessible = false } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'nexus-a11y-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'docs'), { recursive: true });
  await writeFile(join(root, 'index.html'), accessiblePage);
  await writeFile(join(root, '404.html'), accessiblePage);
  await writeFile(join(root, 'docs', 'index.html'), inaccessible
    ? accessiblePage.replace('</main>', '<input type="text"></main>') : accessiblePage);
  await writeFile(join(root, 'sitemap-index.xml'), '<sitemapindex><sitemap><loc>https://example.test/nexus-agents/nested.xml</loc></sitemap></sitemapindex>');
  await writeFile(join(root, 'nested.xml'), '<sitemapindex><sitemap><loc>https://example.test/nexus-agents/sitemap-0.xml</loc></sitemap></sitemapindex>');
  await writeFile(join(root, 'sitemap-0.xml'), `<urlset>${empty ? '' : `<url><loc>https://example.test/nexus-agents/</loc></url><url><loc>https://example.test/nexus-agents/${missing ? 'missing/' : 'docs/'}</loc></url>`}</urlset>`);
  return root;
}

test('static server enforces the base path and root, and returns actual missing-file errors', async (t) => {
  const root = await fixture(t);
  const server = await startStaticServer(root);
  t.after(() => server.close());
  assert.equal((await fetch(`${server.origin}/nexus-agents/docs/`)).status, 200);
  assert.equal((await fetch(`${server.origin}/docs/`)).status, 404);
  assert.equal((await fetch(`${server.origin}/nexus-agents/missing.js`)).status, 404);
  assert.equal((await fetch(`${server.origin}/nexus-agents/%2e%2e%2fpackage.json`)).status, 403);
});

test('sitemap discovery follows nested indexes and names the empty case', async (t) => {
  const root = await fixture(t);
  const server = await startStaticServer(root);
  t.after(() => server.close());
  const urls = await collectSitemapUrls(server.origin);
  assert.deepEqual(urls, [`${server.origin}/nexus-agents/`, `${server.origin}/nexus-agents/docs/`]);
  await writeFile(join(root, 'sitemap-0.xml'), '<urlset></urlset>');
  await assert.rejects(collectSitemapUrls(server.origin), /zero URLs/i);
  await writeFile(join(root, 'sitemap-0.xml'), '<urlset><url><loc>https://example.test/outside/</loc></url></urlset>');
  await assert.rejects(collectSitemapUrls(server.origin), /outside.*base/i);
});

test('sitemap discovery decodes XML entities once and preserves reachable literal entity paths', async (t) => {
  const root = await fixture(t);
  const cases = [
    { xml: 'plain', directory: 'plain', path: 'plain' },
    { xml: 'amp&amp;', directory: 'amp&', path: 'amp&' },
    { xml: 'lt&lt;', directory: 'lt<', path: 'lt%3C' },
    { xml: 'gt&gt;', directory: 'gt>', path: 'gt%3E' },
    { xml: 'quot&quot;', directory: 'quot"', path: 'quot%22' },
    { xml: 'apos&apos;', directory: "apos'", path: "apos'" },
    { xml: 'literal&amp;lt;', directory: 'literal&lt;', path: 'literal&lt;' },
    { xml: 'literal&amp;gt;', directory: 'literal&gt;', path: 'literal&gt;' },
    { xml: 'literal&amp;quot;', directory: 'literal&quot;', path: 'literal&quot;' },
    { xml: 'literal&amp;apos;', directory: 'literal&apos;', path: 'literal&apos;' },
    { xml: 'literal&amp;amp;', directory: 'literal&amp;', path: 'literal&amp;' },
  ];
  for (const entry of cases) {
    await mkdir(join(root, entry.directory));
    await writeFile(join(root, entry.directory, 'index.html'), accessiblePage);
  }
  await writeFile(join(root, 'sitemap-0.xml'), `<urlset>${cases.map((entry) =>
    `<url><loc>https://example.test/nexus-agents/${entry.xml}/</loc></url>`).join('')}</urlset>`);
  const server = await startStaticServer(root);
  t.after(() => server.close());
  const urls = await collectSitemapUrls(server.origin);
  assert.deepEqual(urls, cases.map((entry) => `${server.origin}/nexus-agents/${entry.path}/`).sort());
  for (const url of urls) {
    assert.equal(new URL(url).origin, server.origin);
    assert.equal((await fetch(url)).status, 200, url);
  }
});

test('real axe audits every URL and 404 in both themes, failing on unlabeled controls', async (t) => {
  const root = await fixture(t, { inaccessible: true });
  const report = await auditSite(root);
  assert.equal(report.sitemapUrls, 2);
  assert.equal(report.pagesAudited, 6);
  assert.equal(report.expectedPages, 6);
  assert.deepEqual(report.themes, ['light', 'dark']);
  assert.equal(report.ruleCounts.label, 2);
  assert.equal(report.themeCounts.light.label, 1);
  assert.equal(report.themeCounts.dark.label, 1);
  assert.equal(report.passed, false);
  assert.deepEqual(report.errors, []);
  await writeFile(join(root, 'docs', 'index.html'), accessiblePage);
  const fixed = await auditSite(root);
  assert.equal(fixed.passed, true);
  assert.deepEqual(fixed.ruleCounts, {});
});

test('missing sitemap pages fail coverage even when the error page is accessible', async (t) => {
  const root = await fixture(t, { missing: true });
  const report = await auditSite(root);
  assert.equal(report.passed, false);
  assert.equal(report.pagesAudited, 4);
  assert.equal(report.expectedPages, 6);
  assert.equal(report.errors.length, 2);
  assert.match(report.errors[0].message, /HTTP 404/);
});


test('dark-only defects prove the effective theme, stored choice, and OS preference are exercised', async (t) => {
  const root = await fixture(t);
  const themed = accessiblePage.replace('</head>', '<style>input { display: none; } html[data-theme="dark"] input { display: block; }</style></head>')
    .replace('</main>', `<input type="text"><script>
      const osTheme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
      if (localStorage.getItem('${THEME_STORAGE_KEY}') !== osTheme) {
        const button = document.createElement('button'); document.querySelector('main').append(button);
      }
    </script></main>`);
  await writeFile(join(root, 'docs', 'index.html'), themed);
  const report = await auditSite(root);
  assert.equal(report.ruleCounts.label, 1);
  assert.equal(report.themeCounts.dark.label, 1);
  assert.deepEqual(report.themeCounts.light, {});
  assert.equal(report.ruleCounts['button-name'], undefined);
});

test('local asset failures cannot be laundered as successful axe coverage', async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, 'docs', 'index.html'), accessiblePage.replace('</head>', '<link rel="stylesheet" href="/nexus-agents/missing.css"></head>'));
  const report = await auditSite(root);
  assert.equal(report.passed, false);
  assert.equal(report.pagesAudited, 4);
  assert.equal(report.errors.length, 2);
  assert.match(report.errors[0].message, /HTTP 404: \/nexus-agents\/missing.css/);
});


const SECTION_PAGES = ['concepts', 'how-to', 'reference', 'start-here'];

/** The fixture plus the four section indexes and one docs page, as the real sitemap has. */
async function fixtureWithGuide(t, options) {
  const root = await fixture(t, options);
  const base = 'https://example.test/nexus-agents';
  for (const name of [...SECTION_PAGES, 'guide']) {
    await mkdir(join(root, 'docs', name), { recursive: true });
    await writeFile(join(root, 'docs', name, 'index.html'), accessiblePage);
  }
  const locs = ['', 'docs/', 'docs/guide/', ...SECTION_PAGES.map((name) => `docs/${name}/`)];
  await writeFile(join(root, 'sitemap-0.xml'), `<urlset>${locs.map((loc) => `<url><loc>${base}/${loc}</loc></url>`).join('')}</urlset>`);
  return root;
}

test('a changed docs page narrows the audit to its page, the home page and the section indexes', async (t) => {
  const root = await fixtureWithGuide(t, { inaccessible: true });
  const report = await auditSite(root, { changedFiles: ['docs/GUIDE.md', 'scripts/a.ts'] });
  const paths = ['/', ...SECTION_PAGES.map((name) => `/docs/${name}/`), '/docs/guide/'].sort();
  assert.deepEqual(report.scope, { mode: 'changed', paths });
  assert.equal(report.sitemapUrls, 7);
  assert.equal(report.expectedPages, 12);
  assert.equal(report.pagesAudited, 12);
  assert.deepEqual([...new Set(report.pages.map((page) => page.path))].sort(), paths.map((path) => `/nexus-agents${path}`));
  // The unlabeled control is on /docs/, which this run did not audit.
  assert.equal(report.passed, true);
});

test('a changed file with no sitemap page falls back to the full audit and names it', async (t) => {
  const root = await fixtureWithGuide(t, { inaccessible: true });
  const report = await auditSite(root, { changedFiles: ['docs/RENAMED.md'] });
  assert.equal(report.scope.mode, 'full');
  assert.match(report.scope.reason, /\/docs\/renamed\/ is not in the sitemap/);
  assert.equal(report.expectedPages, 16);
  assert.equal(report.pagesAudited, 16);
  assert.equal(report.passed, false);
});

test('website, package and empty changed-file lists all run the full audit', async (t) => {
  const root = await fixtureWithGuide(t);
  for (const changedFiles of [
    ['docs/GUIDE.md', 'website/src/layouts/Base.astro'],
    ['docs/GUIDE.md', 'packages/nexus-agents/src/index.ts'],
    [],
  ]) {
    const report = await auditSite(root, { changedFiles });
    assert.equal(report.scope.mode, 'full');
    assert.equal(report.expectedPages, 16);
  }
  const unset = await auditSite(root);
  assert.deepEqual(unset.scope, { mode: 'full', reason: 'no changed-file list was given' });
});

test('CLI reads a NUL-separated changed-file list and prints the scope', async (t) => {
  const root = await fixtureWithGuide(t);
  const list = join(root, 'changed.txt');
  await writeFile(list, 'docs/GUIDE.md\0scripts/a.ts\0');
  const { stdout } = await promisify(execFile)(process.execPath, [
    new URL('./a11y-check.mjs', import.meta.url).pathname, '--dist', root, '--changed-files', list,
  ]);
  assert.match(stdout, /Scope: changed/);
  assert.match(stdout, /Axe: 12\/12 pages audited \(6 of 7 sitemap URLs, both themes\)/);
});

test('CLI exits nonzero on an empty sitemap rather than reporting a pass', async (t) => {
  const root = await fixture(t, { empty: true });
  await assert.rejects(
    promisify(execFile)(process.execPath, [new URL('./a11y-check.mjs', import.meta.url).pathname, '--dist', root]),
    (error) => error.code === 1 && /zero URLs/i.test(error.stderr),
  );
});

test('per-page deadlines report unmeasured coverage and emit progress for every attempted page', async (t) => {
  const root = await fixture(t);
  const progress = [];
  const report = await auditSite(root, { timeoutMs: 1, onProgress: (event) => progress.push(event) });
  assert.equal(report.passed, false);
  assert.equal(report.pagesAudited, 0);
  assert.equal(report.errors.length, report.expectedPages);
  for (const error of report.errors) assert.match(error.message, /Unmeasured.*timed out/i);
  assert.equal(progress.filter((event) => event.phase === 'error').length, report.expectedPages);
  assert.equal(new Set(progress.map((event) => `${event.path} ${event.theme}`)).size, report.expectedPages);
});

test('selected stable engine audits label-content-name mismatches in both themes', async (t) => {
  const root = await fixture(t);
  await writeFile(join(root, 'docs', 'index.html'), accessiblePage.replace('</main>', '<button aria-label="Delete">Save</button></main>'));
  const report = await auditSite(root);
  assert.deepEqual(report.engine, { name: 'axe-core', version: axeCore.version });
  assert.equal(report.engine.version, '4.14.1');
  assert.equal(report.ruleCounts['label-content-name-mismatch'], 2);
  assert.equal(report.themeCounts.light['label-content-name-mismatch'], 1);
  assert.equal(report.themeCounts.dark['label-content-name-mismatch'], 1);
  assert.equal(report.passed, false);
});
