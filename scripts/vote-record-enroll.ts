/** Prepare a public enrollment request. The trusted ledger policy remains read-only. */
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { signVoteRecordHash } from '../packages/nexus-agents/src/audit/vote-record-signature.js';
import { agentSigningKeyPath } from './append-ratification-signing.js';
import { REPOSITORY_ROOT } from './script-paths.js';
import {
  allowedSignersEntry,
  defaultAgentPrincipal,
  firstSymlinkAncestor,
  generateAgentKey,
  todayUtc,
} from './vote-record-keygen.js';

interface Setup {
  readonly keyPath: string;
  readonly principal: string;
  readonly trusted: string;
  readonly baseSha?: string;
  readonly initialize: boolean;
}

interface Proposal {
  readonly base: 'main';
  readonly baseSha: string;
  readonly path: 'governance/allowed_signers';
  readonly branch: string;
  readonly title: string;
  readonly body: string;
}

type Enrollment =
  | { readonly status: 'missing' }
  | {
      readonly status: 'pending';
      readonly entry: string;
      readonly patch: string;
      readonly proposal?: Proposal;
    }
  | { readonly status: 'active'; readonly principal: string };

function existing(path: string): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (entry === undefined) return false;
  if (!entry.isFile() || entry.uid !== process.getuid?.()) throw new Error('Unsafe signer file');
  return true;
}

function readPublicKey(keyPath: string): string {
  const pub = readFileSync(keyPath + '.pub', 'utf8').trim();
  const match = /^ssh-ed25519 ([A-Za-z0-9+/]+={0,2})(?: [^\r\n]*)?$/.exec(pub);
  if (match?.[1] === undefined) throw new Error('Expected a single Ed25519 public key');
  return match[1];
}

function expired(line: string): boolean {
  const cutoff = /(?:^|,)valid-before="(\d{8})Z"(?:,|$)/.exec(line.split(/\s+/)[1] ?? '')?.[1];
  if (cutoff === undefined) return false;
  const date = new Date(cutoff.replace(/^(....)(..)(..)$/, '$1-$2-$3T00:00:00Z'));
  if (todayUtc(date) !== cutoff) throw new Error('Invalid signer expiry');
  return date.getTime() <= Date.now();
}

function enrollmentLine(trusted: string, principal: string, blob: string): string | undefined {
  const lines = trusted
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'));
  const matches = lines.filter((line) => {
    const fields = line.split(/\s+/);
    return (
      fields.includes(blob) ||
      (fields[0]?.split(',').includes(principal) === true && !expired(line))
    );
  });
  if (matches.length > 1) throw new Error('Ambiguous enrollment');
  const current = matches[0];
  if (current !== undefined) {
    const fields = current.split(/\s+/);
    if (
      fields[0] !== principal ||
      fields[2] !== 'ssh-ed25519' ||
      fields[3] !== blob ||
      fields[1]?.split(',').includes('namespaces="nexus-vote-record"') !== true
    ) {
      throw new Error('Conflicting signer identity or namespace');
    }
  }
  return current;
}

function publicPatch(trusted: string, entry: string): string {
  if (trusted !== '' && !trusted.endsWith('\n'))
    throw new Error('Expected a complete signer policy');
  const lines = trusted.split('\n').slice(0, -1);
  const last = lines.at(-1);
  const header =
    last === undefined
      ? '@@ -0,0 +1 @@'
      : `@@ -${String(lines.length)} +${String(lines.length)},2 @@`;
  const context = last === undefined ? '' : ' ' + last + '\n';
  return (
    '--- a/governance/allowed_signers\n+++ b/governance/allowed_signers\n' +
    header +
    '\n' +
    context +
    '+' +
    entry +
    '\n'
  );
}

function proposal(baseSha: string, principal: string, blob: string): Proposal {
  const fingerprint = createHash('sha256').update(Buffer.from(blob, 'base64')).digest('hex');
  return {
    base: 'main',
    baseSha,
    path: 'governance/allowed_signers',
    branch: 'enroll/agent-' + fingerprint.slice(0, 24),
    title: 'chore(governance): enroll ' + principal + ' for vote signing',
    body: [
      'Add the public Ed25519 key for ' + principal + ' in the nexus-vote-record namespace.',
      'Verified base ' + baseSha + '. Public key SHA-256 ' + fingerprint + '.',
      'An existing authorized signer must ratify this change. The new signer cannot enroll itself.',
    ].join('\n\n'),
  };
}

