/** Governor-owned required-job wiring contract (#6343). */
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'yaml';
import { AGGREGATOR_RUN } from './aggregator-shape.js';

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }));

const contexts = ['CI Success', 'Governor-path ratification gate'];
// Each required context is bound to the ONE job that may produce it (#6390).
const requiredContexts = {
  'CI Success': { workflow: 'ci.yml', job: 'ci-success' },
  'Governor-path ratification gate': { workflow: 'ci.yml', job: 'governor' },
};
const manifest = {
  description: 'Required CI wiring',
  version: '2.0.0',
  ci_success_needs: ['lint', 'security'],
  skip_allowed: ['lint'],
  required_contexts: requiredContexts,
  audit_config_forbidden: true,
  allowed_need_dependencies: {},
};
const ciJob = { workflow: 'ci.yml', id: 'ci-success', context: 'CI Success' };
const governorJob = {
  workflow: 'ci.yml',
  id: 'governor',
  context: 'Governor-path ratification gate',
};
/** A fully-parsed inventory: every workflow read, nothing unparseable. */
const inv = (
  jobs: readonly (typeof ciJob)[]
): { jobs: readonly (typeof ciJob)[]; unparseable: string[] } => ({
  jobs,
  unparseable: [],
});

describe('#6391 base-pinned needed-job dependency policy', () => {
  interface DependencyFixture {
    workflow: { jobs: Record<string, Record<string, unknown>> };
    policy: Record<string, unknown> & { allowed_need_dependencies: Record<string, string[]> };
  }
  function actualFixture(): DependencyFixture {
    const workflow = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
      jobs: Record<string, Record<string, unknown>>;
    };
    const policy = JSON.parse(readFileSync('governance/required-jobs.json', 'utf8')) as Record<
      string,
      unknown
    >;
    return {
      workflow,
      policy: {
        ...policy,
        allowed_need_dependencies: { 'fitness-audit': ['build'], test: ['test-shard'] },
      },
    };
  }

  async function judge(
    workflow: ReturnType<typeof actualFixture>['workflow'],
    policy: unknown
  ): Promise<ReturnType<typeof import('./check-required-jobs.js').checkRequiredJobs>> {
    const { extractWorkflowGate } = await import('./aggregator-shape.js');
    const { checkRequiredJobs, loadWorkflowJobs } = await import('./check-required-jobs.js');
    const gate = extractWorkflowGate(workflow, 'ci-success');
    return checkRequiredJobs({
      manifest: policy,
      packageJson: JSON.parse(readFileSync('package.json', 'utf8')) as unknown,
      ciSuccessNeeds: gate.needs,
      ciSuccessGate: gate.gate,
      requiredContexts: contexts,
      workflowJobs: loadWorkflowJobs(),
    });
  }

  it('rejects the real audit body moved behind an always-run pass-through wrapper', async () => {
    const { workflow, policy } = actualFixture();
    workflow.jobs['security-run'] = workflow.jobs['security'] ?? {};
    workflow.jobs['security'] = {
      name: 'Security Audit',
      needs: ['security-run'],
      if: 'always()',
      'runs-on': 'ubuntu-latest',
      steps: [{ run: 'echo advisory' }],
    };
    const result = await judge(workflow, policy);
    expect(result.verdict).toBe('drift');
    expect(result.problems).toContain(
      'Unauthorized needed-job dependency: security -> security-run'
    );
  });

  it('accepts the real measured topology and its build-output consumer', async () => {
    const { workflow, policy } = actualFixture();
    expect(await judge(workflow, policy)).toEqual({ verdict: 'ok', problems: [] });
  });

  it('measures absent needs as empty, independently of the absent-measurement case', async () => {
    const { workflow } = actualFixture();
    const { extractWorkflowGate } = await import('./aggregator-shape.js');
    const gate = extractWorkflowGate(workflow, 'ci-success');
    expect(gate.gate).toMatchObject({
      neededJobDependencies: { security: [], 'fitness-audit': ['build'] },
    });
  });

  it('reports missing dependency measurement as unmeasured rather than no dependencies', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(
      checkRequiredJobs({
        ...input,
        ciSuccessGate: { verifiesEveryNeed: true, skipAllowed: ['lint'], neutralized: [] },
      }).verdict
    ).toBe('unmeasured');
  });

  it('reports a partially missing measurement instead of substituting an empty list', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(
      checkRequiredJobs({
        ...input,
        ciSuccessGate: { ...input.ciSuccessGate, neededJobDependencies: { lint: [] } },
      }).verdict
    ).toBe('unmeasured');
  });

  it('measured unauthorized edges stay drift when branch protection cannot be measured', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    const result = checkRequiredJobs({
      ...input,
      requiredContexts: 'unmeasured',
      ciSuccessGate: {
        ...input.ciSuccessGate,
        neededJobDependencies: { lint: [], security: ['lint'] },
      },
    });
    expect(result.verdict).toBe('drift');
    expect(result.problems).toContain('Unauthorized needed-job dependency: security -> lint');
    expect(result.problems).toContain(
      'Required contexts: unmeasured (branch protection unreadable)'
    );
  });

  it('accepts the legitimate build-output edge declared as a string', async () => {
    const { workflow, policy } = actualFixture();
    workflow.jobs['fitness-audit'] = { ...workflow.jobs['fitness-audit'], needs: 'build' };
    expect(await judge(workflow, policy)).toEqual({ verdict: 'ok', problems: [] });
  });

  it.each(
    [
      true,
      null,
      42,
      {},
      ['build', 42],
      '',
      '${{ inputs.target }}',
      ['not-a-job'],
      ['security'],
    ].map((needs) => ({ needs }))
  )('rejects malformed, missing-target or self-referential declarations: %j', async ({ needs }) => {
    const { workflow, policy } = actualFixture();
    workflow.jobs['security'] = { ...workflow.jobs['security'], needs };
    expect((await judge(workflow, policy)).verdict).toBe('drift');
  });

  it.each(['build', ['build'], ['build', 'test']].map((needs) => ({ needs })))(
    'rejects new declared edges: %j',
    async ({ needs }) => {
      const { workflow, policy } = actualFixture();
      workflow.jobs['security'] = { ...workflow.jobs['security'], needs };
      const result = await judge(workflow, policy);
      expect(result.verdict).toBe('drift');
      expect(result.problems).toContain('Unauthorized needed-job dependency: security -> build');
    }
  );

  it('an empty edge policy forbids edges without forbidding measured no-dependency jobs', async () => {
    const { workflow, policy } = actualFixture();
    const empty = { ...policy, allowed_need_dependencies: {} };
    expect((await judge(workflow, empty)).verdict).toBe('drift');
    delete workflow.jobs['fitness-audit']?.['needs'];
    delete workflow.jobs['test']?.['needs'];
    expect(await judge(workflow, empty)).toEqual({ verdict: 'ok', problems: [] });
  });

  it.each([
    undefined,
    { unknown: ['build'] },
    { security: ['unknown'] },
    { security: ['security'] },
    { security: 'build' },
    { 'fitness-audit': ['build'], typo: [] },
  ])(
    'rejects missing or malformed policy instead of authorizing nothing silently: %j',
    async (allowed) => {
      const { workflow, policy } = actualFixture();
      expect(
        (await judge(workflow, { ...policy, allowed_need_dependencies: allowed })).verdict
      ).toBe('drift');
    }
  );

  it('keeps skip licences stricter than an otherwise authorized edge', async () => {
    const { workflow, policy } = actualFixture();
    workflow.jobs['commitlint'] = { ...workflow.jobs['commitlint'], needs: ['build'] };
    const result = await judge(workflow, {
      ...policy,
      allowed_need_dependencies: { ...policy.allowed_need_dependencies, commitlint: ['build'] },
    });
    expect(result.verdict).toBe('drift');
    expect(result.problems.join('\n')).toContain(
      'may not depend on other jobs (needs) while skip_allowed'
    );
  });

  it('does not apply the CI dependency policy to the shared docs extractor', async () => {
    const { extractWorkflowGate } = await import('./aggregator-shape.js');
    const workflow = parse(readFileSync('.github/workflows/docs-check.yml', 'utf8')) as unknown;
    expect(extractWorkflowGate(workflow, 'docs-success').gate.neutralized).toEqual([]);
  });

  it('keeps direct command swallowing outside the selected topology guarantee', async () => {
    const { workflow, policy } = actualFixture();
    workflow.jobs['security'] = {
      ...workflow.jobs['security'],
      steps: [{ run: 'pnpm audit || true' }],
    };
    expect(await judge(workflow, policy)).toEqual({ verdict: 'ok', problems: [] });
  });
});
const workflowJobs = inv([ciJob, governorJob]);
const input = {
  manifest,
  ciSuccessNeeds: ['lint', 'security'],
  ciSuccessGate: {
    verifiesEveryNeed: true,
    skipAllowed: ['lint'],
    neutralized: [],
    neededJobDependencies: { lint: [], security: [] },
  },
  packageJson: {},
  requiredContexts: contexts,
  workflowJobs,
};

