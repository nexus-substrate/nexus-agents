/**
 * Governor-path RATIFICATION gate (#4635).
 *
 * ## Why this exists
 *
 * CODEOWNERS and CLAUDE.md both say the governance-of-the-governor paths are
 * *never auto-merged* — human ratification is required. Until now nothing
 * enforced that. `governor-review.yml` checks whether a sha-bound pr_review
 * audit record exists (warn-first), which is a different question: it asks
 * whether the change was *reviewed*, not whether the owner *ratified* it.
 *
 * On 2026-08-23 `src/audit/` reached `main` in commit `a48aa881d8` without
 * ratification. The proximate cause was a branch created off a feature branch
 * instead of `main`, so an unrelated PR carried the audit commits along. But
 * the reason it *landed* is that the only thing standing between an agent and
 * the audit hash chain was that agent reading its own PR's file list. A
 * control that depends on the diligence of the party it constrains is not a
 * control.
 *
 * ## What counts as ratification
 *
 * Either an approving review from an owner of a governor path (per the
 * governance-of-the-governor section of CODEOWNERS — the same single source
 * `check-governor-review.ts` parses), or the explicit `owner-ratified` label.
 * The label exists because ratification sometimes happens out of band; it is
 * deliberately narrow and named for exactly what it asserts.
 *
 * ## The verdict names its empty cases
 *
 * Four outcomes, kept distinct on purpose:
 *
 * | Verdict | Meaning |
 * | --- | --- |
 * | `not-applicable` | no governor path touched — nothing to ratify |
 * | `ratified` | governor paths touched, and ratification evidence found |
 * | `unratified` | governor paths touched, and none found — the blocking case |
 * | `indeterminate` | no ratifier could be resolved: the gate itself is broken |
 *
 * `not-applicable` must never render as `ratified`, or every ordinary PR would
 * report a ratification it never received. `indeterminate` must never render as
 * `unratified`, or a broken CODEOWNERS parse would blame the PR. Both are the
 * empty-case discipline from `.rules/development-disciplines.md` (#4580).
 *
 * ## The committed vote ledger (second evidence line, #5130 step 2 — REQUIRED since #5131)
 *
 * When governor paths are touched, the gate ALSO reads
 * `governance/vote-records.jsonl` and requires a panel record that binds this
 * PR (`ratifiesPr: { pr, headSha }`), is `approved` at `supermajority` or
 * `unanimous`, under `errorPolicy: absolute_quorum`, on a whole panel, in a
 * ledger that is append-only against the base — the rule #5779 states.
 * `governor-ledger-evidence.ts` computes that verdict. BOTH evidence lines
 * must hold for exit 0: a label or approval without a ledger record is exit 1,
 * and so is a ledger record without a label or approval. Every non-`ratified`
 * ledger kind is a `::error::`, including `no-record` over the EMPTY ledger
 * (the `verifyChain([])` → ok shape #5131 names as the whole defect) and
 * `unmeasured` (the ledger could not be read, or no PR number was supplied).
 * Warn-first ended on 2026-09-14 when the first bound record reached the
 * committed ledger (PR #6241). `ratified-rebased` (#6256) passes too: the
 * record binds an earlier head of the PR — an ancestor of the head, or a
 * head the workflow measured this PR had (`PR_PRIOR_HEADS`, #6301) — and
 * the current head's tree equals that head replayed onto the current base
 * (`git merge-tree --write-tree`, ledger excluded; #6301 panel 1), a clean
 * rebase or merge from main that picked up another PR's ledger line, and
 * the evidence module's notice says the head moved and why it still counts.
 * That path needs `PR_BASE_SHA`, which both jobs already pass for the stamp
 * exemption, and `PR_PRIOR_HEADS`, which both jobs derive from the PR's own
 * force-push timeline, keyed on its number.
 *
 * @module scripts/check-governor-ratification
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { governorFilesTouched } from './check-governor-review.js';
import { governorPathsFromCodeowners, governorSectionLines } from './governor-section.js';
import {
  readAtBase,
  readAtHead,
  stampOnlyExemptFiles,
  injectorIsClean,
  EXEMPT_SPAN_NAMES,
} from './governance-stamp-exemption.js';
import { reportLedgerEvidence } from './governor-ledger-report.js';
import { VOTE_RECORDS_REL_PATH } from '../packages/nexus-agents/src/audit/vote-record-store.js';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

function checkCouncilManifest(targetDir: string): string | null {
  const pkgPath = join(targetDir, 'packages/nexus-agents/package.json');
  let pkg: { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> };
  try {
    pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as typeof pkg;
  } catch {
    return 'packages/nexus-agents/package.json is unreadable or invalid JSON';
  }
  if (pkg.dependencies?.['nexus-council'] !== undefined) {
    return 'packages/nexus-agents/package.json must not declare nexus-council in dependencies';
  }
  if (pkg.devDependencies?.['nexus-council'] !== 'workspace:*') {
    return `packages/nexus-agents/package.json must bind devDependencies["nexus-council"] to "workspace:*"`;
  }
  return null;
}

function checkDuplicateCouncilPackage(targetDir: string): string | null {
  const packagesDir = join(targetDir, 'packages');
  if (!existsSync(join(packagesDir, 'nexus-council', 'package.json')))
    return 'missing nexus-council manifest';
  for (const entry of readdirSync(packagesDir)) {
    const candidate = join(packagesDir, entry, 'package.json');
    if (!existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(readFileSync(candidate, 'utf-8')) as { name?: unknown };
      if (entry === 'nexus-council' && parsed.name !== 'nexus-council')
        return 'invalid nexus-council manifest';
      if (parsed.name === 'nexus-council' && entry !== 'nexus-council') {
        return `duplicate nexus-council package detected at packages/${entry}/package.json`;
      }
    } catch {
      return `unreadable package manifest at packages/${entry}/package.json`;
    }
  }
  return null;
}

function checkCouncilLockfile(targetDir: string): string | null {
  try {
    const lock: unknown = parse(readFileSync(join(targetDir, 'pnpm-lock.yaml'), 'utf8'));
    const workspace = lock as {
      importers?: Record<
        string,
        { devDependencies?: Record<string, { specifier?: string; version?: string }> }
      >;
    };
    const dependency =
      workspace.importers?.['packages/nexus-agents']?.devDependencies?.['nexus-council'];
    if (dependency?.specifier === 'workspace:*' && dependency.version === 'link:../nexus-council') {
      return null;
    }
  } catch {
    return 'pnpm-lock.yaml is missing or unreadable';
  }
  return 'pnpm-lock.yaml must resolve packages/nexus-agents -> nexus-council to link:../nexus-council';
}

/**
 * Verify that `packages/nexus-agents` binds `'nexus-council'` strictly to the
 * governor-owned `packages/nexus-council` workspace package (no alias hijack
 * through ungoverned `package.json` or `pnpm-lock.yaml`).
 */
