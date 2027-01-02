import { describe, it, expect } from 'vitest';
import { replyCeiling, voteReplyTokens, panelOverhead } from './vote-reply-budget.js';

describe('vote reply budget', () => {
  it.each([undefined, '0', '6000junk', '8001', '6000.1', '-8000'])('defaults on %s', (raw) => {
    expect(replyCeiling(raw)).toBe(4000);
  });
  it.each(['4000', '6000', '8000', '16000', '32000'])(
    'reserves the configured ceiling %s',
    (raw) => {
      expect(panelOverhead(replyCeiling(raw))).toBe(12000 + Number(raw));
    }
  );
  const entry = { contextWindow: 128000, maxOutputTokens: 16000 };
  it('uses only exact and explicit alias data and refreshes on every attempt', () => {
    let cap = 1500;
    const registry = {
      hasAuthoritative: (id: string) => ['exact', 'alias'].includes(id),
      getEntry: () => ({ ...entry, maxOutputTokens: cap }),
    };
    expect(voteReplyTokens('exact', registry, 8000)).toBe(1500);
    cap = 24000;
    expect(voteReplyTokens('exact', registry, 32000)).toBe(24000);
    expect(voteReplyTokens('alias', registry, 16000)).toBe(16000);
    cap = 9000;
    expect(voteReplyTokens('alias', registry, 8000)).toBe(8000);
    expect(voteReplyTokens('fuzzy', registry, 8000)).toBe(4000);
    expect(voteReplyTokens('exact', registry, 4000)).toBe(4000);
  });
  it.each([undefined, 0, -1, 0.1, Infinity, NaN])(
    'ignores invalid output cap %s',
    (maxOutputTokens) => {
      expect(
        voteReplyTokens(
          'm',
          { hasAuthoritative: () => true, getEntry: () => ({ ...entry, maxOutputTokens }) },
          8000
        )
      ).toBe(4000);
    }
  );
  it.each([undefined, 0, 20000, NaN])('requires context room for expansion %s', (contextWindow) => {
    expect(
      voteReplyTokens(
        'm',
        { hasAuthoritative: () => true, getEntry: () => ({ ...entry, contextWindow }) },
        8000
      )
    ).toBe(4000);
  });
});
