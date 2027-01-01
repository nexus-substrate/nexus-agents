/**
 * Decide which built pages an accessibility run must audit for a set of
 * changed files. No browser here, so it can be tested on its own.
 *
 * The site is built from `docs/`, `website/` and, for the API reference and
 * the version it prints, `packages/`. A changed docs page maps to its own
 * page, the home page and the four section index pages. Anything that cannot
 * be mapped to pages makes the run full: absence of a mapping is never read
 * as "nothing to audit".
 *
 * A scoped run is a sample. A docs page's title and order also appear in the
 * navigation of every other docs page, which only a full run audits.
 */

/** Section index routes, from SECTION_SLUGS in src/lib/docs-nav.ts. */
export const SECTION_INDEX_PATHS = ['/docs/concepts/', '/docs/how-to/', '/docs/reference/', '/docs/start-here/'];

const SITE_INPUT_PREFIXES = ['docs/', 'website/', 'packages/'];
const FULL_PREFIXES = ['website/', 'packages/', 'docs/api/'];
const FULL_FILES = new Set(['.github/workflows/deploy-website.yml']);

function full(reason) {
  return { mode: 'full', reason };
}

function feedsSite(file) {
  return FULL_FILES.has(file) || SITE_INPUT_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function unmappable(file) {
  if (FULL_FILES.has(file)) return true;
  if (FULL_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  return !file.endsWith('.md');
}

/** Map changed repository files to candidate site paths, or ask for a full run. */
export function scopeFromChangedFiles(files) {
  if (files.length === 0) return full('no changed files were reported');
  // git prints a name it had to escape inside double quotes. Such a name
  // cannot be matched against a prefix, so it must not be skipped.
  const quoted = files.find((file) => file.startsWith('"'));
  if (quoted !== undefined) return full(`${quoted} is a quoted file name`);
  const inputs = files.filter(feedsSite);
  if (inputs.length === 0) return full('no changed file feeds the site');
  const blocker = inputs.find(unmappable);
  if (blocker !== undefined) return full(`${blocker} cannot be mapped to pages`);
  const pages = inputs.map((file) => `/docs/${file.slice('docs/'.length, -'.md'.length).toLowerCase()}/`);
  return { mode: 'changed', paths: [...new Set(['/', ...SECTION_INDEX_PATHS, ...pages])].sort() };
}

/** Keep the candidates only if the built sitemap lists every one of them. */
export function pathsInSitemap(candidates, sitemapPaths) {
  if (candidates.length === 0) return full('no candidate pages');
  const listed = new Set(sitemapPaths);
  const missing = candidates.find((path) => !listed.has(path));
  if (missing !== undefined) return full(`${missing} is not in the sitemap`);
  return { mode: 'changed', paths: [...candidates] };
}
