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

/** The `if` of the `prepare` job of a publish-electron.yml file. */
const prepareCondition = (file: string): string =>
  (
    parseYaml(readFileSync(file, 'utf8')) as {
      jobs: { prepare: { if: string } };
    }
  ).jobs.prepare.if;
const SKIP =
  "!contains(github.event.head_commit.message, 'chore(release): resync release/electron')";

interface PublishWorkflow {
  concurrency: { group: string };
  jobs: {
    prepare: {
      if: string;
      permissions: Record<string, string>;
      steps: Step[];
    };
  };
}
const PUBLISH = parseYaml(read('publish-electron.yml')) as PublishWorkflow;

/**
 * Evaluates a GitHub expression for the few functions and contexts that the
 * publish workflow uses here. It is a test double, not GitHub.
 */
const evaluate = (
  expression: string,
  ctx: { message: string; event: string; dryRun?: string },
): unknown => {
  const js = expression
    .replace(/\s+/g, ' ')
    .replace(/(?<![=!])==/g, '===')
    .replace(/github\.event\.head_commit\.message/g, 'message')
    .replace(/github\.event\.inputs\.dry-run/g, 'dryRun')
    .replace(/github\.event_name/g, 'eventName');
  const contains = (a: string, b: string) =>
    a.toLowerCase().includes(b.toLowerCase());
  const startsWith = (a: string, b: string) =>
    a.toLowerCase().startsWith(b.toLowerCase());
  return new Function(
    'message',
    'eventName',
    'dryRun',
    'contains',
    'startsWith',
    `return (${js});`,
  )(ctx.message, ctx.event, ctx.dryRun ?? '', contains, startsWith);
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
  });

  it('names the PR like a release commit and says what merging starts', () => {
    const open = step('pr');
    expect(open.run).toContain('SUBJECT="chore(release): resync');
    expect(open.run).toContain('What merging this pull request starts');
    const report = STEPS.find((s) => s.name === 'Report the open pull request');
    expect(report?.run).toContain('does not start a publish run');
    expect(report?.run).toContain('deploys on every push');
  });

  it('matches the push triggers that make that text true', () => {
    expect(read('publish-electron.yml')).toMatch(
      /push:\s+branches:\s+- 'release\/electron'/,
    );
    expect(read('deploy-docs.yml')).toMatch(
      /push:\s+branches:\s+- release\/docs/,
    );
    expect(read('deploy-landing.yml')).toMatch(
      /push:\s+branches:\s+- release\/landing/,
    );
  });

  describe('merging the sync PR does not start a publish run', () => {
    // The `prepare` job of publish-electron.yml gates every other job. Evaluate
    // its `if` for the commit messages GitHub writes for a push to
    // release/electron (the repository default for a merge commit is
    // "Merge pull request #N from <head>" with the PR title as body).
    const prepareIf = PUBLISH.jobs.prepare.if;
    const runsFor = (message: string, event = 'push'): boolean =>
      evaluate(prepareIf, { message, event }) as boolean;
    const subject =
      'chore(release): resync release/electron with main @ 0123456789';

    it('skips the default merge message of a sync PR', () => {
      expect(
        runsFor(
          `Merge pull request #2300 from Hive-Academy/sync/release-electron-1-1\n\n${subject}`,
        ),
      ).toBe(false);
    });

    it('skips a hand-typed chore(release) title as before', () => {
      expect(runsFor('chore(release): publish Electron v2.2.0 (#2242)')).toBe(
        false,
      );
    });

    it('still runs for another merge, and for a manual start', () => {
      expect(
        runsFor(
          'Merge pull request #2080 from Hive-Academy/main\n\nrelease: publish Electron v2.1.5',
        ),
      ).toBe(true);
      expect(runsFor(subject, 'workflow_dispatch')).toBe(true);
    });

    it('still runs for a release merge whose body only mentions a resync', () => {
      expect(
        runsFor(
          'Merge pull request #2400 from Hive-Academy/main\n\nrelease: publish Electron v2.3.0 after a resync of the release branch',
        ),
      ).toBe(true);
      expect(
        runsFor(
          'Merge pull request #2401 from Hive-Academy/main\n\nrelease: publish Electron v2.3.1 (chore(release): resync release/docs was done before)',
        ),
      ).toBe(true);
    });

    it('uses the same title text as the sync workflow', () => {
      const created = /SUBJECT="([^"]+)"/.exec(step('pr').run ?? '');
      expect(created).not.toBeNull();
      const title = (created?.[1] ?? '')
        .replace('$BRANCH', 'release/electron')
        .replace(/ @ .*$/, '');
      expect(title).toBe('chore(release): resync release/electron with main');
      const literal =
        /contains\(github\.event\.head_commit\.message, '([^']+)'\)/.exec(
          prepareIf,
        );
      expect(literal?.[1]).toBeDefined();
      expect(title.startsWith(literal?.[1] ?? 'missing')).toBe(true);
      expect(literal?.[1]).toBe('chore(release): resync release/electron');
    });

    it('skips a release whose message only quotes the marker (fail safe: start it by hand)', () => {
      // A genuine release that quotes the title of a sync PR is skipped. This
      // is accepted: a skipped run publishes nothing, and the release is
      // started by hand.
      expect(
        runsFor(
          'Merge pull request #2402 from Hive-Academy/main\n\nrelease: publish v2.3.2, see chore(release): resync release/electron',
        ),
      ).toBe(false);
    });

    it('does not start a scheduled or manual run less than before', () => {
      expect(
        runsFor('chore(release): resync release/electron', 'schedule'),
      ).toBe(true);
    });
  });

  describe('a skipped push does not take the place of a release', () => {
    const group = (ctx: {
      message: string;
      event: string;
      dryRun?: string;
    }) => {
      const expr = /\$\{\{(.*)\}\}/s.exec(PUBLISH.concurrency.group)?.[1] ?? '';
      return evaluate(expr, ctx);
    };
    const subject =
      'chore(release): resync release/electron with main @ 0123456789';

    it('puts a skipped push in its own group', () => {
      expect(
        group({
          event: 'push',
          message: `Merge pull request #1 from Hive-Academy/sync/release-electron-1-1\n\n${subject}`,
        }),
      ).toBe('skipped');
      expect(
        group({ event: 'push', message: 'chore(release): bump to 2.3.0' }),
      ).toBe('skipped');
    });

    it('keeps the group of a real release, a dry run and a schedule', () => {
      expect(
        group({
          event: 'push',
          message: 'Merge pull request #2 from x/main\n\nrelease',
        }),
      ).toBe('publish');
      expect(
        group({ event: 'workflow_dispatch', message: '', dryRun: 'false' }),
      ).toBe('publish');
      expect(
        group({ event: 'workflow_dispatch', message: '', dryRun: 'true' }),
      ).toBe('dry-run');
      expect(group({ event: 'schedule', message: '' })).toBe('dry-run');
    });
  });

  describe('the second check for a merged sync pull request', () => {
    const SHA = '0123456789abcdef0123456789abcdef01234567';
    const REPO = 'Hive-Academy/PtahCode';
    const refuse = PUBLISH.jobs.prepare.steps[0];
    const pull = (
      ref: string,
      opts: { merged?: boolean; repo?: string } = {},
    ) => ({
      number: 77,
      merged_at: opts.merged === false ? null : '2026-01-01T00:00:00Z',
      head: { ref, repo: { full_name: opts.repo ?? REPO } },
    });
    // A stub `gh api` that runs the real --jq filter with jq on a fixture.
    const run = (pulls: unknown[], failLookup = false) => {
      const dir = mkdtempSync(join(tmpdir(), 'publish-refuse-spec-'));
      try {
        const bin = join(dir, 'bin');
        mkdirSync(bin);
        writeFileSync(join(dir, 'pulls.json'), JSON.stringify(pulls));
        writeFileSync(
          join(bin, 'gh'),
          `#!/bin/bash
[ "$1" = "api" ] || exit 2
${failLookup ? 'exit 1' : ''}
EXPR=""
while [ $# -gt 0 ]; do
  if [ "$1" = "--jq" ]; then shift; EXPR="$1"; fi
  shift
done
jq -r "$EXPR" "${join(dir, 'pulls.json')}"
`,
          { mode: 0o755 },
        );
        const result = spawnSync('bash', ['-c', refuse.run as string], {
          encoding: 'utf8',
          env: {
            PATH: `${bin}:${process.env['PATH']}`,
            HOME: dir,
            GH_TOKEN: 'unused',
            REPO,
            SHA,
          },
        });
        return { status: result.status, out: result.stdout + result.stderr };
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    };

    it('is the first step, only for push events, with read-only scopes', () => {
      expect(refuse.name).toBe('Refuse a merged sync pull request');
      expect(refuse.if).toBe("github.event_name == 'push'");
      expect(PUBLISH.jobs.prepare.permissions).toEqual({
        contents: 'read',
        'pull-requests': 'read',
      });
      expect(refuse.env?.['GH_TOKEN']).toBe('${{ github.token }}');
      expect(JSON.stringify(refuse)).not.toContain('RELEASE_TOKEN');
    });

    it('fails for the merge of a same-repository sync pull request', () => {
      const result = run([pull('sync/release-electron-123-1')]);
      expect(result.status).not.toBe(0);
      expect(result.out).toContain('Start Publish Electron by hand');
    });

    it('passes for an ordinary release pull request', () => {
      expect(run([pull('feat/something')]).status).toBe(0);
      expect(run([]).status).toBe(0);
    });

    it('passes for a fork branch, an unmerged pull request and another name form', () => {
      expect(
        run([pull('sync/release-electron-123-1', { repo: 'someone/fork' })])
          .status,
      ).toBe(0);
      expect(
        run([pull('sync/release-electron-123-1', { merged: false })]).status,
      ).toBe(0);
      expect(run([pull('sync/release-electron-my-fix')]).status).toBe(0);
    });

    it('fails closed when the lookup fails', () => {
      const result = run([], true);
      expect(result.status).not.toBe(0);
      expect(result.out).toContain('Could not look up');
    });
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
    --body-file) BODY="$2"; echo "body-has-marker=$(grep -c 'chore(release): resync release/electron' "$BODY")" >> "${calls}"; shift 2 ;;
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
      'body-has-marker=1',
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
  }
  const REPO = 'Hive-Academy/PtahCode';
  // A stub `gh` that answers the REST list and records closes.
  const run = (
    pulls: Pull[],
    failFor = '',
  ): { status: number | null; closed: string[]; out: string; api: string } => {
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
          user: { login: p.user ?? 'github-actions[bot]' },
        })),
      );
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/bash
if [ "$1" = "api" ]; then echo "$*" > "${log}.api"; echo '${list}'; exit 0; fi
if [ "$1 $2" = "pr close" ]; then
  echo "$3" >> "${log}"
  case "$*" in *"--delete-branch"*) ;; *) echo "close without --delete-branch" >&2; exit 3 ;; esac
  [ "$3" = "${failFor}" ] && exit 1
  exit 0
