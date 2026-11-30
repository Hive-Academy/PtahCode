import { createHash } from 'node:crypto';
import { promises as fsModule } from 'node:fs';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitWriteRunner } from '../services/git/git-write-lock';
import { configureGitProcessGate, resetGitProcessGateForTests } from './exec-git';
import { readProcessScope, readProcessStartTime } from './process-start-time';
import {
  readManagedWorktrees,
  readPendingWorktreeCheckout,
  reconcilePendingWorktreeCheckout,
  recordPendingWorktreeCheckout,
  withWorktreeMutationLease,
} from './worktree-mutation';

jest.mock('./process-start-time');

describe('worktree mutation lease process identity', () => {
  let root: string;
  let queue: string;
  const run: GitWriteRunner = async () => ({ exitCode: 0, stdout: '.', stderr: '' });

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'ptah-worktree-lease-'));
    queue = join(root, 'ptah-worktree.lock');
    await fs.mkdir(queue);
    jest.mocked(readProcessStartTime).mockResolvedValue('current-start');
    jest.mocked(readProcessScope).mockResolvedValue('local-scope');
  });

  afterEach(async () => {
    for (const name of await fs.readdir(queue)) await fs.unlink(join(queue, name));
    await fs.rmdir(queue);
    await fs.rmdir(root);
  });

  it('reclaims a ticket when the PID now identifies a different process', async () => {
    const hash = createHash('sha256').update('previous-start').digest('hex');
    const scope = createHash('sha256').update('local-scope').digest('hex');
    const oldTicket = join(queue, `1-${process.pid}-000${BigInt(`0x${hash}`)}-${scope}-aaaa`);
    await fs.writeFile(oldTicket, '');
    await expect(withWorktreeMutationLease(root, async () => 'acquired', run))
      .resolves.toBe('acquired');
    await expect(fs.stat(oldTicket)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each(['foreign', 'legacy'])('preserves a %s ticket despite a local PID match', async (kind) => {
    const foreign = createHash('sha256').update('foreign-scope').digest('hex');
    const suffix = kind === 'foreign' ? `${foreign}-aaaa` : 'aaaa';
    const ticket = join(queue, `1-${process.pid}-000123-${suffix}`);
    await fs.writeFile(ticket, '');
    const controller = new AbortController();
    const enter = jest.fn();
    const timeout = setTimeout(() => controller.abort(), 175);
    try {
      await expect(withWorktreeMutationLease(root, enter, run, controller.signal))
        .rejects.toMatchObject({ name: 'AbortError' });
      expect(enter).not.toHaveBeenCalled();
      await expect(fs.stat(ticket)).resolves.toBeDefined();
    } finally {
      clearTimeout(timeout);
    }
  });

  it('reports the minimum Git version when NUL porcelain is unsupported', async () => {
    const oldGit: GitWriteRunner = async () => ({
      exitCode: 129, stdout: '', stderr: "error: unknown switch `z'",
    });
    await expect(readManagedWorktrees(root, oldGit)).rejects.toThrow(/Git 2\.36/);
  });

  it('keeps a live holder through multiple queue checks', async () => {
    const controller = new AbortController();
    let releaseHolder: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => { releaseHolder = resolve; });
    let notifyAcquired: () => void = () => undefined;
    const acquired = new Promise<void>((resolve) => { notifyAcquired = resolve; });
    const holder = withWorktreeMutationLease(root, async () => {
      notifyAcquired();
      await hold;
    }, run);
    await acquired;
    const enter = jest.fn();
    try {
      const waiter = withWorktreeMutationLease(root, enter, run, controller.signal);
      const rejection = expect(waiter).rejects.toMatchObject({ name: 'AbortError' });
      await new Promise<void>((resolve) => setTimeout(resolve, 175));
      controller.abort();
      await rejection;
      expect(enter).not.toHaveBeenCalled();
    } finally {
      releaseHolder();
      await holder;
    }
  });

  it('reconciles a restart before Git reached spawn', async () => {
    const worktreePath = join(root, 'child');
    await withWorktreeMutationLease(root, async (commonDir) => {
      await recordPendingWorktreeCheckout(commonDir, {
        root, worktreePath, branch: 'child', baseSha: 'b'.repeat(40),
      }, run);
    }, run);
    await expect(withWorktreeMutationLease(root, (commonDir) =>
      reconcilePendingWorktreeCheckout(commonDir, root, worktreePath, run), run))
      .resolves.toEqual({ kind: 'absent' });
    await expect(readPendingWorktreeCheckout(root, worktreePath)).resolves.toBeUndefined();
  });

  it('keeps a timed-out checkout fenced until its Git child reports close', async () => {
    const worktreePath = join(root, 'child');
    const tracking = await withWorktreeMutationLease(root, async (commonDir) => {
      const callbacks = await recordPendingWorktreeCheckout(commonDir, {
        root, worktreePath, branch: 'child', baseSha: 'b'.repeat(40),
      }, run);
      callbacks.beforeSpawn?.();
      await callbacks.onSpawn?.(process.pid);
      return callbacks;
    }, run);
    const reconcile = () => withWorktreeMutationLease(root, (commonDir) =>
      reconcilePendingWorktreeCheckout(commonDir, root, worktreePath, run), run);
    await expect(readPendingWorktreeCheckout(root, worktreePath)).resolves.toMatchObject({
      process: { pid: process.pid, startTime: 'current-start' },
    });
    await expect(reconcile()).resolves.toMatchObject({ kind: 'liveness-unknown' });
    jest.mocked(readProcessScope).mockResolvedValue('foreign-scope');
    jest.mocked(readProcessStartTime).mockClear();
    const inspect = jest.fn(run);
    await expect(reconcilePendingWorktreeCheckout(root, root, worktreePath, inspect))
      .resolves.toMatchObject({ kind: 'liveness-unknown' });
    expect(readProcessStartTime).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
    tracking.onClose?.();
    await expect(reconcile()).resolves.toMatchObject({ kind: 'incomplete' });
  });

  it('fences the unresolved branch and target while allowing an unrelated checkout', async () => {
    const checkout = { root, worktreePath: join(root, 'child'), branch: 'child', baseSha: 'abc' };
    await withWorktreeMutationLease(root, async (commonDir) => {
      const tracking = await recordPendingWorktreeCheckout(commonDir, checkout, run);
      tracking.beforeSpawn?.();
      await expect(reconcilePendingWorktreeCheckout(commonDir, root, checkout.worktreePath, run))
        .resolves.toMatchObject({ kind: 'liveness-unknown' });
      await expect(recordPendingWorktreeCheckout(commonDir, {
        ...checkout, worktreePath: join(root, 'another-path'),
      }, run)).rejects.toThrow(/requires reconciliation/);
      await expect(recordPendingWorktreeCheckout(commonDir, {
        ...checkout, worktreePath: join(root, 'another-path'), branch: 'another-branch',
      }, run)).resolves.toBeDefined();
      await expect(readPendingWorktreeCheckout(commonDir, checkout.worktreePath))
        .resolves.toMatchObject({ phase: 'spawning' });
    }, run);
  });

  it('ignores unfinished staging files and publishes a complete journal exclusively', async () => {
    const checkout = { root, worktreePath: join(root, 'child'), branch: 'child', baseSha: 'abc' };
    const hash = createHash('sha256')
      .update(process.platform === 'win32' ? checkout.worktreePath.toLowerCase() : checkout.worktreePath)
      .digest('hex');
    await fs.writeFile(join(queue, `checkout-${hash}.json.interrupted.prepared`), '{"phase":');
    await withWorktreeMutationLease(root, async (commonDir) => {
      await recordPendingWorktreeCheckout(commonDir, checkout, run);
      await expect(recordPendingWorktreeCheckout(commonDir, { ...checkout, baseSha: 'def' }, run))
        .rejects.toMatchObject({ code: 'EEXIST' });
      await expect(readPendingWorktreeCheckout(commonDir, checkout.worktreePath))
        .resolves.toMatchObject({ phase: 'prepared', baseSha: 'abc' });
    }, run);
  });

  it('falls back to an exclusive create where hard links are unsupported', async () => {
    const checkout = { root, worktreePath: join(root, 'child'), branch: 'child', baseSha: 'abc' };
    // The namespace import is frozen; patch the module object it reads from.
    const link = jest.spyOn(fsModule, 'link').mockRejectedValue(
      Object.assign(new Error('operation not permitted'), { code: 'EPERM' }),
    );
    try {
      await withWorktreeMutationLease(root, async (commonDir) => {
        await recordPendingWorktreeCheckout(commonDir, checkout, run);
        await expect(readPendingWorktreeCheckout(commonDir, checkout.worktreePath))
          .resolves.toMatchObject({ phase: 'prepared', baseSha: 'abc' });
        await expect(recordPendingWorktreeCheckout(commonDir, { ...checkout, baseSha: 'def' }, run))
          .rejects.toMatchObject({ code: 'EEXIST' });
        await expect(readPendingWorktreeCheckout(commonDir, checkout.worktreePath))
          .resolves.toMatchObject({ baseSha: 'abc' });
      }, run);
      expect(link).toHaveBeenCalled();
      expect((await fs.readdir(queue)).filter((name) => name.endsWith('.prepared'))).toEqual([]);
    } finally {
      link.mockRestore();
    }
  });
});

