/**
 * nexus-agents/cli - Sandbox Execution Helpers
 *
 * Provides sandbox-aware command execution for CLI commands.
 * Validates commands against sandbox policies before execution.
 *
 * @module cli/sandbox-exec
 * (Source: Issue #295 - Security: Wrap execSync calls with sandbox execution)
 */

import { execFileSync, type ExecFileSyncOptions } from 'node:child_process';
import { createLogger, getErrorMessage } from '../core/index.js';
import {
  validateCommand,
  validateArgs,
  DEVELOPMENT_POLICY,
  READONLY_POLICY,
  type SandboxPolicy,
  type PolicyViolation,
} from '../security/sandbox/index.js';

const logger = createLogger({ component: 'sandbox-exec' });

/**
 * Execution context for sandbox policy selection.
 */
export type ExecContext = 'read' | 'write' | 'git' | 'gh';

/**
 * Options for sandboxed exec.
 */
export interface SandboxExecOptions {
  /** Working directory for command execution. */
  readonly cwd?: string;
  /** Execution context for policy selection. */
  readonly context?: ExecContext;
  /** Custom policy (overrides context-based selection). */
  readonly policy?: SandboxPolicy;
  /**
   * Data to pipe to the child process's stdin (#2863). Lets callers
   * pass large or shell-unsafe payloads (e.g. a markdown comment body)
   * without embedding them in the command string — where chars like
   * `| ( ) ; &` would be rejected by `validateArgs`.
   */
  readonly stdin?: string;
  /**
   * Return the child's stdout even when it exits non-zero (#4838).
   *
   * Some tools report their *findings* through a non-zero exit code —
   * `pnpm audit` exits 1 when it finds vulnerabilities, while still writing
   * the full JSON report to stdout. Without this, the detection path and the
   * failure path are the same path, and the caller reads a clean result.
   *
   * A command that exits non-zero with no output still yields `null`: "ran
   * and reported something" and "could not run" must stay distinguishable.
   */
  readonly allowNonZeroExit?: boolean;
}

/** Parser state for command string tokenization. */
interface ParserState {
  inQuote: boolean;
  quoteChar: string;
  current: string;
  /** True once the current token has started, so `''` yields an empty argument. */
  started: boolean;
  /** True when the previous character was an unconsumed backslash escape. */
  escaped: boolean;
}

/** Check if character is a quote that starts a quoted section. */
function isOpeningQuote(char: string, state: ParserState): boolean {
  return !state.inQuote && (char === '"' || char === "'");
}

/** Check if character closes the current quoted section. */
function isClosingQuote(char: string, state: ParserState): boolean {
  return state.inQuote && char === state.quoteChar;
}

/** Check if character is an unquoted whitespace (token separator). */
function isTokenSeparator(char: string, state: ParserState): boolean {
  return !state.inQuote && (char === ' ' || char === '\t');
}

/**
 * Whether a backslash at this position escapes the next character.
 *
 * Outside quotes it always does. Inside double quotes it escapes only `"` and
 * `\`, and inside single quotes never — the POSIX rules, so the `'\''` idiom
 * callers use for an apostrophe reads as an apostrophe.
 */
function startsEscape(char: string, next: string | undefined, state: ParserState): boolean {
  if (char !== '\\') return false;
  if (!state.inQuote) return true;
  return state.quoteChar === '"' && (next === '"' || next === '\\');
}

/** Apply one character to the parser state; returns a finished token, if any. */
function step(char: string, next: string | undefined, state: ParserState): string | undefined {
  if (state.escaped) {
    state.current += char;
    state.escaped = false;
    return undefined;
  }
  if (startsEscape(char, next, state)) {
    state.escaped = true;
    state.started = true;
    return undefined;
  }
  if (isOpeningQuote(char, state)) {
    state.inQuote = true;
    state.quoteChar = char;
    state.started = true;
    return undefined;
  }
  if (isClosingQuote(char, state)) {
    state.inQuote = false;
    state.quoteChar = '';
    return undefined;
  }
  if (isTokenSeparator(char, state)) {
    if (!state.started) return undefined;
    const token = state.current;
    state.current = '';
    state.started = false;
    return token;
  }
  state.current += char;
  state.started = true;
  return undefined;
}

/** The program and arguments read from a command string. */
interface Argv {
  readonly command: string;
  readonly args: string[];
}

/** A parse result: an argv, or the reason the string could not be read. */
type ParsedCommand = Argv | { readonly malformed: string };

/**
 * Parse a command string into command and arguments.
 *
 * The result is what gets validated AND what gets executed: the program is
 * started with this argv directly, with no shell to expand or re-split it.
 */
function parseCommand(commandString: string): ParsedCommand {
  const parts: string[] = [];
  const state: ParserState = {
    inQuote: false,
    quoteChar: '',
    current: '',
    started: false,
    escaped: false,
  };
  const chars = Array.from(commandString);

  chars.forEach((char, index) => {
    const token = step(char, chars[index + 1], state);
    if (token !== undefined) parts.push(token);
  });

  // A shell would refuse both of these. Running whatever was read so far would
  // execute a command the caller did not write.
  if (state.inQuote) return { malformed: 'Command has an unterminated quote' };
  if (state.escaped) return { malformed: 'Command ends with an unfinished escape' };

  if (state.started) {
    parts.push(state.current);
  }

  return { command: parts[0] ?? '', args: parts.slice(1) };
}

/**
 * Get the appropriate policy for a given context.
 */