function publicEntry({ keyPath, principal, trusted, baseSha }: Setup): Enrollment {
  const blob = readPublicKey(keyPath);
  const current = enrollmentLine(trusted, principal, blob);
  const now = new Date();
  const entry =
    current ??
    allowedSignersEntry(
      { keyPath, principal, validAfter: todayUtc(lstatSync(keyPath).mtime) },
      'ssh-ed25519 ' + blob
    );
  // signVoteRecordHash checks the SSH signature against the supplied policy and time.
  const proof = signVoteRecordHash({
    keyPath,
    hash: randomBytes(32).toString('hex'),
    recordedAt: now.toISOString(),
    allowedSigners: (current === undefined ? entry : trusted) + '\n',
  });
  if (!proof.ok || proof.signature.keyId !== principal)
    throw new Error('Agent signature verification failed');
  return current === undefined
    ? {
        status: 'pending',
        entry,
        patch: publicPatch(trusted, entry),
        ...(baseSha === undefined ? {} : { proposal: proposal(baseSha, principal, blob) }),
      }
    : { status: 'active', principal };
}

function initializeOrCheck(input: Setup): Enrollment {
  const { keyPath, principal, initialize, trusted } = input;
  if (input.baseSha !== undefined && !/^[a-f0-9]{40}$/.test(input.baseSha))
    throw new Error('Invalid base revision');
  const hasKey = existing(keyPath);
  const hasPublic = existing(keyPath + '.pub');
  if (hasKey !== hasPublic) throw new Error('Incomplete signer pair');
  if (!hasKey) {
    if (!initialize) return { status: 'missing' };
    if (
      trusted
        .split(/\r?\n/)
        .some((line) => line.trim().split(/\s+/)[0]?.split(',').includes(principal) === true)
    ) {
      throw new Error('Principal already enrolled. Rotation requires a separate review.');
    }
    const generated = generateAgentKey({ keyPath, principal, validAfter: todayUtc() });
    if (generated.kind !== 'generated') throw new Error('Agent key generation failed');
  }
  if ((lstatSync(keyPath).mode & 0o777) !== 0o600)
    throw new Error('Expected a private key with mode 0600');
  return publicEntry(input);
}

export function prepareEnrollment(input: Setup): Enrollment {
  const { keyPath, principal, initialize } = input;
  if (!isAbsolute(keyPath) || !/^nexus-agent@[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(principal)) {
    throw new Error('Invalid local identity');
  }
  const dir = dirname(keyPath);
  if (firstSymlinkAncestor(dir) !== undefined) throw new Error('Unsafe signer directory');
  if (!initialize && !existing(keyPath) && !existing(keyPath + '.pub'))
    return { status: 'missing' };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const parent = lstatSync(dir);
  if (parent.uid !== process.getuid?.() || (parent.mode & 0o077) !== 0)
    throw new Error('Private directory required');
  const lock = keyPath + '.lock';
  const fd = openSync(lock, 'wx', 0o600);
  try {
    return initializeOrCheck(input);
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}

function trustedSigners(): { trusted: string; baseSha: string } {
  const git = (...args: string[]): string =>
    execFileSync('git', ['--no-replace-objects', ...args], {
      cwd: REPOSITORY_ROOT,
      encoding: 'utf8',
      timeout: 20000,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  const tip = git(
    '-c',
    'credential.helper=',
    'ls-remote',
    '--exit-code',
    'https://github.com/nexus-substrate/nexus-agents.git',
    'refs/heads/main'
  ).split('\t')[0];
  if (
    tip === undefined ||
    !/^[a-f0-9]{40}$/.test(tip) ||
    git('rev-parse', 'refs/remotes/origin/main').trim() !== tip
  ) {
    throw new Error('Refresh origin/main before checking enrollment');
  }
  const trusted = git('show', tip + ':governance/allowed_signers');
  if (readFileSync(join(REPOSITORY_ROOT, 'governance/allowed_signers'), 'utf8') !== trusted) {
    throw new Error('Checkout signer policy differs from GitHub main');
  }
  return { trusted, baseSha: tip };
}

if (process.argv[1]?.endsWith('vote-record-enroll.ts') === true) {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length === 1 && args[0] !== '--init'))
    throw new Error('Usage: vote-record-enroll.ts [--init]');
  const policy = trustedSigners();
  const keyPath = agentSigningKeyPath();
  const fromRepo = relative(REPOSITORY_ROOT, keyPath);
  if (!fromRepo.startsWith('..' + sep)) throw new Error('Use an external signer directory');
  console.log(
    JSON.stringify(
      prepareEnrollment({
        keyPath,
        principal: defaultAgentPrincipal(),
        ...policy,
        initialize: args[0] === '--init',
      })
    )
  );
}
