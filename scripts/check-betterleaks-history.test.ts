/**
 * Runs scripts/check-betterleaks-history.sh in a throwaway repository with a
 * stand-in scanner, so the gate's own rules are tested without the real binary.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = readFileSync('scripts/check-betterleaks-history.sh', 'utf8');
const CONFIG = readFileSync('.betterleaks.toml', 'utf8');
const IGNORE_FILE = '.betterleaksignore';

// Git hooks export GIT_DIR and friends, which would point these runs at this repo.
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))
);

let root: string;
let repo: string;
let reviewed: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo, encoding: 'utf8', env: ENV }).trim();
}

function commit(message: string): string {
  git('commit', '-q', '--allow-empty', '--no-verify', '-m', message);
  return git('rev-parse', 'HEAD');
}

/** Stand-in scanner: records its arguments, then runs `body` with $report set. */
function scanner(body: string): string {
  const path = join(root, 'scanner.sh');
  writeFileSync(
    path,
    `#!/usr/bin/env bash
printf '%s\\n' "$@" > "${join(root, 'args')}"
while [[ $# -gt 0 ]]; do [[ "$1" == --report-path ]] && report="$2"; shift; done
${body}
`
  );
  chmodSync(path, 0o700);
  return path;
}

function runGate(body: string): { status: number | null; out: string } {
  const result = spawnSync('bash', [join(root, 'gate.sh'), scanner(body)], {
    cwd: repo,
    encoding: 'utf8',
    env: ENV,
  });
  return { status: result.status, out: result.stdout + result.stderr };
}

function findings(entries: object[], exit = 9): string {
  const file = join(root, 'findings.json');
  writeFileSync(file, JSON.stringify(entries));
  return `cp "${file}" "$report"; exit ${String(exit)}`;
}

const CLEAN = `printf '[]' > "$report"; exit 0`;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'betterleaks-gate-'));
  repo = join(root, 'repo');
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  reviewed = commit('reviewed history');
  const gate = SCRIPT.replace(/^approved_history=[0-9a-f]{40}$/m, `approved_history=${reviewed}`);
  expect(gate).toContain(reviewed);
  writeFileSync(join(root, 'gate.sh'), gate);
  writeFileSync(join(repo, IGNORE_FILE), `# reviewed\n${reviewed}:src/a.ts:generic-password:3\n`);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('check-betterleaks-history.sh', () => {
  it('passes when the scanner finds nothing', () => {
    expect(runGate(CLEAN)).toEqual({
      status: 0,
      out: 'Betterleaks found no unreviewed matches.\n',
    });
  });

  it('names the commit, file, rule and line of a finding, and nothing else from it', () => {
    const fingerprint = `${reviewed}:src/b.ts:github-pat:7`;
    const { status, out } = runGate(
      findings([
        {
          Fingerprint: fingerprint,
          Secret: 'the-value',
          Match: 'token = the-value',
          Email: 'someone@example.invalid',
          Message: 'the commit message',
        },
      ])
    );
    expect(status).toBe(9);
    expect(out).toContain(fingerprint);
    expect(out).not.toMatch(/the-value|someone@|the commit message/);
  });

  it('keeps a file name from starting a line of its own in the log', () => {
    const { status, out } = runGate(
      findings([
        { Fingerprint: `${reviewed}:a\n::error::forged\r::notice::x##[error]y:github-pat:1` },
      ])
    );
    expect(status).toBe(9);
    expect(out).toContain('forged');
    expect(out).not.toMatch(/[\r\n]\s*::|##\[/);
  });

  it('limits a long list and says how many findings there are', () => {
    const many = Array.from({ length: 60 }, (_, i) => ({
      Fingerprint: `${reviewed}:f${String(i)}.ts:github-pat:1`,
    }));
    const { out } = runGate(findings(many));
    expect(out).toContain('60');
    expect(out.match(/github-pat/g)).toHaveLength(50);
  });

  it('still fails when findings are reported without a readable report', () => {
    expect(runGate('rm -f "$report"; exit 9').status).toBe(9);
    expect(runGate('printf "not json" > "$report"; exit 9').status).toBe(9);
  });

  it('fails with the scanner error when the scan does not finish', () => {
    const { status, out } = runGate(
      `printf '\\033[31mbad config\\033[0m\\r::error::forged ##[error]x\\n::error::y\\n' >&2; exit 1`
    );
    expect(status).toBe(1);
    expect(out).toContain('exit code 1');
    expect(out).toContain('scanner: bad config');
    expect(out).not.toMatch(/[\r\n]\s*::|##\[|\[31m|\[0m/);
  });

  it.each([
    ['empty', 'exit 0'],
    ['not a list', `printf '{}' > "$report"; exit 0`],
    ['not empty', `printf '[{"Fingerprint":"x"}]' > "$report"; exit 0`],
  ])('does not pass a clean exit whose report is %s', (_name, body) => {
    expect(runGate(body).status).not.toBe(0);
  });

  it('passes exactly these arguments to the scanner', () => {
    runGate(CLEAN);
    const args = readFileSync(join(root, 'args'), 'utf8').trim().split('\n');
    const report = args.pop() ?? '';
    expect(report).toMatch(/report\.json$/);
    expect(args).toEqual([
      'git',
      '.git',
      '--config',
      '.betterleaks.toml',
      '--gitleaks-ignore-path',
      '.betterleaksignore',
      '--ignore-gitleaks-allow',
      '--validation=false',
      '--redact=100',
      '--no-banner',
      '--log-level',
      'error',
      '--max-archive-depth=0',
      '--timeout',
      '420',
      '--exit-code',
      '9',
      '--log-opts=--full-history --all --text --remerge-diff --diff-filter=uxdb',
      '--report-format',
      'json',
      '--report-path',
    ]);
  });

  it('refuses an exception for a commit after the reviewed history', () => {
    const later = commit('later');
    writeFileSync(join(repo, IGNORE_FILE), `${later}:src/a.ts:generic-password:3\n`);
    const { status, out } = runGate(CLEAN);
    expect(status).toBe(1);
    expect(out).toContain('reviewed history');
  });

  it('refuses an exception that names no commit', () => {
    writeFileSync(join(repo, IGNORE_FILE), 'src/a.ts:generic-password:3\n');
    expect(runGate(CLEAN).status).toBe(1);
  });

  it('refuses a missing exception file', () => {
    rmSync(join(repo, IGNORE_FILE));
    expect(runGate(CLEAN).status).toBe(1);
  });

  it.each(['.betterleaksignore', '.gitleaksignore'])('refuses %s inside .git', (name) => {
    writeFileSync(join(repo, '.git', name), '');
    expect(runGate(CLEAN).status).toBe(1);
  });

  it('says so when the checkout does not contain the reviewed history', () => {
    git('checkout', '-q', '--orphan', 'unrelated');
    commit('unrelated');
    const { status, out } = runGate(CLEAN);
    expect(status).toBe(1);
    expect(out).toContain('reviewed history');
  });
});

describe('.betterleaks.toml', () => {
  // Upstream reports these only next to a companion value. The previous scanner
  // reported them alone.
  it.each([
    'algolia-api-key',
    'alibaba-secret-key',
    'artifactory-api-key',
    'artifactory-reference-token',
    'aws-access-token',
    'azure-ad-client-secret',
    'clickhouse-cloud-api-secret-key',
    'planetscale-api-token',
  ])('reports %s without a companion value', (id) => {
    expect(CONFIG).toContain(`[[rules]]\nid = "${id}"\ncomponents = []\n`);
  });
});
