import 'reflect-metadata';

jest.mock('@ptah-extension/vscode-core', () => ({
  ...jest.requireActual<object>('@ptah-extension/vscode-core'),
  execGit: jest.fn(),
  withWorktreeMutationLease: jest.fn(
    async (
      _root: string,
      body: (dir: string) => Promise<unknown>,
      _run: unknown,
      signal?: AbortSignal,
    ) => {
      signal?.throwIfAborted();
      return body('common-dir');
    },
  ),
  readManagedWorktrees: jest.fn(),
  readPendingWorktreeCheckout: jest.fn(),
  recordPendingWorktreeCheckout: jest.fn(),
  clearPendingWorktreeCheckout: jest.fn(),
  linkWorktreeNodeModules: jest.fn(),
  unlinkWorktreeNodeModules: jest.fn(),
  reconcilePendingWorktreeCheckout: jest.fn(),
}));

jest.mock('node:fs', () => {
  const actual = jest.requireActual<typeof import('node:fs')>('node:fs');
  return {
    ...actual,
    promises: { ...actual.promises, lstat: jest.fn(), realpath: jest.fn() },
  };
});

import { promises as fs } from 'node:fs';
import { join } from 'path';
import type { IOutputChannel } from '@ptah-extension/platform-core';
import {
  DEFAULT_GIT_TIMEOUT_MS,
  WORKTREE_GIT_TIMEOUT_MS,
  clearPendingWorktreeCheckout,
  recordPendingWorktreeCheckout,
  reconcilePendingWorktreeCheckout,
  readManagedWorktrees,
  readPendingWorktreeCheckout,
  unlinkWorktreeNodeModules,
  linkWorktreeNodeModules,
  execGit,
  resolveWorktreePath,
  withWorktreeMutationLease,
} from '@ptah-extension/vscode-core';
import { ChildWorktreeProvisioner } from './child-worktree.provisioner';

const ROOT = join('/', 'repo');
const BRANCH = 'feat/child-1';
const SHA = 'a'.repeat(40);
const WORKTREE = resolveWorktreePath(ROOT, BRANCH);
const CHECKOUT = {
  root: ROOT,
  branch: BRANCH,
  worktreePath: WORKTREE,
  baseSha: SHA,
};

const execGitMock = execGit as jest.MockedFunction<typeof execGit>;
const lstatMock = fs.lstat as unknown as jest.Mock;
const realpathMock = fs.realpath as unknown as jest.Mock;

type GitReply = { exitCode: number; stdout?: string; stderr?: string } | Error;

/** Replies keyed by the git subcommand line, consumed in order per key. */
function scriptGit(replies: Record<string, GitReply[]>): void {
  execGitMock.mockImplementation(async (args) => {
    const key = args.join(' ');
    const match = Object.keys(replies).find((k) => key.startsWith(k));
    const queue = match ? replies[match] : undefined;
    const reply = queue?.shift() ?? { exitCode: 0 };
    if (reply instanceof Error) throw reply;
    return {
      exitCode: reply.exitCode,
      stdout: reply.stdout ?? '',
      stderr: reply.stderr ?? '',
    };
  });
}

function enoent(): NodeJS.ErrnoException {
  return Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
}

function gitCalls(): string[] {
  return execGitMock.mock.calls.map(([args]) => args.join(' '));
}

function makeProvisioner(spawner: unknown = null) {
  const output = { appendLine: jest.fn() } as unknown as IOutputChannel;
  return {
    provisioner: new ChildWorktreeProvisioner(output, spawner as never),
    output,
  };
}

const HAPPY: Record<string, GitReply[]> = {
  'check-ref-format': [{ exitCode: 0, stdout: BRANCH }],
  'rev-parse --verify --quiet refs/heads/': [{ exitCode: 1 }],
  'rev-parse --verify --quiet HEAD^{commit}': [
    { exitCode: 0, stdout: `${SHA}\n` },
  ],
  'worktree add': [{ exitCode: 0 }],
};

beforeEach(() => {
  execGitMock.mockReset();
  jest.mocked(readManagedWorktrees).mockReset().mockResolvedValue([]);
  jest
    .mocked(readPendingWorktreeCheckout)
    .mockReset()
    .mockResolvedValue(undefined);
  jest
    .mocked(reconcilePendingWorktreeCheckout)
    .mockReset()
    .mockResolvedValue({ kind: 'absent' });
  jest
    .mocked(linkWorktreeNodeModules)
    .mockResolvedValue({ status: 'source-absent', linkPath: WORKTREE });
  jest
    .mocked(unlinkWorktreeNodeModules)
    .mockResolvedValue({ status: 'absent', linkPath: WORKTREE });
  lstatMock.mockReset().mockRejectedValue(enoent());
  realpathMock.mockReset().mockImplementation(async (p: string) => p);
});

