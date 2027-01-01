import { spawnSync } from 'child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { parse as parseYaml } from 'yaml';

/**
 * `sync-release-branch.yml` only opens a pull request. It never merges one,
 * never pushes to a release branch, and never reads a repository secret.
 *
 * The sync step runs here against throwaway git repositories (a bare origin
 * and a clone), so the proposed commit and the refs that move are checked on
 * real git, not on the YAML text alone.
 */
const WORKFLOWS = resolve(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '.github',
  'workflows',
);
const read = (name: string): string =>
  readFileSync(join(WORKFLOWS, name), 'utf8');

interface Step {
  name?: string;
  id?: string;
  if?: string;
  'continue-on-error'?: boolean;
  uses?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  run?: string;
}
interface Workflow {
  on: { workflow_dispatch: { inputs: Record<string, { options?: string[] }> } };
  permissions: Record<string, string>;
  jobs: { sync: { permissions: Record<string, string>; steps: Step[] } };
}

interface PublishJob {
  'timeout-minutes'?: number;
  needs?: string | string[];
  if?: string;
  permissions?: Record<string, string>;
  outputs?: Record<string, string>;
  steps?: Step[];
}
interface PublishWorkflow {
  concurrency: { group: string };
  jobs: Record<string, PublishJob>;
}
const PUBLISH_RAW = read('publish-electron.yml');
const PUBLISH = parseYaml(PUBLISH_RAW) as PublishWorkflow;

/** A GitHub expression for the few functions and contexts used by `if` here. */
const evaluate = (
  expression: string,
  ctx: { message: string; event: string },
): boolean => {
  const js = expression
    .replace(/\s+/g, ' ')
    .replace(/(?<![=!])==/g, '===')
    .replace(/github\.event\.head_commit\.message/g, 'message')
    .replace(/github\.event_name/g, 'eventName');
  const startsWith = (a: string, b: string) =>
    a.toLowerCase().startsWith(b.toLowerCase());
  return new Function('message', 'eventName', 'startsWith', `return (${js});`)(
    ctx.message,
    ctx.event,
    startsWith,
  ) as boolean;
};

const RAW = read('sync-release-branch.yml');
const WORKFLOW = parseYaml(RAW) as Workflow;
const STEPS = WORKFLOW.jobs.sync.steps;
const step = (id: string): Step => {
  const found = STEPS.find((s) => s.id === id);
  if (!found) throw new Error(`Step not found: ${id}`);
  return found;
};
/** The shell text of every step, without comments, for forbidden-command checks. */
const SHELL = STEPS.map((s) => s.run ?? '')
  .join('\n')
  .split('\n')
  .filter((line) => !line.trim().startsWith('#'))
  .join('\n');

