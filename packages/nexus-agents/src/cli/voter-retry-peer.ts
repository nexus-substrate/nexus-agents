import type { IModelAdapter } from '../core/index.js';
import type { AgentVoteResult, SeatFallback, VoterRole } from './vote-types.js';
import { voterModelOverrideEnvKey } from './voter-model-overrides.js';
import { crossCliFallback, withAssignedCli } from './voter-fallback.js';
import { preserveVoterAttemptTelemetry } from './voter-attempt-events.js';

/** Stable per-CLI key for an adapter; CLI adapters carry the CLI name. */
export function adapterCliKey(adapter: IModelAdapter): string {
  return (adapter as { name?: string }).name ?? adapter.providerId;
}

/**
 * Preserve the panel resolver's primary assignment across fallback execution:
 * the model it pinned, and (#6115) the CLI it chose, which unlike the model is
 * known before detection and so survives the `pending-detection` placeholder.
 */
export function withAssignment(
  result: AgentVoteResult,
  pinnedModel: string,
  assignedKey: string
): AgentVoteResult {
  return withAssignedCli({ ...result, pinnedModel }, assignedKey);
}

// Keep the original cause through assignment spreads without publishing a
// successful fallback on an errored seat or retaining raw error text.
const primaryFailure = Symbol('primaryFailure');
type FailedSeat = AgentVoteResult & { readonly [primaryFailure]?: SeatFallback };

export interface RetryPeer {
  readonly adapter: IModelAdapter;
  readonly fallback: SeatFallback;
  readonly timing: NonNullable<AgentVoteResult['timing']>;
}

/**
 * Redirect the existing role retry only when the default failed and a single
 * seated primary answered. Never borrow a vote or discover an unseated route.
 * Retry eligibility, cancellation and the shared cutoff remain with the launcher.
 */
export function retryPeers(
  first: readonly AgentVoteResult[],
  seats: ReadonlyMap<VoterRole, IModelAdapter>,
  defaultAdapter: IModelAdapter
): ReadonlyMap<VoterRole, RetryPeer> {
  const peers = new Map<VoterRole, RetryPeer>();
  const adapter = soleAnsweringPrimary(first, seats);
  if (adapter === undefined || adapterCliKey(adapter) === adapterCliKey(defaultAdapter))
    return peers;
  for (const vote of first) {
    const seat = seats.get(vote.role);
    if (seat === undefined) continue;
    const peer = retryPeerFor(vote, seat, adapter, defaultAdapter);
    if (peer) peers.set(vote.role, peer);
  }
  return peers;
}

function retryPeerFor(
  vote: AgentVoteResult,
  seat: IModelAdapter,
  adapter: IModelAdapter,
  defaultAdapter: IModelAdapter
): RetryPeer | undefined {
  const timing = vote.timing;
  if (!timing) return;
  const last = timing.attempts.at(-1);
  if (vote.source !== 'error' || last === undefined) return;
  // A lazy default can change providerId during detection.
  if (!last.fallback && seat !== defaultAdapter && last.cli !== adapterCliKey(defaultAdapter))
    return;
  if (isPinnedOrSameRoute(vote.role, seat, adapter)) return;
  const fallback =
    (vote as FailedSeat)[primaryFailure] ?? crossCliFallback(seat, last.cli, vote.error ?? '');
  return { adapter, fallback, timing };
}

function soleAnsweringPrimary(
  first: readonly AgentVoteResult[],
  seats: ReadonlyMap<VoterRole, IModelAdapter>
): IModelAdapter | undefined {
  const answered = new Set<IModelAdapter>();
  for (const vote of first) {
    if (vote.source !== 'llm') continue;
    const seat = seats.get(vote.role);
    if (seat === undefined || vote.timing?.attempts.at(-1)?.fallback === true) return undefined;
    answered.add(seat);
  }
  const [adapter] = answered;
  if (answered.size !== 1 || adapter === undefined) return undefined;
  return adapter;
}

function isPinnedOrSameRoute(
  role: VoterRole,
  seat: IModelAdapter,
  adapter: IModelAdapter
): boolean {
  return (
    adapterCliKey(seat) === adapterCliKey(adapter) ||
    (process.env[voterModelOverrideEnvKey(role)]?.trim() ?? '') !== ''
  );
}

export function withPeerFallback(
  result: AgentVoteResult,
  assigned: IModelAdapter,
  prior: AgentVoteResult | RetryPeer
): AgentVoteResult {
  const fallback =
    'source' in prior
      ? crossCliFallback(assigned, adapterCliKey(assigned), prior.error ?? '')
      : prior.fallback;
  if (result.source === 'error') {
    return preserveVoterAttemptTelemetry(result, { ...result, [primaryFailure]: fallback });
  }
  if ('source' in prior) return preserveVoterAttemptTelemetry(result, { ...result, fallback });
  const attempts = [...prior.timing.attempts, ...(result.timing?.attempts ?? [])];
  return preserveVoterAttemptTelemetry(result, { ...result, fallback, timing: { attempts } });
}
