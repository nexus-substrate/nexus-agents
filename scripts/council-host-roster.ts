/** Offline host contract. The host authenticates and persists reservations and receipts.
 * Reconcile against the entire receipt history, including terminal failures.
 * A missing receipt is pending. Neither a receipt nor a role grants authority.
 */
import { z } from 'zod';
import { getVoterRoles } from '../packages/nexus-council/src/panel/voter-roles.js';

const digest = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,127}$/);
const subject = { caseId: digest, evidence: digest };
const seat = z.strictObject({ role: id, provider: id, model: id, domain: id, attemptId: digest });
const roster = z
  .strictObject({
    ...subject,
    quick: z.boolean(),
    seats: z.array(seat.readonly()).max(7).readonly(),
  })
  .readonly();
const binding = { ...subject, ...seat.shape, attempts: z.literal(1), fallback: z.literal(false) };
const receipt = z.discriminatedUnion('outcome', [
  z.strictObject({
    ...binding,
    outcome: z.literal('completed'),
    digest,
    tokens: z.int().nonnegative(),
  }),
  z.strictObject({ ...binding, outcome: z.literal('interrupted') }),
  z.strictObject({ ...binding, outcome: z.literal('failed') }),
]);
export type Roster = z.infer<typeof roster>;
export type Receipt = z.infer<typeof receipt>;

export function bindRoster(input: unknown): Roster {
  const plan = roster.parse(input);
  const roles = getVoterRoles(plan.quick);
  if (plan.seats.length !== roles.length || plan.seats.some((s, i) => s.role !== roles[i]))
    throw new Error('Unexpected roster');
  if (new Set(plan.seats.map((s) => s.attemptId)).size !== plan.seats.length)
    throw new Error('Duplicate attempt');
  return plan;
}

function verifyBinding(plan: Roster, row: Receipt): void {
  const expected = plan.seats.find((s) => s.role === row.role);
  if (
    expected === undefined ||
    row.caseId !== plan.caseId ||
    row.evidence !== plan.evidence ||
    expected.provider !== row.provider ||
    expected.model !== row.model ||
    expected.domain !== row.domain ||
    expected.attemptId !== row.attemptId
  )
    throw new Error('Mismatched receipt');
}

export function reconcileReceipts(
  input: Roster,
  rows: readonly unknown[]
): readonly (Receipt | null)[] {
  const plan = bindRoster(input);
  const byRole = new Map<string, Receipt>();
  for (const entry of rows) {
    const row = receipt.parse(entry);
    verifyBinding(plan, row);
    const previous = byRole.get(row.role);
    if (previous !== undefined && JSON.stringify(row) !== JSON.stringify(previous))
      throw new Error('Conflicting replay');
    byRole.set(row.role, row);
  }
  return plan.seats.map((s) => byRole.get(s.role) ?? null);
}
