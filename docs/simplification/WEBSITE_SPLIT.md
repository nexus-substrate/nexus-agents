---
title: Website Split Proposal
description: Options for moving the documentation website to its own repository while keeping docs and code comments in this repository as the source, with a recommendation
diataxis: explanation
audience: project
tier: 3
keywords: [website, repository, split, astro, pages, accessibility, ci, simplification]
related_files: [CI_SPEEDUP.md, PLAN.md, STATE.md]
---

# Website Split Proposal

The documentation site can move to its own repository, but the cost that
prompted the question can be removed without moving it, and the move brings
three costs of its own. This page lays out the options and recommends an order.
It changes nothing and authorizes no repository, Pages or workflow change.

- **Asked:** 2026-12-31, by the owner, alongside the CI speed-up work in
  [CI_SPEEDUP.md](./CI_SPEEDUP.md).
- **Basis:** the repository at `ada3fb2`, CI measurements from that page, and
  how other projects wire a separate docs site. Nothing here was built or
  tried.

## What the site is today

`website/` is an Astro site of 78 tracked files and about 9,300 lines,
not counting its lockfile. It is already
its own pnpm root with its own lockfile, kept out of the product workspace so
that site-only dependencies cannot fail the required security audit.

It reads three things from the rest of the repository at build time:

| Input               | Where it comes from                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| Documentation pages | `docs/**/*.md`, read in place by an Astro glob loader                                            |
| API reference       | `docs/api/**/*.md`, generated from code comments by TypeDoc during the site build; not committed |
| Package version     | `packages/nexus-agents/package.json`                                                             |

The API reference is the comments-as-docs pattern. Generating it needs the
product's own dependencies and builds of `nexus-council` and `nexus-memory`, so today the site
build installs the product workspace first.

It is published by GitHub Pages at `nexus-substrate.github.io/nexus-agents`.

### What couples the site to this repository

- **The build.** Generating the API reference runs inside the product
  workspace.
- **Gates here that read the site.** `Docs Content Drift` compares the tool
  count in `website/src/data/site-data.ts` with the product source.
- **A generator here that writes into the site.**
  `scripts/inject-governance.ts` rewrites the counts in `site-data.ts`, and
  `pnpm governance:check` fails when they are out of date.
- **Workflows.** `deploy-website.yml` has four jobs: build, link check,
  accessibility and deploy. `docs-check.yml` has a `Website Audit` job.
  `deploy-stale-check.yml` checks out `main` here and runs a script in the
  product workspace. Dependabot has an entry for `/website`.
- **Gates on the site that read the docs.** The site's link rewriting,
  navigation and reachability tests run against `docs/`.
- **The address.** A Pages project site is served under the name of the
  repository that deploys it.

### What it costs in CI

From [CI_SPEEDUP.md](./CI_SPEEDUP.md): the site's accessibility job took 10.4
to 14.8 minutes on three documentation-only pull requests. One step is nearly
all of it. On `fbeec07` it audited 322 pages, which is 160 sitemap URLs plus
the 404 page in two themes, in 12.6 minutes with four concurrent pages.

The job runs whenever `docs/**` or `website/**` changes. Of the 60 most
recently merged pull requests, 21 touched `docs/` and 4 touched `website/`. So
the cost is driven by documentation edits, not by site work. That sample
includes five documentation pull requests from the simplification work itself.

The job is not required for merge, so on a pull request it sets the wait only
for someone who waits for every check. On `main` it does gate publishing: the
deploy job needs it.

## Options

### A. Stay in this repository and scope the scan

Keep the site where it is. On pull requests, audit only the pages built from
changed files, and audit everything when `website/**` changes. Keep the full
audit on `main` and add a schedule. Separately, look at why each page audit
takes several seconds. Anything that cannot be mapped to pages, such as
navigation or a shared layout, runs the full scan. The scan on `main` stays a
requirement of the deploy job.

- **Keeps:** one pull request changes a doc and proves the site still builds.
  Same address. No new credential.
- **Costs:** a mapping from changed files to pages, and a full-scan failure
  can now surface after merge instead of before.
- **Needs from the owner:** nothing beyond review.

### B. Separate repository that checks out this one

A new repository holds `website/`. Its build checks out this repository,
generates the API reference there, and builds the site.

