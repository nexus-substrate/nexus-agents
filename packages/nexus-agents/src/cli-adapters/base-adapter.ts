/**
 * nexus-agents/cli-adapters - Base Adapter
 *
 * Abstract base class for CLI adapters with common functionality.
 * Provides version checking, health checks, and error handling.
 *
 * SubprocessCliAdapter extracted to subprocess-adapter.ts per Issue #272.
 *
 * (Source: cli-project_plan.md v2.1.0)
 */

import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import semver from 'semver';
import { CLI_SUBPROCESS_TIMEOUTS, MCP_TIMEOUTS } from '../config/timeouts.js';

import type { Result } from '../core/index.js';
import { err, ok, getTimeProvider } from '../core/index.js';
import type { ILogger } from '../core/index.js';
import { createLogger } from '../core/index.js';

import type {
  ICliAdapter,
  CliName,
  CliTransport,
  CliTask,
  CliResponse,
  CliError,
  CliErrorCode,
  HealthStatus,
  CapacityStatus,
  ModelInfo,
  CapabilityProfile,
  ExecutionOptions,
  ResolvedExecutionOptions,
  VersionStatus,
  TokenUsage,
} from './types.js';
import { CLI_VERSION_REQUIREMENTS, DEFAULT_CAPABILITIES } from './types.js';
import { getTimeoutForTaskAuto } from './cli-timeout-profiles.js';
import { CapacityTracker, createCapacityTracker } from './capacity-tracker.js';
import { executeCliRetryLoop } from './cli-retry-loop.js';
import { getDefaultCliCircuitBreakerRegistry } from './cli-circuit-breaker.js';
import { breakerKeys } from './breaker-key.js';
import { withCliOutcomeOwner, transferCliOutcomeOwner } from './cli-outcome-ownership.js';
import {
  createCallerAbortCliError,
  createCallerInputCliError,
  createCliError,
} from './cli-error-helpers.js';
import { hasIssuedNativeExecutionPolicy } from './native-execution-policy.js';
import { unenforcedAccessModeRefusal, withEnforcedAccessMode } from './access-mode.js';
import type { AuthProbeResult } from '../cli/cli-auth-probe.js';
import type { LevelOutcome } from '../cli/cli-readiness.js';
import { adapterReadiness, servesListedModel } from './cli-admission.js';

const execAsync = promisify(exec);

/**
 * Default execution options.
 *
 * Timeout reduced from 120s to 60s per Issue #280 to prevent
 * cascading timeouts in multi-agent voting scenarios.
 */
const DEFAULT_OPTIONS: ResolvedExecutionOptions = {
  timeoutMs: 60_000, // 1 minute (reduced from 2 minutes per Issue #280)
  allowRetry: true,
  maxRetries: 1, // Reduced from 2 to prevent 3+ minute total wait
  trackUsage: true,
  onProgress: undefined,
};

/**
 * Abstract base class for CLI adapters.
 * Provides common functionality for version checking, health, and error handling.
 */
export abstract class BaseCliAdapter implements ICliAdapter {
  abstract readonly name: CliName;
  abstract readonly transport: CliTransport;

  /**
   * The executable this adapter actually runs.
   *
   * Defaults to {@link name} because for most arms the routing identity and the
   * binary are the same word. They are NOT always the same: the `gemini` arm
   * runs `agy` (Antigravity) after Google retired the standalone gemini CLI
   * (#4346). Conflating the two is how that arm ended up executing `agy` for
   * work while shelling `gemini --version` for its health check — reporting the
   * dead binary's version against the live one's floor, and failing its own
   * availability gate while working perfectly.
   */
  get binaryName(): string {
    return this.name;
  }

  /**
   * Whether this adapter maps `accessMode: 'read-only-analysis'` to its CLI's
   * own enforcement (#6754). False here so a new adapter fails closed until it
   * implements the mode and says so.
   */
  readonly enforcesReadOnlyAnalysis: boolean = false;

