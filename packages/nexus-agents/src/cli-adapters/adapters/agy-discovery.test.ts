import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAgyModels } from './agy-discovery.js';

describe('AGY inventory', () => {
  it('parses the captured native catalog without a release-specific map', () => {
    const table = readFileSync(
      new URL('../../config/fixtures/agy-1.6.2-models.txt', import.meta.url),
      'utf8'
    );
    expect(parseAgyModels(table)).toHaveLength(15);
  });
  it('filters other providers, orchestrators, malformed rows and duplicates', () => {
    const table = [
      'noise',
      'gemini-bad name',
      'claude-5',
      'gemini-pro-orchestrator',
      'gemini-next-high',
      'gemini-next-high',
      'gemini-3.9-low',
      '--help',
      'gemini-../bad',
    ]
      .map((id) => id + '\tLabel')
      .join('\r\n');
    expect(parseAgyModels(table)).toEqual(['gemini-next-high', 'gemini-3.9-low']);
    expect(parseAgyModels('gemini-untitled\n')).toEqual([]);
  });
});
