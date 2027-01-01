PIPELINE NOTE: `.github/workflows/deploy-website.yml` — the `accessibility`
job now audits a sample on pull requests (#7943, PR #7963).

- On a pull request the job lists the files the pull request changes
  (`git diff --name-only -z HEAD^1 HEAD` on the merge commit, which is why the
  checkout uses `fetch-depth: 2`) and passes them to
  `pnpm --dir website a11y --changed-files <file>`.
- `website/scripts/a11y-scope.mjs` maps changed `docs/**/*.md` files to their
  pages and adds the home page and the four section indexes. The scan audits
  only those pages when the built sitemap lists every one of them.
- The run is full when any changed file cannot be mapped: anything under
  `website/` or `packages/`, `docs/api/`, a non-markdown file under `docs/`,
  the workflow file itself, a file name git had to quote, a page missing from
  the sitemap, or an empty list.
- Runs on `main` pass no list, audit every sitemap URL plus the 404 page, and
  remain a requirement of the deploy job.
- The report (`/tmp/a11y-report.json`, uploaded as
  `website-accessibility-reports`) has a `scope` field: `mode` is `changed` or
  `full`, with the audited `paths` or the `reason`.
- A scoped run does not audit other pages whose navigation shows the changed
  page's title or order. Those are audited on `main`.
