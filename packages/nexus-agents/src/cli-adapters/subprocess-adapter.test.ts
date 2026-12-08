/**
 * Tests for SubprocessCliAdapter
 *
 * Verifies subprocess execution, stdin handling, timeout, error handling,
 * and response parsing for CLI adapters that use child_process.spawn.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { Writable, Readable } from 'node:stream';

import type { CliTask, ResolvedExecutionOptions, ICliResponseParser } from './types.js';
import type { CommandConfig } from './subprocess-adapter.js';
import { SubprocessCliAdapter, SIGKILL_GRACE_MS } from './subprocess-adapter.js';
import { getDefaultCliCircuitBreakerRegistry } from './cli-circuit-breaker.js';
import { isCallerCancelled } from '../adapters/abort-utils.js';
import type { CommandWrapper } from './exec-file-tree.js';

// Mock node:child_process
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: vi.fn(),
  };
});

// Import spawn after mock setup
import { spawn } from 'node:child_process';
const mockSpawn = vi.mocked(spawn);

/**
 * Mock ChildProcess factory
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
function createMockChildProcess() {
  const emitter = new EventEmitter();
  const stdin = new Writable({
    write(_chunk, _encoding, callback) {
      callback();
    },
  });
  const stdout = new Readable({ read() {} });
  const stderr = new Readable({ read() {} });

  const mockChild = Object.assign(emitter, {
    stdin,
    stdout,
    stderr,
    kill: vi.fn(),
    pid: 1234,
    // exitCode/signalCode are read by #3026 finding 1's SIGKILL escalation
    // path (only fires when both are still null after the SIGTERM grace
    // period — meaning the child has not exited). Default to null so the
    // mock matches a still-running child; tests that simulate a child
    // exiting cleanly should `close` the emitter before the grace timer.
    exitCode: null as number | null,
    signalCode: null as string | null,
  }) as unknown as ChildProcess;

  return { mockChild, stdin, stdout, stderr };
}

/**
 * Concrete test implementation of SubprocessCliAdapter
 */
class TestSubprocessAdapter extends SubprocessCliAdapter {
  override readonly name = 'claude' as const;
  readonly version = '1.0.0';
  // Disable retry for unit tests that test single-attempt behavior
  protected override readonly transientRetry = { enabled: false };

  protected readonly parser: ICliResponseParser = {
    name: 'test-parser',
    supportedVersionRange: '>=1.0.0',
    parse: (raw: string) => raw,
    extractResponse: (output: string) => output.trim() || null,
    extractUsage: () => null,
    extractSessionId: () => null,
  };

  private commandConfig: CommandConfig = { command: 'echo', args: [] };

  setCommandConfig(config: CommandConfig): void {
    this.commandConfig = config;
  }

  protected getCommand(_task: CliTask): CommandConfig {
    return this.commandConfig;
  }

  // eslint-disable-next-line @typescript-eslint/explicit-function-return-type
  getModelInfo() {
    return {
      id: 'test-model',
      name: 'Test Model',
      contextWindow: 100000,
      maxOutput: 10000,
      costPerMillionInput: 1.0,
      costPerMillionOutput: 2.0,
    };
  }
}