export function checkCouncilWorkspaceBinding(targetDir: string): string | null {
  if (!existsSync(join(targetDir, 'packages/nexus-agents/package.json')))
    return 'missing nexus-agents manifest';
  return (
    checkCouncilManifest(targetDir) ??
    checkDuplicateCouncilPackage(targetDir) ??
    checkCouncilLockfile(targetDir)
  );
}

function hasBindingViolation(targetDir: string): boolean {
  const bindingError = checkCouncilWorkspaceBinding(targetDir);
  if (bindingError === null) return false;
  console.error(
    `::error::[governor-ratification] nexus-council workspace binding violated: ${bindingError}`
  );
  return true;
}

/** The one label that asserts out-of-band owner ratification. */
export const RATIFICATION_LABEL = 'owner-ratified';

/** The outcome of a ratification check. */
export type RatificationVerdict =
  | { kind: 'not-applicable' }
  | { kind: 'ratified'; via: 'owner-approval' | 'ratification-label'; detail: string }
  | {
      kind: 'unratified';
      touched: readonly string[];
      /**
       * Present when the refusal is specifically a ratification label that
       * predates the head it would cover. The two timestamps travel with the
       * verdict so the CI line can tell the owner what to do — re-apply — rather
       * than leaving them to guess why a labelled PR came back unratified.
       */
      staleLabel?: { labelAppliedAt: string; headObservedAt: string };
    }
  | { kind: 'indeterminate'; reason: string };

