import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatMcpTimeoutLines } from './doctor-mcp-timeouts.js';

describe('doctor MCP timeout diagnostics', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('shows the effective class guard, its override, and cap separately', () => {
    vi.stubEnv('NEXUS_TIMEOUT_CLASS_MULTI_LLM_PANEL_MS', '4000000');
    const output = formatMcpTimeoutLines().join('\n');
    expect(output).toContain('multi-llm-panel 3600000ms');
    expect(output).toContain(
      'NEXUS_TIMEOUT_CLASS_MULTI_LLM_PANEL_MS, requested 4000000ms, cap 3600000ms'
    );
    expect(output).toContain('limited by cap after override');
    expect(output).toContain('Client deadline and progress reset policy are unknown');
  });
});