describe('SubprocessCliAdapter', () => {
  let adapter: TestSubprocessAdapter;

  beforeEach(() => {
    adapter = new TestSubprocessAdapter();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('constructor and identity', () => {
    it('should have correct name', () => {
      expect(adapter.name).toBe('claude');
    });

    it('should have correct version', () => {
      expect(adapter.version).toBe('1.0.0');
    });

    it('should have subprocess transport', () => {
      expect(adapter.transport).toBe('subprocess');
    });
  });

  describe('getCommand sees the resolved timeout (#6277)', () => {
    it('hands options.timeoutMs to getCommand when the task carries none', async () => {
      // agy sizes its own --print-timeout from the task; the voter passes the
      // budget through ExecutionOptions, so the seam must copy it onto the task.
      const seen: Array<number | undefined> = [];
      const spy = adapter as unknown as { getCommand: (t: CliTask) => CommandConfig };
      const original = spy.getCommand.bind(adapter);
      spy.getCommand = (t: CliTask): CommandConfig => {
        seen.push(t.timeoutMs);
        return original(t);
      };
      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      await adapter.initialize();
      const promise = adapter.execute({ content: 'test' }, { timeoutMs: 42_000 });
      await vi.waitFor(() => {
        expect(mockSpawn).toHaveBeenCalledOnce();
      });
      stdout.push('response\n');
      stdout.push(null);
      mockChild.emit('close', 0);
      await promise;

      expect(seen).toHaveLength(1);
      expect(seen[0]).toBeLessThanOrEqual(42_000);
      expect(seen[0]).toBeGreaterThan(0);
    });

    it('keeps an explicit task.timeoutMs over the resolved option', async () => {
      const seen: Array<number | undefined> = [];
      const spy = adapter as unknown as { getCommand: (t: CliTask) => CommandConfig };
      const original = spy.getCommand.bind(adapter);
      spy.getCommand = (t: CliTask): CommandConfig => {
        seen.push(t.timeoutMs);
        return original(t);
      };
      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      await adapter.initialize();
      const promise = adapter.execute({ content: 'test', timeoutMs: 7_000 }, { timeoutMs: 42_000 });
      await vi.waitFor(() => {
        expect(mockSpawn).toHaveBeenCalledOnce();
      });
      stdout.push('response\n');
      stdout.push(null);
      mockChild.emit('close', 0);
      await promise;

      expect(seen).toEqual([7_000]);
    });
  });

  describe('subprocess working directory (#6358)', () => {
    it('wraps the actual model CLI spawn, including configuration and hooks', async () => {
      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);
      const wrapper = vi.fn<CommandWrapper>((command, args, options) => ({
        command: '/trusted/bwrap',
        args: ['--', command, ...args],
        options: { ...options, env: { ...options.env, SANDBOX_MARKER: 'private' } },
      }));
      await adapter.initialize();
      const promise = adapter.execute({
        content: 'test',
        options: { workDir: '/scratch/workspace' },
        wrapper,
      });
      await vi.waitFor(() => {
        expect(mockSpawn).toHaveBeenCalledOnce();
      });
      stdout.push('response\n');
      stdout.push(null);
      mockChild.emit('close', 0);
      await promise;

      expect(wrapper).toHaveBeenCalledOnce();
      expect(mockSpawn).toHaveBeenCalledWith(
        '/trusted/bwrap',
        ['--', 'echo'],
        expect.objectContaining({
          cwd: '/scratch/workspace',
          env: expect.objectContaining({ SANDBOX_MARKER: 'private' }),
        })
      );
    });

    it('starts the seat in the supplied workspace, preserving spaces in its path', async () => {
      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);
      const workDir = '/tmp/vote scratch checkout';
      await adapter.initialize();

      const promise = adapter.execute({ content: 'test', options: { workDir } });
      await vi.waitFor(() => {
        expect(mockSpawn).toHaveBeenCalledOnce();
      });
      stdout.push('response\n');
      stdout.push(null);
      mockChild.emit('close', 0);
      await promise;

      expect(mockSpawn.mock.calls[0]?.[2]).toHaveProperty('cwd', workDir);
    });

    it.each([
      ['absent options', undefined],
      ['absent workDir', {}],
      ['empty workDir', { workDir: '' }],
      ['blank workDir', { workDir: '   ' }],
      ['non-string workDir', { workDir: 42 }],
    ])('omits cwd for %s so the subprocess inherits the caller directory', async (_, options) => {
      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);
      await adapter.initialize();

      const promise = adapter.execute({
        content: 'test',
        ...(options === undefined ? {} : { options }),
      });
      await vi.waitFor(() => {
        expect(mockSpawn).toHaveBeenCalledOnce();
      });
      stdout.push('response\n');
      stdout.push(null);
      mockChild.emit('close', 0);
      await promise;

      expect(mockSpawn).toHaveBeenCalledOnce();
      expect(mockSpawn.mock.calls[0]?.[2]).not.toHaveProperty('cwd');
    });
  });

  describe('initialize() and dispose()', () => {
    it('should set initialized flag on initialize', async () => {
      await adapter.initialize();
      // Access protected field via execute to verify initialization
      const task: CliTask = { content: 'test' };
      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.execute(task);
      await vi.waitFor(() => {
        expect(mockSpawn).toHaveBeenCalledOnce();
      });
      stdout.push('response\n');
      stdout.push(null);
      mockChild.emit('close', 0);

      await promise;
      // If initialized was false, execute would call initialize again
      expect(mockSpawn).toHaveBeenCalledOnce();
    });

    it('should clear initialized flag on dispose', async () => {
      await adapter.initialize();
      await adapter.dispose();

      // After dispose, execute should re-initialize
      const task: CliTask = { content: 'test' };
      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.execute(task);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('response\n'));
        mockChild.emit('close', 0);
      });

      await promise;
      expect(mockSpawn).toHaveBeenCalledOnce();
    });
  });

  describe('executeTask() - success cases', () => {
    it('should spawn command and return ok result', async () => {
      adapter.setCommandConfig({ command: 'echo', args: ['hello'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Simulate stdout data - needs to be async
      setImmediate(() => {
        stdout.emit('data', Buffer.from('hello\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.text).toBe('hello');
      }
      expect(mockSpawn).toHaveBeenCalledWith('echo', ['hello'], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: expect.objectContaining({}),
      });
    });

    it('surfaces non-empty stderr on a SUCCESSFUL run as response.stderr (#6094)', async () => {
      // A sandboxed shell failure inside the CLI's own tool loop lands on the
      // CLI's stderr while the model still returns a parsed answer on stdout.
      // The bytes were captured and discarded here; the voter classifier needs
      // them as its structured signal.
      adapter.setCommandConfig({ command: 'echo', args: ['hello'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };
      const { mockChild, stdout, stderr } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);
      setImmediate(() => {
        stderr.emit(
          'data',
          Buffer.from('bwrap: loopback: Failed RTM_NEWADDR: Operation not permitted\n')
        );
        stdout.emit('data', Buffer.from('{"decision":"approve"}\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;
      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.text).toBe('{"decision":"approve"}');
        expect(result.value.stderr).toContain('bwrap: loopback: Failed RTM_NEWADDR');
      }
    });

    it('a clean run carries no stderr key at all', async () => {
      adapter.setCommandConfig({ command: 'echo', args: ['hello'] });
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };
      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);
      const promise = adapter.executeTask({ content: 'test' }, options);
      setImmediate(() => {
        stdout.emit('data', Buffer.from('hello\n'));
        mockChild.emit('close', 0);
      });
      const result = await promise;
      expect(result.ok).toBe(true);
      if (result.ok) expect('stderr' in result.value).toBe(false);
    });

    it('should handle multiple stdout chunks', async () => {
      adapter.setCommandConfig({ command: 'cat', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Simulate multiple chunks
      setImmediate(() => {
        stdout.emit('data', Buffer.from('first '));
        stdout.emit('data', Buffer.from('second '));
        stdout.emit('data', Buffer.from('third\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.text).toBe('first second third');
      }
    });

    it('should include durationMs in response', async () => {
      adapter.setCommandConfig({ command: 'echo', args: ['test'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('test\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.durationMs).toBeTypeOf('number');
        expect(result.value.durationMs).toBeGreaterThanOrEqual(0);
      }
    });
  });

  describe('executeTask() - stdin handling', () => {
    it('should write stdin when provided', async () => {
      const stdinContent = 'multi\nline\ncontent';
      adapter.setCommandConfig({
        command: 'cat',
        args: [],
        stdin: stdinContent,
      });

      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdin, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const writeSpy = vi.spyOn(stdin, 'write');
      const endSpy = vi.spyOn(stdin, 'end');

      const promise = adapter.executeTask(task, options);

      // Simulate command echoing stdin
      setImmediate(() => {
        stdout.emit('data', Buffer.from(stdinContent));
        mockChild.emit('close', 0);
      });

      await promise;

      expect(writeSpy).toHaveBeenCalledWith(stdinContent);
      expect(endSpy).toHaveBeenCalled();
    });

    it('should close stdin even when no stdin content provided', async () => {
      adapter.setCommandConfig({ command: 'echo', args: ['test'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdin, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const endSpy = vi.spyOn(stdin, 'end');

      const promise = adapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('test\n'));
        mockChild.emit('close', 0);
      });

      await promise;

      expect(endSpy).toHaveBeenCalled();
    });
  });

  describe('executeTask() - timeout handling', () => {
    it('should kill process on timeout', async () => {
      vi.useFakeTimers();

      adapter.setCommandConfig({ command: 'sleep', args: ['10'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 1000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Fast-forward past timeout
      vi.advanceTimersByTime(1001);

      // Verify kill was called
      expect(mockChild.kill).toHaveBeenCalledWith('SIGTERM');

      // Simulate close after kill
      mockChild.emit('close', null);

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('TIMEOUT');
        expect(result.error.message).toBe('Execution timed out');
      }

      vi.useRealTimers();
    });

    // #3026 finding 1: SIGTERM-only timeout could leave zombie subprocesses
    // when the child ignores SIGTERM. The escalation path fires SIGKILL
    // after SIGKILL_GRACE_MS if the child still hasn't exited.
    it('escalates to SIGKILL when child ignores SIGTERM (#3026 finding 1)', async () => {
      vi.useFakeTimers();

      adapter.setCommandConfig({ command: 'sleep', args: ['10'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 1000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Fast-forward past the primary timeout → SIGTERM fires.
      vi.advanceTimersByTime(1001);
      expect(mockChild.kill).toHaveBeenCalledWith('SIGTERM');
      expect(mockChild.kill).toHaveBeenCalledTimes(1);

      // Child ignores SIGTERM (exitCode/signalCode stay null). Fast-forward
      // past the SIGKILL grace window — SIGKILL should now fire.
      vi.advanceTimersByTime(SIGKILL_GRACE_MS + 1);
      expect(mockChild.kill).toHaveBeenCalledWith('SIGKILL');
      expect(mockChild.kill).toHaveBeenCalledTimes(2);

      // Once the OS force-reaps, the close handler fires.
      mockChild.emit('close', null);
      const result = await promise;
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe('TIMEOUT');

      vi.useRealTimers();
    });

    it('does NOT escalate to SIGKILL when child exits cleanly within grace window (#3026 finding 1)', async () => {
      vi.useFakeTimers();

      adapter.setCommandConfig({ command: 'sleep', args: ['10'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 1000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);
      vi.advanceTimersByTime(1001);
      expect(mockChild.kill).toHaveBeenCalledWith('SIGTERM');

      // Child responds to SIGTERM and exits within the grace window —
      // the SIGKILL timer fires but the exitCode === null check fails so
      // no second kill() call happens.
      (mockChild as unknown as { exitCode: number }).exitCode = 143;
      mockChild.emit('close', 143);
      await promise;

      // Advance well past grace; SIGKILL should NOT have been called.
      vi.advanceTimersByTime(SIGKILL_GRACE_MS * 2);
      expect(mockChild.kill).toHaveBeenCalledTimes(1);
      expect(mockChild.kill).not.toHaveBeenCalledWith('SIGKILL');

      vi.useRealTimers();
    });

    it('should clear timeout on successful completion', async () => {
      vi.useFakeTimers();

      adapter.setCommandConfig({ command: 'echo', args: ['fast'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Complete quickly
      stdout.emit('data', Buffer.from('fast\n'));
      mockChild.emit('close', 0);

      const result = await promise;

      expect(result.ok).toBe(true);

      // Fast-forward to verify timeout was cleared
      vi.advanceTimersByTime(6000);
      expect(mockChild.kill).not.toHaveBeenCalled();

      vi.useRealTimers();
    });
  });

  // #3026 finding 2: callers that use Promise.race + timeout to bound
  // adapter calls (parallel-exploration, consensus-plan,
  // triangulated-review) need a way to cancel the still-running
  // subprocess when the race timeout wins, otherwise the orphaned
  // process keeps writing outcomes for a decision that has already
  // been made.
  describe('executeTask() - AbortSignal (#3026 finding 2)', () => {
    it('fast-fails before spawn when signal is already aborted', async () => {
      adapter.setCommandConfig({ command: 'sleep', args: ['10'] });
      const task: CliTask = { content: 'test' };
      const controller = new AbortController();
      controller.abort();

      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: false,
        maxRetries: 0,
        trackUsage: true,
        onProgress: undefined,
        signal: controller.signal,
      };

      const result = await adapter.executeTask(task, options);

      expect(mockSpawn).not.toHaveBeenCalled();
      expect(result.ok).toBe(false);
      if (!result.ok) {
        // #6691: a caller cancel is not a timeout.
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(isCallerCancelled(result.error)).toBe(true);
        expect(result.error.message).toContain('Aborted before spawn');
      }
    });

    it('SIGTERMs the child when signal aborts mid-execution', async () => {
      adapter.setCommandConfig({ command: 'sleep', args: ['10'] });
      const task: CliTask = { content: 'test' };
      const controller = new AbortController();

      const options: ResolvedExecutionOptions = {
        timeoutMs: 60_000,
        allowRetry: false,
        maxRetries: 0,
        trackUsage: true,
        onProgress: undefined,
        signal: controller.signal,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Abort after spawn — should SIGTERM the running child.
      await Promise.resolve();
      controller.abort();

      const result = await promise;

      expect(mockChild.kill).toHaveBeenCalledWith('SIGTERM');
      expect(result.ok).toBe(false);
      if (!result.ok) {
        // #6691: a caller cancel is not a timeout.
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(isCallerCancelled(result.error)).toBe(true);
        expect(result.error.message).toContain('Aborted by caller signal');
      }
    });

    it('escalates to SIGKILL when the child ignores the abort SIGTERM (#6680)', async () => {
      vi.useFakeTimers();
      adapter.setCommandConfig({ command: 'sleep', args: ['10'] });
      const controller = new AbortController();
      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(
        { content: 'test' },
        {
          timeoutMs: 60_000,
          allowRetry: false,
          maxRetries: 0,
          trackUsage: true,
          onProgress: undefined,
          signal: controller.signal,
        }
      );
      controller.abort();
      const result = await promise;
      expect(result.ok).toBe(false);
      expect(mockChild.kill).toHaveBeenCalledTimes(1);
      expect(mockChild.kill).toHaveBeenCalledWith('SIGTERM');

      // The child ignores SIGTERM: exitCode/signalCode stay null past the grace window.
      vi.advanceTimersByTime(SIGKILL_GRACE_MS + 1);
      expect(mockChild.kill).toHaveBeenCalledWith('SIGKILL');
      expect(mockChild.kill).toHaveBeenCalledTimes(2);
      vi.useRealTimers();
    });

    it('does NOT SIGKILL after an abort when the child exits within the grace window (#6680)', async () => {
      vi.useFakeTimers();
      adapter.setCommandConfig({ command: 'sleep', args: ['10'] });
      const controller = new AbortController();
      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(
        { content: 'test' },
        {
          timeoutMs: 60_000,
          allowRetry: false,
          maxRetries: 0,
          trackUsage: true,
          onProgress: undefined,
          signal: controller.signal,
        }
      );
      controller.abort();
      await promise;
      mockChild.emit('close', null);
      vi.advanceTimersByTime(SIGKILL_GRACE_MS + 1);
      expect(mockChild.kill).toHaveBeenCalledTimes(1);
      vi.useRealTimers();
    });

    it('does NOT SIGTERM when signal aborts after child already exited', async () => {
      adapter.setCommandConfig({ command: 'echo', args: ['done'] });
      const task: CliTask = { content: 'test' };
      const controller = new AbortController();

      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: false,
        maxRetries: 0,
        trackUsage: true,
        onProgress: undefined,
        signal: controller.signal,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);
      setImmediate(() => {
        stdout.emit('data', Buffer.from('done\n'));
        (mockChild as unknown as { exitCode: number }).exitCode = 0;
        mockChild.emit('close', 0);
      });

      const result = await promise;
      expect(result.ok).toBe(true);

      // Aborting after the child has already closed must be a no-op:
      // attachAbortSignal's 'close' listener detaches the abort handler.
      controller.abort();
      expect(mockChild.kill).not.toHaveBeenCalled();
    });
  });

  describe('executeTask() - error handling', () => {
    it('should return NOT_FOUND error for ENOENT', async () => {
      adapter.setCommandConfig({ command: 'nonexistent', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Simulate ENOENT error
      const error = new Error('spawn nonexistent ENOENT');
      mockChild.emit('error', error);

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('NOT_FOUND');
        expect(result.error.message).toContain('claude CLI not found');
      }
    });

    it('should return EXECUTION_ERROR for non-zero exit with stderr', async () => {
      adapter.setCommandConfig({ command: 'false', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stderr } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Simulate stderr output
      setImmediate(() => {
        stderr.emit('data', Buffer.from('command failed\n'));
        // Simulate non-zero exit
        mockChild.emit('close', 1);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(result.error.message).toBe('command failed\n');
      }
    });

    it('should return EXECUTION_ERROR for non-zero exit without stderr', async () => {
      adapter.setCommandConfig({ command: 'false', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Simulate non-zero exit without stderr
      mockChild.emit('close', 1);

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(result.error.message).toContain('Process exited with code 1');
      }
    });

    it('should return PARSE_ERROR when parser returns null', async () => {
      // Create adapter with parser that returns null
      class FailingParserAdapter extends TestSubprocessAdapter {
        protected override readonly parser: ICliResponseParser = {
          name: 'failing-parser',
          supportedVersionRange: '>=1.0.0',
          parse: () => null,
          extractResponse: () => null,
          extractUsage: () => null,
          extractSessionId: () => null,
        };
      }

      const failingAdapter = new FailingParserAdapter();
      failingAdapter.setCommandConfig({ command: 'echo', args: ['test'] });

      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = failingAdapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('test\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('PARSE_ERROR');
        expect(result.error.message).toContain('Failed to parse response');
        // Should include stdout snippet for diagnostics (#1320)
        expect(result.error.message).toContain('test');
      }
    });

    it('classifies an error-only stream by its message instead of PARSE_ERROR (#3485)', async () => {
      // Repro: an upstream 401 yields an error-only stream — extractResponse
      // returns null but extractErrorMessage exposes the auth message. The
      // adapter must classify NOT_AUTHENTICATED (with a login hint), not mask
      // it as PARSE_ERROR.
      class ErrorOnlyParserAdapter extends TestSubprocessAdapter {
        protected override readonly parser: ICliResponseParser = {
          name: 'error-only-parser',
          supportedVersionRange: '>=1.0.0',
          parse: () => null,
          extractResponse: () => null,
          extractErrorMessage: () => 'Unauthorized: {"detail":"Not authenticated"}',
          extractUsage: () => null,
          extractSessionId: () => null,
        };
      }

      const adapter2 = new ErrorOnlyParserAdapter();
      adapter2.setCommandConfig({ command: 'echo', args: ['test'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: false,
        maxRetries: 0,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);
      const promise = adapter2.executeTask(task, options);
      setImmediate(() => {
        stdout.emit('data', Buffer.from('{"type":"error"}\n'));
        mockChild.emit('close', 0);
      });
      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('NOT_AUTHENTICATED');
        expect(result.error.message).toContain('Not authenticated');
        expect(result.error.message).not.toContain('Failed to parse response');
      }
    });

    it('should include stderr hint in PARSE_ERROR when stderr present (#1402)', async () => {
      class FailingParserAdapter extends TestSubprocessAdapter {
        protected override readonly parser: ICliResponseParser = {
          name: 'failing-parser',
          supportedVersionRange: '>=1.0.0',
          parse: () => null,
          extractResponse: () => null,
          extractUsage: () => null,
          extractSessionId: () => null,
        };
      }

      const failingAdapter = new FailingParserAdapter();
      failingAdapter.setCommandConfig({ command: 'echo', args: ['test'] });

      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout, stderr } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = failingAdapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('garbled output\n'));
        stderr.emit('data', Buffer.from('warning: model overloaded\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('PARSE_ERROR');
        expect(result.error.message).toContain('garbled output');
        expect(result.error.message).toContain('[stderr: warning: model overloaded]');
      }
    });

    it('should surface rate-limit errors from stdout (#1320)', async () => {
      class FailingParserAdapter extends TestSubprocessAdapter {
        protected override readonly parser: ICliResponseParser = {
          name: 'failing-parser',
          supportedVersionRange: '>=1.0.0',
          parse: () => null,
          extractResponse: () => null,
          extractUsage: () => null,
          extractSessionId: () => null,
        };
      }

      const failingAdapter = new FailingParserAdapter();
      failingAdapter.setCommandConfig({ command: 'echo', args: ['test'] });

      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = failingAdapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('Error: 429 Too Many Requests\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('RATE_LIMITED');
        expect(result.error.message).toContain('429');
      }
    });

    it('should return EXECUTION_ERROR for non-zero exit with error stderr and partial stdout (#1402)', async () => {
      adapter.setCommandConfig({ command: 'opencode', args: ['run'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout, stderr } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      setImmediate(() => {
        // Partial stdout (would cause PARSE_ERROR without fix)
        stdout.emit('data', Buffer.from('{"type":"step_start"}\n'));
        // Error stderr indicating real failure
        stderr.emit('data', Buffer.from('Error: invalid model "unknown-model"\n'));
        mockChild.emit('close', 1);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(result.error.message).toContain('invalid model');
      }
    });
  });

  describe('handleSubprocessOutput()', () => {
    it('should return EXECUTION_ERROR when stderr only', async () => {
      adapter.setCommandConfig({ command: 'test', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stderr } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Only stderr, no stdout
      setImmediate(() => {
        stderr.emit('data', Buffer.from('error output\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(result.error.message).toBe('error output\n');
      }
    });

    it('should return CONNECTION_ERROR for EADDRINUSE in stderr (#1401)', async () => {
      adapter.setCommandConfig({ command: 'test', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stderr } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      setImmediate(() => {
        stderr.emit('data', Buffer.from('listen EADDRINUSE: address already in use :::3000\n'));
        mockChild.emit('close', 1);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONNECTION_ERROR');
      }
    });

    it('should return CONNECTION_ERROR for "address already in use" in stderr (#1401)', async () => {
      adapter.setCommandConfig({ command: 'test', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stderr } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      setImmediate(() => {
        stderr.emit('data', Buffer.from('Error: address already in use 127.0.0.1:8080\n'));
        mockChild.emit('close', 1);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('CONNECTION_ERROR');
      }
    });

    it('should extract usage when parser returns usage', async () => {
      // Create adapter with parser that returns usage
      class UsageParserAdapter extends TestSubprocessAdapter {
        protected override readonly parser: ICliResponseParser = {
          name: 'usage-parser',
          supportedVersionRange: '>=1.0.0',
          parse: (raw: string) => raw,
          extractResponse: (output: string) => output.trim(),
          extractUsage: () => ({
            inputTokens: 100,
            outputTokens: 50,
            totalTokens: 150,
          }),
          extractSessionId: () => null,
        };
      }

      const usageAdapter = new UsageParserAdapter();
      usageAdapter.setCommandConfig({ command: 'echo', args: ['test'] });

      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = usageAdapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('test\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.usage).toEqual({
          inputTokens: 100,
          outputTokens: 50,
          totalTokens: 150,
        });
      }
    });

    it('should extract sessionId when parser returns sessionId', async () => {
      // Create adapter with parser that returns sessionId
      class SessionParserAdapter extends TestSubprocessAdapter {
        protected override readonly parser: ICliResponseParser = {
          name: 'session-parser',
          supportedVersionRange: '>=1.0.0',
          parse: (raw: string) => raw,
          extractResponse: (output: string) => output.trim(),
          extractUsage: () => null,
          extractSessionId: () => 'session-123',
        };
      }

      const sessionAdapter = new SessionParserAdapter();
      sessionAdapter.setCommandConfig({ command: 'echo', args: ['test'] });

      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = sessionAdapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('test\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.sessionId).toBe('session-123');
      }
    });

    // #2455 ask 2: integration test that envelope unwrap wins over plaintext
    // fallback. The 30-char plaintext threshold could otherwise catch error
    // envelopes whose `result` happens to be short (e.g. "Not logged in"
    // is 13 chars, so the wrapping JSON is well over 30 chars and the
    // plaintext fallback would happily return the raw envelope as
    // "response text" if envelope unwrap weren't checked first.
    it('envelope unwrap wins over plaintext fallback (#2455 ask 2)', async () => {
      // Use a parser that always fails so we hit handleUnparseableOutput.
      class FailingParserAdapter extends TestSubprocessAdapter {
        protected override readonly parser: ICliResponseParser = {
          name: 'failing-parser',
          supportedVersionRange: '>=1.0.0',
          parse: () => {
            throw new Error('parse failed');
          },
          extractResponse: () => null,
          extractUsage: () => null,
          extractSessionId: () => null,
        };
      }
      const failingAdapter = new FailingParserAdapter();
      failingAdapter.setCommandConfig({ command: 'test', args: [] });

      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = failingAdapter.executeTask(task, options);

      // A Claude error envelope. Both the envelope path AND the plaintext
      // fallback would accept this: the envelope-shaped JSON is well over
      // 30 chars so plaintext fallback's heuristic would treat it as a valid
      // text response and silently swallow the auth failure. The envelope
      // path runs first and must win.
      const envelope = JSON.stringify({
        type: 'result',
        is_error: true,
        result: 'Not logged in',
      });
      setImmediate(() => {
        stdout.emit('data', Buffer.from(`${envelope}\n`));
        mockChild.emit('close', 0);
      });

      const result = await promise;
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('NOT_AUTHENTICATED');
        expect(result.error.message).toContain('Not logged in');
        expect(result.error.message).toContain('claude /login');
      }
    });
  });

  describe('handleSubprocessError()', () => {
    it('should return TIMEOUT for ETIMEDOUT error', async () => {
      adapter.setCommandConfig({ command: 'test', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      const error = new Error('Connection ETIMEDOUT');
      mockChild.emit('error', error);

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('TIMEOUT');
        expect(result.error.message).toBe('Execution timed out');
      }
    });

    it('should return TIMEOUT for timeout message', async () => {
      adapter.setCommandConfig({ command: 'test', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      const error = new Error('Request timeout exceeded');
      mockChild.emit('error', error);

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('TIMEOUT');
      }
    });

    it('should return EXECUTION_ERROR for generic Error', async () => {
      adapter.setCommandConfig({ command: 'test', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      const error = new Error('Something went wrong');
      mockChild.emit('error', error);

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(result.error.message).toBe('Something went wrong');
      }
    });

    it('should handle non-Error objects', async () => {
      adapter.setCommandConfig({ command: 'test', args: [] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      // Emit non-Error object
      mockChild.emit('error', 'string error');

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('EXECUTION_ERROR');
        expect(result.error.message).toBe('Unknown error');
      }
    });
  });

  describe('onProgress callback (Issue #1087)', () => {
    it('should call onProgress on stdout data', async () => {
      adapter.setCommandConfig({ command: 'echo', args: ['test'] });
      const task: CliTask = { content: 'test' };
      const onProgress = vi.fn();
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('chunk1'));
        stdout.emit('data', Buffer.from('chunk2'));
        stdout.emit('data', Buffer.from('chunk3'));
        mockChild.emit('close', 0);
      });

      await promise;

      expect(onProgress).toHaveBeenCalledTimes(3);
    });

    it('should not throw when onProgress is undefined', async () => {
      adapter.setCommandConfig({ command: 'echo', args: ['test'] });
      const task: CliTask = { content: 'test' };
      const options: ResolvedExecutionOptions = {
        timeoutMs: 5000,
        allowRetry: true,
        maxRetries: 1,
        trackUsage: true,
        onProgress: undefined,
      };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.executeTask(task, options);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('test\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;
      expect(result.ok).toBe(true);
    });
  });

  describe('CommandConfig interface', () => {
    it('should accept command and args', () => {
      const config: CommandConfig = {
        command: 'ls',
        args: ['-la'],
      };

      expect(config.command).toBe('ls');
      expect(config.args).toEqual(['-la']);
      expect(config.stdin).toBeUndefined();
    });

    it('should accept optional stdin', () => {
      const config: CommandConfig = {
        command: 'cat',
        args: [],
        stdin: 'test content',
      };

      expect(config.stdin).toBe('test content');
    });
  });

  describe('integration with execute()', () => {
    it('should work through execute() method', async () => {
      adapter.setCommandConfig({ command: 'echo', args: ['integration'] });
      const task: CliTask = { content: 'test' };

      const { mockChild, stdout } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.execute(task);

      setImmediate(() => {
        stdout.emit('data', Buffer.from('integration\n'));
        mockChild.emit('close', 0);
      });

      const result = await promise;

      expect(result.ok).toBe(true);
      if (result.ok) {
        expect(result.value.text).toBe('integration');
      }
    });

    it('should handle errors through execute() method', async () => {
      adapter.setCommandConfig({ command: 'nonexistent', args: [] });
      const task: CliTask = { content: 'test' };

      const { mockChild } = createMockChildProcess();
      mockSpawn.mockReturnValue(mockChild);

      const promise = adapter.execute(task);

      setImmediate(() => {
        const error = new Error('spawn nonexistent ENOENT');
        mockChild.emit('error', error);
      });

      const result = await promise;

      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('NOT_FOUND');
      }
    });
  });
});

/**
 * Regression for #2824: the inner `retryTransient` layer and the shared
 * outer `executeCliRetryLoop` used to both retry transient failures. On a
 * persistent transient error that meant outer-attempts × inner-attempts
 * subprocess spawns. `shouldOuterRetry` now suppresses the outer loop when
 * the inner transient layer is active, so the inner layer is the single
 * retry authority.
 */
describe('SubprocessCliAdapter - nested retry layers (#2824)', () => {
  /** Adapter with the real default `transientRetry.enabled = true`, plus an
   *  instant `delay` so retry backoff does not slow the test. */
  class RetryEnabledAdapter extends TestSubprocessAdapter {
    protected override readonly transientRetry = { enabled: true };
    protected override delay(): Promise<void> {
      return Promise.resolve();
    }
  }

  /** Makes every spawn emit `close` with the given exit code once the
   *  adapter has attached its listeners (next microtask). Exit 137 is a
   *  signal kill → classified CONNECTION_ERROR (transient, retryable). */
  function spawnAlwaysExits(code: number): void {
    mockSpawn.mockImplementation(() => {
      const { mockChild, stdout, stderr } = createMockChildProcess();
      queueMicrotask(() => {
        stdout.push(null);
        stderr.push(null);
        mockChild.emit('close', code);
      });
      return mockChild;
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('does not multiply spawns: a persistent transient error retries only the inner layer', async () => {
    const adapter = new RetryEnabledAdapter();
    spawnAlwaysExits(137); // CONNECTION_ERROR every attempt

    const result = await adapter.execute({ content: 'test' });

    expect(result.ok).toBe(false);
    // Inner retryTransient: 1 initial + MAX_TRANSIENT_RETRIES(2) = 3 spawns.
    // The outer loop is suppressed (would have made it 6 before #2824).
    expect(mockSpawn).toHaveBeenCalledTimes(3);
  });

  it('honors no-retry live probes even when the inner retry layer is enabled (#4376)', async () => {
    const adapter = new RetryEnabledAdapter();
    spawnAlwaysExits(137);

    const result = await adapter.execute({ content: 'test' }, { allowRetry: false, maxRetries: 0 });

    expect(result.ok).toBe(false);
    expect(mockSpawn).toHaveBeenCalledTimes(1);
  });

  it('does not retry a call its caller aborted (#6680)', async () => {
    const adapter = new RetryEnabledAdapter();
    const delaySpy = vi.spyOn(adapter as unknown as { delay: () => Promise<void> }, 'delay');
    const commandSpy = vi.spyOn(adapter as unknown as { getCommand: () => unknown }, 'getCommand');
    const controller = new AbortController();
    mockSpawn.mockImplementation(() => {
      const { mockChild } = createMockChildProcess();
      queueMicrotask(() => {
        controller.abort();
      });
      return mockChild;
    });

    const result = await adapter.execute({ content: 'test' }, { signal: controller.signal });

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.message).toContain('Aborted by caller signal');
    expect(delaySpy).not.toHaveBeenCalled();
    expect(commandSpy).toHaveBeenCalledTimes(1);
  });

  it('does not spawn again when the abort lands during the retry backoff (#6680)', async () => {
    const controller = new AbortController();
    const adapter = new RetryEnabledAdapter();
    const commandSpy = vi.spyOn(adapter as unknown as { getCommand: () => unknown }, 'getCommand');
    spawnAlwaysExits(137); // transient CONNECTION_ERROR → the inner layer backs off

    const pending = adapter.execute({ content: 'test' }, { signal: controller.signal });
    await vi.waitFor(() => {
      expect(commandSpy).toHaveBeenCalledTimes(1);
    });
    controller.abort();

    const result = await pending;
    expect(result.ok).toBe(false);
    expect(commandSpy).toHaveBeenCalledTimes(1);
  });

  it('does not admit a retry after backoff would exhaust the operation budget', async () => {
    const adapter = new RetryEnabledAdapter();
    spawnAlwaysExits(137);
    const result = await adapter.execute({ content: 'test' }, { timeoutMs: 200 });
    expect(result.ok).toBe(false);
    expect(mockSpawn).toHaveBeenCalledOnce();
  });

  it('does not retry a non-transient error at either layer', async () => {
    const adapter = new RetryEnabledAdapter();
    mockSpawn.mockImplementation(() => {
      const { mockChild } = createMockChildProcess();
      queueMicrotask(() => mockChild.emit('error', new Error('spawn nonexistent ENOENT')));
      return mockChild;
    });

    const result = await adapter.execute({ content: 'test' });

    expect(result.ok).toBe(false);
    expect(mockSpawn).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// Tempdir cleanup is guaranteed on every exit path (#4488)
// ============================================================================

describe('subprocess tempdir cleanup', () => {
  it('runs cleanup when spawn fails, not only on the resolve path', async () => {
    // spawn() throws synchronously on some failures (EACCES, and ENOENT on
    // certain platforms). That path never reaches resolve(), so before the
    // try/catch the tempdir the command builder created leaked once per
    // invocation — the leak codex-adapter's own comment records as having
    // exhausted inodes on long-running MCP daemons.
    const cleanup = vi.fn();
    const adapter = new TestSubprocessAdapter();
    adapter.setCommandConfig({ command: 'whatever', args: [], cleanup });
    // Force the SYNCHRONOUS throw. A nonexistent binary is not enough — on
    // Linux that surfaces as an async 'error' event, which reaches resolve()
    // and would exercise the pre-existing path instead of the new catch.
    mockSpawn.mockImplementationOnce(() => {
      throw new Error('EACCES: permission denied');
    });

    const result = await adapter.execute({ content: 'hi' });

    expect(result.ok).toBe(false);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('runs cleanup exactly once', async () => {
    // The once-guard is independent of resolveOnce: a second invocation must
    // not re-rm a path that may have been reused by then.
    const cleanup = vi.fn();
    const adapter = new TestSubprocessAdapter();
    adapter.setCommandConfig({ command: 'echo', args: ['ok'], cleanup });

    await adapter.execute({ content: 'hi' });

    expect(cleanup).toHaveBeenCalledTimes(1);
  });
});

// ============================================================================
// A caller cancel is not a breaker failure (#6691)
// ============================================================================

/**
 * `cancel_job` aborts a CLI call through `ExecutionOptions.signal`. That used
 * to come back as TIMEOUT and `executeCliRetryLoop` recorded it on the CLI's
 * breaker, so enough cancels could open the circuit on a healthy CLI. The
 * adapter's own watchdog, and a caller deadline (`AbortSignal.timeout`), are
 * real timeouts and must keep counting.
 */
describe('SubprocessCliAdapter - caller cancel vs timeout on the breaker (#6691)', () => {
  const EXECUTE_OPTS = { allowRetry: true, maxRetries: 2 } as const;

  function failureCount(): number {
    return getDefaultCliCircuitBreakerRegistry().getBreaker('claude').getSnapshot().failureCount;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    getDefaultCliCircuitBreakerRegistry().getBreaker('claude').reset();
  });

  afterEach(() => {
    vi.useRealTimers();
    getDefaultCliCircuitBreakerRegistry().getBreaker('claude').reset();
  });

  it('does not count or retry a call cancelled mid-execution', async () => {
    const adapter = new TestSubprocessAdapter();
    const controller = new AbortController();
    mockSpawn.mockImplementation(() => {
      const { mockChild } = createMockChildProcess();
      queueMicrotask(() => {
        controller.abort('cancelled via cancel_job');
      });
      return mockChild;
    });

    const result = await adapter.execute(
      { content: 'test' },
      { ...EXECUTE_OPTS, signal: controller.signal }
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(isCallerCancelled(result.error)).toBe(true);
    expect(mockSpawn).toHaveBeenCalledTimes(1);
    expect(failureCount()).toBe(0);
  });

  it('does not count a call cancelled before spawn', async () => {
    const adapter = new TestSubprocessAdapter();
    const controller = new AbortController();
    controller.abort();

    const result = await adapter.execute(
      { content: 'test' },
      { ...EXECUTE_OPTS, signal: controller.signal }
    );

    expect(result.ok).toBe(false);
    expect(mockSpawn).not.toHaveBeenCalled();
    expect(failureCount()).toBe(0);
  });

  it("still counts the adapter's own watchdog timeout", async () => {
    vi.useFakeTimers();
    const adapter = new TestSubprocessAdapter();
    const { mockChild } = createMockChildProcess();
    mockSpawn.mockReturnValue(mockChild);

    const promise = adapter.execute({ content: 'test' }, { timeoutMs: 1_000, allowRetry: false });
    await vi.advanceTimersByTimeAsync(1_001);
    const result = await promise;

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('TIMEOUT');
      expect(isCallerCancelled(result.error)).toBe(false);
    }
    expect(failureCount()).toBe(1);
  });

  it('still counts a caller deadline (an abort whose reason is a TimeoutError)', async () => {
    const adapter = new TestSubprocessAdapter();
    const controller = new AbortController();
    mockSpawn.mockImplementation(() => {
      const { mockChild } = createMockChildProcess();
      queueMicrotask(() => {
        // What `AbortSignal.timeout()` aborts with.
        controller.abort(new DOMException('deadline', 'TimeoutError'));
      });
      return mockChild;
    });

    const result = await adapter.execute(
      { content: 'test' },
      { allowRetry: false, signal: controller.signal }
    );

    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('TIMEOUT');
    expect(failureCount()).toBe(1);
  });
});