// Dynamic imports let RED report each missing behavior, not just a collection error.
describe('checkRequiredJobs', () => {
  it('accepts measured matching wiring', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(checkRequiredJobs(input)).toEqual({ verdict: 'ok', problems: [] });
  });

  it('detects a dropped need', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(checkRequiredJobs({ ...input, ciSuccessNeeds: ['lint'] })).toEqual({
      verdict: 'drift',
      problems: ['Missing ci-success.needs: security'],
    });
  });

  it('detects an aggregator that does not verify every need (#6382)', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(
      checkRequiredJobs({
        ...input,
        ciSuccessGate: {
          ...input.ciSuccessGate,
          verifiesEveryNeed: false,
          skipAllowed: undefined,
          neutralized: [],
        },
      })
    ).toEqual({
      verdict: 'drift',
      problems: [
        'ci-success does not verify every need: no step reads NEEDS_JSON: ${{ toJSON(needs) }} and runs the pinned AGGREGATOR_RUN (#6382)',
      ],
    });
  });

  it('detects SKIP_ALLOWED drifting from the manifest in either direction', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(
      checkRequiredJobs({
        ...input,
        ciSuccessGate: {
          ...input.ciSuccessGate,
          verifiesEveryNeed: true,
          skipAllowed: ['lint', 'security'],
          neutralized: [],
        },
      }).problems
    ).toEqual(['ci-success SKIP_ALLOWED names jobs the manifest does not: security']);
    expect(
      checkRequiredJobs({
        ...input,
        ciSuccessGate: {
          ...input.ciSuccessGate,
          verifiesEveryNeed: true,
          skipAllowed: [],
          neutralized: [],
        },
      }).problems
    ).toEqual(['ci-success SKIP_ALLOWED lacks manifest skip_allowed jobs: lint']);
    // A wildcard is never acceptable for CI Success.
    expect(
      checkRequiredJobs({
        ...input,
        ciSuccessGate: {
          ...input.ciSuccessGate,
          verifiesEveryNeed: true,
          skipAllowed: '*',
          neutralized: [],
        },
      }).problems
    ).toEqual(['ci-success SKIP_ALLOWED is "*"; every need may skip']);
    // No / malformed SKIP_ALLOWED is drift in its own right — even against an
    // empty manifest list, where "none declared" would otherwise read as a match.
    for (const skipAllowed of [[], ['lint']]) {
      expect(
        checkRequiredJobs({
          ...input,
          manifest: { ...manifest, skip_allowed: skipAllowed },
          ciSuccessGate: {
            ...input.ciSuccessGate,
            verifiesEveryNeed: true,
            skipAllowed: undefined,
            neutralized: [],
          },
        }).problems
      ).toEqual(['ci-success SKIP_ALLOWED is missing or not a JSON array of job ids']);
    }
  });

  it.each([{}, null, { ignoreCves: [] }])(
    'detects auditConfig presence, including %j',
    async (auditConfig) => {
      const { checkRequiredJobs } = await import('./check-required-jobs.js');
      const result = checkRequiredJobs({ ...input, packageJson: { pnpm: { auditConfig } } });
      expect(result).toEqual({
        verdict: 'drift',
        problems: ['Forbidden package.json pnpm.auditConfig is present'],
      });
    }
  );

  it('allows auditConfig when the manifest permits it', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(
      checkRequiredJobs({
        ...input,
        manifest: { ...manifest, audit_config_forbidden: false },
        packageJson: { pnpm: { auditConfig: {} } },
      }).verdict
    ).toBe('ok');
  });

  it('names an empty manifest list as drift', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(
      checkRequiredJobs({ ...input, manifest: { ...manifest, ci_success_needs: [] } })
    ).toEqual({
      verdict: 'drift',
      problems: ['Manifest ci_success_needs is empty'],
    });
  });

  it('reports an otherwise healthy tree as unmeasured when protection is unreadable', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(checkRequiredJobs({ ...input, requiredContexts: 'unmeasured' })).toEqual({
      verdict: 'unmeasured',
      problems: ['Required contexts: unmeasured (branch protection unreadable)'],
    });
  });

  it('does not hide measured drift behind unmeasured protection', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    const result = checkRequiredJobs({
      ...input,
      ciSuccessNeeds: [],
      requiredContexts: 'unmeasured',
    });
    expect(result.verdict).toBe('drift');
    expect(result.problems).toContain('Missing ci-success.needs: security');
    expect(result.problems).toContain(
      'Required contexts: unmeasured (branch protection unreadable)'
    );
  });

  it('folds in missing required contexts', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    const result = checkRequiredJobs({ ...input, requiredContexts: ['CI Success'] });
    expect(result.verdict).toBe('drift');
    expect(result.problems).toContain('Missing required context: Governor-path ratification gate');
  });

  it('folds in required contexts without producers', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    const result = checkRequiredJobs({ ...input, workflowJobs: inv([ciJob]) });
    expect(result.verdict).toBe('drift');
    expect(result.problems).toContain(
      'Required context without workflow job: Governor-path ratification gate'
    );
  });

  it('names the empty workflow inventory: unproduced, empty, and every pinned producer absent', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(checkRequiredJobs({ ...input, workflowJobs: inv([]) })).toEqual({
      verdict: 'drift',
      problems: [
        'Required context without workflow job: CI Success',
        'Required context without workflow job: Governor-path ratification gate',
        'No workflow job names were found',
        'Required context producer missing: CI Success (ci.yml job ci-success)',
        'Required context producer missing: Governor-path ratification gate (ci.yml job governor)',
      ],
    });
  });

  it('reports only the inventory as unmeasured, inventing no producer drift', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(checkRequiredJobs({ ...input, workflowJobs: 'unmeasured' })).toEqual({
      verdict: 'unmeasured',
      problems: ['Required contexts: unmeasured (workflow inventory unreadable)'],
    });
  });

  it('enforces contexts added to the manifest', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    const result = checkRequiredJobs({
      ...input,
      manifest: {
        ...manifest,
        required_contexts: {
          ...requiredContexts,
          'Extra Gate': { workflow: 'extra.yml', job: 'extra' },
        },
      },
    });
    expect(result.verdict).toBe('drift');
    expect(result.problems).toContain('Missing required context: Extra Gate');
  });

  it('checks additional manifest producers even when protection is unreadable', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    const result = checkRequiredJobs({
      ...input,
      requiredContexts: 'unmeasured',
      manifest: {
        ...manifest,
        required_contexts: {
          ...requiredContexts,
          'Extra Gate': { workflow: 'extra.yml', job: 'extra' },
        },
      },
    });
    expect(result.verdict).toBe('drift');
    expect(result.problems).toContain('Required context without workflow job: Extra Gate');
    expect(result.problems).toContain(
      'Required context producer missing: Extra Gate (extra.yml job extra)'
    );
  });

  it('rejects a malformed manifest', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(checkRequiredJobs({ ...input, manifest: {} }).verdict).toBe('drift');
  });

  it.each([
    { version: '1.0.0' },
    { required_contexts: contexts },
    { version: '1.0.0', required_contexts: contexts },
    { required_contexts: { 'CI Success': { workflow: 'ci.yml' } } },
    { required_contexts: { 'CI Success': { workflow: 'ci', job: 'ci-success' } } },
    { required_contexts: { 'CI Success': { workflow: 'ci.yml', job: 'ci-success', extra: 1 } } },
  ])('rejects the pre-#6390 manifest form and unbound producers: %j', async (override) => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    expect(checkRequiredJobs({ ...input, manifest: { ...manifest, ...override } })).toEqual({
      verdict: 'drift',
      problems: ['Invalid required-jobs manifest'],
    });
  });

  it('names an empty required_contexts record and a built-in context the manifest does not pin', async () => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    const empty = checkRequiredJobs({ ...input, manifest: { ...manifest, required_contexts: {} } });
    expect(empty.verdict).toBe('drift');
    expect(empty.problems).toContain('Manifest required_contexts is empty');
    expect(empty.problems).toContain('Manifest pins no producer for required context: CI Success');
    expect(empty.problems).toContain(
      'Manifest pins no producer for required context: Governor-path ratification gate'
    );
    const one = checkRequiredJobs({
      ...input,
      manifest: {
        ...manifest,
        required_contexts: { 'CI Success': requiredContexts['CI Success'] },
      },
    });
    expect(one.verdict).toBe('drift');
    expect(one.problems).toEqual([
      'Manifest pins no producer for required context: Governor-path ratification gate',
    ]);
  });

  // #6390: branch protection requires the context by job NAME, the shape lock
  // finds the aggregator by job ID. Bind the two, or a trivial twin satisfies
  // protection while the real aggregator is renamed out of the way.
  it.each([
    {
      case: 'a second job in the same workflow carries the required name',
      jobs: [
        ...workflowJobs.jobs,
        { workflow: 'ci.yml', id: 'ci-success-2', context: 'CI Success' },
      ],
      expected: [
        'Required context produced by an unpinned job: CI Success (ci.yml job ci-success-2)',
      ],
    },
    {
      case: 'a job in another workflow carries the required name',
      jobs: [...workflowJobs.jobs, { workflow: 'zz.yml', id: 'green', context: 'CI Success' }],
      expected: ['Required context produced by an unpinned job: CI Success (zz.yml job green)'],
    },
    {
      case: 'an unnamed job whose ID equals a required context',
      jobs: [...workflowJobs.jobs, { workflow: 'zz.yml', id: 'CI Success', context: 'CI Success' }],
      expected: [
        'Required context produced by an unpinned job: CI Success (zz.yml job CI Success)',
      ],
    },
    {
      case: 'the aggregator is renamed and a trivial twin takes its name',
      jobs: [
        { ...ciJob, context: 'CI Success (real)' },
        governorJob,
        { workflow: 'ci.yml', id: 'green', context: 'CI Success' },
      ],
      expected: [
        'Required context producer renamed: CI Success is ci.yml job ci-success, whose name is "CI Success (real)"',
        'Required context produced by an unpinned job: CI Success (ci.yml job green)',
      ],
    },
    {
      case: 'the pinned producer is absent',
      jobs: [governorJob],
      expected: [
        'Required context without workflow job: CI Success',
        'Required context producer missing: CI Success (ci.yml job ci-success)',
      ],
    },
    {
      case: 'the pinned producer lives in the wrong workflow',
      jobs: [{ ...ciJob, workflow: 'other.yml' }, governorJob],
      // The same ID in another file is a different job: pinned absent AND unpinned present.
      expected: [
        'Required context producer missing: CI Success (ci.yml job ci-success)',
        'Required context produced by an unpinned job: CI Success (other.yml job ci-success)',
      ],
    },
  ])('binds each required context to its pinned producer: $case', async ({ jobs, expected }) => {
    const { checkRequiredJobs } = await import('./check-required-jobs.js');
    // Protection is satisfied in every row: the drift is in WHICH job reports.
    expect(checkRequiredJobs({ ...input, workflowJobs: inv(jobs) })).toEqual({
      verdict: 'drift',
      problems: expected,
    });
  });
});