describe('sync-release-branch workflow: what it may do', () => {
  it('starts only by hand, for the three release branches', () => {
    expect(Object.keys((parseYaml(RAW) as { on: object }).on)).toEqual([
      'workflow_dispatch',
    ]);
    expect(WORKFLOW.on.workflow_dispatch.inputs['target'].options).toEqual([
      'landing',
      'docs',
      'electron',
    ]);
    // The old inputs that merged and published are gone.
    expect(WORKFLOW.on.workflow_dispatch.inputs['trigger_pipeline']).toBe(
      undefined,
    );
  });

  it('never merges, dispatches a workflow, force pushes or pushes to release/*', () => {
    expect(SHELL).not.toMatch(/gh pr merge|--auto\b|--admin|gh workflow run/);
    expect(SHELL).not.toMatch(/--force|git push\s+(-f|\+)/);
    const pushes = SHELL.split('\n')
      .map((l) => l.trim())
      .filter((l) => /\bgit push\b/.test(l));
    expect(pushes).toEqual([
      'if ! git push origin "$SYNC_SHA:refs/heads/$SYNC_BRANCH"; then',
    ]);
  });

  it('reads no repository secret except the default token, with least permissions', () => {
    const code = RAW.split('\n')
      .filter((line) => !line.trim().startsWith('#'))
      .join('\n');
    expect(code).not.toContain('RELEASE_TOKEN');
    const secrets = code.match(/secrets\.[A-Z_]+/g) ?? [];
    expect([...new Set(secrets)]).toEqual(['secrets.GITHUB_TOKEN']);
    expect(WORKFLOW.permissions).toEqual({ contents: 'read' });
    expect(WORKFLOW.jobs.sync.permissions).toEqual({
      contents: 'write',
      'pull-requests': 'write',
    });
  });

  it('keeps the wiring: step order, no credentials in the checkout, no bump input', () => {
    expect(STEPS.map((x) => x.id).filter(Boolean)).toEqual([
      'sync',
      'verify',
      'pr',
      'close',
    ]);
    // The PR is created before older ones are closed.
    expect(STEPS.findIndex((x) => x.id === 'pr')).toBeLessThan(
      STEPS.findIndex((x) => x.id === 'close'),
    );
    const checkout = STEPS.find((x) =>
      /^actions\/checkout@/.test(x.uses ?? ''),
    );
    expect(checkout?.with?.['persist-credentials']).toBe(false);
    expect(Object.keys(WORKFLOW.on.workflow_dispatch.inputs).sort()).toEqual([
      'discard_release_only_changes',
      'target',
    ]);
    // Every step that calls gh uses the default token only.
    for (const id of ['pr', 'close']) {
      expect(step(id).env?.['GH_TOKEN']).toBe('${{ secrets.GITHUB_TOKEN }}');
    }
    // The values that decide which branch and which tree are proposed.
    expect(step('sync').env?.['SYNC_BRANCH']).toBe(
      'sync/release-${{ inputs.target }}-${{ github.run_id }}-${{ github.run_attempt }}',
    );
    expect(step('sync').env?.['DISCARD_RELEASE_ONLY_CHANGES']).toBe(
      '${{ inputs.discard_release_only_changes }}',
    );
    expect(step('pr').env?.['DISCARD']).toBe(
      '${{ inputs.discard_release_only_changes }}',
    );
    expect(step('pr').env?.['SYNC_BRANCH']).toBe(
      '${{ steps.sync.outputs.sync_branch }}',
    );
    expect(step('close').env?.['CURRENT']).toBe(
      '${{ steps.sync.outputs.sync_branch }}',
    );
    // No step is switched off or allowed to fail.
    for (const x of STEPS) {
      expect(x.if ?? '').not.toMatch(/^\s*(false|0)\s*$/);
      expect(x['continue-on-error']).toBeUndefined();
    }
  });

  it('names the PR like a release commit and says what merging starts', () => {
    const open = step('pr');
    expect(open.run).toContain('SUBJECT="chore(release): resync');
    expect(open.run).toContain('What merging this pull request starts');
    const report = STEPS.find((s) => s.name === 'Report the open pull request');
    expect(report?.run).toContain('gate ends that push without publishing');
    expect(report?.run).toContain('deploys on every push');
  });

  it('matches the push triggers that make that text true', () => {
    expect(PUBLISH_RAW).toMatch(/push:\s+branches:\s+- 'release\/electron'/);
    expect(read('deploy-docs.yml')).toMatch(
      /push:\s+branches:\s+- release\/docs/,
    );
    expect(read('deploy-landing.yml')).toMatch(
      /push:\s+branches:\s+- release\/landing/,
    );
  });
});