/** Everything the verdict is computed from. */
export interface RatificationInputs {
  /** Changed files that matched a governor path. */
  readonly touchedGovernorFiles: readonly string[];
  /**
   * How many governor path patterns were parsed from CODEOWNERS (#5576). Zero
   * means the section could not be read — a missing or renamed start marker, or
   * an empty section — so an empty {@link touchedGovernorFiles} is absence of
   * measurement, not absence of governor files, and must not render as
   * `not-applicable`.
   */
  readonly governorPatternCount: number;
  /** Logins that submitted an APPROVED review. */
  readonly approvals: readonly string[];
  /** Labels currently on the PR. */
  readonly labels: readonly string[];
  /**
   * Login of whoever applied {@link RATIFICATION_LABEL}, from the PR timeline
   * (#4690).
   *
   * `undefined` means the applier could not be established — the timeline was
   * unavailable, or the label is present with no corresponding `labeled` event.
   * That is NOT the same as "nobody applied it", so it resolves to
   * `indeterminate` rather than ratified or unratified.
   */
  readonly labelAppliedBy?: string | undefined;
  /**
   * When {@link RATIFICATION_LABEL} was applied (ISO 8601), from the same
   * `labeled` timeline event that yields {@link labelAppliedBy}.
   *
   * A label is not dismissed when new commits arrive. An approval IS —
   * `dismiss_stale_reviews` is enabled on `main`, so GitHub flips a stale review
   * to `DISMISSED` and the workflow's `state == "APPROVED"` filter stops
   * matching it. Without a timestamp the two ratification routes were unequal in
   * the direction that matters: an `owner-ratified` label applied while the PR
   * touched only docs stayed valid after a later commit added
   * `packages/nexus-agents/src/audit/`, and the post-merge backstop reproduced
   * the same verdict, so nothing went red.
   *
   * `undefined` means the time could not be established — treated like an
   * unattributable applier, i.e. `indeterminate`, never ratified.
   */
  readonly labelAppliedAt?: string | undefined;
  /**
   * When GitHub FIRST OBSERVED the current head (ISO 8601) — the earliest
   * `created_at` among the workflow runs for that sha.
   *
   * Deliberately NOT the commit's committer date. Both author and committer
   * dates live in the commit object and are set by the client, so
   * `GIT_COMMITTER_DATE` backdates them freely: an attacker with a ratified
   * PR could push a commit stamped before the label and have the staleness
   * check read it as "the label is newer, therefore current". The panel's
   * contrarian voter raised exactly this on the first draft of this change and
   * was right. A workflow run's `created_at` is assigned server-side and cannot
   * be forged by the pusher.
   *
   * Compared against {@link labelAppliedAt} to answer "did the ratifier see
   * these bytes?". Any push invalidates the label, which is what
   * `dismiss_stale_reviews` already does to an approval — a ratification route
   * laxer than the review route it stands in for is the gap this closes.
   */
  readonly headObservedAt?: string | undefined;
  /** Logins permitted to ratify, from the CODEOWNERS governor section. */
  readonly owners: readonly string[];
}

/**
 * Extract the logins that may ratify a governor-path change.
 *
 * Scoped to the governor section only — owners of *other* CODEOWNERS sections
 * cannot ratify a governor change, because being trusted with `src/security/`
 * is not being trusted with the audit hash chain. Before #4683 that sentence
 * was a comment rather than behaviour: the section ran to end of file, so any
 * entry appended below it granted ratification rights.
 *
 * Fails CLOSED on an unbounded section: since #6048 the parser throws a named
 * `GovernorSectionError` when either directive is missing, so this never sees
 * a section it cannot bound. `runRatificationGate` parses the same text first
 * through `parseGovernorPatternsOrReport`, which renders that refusal as the
 * `indeterminate` verdict — the honest one, not a default dressed as a
 * measurement.
 */
export function governorOwnersFromCodeowners(codeownersText: string): string[] {
  const owners = new Set<string>();
  for (const line of governorSectionLines(codeownersText)) {
    for (const token of line.split(/\s+/).slice(1)) {
      if (token.startsWith('@')) owners.add(token.slice(1).toLowerCase());
    }
  }
  return [...owners];
}

/**
 * Is the label older than the bytes it is claimed to ratify?
 *
 * Returns `null` when the label is current and the ratification may stand.
 * Anything else is a refusal: an unparseable or missing timestamp resolves to
 * `indeterminate`, because a ratification whose age cannot be established is
 * exactly what a later human spot-check trusts.
 */