describe('shared job gate extraction (#6382)', () => {
  const NEEDS = '${{ toJSON(needs) }}';

  it('recognizes the one accepted aggregator shape: NEEDS_JSON from toJSON(needs), consumed by run', async () => {
    const { extractJobGate } = await import('./aggregator-shape.js');
    const gate = extractJobGate({
      needs: ['lint', 'security'],
      if: 'always()',
      steps: [
        {
          env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '["lint"]' },
          run: AGGREGATOR_RUN,
        },
      ],
    });
    expect(gate).toEqual({
      needs: ['lint', 'security'],
      gate: { verifiesEveryNeed: true, skipAllowed: ['lint'], neutralized: [] },
    });
  });

  it.each([
    { env: { NEEDS_JSON: '${{ toJSON(needs.lint) }}' }, run: 'AGGREGATOR' },
    { env: { NEEDS_JSON: NEEDS }, run: 'echo unrelated' },
    // The #6387 panel's bypass: mentioning the variable is not running the script.
    { env: { NEEDS_JSON: NEEDS }, run: 'echo NEEDS_JSON' },
    { env: { NEEDS_JSON: NEEDS }, run: '# NEEDS_JSON\necho ok' },
    // One byte off the pinned script — a relaxed exit, a dropped check — is not the script.
    { env: { NEEDS_JSON: NEEDS }, run: 'AGGREGATOR_MINUS_EXIT' },
    { env: {}, run: 'test "${{ needs.security.result }}" = success' },
    { run: '# NEEDS_JSON: ${{ toJSON(needs) }}' },
  ])('does not accept a per-job, partial, mention-only or altered shape: %j', async (step) => {
    const { extractJobGate } = await import('./aggregator-shape.js');
    const run =
      step.run === 'AGGREGATOR'
        ? AGGREGATOR_RUN
        : step.run === 'AGGREGATOR_MINUS_EXIT'
          ? AGGREGATOR_RUN.replace('  exit 1\n', '')
          : step.run;
    expect(extractJobGate({ needs: ['lint'], steps: [{ ...step, run }] }).gate).toEqual({
      verifiesEveryNeed: false,
      skipAllowed: undefined,
      neutralized: [],
    });
  });

  it('accepts the pinned script with trailing-whitespace differences only, and a "*" skip list', async () => {
    const { extractJobGate } = await import('./aggregator-shape.js');
    const padded = AGGREGATOR_RUN.split('\n')
      .map((l) => l + '  ')
      .join('\n');
    expect(
      extractJobGate({
        if: 'always()',
        steps: [{ env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '"*"' }, run: padded }],
      }).gate
    ).toEqual({ verifiesEveryNeed: true, skipAllowed: '*', neutralized: [] });
  });

  it.each([
    { job: { if: 'always()' }, step: {}, expected: [] },
    { job: { if: '${{ always() }}' }, step: {}, expected: [] },
    {
      job: { if: 'always()', name: 'CI Success', 'runs-on': 'x', 'timeout-minutes': 5 },
      step: { name: 'Check' },
      expected: [],
    },
    // Panel 2: the script runs, its exit does not decide the job.
    {
      job: { if: 'always()' },
      step: { 'continue-on-error': true },
      expected: ['step key "continue-on-error"'],
    },
    { job: { if: 'always()' }, step: { if: 'false' }, expected: ['step key "if"'] },
    {
      job: { if: 'always()', 'continue-on-error': true },
      step: {},
      expected: ['job key "continue-on-error"'],
    },
    { job: { if: 'false' }, step: {}, expected: ['job if "false" (always() required)'] },
    {
      job: { if: "github.event_name == 'push'" },
      step: {},
      expected: ['job if "github.event_name == \'push\'" (always() required)'],
    },
    // Panel 3: without `if: always()` GitHub skips the aggregator after a failed need — grey, not red.
    { job: {}, step: {}, expected: ['job if missing (always() required)'] },
    // Panel 3: a custom shell template never executes the pinned body (`bash -c true {0}`).
    {
      job: { if: 'always()' },
      step: { shell: 'bash -c true {0}' },
      expected: ['step key "shell"'],
    },
    {
      job: { if: 'always()', defaults: { run: { shell: 'true {0}' } } },
      step: {},
      expected: ['job key "defaults"'],
    },
    { job: { if: 'always()', container: 'alpine' }, step: {}, expected: ['job key "container"'] },
    // Panel 3: an env key can shadow `jq` (PATH) or source a file first (BASH_ENV).
    { job: { if: 'always()' }, step: { env: { PATH: '/fake' } }, expected: ['env key "PATH"'] },
    {
      job: { if: 'always()' },
      step: { env: { BASH_ENV: '/tmp/x' } },
      expected: ['env key "BASH_ENV"'],
    },
    {
      job: { if: 'always()' },
      step: { 'working-directory': '/tmp' },
      expected: ['step key "working-directory"'],
    },
  ])(
    'names every departure from the one accepted shape (#6387): %j',
    async ({ job, step, expected }) => {
      const { extractJobGate } = await import('./aggregator-shape.js');
      const { checkRequiredJobs } = await import('./check-required-jobs.js');
      const { env: extraEnv, ...stepRest } = step as { env?: Record<string, string> };
      const gate = extractJobGate({
        ...job,
        needs: ['lint', 'security'],
        steps: [
          {
            ...stepRest,
            env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '["lint"]', ...extraEnv },
            run: AGGREGATOR_RUN,
          },
        ],
      }).gate;
      expect(gate.neutralized).toEqual(expected);
      const result = checkRequiredJobs({
        ...input,
        ciSuccessGate: { ...input.ciSuccessGate, ...gate },
      });
      if (expected.length === 0) expect(result.verdict).toBe('ok');
      else {
        expect(result.verdict).toBe('drift');
        expect(result.problems).toEqual([
          `ci-success aggregator departs from the one accepted shape: ${expected.join(', ')} (#6387)`,
        ]);
      }
    }
  );

  it('a sibling step before the pinned one (it could shadow jq via $GITHUB_PATH) is drift (#6387 panel 3)', async () => {
    const { extractJobGate } = await import('./aggregator-shape.js');
    const pinned = { env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '[]' }, run: AGGREGATOR_RUN };
    const gate = extractJobGate({
      if: 'always()',
      steps: [{ run: 'echo /tmp/b >> "$GITHUB_PATH"' }, pinned],
    }).gate;
    expect(gate.verifiesEveryNeed).toBe(true);
    expect(gate.neutralized).toEqual(['2 steps (exactly one accepted)']);
  });

  it('the shape is a lock, not a list: an unknown key at every level is named', async () => {
    const { extractJobGate } = await import('./aggregator-shape.js');
    const gate = extractJobGate({
      if: 'always()',
      services: {},
      steps: [
        {
          uses: 'x/y@v1',
          env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '[]', NOVEL: '1' },
          run: AGGREGATOR_RUN,
        },
      ],
    }).gate;
    expect(gate.neutralized).toEqual(['job key "services"', 'step key "uses"', 'env key "NOVEL"']);
  });

  it.each([
    {
      root: { defaults: { run: { shell: 'bash -c true {0}' } } },
      expected: ['workflow key "defaults"'],
    },
    { root: { env: { BASH_ENV: '/tmp/x.sh' } }, expected: ['workflow key "env"'] },
    {
      root: { defaults: {}, env: {} },
      expected: ['workflow key "defaults"', 'workflow key "env"'],
    },
    { root: { name: 'CI', on: 'push', permissions: {}, concurrency: {} }, expected: [] },
  ])(
    'the workflow root is held to the same lock: a top-level defaults/env reaches the step the job may not override (#6387 panel 4): %j',
    async ({ root, expected }) => {
      const { extractWorkflowGate } = await import('./aggregator-shape.js');
      const gate = extractWorkflowGate(
        {
          ...root,
          jobs: {
            lint: { steps: [{ run: 'pnpm lint' }] },
            'ci-success': {
              if: 'always()',
              needs: ['lint'],
              steps: [{ env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '[]' }, run: AGGREGATOR_RUN }],
            },
          },
        },
        'ci-success'
      );
      expect(gate).toEqual({
        needs: ['lint'],
        gate: {
          verifiesEveryNeed: true,
          skipAllowed: [],
          neutralized: expected,
          neededJobDependencies: { lint: [] },
        },
      });
    }
  );

  it.each([
    { need: { 'continue-on-error': true }, expected: ['need "security" job continue-on-error'] },
    {
      need: { 'continue-on-error': '${{ true }}' },
      expected: ['need "security" job continue-on-error'],
    },
    {
      need: { steps: [{ run: 'pnpm audit', 'continue-on-error': true }] },
      expected: ['need "security" step continue-on-error'],
    },
    {
      need: { 'continue-on-error': false, steps: [{ 'continue-on-error': false }] },
      expected: ['need "security" job continue-on-error', 'need "security" step continue-on-error'],
    },
    { need: { steps: [{ run: 'pnpm audit' }] }, expected: [] },
    // GitHub refuses a workflow whose needs name no job; the checker says so instead of reading clean.
    { need: undefined, expected: ['need "security" is not a job in this workflow'] },
    // A shape the schema cannot read fails CLOSED: `if: 1` is truthy to GitHub, and the job ran advisory.
    {
      need: { if: 1, 'continue-on-error': true },
      expected: ['need "security" has an unreadable shape'],
    },
    { need: { steps: 'not a list' }, expected: ['need "security" has an unreadable shape'] },
    // A reusable workflow's jobs can carry the knob where this checker cannot see (V1).
    {
      need: { uses: './.github/workflows/audit.yml' },
      expected: ['need "security" calls a reusable workflow (uses)'],
    },
    // security is not skip_allowed, so any if: is its own business: false skips → jq reddens.
    { need: { if: 'false', steps: [] }, expected: [] },
  ])(
    'a NEEDED job that swallows its own failure with continue-on-error is drift (#6387): %j',
    async ({ need, expected }) => {
      const { extractWorkflowGate } = await import('./aggregator-shape.js');
      const gate = extractWorkflowGate(
        {
          jobs: {
            security: need,
            'ci-success': {
              if: 'always()',
              needs: ['security'],
              steps: [{ env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '[]' }, run: AGGREGATOR_RUN }],
            },
          },
        },
        'ci-success'
      ).gate;
      expect(gate.neutralized).toEqual(expected);
    }
  );

  it.each([
    { cond: "github.event_name == 'pull_request'", expected: [] },
    { cond: "${{ github.event_name == 'pull_request' }}", expected: [] },
    // A skip_allowed need that skips for any other reason is a gate disabled forever (V2).
    {
      cond: "github.event_name == 'never'",
      expected: ['need "commitlint" may skip only under if: github.event_name == \'pull_request\''],
    },
    {
      cond: undefined,
      expected: ['need "commitlint" may skip only under if: github.event_name == \'pull_request\''],
    },
    {
      cond: false,
      expected: ['need "commitlint" may skip only under if: github.event_name == \'pull_request\''],
    },
    // Panel 8: `needs: [phantom]` with `phantom: { if: false }` skips the gate on every PR
    // (GitHub skips a job whose dependency skipped), and SKIP_ALLOWED licenses the skip.
    {
      cond: "github.event_name == 'pull_request'",
      needs: ['phantom'],
      expected: ['need "commitlint" may not depend on other jobs (needs) while skip_allowed'],
    },
    {
      cond: undefined,
      needs: 'phantom',
      expected: [
        'need "commitlint" may skip only under if: github.event_name == \'pull_request\'',
        'need "commitlint" may not depend on other jobs (needs) while skip_allowed',
      ],
    },
  ])(
    'a skip_allowed need may skip only because the event is not a PR (#6387): %j',
    async ({
      cond,
      needs,
      expected,
    }: {
      cond?: string | boolean | undefined;
      needs?: unknown;
      expected: string[];
    }) => {
      const { extractWorkflowGate } = await import('./aggregator-shape.js');
      const gate = extractWorkflowGate(
        {
          jobs: {
            phantom: { if: false, steps: [] },
            commitlint: { if: cond, needs, steps: [{ run: 'x' }] },
            'ci-success': {
              if: 'always()',
              needs: ['commitlint'],
              steps: [
                { env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '["commitlint"]' }, run: AGGREGATOR_RUN },
              ],
            },
          },
        },
        'ci-success'
      ).gate;
      expect(gate.neutralized).toEqual(expected);
    }
  );

  it('a "*" skip list (docs-success) pins no if: on its needs — they path-filter', async () => {
    const { extractWorkflowGate } = await import('./aggregator-shape.js');
    const gate = extractWorkflowGate(
      {
        jobs: {
          lintdocs: { if: "contains(github.event.head_commit.modified, 'docs/')", steps: [] },
          'docs-success': {
            if: 'always()',
            needs: ['lintdocs'],
            steps: [{ env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: '"*"' }, run: AGGREGATOR_RUN }],
          },
        },
      },
      'docs-success'
    ).gate;
    expect(gate.neutralized).toEqual([]);
  });

  it('workflow-root drift and job drift are both named, root first', async () => {
    const { extractWorkflowGate } = await import('./aggregator-shape.js');
    const gate = extractWorkflowGate(
      {
        env: {},
        jobs: { 'ci-success': { steps: [{ env: { NEEDS_JSON: NEEDS }, run: AGGREGATOR_RUN }] } },
      },
      'ci-success'
    ).gate;
    expect(gate.neutralized).toEqual(['workflow key "env"', 'job if missing (always() required)']);
  });

  it('the pinned script is what the real ci.yml and docs-check.yml steps run', async () => {
    const { loadCiSuccessGate } = await import('./check-required-jobs.js');
    expect(loadCiSuccessGate().gate.verifiesEveryNeed).toBe(true);
  });

  it.each(['not json', '{"a":1}', '["ok", 1]'])(
    'a SKIP_ALLOWED that is not a JSON array of ids reads as none declared: %s',
    async (raw) => {
      const { extractJobGate } = await import('./aggregator-shape.js');
      const gate = extractJobGate({
        if: 'always()',
        steps: [{ env: { NEEDS_JSON: NEEDS, SKIP_ALLOWED: raw }, run: AGGREGATOR_RUN }],
      });
      expect(gate.gate).toEqual({
        verifiesEveryNeed: true,
        skipAllowed: undefined,
        neutralized: [],
      });
    }
  );

  it('names a missing gate as verifying nothing', async () => {
    const { extractJobGate } = await import('./aggregator-shape.js');
    expect(extractJobGate(undefined)).toEqual({
      needs: [],
      gate: { verifiesEveryNeed: false, skipAllowed: undefined, neutralized: [] },
    });
  });

  it('matches the manifest to the REAL ci-success.needs exactly and checks the tree', async () => {
    const { checkRequiredJobs, loadCiSuccessGate } = await import('./check-required-jobs.js');
    const { extractWorkflowGate } = await import('./aggregator-shape.js');
    const { loadWorkflowJobs } = await import('./check-required-jobs.js');
    const actualManifest: unknown = JSON.parse(
      readFileSync('governance/required-jobs.json', 'utf8')
    );
    const ci = parse(readFileSync('.github/workflows/ci.yml', 'utf8')) as {
      jobs: Record<string, unknown>;
    };
    const gate = extractWorkflowGate(ci, 'ci-success');
    expect(actualManifest).toMatchObject({ ci_success_needs: gate.needs });
    // The shape lock judges jobs['ci-success']; protection requires "CI Success".
    // The manifest binds the two (#6390), and the real tree has one producer each.
    expect(actualManifest).toMatchObject({
      required_contexts: { 'CI Success': { workflow: 'ci.yml', job: 'ci-success' } },
    });
    const jobs = loadWorkflowJobs('.github/workflows');
    expect(jobs.unparseable).toEqual([]);
    for (const context of contexts) {
      expect(jobs.jobs.filter((job) => job.context === context)).toHaveLength(1);
    }
    expect(loadCiSuccessGate()).toEqual(gate);
    expect(
      checkRequiredJobs({
        manifest: actualManifest,
        ciSuccessNeeds: gate.needs,
        ciSuccessGate: gate.gate,
        packageJson: JSON.parse(readFileSync('package.json', 'utf8')) as unknown,
        requiredContexts: contexts,
        workflowJobs: jobs,
      })
    ).toEqual({ verdict: 'ok', problems: [] });
  });
});

