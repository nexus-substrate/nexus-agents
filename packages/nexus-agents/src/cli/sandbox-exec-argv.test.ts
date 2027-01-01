/**
 * Sandboxed exec runs the validated argv, not the original string.
 *
 * These use the REAL child process. The behaviour under test is that the
 * arguments the policy validated are the arguments the program receives, with
 * no shell in between to expand or re-split them.
 */

import { describe, it, expect } from 'vitest';
import { execSandboxed, safeExecSandboxed, validateCommandWithPolicy } from './sandbox-exec.js';

describe('sandboxed exec passes the validated argv to the program', () => {
  it('does not expand a tilde', () => {
    expect(safeExecSandboxed('echo ~')).toBe('~');
  });

  it('does not expand a glob', () => {
    expect(safeExecSandboxed('echo *')).toBe('*');
  });

  it('does not expand braces', () => {
    expect(safeExecSandboxed('echo {a,b}')).toBe('{a,b}');
  });

  it('does not treat a hash as the start of a comment', () => {
    expect(safeExecSandboxed('echo a #b')).toBe('a #b');
  });

  it('keeps a quoted argument with spaces as one argument', () => {
    expect(safeExecSandboxed('echo "a   b"')).toBe('a   b');
  });

  it("reads the '\\'' idiom as a literal apostrophe", () => {
    expect(safeExecSandboxed("echo 'it'\\''s'")).toBe("it's");
  });

  it('reads a backslash-escaped quote inside double quotes', () => {
    expect(safeExecSandboxed('echo "say \\"hi\\""')).toBe('say "hi"');
  });

  it('keeps a backslash literal inside single quotes', () => {
    expect(safeExecSandboxed("echo 'a\\b'")).toBe('a\\b');
  });

  it('still pipes stdin to the program', () => {
    expect(safeExecSandboxed('cat', { stdin: 'piped' })).toBe('piped');
  });

  it('execSandboxed behaves the same way', () => {
    expect(execSandboxed('echo ~')).toBe('~');
  });

  it('returns null for an empty command instead of running anything', () => {
    expect(safeExecSandboxed('')).toBeNull();
  });

  it('refuses a backslash in the command word instead of unescaping it', () => {
    expect(validateCommandWithPolicy('l\\s')?.reason).toMatch(/path separators/);
    expect(safeExecSandboxed('e\\cho hi')).toBeNull();
  });

  it('validates the unescaped argument, not the escaped spelling', () => {
    expect(validateCommandWithPolicy('echo a\\;b')?.reason).toMatch(/denied pattern/);
  });
});
