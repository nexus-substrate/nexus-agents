/**
 * Cross-language golden vector parity tests (`council-protocol/v1`) shared
 * between `nexus-council` (TypeScript) and `openrig-lab/lab/council_gate.py` (Python).
 *
 * Any drift in reviewed-diff hashing, security-first packing, option-tally
 * arithmetic, or v1.4 PrReviewRecord canonical SHA-256 fails this suite.
 */

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  applyPartialCoverageGate,
  computePrReviewRecordHash,
  computeReviewedDiffHash,
  evaluateOptionThreshold,
  hasFileBoundaries,
  looksLikeUnifiedDiff,
  MAX_REVIEWED_DIFF_BYTES,
  PrReviewRecordSchema,
  reviewedDiffWasTruncated,
  securityFirstPack,
  splitByFile,
  tallyOptions,
  verifyPrReviewRecordSet,
  type PrReviewRecord,
  type TallyableVote,
} from './index.js';

interface VectorFile {
  reviewedDiffHash: Array<{
    name: string;
    diff?: string;
    repeatChar?: string;
    repeatCount?: number;
    truncated: boolean;
    expectedSha256: string;
  }>;
  securityFirstPack: Array<{
    name: string;
    budget: number;
    diff: string;
    expectedReviewedFiles: string[];
    expectedDroppedFiles: string[];
    expectedPartial: boolean;
  }>;
  optionTally: Array<{
    name: string;
    declaredOptions: string[];
    votes: TallyableVote[];
    expectedSupermajorityApproved: boolean;
    expectedUnanimousApproved: boolean;
    expectedMajorityApproved: boolean;
    expectedLeadingOption: string;
    expectedLeadingCount: number;
    expectedUnattributedApprovals: number;
  }>;
  prReviewRecordHash: Array<{
    name: string;
    expectedSha256: string;
    payload: Omit<PrReviewRecord, 'hash'>;
  }>;
}

const here = dirname(fileURLToPath(import.meta.url));
const vectors = JSON.parse(
  readFileSync(join(here, 'fixtures/council_protocol_v1.json'), 'utf-8')
) as VectorFile;

describe('council-protocol/v1 golden vector parity', () => {
  it('computes identical reviewedDiffHash and truncation flags', () => {
    for (const v of vectors.reviewedDiffHash) {
      const diff = v.diff ?? (v.repeatChar ?? '').repeat(v.repeatCount ?? 0);
      expect(reviewedDiffWasTruncated(diff), v.name).toBe(v.truncated);
      const digest = computeReviewedDiffHash(diff);
      expect(digest, v.name).toBe(v.expectedSha256);
      if (v.truncated) {
        expect(Buffer.byteLength(diff, 'utf-8')).toBeGreaterThan(MAX_REVIEWED_DIFF_BYTES);
        // Two diffs sharing the first 50,000 UTF-8 bytes must hash identically.
        expect(computeReviewedDiffHash(`${diff}EXTRA_SUFFIX`)).toBe(digest);
      }
    }
  });

  it('matches securityFirstPack file order, greedy stop, and partial flags', () => {
    for (const v of vectors.securityFirstPack) {
      expect(looksLikeUnifiedDiff(v.diff), v.name).toBe(true);
      expect(hasFileBoundaries(v.diff), v.name).toBe(true);
      const packed = securityFirstPack(splitByFile(v.diff), v.budget);
      expect(packed.reviewedFiles, v.name).toEqual(v.expectedReviewedFiles);
      expect(packed.droppedFiles, v.name).toEqual(v.expectedDroppedFiles);
      expect(packed.partial, v.name).toBe(v.expectedPartial);
    }
  });

  it('matches optionTally counts and majority/supermajority/unanimous verdicts', () => {
    for (const v of vectors.optionTally) {
      const tally = tallyOptions(v.votes, v.declaredOptions);
      expect(tally.leadingOption, v.name).toBe(v.expectedLeadingOption);
      expect(tally.leadingCount, v.name).toBe(v.expectedLeadingCount);
      expect(tally.unattributedApprovals, v.name).toBe(v.expectedUnattributedApprovals);
      expect(evaluateOptionThreshold(tally, 'supermajority').approved, v.name).toBe(
        v.expectedSupermajorityApproved
      );
      expect(evaluateOptionThreshold(tally, 'unanimous').approved, v.name).toBe(
        v.expectedUnanimousApproved
      );
      expect(evaluateOptionThreshold(tally, 'majority').approved, v.name).toBe(
        v.expectedMajorityApproved
      );
    }
  });

  it('reproduces pinned v1.4 PrReviewRecord SHA-256 and verifies record set', () => {
    for (const v of vectors.prReviewRecordHash) {
      const digest = computePrReviewRecordHash(v.payload);
      expect(digest, v.name).toBe(v.expectedSha256);
      const record = PrReviewRecordSchema.parse({ ...v.payload, hash: digest });
      expect(verifyPrReviewRecordSet([record])).toEqual({ ok: true, recordCount: 1 });
      const tampered: PrReviewRecord = { ...record, verdict: 'request_changes' };
      const bad = verifyPrReviewRecordSet([tampered]);
      expect(bad.ok).toBe(false);
    }
  });

  it('degrades verified-approve on partial coverage while preserving blockers', () => {
    const partial = {
      reviewedFiles: 1,
      totalFiles: 2,
      droppedFiles: ['docs/readme.md'],
      partial: true,
      strategy: 'budget' as const,
    };
    const degraded = applyPartialCoverageGate({ decision: 'approve', verified: true }, partial);
    expect(degraded.decision).toBe('abstain');
    expect(degraded.verified).toBe(false);

    const blocker = applyPartialCoverageGate(
      { decision: 'request_changes', verified: true, reason: 'auth bug' },
      partial
    );
    expect(blocker).toEqual({ decision: 'request_changes', verified: true, reason: 'auth bug' });
  });
});