  /**
   * Whether this adapter maps `accessMode: 'workspace-edit'` to its CLI's own
   * enforcement (#6792). False here for the same reason: a new adapter fails
   * closed until it implements the mode and says so.
   */
  readonly enforcesWorkspaceEdit: boolean = false;

  protected readonly logger: ILogger;
  protected capacityTracker: CapacityTracker | null = null;
  protected initialized = false;
  protected cachedVersion?: string;
  /**
   * Epoch ms at which {@link cachedVersion} was read off the binary.
   *
   * The cache never expires, so this is what lets `healthCheck` say whether
   * its `reachable` rests on a probe that just ran or on one from minutes ago
   * (#5864).
   */
  protected cachedVersionAt?: number;

  constructor(logger?: ILogger) {
    this.logger = logger ?? createLogger({ component: 'cli-adapter' });
  }

  /** Local CLI auth evidence from the canonical probe; makes no live API call. */
  async authStatus(): Promise<AuthProbeResult> {
    const { probeCli } = await import('../cli/cli-auth-probe.js');
    return probeCli(this.name);
  }

  /** Unmeasured by default; live opt-in delegates to the bounded completion probe. */
  readiness(options?: {
    readonly live?: boolean;
    readonly timeoutMs?: number;
  }): Promise<LevelOutcome> {
    return adapterReadiness(this, options);
  }

  /** Catalog evidence; absent, empty, failed or unlisted models remain unknown. */
  serves(modelId: string): Promise<'yes' | 'no' | 'unknown'> {
    return servesListedModel(this as ICliAdapter, modelId, this.name);
  }

  /**
   * Initializes the capacity tracker.
   * Called by subclasses after name is set.
   */
  protected initCapacityTracker(): void {
    this.capacityTracker = createCapacityTracker(this.name);
  }

  /**
   * Gets the capability profile for this CLI.
   */
  get capabilities(): CapabilityProfile {
    return DEFAULT_CAPABILITIES[this.name];
  }

  /**
   * Abstract method for executing a task.
   * Implemented by concrete adapters.
   */
  abstract executeTask(
    task: CliTask,
    options: ResolvedExecutionOptions
  ): Promise<Result<CliResponse, CliError>>;

  /**
   * Abstract method for getting model info.
   * Implemented by concrete adapters.
   */
  abstract getModelInfo(): ModelInfo;

  /**
   * Abstract method for initialization.
   * Implemented by concrete adapters.
   */
  abstract initialize(): Promise<void>;

  /**
   * Abstract method for cleanup.
   * Implemented by concrete adapters.
   */
  abstract dispose(): Promise<void>;

  /**
   * Executes a task with error handling and retries.
   *
   * Timeout priority (highest to lowest):
   * 1. options.timeoutMs - explicit execution option
   * 2. task.timeoutMs - task-level setting
   * 3. getTimeoutForTaskAuto() - computed from task complexity and CLI
   */
  async execute(task: CliTask, options?: ExecutionOptions): Promise<Result<CliResponse, CliError>> {
    const startedAt = performance.now();
    // #6754/#6792: checked before anything else runs, so a refused restricted task
    // never initializes, spawns or counts against the breaker.
    const refusal = await this.accessModeRefusal(task);
    if (refusal !== undefined) return err(refusal);

    const effectiveTimeout = this.computeTimeout(task, options);
    const opts = { ...DEFAULT_OPTIONS, ...options, timeoutMs: effectiveTimeout };
    if (
      !hasIssuedNativeExecutionPolicy(opts) &&
      (!Number.isFinite(effectiveTimeout) ||
        effectiveTimeout <= 0 ||
        effectiveTimeout > MCP_TIMEOUTS.maxMs)
    ) {
      return err(createCallerInputCliError('Invalid CLI execution duration', this.name));
    }

    if (!this.initialized) {
      await this.initialize();
    }

    this.logger.debug('Executing task', {
      cli: this.name,
      contentLength: task.content.length,
      model: task.model,
      timeoutMs: effectiveTimeout,
    });

    const result = await this.executeWithRetry(task, opts, startedAt + effectiveTimeout);
    // #6792: the refusal above passed, so this adapter ran the task under the
    // task's mode; the response says so for the caller's record.
    return result.ok
      ? transferCliOutcomeOwner(result, ok(withEnforcedAccessMode(result.value, task)))
      : result;
  }