function getPolicyForContext(context: ExecContext): SandboxPolicy {
  switch (context) {
    case 'read':
      return READONLY_POLICY;
    case 'write':
    case 'git':
    case 'gh':
      return DEVELOPMENT_POLICY;
    default:
      return READONLY_POLICY;
  }
}

/** The outcome of checking a command: a violation, or the argv that passed. */
type CheckedCommand =
  { readonly violation: PolicyViolation } | { readonly violation: null; readonly argv: Argv };

/**
 * Check a command string against sandbox policy.
 *
 * Returns the argv that was checked, so the caller executes exactly what was
 * validated and never parses the string a second time.
 */
function checkCommand(commandString: string, options: SandboxExecOptions): CheckedCommand {
  const denied = (reason: string, what: string): CheckedCommand => ({
    violation: { type: 'command', denied: what, reason },
  });

  if (commandString.includes('\0')) {
    return denied('Command contains null byte', commandString);
  }

  // A backslash in the command word is a path separator on Windows and an
  // escape everywhere else. Refuse it before tokenizing, so unescaping can
  // never turn a path into a bare command name.
  const commandWord = commandString.trimStart().split(/[ \t]/)[0] ?? '';
  if (commandWord.includes('\\')) {
    return denied('Commands with path separators are not allowed', commandWord);
  }

  const parsed = parseCommand(commandString);
  if ('malformed' in parsed) {
    return denied(parsed.malformed, commandString);
  }

  const policy = options.policy ?? getPolicyForContext(options.context ?? 'read');

  // Validate the base command
  const cmdViolation = validateCommand(parsed.command, policy.allowedCommands);
  if (cmdViolation !== null) {
    return { violation: cmdViolation };
  }

  // Validate arguments for dangerous patterns
  const argsViolation = validateArgs(parsed.args);
  if (argsViolation !== null) {
    return { violation: argsViolation };
  }

  return { violation: null, argv: parsed };
}

/**
 * Validate a command against sandbox policy.
 *
 * @returns null if valid, violation object if invalid
 */
export function validateCommandWithPolicy(
  commandString: string,
  options: SandboxExecOptions = {}
): PolicyViolation | null {
  return checkCommand(commandString, options).violation;
}

/**
 * Read a child process's stdout off the error thrown by a non-zero exit.
 *
 * Returns null when the process produced no output — including when it never
 * ran at all (ENOENT, policy denial upstream), which is the case the caller
 * must not mistake for a measurement.
 */
function readErrorStdout(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('stdout' in error)) return null;
  const { stdout } = error;
  const text =
    typeof stdout === 'string' ? stdout : Buffer.isBuffer(stdout) ? stdout.toString('utf-8') : null;
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * Start the validated program with the validated arguments.
 *
 * No shell is involved, so the argv the policy checked is the argv the
 * program receives: nothing is expanded, re-split or reinterpreted between
 * the check and the execution.
 */
function runValidated(argv: Argv, options: SandboxExecOptions): string {
  const execOptions: ExecFileSyncOptions = {
    encoding: 'utf-8',
    stdio: ['pipe', 'pipe', 'pipe'],
    shell: false,
  };

  if (options.cwd !== undefined) {
    execOptions.cwd = options.cwd;
  }
  if (options.stdin !== undefined) {
    execOptions.input = options.stdin;
  }

  const result = execFileSync(argv.command, argv.args, execOptions);
  return typeof result === 'string' ? result.trim() : result.toString('utf-8').trim();
}

/**
 * Execute a command with sandbox policy validation (synchronous).
 *
 * This validates the command against the sandbox policy before execution.
 * If the command is denied by policy, it throws an error instead of executing.
 *
 * @param commandString - The command to execute (e.g., "git status --porcelain")
 * @param options - Execution options
 * @returns Command output as string, or null if execution fails
 */
export function safeExecSandboxed(
  commandString: string,
  options: SandboxExecOptions = {}
): string | null {
  const checked = checkCommand(commandString, options);

  if (checked.violation !== null) {
    logger.warn('Sandbox policy denied command', {
      command: commandString,
      violation: checked.violation.reason,
    });
    return null;
  }

  try {
    return runValidated(checked.argv, options);
  } catch (error) {
    if (options.allowNonZeroExit === true) {
      const stdout = readErrorStdout(error);
      if (stdout !== null) {
        logger.debug('Command exited non-zero but produced output', { command: commandString });
        return stdout;
      }
    }
    logger.debug('Command execution failed', {
      command: commandString,
      error: getErrorMessage(error),
    });
    return null;
  }
}

/**
 * Execute a command with sandbox policy validation, throwing on policy denial.
 *
 * Unlike safeExecSandboxed, this throws an error if the policy denies the command.
 *
 * @param commandString - The command to execute
 * @param options - Execution options
 * @returns Command output as string
 * @throws Error if command is denied by policy or execution fails
 */
export function execSandboxed(commandString: string, options: SandboxExecOptions = {}): string {
  const checked = checkCommand(commandString, options);

  if (checked.violation !== null) {
    const msg = `Sandbox policy denied: ${checked.violation.reason}`;
    logger.warn(msg, { command: commandString });
    throw new Error(msg);
  }

  return runValidated(checked.argv, options);
}

/**
 * Check if a command would be allowed by sandbox policy.
 */
export function isCommandAllowed(commandString: string, options: SandboxExecOptions = {}): boolean {
  return validateCommandWithPolicy(commandString, options) === null;
}
