/**
 * A seat that could not read the artifact is `unverifiable` (#6094).
 *
 * Extracted from `nexus-agents` `cli/voter-unverifiable.ts`.
 *
 * @module nexus-council/panel/voter-unverifiable
 */

import type { CouncilSeatResult, UnverifiableSignal } from '../types.js';

export const UNVERIFIABLE_STDERR_RE =
  /\bbwrap: |RTM_NEWADDR|filesystem-restricted execution requires bubblewrap|\b(?:sandbox|landlock)\b[^\n]*\b(?:denied|failed|not permitted)\b/i;

export const UNVERIFIABLE_REASONING_RE =
  /\bbwrap: |RTM_NEWADDR|\b(?:repository|source|shell) (?:reads?|access|execution|inspection) failed\b|\bcould not (?:read|inspect) the artifact\b/i;

const UNVERIFIABLE_PREFIX_RE = /^\s*UNVERIFIABLE:/i;

// One final filename character is sufficient. Repeating both overlapping classes
// makes the matcher backtrack over every split of the same filename.
const FILE_LINE_CITATION_RE = /(?:^|[\s(`'"])[\w./-]*[\w-]\.[a-z][a-z\d]{0,5}:\d+\b/i;

const RECOVERY_PHRASE_RE =
  /\b(?:retry|second attempt|subsequent attempt|re-?run) succeeded\b|\bthen read\b|\bwas able to read\b/i;

/** Which sub-rule of the reasoning fallback fired; reported for the debug log. */
export type UnverifiableReasoningRule = 'prefix' | 'error_without_recovery';

/** Evidence available after one completion: the transport's stderr, the parsed reasoning. */
export interface UnverifiableEvidence {
  readonly cliStderr?: string | undefined;
  readonly reasoning: string;
}

function assertsSuccessfulRead(reasoning: string): boolean {
  return RECOVERY_PHRASE_RE.test(reasoning) || FILE_LINE_CITATION_RE.test(reasoning);
}

/**
 * Classify a parsed vote as unverifiable, naming which evidence did it, or
 * `undefined` when the seat gave no sign of having failed to read.
 */
export function classifyUnverifiable(
  evidence: UnverifiableEvidence,
  onReasoningRule?: (rule: UnverifiableReasoningRule) => void
): UnverifiableSignal | undefined {
  const stderr = evidence.cliStderr ?? '';
  if (stderr !== '' && UNVERIFIABLE_STDERR_RE.test(stderr)) return 'stderr';
  const { reasoning } = evidence;
  if (UNVERIFIABLE_PREFIX_RE.test(reasoning)) {
    onReasoningRule?.('prefix');
    return 'reasoning';
  }
  if (UNVERIFIABLE_REASONING_RE.test(reasoning) && !assertsSuccessfulRead(reasoning)) {
    onReasoningRule?.('error_without_recovery');
    return 'reasoning';
  }
  return undefined;
}

/**
 * Re-record a parsed vote as an unverifiable seat, preserving host provenance fields.
 */
export function markUnverifiable<T extends CouncilSeatResult>(
  result: T,
  signal: UnverifiableSignal
): Omit<T, 'selectedOption' | 'source' | 'unverifiableSignal' | 'vote'> & {
  selectedOption?: undefined;
  source: 'unverifiable';
  unverifiableSignal: UnverifiableSignal;
  vote: Omit<
    CouncilSeatResult['vote'],
    'decision' | 'confidence' | 'conditions' | 'boundArtifactDigest' | 'artifactReadiness'
  > & {
    decision: 'abstain';
    confidence: 0;
    artifactReadiness: 'artifact_starved';
  };
} {
  const {
    selectedOption: _discarded,
    source: _source,
    unverifiableSignal: _signal,
    vote: original,
    ...rest
  } = result;
  const {
    decision: _decision,
    confidence: _confidence,
    conditions: _conditions,
    boundArtifactDigest: _discardedDigest,
    artifactReadiness: _discardedReadiness,
    ...vote
  } = original;
  return {
    ...rest,
    source: 'unverifiable' as const,
    unverifiableSignal: signal,
    vote: {
      ...vote,
      decision: 'abstain' as const,
      confidence: 0,
      artifactReadiness: 'artifact_starved' as const,
    },
  };
}

/**
 * An absent seat: one that errored, or one that answered without having read
 * the artifact.
 */
export function isAbsentSeat(v: Pick<CouncilSeatResult, 'source'>): boolean {
  return v.source === 'error' || v.source === 'unverifiable';
}