fi
exit 2
`,
        { mode: 0o755 },
      );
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
        },
      });
      return {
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
    ]);
    expect(result).toMatchObject({ status: 0, closed: ['11'] });
    // The list is limited to open pull requests into the release branch.
    expect(result.api).toContain('--paginate');
    expect(result.api).toContain('state=open');
    expect(result.api).toContain('base=release/electron');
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

  it('fails the run when a close fails', () => {
    expect(run([own], '11').status).not.toBe(0);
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
    mkdirSync(join(clone, '.github', 'workflows'), { recursive: true });
    writeFileSync(
      join(clone, '.github', 'workflows', 'publish-electron.yml'),
      read('publish-electron.yml'),
    );
    git(clone, 'add', '.github');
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

  it('pushes a proposed commit whose publish workflow has the skip text', () => {
    const main = commit('b.txt', 'b\n', 'B');
    git(clone, 'push', 'origin', 'main');
    const run = runSync();
    expect(run.status).toBe(0);
    expect(originRef('refs/heads/sync/release-electron-1-1')).toBe(main);
  });

  it('pushes nothing when the publish workflow in the proposed commit lacks the skip text', () => {
    // Main drops the skip condition, for example a rename of one side only.
    const file = join(clone, '.github', 'workflows', 'publish-electron.yml');
    const original = readFileSync(file, 'utf8');
    writeFileSync(
      file,
      original.split('resync release/electron').join('resync'),
    );
    expect(prepareCondition(file)).not.toContain('resync release/electron');
    expect(original).not.toBe(readFileSync(file, 'utf8'));
    git(clone, 'add', '.github');
    git(clone, 'commit', '-m', 'rename one side');
    git(clone, 'push', 'origin', 'main');

    const run = runSync();

    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain('Nothing was pushed or opened');
    expect(originHas('refs/heads/sync/release-electron-1-1')).toBe(false);
  });

  it('pushes nothing when the negation of the skip condition is lost', () => {
    const file = join(clone, '.github', 'workflows', 'publish-electron.yml');
    // The real condition has the skip text; the fixture must change exactly it.
    expect(prepareCondition(file)).toContain(SKIP);
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        "(!startsWith(github.event.head_commit.message, 'chore(release):') &&\n      !contains(",
        "(!startsWith(github.event.head_commit.message, 'chore(release):') &&\n      contains(",
      ),
    );
    expect(prepareCondition(file)).not.toContain(SKIP);
    git(clone, 'add', '.github');
    git(clone, 'commit', '-m', 'lose the negation');
    git(clone, 'push', 'origin', 'main');

    const run = runSync();

    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain('Nothing was pushed or opened');
    expect(originHas('refs/heads/sync/release-electron-1-1')).toBe(false);
  });

  it.each([
    [
      'a positive contains',
      "!contains(github.event.head_commit.message, 'chore(release): resync release/electron'))",
      "contains(github.event.head_commit.message, 'chore(release): resync release/electron'))",
    ],
    [
      'a longer literal',
      "      !contains(github.event.head_commit.message, 'chore(release): resync release/electron'))",
      "      !contains(github.event.head_commit.message, 'chore(release): resync release/electron with main'))",
    ],
    [
      'a commented-out condition',
      "      !contains(github.event.head_commit.message, 'chore(release): resync release/electron'))",
      "      # !contains(github.event.head_commit.message, 'chore(release): resync release/electron'))",
    ],
  ])('pushes nothing for %s', (_name, from, to) => {
    const file = join(clone, '.github', 'workflows', 'publish-electron.yml');
    const before = readFileSync(file, 'utf8');
    expect(before).toContain(from);
    const condition = prepareCondition(file);
    writeFileSync(file, before.replace(from, to));
    expect(readFileSync(file, 'utf8')).not.toBe(before);
    // The fixture must change the condition of the prepare job itself.
    expect(prepareCondition(file)).not.toBe(condition);
    git(clone, 'add', '.github');
    git(clone, 'commit', '-m', 'weaken the skip');
    git(clone, 'push', 'origin', 'main');

    const run = runSync();

    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain('Nothing was pushed or opened');
    expect(originHas('refs/heads/sync/release-electron-1-1')).toBe(false);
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