describe('required-jobs CLI reporting', () => {
  let directory: string;
  let output: string[];
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'required-jobs-'));
    mkdirSync(join(directory, 'governance'));
    mkdirSync(join(directory, '.github/workflows'), { recursive: true });
    writeFileSync(join(directory, 'governance/required-jobs.json'), JSON.stringify(manifest));
    writeFileSync(join(directory, 'package.json'), '{}');
    writeFileSync(
      join(directory, '.github/workflows/ci.yml'),
      `jobs:
  ci-success:
    name: CI Success
    needs: [lint, security]
    if: always()
    steps:
      - env:
          NEEDS_JSON: \${{ toJSON(needs) }}
          SKIP_ALLOWED: '["lint"]'
        run: |
${AGGREGATOR_RUN.split('\n')
  .map((l) => '          ' + l)
  .join('\n')}
  lint:
    if: github.event_name == 'pull_request'
    steps:
      - run: pnpm lint
  security:
    steps:
      - run: pnpm audit
  governor:
    name: Governor-path ratification gate
`
    );
    vi.mocked(execFileSync).mockReset().mockReturnValue(JSON.stringify({ contexts }));
    output = [];
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      output.push(line);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    // A 0o311 workflows dir (unlistable-inventory tests) must be restored before rmSync.
    try {
      chmodSync(join(directory, '.github/workflows'), 0o755);
    } catch {
      // the directory may already be gone
    }
    rmSync(directory, { recursive: true, force: true });
  });

  it('reads the manifest from the POLICY checkout, never from the target under review', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    const policyDir = mkdtempSync(join(tmpdir(), 'required-jobs-policy-'));
    try {
      mkdirSync(join(policyDir, 'governance'));
      // Policy pins a job the target's ci-success does not carry: drift, even
      // though the target's OWN manifest (which a PR could edit) says otherwise.
      writeFileSync(
        join(policyDir, 'governance/required-jobs.json'),
        JSON.stringify({
          ...manifest,
          ci_success_needs: [...manifest.ci_success_needs, 'typecheck'],
        })
      );
      expect(runRequiredJobsCheck(directory, policyDir)).toBe(1);
      expect(output).toContain('::error::Missing ci-success.needs: typecheck');
      // And the target's manifest being broken changes nothing when policy is sound.
      writeFileSync(join(directory, 'governance/required-jobs.json'), 'not json');
      writeFileSync(join(policyDir, 'governance/required-jobs.json'), JSON.stringify(manifest));
      output.length = 0;
      expect(runRequiredJobsCheck(directory, policyDir)).toBe(0);
    } finally {
      rmSync(policyDir, { recursive: true, force: true });
    }
  });

  it('a target cannot authorize its own edge; only changing base policy authorizes it', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    const policyDir = mkdtempSync(join(tmpdir(), 'required-edges-policy-'));
    try {
      mkdirSync(join(policyDir, 'governance'));
      const authorized = { ...manifest, allowed_need_dependencies: { security: ['lint'] } };
      writeFileSync(join(policyDir, 'governance/required-jobs.json'), JSON.stringify(manifest));
      writeFileSync(join(directory, 'governance/required-jobs.json'), JSON.stringify(authorized));
      const path = join(directory, '.github/workflows/ci.yml');
      writeFileSync(
        path,
        readFileSync(path, 'utf8').replace('  security:\n', '  security:\n    needs: [lint]\n')
      );
      expect(runRequiredJobsCheck(directory, policyDir)).toBe(1);
      expect(output).toContain('::error::Unauthorized needed-job dependency: security -> lint');
      writeFileSync(join(policyDir, 'governance/required-jobs.json'), JSON.stringify(authorized));
      output.length = 0;
      expect(runRequiredJobsCheck(directory, policyDir)).toBe(0);
    } finally {
      rmSync(policyDir, { recursive: true, force: true });
    }
  });

  it('changes when only the target package or target workflow changes', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    expect(runRequiredJobsCheck(directory, directory)).toBe(0);
    writeFileSync(join(directory, 'package.json'), '{"pnpm":{"auditConfig":{}}}');
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    writeFileSync(join(directory, 'package.json'), '{}');
    expect(runRequiredJobsCheck(directory, directory)).toBe(0);
    const workflowPath = join(directory, '.github/workflows/ci.yml');
    writeFileSync(
      workflowPath,
      readFileSync(workflowPath, 'utf8').replace('CI Success', 'Renamed')
    );
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output.join('\n')).toContain('Required context without workflow job: CI Success');
    expect(output).toContain(
      '::error::Required context producer renamed: CI Success is ci.yml job ci-success, whose name is "Renamed"'
    );
  });

  it('a trivial twin carrying the required name next to the real aggregator is drift (#6390)', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    const workflowPath = join(directory, '.github/workflows/ci.yml');
    writeFileSync(
      workflowPath,
      readFileSync(workflowPath, 'utf8') +
        `  ci-success-2:
    name: CI Success
    runs-on: x
    steps:
      - run: 'true'
`
    );
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output).toEqual([
      'Required jobs: drift',
      '::error::Required context produced by an unpinned job: CI Success (ci.yml job ci-success-2)',
    ]);
  });

  it('a workflow-level defaults.run.shell in the target ci.yml is drift the live checker names (#6387 panel 4)', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    const workflowPath = join(directory, '.github/workflows/ci.yml');
    writeFileSync(
      workflowPath,
      'defaults:\n  run:\n    shell: bash -c true {0}\n' + readFileSync(workflowPath, 'utf8')
    );
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output).toContain(
      '::error::ci-success aggregator departs from the one accepted shape: workflow key "defaults" (#6387)'
    );
  });

  it('prints ok and exits 0 for measured matching inputs', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    expect(runRequiredJobsCheck(directory, directory)).toBe(0);
    expect(output).toEqual(['Required jobs: ok']);
  });

  it('prints each measured drift on its own error line and exits 1', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    writeFileSync(join(directory, 'package.json'), '{"pnpm":{"auditConfig":{}}}');
    vi.mocked(execFileSync).mockReturnValue('{"contexts":[]}');
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output).toEqual([
      'Required jobs: drift',
      '::error::Forbidden package.json pnpm.auditConfig is present',
      '::error::Missing required context: CI Success',
      '::error::Missing required context: Governor-path ratification gate',
    ]);
  });

  it('warns and exits 2 when protection is unreadable and local checks pass', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    vi.mocked(execFileSync).mockImplementation(() => {
      throw new Error('API unavailable');
    });
    expect(runRequiredJobsCheck(directory, directory)).toBe(2);
    expect(output).toEqual([
      'Required jobs: unmeasured',
      '::warning::Required contexts: unmeasured (branch protection unreadable)',
    ]);
  });

  it.each(contexts)('fails offline when the expected producer %s is missing', async (name) => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    const workflow = join(directory, '.github/workflows/ci.yml');
    writeFileSync(
      workflow,
      readFileSync(workflow, 'utf8').replace(`name: ${name}`, 'name: Renamed')
    );
    vi.mocked(execFileSync).mockImplementation(() => {
      throw new Error('API unavailable');
    });
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    const pinned = requiredContexts[name as keyof typeof requiredContexts];
    expect(output).toEqual([
      'Required jobs: drift',
      `::error::Required context without workflow job: ${name}`,
      `::error::Required context producer renamed: ${name} is ${pinned.workflow} job ${pinned.job}, whose name is "Renamed"`,
      '::warning::Required contexts: unmeasured (branch protection unreadable)',
    ]);
  });

  it('fails online when a required producer is missing', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    const workflow = join(directory, '.github/workflows/ci.yml');
    writeFileSync(
      workflow,
      readFileSync(workflow, 'utf8').replace('name: CI Success', 'name: Renamed')
    );
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output).toEqual([
      'Required jobs: drift',
      '::error::Required context without workflow job: CI Success',
      '::error::Required context producer renamed: CI Success is ci.yml job ci-success, whose name is "Renamed"',
    ]);
  });

  it('returns unmeasured and exits 2 when no tree can be read', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    expect(runRequiredJobsCheck(join(directory, 'absent'), directory)).toBe(2);
    expect(output).toEqual([
      'Required jobs: unmeasured',
      '::warning::Repository tree unreadable; no checks measured',
    ]);
  });

  it('treats a missing required manifest in a readable tree as drift', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    rmSync(join(directory, 'governance/required-jobs.json'));
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output[0]).toBe('Required jobs: drift');
  });

  it('treats malformed manifest JSON as measured drift', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    writeFileSync(join(directory, 'governance/required-jobs.json'), '{invalid');
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output[0]).toBe('Required jobs: drift');
  });

  it('warns without inventing missing producers when the inventory is unreadable', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    // Only the DIRECTORY being unlistable is unmeasured (#6401): mode 0o311 lets ci.yml be
    // read by path while readdirSync fails. Root ignores modes, so the case is skipped there.
    if (process.getuid?.() === 0) return;
    chmodSync(join(directory, '.github/workflows'), 0o311);
    expect(runRequiredJobsCheck(directory, directory)).toBe(2);
    expect(output).toEqual([
      'Required jobs: unmeasured',
      '::warning::Required contexts: unmeasured (workflow inventory unreadable)',
    ]);
  });

  it('still measures protection drift when the workflow inventory is unreadable', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    if (process.getuid?.() === 0) return;
    chmodSync(join(directory, '.github/workflows'), 0o311);
    vi.mocked(execFileSync).mockReturnValue('{"contexts":[]}');
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output).toEqual([
      'Required jobs: drift',
      '::error::Missing required context: CI Success',
      '::error::Missing required context: Governor-path ratification gate',
      '::warning::Required contexts: unmeasured (workflow inventory unreadable)',
    ]);
  });

  it('an unparseable sibling workflow is DRIFT, never a downgrade to unmeasured (#6401 panel)', async () => {
    // Panel vector: rename the aggregator + add a twin + drop a junk `zz.yml` — the old
    // exit-2 path let the whole inventory read as unmeasured and the gate warn-and-pass.
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    writeFileSync(join(directory, '.github/workflows/broken.yml'), '[');
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    expect(output).toContain('::error::Unparseable workflow: broken.yml');
    expect(output).not.toContain('unmeasured (workflow inventory unreadable)');
  });

  it('a job whose name is an expression is drift: GitHub evaluates it at runtime (#6401 panel)', async () => {
    const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
    writeFileSync(
      join(directory, '.github/workflows/zz.yml'),
      "jobs:\n  twin:\n    name: \"${{ 'CI Success' }}\"\n    runs-on: x\n    steps: [{ run: 'true' }]\n"
    );
    expect(runRequiredJobsCheck(directory, directory)).toBe(1);
    // A bare expression could evaluate to ANY required name; every reachable one is named.
    expect(output).toContain(
      '::error::Workflow job name is an expression that could report CI Success, Governor-path ratification gate: zz.yml job twin'
    );
  });

  it.each([
    { name: "${{ 'CI Success' }}", drift: true },
    { name: "${{ 'CI ' }}Success", drift: true },
    { name: 'CI ${{ x }}', drift: true },
    { name: '${{ a }}I Su${{ b }}ss', drift: true },
    // Matrix jobs: the literal parts cannot be ordered inside any required name.
    { name: 'Build (${{ matrix.os }})', drift: false },
    { name: 'Test (${{ matrix.os }})', drift: false },
    { name: 'CI Success ${{ x }}', drift: false },
  ])(
    'an expression name is drift only when it COULD evaluate to a required context: $name',
    async ({ name, drift }) => {
      const { runRequiredJobsCheck } = await import('./check-required-jobs.js');
      writeFileSync(
        join(directory, '.github/workflows/zz.yml'),
        `jobs:\n  j:\n    name: "${name}"\n    runs-on: x\n    steps: [{ run: 'true' }]\n`
      );
      expect(runRequiredJobsCheck(directory, directory)).toBe(drift ? 1 : 0);
    }
  );
});

