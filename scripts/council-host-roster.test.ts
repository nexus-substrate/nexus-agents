import { expect, it } from 'vitest';
import { getVoterRoles } from '../packages/nexus-council/src/panel/voter-roles.js';
import { bindRoster, reconcileReceipts, type Roster, type Receipt } from './council-host-roster.js';

const caseId = 'a'.repeat(64);
const evidence = 'b'.repeat(64);
const plan = (quick = true): Roster => ({
  caseId,
  evidence,
  quick,
  seats: getVoterRoles(quick).map((role, index) => ({
    role,
    provider: 'fixture',
    model: 'model-' + String(index),
    domain: 'shared',
    attemptId: String(index).repeat(64),
  })),
});
const receipts = (quick = true): Receipt[] =>
  plan(quick).seats.map((seat) => ({
    ...seat,
    caseId,
    evidence,
    attempts: 1,
    fallback: false,
    outcome: 'completed',
    digest: 'c'.repeat(64),
    tokens: 18,
  }));

it.each([true, false])('orders %s panel receipts independently of completion order', (quick) => {
  const roster = bindRoster(plan(quick));
  const original = receipts(quick);
  expect(reconcileReceipts(roster, [...original].reverse())).toEqual(original);
  expect(reconcileReceipts(roster, [...original, ...original])).toEqual(original);
});

it('freezes the original plan and rejects duplicate roles and attempts', () => {
  const input = plan();
  const roster = bindRoster(input);
  const reversed = { ...input, seats: [...input.seats].reverse() };
  expect(Object.isFrozen(roster.seats)).toBe(true);
  expect(Object.isFrozen(roster.seats[0])).toBe(true);
  expect(roster.seats.map((s) => s.role)).toEqual(getVoterRoles(true));
  expect(() => bindRoster(reversed)).toThrow();
  const duplicate = { ...input, seats: [...input.seats] };
  duplicate.seats[1] = { ...duplicate.seats[1]!, attemptId: duplicate.seats[0]!.attemptId };
  expect(() => bindRoster(duplicate)).toThrow();
});

it.each([
  { provider: 'other' },
  { model: 'other' },
  { domain: 'elsewhere' },
  { caseId: 'd'.repeat(64) },
  { evidence: 'd'.repeat(64) },
  { attemptId: 'f'.repeat(64) },
  { attempts: 2 },
  { fallback: true },
  { tokens: -1 },
  { digest: '' },
])('rejects drift in %j', (change) => {
  const roster = bindRoster(plan());
  const rows = receipts();
  expect(() => reconcileReceipts(roster, [{ ...rows[0], ...change }, ...rows.slice(1)])).toThrow();
});

it('keeps missing seats pending and refuses conflicting replays', () => {
  const roster = bindRoster(plan());
  const rows = receipts();
  expect(reconcileReceipts(roster, rows.slice(1))).toEqual([null, ...rows.slice(1)]);
  expect(() => reconcileReceipts(roster, [...rows, { ...rows[0], tokens: 19 }])).toThrow();
});

it('retains an interrupted attempt as terminal and rejects late success', () => {
  const roster = bindRoster(plan());
  const rows = receipts();
  const failed = {
    ...plan().seats[0],
    caseId,
    evidence,
    attempts: 1,
    fallback: false,
    outcome: 'interrupted',
  };
  expect(reconcileReceipts(roster, [failed])).toEqual([failed, null, null]);
  expect(() => reconcileReceipts(roster, [failed, ...rows])).toThrow();
});
