import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GitWriteRunner } from '../services/git/git-write-lock';
import { readProcessStartTime } from './process-start-time';
import {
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
  });

  afterEach(async () => {
    for (const name of await fs.readdir(queue)) await fs.unlink(join(queue, name));
    await fs.rmdir(queue);
    await fs.rmdir(root);
  });

  it('reclaims a ticket when the PID now identifies a different process', async () => {
    const hash = createHash('sha256').update('previous-start').digest('hex');
    const oldTicket = join(queue, `1-${process.pid}-000${BigInt(`0x${hash}`)}-aaaa`);
    await fs.writeFile(oldTicket, '');
    await expect(withWorktreeMutationLease(root, async () => 'acquired', run))
      .resolves.toBe('acquired');
    await expect(fs.stat(oldTicket)).rejects.toMatchObject({ code: 'ENOENT' });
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
      callbacks.onSpawn?.(process.pid);
      return callbacks;
    }, run);
    const reconcile = () => withWorktreeMutationLease(root, (commonDir) =>
      reconcilePendingWorktreeCheckout(commonDir, root, worktreePath, run), run);
    await expect(readPendingWorktreeCheckout(root, worktreePath)).resolves.toMatchObject({
      process: { pid: process.pid, startTime: 'current-start' },
    });
    await expect(reconcile()).resolves.toMatchObject({ kind: 'liveness-unknown' });
    tracking.onClose?.();
    await expect(reconcile()).resolves.toMatchObject({ kind: 'incomplete' });
  });
});
