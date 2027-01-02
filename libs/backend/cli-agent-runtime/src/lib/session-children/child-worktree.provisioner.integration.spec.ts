/**
 * ChildWorktreeProvisioner against a real git repository in a temp folder:
 * create + rollback must leave no worktree, no directory and no branch.
 */
import 'reflect-metadata';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import type { IOutputChannel } from '@ptah-extension/platform-core';
import {
  addManagedWorktree,
  execGit,
  removeManagedWorktree,
} from '@ptah-extension/vscode-core';
import { ChildWorktreeProvisioner } from './child-worktree.provisioner';

jest.mock('@ptah-extension/vscode-core', () => {
  const actual = jest.requireActual<
    typeof import('@ptah-extension/vscode-core')
  >('@ptah-extension/vscode-core');
  return { ...actual, execGit: jest.fn(actual.execGit) };
});

const realGit = jest.requireActual<
  typeof import('@ptah-extension/vscode-core')
>('@ptah-extension/vscode-core').execGit;

// Real git processes on a cold Windows runner are slow; the default 5 s
// jest timeout is what the pre-existing real-git specs trip over.
jest.setTimeout(120_000);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await execGit(args, cwd, { timeoutMs: 60_000 });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function disposeTemporaryTree(target: string): void {
  const entry = lstatSync(target);
  if (entry.isSymbolicLink()) {
    if (process.platform === 'win32') rmdirSync(target);
    else unlinkSync(target);
  } else if (entry.isDirectory()) {
    for (const name of readdirSync(target))
      disposeTemporaryTree(join(target, name));
    rmdirSync(target);
  } else {
    unlinkSync(target);
  }
}

