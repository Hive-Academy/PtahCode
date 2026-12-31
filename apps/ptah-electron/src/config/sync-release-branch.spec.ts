import { spawnSync } from 'child_process';
import {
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
  env?: Record<string, string>;
  run?: string;
}
interface Workflow {
  on: { workflow_dispatch: { inputs: Record<string, { options?: string[] }> } };
  permissions: Record<string, string>;
  jobs: { sync: { permissions: Record<string, string>; steps: Step[] } };
}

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
    const prepareIf = (
      parseYaml(read('publish-electron.yml')) as {
        jobs: { prepare: { if: string } };
      }
    ).jobs.prepare.if;
    const runsFor = (message: string, event = 'push'): boolean => {
      const js = prepareIf
        .replace(/\s+/g, ' ')
        .replace(/(?<![=!])==/g, '===')
        .replace(/github\.event\.head_commit\.message/g, 'message')
        .replace(/github\.event_name/g, 'eventName');
      const contains = (a: string, b: string) =>
        a.toLowerCase().includes(b.toLowerCase());
      const startsWith = (a: string, b: string) =>
        a.toLowerCase().startsWith(b.toLowerCase());
      return new Function(
        'message',
        'eventName',
        'contains',
        'startsWith',
        `return (${js});`,
      )(message, event, contains, startsWith) as boolean;
    };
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
  });
});

describe('sync-release-branch workflow: closing superseded pull requests', () => {
  // A stub `gh` lists three same-repo PRs and one fork PR, and records closes.
  const run = (failFor = ''): { status: number | null; closed: string[] } => {
    const dir = mkdtempSync(join(tmpdir(), 'sync-close-spec-'));
    try {
      const bin = join(dir, 'bin');
      mkdirSync(bin);
      const log = join(dir, 'closed.txt');
      writeFileSync(log, '');
      const list = JSON.stringify([
        {
          number: 11,
          headRefName: 'sync/release-electron-100-1',
          isCrossRepository: false,
        },
        {
          number: 12,
          headRefName: 'sync/release-electron-my-hand-fix',
          isCrossRepository: false,
        },
        {
          number: 13,
          headRefName: 'sync/release-electron-200-1',
          isCrossRepository: false,
        },
        {
          number: 14,
          headRefName: 'sync/release-electron-300-1',
          isCrossRepository: true,
        },
      ]);
      writeFileSync(
        join(bin, 'gh'),
        `#!/bin/bash
if [ "$1 $2" = "pr list" ]; then echo '${list}'; exit 0; fi
if [ "$1 $2" = "pr close" ]; then
  echo "$3" >> "${log}"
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
          CURRENT: 'sync/release-electron-200-1',
          RUN_URL: 'https://example.invalid/run',
        },
      });
      return {
        status: result.status,
        closed: readFileSync(log, 'utf8').split('\n').filter(Boolean),
      };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('closes only generated sync branches of this repository, not the current one', () => {
    expect(run()).toEqual({ status: 0, closed: ['11'] });
  });

  it('fails the run when a close fails, so no second PR is opened', () => {
    expect(run('11').status).not.toBe(0);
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
    writeFileSync(
      file,
      readFileSync(file, 'utf8')
        .split('resync release/electron')
        .join('resync'),
    );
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
    writeFileSync(
      file,
      readFileSync(file, 'utf8').replace(
        '!contains(github.event.head_commit.message',
        'contains(github.event.head_commit.message',
      ),
    );
    git(clone, 'add', '.github');
    git(clone, 'commit', '-m', 'lose the negation');
    git(clone, 'push', 'origin', 'main');

    const run = runSync();

    expect(run.status).not.toBe(0);
    expect(run.stdout).toContain('Nothing was pushed or opened');
    expect(originHas('refs/heads/sync/release-electron-1-1')).toBe(false);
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
