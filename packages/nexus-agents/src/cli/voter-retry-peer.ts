import type { IModelAdapter } from '../core/index.js';
import type { AgentVoteResult, VoterRole } from './vote-types.js';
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

export interface RetryPeer {
  readonly adapter: IModelAdapter;
  readonly error: string;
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
  const defaultKey = adapterCliKey(defaultAdapter);
  for (const vote of first) {
    if (vote.source !== 'error' || vote.timing?.attempts.at(-1)?.cli !== defaultKey) continue;
    if (isPinnedOrSameRoute(vote.role, seats.get(vote.role), adapter)) continue;
    peers.set(vote.role, { adapter, error: vote.error ?? '' });
  }
  return peers;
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
  seat: IModelAdapter | undefined,
  adapter: IModelAdapter
): boolean {
  return (
    seat === undefined ||
    adapterCliKey(seat) === adapterCliKey(adapter) ||
    (process.env[voterModelOverrideEnvKey(role)]?.trim() ?? '') !== ''
  );
}

export function withPeerFallback(
  result: AgentVoteResult,
  assigned: IModelAdapter,
  prior: { readonly error?: string | undefined }
): AgentVoteResult {
  if (result.source === 'error') return result;
  const fallback = crossCliFallback(assigned, adapterCliKey(assigned), prior.error ?? '');
  return preserveVoterAttemptTelemetry(result, { ...result, fallback });
}
