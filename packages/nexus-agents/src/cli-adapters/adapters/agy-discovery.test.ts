import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { buildChildEnv } from '../subprocess-env.js';
import { discoverAgyModels, parseAgyModels } from './agy-discovery.js';

vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFileSync: vi.fn(() => 'gemini-next-high\tNext'),
}));

describe('AGY inventory', () => {
  it('probes once using the same filtered environment as Gemini execution', () => {
    expect(discoverAgyModels()).toEqual(['gemini-next-high']);
    expect(discoverAgyModels()).toEqual(['gemini-next-high']);
    expect(execFileSync).toHaveBeenCalledTimes(1);
    const options = vi.mocked(execFileSync).mock.calls[0]?.[2];
    expect(options?.env).toBeDefined();
    expect(Object.keys(options?.env ?? {}).sort()).toEqual(
      Object.keys(buildChildEnv('gemini')).sort()
    );
  });

  it('bounds the probe and caches an empty inventory after timeout', async () => {
    vi.resetModules();
    const { discoverAgyModels: freshProbe } = await import('./agy-discovery.js');
    vi.mocked(execFileSync)
      .mockClear()
      .mockImplementationOnce(() => {
        throw Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' });
      });
    expect(freshProbe()).toEqual([]);
    expect(freshProbe()).toEqual([]);
    expect(execFileSync).toHaveBeenCalledTimes(1);
    const options = vi.mocked(execFileSync).mock.calls[0]?.[2];
    expect(options?.timeout).toBe(5000);
    expect(options?.killSignal).toBe('SIGKILL');
    expect(options?.maxBuffer).toBe(256 * 1024);
  });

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