- **Keeps:** docs and comments stay here as the only source.
- **Costs:**
  - The site build still installs and builds the product workspace, so the two
    are not really decoupled.
  - A documentation change can break the site after it has merged here. A
    broken link or a page the site cannot render is found by the next site
    build, not by the pull request.
  - Something must tell the site to rebuild. A push trigger across
    repositories needs a stored token or a GitHub App; Bazel does it with a
    token held as a secret. A schedule needs no secret but publishes late.
    The owner said on 2026-12-31 that he is fine with a schedule if needed,
    which would mean no trigger credential.
  - The site repository's CI would install and run this repository's code,
    including dependency scripts, in a job that can publish to Pages. That
    job sits outside this repository's required checks, code owners and
    governor gate.
  - The link, accessibility and reachability gates move to a repository whose
    branch protection does not exist yet.
  - The address changes to the new repository's name unless the built site is
    deployed back into this repository's Pages or a custom domain is used.
    Deploying back needs a deploy key or token with write access to this
    whole repository, in place of today's deploy, which stores no secret. A
    custom domain avoids that.
  - The old address must be redirected or switched off, and the repository
    name never released, so nobody else can serve a site there.
- **Needs from the owner:** create the repository; enable Pages; choose how
  the address is kept. With a scheduled rebuild there is no trigger
  credential.

### C. Separate repository that consumes a published docs bundle

This repository builds a bundle on each merge to `main`: the documentation
pages, the generated API reference, and a small facts file with the version
and tool count. It publishes the bundle as a release asset or package. The
site repository downloads the latest bundle and builds.

- **Keeps:** docs and comments stay here as the only source. The site build no
  longer needs the product workspace, so the site repository is small and its
  CI is fast.
- **Costs:** everything in B except the first and fourth items, plus:
  - A bundle format to define and version.
  - The bundle becomes a supply-chain input. The site should pin it by
    version and digest and verify an attestation, and the publishing job here
    needs write permission that the site build does not have today.
  - `Docs Content Drift` loses its independent comparison. A facts file
    generated from product source and then checked against product source
    cannot fail, so the check has to move to the site repository or be
    redesigned.
  - `inject-governance.ts` must write the facts file in place of
    `site-data.ts`.
- **Needs from the owner:** the same as B.

## Comparison

| Question                                    | A      | B                                          | C                        |
| ------------------------------------------- | ------ | ------------------------------------------ | ------------------------ |
| Removes the scan from docs pull requests    | mostly | yes                                        | yes                      |
| Doc change and site check in one PR         | yes    | no                                         | no                       |
| Site build independent of product build     | no     | no                                         | yes                      |
| New credential to manage                    | no     | only to keep the address                   | only to keep the address |
| Site address preserved without extra work   | yes    | no                                         | no                       |
| Files and workflows leaving this repository | none   | site, 2 workflows, 1 job, Dependabot entry | the same                 |
| Work to get there                           | small  | medium                                     | largest                  |

## Recommendation

Do A first, then decide on C with numbers.

The site is already separate where it mattered: its dependencies. What hurts
is one scan step, and A removes most of it from pull requests without giving
up the property that a documentation change is checked against the site
before it merges. A is also reversible in one pull request.

If the split is still wanted after A, C is the shape to choose over B. B moves
the files but leaves the site build tied to the product build, so it pays the
costs of a split without the main benefit.

A split would be worth its costs if the site gains its own contributors or
release rhythm, or if site tooling keeps generating pull requests and
advisories in this repository.

## If the owner chooses to split

Steps for option C. None is started, and none is a [PLAN.md](./PLAN.md)
checklist item. Every step is owner-only until the owner records the choice
in [STATE.md](./STATE.md); a `consensus_vote` does not stand in for it.

1. Define the bundle: file layout, a facts file, a version field.
2. Add a job here that builds and publishes the bundle on merge to `main`.
3. Point `inject-governance.ts` at the facts file and redesign
   `Docs Content Drift`.
4. Owner: create the site repository and enable Pages.
5. Move `website/` with its history. Replace the glob loader paths with the
   unpacked bundle.
6. Owner: decide how the address is preserved, and set up that credential or
   domain.
7. Move `deploy-website.yml`, the `Website Audit` job and the Dependabot
   entry to the site repository, with branch protection there. Rewrite
   `deploy-stale-check.yml`, which cannot move as it is.
8. Run both sites side by side until the new one matches, then remove
   `website/` here.
9. Owner: redirect or switch off the old address.

Rollback before step 8 is the owner deleting the new repository's deployment.
After step 8 it is restoring `website/` from history.

## Not checked

- Whether pages can be mapped reliably from changed files for option A.
- Why each page audit takes several seconds.
- `docs-check.yml` was searched for `website`, not read in full.
- `scripts/check-deploy-stale.ts` was not read.
- The CI timings come from three runs.
- Search-index and sitemap behavior under a different address.