describe('ChildWorktreeProvisioner.create', () => {
  it('reports lease acquisition once before Git checkout preflight starts', async () => {
    scriptGit(structuredClone(HAPPY));
    const onLeaseAcquired = jest.fn();
    const { provisioner } = makeProvisioner();
    await expect(
      provisioner.create(ROOT, BRANCH, undefined, undefined, onLeaseAcquired),
    ).resolves.toMatchObject({ ok: true });
    expect(onLeaseAcquired).toHaveBeenCalledTimes(1);
    const leaseCall =
      jest.mocked(withWorktreeMutationLease).mock.invocationCallOrder.at(-1) ??
      0;
    const callbackCall = onLeaseAcquired.mock.invocationCallOrder[0];
    expect(callbackCall).toBeGreaterThan(leaseCall);
    expect(callbackCall).toBeLessThan(execGitMock.mock.invocationCallOrder[0]);
  });

  it('does not report lease acquisition if cancelled before acquiring it', async () => {
    const onLeaseAcquired = jest.fn();
    const { provisioner } = makeProvisioner();
    await expect(
      provisioner.create(
        ROOT,
        BRANCH,
        undefined,
        AbortSignal.abort(),
        onLeaseAcquired,
      ),
    ).resolves.toMatchObject({ ok: false });
    expect(onLeaseAcquired).not.toHaveBeenCalled();
    expect(execGitMock).not.toHaveBeenCalled();
  });

  it('logs and contains an exception in the lease callback', async () => {
    scriptGit(structuredClone(HAPPY));
    const { provisioner, output } = makeProvisioner();
    const onLeaseAcquired = jest.fn(() => {
      throw new Error('callback failed');
    });
    await expect(
      provisioner.create(ROOT, BRANCH, undefined, undefined, onLeaseAcquired),
    ).resolves.toMatchObject({ ok: true });
    expect(output.appendLine).toHaveBeenCalledWith(
      expect.stringContaining('callback failed'),
    );
  });

  it('starts no checkout after a stop that comes later than the lease', async () => {
    const stop = new AbortController();
    jest
      .mocked(recordPendingWorktreeCheckout)
      .mockImplementationOnce(async () => {
        stop.abort();
        return undefined as never;
      });
    jest.mocked(clearPendingWorktreeCheckout).mockResolvedValueOnce(undefined);
    scriptGit(structuredClone(HAPPY));
    const { provisioner } = makeProvisioner();
    await expect(
      provisioner.create(ROOT, BRANCH, undefined, stop.signal),
    ).resolves.toMatchObject({ ok: false, refusal: 'worktree-failed' });
    expect(gitCalls().some((call) => call.startsWith('worktree add'))).toBe(
      false,
    );
    expect(clearPendingWorktreeCheckout).toHaveBeenCalledWith(
      'common-dir',
      WORKTREE,
    );
  });

  it('refuses before git commands when the checkout guard fails after lease acquisition', async () => {
    scriptGit(structuredClone(HAPPY));
    const onLeaseAcquired = jest.fn();
    const guard = jest.fn(() => {
      throw new Error('Pi approval revoked');
    });
    const { provisioner } = makeProvisioner();
    await expect(
      (
        provisioner.create as (
          ...args: [...Parameters<typeof provisioner.create>, (() => void)?]
        ) => ReturnType<typeof provisioner.create>
      )(ROOT, BRANCH, undefined, undefined, onLeaseAcquired, 'start-1', guard),
    ).resolves.toEqual({
      ok: false,
      refusal: 'worktree-failed',
      detail: 'Pi approval revoked',
    });
    expect(onLeaseAcquired).toHaveBeenCalledTimes(1);
    expect(guard).toHaveBeenCalledTimes(1);
    expect(execGitMock).not.toHaveBeenCalled();
  });

  it('rechecks the checkout guard synchronously before worktree add and clears pending tracking on refusal', async () => {
    let calls = 0;
    const trackingBeforeSpawn = jest.fn();
    jest.mocked(recordPendingWorktreeCheckout).mockResolvedValueOnce({
      beforeSpawn: trackingBeforeSpawn,
      onSpawn: jest.fn(),
      onClose: jest.fn(),
    });
    jest.mocked(clearPendingWorktreeCheckout).mockResolvedValueOnce(undefined);
    scriptGit(structuredClone(HAPPY));
    const guard = jest.fn(() => {
      calls += 1;
      // 1: after lease acquisition, 2: before recording pending tracking, 3: right before git worktree add.
      if (calls >= 3)
        throw new Error('Pi approval revoked before worktree add');
    });
    const { provisioner } = makeProvisioner();
    await expect(
      (
        provisioner.create as (
          ...args: [...Parameters<typeof provisioner.create>, (() => void)?]
        ) => ReturnType<typeof provisioner.create>
      )(ROOT, BRANCH, undefined, undefined, undefined, 'start-2', guard),
    ).resolves.toEqual({
      ok: false,
      refusal: 'worktree-failed',
      detail: 'Pi approval revoked before worktree add',
    });
    expect(trackingBeforeSpawn).not.toHaveBeenCalled();
    expect(clearPendingWorktreeCheckout).toHaveBeenCalledWith(
      'common-dir',
      WORKTREE,
    );
    expect(gitCalls().some((call) => call.startsWith('worktree add'))).toBe(
      false,
    );
  });

  it('rechecks the checkout guard in beforeSpawn after git queue wait and clears pending tracking on refusal', async () => {
    let calls = 0;
    const trackingBeforeSpawn = jest.fn();
    jest.mocked(recordPendingWorktreeCheckout).mockResolvedValueOnce({
      beforeSpawn: trackingBeforeSpawn,
      onSpawn: jest.fn(),
      onClose: jest.fn(),
    });
    jest.mocked(clearPendingWorktreeCheckout).mockResolvedValueOnce(undefined);
    let spawned = false;
    execGitMock.mockImplementation(async (args, _cwd, options) => {
      if (args[0] === 'check-ref-format') {
        return { exitCode: 0, stdout: BRANCH, stderr: '' };
      }
      if (args.join(' ').startsWith('rev-parse --verify --quiet refs/heads/')) {
        return { exitCode: 1, stdout: '', stderr: '' };
      }
      if (
        args.join(' ').startsWith('rev-parse --verify --quiet HEAD^{commit}')
      ) {
        return { exitCode: 0, stdout: `${SHA}\n`, stderr: '' };
      }
      if (args[0] === 'worktree') {
        options?.beforeSpawn?.();
        spawned = true;
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    });
    const guard = jest.fn(() => {
      calls += 1;
      // 4th call happens inside beforeSpawn right before spawning git.
      if (calls >= 4) throw new Error('Pi approval revoked in git queue');
    });
    const { provisioner } = makeProvisioner();
    await expect(
      (
        provisioner.create as (
          ...args: [...Parameters<typeof provisioner.create>, (() => void)?]
        ) => ReturnType<typeof provisioner.create>
      )(ROOT, BRANCH, undefined, undefined, undefined, 'start-3', guard),
    ).resolves.toEqual({
      ok: false,
      refusal: 'worktree-failed',
      detail: 'Pi approval revoked in git queue',
    });
    expect(spawned).toBe(false);
    expect(trackingBeforeSpawn).not.toHaveBeenCalled();
    expect(clearPendingWorktreeCheckout).toHaveBeenCalledWith(
      'common-dir',
      WORKTREE,
    );
  });

  it('verifies an attached branch and never rolls its worktree back', async () => {
    scriptGit({
      'symbolic-ref --quiet --short HEAD': [
        { exitCode: 0, stdout: `${BRANCH}\n` },
      ],
      'rev-parse --verify HEAD': [{ exitCode: 0, stdout: `${SHA}\n` }],
    });
    const { provisioner } = makeProvisioner();
    const attached = await provisioner.attach(ROOT, BRANCH, WORKTREE);
    expect(attached).toMatchObject({
      ok: true,
      worktree: { branch: BRANCH, owned: false },
    });
    if (!attached.ok) return;
    expect(await provisioner.rollback(attached.worktree)).toEqual([]);
    expect(gitCalls()).not.toContain(
      expect.stringContaining('worktree remove'),
    );
  });

  it('refuses an attached worktree checked out on another branch', async () => {
    scriptGit({
      'symbolic-ref --quiet --short HEAD': [
        { exitCode: 0, stdout: 'feat/unrelated\n' },
      ],
    });
    const { provisioner } = makeProvisioner();
    expect(await provisioner.attach(ROOT, BRANCH, WORKTREE)).toMatchObject({
      ok: false,
      refusal: 'branch-exists',
    });
    expect(gitCalls()).not.toContain(
      expect.stringContaining('worktree remove'),
    );
  });
  it('uses argument arrays and links before returning the worktree', async () => {
    scriptGit(structuredClone(HAPPY));
    const { provisioner } = makeProvisioner();

    const result = await provisioner.create(ROOT, BRANCH);

    expect(result).toEqual({
      ok: true,
      worktree: {
        root: ROOT,
        branch: BRANCH,
        worktreePath: WORKTREE,
        baseSha: SHA,
        owned: true,
      },
    });
    expect(gitCalls()).toEqual([
      `check-ref-format --branch ${BRANCH}`,
      `rev-parse --verify --quiet refs/heads/${BRANCH}`,
      'rev-parse --verify --quiet HEAD^{commit}',
      `worktree add -b ${BRANCH} ${WORKTREE} ${SHA}`,
    ]);
    for (const [args, cwd, options] of execGitMock.mock.calls) {
      expect(cwd).toBe(ROOT);
      expect(options).toEqual({
        timeoutMs:
          args[0] === 'worktree'
            ? WORKTREE_GIT_TIMEOUT_MS
            : DEFAULT_GIT_TIMEOUT_MS,
      });
    }
  });

  it('passes the off-thread spawner to git when the host binds one', async () => {
    scriptGit(structuredClone(HAPPY));
    const spawner = { spawn: jest.fn() };
    const { provisioner } = makeProvisioner(spawner);

    await provisioner.create(ROOT, BRANCH);

    for (const [, , options] of execGitMock.mock.calls) {
      expect(options).toMatchObject({ spawner });
    }
  });

  it('resolves a given base ref to its commit', async () => {
    scriptGit({
      ...structuredClone(HAPPY),
      'rev-parse --verify --quiet origin/main^{commit}': [
        { exitCode: 0, stdout: SHA },
      ],
    });
    const { provisioner } = makeProvisioner();

    const result = await provisioner.create(ROOT, BRANCH, 'origin/main');

    expect(result.ok).toBe(true);
    expect(gitCalls()).toContain(
      'rev-parse --verify --quiet origin/main^{commit}',
    );
  });

  it.each(['', '   ', '-delete-me'])(
    'refuses branch %p before running git',
    async (branch) => {
      const { provisioner } = makeProvisioner();
      const result = await provisioner.create(ROOT, branch);
      expect(result).toMatchObject({ ok: false, refusal: 'invalid-arguments' });
      expect(execGitMock).not.toHaveBeenCalled();
    },
  );

  it('refuses a base ref that starts with "-" before running git', async () => {
    const { provisioner } = makeProvisioner();
    const result = await provisioner.create(ROOT, BRANCH, '--orphan');
    expect(result).toMatchObject({ ok: false, refusal: 'invalid-arguments' });
    expect(execGitMock).not.toHaveBeenCalled();
  });

  it('refuses a name git rejects (step 1)', async () => {
    scriptGit({
      'check-ref-format': [{ exitCode: 1, stderr: 'fatal: bad name' }],
    });
    const { provisioner } = makeProvisioner();

    const result = await provisioner.create(ROOT, 'bad..name');

    expect(result).toEqual({
      ok: false,
      refusal: 'invalid-arguments',
      detail: '"bad..name" is not a valid branch name: fatal: bad name',
    });
    expect(gitCalls()).toHaveLength(1);
  });

  it('refuses an existing branch (step 2)', async () => {
    scriptGit({
      ...structuredClone(HAPPY),
      'rev-parse --verify --quiet refs/heads/': [{ exitCode: 0, stdout: SHA }],
    });
    const { provisioner } = makeProvisioner();

    const result = await provisioner.create(ROOT, BRANCH);

    expect(result).toMatchObject({ ok: false, refusal: 'branch-exists' });
    expect(gitCalls().some((c) => c.startsWith('worktree'))).toBe(false);
  });

  it('refuses a base ref that names no commit (step 3)', async () => {
    scriptGit({
      ...structuredClone(HAPPY),
      'rev-parse --verify --quiet nope^{commit}': [{ exitCode: 1 }],
    });
    const { provisioner } = makeProvisioner();

    const result = await provisioner.create(ROOT, BRANCH, 'nope');

    expect(result).toMatchObject({ ok: false, refusal: 'invalid-arguments' });
    expect(gitCalls().some((c) => c.startsWith('worktree'))).toBe(false);
  });

  it('refuses when the worktree directory already exists (step 4)', async () => {
    scriptGit(structuredClone(HAPPY));
    lstatMock.mockResolvedValue({});
    const { provisioner } = makeProvisioner();

    const result = await provisioner.create(ROOT, BRANCH);

    expect(result).toMatchObject({ ok: false, refusal: 'worktree-failed' });
    expect(gitCalls().some((c) => c.startsWith('worktree'))).toBe(false);
  });

  it('reports Git stderr and conditionally deletes an owned ref when no checkout exists', async () => {
    scriptGit({
      ...structuredClone(HAPPY),
      'worktree add': [{ exitCode: 128, stderr: 'fatal: disk full' }],
      'show-ref --verify --hash': [{ exitCode: 0, stdout: SHA }],
    });
    const { provisioner } = makeProvisioner();
    const result = await provisioner.create(ROOT, BRANCH);
    expect(result).toMatchObject({
      ok: false,
      detail: 'fatal: disk full',
      rollback: [
        { phase: 'remove', status: 'skipped' },
        { phase: 'branch', status: 'done' },
      ],
    });
    expect(gitCalls()).toContain(`update-ref -d refs/heads/${BRANCH} ${SHA}`);
  });

  it('preserves an unknown checkout and refuses an unowned retry', async () => {
    scriptGit({
      ...structuredClone(HAPPY),
      'check-ref-format': [
        { exitCode: 0, stdout: BRANCH },
        { exitCode: 0, stdout: BRANCH },
      ],
      'worktree add': [new Error('git worktree timed out')],
    });
    const { provisioner } = makeProvisioner();
    const result = await provisioner.create(ROOT, BRANCH);
    expect(result).toMatchObject({
      ok: false,
      reconciliationRequired: {
        branch: BRANCH,
        worktreePath: WORKTREE,
        baseSha: SHA,
      },
    });
    jest.mocked(reconcilePendingWorktreeCheckout).mockResolvedValue({
      kind: 'complete',
      checkout: CHECKOUT,
    });
    jest.mocked(readPendingWorktreeCheckout).mockResolvedValue({
      ...CHECKOUT,
      phase: 'closed',
    });
    await expect(provisioner.create(ROOT, BRANCH)).resolves.toMatchObject({
      ok: false,
      refusal: 'branch-exists',
    });
    expect(
      gitCalls().filter((call) => call.startsWith('worktree add')),
    ).toHaveLength(1);
    expect(gitCalls().some((call) => call.startsWith('worktree remove'))).toBe(
      false,
    );
  });

  it('keeps an already complete checkout after the add rejects', async () => {
    scriptGit({
      ...structuredClone(HAPPY),
      'worktree add': [new Error('git worktree timed out')],
    });
    jest
      .mocked(reconcilePendingWorktreeCheckout)
      .mockResolvedValueOnce({ kind: 'absent' })
      .mockResolvedValueOnce({ kind: 'complete', checkout: CHECKOUT });
    const { provisioner } = makeProvisioner();
    await expect(provisioner.create(ROOT, BRANCH)).resolves.toMatchObject({
      ok: true,
    });
    expect(linkWorktreeNodeModules).toHaveBeenCalledWith(
      ROOT,
      WORKTREE,
      expect.any(Function),
    );
  });

  it('refuses a swapped path without attempting recursive removal', async () => {
    scriptGit(structuredClone(HAPPY));
    realpathMock.mockImplementation(async (p: string) =>
      p === WORKTREE ? join('/', 'elsewhere') : p,
    );
    const { provisioner } = makeProvisioner();
    await expect(provisioner.create(ROOT, BRANCH)).resolves.toMatchObject({
      ok: false,
      reconciliationRequired: { worktreePath: WORKTREE },
    });
    expect(gitCalls().some((call) => call.startsWith('worktree remove'))).toBe(
      false,
    );
  });

  it('returns worktree-failed when git cannot run at all, without throwing', async () => {
    scriptGit({ 'check-ref-format': [new Error('spawn git ENOENT')] });
    const { provisioner } = makeProvisioner();

    await expect(provisioner.create(ROOT, BRANCH)).resolves.toEqual({
      ok: false,
      refusal: 'worktree-failed',
      detail: 'spawn git ENOENT',
    });
  });
});

describe('ChildWorktreeProvisioner.rollback', () => {
  it('preserves a changed branch and reports why removal stopped', async () => {
    scriptGit({
      'show-ref --verify --hash': [{ exitCode: 0, stdout: 'b'.repeat(40) }],
    });
    const { provisioner } = makeProvisioner();
    const worktree = {
      root: ROOT,
      branch: BRANCH,
      worktreePath: WORKTREE,
      baseSha: SHA,
      owned: true,
    };
    await expect(provisioner.rollback(worktree)).resolves.toMatchObject([
      {
        phase: 'remove',
        status: 'failed',
        detail: expect.stringContaining('Ref changed'),
      },
      { phase: 'branch', status: 'skipped' },
    ]);
    expect(gitCalls().some((call) => call.startsWith('update-ref'))).toBe(
      false,
    );
  });
});
