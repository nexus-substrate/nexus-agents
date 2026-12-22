/**
 * #6590: with all four CLIs detectable and `NEXUS_DISABLED_CLIS=gemini,codex`,
 * no voter seat lands on gemini or codex.
 *
 * Runs the REAL `getAvailableClis` (only the adapter classes, auth probe and
 * breaker snapshot are stubbed), so the seat assignment exercises the same
 * detection the panel uses in production.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';

import type { CliName, HealthStatus } from '../cli-adapters/types.js';
import type { IModelAdapter } from '../core/index.js';
import { createLogger } from '../core/index.js';

// Each mock carries its class's real read-only declaration: gemini's agy
// adapter (#6962) and opencode (#6970) declare false, claude and codex true.
function mockAdapterClass(
  enforcesReadOnlyAnalysis = true
): new () => { healthCheck: () => Promise<HealthStatus>; enforcesReadOnlyAnalysis: boolean } {
  return class {
    enforcesReadOnlyAnalysis = enforcesReadOnlyAnalysis;
    healthCheck(): Promise<HealthStatus> {
      return Promise.resolve({
        healthy: true,
        version: '1.0.0',
        versionStatus: 'supported',
        message: 'ok',
        lastChecked: new Date(0),
      });
    }
  };
}

vi.mock('../cli-adapters/adapters/claude-adapter.js', () => ({
  ClaudeCliAdapter: mockAdapterClass(),
}));
vi.mock('../cli-adapters/adapters/gemini-adapter.js', () => ({
  GeminiCliAdapter: mockAdapterClass(false),
}));
vi.mock('../cli-adapters/adapters/codex-adapter.js', () => ({
  CodexCliAdapter: mockAdapterClass(),
}));
vi.mock('../cli-adapters/adapters/codex-mcp-adapter.js', () => ({
  CodexMcpAdapter: mockAdapterClass(),
}));
vi.mock('../cli-adapters/adapters/opencode-adapter.js', () => ({
  OpenCodeCliAdapter: mockAdapterClass(false),
}));
vi.mock('./cli-auth-probe.js', () => ({
  probeCli: (cli: CliName) =>
    Promise.resolve({ cli, state: 'authenticated', via: 'cli-credentials' }),
}));
vi.mock('../cli-adapters/codex-mcp-server-probe.js', () => ({
  codexMcpServerAvailable: () => true,
}));
vi.mock('../cli-adapters/cli-circuit-breaker.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../cli-adapters/cli-circuit-breaker.js')>()),
  getCliCircuitBreakerSnapshot: () => undefined,
}));
// Each seat's adapter carries its CLI as `modelId`, so the assignment names the CLI.
vi.mock('../adapters/unified-registry.js', () => ({
  getGlobalRegistry: () => ({
    getAdapterForCli: (cli: CliName) => ({ modelId: cli, providerId: cli }),
  }),
}));

const ROLES = [
  'architect',
  'security',
  'devex',
  'ai_ml',
  'pm',
  'catfish',
  'scope_steward',
] as const;
const FALLBACK = { modelId: 'fallback', providerId: 'fallback' } as unknown as IModelAdapter;

async function seatMap(roles: readonly string[] = ROLES): Promise<Record<string, string>> {
  const { assignPanelSeats } = await import('./voter-agents.js');
  const seats = await assignPanelSeats(
    FALLBACK,
    { roles: [...roles] as (typeof ROLES)[number][] },
    createLogger({ component: 'test' })
  );
  expect(seats.size).toBe(roles.length);
  return Object.fromEntries([...seats].map(([role, a]) => [role, a.modelId]));
}

async function seatClis(): Promise<string[]> {
  return Object.values(await seatMap());
}

describe('voter seat assignment honors NEXUS_DISABLED_CLIS (#6590)', () => {
  const saved = process.env['NEXUS_DISABLED_CLIS'];
  afterEach(() => {
    if (saved === undefined) delete process.env['NEXUS_DISABLED_CLIS'];
    else process.env['NEXUS_DISABLED_CLIS'] = saved;
  });

  it('spreads seats over the two read-only-enforcing CLIs when unset (#6962, #6970)', async () => {
    delete process.env['NEXUS_DISABLED_CLIS'];
    expect(new Set(await seatClis())).toEqual(new Set(['claude', 'codex']));
  });

  it('seats single serving CLI when only one read-only CLI is available (#7349)', async () => {
    process.env['NEXUS_DISABLED_CLIS'] = 'gemini,codex';
    const clis = await seatClis();
    expect(clis).not.toContain('gemini');
    expect(clis).not.toContain('codex');
    // Only claude still serves (opencode refuses read-only, #6970).
    // #7349: use the single available read-only CLI rather than discarding it for fallback.
    expect(new Set(clis)).toEqual(new Set(['claude']));
  });

  it('seats fallback when no read-only CLI is available (#7349)', async () => {
    process.env['NEXUS_DISABLED_CLIS'] = 'gemini,codex,claude,opencode';
    const clis = await seatClis();
    expect(new Set(clis)).toEqual(new Set(['fallback']));
  });
});

describe('default panel seats only CLIs that enforce read-only analysis (#6962, #6970)', () => {
  const saved = process.env['NEXUS_DISABLED_CLIS'];
  afterEach(() => {
    if (saved === undefined) delete process.env['NEXUS_DISABLED_CLIS'];
    else process.env['NEXUS_DISABLED_CLIS'] = saved;
  });

  // Before #6962 security and catfish were dealt to gemini, whose agy adapter
  // refuses read-only analysis, so both seats errored on every panel; #6970
  // did the same to opencode's devex and catfish seats.
  it('deals every seat to claude or codex, none to gemini or opencode', async () => {
    delete process.env['NEXUS_DISABLED_CLIS'];
    expect(await seatMap()).toEqual({
      architect: 'claude',
      security: 'codex',
      devex: 'claude',
      ai_ml: 'codex',
      pm: 'claude',
      catfish: 'codex',
      scope_steward: 'claude',
    });
  });

  it('keeps the anthropic and openai families both seated (>=2 families)', async () => {
    delete process.env['NEXUS_DISABLED_CLIS'];
    const clis = await seatClis();
    expect(clis).toContain('claude');
    expect(clis).toContain('codex');
    expect(new Set(clis).size).toBeGreaterThanOrEqual(2);
  });

  it('quick panel seats claude and codex', async () => {
    delete process.env['NEXUS_DISABLED_CLIS'];
    expect(await seatMap(['architect', 'security', 'scope_steward'])).toEqual({
      architect: 'claude',
      security: 'codex',
      scope_steward: 'claude',
    });
  });
});

describe('native voting inventory', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('uses each visible model before reusing one on a sole eligible CLI', async () => {
    vi.stubEnv('NEXUS_DISABLED_CLIS', 'claude,gemini,opencode');
    vi.stubEnv('NEXUS_DYNAMIC_MODELS', 'true');
    vi.stubEnv('NEXUS_ROUTE_MODEL_SELECTION', 'true');
    const catalog = await import('../cli-adapters/adapters/codex-discovery.js');
    const probe = vi
      .spyOn(catalog, 'listCodexModels')
      .mockResolvedValue([{ id: 'new-primary' }, { id: 'new-secondary' }]);
    expect(await seatMap(['architect', 'security', 'devex'])).toEqual({
      architect: 'new-primary',
      security: 'new-secondary',
      devex: 'new-primary',
    });
    probe.mockResolvedValue([{ id: 'single-new' }]);
    expect(new Set(await seatClis())).toEqual(new Set(['single-new']));
    probe.mockResolvedValue([]);
    expect(new Set(await seatClis())).toEqual(new Set(['codex']));
  });

  it('keeps CLI distribution, respects explicit overrides and never probes a disabled provider', async () => {
    vi.stubEnv('NEXUS_DYNAMIC_MODELS', 'true');
    vi.stubEnv('NEXUS_ROUTE_MODEL_SELECTION', 'true');
    vi.stubEnv('NEXUS_DISABLED_CLIS', 'gemini,opencode');
    vi.stubEnv('NEXUS_VOTER_MODEL_SECURITY', 'pinned');
    const catalog = await import('../cli-adapters/adapters/codex-discovery.js');
    const probe = vi.spyOn(catalog, 'listCodexModels').mockResolvedValue([{ id: 'next' }]);
    expect(await seatMap(['architect', 'security', 'devex', 'pm'])).toEqual({
      architect: 'claude',
      security: 'codex',
      devex: 'claude',
      pm: 'next',
    });
    vi.stubEnv('NEXUS_DISABLED_CLIS', 'gemini,opencode,codex');
    await seatMap();
    expect(probe).toHaveBeenCalledTimes(1);
  });
});
