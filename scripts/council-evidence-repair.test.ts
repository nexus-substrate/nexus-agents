import { evaluateThreshold } from '../packages/nexus-agents/src/consensus/decision/verdict.js';
import { expect, it, vi } from 'vitest';
import { repairEvidence } from './council-evidence-repair.js';

const head = 'a'.repeat(40);
const request = { kind: 'missing', check: 'build', reason: 'No build output' };
const receipt = { head, check: 'build', exit: 0, digest: 'b'.repeat(64) };
const input = {
  head,
  currentHead: head,
  round: 1,
  authorized: true,
  budget: 2,
  ballots: [
    { role: 'architect', ...request },
    { role: 'security', ...request },
  ],
  receipts: [],
};

it('deduplicates requests and links verified evidence to the original ballots', () => {
  const run = vi.fn(() => receipt);
  const result = repairEvidence(input, run);
  expect(run).toHaveBeenCalledTimes(1);
  expect(run).toHaveBeenCalledWith('build', head);
  expect(result).toMatchObject({
    action: 'fresh-panel',
    previous: input.ballots,
    receipts: [receipt],
  });
});

it.each([
  { authorized: false },
  { budget: 1 },
  { round: 2 },
  { currentHead: 'f'.repeat(40) },
  { receipts: [receipt] },
  { ballots: [{ ...input.ballots[0], command: 'untrusted' }] },
  { ballots: [{ role: 'security', kind: 'objection' }] },
  { ballots: [{ role: 'security', kind: 'provider-failure' }] },
  { ballots: [{ role: 'security', kind: 'missing', check: 'unknown', reason: 'missing' }] },
])('holds without execution for %j', (change) => {
  const run = vi.fn(() => receipt);
  expect(repairEvidence({ ...input, ...change }, run).action).toBe('hold');
  expect(run).not.toHaveBeenCalled();
});

it.each([{ exit: 1 }, { head: 'f'.repeat(40) }, { digest: '' }, { check: 'api' }])(
  'holds on failed or mismatched evidence %j',
  (change) => {
    expect(repairEvidence(input, () => ({ ...receipt, ...change })).action).toBe('hold');
  }
);

it('preserves a clean result and never turns an objection into a new vote', () => {
  const run = vi.fn(() => receipt);
  const clean = { role: 'architect', kind: 'complete' };
  expect(repairEvidence({ ...input, ballots: [clean] }, run).action).toBe('unchanged');
  expect(
    repairEvidence(
      { ...input, ballots: [...input.ballots, { role: 'security', kind: 'objection' }] },
      run
    ).action
  ).toBe('hold');
  expect(run).not.toHaveBeenCalled();
});

it('fails closed when the host cannot run the recipe', () => {
  expect(
    repairEvidence(input, () => {
      throw new Error('unavailable');
    })
  ).toMatchObject({ action: 'hold', reason: 'execution-failed', attempted: ['build'] });
});

it('keeps the fresh round independent when neither round clears quorum', () => {
  const clears = (votes: number): boolean => evaluateThreshold(votes, 7, 2 / 3, true).approved;
  expect([3, 4].map(clears)).toEqual([false, false]);
  expect(clears(3 + 4)).toBe(true);
  const first = repairEvidence(input, () => receipt);
  expect(first.action).toBe('fresh-panel');
  const second = repairEvidence({ ...input, round: 2, receipts: [receipt] }, () => receipt);
  expect(second.action).toBe('hold');
  expect(second).not.toHaveProperty('previous');
});

it('retains receipts and charges failed attempts before returning a hold', () => {
  const ballots = [input.ballots[0], { role: 'security', ...request, check: 'api' }];
  const result = repairEvidence({ ...input, ballots, budget: 3 }, (name) =>
    name === 'build' ? receipt : { ...receipt, check: name, exit: 1 }
  );
  expect(result).toMatchObject({
    action: 'hold',
    attempted: ['build', 'api'],
    receipts: [receipt],
  });
});
