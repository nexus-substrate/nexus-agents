import { describe, expect, it } from 'vitest';

import { CLI_NAMES } from '../config/model-capabilities-types.js';

import { cliToolLabel } from './cli-display-name.js';

describe('cliToolLabel', () => {
  it('names the tool the gemini slot actually runs', () => {
    expect(cliToolLabel('gemini')).toBe('Antigravity (agy)');
  });

  it('keeps the established labels for the other tools', () => {
    expect(cliToolLabel('claude')).toBe('Claude CLI');
    expect(cliToolLabel('codex')).toBe('Codex CLI');
    expect(cliToolLabel('opencode')).toBe('Opencode CLI');
  });

  it('gives every known tool a label that is not empty', () => {
    for (const cli of CLI_NAMES) expect(cliToolLabel(cli).length).toBeGreaterThan(0);
  });
});