function labelStaleness(
  labelAppliedAt: string | undefined,
  headObservedAt: string | undefined,
  touched: readonly string[]
): RatificationVerdict | null {
  const labelMs = labelAppliedAt === undefined ? NaN : Date.parse(labelAppliedAt);
  const headMs = headObservedAt === undefined ? NaN : Date.parse(headObservedAt);

  if (Number.isNaN(labelMs) || Number.isNaN(headMs)) {
    return {
      kind: 'indeterminate',
      reason:
        `the \`${RATIFICATION_LABEL}\` label is present and attributed, but we could not ` +
        'establish whether it predates the current head — a ratification of unknown age ' +
        'cannot be told apart from one granted for a different diff',
    };
  }

  if (labelMs < headMs) {
    return {
      kind: 'unratified',
      touched,
      staleLabel: {
        labelAppliedAt: String(labelAppliedAt),
        headObservedAt: String(headObservedAt),
      },
    };
  }

  return null;
}

/** Computes the ratification verdict. Pure — all evidence is passed in. */
export function evaluateRatification(inputs: RatificationInputs): RatificationVerdict {
  if (inputs.governorPatternCount === 0) {
    return {
      kind: 'indeterminate',
      reason:
        'no governor path patterns could be parsed from CODEOWNERS — the ' +
        'governance-of-the-governor section is missing, renamed or empty, so this gate ' +
        'cannot tell whether the PR touches a governor path (#5576)',
    };
  }
  if (inputs.touchedGovernorFiles.length === 0) return { kind: 'not-applicable' };

  if (inputs.owners.length === 0) {
    return {
      kind: 'indeterminate',
      reason:
        'no ratifier could be resolved from the CODEOWNERS governor section — ' +
        'the gate cannot answer the question it was asked',
    };
  }

  const ownerSet = new Set(inputs.owners.map((o) => o.toLowerCase()));
  const approver = inputs.approvals.find((a) => ownerSet.has(a.toLowerCase()));
  if (approver !== undefined) {
    return { kind: 'ratified', via: 'owner-approval', detail: `approved by @${approver}` };
  }

  if (inputs.labels.some((l) => l.toLowerCase() === RATIFICATION_LABEL)) {
    return evaluateLabelRoute(inputs, ownerSet);
  }

  return { kind: 'unratified', touched: inputs.touchedGovernorFiles };
}

/**
 * The label route, attributed (#4690) and dated.
 *
 * This branch used to accept the label's mere PRESENCE and record no applier,
 * while the approval branch resolves a login and records `approved by @who`.
 * That made the two routes unequal in both directions: applying a label is a
 * weaker permission than submitting an owner review, and it was the route with
 * no provenance in the record. The date is the same asymmetry one level down —
 * `dismiss_stale_reviews` retires an approval when new commits arrive, and
 * nothing retired a label.
 */
function evaluateLabelRoute(
  inputs: RatificationInputs,
  ownerSet: ReadonlySet<string>
): RatificationVerdict {
  const appliedBy = inputs.labelAppliedBy;

  if (appliedBy === undefined) {
    return {
      kind: 'indeterminate',
      reason:
        `the \`${RATIFICATION_LABEL}\` label is present but we could not establish ` +
        'who applied it — an unattributable ratification must not be recorded as ' +
        'ratified, because that is exactly what a later human spot-check trusts',
    };
  }

  if (!ownerSet.has(appliedBy.toLowerCase())) {
    return { kind: 'unratified', touched: inputs.touchedGovernorFiles };
  }

  const staleness = labelStaleness(
    inputs.labelAppliedAt,
    inputs.headObservedAt,
    inputs.touchedGovernorFiles
  );
  if (staleness !== null) return staleness;

  return {
    kind: 'ratified',
    via: 'ratification-label',
    detail: `labelled by @${appliedBy} at ${String(inputs.labelAppliedAt)}`,
  };
}