describe('worktree mutation lease from an unidentified host', () => {
  let root: string;
  let queue: string;
  const run: GitWriteRunner = async () => ({ exitCode: 0, stdout: '.', stderr: '' });
  const logger = { warn: jest.fn() };
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'ptah-worktree-lease-'));
    queue = join(root, 'ptah-worktree.lock');
    await fs.mkdir(queue);
    jest.mocked(readProcessStartTime).mockResolvedValue('current-start');
    jest.mocked(readProcessScope).mockResolvedValue(undefined);
    logger.warn.mockClear();
    resetGitProcessGateForTests();
    configureGitProcessGate({ logger: logger as never });
  });

  afterEach(async () => {
    resetGitProcessGateForTests();
    for (const name of await fs.readdir(queue)) await fs.unlink(join(queue, name));
    await fs.rmdir(queue);
    await fs.rmdir(root);
  });

  async function expectBlocked(ticket: string): Promise<void> {
    const controller = new AbortController();
    const enter = jest.fn();
    const timeout = setTimeout(() => controller.abort(), 175);
    try {
      await expect(withWorktreeMutationLease(root, enter, run, controller.signal))
        .rejects.toMatchObject({ name: 'AbortError' });
      expect(enter).not.toHaveBeenCalled();
      await expect(fs.stat(ticket)).resolves.toBeDefined();
    } finally {
      clearTimeout(timeout);
    }
  }

  it('keeps a young lease whose host cannot be identified', async () => {
    const ticket = join(queue, '1-4242-000123-aaaa');
    await fs.writeFile(ticket, '');
    await expectBlocked(ticket);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('keeps an unknown-host lease past the 30-minute git timeout', async () => {
    const ticket = join(queue, '1-4242-000123-aaaa');
    await fs.writeFile(ticket, '');
    await fs.utimes(ticket, minutesAgo(45), minutesAgo(45));
    await expectBlocked(ticket);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('clears an old lease whose host cannot be identified and warns', async () => {
    const ticket = join(queue, '1-4242-000123-aaaa');
    await fs.writeFile(ticket, '');
    await fs.utimes(ticket, minutesAgo(61), minutesAgo(61));
    await expect(withWorktreeMutationLease(root, async () => 'acquired', run))
      .resolves.toBe('acquired');
    await expect(fs.stat(ticket)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('1-4242-000123-aaaa'));
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('age 61 min'));
  });

  it('keeps an old lease from a known foreign host', async () => {
    jest.mocked(readProcessScope).mockResolvedValue('local-scope');
    const foreign = createHash('sha256').update('foreign-scope').digest('hex');
    const ticket = join(queue, `1-4242-000123-${foreign}-aaaa`);
    await fs.writeFile(ticket, '');
    await fs.utimes(ticket, minutesAgo(61), minutesAgo(61));
    await expectBlocked(ticket);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