  /**
   * The refusal for a task this adapter cannot run in its requested access
   * mode, or `undefined` (#6754). Adapters override it to add conflicts their
   * own options can create, and call `super` first.
   */
  protected accessModeRefusal(task: CliTask): Promise<CliError | undefined> {
    return Promise.resolve(unenforcedAccessModeRefusal(this, task));
  }

  /**
   * Computes effective timeout for a task.
   */
  private computeTimeout(task: CliTask, options?: ExecutionOptions): number {
    if (options?.timeoutMs !== undefined) return options.timeoutMs;
    if (task.timeoutMs !== undefined) return task.timeoutMs;
    return getTimeoutForTaskAuto(this.name, task.content);
  }

  /**
   * Whether the shared outer retry loop ({@link executeCliRetryLoop}) is
   * allowed to retry this adapter's failures. The base adapter honors the
   * caller's `allowRetry` except for issued host policies. Subprocess adapters suppress
   * the outer loop when their own transient-retry layer is active, so the
   * two layers do not nest into multiplied spawns (#2824).
   */
  protected shouldOuterRetry(opts: ResolvedExecutionOptions): boolean {
    return opts.allowRetry && !hasIssuedNativeExecutionPolicy(opts);
  }

  /**
   * Executes task with retry logic via shared retry loop.
   */
  private async executeWithRetry(
    task: CliTask,
    opts: ResolvedExecutionOptions,
    deadlineAt: number
  ): Promise<Result<CliResponse, CliError>> {
    // #4330: this used to pass no breaker, which made the `recordFailure` in
    // `executeCliRetryLoop` unreachable for every subprocess CLI. The voter
    // serving-gate reads exactly this registry, so a quota-dead CLI's snapshot
    // stayed `undefined` and the gate fail-opened on every panel — #4325's
    // exclusion could never fire because nothing produced the signal.
    const circuitBreaker = getDefaultCliCircuitBreakerRegistry().getArmBreaker(
      breakerKeys.forArm({ name: this.name, model: task.model })
    );
    const native = hasIssuedNativeExecutionPolicy(opts);
    const remainingMs = (): number => Math.floor(deadlineAt - performance.now());
    const result = await executeCliRetryLoop(
      () => this.executeWithinBudget(task, opts, remainingMs),
      {
        remainingMs: native ? undefined : remainingMs,
        signal: opts.signal,
        maxRetries: opts.maxRetries,
        allowRetry: this.shouldOuterRetry(opts),
        baseDelayMs: 1_000,
        maxDelayMs: 16_000,
        circuitBreaker,
        cli: this.name,
        logger: this.logger,
      }
    );

    if (result.ok) {
      // Recording the success is the caller's job (`executeCliRetryLoop` only
      // records failures — see its test), and it matters: in the closed state
      // `recordSuccess` zeroes the failure count, which is what makes the
      // threshold mean "consecutive failures". Without it a long-lived process
      // accumulates scattered blips and eventually evicts a healthy CLI.
      circuitBreaker.recordSuccess();
      this.recordUsage(result.value.response);
      this.logger.info('Task executed successfully', {
        cli: this.name,
        attempt: result.value.retryCount + 1,
        durationMs: result.value.response.durationMs,
        tokensUsed: result.value.response.usage?.totalTokens,
      });
      return withCliOutcomeOwner(ok(result.value.response), this, circuitBreaker);
    }

    this.recordQuotaSignal(result.error);
    this.logger.warn('Task execution failed', {
      cli: this.name,
      error: result.error.message,
      retryable: result.error.retryable,
    });
    return withCliOutcomeOwner(err(result.error), this, circuitBreaker);
  }