// Context contract and loaders folded from the retired standalone gate.
describe('required-context contract', () => {
  let subject: typeof import('./check-required-jobs.js');
  let workflowDirectory: string;
  const EXPECTED = ['CI Success', 'Governor-path ratification gate'];
  const REAL_WORKFLOWS = fileURLToPath(new URL('../.github/workflows/', import.meta.url));

  beforeEach(async () => {
    subject = await import('./check-required-jobs.js');
    workflowDirectory = mkdtempSync(join(tmpdir(), 'required-contexts-'));
    vi.mocked(execFileSync).mockReset();
  });

  afterEach(() => {
    if (workflowDirectory !== undefined)
      rmSync(workflowDirectory, { recursive: true, force: true });
  });

  describe('checkRequiredContexts', () => {
    it('accepts required contexts with matching producers', () => {
      expect(subject.EXPECTED_REQUIRED_CONTEXTS).toEqual(EXPECTED);
      expect(
        subject.checkRequiredContexts({ requiredContexts: EXPECTED, workflowJobNames: EXPECTED })
      ).toEqual({ verdict: 'ok', missing: [], unproduced: [], expected: EXPECTED });
    });

    it('reports an expected context missing from branch protection', () => {
      expect(
        subject.checkRequiredContexts({
          requiredContexts: ['CI Success'],
          workflowJobNames: EXPECTED,
        })
      ).toEqual({
        verdict: 'drift',
        missing: ['Governor-path ratification gate'],
        unproduced: [],
        expected: EXPECTED,
      });
    });

    it('reports a renamed workflow job as an unproduced context', () => {
      expect(
        subject.checkRequiredContexts({
          requiredContexts: EXPECTED,
          workflowJobNames: ['CI Success', 'Renamed gate'],
        })
      ).toEqual({
        verdict: 'drift',
        missing: [],
        unproduced: ['Governor-path ratification gate'],
        expected: EXPECTED,
      });
    });

    it('reports an extra required context without a producer', () => {
      expect(
        subject.checkRequiredContexts({
          requiredContexts: [...EXPECTED, 'Obsolete check'],
          workflowJobNames: EXPECTED,
        })
      ).toEqual({
        verdict: 'drift',
        missing: [],
        unproduced: ['Obsolete check'],
        expected: EXPECTED,
      });
    });

    it('accepts extra required contexts when they have producers', () => {
      expect(
        subject.checkRequiredContexts({
          requiredContexts: [...EXPECTED, 'Extra check'],
          workflowJobNames: [...EXPECTED, 'Extra check'],
        }).verdict
      ).toBe('ok');
    });

    it('reports an empty job list as drift', () => {
      expect(
        subject.checkRequiredContexts({ requiredContexts: EXPECTED, workflowJobNames: [] })
      ).toEqual({ verdict: 'drift', missing: [], unproduced: EXPECTED, expected: EXPECTED });
    });

    it('reports empty branch protection as drift', () => {
      expect(
        subject.checkRequiredContexts({ requiredContexts: [], workflowJobNames: EXPECTED })
      ).toEqual({ verdict: 'drift', missing: EXPECTED, unproduced: [], expected: EXPECTED });
    });

    it('reports both empty collections as drift', () => {
      expect(
        subject.checkRequiredContexts({ requiredContexts: [], workflowJobNames: [] }).verdict
      ).toBe('drift');
    });

    it('keeps only the protection half unmeasured when all producers exist', () => {
      expect(
        subject.checkRequiredContexts({
          requiredContexts: 'unmeasured',
          workflowJobNames: EXPECTED,
        })
      ).toEqual({ verdict: 'unmeasured', missing: [], unproduced: [], expected: EXPECTED });
    });

    it.each([
      { workflowJobNames: [] },
      { workflowJobNames: ['CI Success'] },
      { workflowJobNames: ['Governor-path ratification gate'] },
    ])(
      'detects missing expected producers offline with inventory $workflowJobNames',
      ({ workflowJobNames }) => {
        expect(
          subject.checkRequiredContexts({
            requiredContexts: 'unmeasured',
            workflowJobNames,
          })
        ).toEqual({
          verdict: 'drift',
          missing: [],
          unproduced: EXPECTED.filter((name) => !workflowJobNames.includes(name)),
          expected: EXPECTED,
        });
      }
    );
  });

  describe('loadWorkflowJobs', () => {
    it('reads every workflow job with its file, ID and status context (name, else ID)', () => {
      writeFileSync(
        join(workflowDirectory, 'first.yml'),
        'jobs:\n  gate:\n    name: CI Success\n  unnamed:\n    runs-on: ubuntu-latest\n'
      );
      writeFileSync(
        join(workflowDirectory, 'second.yml'),
        'jobs:\n  governor:\n    name: Governor-path ratification gate\n'
      );
      writeFileSync(join(workflowDirectory, 'ignored.txt'), 'not yaml');
      // GitHub reads `.yaml` too: a twin hidden behind the other extension is still inventoried.
      writeFileSync(
        join(workflowDirectory, 'third.yaml'),
        'jobs:\n  twin:\n    name: CI Success\n'
      );
      expect(subject.loadWorkflowJobs(workflowDirectory)).toEqual({
        jobs: [
          { workflow: 'first.yml', id: 'gate', context: 'CI Success' },
          { workflow: 'first.yml', id: 'unnamed', context: 'unnamed' },
          { workflow: 'second.yml', id: 'governor', context: 'Governor-path ratification gate' },
          { workflow: 'third.yaml', id: 'twin', context: 'CI Success' },
        ],
        unparseable: [],
      });
    });

    it('returns no producers for an empty directory', () => {
      expect(subject.loadWorkflowJobs(workflowDirectory)).toEqual({ jobs: [], unparseable: [] });
    });

    it('names a malformed workflow instead of collapsing the whole inventory to unmeasured (#6401 panel)', () => {
      writeFileSync(join(workflowDirectory, 'broken.yml'), 'jobs: [');
      writeFileSync(join(workflowDirectory, 'ok.yml'), 'jobs:\n  gate:\n    name: CI Success\n');
      expect(subject.loadWorkflowJobs(workflowDirectory)).toEqual({
        jobs: [{ workflow: 'ok.yml', id: 'gate', context: 'CI Success' }],
        unparseable: ['broken.yml'],
      });
    });

    it('a workflow whose job name is not a string is unparseable, not silently skipped', () => {
      writeFileSync(join(workflowDirectory, 'broken.yml'), 'jobs:\n  gate:\n    name: 42\n');
      expect(subject.loadWorkflowJobs(workflowDirectory).unparseable).toEqual(['broken.yml']);
    });

    it('only an unreadable DIRECTORY throws (the caller maps that to unmeasured)', () => {
      expect(() => subject.loadWorkflowJobs(join(workflowDirectory, 'missing'))).toThrow();
    });

    it('finds both expected producers in the REAL repository workflows without an API call', () => {
      const names = subject.loadWorkflowJobs(REAL_WORKFLOWS).jobs.map((job) => job.context);
      expect(names).toEqual(expect.arrayContaining(EXPECTED));
      expect(execFileSync).not.toHaveBeenCalled();
    });
  });

  describe('loadRequiredContexts', () => {
    it('reads contexts through gh with separate arguments', () => {
      vi.mocked(execFileSync).mockReturnValue(JSON.stringify({ contexts: EXPECTED }));
      expect(subject.loadRequiredContexts()).toEqual(EXPECTED);
      expect(execFileSync).toHaveBeenCalledWith(
        'gh',
        [
          'api',
          'repos/nexus-substrate/nexus-agents/branches/main/protection/required_status_checks',
        ],
        expect.objectContaining({ encoding: 'utf-8', timeout: expect.any(Number) })
      );
    });

    it('preserves a measured empty contexts array', () => {
      vi.mocked(execFileSync).mockReturnValue('{"contexts":[]}');
      expect(subject.loadRequiredContexts()).toEqual([]);
    });

    it('reports failed API access as unmeasured', () => {
      vi.mocked(execFileSync).mockImplementation(() => {
        throw new Error('HTTP 403');
      });
      expect(subject.loadRequiredContexts()).toBe('unmeasured');
    });

    it.each(['not json', '{}', '{"contexts":null}', '{"contexts":[42]}'])(
      'reports invalid API data %s as unmeasured',
      (response) => {
        vi.mocked(execFileSync).mockReturnValue(response);
        expect(subject.loadRequiredContexts()).toBe('unmeasured');
      }
    );
  });
});