describe('publish-electron gate: a merged sync pull request publishes nothing', () => {
  const SHA = '0123456789abcdef0123456789abcdef01234567';
  const REPO = 'Hive-Academy/PtahCode';
  const GATE = PUBLISH.jobs['gate'];
  const lookup = GATE.steps?.[0] as Step;

  interface Pull {
    number?: number;
    merged?: boolean;
    sha?: string;
    repo?: string;
    head?: string | null;
    base?: string;
    title?: string;
  }
  const page = (pulls: Pull[]) =>
    JSON.stringify(
      pulls.map((p) => ({
        number: p.number ?? 77,
        title: p.title ?? 'x',
        merged_at: p.merged === false ? null : '2026-01-01T00:00:00Z',
        merge_commit_sha: p.sha ?? SHA,
        head: {
          ref: p.head === null ? null : (p.head ?? 'feat/something'),
          repo: { full_name: p.repo ?? REPO },
        },
        base: { ref: p.base ?? 'release/electron' },
      })),
    );

  /**
   * Runs the real lookup step. `gh` is a stub that answers each call from the
   * list of responses (the last one repeats); `error` makes a call fail.
   */
  const run = (
    responses: Array<Pull[] | { pages: Pull[][] } | 'error'>,
    event = 'push',
    attempts = '3',
    manual: { ref?: string; dryRun?: string } = {},
  ) => {
    const dir = mkdtempSync(join(tmpdir(), 'publish-gate-spec-'));
    try {
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      responses.forEach((r, n) =>
        writeFileSync(
          join(dir, `resp-${n}`),
          r === 'error'
            ? 'ERROR'
            : Array.isArray(r)
              ? page(r)
              : r.pages.map(page).join('\n'),
        ),
      );
      writeFileSync(join(dir, 'calls'), '0');
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/bash
[ "$1" = "api" ] || { echo "unexpected gh call: $*" >&2; exit 2; }
echo "$*" >> "${dir}/urls"
N=$(cat "${dir}/calls"); echo $((N + 1)) > "${dir}/calls"
LAST=$(( ${responses.length} - 1 ))
I=$(( N > LAST ? LAST : N ))
[ "$(cat "${dir}/resp-$I")" = "ERROR" ] && exit 1
# Like gh: without --paginate only the first page comes back.
case "$*" in
  *--paginate*) cat "${dir}/resp-$I" ;;
  *) head -n 1 "${dir}/resp-$I" ;;
esac
`,
        { mode: 0o755 },
      );
      const out = join(dir, 'out.txt');
      const summary = join(dir, 'summary.md');
      writeFileSync(out, '');
      writeFileSync(summary, '');
      const result = spawnSync('bash', ['-c', lookup.run as string], {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env['PATH']}`,
          HOME: dir,
          GH_TOKEN: 'unused',
          EVENT_NAME: event,
          REPO,
          SHA,
          REF: manual.ref ?? 'refs/heads/release/electron',
          DRY_RUN: manual.dryRun ?? '',
          RELEASE_REF: lookup.env?.['RELEASE_REF'] ?? '',
          SYNC_HEAD_PATTERN: lookup.env?.['SYNC_HEAD_PATTERN'] ?? '',
          BASE_BRANCH: lookup.env?.['BASE_BRANCH'] ?? '',
          LOOKUP_ATTEMPTS: attempts,
          LOOKUP_SLEEP_SECONDS: '0',
          GITHUB_OUTPUT: out,
          GITHUB_STEP_SUMMARY: summary,
        },
      });
      return {
        status: result.status,
        out: result.stdout + result.stderr,
        output: readFileSync(out, 'utf8'),
        summary: readFileSync(summary, 'utf8'),
        calls: Number(readFileSync(join(dir, 'calls'), 'utf8')),
        url: existsSync(join(dir, 'urls'))
          ? readFileSync(join(dir, 'urls'), 'utf8')
          : '',
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const SYNC = { head: 'sync/release-electron-123-1' };

  it('ends without publishing for the merge of a sync pull request', () => {
    const result = run([[SYNC]]);
    expect(result.status).toBe(0);
    expect(result.output).toContain('proceed=false');
    expect(result.summary).toContain('Nothing was published');
    expect(result.url).toContain(`commits/${SHA}/pulls`);
    // All pages are read, and each page is as large as the API allows.
    expect(result.url).toContain('--paginate');
    expect(result.url).toContain('per_page=100');
  });

  it('reads every page: a sync PR on the second page is found, an ordinary one counts too', () => {
    const second = run([
      { pages: [[{ head: 'feat/a', sha: 'f'.repeat(40) }], [SYNC]] },
    ]);
    expect(second.status).toBe(0);
    expect(second.output).toContain('proceed=false');
    // Two matching pull requests on two pages fail the gate.
    const both = run([{ pages: [[{ head: 'feat/a' }], [SYNC]] }]);
    expect(both.status).not.toBe(0);
    expect(both.out).toContain('expected exactly one');
  });

  it('does not read the commit message, so an edited title or body changes nothing', () => {
    expect(JSON.stringify(GATE.steps)).not.toMatch(
      /head_commit|\.title|\.body/,
    );
    // Whatever the pull request is called, the head of the pull request decides.
    const result = run([[{ ...SYNC, title: 'a release: publish 3.0.0' }]]);
    expect(result.output).toContain('proceed=false');
  });

  it('lets an ordinary release pull request publish', () => {
    const result = run([[{ head: 'feat/something' }]]);
    expect(result.status).toBe(0);
    expect(result.output).toContain('proceed=true');
  });

  it('lets a pull request from a fork with a sync name publish (not trusted as a sync PR)', () => {
    const result = run([[{ ...SYNC, repo: 'someone/fork' }]]);
    expect(result.output).toContain('proceed=true');
  });

  it('treats another name form, another base and another target as ordinary', () => {
    expect(run([[{ head: 'sync/release-electron-my-fix' }]]).output).toContain(
      'proceed=true',
    );
    expect(run([[{ head: 'sync/release-docs-123-1' }]]).output).toContain(
      'proceed=true',
    );
    expect(run([[{ ...SYNC, base: 'main' }]]).output).toContain('proceed=true');
  });

  it('asks five times, then stops with an error, when no pull request is ever found', () => {
    expect(lookup.env?.['LOOKUP_ATTEMPTS']).toBe('5');
    const result = run([[]], 'push', lookup.env?.['LOOKUP_ATTEMPTS']);
    expect(result.status).not.toBe(0);
    expect(result.calls).toBe(5);
    expect(result.out).toContain(
      'Nothing was published. Start Publish Electron by hand on the branch release/electron if this push is a release.',
    );
    expect(result.output).not.toContain('proceed');
  });

  it('stops with an error when several pull requests match', () => {
    const result = run([[{ number: 1 }, { number: 2, head: 'x' }]]);
    expect(result.status).not.toBe(0);
    expect(result.out).toContain('expected exactly one');
    expect(result.output).not.toContain('proceed=true');
  });

  it('stops with an error when the lookup fails, and never publishes on it', () => {
    const result = run(['error']);
    expect(result.status).not.toBe(0);
    expect(result.out).toContain('Could not look up');
    expect(result.output).not.toContain('proceed');
  });

  it('ignores a pull request that was not merged or merged another commit', () => {
    expect(run([[{ merged: false }]]).status).not.toBe(0);
    expect(run([[{ sha: 'f'.repeat(40) }]]).status).not.toBe(0);
  });

  it('retries a short moment: a later answer is used', () => {
    const later = run([[], [SYNC]], 'push', '5');
    expect(later.status).toBe(0);
    expect(later.output).toContain('proceed=false');
    expect(later.calls).toBe(2);
    // Empty at first, then an ordinary release pull request: publishing goes on.
    const main = run([[], [], [{ head: 'main' }]], 'push', '5');
    expect(main.status).toBe(0);
    expect(main.output).toContain('proceed=true');
    expect(main.calls).toBe(3);
  });

  it('goes on at once for an ordinary release pull request, with one call', () => {
    const result = run([[{ head: 'main' }]], 'push', '5');
    expect(result.output).toContain('proceed=true');
    expect(result.calls).toBe(1);
  });

  it('retries after an API error, then uses the answer', () => {
    const result = run(['error', [{ head: 'main' }]], 'push', '5');
    expect(result.status).toBe(0);
    expect(result.output).toContain('proceed=true');
    expect(result.calls).toBe(2);
  });

  it('does not look anything up for a manual start or the weekly schedule', () => {
    for (const event of ['workflow_dispatch', 'schedule']) {
      const result = run(['error'], event);
      expect(result.status).toBe(0);
      expect(result.output).toContain('proceed=true');
      expect(result.calls).toBe(0);
    }
  });

  it('stops a manual release from any ref but release/electron, with a clear message', () => {
    for (const ref of [
      'refs/heads/main',
      'refs/heads/release/docs',
      'refs/tags/v1',
    ]) {
      const result = run(['error'], 'workflow_dispatch', '3', {
        ref,
        dryRun: 'false',
      });
      expect(result.status).not.toBe(0);
      expect(result.output).not.toContain('proceed');
      expect(result.out).toContain(`this run is on '${ref}'`);
      expect(result.out).toContain('--ref release/electron');
      expect(result.summary).toContain('Nothing was published');
      expect(result.calls).toBe(0);
    }
    // An empty dry-run input (an older client) counts as a release, not a dry run.
    const blank = run(['error'], 'workflow_dispatch', '3', {
      ref: 'refs/heads/main',
      dryRun: '',
    });
    expect(blank.status).not.toBe(0);
  });

  it('lets a manual release on release/electron and a dry run on any ref go on', () => {
    const release = run(['error'], 'workflow_dispatch', '3', {
      ref: 'refs/heads/release/electron',
      dryRun: 'false',
    });
    expect(release.status).toBe(0);
    expect(release.output).toContain('proceed=true');
    const dry = run(['error'], 'workflow_dispatch', '3', {
      ref: 'refs/heads/main',
      dryRun: 'true',
    });
    expect(dry.status).toBe(0);
    expect(dry.output).toContain('proceed=true');
    // The weekly schedule runs on main and never publishes.
    const weekly = run(['error'], 'schedule', '3', { ref: 'refs/heads/main' });
    expect(weekly.status).toBe(0);
    expect(weekly.output).toContain('proceed=true');
  });

  it('takes its inputs from the event: the exact expressions', () => {
    expect(lookup.env?.['REF']).toBe('${{ github.ref }}');
    expect(lookup.env?.['DRY_RUN']).toBe('${{ github.event.inputs.dry-run }}');
    expect(lookup.env?.['RELEASE_REF']).toBe('refs/heads/release/electron');
    expect(lookup.env?.['RELEASE_REF']).toBe(
      `refs/heads/${lookup.env?.['BASE_BRANCH']}`,
    );
    expect(lookup.env?.['EVENT_NAME']).toBe('${{ github.event_name }}');
    expect(lookup.env?.['SHA']).toBe('${{ github.sha }}');
    expect(lookup.env?.['REPO']).toBe('${{ github.repository }}');
    expect(GATE.outputs?.['proceed']).toBe(
      '${{ steps.lookup.outputs.proceed }}',
    );
  });

  it('stops on an event it does not know, and on a jq error in the decision', () => {
    const odd = run([[SYNC]], 'pull_request');
    expect(odd.status).not.toBe(0);
    expect(odd.output).not.toContain('proceed');
    // A pull request without a head name makes the final jq test fail.
    const broken = run([[{ head: null }]]);
    expect(broken.status).not.toBe(0);
    expect(broken.output).not.toContain('proceed=true');
  });

  it('is read only: the token, the scopes and no checkout or secret', () => {
    expect(GATE.permissions).toEqual({
      contents: 'read',
      'pull-requests': 'read',
    });
    expect(GATE.steps).toHaveLength(1);
    expect(GATE['timeout-minutes']).toBe(5);
    expect(lookup.env?.['GH_TOKEN']).toBe('${{ github.token }}');
    expect(JSON.stringify(GATE)).not.toContain('secrets.');
  });

  it('uses the branch form that the sync workflow generates', () => {
    const pattern = new RegExp(lookup.env?.['SYNC_HEAD_PATTERN'] ?? '(');
    const generated = (step('sync').env?.['SYNC_BRANCH'] as string)
      .replace('${{ inputs.target }}', 'electron')
      .replace('${{ github.run_id }}', '52997680921')
      .replace('${{ github.run_attempt }}', '2');
    expect(generated).toBe('sync/release-electron-52997680921-2');
    expect(pattern.test(generated)).toBe(true);
    expect(pattern.test(generated.replace('electron', 'docs'))).toBe(false);
    expect(lookup.env?.['BASE_BRANCH']).toBe('release/electron');
  });

  describe('every later job depends on the decision', () => {
    const needsOf = (name: string): string[] => {
      const n = PUBLISH.jobs[name].needs ?? [];
      return Array.isArray(n) ? n : [n];
    };
    const reaches = (
      name: string,
      target: string,
      seen = new Set<string>(),
    ): boolean => {
      if (seen.has(name)) return false;
      seen.add(name);
      return needsOf(name).some(
        (d) => d === target || reaches(d, target, seen),
      );
    };

    it('lists the jobs, and every job except the gate needs it, directly or not', () => {
      expect(Object.keys(PUBLISH.jobs)).toEqual([
        'gate',
        'prepare',
        'build',
        'release',
        'store',
      ]);
      for (const name of Object.keys(PUBLISH.jobs).filter(
        (n) => n !== 'gate',
      )) {
        expect(reaches(name, 'gate')).toBe(true);
      }
      expect(needsOf('prepare')).toEqual(['gate']);
      expect(PUBLISH.jobs['prepare'].if).toBe(
        "needs.gate.outputs.proceed == 'true'",
      );
    });

    it('lets no job run when its needed job was skipped or failed', () => {
      for (const job of Object.values(PUBLISH.jobs)) {
        expect(job.if ?? '').not.toMatch(
          /always\(\)|cancelled\(\)|failure\(\)|success\(\)/,
        );
      }
      expect(PUBLISH.jobs['build'].if).toBeUndefined();
      for (const name of ['build', 'release', 'store']) {
        expect(needsOf(name)).toContain('prepare');
      }
    });
  });

  it('skips the version-bump commit, a manual start and the schedule as before', () => {
    const gateIf = GATE.if as string;
    // The condition that `prepare` had on main, word for word.
    expect(gateIf.replace(/\s+/g, ' ').trim()).toBe(
      "github.event_name == 'workflow_dispatch' || github.event_name == 'schedule' || !startsWith(github.event.head_commit.message, 'chore(release):')",
    );
    const runs = (message: string, event = 'push') =>
      evaluate(gateIf, { message, event });
    expect(runs('chore(release): bump version to 2.3.0')).toBe(false);
    expect(runs('Merge pull request #2 from x/y\n\nrelease: publish')).toBe(
      true,
    );
    expect(runs('chore(release): bump', 'workflow_dispatch')).toBe(true);
    expect(runs('', 'schedule')).toBe(true);
  });

  it('does not decide by commit message text any more', () => {
    expect(PUBLISH_RAW).not.toContain('resync release/electron');
  });

  it('keeps the concurrency group of main and says the known limit', () => {
    expect(PUBLISH.concurrency.group).toBe(
      "publish-electron-${{ (github.event_name == 'schedule' || github.event.inputs.dry-run == 'true') && 'dry-run' || 'publish' }}",
    );
    expect(PUBLISH_RAW).toContain('KNOWN LIMIT');
  });
});

