/** Shared request and packing limits for voter replies. */
import { getDefaultRegistry } from './model-registry.js';

const DEFAULT_REPLY = 4_000;
type Ceiling = 4000 | 6000 | 8000;

export function replyCeiling(raw: string | undefined): Ceiling {
  if (raw === '8000') return 8000;
  if (raw === '6000') return 6000;
  return DEFAULT_REPLY;
}

// Snapshot once so an environment change cannot enlarge a pre-packed vote.
export const VOTE_REPLY_CEILING = replyCeiling(process.env['NEXUS_VOTE_REPLY_TOKENS']);

export function panelOverhead(ceiling: Ceiling): number {
  return 12_000 + ceiling;
}

interface OutputRegistry {
  hasAuthoritative(id: string): boolean;
  getEntry(id: string): {
    readonly maxOutputTokens?: number | undefined;
    readonly contextWindow?: number | undefined;
  };
}

/** hasAuthoritative accepts only canonical ids and registered aliases. */
export function voteReplyTokens(
  modelId: string,
  registry: OutputRegistry = getDefaultRegistry(),
  ceiling: Ceiling = VOTE_REPLY_CEILING
): number {
  if (!registry.hasAuthoritative(modelId)) return DEFAULT_REPLY;
  const { maxOutputTokens, contextWindow } = registry.getEntry(modelId);
  if (
    maxOutputTokens === undefined ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens <= 0
  )
    return DEFAULT_REPLY;
  const room =
    contextWindow !== undefined &&
    Number.isSafeInteger(contextWindow) &&
    contextWindow > panelOverhead(ceiling);
  return Math.min(maxOutputTokens, room ? ceiling : DEFAULT_REPLY);
}