  private async executeWithinBudget(
    task: CliTask,
    opts: ResolvedExecutionOptions,
    remainingMs: () => number
  ): Promise<Result<CliResponse, CliError>> {
    if (hasIssuedNativeExecutionPolicy(opts)) return this.executeTask(task, opts);
    const timeoutMs = remainingMs();
    const readFailure = (): CliError | undefined => {
      if (opts.signal?.aborted === true) {
        return createCallerAbortCliError(
          opts.signal.reason as unknown,
          'Aborted by caller signal',
          this.name
        );
      }
      if (remainingMs() > 0) return undefined;
      const reason = new DOMException('CLI deadline exceeded', 'TimeoutError');
      return createCallerAbortCliError(reason, reason.message, this.name);
    };
    const failure = readFailure();
    if (failure !== undefined) return err(failure);
    const result = await this.executeTask(task, { ...opts, timeoutMs });
    if (!result.ok) return result;
    const lateFailure = readFailure();
    return lateFailure === undefined ? result : err(lateFailure);
  }

  /**
   * Feed a provider's own rate-limit assertion into capacity tracking (#4456).
   *
   * A `retry-after` the provider stated is far stronger evidence than local
   * counting: the tracker otherwise sees only this process's spend and cannot
   * observe a plan quota burned gradually or burned elsewhere, which is the
   * incident #4351 reported. Only RATE_LIMITED carries that assertion; the
   * tracker itself decides whether the stated wait is long enough to mean
   * durable quota rather than a per-minute throttle.
   */
  protected recordQuotaSignal(error: CliError): void {
    if (error.code !== 'RATE_LIMITED') return;
    if (this.capacityTracker === null) return;

    const recorded = this.capacityTracker.recordProviderQuotaExhaustion(error.retryAfterMs);
    if (recorded) {
      this.logger.warn('Provider asserted durable quota exhaustion', {
        cli: this.name,
        retryAfterMs: error.retryAfterMs,
      });
    }
  }

  /**
   * Performs a health check.
   */
  async healthCheck(): Promise<HealthStatus> {
    try {
      const version = await this.getVersion();
      const versionStatus = this.checkVersionCompatibility(version);

      const message = this.getVersionMessage(versionStatus, version);
      const status: HealthStatus = {
        healthy: versionStatus !== 'unsupported' && versionStatus !== 'breaking',
        version,
        versionStatus,
        // The binary answered `--version`, whatever it said (#5060) — though
        // not necessarily on THIS call, which is what versionProbedAt says.
        reachable: true,
        lastChecked: new Date(getTimeProvider().now()),
        ...(this.cachedVersionAt !== undefined && {
          versionProbedAt: new Date(this.cachedVersionAt),
        }),
        ...(message !== undefined && { message }),
      };

      return status;
    } catch (error) {
      return {
        healthy: false,
        version: 'unknown',
        versionStatus: 'unsupported',
        // `getVersion` could not run the binary — absent, not merely outdated.
        reachable: false,
        message: error instanceof Error ? error.message : 'Health check failed',
        lastChecked: new Date(getTimeProvider().now()),
      };
    }
  }

  /**
   * Gets CLI version.
   */
  async getVersion(): Promise<string> {
    if (this.cachedVersion !== undefined && this.cachedVersion !== '') {
      return this.cachedVersion;
    }

    try {
      const { stdout } = await execAsync(`${this.binaryName} --version`, {
        timeout: CLI_SUBPROCESS_TIMEOUTS.spawnMs,
      });

      // Extract version number from output
      const version = this.parseVersion(stdout.trim());
      this.cachedVersion = version;
      this.cachedVersionAt = getTimeProvider().now();
      return version;
    } catch (cause: unknown) {
      throw new Error(`Failed to get ${this.binaryName} version`, { cause });
    }
  }