describe('sync-release-branch workflow: opening the pull request', () => {
  const run = (nodeBody = '') => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-pr-spec-'));
    try {
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      const calls = join(dir, 'calls.txt');
      writeFileSync(calls, '');
      // Strict stub: only `gh pr create` is accepted, and the call is recorded.
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/bash
if [ "$1 $2" != "pr create" ]; then echo "unexpected gh call: $*" >&2; exit 2; fi
shift 2
BODY=""
while [ $# -gt 0 ]; do
  case "$1" in
    --base|--head|--title) echo "$1=$2" >> "${calls}"; shift 2 ;;
    --body-file) BODY="$2"; echo "body-names-gate=$(grep -c 'gate. job of Publish Electron' "$BODY")" >> "${calls}"; echo "body-names-ref=$(grep -cF -e '--ref release/electron' "$BODY")" >> "${calls}"; shift 2 ;;
    *) echo "unexpected arg: $1" >&2; exit 2 ;;
  esac
done
echo "https://github.com/Hive-Academy/PtahCode/pull/4242"
`,
        { mode: 0o755 },
      );
      const out = join(dir, 'out.txt');
      const summary = join(dir, 'summary.md');
      writeFileSync(out, '');
      writeFileSync(summary, '');
      const result = spawnSync(
        'bash',
        ['-c', (step('pr').run as string) + nodeBody],
        {
          encoding: 'utf8',
          env: {
            PATH: `${bin}:${process.env['PATH']}`,
            HOME: dir,
            GH_TOKEN: 'unused',
            TARGET: 'electron',
            BRANCH: 'release/electron',
            SYNC_BRANCH: 'sync/release-electron-9-1',
            MAIN_SHA: '0123456789abcdef0123456789abcdef01234567',
            DISCARD: 'false',
            RUN_URL: 'https://example.invalid/run',
            RUNNER_TEMP: dir,
            GITHUB_OUTPUT: out,
            GITHUB_STEP_SUMMARY: summary,
          },
        },
      );
      return {
        status: result.status,
        err: result.stderr,
        calls: readFileSync(calls, 'utf8').split('\n').filter(Boolean),
        outputs: readFileSync(out, 'utf8'),
        summary: readFileSync(summary, 'utf8'),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('creates exactly one pull request into the release branch with the sync title', () => {
    const result = run();
    expect(result.err).toBe('');
    expect(result.status).toBe(0);
    expect(result.calls).toEqual([
      '--base=release/electron',
      '--head=sync/release-electron-9-1',
      '--title=chore(release): resync release/electron with main @ 0123456789',
      'body-names-gate=1',
      'body-names-ref=1',
    ]);
    expect(result.outputs).toContain('number=4242');
    expect(result.summary).toContain(
      'Pull request #4242: https://github.com/Hive-Academy/PtahCode/pull/4242',
    );
  });
});

describe('sync-release-branch workflow: closing superseded pull requests', () => {
  interface Pull {
    number: number;
    ref: string;
    repo?: string;
    user?: string;
    base?: string;
  }
  const REPO = 'Hive-Academy/PtahCode';
  // A stub `gh` that answers the REST list and records closes.
  const run = (
    pulls: Pull[],
    failFor = '',
  ): {
    status: number | null;
    closed: string[];
    out: string;
    api: string;
    summary: string;
  } => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-close-spec-'));
    try {
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      const log = join(dir, 'closed.txt');
      writeFileSync(log, '');
      const list = JSON.stringify(
        pulls.map((p) => ({
          number: p.number,
          head: { ref: p.ref, repo: { full_name: p.repo ?? REPO } },
          base: { ref: p.base ?? 'release/electron' },
          user: { login: p.user ?? 'github-actions[bot]' },
        })),
      );
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/bash
if [ "$1" = "api" ]; then echo "$*" > "${log}.api"; echo '${list}'; exit 0; fi
if [ "$1 $2" = "pr close" ]; then
  echo "$3" >> "${log}"
  case "$*" in *"--delete-branch"*|*" -d"*) echo "a branch must not be deleted" >&2; exit 3 ;; esac
  [ "$3" = "${failFor}" ] && exit 1
  exit 0
fi
exit 2
`,
        { mode: 0o755 },
      );
      const summaryFile = join(dir, 'summary.md');
      writeFileSync(summaryFile, '');
      const result = spawnSync('bash', ['-c', step('close').run as string], {
        encoding: 'utf8',
        env: {
          PATH: `${bin}:${process.env['PATH']}`,
          HOME: dir,
          GH_TOKEN: 'unused',
          BRANCH: 'release/electron',
          TARGET: 'electron',
          REPO,
          CURRENT: 'sync/release-electron-200-1',
          RUN_URL: 'https://example.invalid/run',
          GITHUB_STEP_SUMMARY: summaryFile,
        },
      });
      return {
        summary: readFileSync(summaryFile, 'utf8'),
        status: result.status,
        closed: readFileSync(log, 'utf8').split('\n').filter(Boolean),
        out: result.stdout + result.stderr,
        api: existsSync(`${log}.api`) ? readFileSync(`${log}.api`, 'utf8') : '',
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const own = { number: 11, ref: 'sync/release-electron-100-1' };
  const current = { number: 13, ref: 'sync/release-electron-200-1' };

  it('closes only what the workflow opened: same repository, the Actions bot, the generated form, not the current branch', () => {
    const result = run([
      own,
      current,
      // Other names and other targets are not generated sync branches.
      { number: 12, ref: 'sync/release-electron-my-hand-fix', user: 'someone' },
      { number: 15, ref: 'sync/release-docs-100-1' },
      // A fork's branch is never touched.
      { number: 14, ref: 'sync/release-electron-300-1', repo: 'someone/fork' },
      // Another base branch is not this release branch.
      { number: 17, ref: 'sync/release-electron-400-1', base: 'main' },
    ]);
    expect(result).toMatchObject({ status: 0, closed: ['11'] });
    // The list is limited to open pull requests into the release branch.
    expect(result.api).toContain('--paginate');
    expect(result.api).toContain('state=open');
    expect(result.api).toContain('base=release/electron');
    // A close never deletes the branch; the branch is listed in the summary.
    expect(result.summary).toContain('sync/release-electron-100-1');
    expect(result.summary).toContain('#11');
  });

  it("stops without closing anything when a look-alike PR is not the bot's", () => {
    const result = run([
      own,
      { number: 16, ref: 'sync/release-electron-101-1', user: 'someone' },
    ]);
    expect(result.status).not.toBe(0);
    expect(result.closed).toEqual([]);
    expect(result.out).toContain('were not opened by this workflow');
  });

  it('fails the run when a close fails, names the number and reports it', () => {
    const result = run(
      [own, { number: 18, ref: 'sync/release-electron-102-1' }],
      '11',
    );
    expect(result.status).not.toBe(0);
    expect(result.out).toContain('#11');
    expect(result.out).toContain('already open');
    // The other superseded pull request is still closed.
    expect(result.closed).toEqual(['11', '18']);
    expect(result.summary).toContain('#11');
  });
});

