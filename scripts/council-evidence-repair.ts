/** Offline host policy. Only the host supplies execution and panel authority. */
import { z } from 'zod';

const revision = z.string().regex(/^[a-f0-9]{40}$/);
const check = z.enum(['build', 'api', 'artifact']);
const role = z.string().trim().min(1);
const ballot = z.discriminatedUnion('kind', [
  z.strictObject({ role, kind: z.literal('missing'), check, reason: z.string().trim().min(1) }),
  z.strictObject({ role, kind: z.literal('complete') }),
  z.strictObject({ role, kind: z.literal('objection') }),
  z.strictObject({ role, kind: z.literal('provider-failure') }),
]);
const receipt = z.strictObject({
  head: revision,
  check,
  exit: z.literal(0),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
const packet = z.strictObject({
  head: revision,
  currentHead: revision,
  round: z.int().positive(),
  authorized: z.boolean(),
  budget: z.int().nonnegative(),
  ballots: z.array(ballot).min(1).max(7),
  receipts: z.array(receipt),
});
type Check = z.infer<typeof check>;
type Result =
  | { action: 'hold'; reason: string; attempted?: Check[]; receipts?: z.infer<typeof receipt>[] }
  | { action: 'unchanged' }
  | {
      action: 'fresh-panel';
      previous: z.infer<typeof ballot>[];
      receipts: z.infer<typeof receipt>[];
    };

function hold(reason: string): Result {
  return { action: 'hold', reason };
}

export function repairEvidence(
  input: unknown,
  run: (check: Check, head: string) => unknown
): Result {
  const parsed = packet.safeParse(input);
  if (!parsed.success) return hold('invalid-packet');
  const plan = planChecks(parsed.data);
  if (!(plan instanceof Set)) return plan;
  const { head, ballots } = parsed.data;
  const verified: z.infer<typeof receipt>[] = [];
  const attempted: Check[] = [];
  for (const name of plan) {
    attempted.push(name);
    let output: unknown;
    try {
      output = run(name, head);
    } catch {
      return { action: 'hold', reason: 'execution-failed', attempted, receipts: verified };
    }
    const result = receipt.safeParse(output);
    if (!result.success || result.data.head !== head || result.data.check !== name)
      return { action: 'hold', reason: 'invalid-result', attempted, receipts: verified };
    verified.push(result.data);
  }
  return { action: 'fresh-panel', previous: ballots, receipts: verified };
}

function planChecks(input: z.infer<typeof packet>): Result | Set<Check> {
  const { head, currentHead, round, authorized, budget, ballots, receipts } = input;
  if (head !== currentHead) return hold('stale-head');
  if (new Set(ballots.map((b) => b.role)).size !== ballots.length) return hold('duplicate-role');
  const requested = new Set<Check>();
  for (const vote of ballots) {
    if (vote.kind === 'missing') requested.add(vote.check);
    else if (vote.kind !== 'complete') return hold(vote.kind);
  }
  if (requested.size === 0) return { action: 'unchanged' };
  if (!withinScope(authorized, round, budget, requested.size)) return hold('outside-scope');
  if (receipts.some((r) => r.head !== head || requested.has(r.check)))
    return hold('unresolved-evidence');
  return requested;
}

function withinScope(authorized: boolean, round: number, budget: number, checks: number): boolean {
  return authorized && round === 1 && budget >= checks + 1;
}
