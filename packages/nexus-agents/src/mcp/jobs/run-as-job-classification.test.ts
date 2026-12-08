/**
 * Ratchet for #5393 acceptance item 3: every `runAsJob` / `runJobInBackground`
 * call site classifies its runner's relationship to `cancel_job`'s signal.
 *
 * `runAsJob` derives `signalAccepted` from `run.length`, so an arity-3 runner
 * is a claim that cancellation interrupts the body, and an arity ≤2 runner is
 * a claim that it does not. Either is fine; what is not fine is a runner whose
 * arity nobody chose — "not cancellable" and "not got to yet" read the same in
 * the job record. So each site must carry a `#5393` note within the six lines
 * above its `run` property documenting the actual parameter count. Arity 3
 * takes the signal, arity 4 adds the #6162 heartbeat, and arity 5 also takes
 * the job deadline. A non-cancellable runner says `deliberately arity-N`
 * with the reason.
 *
 * Source-scanning by design: the classification is a comment, and nothing else
 * can see a comment.
 *
 * @module mcp/jobs/run-as-job-classification.test
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TOOLS_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'tools');
const NOTE_WINDOW = 6;
const THREADED_ARITY = /\barity ([3-5])\b/;

interface Site {
  readonly file: string;
  readonly line: number;
  readonly runLine: string;
  readonly note: string;
}

function findSites(file: string, source: string): Site[] {
  const lines = source.split('\n');
  const sites: Site[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/\brun(AsJob|JobInBackground)\b\s*[<(]/.test(lines[i] ?? '')) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 40); j++) {
      const candidate = lines[j] ?? '';
      if (!/^\s*run\s*[:,]/.test(candidate)) continue;
      const note = lines.slice(Math.max(0, j - NOTE_WINDOW), j).join('\n');
      sites.push({ file, line: j + 1, runLine: candidate.trim(), note });
      break;
    }
  }
  return sites;
}

const ADOPTERS = [
  'consensus-vote.ts',
  'dev-pipeline-tool.ts',
  'execute-spec-tool.ts',
  'orchestrate.ts',
  'pipeline-tool.ts',
  'pr-review-async.ts',
  'run-graph-workflow.ts',
  'run-tool.ts',
  'run-workflow.ts',
  'supply-chain-tradeoff-panel.ts',
];

describe('every runAsJob call site classifies its cancel-signal arity (#5393)', () => {
  const sites = readdirSync(TOOLS_DIR)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .flatMap((f) => findSites(f, readFileSync(join(TOOLS_DIR, f), 'utf8')));

  it('finds the known adopters — the empty case is a broken scan, not a clean tree', () => {
    expect([...new Set(sites.map((s) => s.file))].sort()).toEqual(ADOPTERS);
  });

  it.each(sites.map((s) => [`${s.file}:${String(s.line)}`, s] as const))(
    '%s carries a #5393 note that matches its runner arity',
    (_label, site) => {
      expect(site.note, `no #5393 note above: ${site.runLine}`).toContain('#5393');
      const declared = THREADED_ARITY.exec(site.note)?.[1];
      const threaded = declared !== undefined;
      const deliberate = /deliberately arity-[0-2]/.test(site.note);
      expect(threaded !== deliberate, `note must say one of the two: ${site.note}`).toBe(true);
      if (declared !== undefined) {
        const params = Array.from({ length: Number(declared) }, () => /\w+/.source);
        expect(
          site.runLine,
          `an "arity ${declared}" note on a runner that does not take ${declared}`
        ).toMatch(new RegExp(`^run:\\s*\\(\\s*${params.join('\\s*,\\s*')}\\s*\\)`));
      } else {
        expect(site.runLine, 'a "deliberately arity" note on a 3-parameter runner').not.toMatch(
          /^run:\s*\(\s*\w+\s*,\s*\w+\s*,\s*\w+/
        );
      }
    }
  );

  it('every adopter takes the signal — #6305 threaded the last two', () => {
    const threaded = sites.filter((s) => THREADED_ARITY.test(s.note)).map((s) => s.file);
    // #6305: `orchestrate` gates its worker-dispatch and orchestration stages;
    // `run` hands the signal to each wired strategy executor's engine. A new
    // adopter that cannot be cancelled says `deliberately arity-N`, which fails
    // the second assertion until this test names it as an exception.
    expect([...new Set(threaded)].sort()).toEqual(ADOPTERS);
    expect(sites.filter((s) => /deliberately arity-[0-2]/.test(s.note))).toEqual([]);
  });
});