/** Renders a verdict for the CI log / job summary. */
export function formatVerdict(verdict: RatificationVerdict): string {
  switch (verdict.kind) {
    case 'not-applicable':
      return 'No governance-of-the-governor path touched — ratification not required.';
    case 'ratified':
      return `Governor paths touched and ratified (${verdict.detail}).`;
    case 'indeterminate':
      return `::error::Ratification gate is broken: ${verdict.reason}`;
    case 'unratified': {
      const list = verdict.touched.map((f) => `  - ${f}`).join('\n');
      if (verdict.staleLabel !== undefined) {
        return (
          `::error::The \`${RATIFICATION_LABEL}\` label predates the current head, so it ` +
          'ratifies a diff that is no longer the one being merged.\n' +
          `${list}\n` +
          `Label applied: ${verdict.staleLabel.labelAppliedAt}\n` +
          `Head first observed by GitHub: ${verdict.staleLabel.headObservedAt}\n` +
          'An approving review is dismissed automatically when new commits arrive ' +
          '(`dismiss_stale_reviews` on `main`); a label is not, so the gate applies the same\n' +
          'rule here. The head time is the earliest workflow run for the sha — server-assigned,\n' +
          'so a backdated commit date cannot defeat it. Remove and re-apply the label.'
        );
      }
      return (
        '::error::This PR modifies governance-of-the-governor paths without ratification.\n' +
        `${list}\n` +
        'These are NEVER auto-merged (CODEOWNERS, CLAUDE.md). To proceed, either\n' +
        `obtain an approving review from a governor-path owner, or have one of them\n` +
        `apply the \`${RATIFICATION_LABEL}\` label — since #4690 the label counts only when\n` +
        `the person who applied it is a governor-path owner.\n` +
        'If these files are here by accident, the usual cause is a branch created\n' +
        'off another feature branch instead of main — check `git log --oneline main..HEAD`.'
      );
    }
  }
}

/**
 * The label's provenance, from the workflow's evidence step.
 *
 * WHO applied it (#4690) and WHEN. An absent field is omitted rather than
 * defaulted, so the gate sees "could not establish" and reports `indeterminate`
 * instead of accepting an unattributed or undated ratification.
 */
function labelEvidenceFromEnv(
  env: NodeJS.ProcessEnv
): Pick<RatificationInputs, 'labelAppliedBy' | 'labelAppliedAt' | 'headObservedAt'> {
  const actor = (env['RATIFICATION_LABEL_ACTOR'] ?? '').trim();
  const labelTime = (env['RATIFICATION_LABEL_TIME'] ?? '').trim();
  const headTime = (env['HEAD_OBSERVED_AT'] ?? '').trim();
  return {
    ...(actor !== '' ? { labelAppliedBy: actor } : {}),
    ...(labelTime !== '' ? { labelAppliedAt: labelTime } : {}),
    ...(headTime !== '' ? { headObservedAt: headTime } : {}),
  };
}

/** Reads evidence from the environment and returns a process exit code. */
/**
 * Record an exemption, never silently (#5944 ratification condition 3).
 *
 * An exempted state must be representable in the gate's output, or the gate
 * stops describing what it measured. Extracted so `runRatificationGate` stays
 * under its line cap.
 */
function reportExemption(exempt: readonly string[]): void {
  if (exempt.length === 0) return;
  console.error(
    `[governor-ratification] generated-span exemption (#5944, widened #6022): ` +
      `${exempt.join(', ')} — the only differences are inside ` +
      `${EXEMPT_SPAN_NAMES.join('/')}, and the checkout matches what the injector generates.`
  );
}

/**
 * Parse the governor path set, or report why it could not be measured (#6030).
 *
 * The parser now REFUSES to return an empty set as a measurement, because both
 * gates read `[]` as "nothing to assert". Rendering that refusal through this
 * gate's own `indeterminate` verdict keeps the failure in the existing
 * vocabulary rather than surfacing an uncaught stack trace; `indeterminate`
 * already returns 1, so the direction is unchanged and only legibility improves.
 *
 * Returns null when the set could not be determined — never an empty array,
 * which is exactly the value the caller must not confuse with a real one.
 */
function parseGovernorPatternsOrReport(codeowners: string): string[] | null {
  try {
    return governorPathsFromCodeowners(codeowners);
  } catch (error) {
    const reason =
      error instanceof Error ? error.message : 'CODEOWNERS governor section unparseable';
    console.error(formatVerdict({ kind: 'indeterminate', reason }));
    return null;
  }
}

/**
 * POLICY, not data: the governor set and the ratifier list come from the
 * checkout this gate runs from (the base under the two-checkout job), so a
 * PR narrowing the governor section is judged by the set it narrows.
 * `undefined` (after reporting) when the file cannot be read.
 */