  /**
   * Gets current capacity status based on tracked usage.
   * Uses usage-based tracking since CLI subprocess execution
   * doesn't expose HTTP rate limit headers.
   *
   * @see Issue #456 - Real API rate limit tracking
   */
  getCapacity(): Promise<CapacityStatus> {
    // Lazy-init the tracker if no caller has run initialize() yet (#2714).
    // Pre-fix every doctor invocation tripped this path: doctor calls
    // adapter.getCapacity() WITHOUT first calling adapter.initialize(),
    // so each of the four adapters logged a "Capacity tracker uninitialized"
    // WARN and returned a hardcoded 100k-token fallback. The fallback
    // surfaced in doctor's output as "Capacity: 100% remaining" — a
    // fictional reading, not a real one. The tracker is per-process and
    // idempotent under createCapacityTracker, so initializing on first
    // read is safe.
    if (this.capacityTracker === null) {
      this.initCapacityTracker();
    }
    const tracker = this.capacityTracker;
    if (tracker === null) {
      // Unreachable in practice — initCapacityTracker assigns the field —
      // but keep the type-safe path for the impossible case.
      throw new Error(`Capacity tracker initialization failed for ${this.name}`);
    }
    return Promise.resolve(tracker.getCapacity());
  }

  /**
   * Records usage from a response for capacity tracking.
   */
  protected recordUsage(response: CliResponse): void {
    if (this.capacityTracker !== null) {
      this.capacityTracker.recordUsage(response.usage);
    }
  }

  /**
   * Parses version from CLI output.
   */
  protected parseVersion(output: string): string {
    // Handle common version formats:
    // "2.0.76 (Claude Code)"
    // "0.22.5"
    // "codex-cli 0.77.0"
    const match = /(\d+\.\d+\.\d+)/.exec(output);
    return match?.[1] ?? '0.0.0';
  }

  /**
   * Checks version compatibility.
   */
  protected checkVersionCompatibility(version: string): VersionStatus {
    const requirements = CLI_VERSION_REQUIREMENTS[this.name];

    const validVersion = semver.valid(version);
    if (validVersion === null) {
      return 'unsupported';
    }

    const isLtMinimum = semver.lt(validVersion, requirements.minimum);
    if (isLtMinimum) {
      return 'unsupported';
    }

    const hasBreaking = requirements.breaking.some((v) => semver.gte(validVersion, v));
    if (hasBreaking) {
      return 'breaking';
    }

    const isLtRecommended = semver.lt(validVersion, requirements.recommended);
    if (isLtRecommended) {
      return 'outdated';
    }

    return 'supported';
  }

  /**
   * Gets version status message.
   */
  protected getVersionMessage(status: VersionStatus, version: string): string | undefined {
    const requirements = CLI_VERSION_REQUIREMENTS[this.name];

    switch (status) {
      case 'unsupported':
        return `Version ${version} is not supported. Minimum: ${requirements.minimum}`;
      case 'breaking':
        return `Version ${version} has known compatibility issues`;
      case 'outdated':
        return `Consider upgrading to ${requirements.recommended}`;
      case 'supported':
        return undefined;
    }
  }

  /**
   * Creates a CLI error.
   */
  protected createError(code: CliErrorCode, message: string, cause?: Error): CliError {
    // One construction path (#6120): this carried its own copy of the
    // retryable-code list and its own `parseRetryAfterMs` call (#4373), so the
    // durable-capacity rule added to `createCliError` would otherwise have
    // applied only to adapters that happened to use the helper.
    return createCliError(code, message, this.name, cause);
  }

  /**
   * Normalizes CLI response to common format.
   */
  protected normalizeResponse(
    text: string,
    usage?: TokenUsage,
    extra?: Partial<CliResponse>
  ): CliResponse {
    return {
      text,
      ...(usage !== undefined && { usage }),
      ...extra,
    };
  }

  /**
   * Delays for the specified milliseconds.
   */
  protected delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
