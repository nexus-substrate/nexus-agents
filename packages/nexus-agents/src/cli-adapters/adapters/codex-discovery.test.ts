import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: vi.fn(),
}));

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('NEXUS_DYNAMIC_MODELS', 'true');
  vi.stubEnv('ANTHROPIC_API_KEY', 'never-forward');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
  vi.useRealTimers();
});

function respond(stdout: string, error: Error | null = null): void {
  vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
    const callback = args[3] as (error: Error | null, stdout: string) => void;
    callback(error, stdout);
    return { stdin: { end: vi.fn() } } as unknown as ReturnType<typeof execFile>;
  });
}

it('shares a bounded probe, respects catalog order and only exposes listed model slugs', async () => {
  const { listCodexModels } = await import('./codex-discovery.js');
  const models = ['future-z', 'future-a', 'future-z', '--flag', 'invalid arg', ''].map((slug) => ({
    slug,
    visibility: 'list',
  }));
  respond(
    JSON.stringify({ models: [...models, { slug: 'private', visibility: 'hide' }, null, {}] })
  );
  const [a, b] = await Promise.all([listCodexModels(), listCodexModels()]);
  expect(a.map((m) => m.id)).toEqual(['future-z', 'future-a']);
  expect(b).toEqual(a);
  expect(execFile).toHaveBeenCalledTimes(1);
  expect(execFile).toHaveBeenCalledWith(
    'codex',
    ['debug', 'models'],
    expect.objectContaining({
      timeout: 5000,
      maxBuffer: 4194304,
      env: expect.not.objectContaining({ ANTHROPIC_API_KEY: 'never-forward' }),
    }),
    expect.any(Function)
  );
});

it('does not invent candidates after failure and retries after the negative TTL', async () => {
  vi.useFakeTimers();
  const { listCodexModels } = await import('./codex-discovery.js');
  respond('', new Error('timeout'));
  await expect(listCodexModels()).rejects.toThrow();
  await expect(listCodexModels()).rejects.toThrow();
  expect(execFile).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(31000);
  respond('bad json');
  await expect(listCodexModels()).rejects.toThrow();
  vi.advanceTimersByTime(31000);
  respond('{"models":[{"slug":"future","visibility":"list"}]}');
  expect(await listCodexModels()).toEqual([{ id: 'future', provider: 'openai' }]);
  vi.advanceTimersByTime(301000);
  respond('{"models":[]}');
  expect(await listCodexModels()).toEqual([]);
});

it('does not probe when disabled', async () => {
  vi.stubEnv('NEXUS_DYNAMIC_MODELS', 'false');
  const { listCodexModels } = await import('./codex-discovery.js');
  expect((await listCodexModels()).length).toBeGreaterThan(0);
  expect(execFile).not.toHaveBeenCalled();
});

it('does not share cached models across Codex homes', async () => {
  const { listCodexModels } = await import('./codex-discovery.js');
  vi.stubEnv('CODEX_HOME', '/one');
  respond('{"models":[{"slug":"first","visibility":"list"}]}');
  expect(await listCodexModels()).toHaveLength(1);
  vi.stubEnv('CODEX_HOME', '/two');
  respond('{"models":[]}');
  expect(await listCodexModels()).toEqual([]);
});
