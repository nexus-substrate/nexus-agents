import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareEnrollment } from './vote-record-enroll.js';

let root: string;
let keyPath: string;
const principal = 'nexus-agent@fixture';
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'vote-enroll-'));
  keyPath = join(root, 'auth', 'vote-record-signing.key');
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

it('requires explicit initialization and reports a stable public request until trusted', () => {
  expect(prepareEnrollment({ keyPath, principal, trusted: '', initialize: false })).toEqual({
    status: 'missing',
  });
  const inputs = { keyPath, principal, trusted: '', initialize: true };
  const result = prepareEnrollment(inputs);
  expect(result.status).toBe('pending');
  if (result.status !== 'pending') throw new Error('unexpected state');
  expect(result.entry).toContain('namespaces="nexus-vote-record"');
  expect(JSON.stringify(result)).not.toContain('PRIVATE KEY');
  const publicKey = readFileSync(keyPath + '.pub', 'utf8');
  expect(prepareEnrollment(inputs)).toEqual(result);
  expect(readFileSync(keyPath + '.pub', 'utf8')).toBe(publicKey);
  expect(prepareEnrollment({ ...inputs, trusted: result.entry + '\n' })).toEqual({
    status: 'active',
    principal,
  });
  expect(() =>
    prepareEnrollment({ ...inputs, trusted: result.entry.replace('nexus-vote-record', 'other') })
  ).toThrow();
  expect(() =>
    prepareEnrollment({ ...inputs, trusted: result.entry + '\n' + result.entry })
  ).toThrow();
  expect(() =>
    prepareEnrollment({ ...inputs, trusted: result.entry.replace(principal, 'nexus-agent@other') })
  ).toThrow();
});

it('refuses a partial pair and a competing initializer', () => {
  const inputs = { keyPath, principal, trusted: '', initialize: true };
  prepareEnrollment(inputs);
  rmSync(keyPath + '.pub');
  expect(() => prepareEnrollment(inputs)).toThrow();
  writeFileSync(keyPath + '.lock', '');
  expect(() => prepareEnrollment(inputs)).toThrow();
  expect(readFileSync(keyPath + '.lock', 'utf8')).toBe('');
});

it('accepts a current signer alongside an expired historical key for that principal', () => {
  const input = { keyPath, principal, trusted: '', initialize: true };
  const active = prepareEnrollment(input);
  const prior = prepareEnrollment({ ...input, keyPath: join(root, 'prior', 'key') });
  if (active.status !== 'pending' || prior.status !== 'pending')
    throw new Error('unexpected status');
  const expired = prior.entry.replace(
    /valid-after="\d+Z"/,
    'valid-after="20200101Z",valid-before="20210101Z"'
  );
  expect(prepareEnrollment({ ...input, trusted: expired + '\n' + active.entry })).toEqual({
    status: 'active',
    principal,
  });
  expect(() =>
    prepareEnrollment({ ...input, trusted: prior.entry + '\n' + active.entry })
  ).toThrow();
});

it('refuses an already enrolled host without creating a replacement identity', () => {
  const input = { keyPath, principal, trusted: '', initialize: true };
  const active = prepareEnrollment(input);
  if (active.status !== 'pending') throw new Error('unexpected status');
  expect(() =>
    prepareEnrollment({ ...input, keyPath: join(root, 'other', 'key'), trusted: active.entry })
  ).toThrow();
});

it('prepares a single public line without changing the source policy', () => {
  const policy = '# Existing signers\n';
  const input = { keyPath, principal, trusted: policy, initialize: true };
  const result = prepareEnrollment(input);
  if (result.status !== 'pending') throw new Error('unexpected status');
  expect(result.patch).toContain('+++ b/governance/allowed_signers\n');
  expect(result.patch).toContain('+' + result.entry + '\n');
  expect(result.patch).not.toContain('PRIVATE KEY');
  mkdirSync(join(root, 'governance'));
  const path = join(root, 'governance', 'allowed_signers');
  writeFileSync(path, policy);
  execFileSync('git', ['apply', '-'], { cwd: root, input: result.patch });
  expect(readFileSync(path, 'utf8')).toBe(policy + result.entry + '\n');
  expect(() => prepareEnrollment({ ...input, trusted: '# Missing final newline' })).toThrow();
});

it('binds a public proposal to the checked main revision and a stable branch', () => {
  const input = { keyPath, principal, trusted: '', initialize: true, baseSha: 'a'.repeat(40) };
  const first = prepareEnrollment(input);
  const second = prepareEnrollment({ ...input, initialize: false });
  expect(first).toEqual(second);
  if (first.status !== 'pending' || first.proposal === undefined)
    throw new Error('expected a pending proposal');
  expect(first.proposal).toMatchObject({
    base: 'main',
    baseSha: input.baseSha,
    path: 'governance/allowed_signers',
  });
  expect(first.proposal.branch).toMatch(/^enroll\/agent-[0-9a-f]{24}$/);
  expect(first.proposal.body).toContain(principal);
  expect(JSON.stringify(first)).not.toContain(keyPath);
  expect(() => prepareEnrollment({ ...input, baseSha: 'bad' })).toThrow();
});

it('prepares a single-file signed branch and reuses it without touching the checkout', async () => {
  const { prepareProposalBranch } = await import('./vote-record-enroll.js');
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  const signer = join(root, 'fixture-signing-key');
  execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', signer]);
  git('config', 'gpg.format', 'ssh');
  git('config', 'user.signingkey', signer);
  const policy = '# Current policy\n';
  mkdirSync(join(root, 'governance'));
  writeFileSync(join(root, 'governance', 'allowed_signers'), policy);
  git('add', 'governance/allowed_signers');
  git('commit', '-qm', 'fixture policy');
  const baseSha = git('rev-parse', 'HEAD');
  const input = { keyPath, principal, trusted: policy, initialize: true, baseSha };
  const pending = prepareEnrollment(input);
  if (pending.status !== 'pending' || pending.proposal === undefined)
    throw new Error('expected proposal');
  const dirty = git('status', '--porcelain');
  const request = pending.proposal;
  expect(() =>
    prepareProposalBranch(root, {
      ...pending,
      proposal: { ...request, branch: 'enroll/agent-' + '0'.repeat(24) },
    })
  ).toThrow();
  git('config', 'user.signingkey', join(root, 'missing'));
  expect(() => prepareProposalBranch(root, pending)).toThrow();
  expect(git('worktree', 'list', '--porcelain').match(/^worktree /gm)).toHaveLength(1);
  git('config', 'user.signingkey', signer);
  const branch = prepareProposalBranch(root, pending);
  expect(prepareProposalBranch(root, pending)).toEqual(branch);
  expect(git('rev-parse', 'HEAD')).toBe(baseSha);
  expect(git('status', '--porcelain')).toBe(dirty);
  expect(git('diff', '--name-only', baseSha, branch)).toBe('governance/allowed_signers');
  expect(git('show', branch + ':governance/allowed_signers')).toBe((policy + pending.entry).trim());
  expect(git('cat-file', 'commit', branch)).toContain('gpgsig');
  const tree = git('rev-parse', branch + '^{tree}');
  const unsigned = git('commit-tree', tree, '-p', baseSha, '-m', request.title);
  git('branch', '-f', branch, unsigned);
  expect(() => prepareProposalBranch(root, pending)).toThrow();
  git('branch', '-f', branch, baseSha);
  expect(() => prepareProposalBranch(root, pending)).toThrow();
});