describe('ChildWorktreeProvisioner (real git)', () => {
  let root: string;
  const output = { appendLine: jest.fn() } as unknown as IOutputChannel;
  const provisioner = new ChildWorktreeProvisioner(output, null);

  beforeAll(async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ptah-child-wt-')));
    await git(root, 'init', '--quiet');
    await git(root, 'config', 'user.email', 'test@example.invalid');
    await git(root, 'config', 'user.name', 'Test');
    await git(root, 'config', 'commit.gpgsign', 'false');
    writeFileSync(join(root, 'README.md'), '# temp\n');
    mkdirSync(join(root, 'node_modules', '.bin'), { recursive: true });
    writeFileSync(join(root, 'node_modules', '.bin', 'sentinel'), 'protected');
    await git(root, 'add', 'README.md');
    await git(root, 'commit', '--quiet', '-m', 'init');
  });

  afterAll(() => {
    if (root) disposeTemporaryTree(root);
  });

  afterEach(() => {
    jest.mocked(execGit).mockReset().mockImplementation(realGit);
  });

  async function branches(): Promise<string[]> {
    return (await git(root, 'branch', '--format=%(refname:short)'))
      .split('\n')
      .filter(Boolean);
  }

  it('creates the worktree on a new branch at HEAD, then rolls both back', async () => {
    const head = await git(root, 'rev-parse', 'HEAD');

    const created = await provisioner.create(root, 'feat/child-int');
    if (!created.ok) throw new Error(`create refused: ${created.detail}`);
    const { worktree } = created;

    expect(worktree.baseSha).toBe(head);
    expect(
      lstatSync(join(worktree.worktreePath, 'node_modules')).isSymbolicLink(),
    ).toBe(true);
    expect(existsSync(join(worktree.worktreePath, 'README.md'))).toBe(true);
    expect(await branches()).toContain('feat/child-int');
    expect(await git(worktree.worktreePath, 'branch', '--show-current')).toBe(
      'feat/child-int',
    );

    const steps = await provisioner.rollback(worktree);

    expect(steps).toMatchObject([
      { phase: 'index-lock', status: 'skipped' },
      { phase: 'unlink', status: 'done' },
      { phase: 'remove', status: 'done' },
      { phase: 'branch', status: 'done' },
    ]);
    expect(existsSync(worktree.worktreePath)).toBe(false);
    expect(readdirSync(join(root, 'node_modules', '.bin'))).toEqual([
      'sentinel',
    ]);
    expect(
      readFileSync(join(root, 'node_modules', '.bin', 'sentinel'), 'utf8'),
    ).toBe('protected');
    expect(await branches()).not.toContain('feat/child-int');
    expect(await git(root, 'worktree', 'list', '--porcelain')).not.toContain(
      worktree.worktreePath.replace(/\\/g, '/').split('/').pop() as string,
    );
  });

  it('refuses an existing branch and leaves the repository untouched', async () => {
    await git(root, 'branch', 'already-there');
    const before = await git(root, 'worktree', 'list', '--porcelain');

    const result = await provisioner.create(root, 'already-there');

    expect(result).toMatchObject({ ok: false, refusal: 'branch-exists' });
    expect(await git(root, 'worktree', 'list', '--porcelain')).toBe(before);
    await git(root, 'branch', '-D', 'already-there');
  });

  describe('with a linked directory', () => {
    let sandbox: string;
    let repo: string;

    // A junction needs no privilege on Windows; other platforms ignore the type.
    const linkDirectory = (target: string, link: string): void =>
      symlinkSync(target, link, 'junction');

    beforeEach(async () => {
      sandbox = realpathSync.native(
        mkdtempSync(join(tmpdir(), 'ptah-child-wt-link-')),
      );
      repo = join(sandbox, 'repo');
      await git(root, 'clone', '--quiet', root, repo);
      mkdirSync(join(repo, 'node_modules'));
    });

    afterEach(() => disposeTemporaryTree(sandbox));

    it.each([
      ['an existing directory', true],
      ['a missing directory', false],
    ])(
      'writes nothing outside when the worktree parent links to %s',
      async (_label, exists) => {
        const outside = join(sandbox, 'outside');
        mkdirSync(outside);
        linkDirectory(outside, join(repo, '.claude-worktrees'));
        if (!exists) rmdirSync(outside);

        const result = await provisioner.create(repo, 'feat/escape');

        if (exists) expect(readdirSync(outside)).toEqual([]);
        else expect(existsSync(outside)).toBe(false);
        expect(result).toMatchObject({ ok: false });
        if (exists) {
          expect(result).toMatchObject({
            refusal: 'worktree-outside-workspace',
          });
          expect(
            jest
              .mocked(execGit)
              .mock.calls.some(
                ([args]) => args[0] === 'worktree' && args[1] === 'add',
              ),
          ).toBe(false);
        }
        expect(await git(repo, 'branch', '--list', 'feat/escape')).toBe('');
      },
    );

    it('refuses to attach a worktree that resolves outside', async () => {
      const outside = join(sandbox, 'outside');
      await git(repo, 'worktree', 'add', '-q', '-b', 'feat/out', outside);
      const link = join(repo, 'linked');
      linkDirectory(outside, link);

      await expect(
        provisioner.attach(repo, 'feat/out', link),
      ).resolves.toMatchObject({
        ok: false,
        refusal: 'worktree-outside-workspace',
      });
    });

    it('does not refuse a workspace root that is itself a link as outside', async () => {
      const linkedRoot = join(sandbox, 'linked-root');
      linkDirectory(repo, linkedRoot);

      const result = await provisioner.create(linkedRoot, 'feat/linked-root');

      expect(result).not.toMatchObject({
        refusal: 'worktree-outside-workspace',
      });
      const [name] = readdirSync(join(repo, '.claude-worktrees'));
      expect(
        existsSync(join(repo, '.claude-worktrees', name, 'README.md')),
      ).toBe(true);
    });
  });

  describe('rollback of a start that failed after the checkout', () => {
    async function createWithHarnessRecords(
      branch: string,
      extraFiles: readonly string[] = [],
    ) {
      const created = await provisioner.create(root, branch);
      if (!created.ok) throw new Error(`create refused: ${created.detail}`);
      const path = created.worktree.worktreePath;
      // What harness sync leaves in a new root (TASK_2027_052).
      for (const file of [
        '.ptah/harness/state.json',
        '.ptah/harness/claude.manifest.json',
        ...extraFiles,
      ]) {
        mkdirSync(dirname(join(path, file)), { recursive: true });
        writeFileSync(join(path, file), 'private content');
      }
      return created.worktree;
    }

    async function refusal(
      worktree: Awaited<ReturnType<typeof createWithHarnessRecords>>,
    ): Promise<string> {
      const steps = await provisioner.rollback(worktree);
      expect(steps).toMatchObject([
        { phase: 'index-lock', status: 'skipped' },
        { phase: 'remove', status: 'failed' },
        { phase: 'branch', status: 'skipped' },
      ]);
      expect(existsSync(worktree.worktreePath)).toBe(true);
      expect(await branches()).toContain(worktree.branch);
      return steps[1].detail ?? '';
    }

    afterEach(() => {
      writeFileSync(join(root, '.git', 'info', 'exclude'), '');
    });

    it.each(['', '.ptah/**\n', '.ptah/\n'])(
      'removes a clean checkout that holds harness records (exclude %j)',
      async (exclude) => {
        writeFileSync(join(root, '.git', 'info', 'exclude'), exclude);
        const worktree = await createWithHarnessRecords('feat/failed-start');

        expect(await provisioner.rollback(worktree)).toMatchObject([
          { phase: 'index-lock', status: 'skipped' },
          { phase: 'unlink', status: 'done' },
          { phase: 'remove', status: 'done' },
          { phase: 'branch', status: 'done' },
        ]);
        expect(existsSync(worktree.worktreePath)).toBe(false);
        expect(await branches()).not.toContain('feat/failed-start');
      },
    );

    it('keeps untracked and ignored user files and reports only counts', async () => {
      writeFileSync(join(root, '.git', 'info', 'exclude'), '.ptah/**\n');
      const kept = [
        '.ptah/harness/.history/note/1/SKILL.md',
        '.ptah/notes.md',
        'src/secret-token-name.txt',
      ];
      const worktree = await createWithHarnessRecords('feat/user-files', kept);

      const detail = await refusal(worktree);

      expect(detail).toBe(
        'Worktree contains unexpected changes: 1 untracked, 2 ignored. ' +
          'Run git status --ignored in the worktree to see them.',
      );
      for (const name of ['secret-token-name.txt', 'notes.md', 'SKILL.md'])
        expect(detail).not.toContain(name);
      expect(detail).not.toContain('private content');
      for (const file of kept)
        expect(existsSync(join(worktree.worktreePath, file))).toBe(true);
    });

    it('keeps a modified tracked file and does not name it', async () => {
      const worktree = await createWithHarnessRecords('feat/user-edit', [
        'secret-token-name.txt',
      ]);
      writeFileSync(join(worktree.worktreePath, 'README.md'), 'edited\n');

      const detail = await refusal(worktree);

      expect(detail).toBe(
        'Worktree contains unexpected changes: 1 untracked, ' +
          '1 modified or deleted. ' +
          'Run git status --ignored in the worktree to see them.',
      );
      expect(detail).not.toContain('secret-token-name.txt');
      expect(detail).not.toContain('README.md');
    });

    it('reports only the exit code when the status cannot be read', async () => {
      const worktree = await createWithHarnessRecords('feat/status-error');
      jest.mocked(execGit).mockImplementation(async (args, cwd, options) =>
        args.includes('status')
          ? {
              exitCode: 128,
              stdout: '',
              stderr: "error: open('secret-token-name.txt'): denied\n",
            }
          : realGit(args, cwd, options),
      );

      expect(await refusal(worktree)).toBe(
        'Cannot read worktree status: git exited 128',
      );
    });
  });

  it('unlocks a failed owned checkout before removing it and deleting its branch', async () => {
    jest.mocked(execGit).mockImplementation(async (args, cwd, options) => {
      const result = await realGit(args, cwd, options);
      if (args[0] === 'worktree' && args[1] === 'add') {
        await git(
          root,
          'worktree',
          'lock',
          '--reason',
          'initializing',
          args[4],
        );
        return { ...result, exitCode: 1, stderr: 'checkout failed' };
      }
      return result;
    });
    await expect(
      provisioner.create(root, 'feat/partial'),
    ).resolves.toMatchObject({
      ok: false,
      rollback: [
        { phase: 'index-lock', status: 'skipped' },
        { phase: 'unlink', status: 'skipped' },
        { phase: 'unlock', status: 'done' },
        { phase: 'remove', status: 'done' },
        { phase: 'branch', status: 'done' },
      ],
    });
    expect(await branches()).not.toContain('feat/partial');
  });

  it('keeps an initializing checkout on timeout and reconciles a concurrent retry', async () => {
    let path = '';
    let retry: ReturnType<typeof provisioner.create> | undefined;
    const branch = 'feat/timeout-retry';
    const create = () =>
      provisioner.create(
        root,
        branch,
        undefined,
        undefined,
        undefined,
        'original-start',
      );
    jest.mocked(execGit).mockImplementation(async (args, cwd, options) => {
      const result = await realGit(args, cwd, options);
      if (args[0] === 'worktree' && args[1] === 'add') {
        path = args[4];
        await git(root, 'worktree', 'lock', '--reason', 'initializing', path);
        retry = create();
        throw new Error('git worktree timed out');
      }
      return result;
    });
    const first = await create();
    expect(first).toMatchObject({
      ok: false,
      reconciliationRequired: { branch },
    });
    expect(retry).toBeDefined();
    await expect(retry).resolves.toMatchObject({
      ok: false,
      reconciliationRequired: { branch },
    });
    await git(root, 'worktree', 'unlock', path);
    await expect(
      provisioner.create(
        root,
        branch,
        'another-base',
        undefined,
        undefined,
        'independent-start',
      ),
    ).resolves.toMatchObject({ ok: false, refusal: 'branch-exists' });
    const complete = await create();
    expect(complete).toMatchObject({ ok: true });
    expect(
      jest
        .mocked(execGit)
        .mock.calls.filter(
          ([args]) => args[0] === 'worktree' && args[1] === 'add',
        ),
    ).toHaveLength(1);
    if (complete.ok) await provisioner.rollback(complete.worktree);
  });

  it('keeps a normal checkout recoverable until the provider commits it', async () => {
    const branch = 'feat/provider-settlement';
    const owner = 'provider-start';
    const result = await provisioner.create(
      root,
      branch,
      undefined,
      undefined,
      undefined,
      owner,
    );
    if (!result.ok) throw new Error(result.detail);
    const restarted = new ChildWorktreeProvisioner(output, null);
    const reconcile = (id: string) =>
      restarted.reconcile(
        root,
        branch,
        id,
        new AbortController().signal,
        () => undefined,
      );
    try {
      await expect(reconcile('another-start')).resolves.toEqual({
        kind: 'liveness-unknown',
      });
      const path = result.worktree.worktreePath;
      await expect(
        addManagedWorktree(root, path, branch, false, realGit),
      ).rejects.toThrow('Checkout requires reconciliation');
      await expect(
        removeManagedWorktree(root, path, true, realGit),
      ).rejects.toThrow('Checkout requires reconciliation');
      await expect(reconcile(owner)).resolves.toEqual({ kind: 'complete' });
      await restarted.commitCheckout(result.worktree);
      await expect(reconcile(owner)).resolves.toEqual({ kind: 'absent' });
    } finally {
      await restarted.rollback(result.worktree);
    }
  });

  it('refuses a name git rejects and a base ref that is not a commit', async () => {
    await expect(provisioner.create(root, 'bad..name')).resolves.toMatchObject({
      ok: false,
      refusal: 'invalid-arguments',
    });
    await expect(
      provisioner.create(root, 'feat/ok-name', 'no-such-ref'),
    ).resolves.toMatchObject({ ok: false, refusal: 'invalid-arguments' });
    expect(await branches()).not.toContain('feat/ok-name');
  });

  it('keeps the rollback artifacts when index lock ownership is unknown', async () => {
    let lock = '';
    jest.mocked(execGit).mockImplementation(async (args, cwd, options) => {
      const result = await realGit(args, cwd, options);
      if (args[0] === 'worktree' && args[1] === 'add') {
        await git(
          root,
          'worktree',
          'lock',
          '--reason',
          'initializing',
          args[4],
        );
        lock = join(
          await git(args[4], 'rev-parse', '--absolute-git-dir'),
          'index.lock',
        );
        writeFileSync(lock, 'unknown writer');
        return { ...result, exitCode: 1, stderr: 'checkout failed' };
      }
      return result;
    });
    await expect(
      provisioner.create(root, 'feat/index-lock'),
    ).resolves.toMatchObject({
      ok: false,
      rollback: [
        {
          phase: 'index-lock',
          status: 'failed',
          detail: expect.stringContaining('no Git writer'),
        },
        { phase: 'branch', status: 'skipped' },
      ],
    });
    expect(readFileSync(lock, 'utf8')).toBe('unknown writer');
    expect(await branches()).toContain('feat/index-lock');
  });
});