describe('sync-release-branch workflow: the sync step on real git', () => {
  let dir: string;
  let origin: string;
  let clone: string;

  const git = (cwd: string, ...args: string[]): string => {
    const result = spawnSync('git', args, {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'],
        HOME: dir,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
        GIT_AUTHOR_NAME: 'spec',
        GIT_AUTHOR_EMAIL: 'spec@example.invalid',
        GIT_COMMITTER_NAME: 'spec',
        GIT_COMMITTER_EMAIL: 'spec@example.invalid',
      },
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
    }
    return result.stdout.trim();
  };
  const commit = (file: string, text: string, message: string): string => {
    writeFileSync(join(clone, file), text);
    git(clone, 'add', file);
    git(clone, 'commit', '-m', message);
    return git(clone, 'rev-parse', 'HEAD');
  };
  const originRef = (ref: string): string =>
    git(origin, 'rev-parse', '--verify', '--quiet', ref);
  const originHas = (ref: string): boolean => {
    const result = spawnSync('git', ['rev-parse', '--verify', '--quiet', ref], {
      cwd: origin,
      env: { PATH: process.env['PATH'], HOME: dir },
    });
    return result.status === 0;
  };

  /** Runs the sync step with the same env the workflow gives it. */
  const runSync = (discard = false) => {
    const out = join(dir, 'output.txt');
    const summary = join(dir, 'summary.md');
    writeFileSync(out, '');
    writeFileSync(summary, '');
    const temp = join(dir, 'runner-temp');
    mkdirSync(temp, { recursive: true });
    const result = spawnSync('bash', ['-c', step('sync').run as string], {
      cwd: clone,
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'],
        HOME: dir,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
        GIT_AUTHOR_NAME: 'spec',
        GIT_AUTHOR_EMAIL: 'spec@example.invalid',
        GIT_COMMITTER_NAME: 'spec',
        GIT_COMMITTER_EMAIL: 'spec@example.invalid',
        BRANCH: 'release/electron',
        SYNC_BRANCH: 'sync/release-electron-1-1',
        DISCARD_RELEASE_ONLY_CHANGES: String(discard),
        GITHUB_OUTPUT: out,
        GITHUB_STEP_SUMMARY: summary,
        RUNNER_TEMP: temp,
      },
    });
    const outputs: Record<string, string> = {};
    for (const line of readFileSync(out, 'utf8').split('\n')) {
      const eq = line.indexOf('=');
      if (eq > 0) outputs[line.slice(0, eq)] = line.slice(eq + 1);
    }
    return {
      status: result.status,
      outputs,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sync-release-spec-'));
    origin = join(dir, 'origin.git');
    clone = join(dir, 'clone');
    git(dir, 'init', '--bare', '-b', 'main', origin);
    git(dir, 'clone', origin, clone);
    git(clone, 'checkout', '-b', 'main');
    commit('a.txt', 'a\n', 'A');
    git(clone, 'push', 'origin', 'main');
    git(clone, 'push', 'origin', 'main:refs/heads/release/electron');
  });

  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('proposes main itself when the release branch is simply behind', () => {
    const main = commit('b.txt', 'b\n', 'B');
    git(clone, 'push', 'origin', 'main');
    const releaseBefore = originRef('refs/heads/release/electron');

    const run = runSync();

    expect(run.status).toBe(0);
    expect(run.outputs['sync_sha']).toBe(main);
    expect(originRef('refs/heads/sync/release-electron-1-1')).toBe(main);
    // The release branch moves only when the pull request merges.
    expect(originRef('refs/heads/release/electron')).toBe(releaseBefore);
  });

  it('stops when the release branch is already at main', () => {
    const run = runSync();
    expect(run.status).toBe(0);
    expect(run.outputs['nothing_to_do']).toBe('true');
    expect(originHas('refs/heads/sync/release-electron-1-1')).toBe(false);
  });

  it('stops when only the history differs and the tree is main', () => {
    // A release tip with main's tree but a commit of its own.
    const tree = git(clone, 'rev-parse', 'HEAD^{tree}');
    const own = git(
      clone,
      'commit-tree',
      tree,
      '-p',
      'HEAD',
      '-m',
      'release only',
    );
    git(clone, 'push', 'origin', `${own}:refs/heads/release/electron`);
    const run = runSync();
    expect(run.status).toBe(0);
    expect(run.outputs['nothing_to_do']).toBe('true');
    expect(originHas('refs/heads/sync/release-electron-1-1')).toBe(false);
  });

  it("builds a commit with main's tree on top of the release tip after a merge-back", () => {
    // The release tip is a merge-back commit with no content of its own; main moved on.
    const base = git(clone, 'rev-parse', 'HEAD');
    const tree = git(clone, 'rev-parse', 'HEAD^{tree}');
    const tip = git(clone, 'commit-tree', tree, '-p', base, '-m', 'merge back');
    git(clone, 'push', 'origin', `${tip}:refs/heads/release/electron`);
    const main = commit('b.txt', 'b\n', 'B');
    git(clone, 'push', 'origin', 'main');

    const run = runSync();

    expect(run.status).toBe(0);
    const synced = run.outputs['sync_sha'];
    expect(git(origin, 'rev-parse', `${synced}^{tree}`)).toBe(
      git(origin, 'rev-parse', `${main}^{tree}`),
    );
    expect(git(origin, 'rev-parse', `${synced}^1`)).toBe(tip);
    expect(git(origin, 'rev-parse', `${synced}^2`)).toBe(main);
    expect(originRef('refs/heads/release/electron')).toBe(tip);
  });

  it('fails closed, pushing nothing, when the release branch carries other content', () => {
    commit('hotfix.txt', 'only on release\n', 'hotfix');
    git(clone, 'push', 'origin', 'HEAD:refs/heads/release/electron');
    git(clone, 'reset', '--hard', 'HEAD~1');
    commit('b.txt', 'b\n', 'B');
    git(clone, 'push', 'origin', 'main');
    const releaseBefore = originRef('refs/heads/release/electron');

    const run = runSync();

    expect(run.status).not.toBe(0);
    expect(originHas('refs/heads/sync/release-electron-1-1')).toBe(false);
    expect(originRef('refs/heads/release/electron')).toBe(releaseBefore);
  });

  it("rebuilds to main's tree on request, still without touching the release branch", () => {
    commit('hotfix.txt', 'only on release\n', 'hotfix');
    git(clone, 'push', 'origin', 'HEAD:refs/heads/release/electron');
    git(clone, 'reset', '--hard', 'HEAD~1');
    const main = commit('b.txt', 'b\n', 'B');
    git(clone, 'push', 'origin', 'main');
    const releaseBefore = originRef('refs/heads/release/electron');

    const run = runSync(true);

    expect(run.status).toBe(0);
    const synced = run.outputs['sync_sha'];
    expect(git(origin, 'rev-parse', `${synced}^{tree}`)).toBe(
      git(origin, 'rev-parse', `${main}^{tree}`),
    );
    expect(git(origin, 'rev-parse', `${synced}^1`)).toBe(releaseBefore);
    expect(originRef('refs/heads/release/electron')).toBe(releaseBefore);
  });

  it('never overwrites an existing sync branch', () => {
    commit('b.txt', 'b\n', 'B');
    git(clone, 'push', 'origin', 'main');
    const existing = originRef('refs/heads/main');
    git(
      clone,
      'push',
      'origin',
      `${existing}~1:refs/heads/sync/release-electron-1-1`,
    );
    const before = originRef('refs/heads/sync/release-electron-1-1');

    const run = runSync();

    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain('already exists on the remote');
    expect(originRef('refs/heads/sync/release-electron-1-1')).toBe(before);
  });

  it('fails closed on a real conflict and pushes no sync branch', () => {
    // The release branch and main change the same line differently.
    writeFileSync(join(clone, 'a.txt'), 'release version\n');
    git(clone, 'commit', '-am', 'release edit');
    git(clone, 'push', 'origin', 'HEAD:refs/heads/release/electron');
    git(clone, 'reset', '--hard', 'HEAD~1');
    commit('a.txt', 'main version\n', 'main edit');
    git(clone, 'push', 'origin', 'main');
    const releaseBefore = originRef('refs/heads/release/electron');

    const run = runSync();

    expect(run.status).not.toBe(0);
    expect(originHas('refs/heads/sync/release-electron-1-1')).toBe(false);
    expect(originRef('refs/heads/release/electron')).toBe(releaseBefore);
  });
});