function readPolicyCodeowners(policyDir: string): string | undefined {
  try {
    return readFileSync(join(policyDir, 'CODEOWNERS'), 'utf-8');
  } catch {
    console.error(formatVerdict({ kind: 'indeterminate', reason: 'CODEOWNERS is unreadable' }));
    return undefined;
  }
}

/** `policyDir` defaults to this gate's checkout (the base under the two-checkout job); tests inject a fixture policy root. */
export function runRatificationGate(
  env: NodeJS.ProcessEnv,
  targetDir: string,
  policyDir: string = ROOT
): number {
  // #5444: distinguish "no file list was supplied" from "the file list is
  // empty". The workflow always supplies CHANGED_FILES (governor-review.yml);
  // a local run does not. Absent, the gate has measured nothing — and it used
  // to say "ratification not required", which is a verdict. A developer
  // running the gate locally before pushing governor files was told, twice in
  // one day, that none was needed. Nothing is asserted here, on purpose, and
  // the message says so; CI is unaffected because CI sets the variable.
  if (env['CHANGED_FILES'] === undefined) {
    console.log(
      'No CHANGED_FILES in the environment: this is a non-PR run, nothing was measured and ' +
        'nothing is asserted. In CI the workflow supplies the changed-file list; locally, set ' +
        'CHANGED_FILES to a newline-separated list to evaluate a diff.'
    );
    return 0;
  }
  const changed = env['CHANGED_FILES']
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l !== '');
  const approvals = (env['APPROVALS'] ?? '')
    .split(/[\s,]+/)
    .map((l) => l.trim())
    .filter((l) => l !== '');
  const labels = (env['PR_LABELS'] ?? '')
    .split(/[\n,]+/)
    .map((l) => l.trim())
    .filter((l) => l !== '');

  if (hasBindingViolation(targetDir)) return 1;

  const codeowners = readPolicyCodeowners(policyDir);
  if (codeowners === undefined) return 1;

  const governorPatterns = parseGovernorPatternsOrReport(codeowners);
  if (governorPatterns === null) return 1;

  const touched = governorFilesTouched(changed, governorPatterns);
  const exempt = stampOnlyExemptFiles(
    touched,
    readAtBase(env['PR_BASE_SHA'], targetDir),
    (path) => readAtHead(path, targetDir),
    () => injectorIsClean(targetDir)
  );
  reportExemption(exempt);

  const verdict = evaluateRatification({
    touchedGovernorFiles: touched.filter((f) => !exempt.includes(f)),
    governorPatternCount: governorPatterns.length,
    approvals,
    labels,
    owners: governorOwnersFromCodeowners(codeowners),
    ...labelEvidenceFromEnv(env),
  });

  return exitCodeFor(verdict, env, targetDir, policyDir);
}

/**
 * Print the label/approval verdict and, when a governor path was touched, the
 * committed-ledger evidence line beneath it; return the exit code.
 *
 * stderr for every verdict, matching check-governor-review.ts — CI annotations
 * and the human-readable line belong on the same stream.
 *
 * #5130 step 2 (#5779): the ledger line is printed only for `ratified` and
 * `unratified` — there is nothing for a panel to have ratified otherwise, and
 * an `indeterminate` gate has already said it cannot measure. Since #5131 the
 * ledger verdict is PART OF the exit code: a governor-path PR passes only when
 * the label/approval verdict is `ratified` AND the ledger says `ratified`.
 * The ledger is still printed for an `unratified` PR so the log shows both
 * missing pieces at once rather than one per push.
 */
function exitCodeFor(
  verdict: RatificationVerdict,
  env: NodeJS.ProcessEnv,
  targetDir: string,
  policyDir: string
): number {
  console.error(formatVerdict(verdict));
  switch (verdict.kind) {
    case 'not-applicable':
      return 0;
    case 'indeterminate':
      return 1;
    case 'unratified':
      reportLedgerEvidence(env, VOTE_RECORDS_REL_PATH, targetDir, policyDir);
      return 1;
    case 'ratified':
      return reportLedgerEvidence(env, VOTE_RECORDS_REL_PATH, targetDir, policyDir) ? 0 : 1;
  }
}

if (process.argv[1]?.endsWith('check-governor-ratification.ts') === true) {
  process.exit(runRatificationGate(process.env, ROOT));
}
