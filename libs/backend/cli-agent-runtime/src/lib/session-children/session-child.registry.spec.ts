/**
 * `SessionChildRegistry` — the in-memory parent → child link (TASK_2026_584).
 *
 * The property every test here defends: the concurrency cap cannot be
 * exceeded by two starts racing for the last slot, and a child is reachable
 * by every id the rest of the system knows it by.
 */
import 'reflect-metadata';

import { mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolve } from 'path';

import {
  SESSION_CHILD_ENDED_HISTORY_SIZE,
  SessionChildRegistry,
  type SessionChildRecord,
} from './session-child.registry';

const PARENT = '11111111-2222-4333-8444-555555555555';
const PARENT_SDK = '99999999-2222-4333-8444-555555555555';

function record(
  childSessionId: string,
  overrides: Partial<SessionChildRecord> = {},
): SessionChildRecord {
  return {
    childSessionId,
    parentSessionId: PARENT,
    label: `child ${childSessionId}`,
    task: 'do the thing',
    branch: `feat/${childSessionId}`,
    baseRef: 'abc123',
    workspaceRoot: resolve('/ws'),
    worktreePath: resolve(`/ws-worktrees/${childSessionId}`),
    deliverables: [],
    subagentPtahTools: 'available',
    startedAt: '2026-10-01T10:00:00.000Z',
    turnsSettled: 0,
    reportsDelivered: 0,
    reportsRefused: 0,
    ...overrides,
  };
}

function addChild(
  registry: SessionChildRegistry,
  id: string,
  overrides: Partial<SessionChildRecord> = {},
): SessionChildRecord {
  const reservation = registry.reserveSlot(Number.MAX_SAFE_INTEGER);
  if (!reservation) throw new Error('no slot');
  return registry.add(record(id, overrides), reservation);
}

describe('SessionChildRegistry', () => {
  it('matches attach only by registered task, branch and canonical path', () => {
    const registry = new SessionChildRegistry();
    const child = addChild(registry, 'attached', { taskId: 'TASK_2026_584', branch: 'feat/shared', parentSdkSessionId: PARENT_SDK });
    expect(registry.findAttachTarget('attached', 'TASK_2026_584', 'feat/shared', child.worktreePath, [PARENT])).toBe(child);
    expect(registry.findAttachTarget('attached', 'TASK_2026_584', 'feat/shared', child.worktreePath, [PARENT_SDK])).toBe(child);
    expect(registry.findAttachTarget('attached', 'TASK_2026_584', 'feat/shared', child.worktreePath, ['other'])).toBeUndefined();
    expect(registry.findAttachTarget('attached', 'TASK_2026_585', 'feat/shared', child.worktreePath, [PARENT])).toBeUndefined();
    expect(registry.findAttachTarget('attached', 'TASK_2026_584', 'feat/other', child.worktreePath, [PARENT])).toBeUndefined();
    expect(registry.findAttachTarget('attached', 'TASK_2026_584', 'feat/shared', resolve('/another/path'), [PARENT])).toBeUndefined();
  });
  it('names the failed attach check and admits an unrecorded task id', () => {
    const registry = new SessionChildRegistry();
    const linked = addChild(registry, 'linked', { taskId: 'TASK_2026_584', branch: 'feat/shared' });
    const unlinked = addChild(registry, 'unlinked', { branch: 'feat/free', worktreePath: resolve('/free/path') });
    const check = (id: string, task: string, branch: string, path: string, callers: string[] = [PARENT]) =>
      registry.checkAttachTarget(id, task, branch, path, callers);
    expect(check('missing', 'TASK_2026_584', 'feat/shared', linked.worktreePath)).toEqual({ ok: false, reason: 'not-registered' });
    expect(check('linked', 'TASK_2026_584', 'feat/shared', linked.worktreePath, ['other'])).toEqual({ ok: false, reason: 'other-parent' });
    expect(check('linked', 'TASK_2026_584', 'feat/other', linked.worktreePath)).toEqual({ ok: false, reason: 'branch-differs' });
    expect(check('linked', 'TASK_2026_584', 'feat/shared', resolve('/another/path'))).toEqual({ ok: false, reason: 'worktree-differs' });
    expect(check('linked', 'TASK_2026_585', 'feat/shared', linked.worktreePath)).toEqual({ ok: false, reason: 'task-differs' });
    expect(check('unlinked', 'TASK_2026_584', 'feat/free', unlinked.worktreePath)).toEqual({ ok: true, record: unlinked, taskUnrecorded: true });
    // The legacy lookup never admits a record without a task id.
    expect(registry.findAttachTarget('unlinked', 'TASK_2026_584', 'feat/free', unlinked.worktreePath, [PARENT])).toBeUndefined();
    expect(check('unlinked', 'TASK_2026_584', 'feat/free', unlinked.worktreePath, ['other'])).toEqual({ ok: false, reason: 'other-parent' });
  });
  it('matches an alias of a registered worktree by its real path', () => {
    const workspace = mkdtempSync(join(tmpdir(), 'ptah-child-registry-'));
    const alias = `${workspace}-alias`;
    let linked = false;
    try {
      symlinkSync(workspace, alias, process.platform === 'win32' ? 'junction' : 'dir');
      linked = true;
      const registry = new SessionChildRegistry();
      const child = addChild(registry, 'alias', {
        taskId: 'TASK_2026_584',
        branch: 'feat/shared',
        worktreePath: realpathSync(workspace),
      });
      expect(registry.findAttachTarget('alias', 'TASK_2026_584', 'feat/shared', alias, [PARENT])).toBe(child);
      expect(registry.findByCwd(alias)).toBe(child);
    } finally {
      if (linked) unlinkSync(alias);
      rmSync(workspace, { recursive: true, force: true });
    }
  });
  it('refreshes the cached cwd key if a record moves', () => {
    const registry = new SessionChildRegistry();
    addChild(registry, 'moving');
    const movedPath = resolve('/ws-worktrees/moved');
    registry.update('moving', { worktreePath: movedPath });
    expect(registry.findUniqueUnboundByCwd(movedPath)?.childSessionId).toBe('moving');
    expect(registry.findUniqueUnboundByCwd(resolve('/ws-worktrees/moving'))).toBeUndefined();
  });
  describe('succession', () => {
    it('replaces a live child without consuming another slot and preserves links', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', { sdkSessionId: 'sdk-a' });
      const pair = registry.succeed('a', record('b', { sdkSessionId: 'sdk-b' }), 'continued', 't1');
      expect(registry.liveCount()).toBe(1);
      expect(registry.reserveSlot(1)).toBeNull();
      expect(pair.predecessor).toMatchObject({ terminalStatus: 'handed-off', succeededBy: 'b', endReason: 'continued', endedAt: 't1' });
      expect(pair.successor).toMatchObject({ succeeds: 'a', successionCount: 1 });
      expect(registry.get('sdk-b')?.childSessionId).toBe('b');
      expect(registry.markEnded('a', 'stopped', 'late')).toBe(pair.predecessor);
    });

    it('rejects unknown or ended predecessors and a duplicate successor id', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a');
      expect(() => registry.succeed('missing', record('b'), 'x')).toThrow();
      expect(() => registry.succeed('a', record('a'), 'x')).toThrow();
      registry.markEnded('a', 'stopped', 'x');
      expect(() => registry.succeed('a', record('b'), 'x')).toThrow();
    });

    it('reverts the pair and cleans the successor SDK index', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a');
      registry.succeed('a', record('b', { sdkSessionId: 'sdk-b' }), 'x');
      const reserveWaiter = jest.fn(() => registry.reserveSlot(1));
      registry.onSlotReleased(reserveWaiter);
      expect(registry.revertSuccession('a', 'wrong')).toBeUndefined();
      expect(registry.revertSuccession('a', 'b')).toMatchObject({ childSessionId: 'a' });
      expect(registry.get('a')?.terminalStatus).toBeUndefined();
      expect(registry.get('a')?.succeededBy).toBeUndefined();
      expect(registry.get('b')).toBeUndefined();
      expect(registry.get('sdk-b')).toBeUndefined();
      expect(registry.liveCount()).toBe(1);
      expect(registry.resolveLatest('a')?.childSessionId).toBe('a');
      expect(reserveWaiter).not.toHaveBeenCalled();
      expect(registry.reserveSlot(1)).toBeNull();
      registry.remove('a');
      expect(reserveWaiter).toHaveBeenCalledTimes(1);
      expect(reserveWaiter.mock.results[0]?.value).toMatchObject({ id: expect.any(Number) });
    });

    it('resolves a three-child chain from tab and SDK ids', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', { sdkSessionId: 'sdk-a' });
      registry.succeed('a', record('b'), 'x');
      registry.succeed('b', record('c'), 'x');
      expect(registry.resolveLatest('a')?.childSessionId).toBe('c');
      expect(registry.resolveLatest('sdk-a')?.childSessionId).toBe('c');
      expect(registry.get('c')?.successionCount).toBe(2);
      expect(registry.resolveLatest('missing')).toBeUndefined();
    });
  });
  describe('slot reservation', () => {
    it('allows more than five live children when max is 0', () => {
      const registry = new SessionChildRegistry();
      for (let index = 0; index < 6; index++) {
        addChild(registry, `child-${index}`);
      }
      expect(registry.liveCount()).toBe(6);
      expect(registry.reserveSlot(0)).not.toBeNull();
    });

    it('refuses the second of two racing reservations when the cap is 1', () => {
      const registry = new SessionChildRegistry();

      const first = registry.reserveSlot(1);
      const second = registry.reserveSlot(1);

      expect(first).not.toBeNull();
      expect(second).toBeNull();
    });

    it('counts live children and outstanding reservations together', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a');

      expect(registry.reserveSlot(2)).not.toBeNull();
      expect(registry.reserveSlot(2)).toBeNull();
    });

    it('frees the slot when a reservation is released, and release is idempotent', () => {
      const registry = new SessionChildRegistry();
      const reservation = registry.reserveSlot(1);
      if (!reservation) throw new Error('expected a reservation');

      registry.release(reservation);
      registry.release(reservation);

      expect(registry.reserveSlot(1)).not.toBeNull();
      expect(registry.reserveSlot(1)).toBeNull();
    });

    it('consumes the reservation on add, so the slot is held by the child', () => {
      const registry = new SessionChildRegistry();
      const reservation = registry.reserveSlot(1);
      if (!reservation) throw new Error('expected a reservation');

      registry.add(record('a'), reservation);

      expect(registry.liveCount()).toBe(1);
      expect(registry.reserveSlot(1)).toBeNull();
      // A consumed reservation cannot be spent twice.
      expect(() => registry.add(record('b'), reservation)).toThrow(
        /not outstanding/,
      );
    });

    it('frees the slot when the child ends', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a');
      registry.markEnded('a', 'stopped', 'stopped-by-parent');

      expect(registry.liveCount()).toBe(0);
      expect(registry.reserveSlot(1)).not.toBeNull();
    });

    it('refuses a duplicate child id', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a');
      const reservation = registry.reserveSlot(5);
      if (!reservation) throw new Error('expected a reservation');

      expect(() => registry.add(record('a'), reservation)).toThrow(
        /already exists/,
      );
    });
  });

  describe('lookups', () => {
    it('finds a child by its tab id and, once bound, by its SDK id', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'tab-1');

      expect(registry.get('sdk-1')).toBeUndefined();
      registry.bindSdkSessionId('tab-1', 'sdk-1');

      expect(registry.get('tab-1')?.sdkSessionId).toBe('sdk-1');
      expect(registry.get('sdk-1')?.childSessionId).toBe('tab-1');
      expect(registry.get(' tab-1 ')?.childSessionId).toBe('tab-1');
      expect(registry.get(undefined)).toBeUndefined();
    });

    it('re-binding the SDK id drops the old index entry', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'tab-1', { sdkSessionId: 'sdk-old' });

      registry.bindSdkSessionId('tab-1', 'sdk-new');

      expect(registry.get('sdk-old')).toBeUndefined();
      expect(registry.get('sdk-new')?.childSessionId).toBe('tab-1');
    });

    it('finds a child by cwd regardless of trailing separators', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', { worktreePath: resolve('/ws-worktrees/a') });

      expect(
        registry.findByCwd(`${resolve('/ws-worktrees/a')}/`)?.childSessionId,
      ).toBe('a');
      expect(
        registry.findByCwd(resolve('/ws-worktrees/a/../a'))?.childSessionId,
      ).toBe('a');
      expect(registry.findByCwd(resolve('/ws-worktrees/b'))).toBeUndefined();
      expect(registry.findByCwd(undefined)).toBeUndefined();
    });

    it('strips a long run of mixed trailing separators, and only trailing ones', () => {
      const registry = new SessionChildRegistry();
      const worktree = resolve('/ws-worktrees/a');
      addChild(registry, 'a', { worktreePath: worktree });

      const started = Date.now();
      expect(
        registry.findByCwd(`${worktree}${'/\\'.repeat(20_000)}`)
          ?.childSessionId,
      ).toBe('a');
      // A separator run followed by another character is not trailing; the
      // old `[\\/]+$` regex backtracked quadratically on exactly this input.
      expect(
        registry.findByCwd(`${worktree}${'\\/'.repeat(20_000)}x`),
      ).toBeUndefined();
      expect(Date.now() - started).toBeLessThan(2_000);
    });

    if (process.platform === 'win32') {
      it('matches cwd case-insensitively on Windows', () => {
        const registry = new SessionChildRegistry();
        addChild(registry, 'a', { worktreePath: 'D:\\WS-Worktrees\\A' });

        expect(registry.findByCwd('d:\\ws-worktrees\\a')?.childSessionId).toBe(
          'a',
        );
      });
    }

    it('prefers a live child over an ended one in the same worktree path', () => {
      const registry = new SessionChildRegistry();
      const shared = resolve('/ws-worktrees/same');
      addChild(registry, 'old', { worktreePath: shared });
      registry.markEnded('old', 'ended', 'gone');
      addChild(registry, 'new', { worktreePath: shared });

      expect(registry.findByCwd(shared)?.childSessionId).toBe('new');
    });

    it('returns the owner when two live children share one worktree', () => {
      const registry = new SessionChildRegistry();
      const shared = resolve('/ws-worktrees/shared');
      addChild(registry, 'owner', { worktreePath: shared });
      addChild(registry, 'attached', { worktreePath: shared });
      expect(registry.findByCwd(shared)?.childSessionId).toBe('owner');
      expect(registry.findUniqueUnboundByCwd(shared)).toBeUndefined();
      registry.bindSdkSessionId('owner', 'sdk-owner');
      expect(registry.findUniqueUnboundByCwd(shared)?.childSessionId).toBe('attached');
    });

    it('treats a live child as a child for the depth guard, by either id', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', { sdkSessionId: 'sdk-a' });

      expect(registry.isChild('a')).toBe(true);
      expect(registry.isChild('sdk-a')).toBe(true);
      expect(registry.isChild(PARENT)).toBe(false);
      expect(registry.isChild(undefined)).toBe(false);
    });

    it('still treats an ended child as a child for the depth guard (depth 1)', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', { sdkSessionId: 'sdk-a' });

      registry.markEnded('a', 'stopped', 'stopped-by-parent');

      expect(registry.isChild('a')).toBe(true);
      expect(registry.isChild('sdk-a')).toBe(true);
      expect(registry.live()).toHaveLength(0);
    });

    it('lists the children of a parent by tab id or SDK id', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', { parentSdkSessionId: PARENT_SDK });
      addChild(registry, 'b');
      addChild(registry, 'c', { parentSessionId: 'someone-else' });

      expect(
        registry.childrenOf([PARENT]).map((r) => r.childSessionId),
      ).toEqual(['a', 'b']);
      // A parent resumed in a new tab is known only by its SDK id.
      expect(
        registry
          .childrenOf(['new-tab', PARENT_SDK])
          .map((r) => r.childSessionId),
      ).toEqual(['a']);
      expect(registry.childrenOf([undefined, ''])).toEqual([]);
    });
  });

  describe('reparent (handoff adoption)', () => {
    const SUCCESSOR = '33333333-2222-4333-8444-555555555555';
    const SUCCESSOR_SDK = '44444444-2222-4333-8444-555555555555';

    it('moves the child to the new parent and clears the old parent SDK id', () => {
      const registry = new SessionChildRegistry();
      const before = addChild(registry, 'a', {
        parentSdkSessionId: PARENT_SDK,
      });

      const after = registry.reparent('a', SUCCESSOR, undefined);

      expect(after).not.toBe(before);
      expect(after?.parentSessionId).toBe(SUCCESSOR);
      expect(after && 'parentSdkSessionId' in after).toBe(false);
      expect(registry.childrenOf([PARENT, PARENT_SDK])).toEqual([]);
      expect(
        registry.childrenOf([SUCCESSOR]).map((r) => r.childSessionId),
      ).toEqual(['a']);
      // The old reference is untouched: records are replaced, never mutated.
      expect(before.parentSessionId).toBe(PARENT);
    });

    it('records the new parent SDK id when given', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a');

      registry.reparent('a', SUCCESSOR, SUCCESSOR_SDK);

      expect(registry.get('a')).toMatchObject({
        parentSessionId: SUCCESSOR,
        parentSdkSessionId: SUCCESSOR_SDK,
      });
      expect(
        registry.childrenOf([SUCCESSOR_SDK]).map((r) => r.childSessionId),
      ).toEqual(['a']);
    });

    it('returns undefined for an unknown child or a blank parent, changing nothing', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a');

      expect(registry.reparent('missing', SUCCESSOR, undefined)).toBeUndefined();
      expect(registry.reparent('a', '  ', undefined)).toBeUndefined();
      expect(registry.get('a')?.parentSessionId).toBe(PARENT);
    });
  });

  describe('counters and updates', () => {
    it('counts delivered and refused reports and keeps the last refused summary', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a');

      registry.markReportDelivered('a');
      registry.markReportRefused('a', 'first');
      registry.markReportRefused('a', 'second');

      const child = registry.get('a');
      expect(child?.reportsDelivered).toBe(1);
      expect(child?.reportsRefused).toBe(2);
      expect(child?.lastRefusedReport).toBe('second');
      expect(registry.markReportDelivered('missing')).toBeUndefined();
    });

    it('replaces the record on update and clears a field set to undefined', () => {
      const registry = new SessionChildRegistry();
      const before = addChild(registry, 'a');

      registry.update('a', {
        pendingPermission: {
          toolName: 'Bash',
          description: 'curl',
          deniesAt: '2026-10-01T10:01:00.000Z',
        },
        turnsSettled: 2,
      });
      expect(registry.get('a')?.pendingPermission?.toolName).toBe('Bash');

      const after = registry.update('a', { pendingPermission: undefined });
      expect(after).toBeDefined();
      expect('pendingPermission' in (after as object)).toBe(false);
      expect(after?.turnsSettled).toBe(2);
      // The earlier reference is untouched.
      expect(before.turnsSettled).toBe(0);
    });

    it('keeps the SDK index consistent when update changes the SDK id', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', { sdkSessionId: 'sdk-1' });

      registry.update('a', { sdkSessionId: 'sdk-2' });

      expect(registry.get('sdk-1')).toBeUndefined();
      expect(registry.get('sdk-2')?.childSessionId).toBe('a');
    });

    it('marks a child ended once; the first status and reason win', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', {
        pendingPermission: {
          toolName: 'Bash',
          description: 'x',
          deniesAt: '2026-10-01T10:01:00.000Z',
        },
      });

      registry.markEnded('a', 'stopped', 'stopped-by-parent', 't1', 'user-stop');
      registry.markEnded('a', 'ended', 'ended outside the spawner', 't2', 'stream-exit');

      const child = registry.get('a');
      expect(child?.terminalStatus).toBe('stopped');
      expect(child?.endReason).toBe('stopped-by-parent');
      expect(child?.endedAt).toBe('t1');
      expect(child?.endCause).toBe('user-stop');
      expect(child?.pendingPermission).toBeUndefined();
    });

    it('removes a child entirely on rollback', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'a', { sdkSessionId: 'sdk-a' });

      expect(registry.remove('a')).toBe(true);
      expect(registry.remove('a')).toBe(false);
      expect(registry.get('a')).toBeUndefined();
      expect(registry.get('sdk-a')).toBeUndefined();
      expect(registry.liveCount()).toBe(0);
    });

    it('removeEnded refuses live or unknown children and cleans bySdkId and endedOrder for ended ones', () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'live', { sdkSessionId: 'sdk-live' });
      addChild(registry, 'ended', { sdkSessionId: 'sdk-ended' });
      registry.markEnded('ended', 'ended', 'done', 't1', 'user-stop');

      expect(registry.removeEnded('missing')).toBe(false);
      expect(registry.removeEnded('live')).toBe(false);
      expect(registry.get('live')).toBeDefined();
      expect(registry.get('sdk-live')).toBeDefined();

      expect(registry.removeEnded('ended')).toBe(true);
      expect(registry.removeEnded('ended')).toBe(false);
      expect(registry.get('ended')).toBeUndefined();
      expect(registry.get('sdk-ended')).toBeUndefined();
      expect(registry.isChild('ended')).toBe(false);
    });
  });

  describe('pruning', () => {
    it(`keeps at most ${SESSION_CHILD_ENDED_HISTORY_SIZE} ended records and never prunes live ones`, () => {
      const registry = new SessionChildRegistry();
      addChild(registry, 'live');
      const total = SESSION_CHILD_ENDED_HISTORY_SIZE + 5;
      for (let i = 0; i < total; i++) {
        addChild(registry, `e${i}`, { sdkSessionId: `sdk-e${i}` });
        registry.markEnded(`e${i}`, 'ended', 'done');
      }

      expect(registry.get('live')).toBeDefined();
      // The five oldest are gone, together with their SDK index entries.
      for (let i = 0; i < 5; i++) {
        expect(registry.get(`e${i}`)).toBeUndefined();
        expect(registry.get(`sdk-e${i}`)).toBeUndefined();
      }
      expect(registry.get(`e${total - 1}`)).toBeDefined();
      expect(registry.childrenOf([PARENT])).toHaveLength(
        SESSION_CHILD_ENDED_HISTORY_SIZE + 1,
      );
      expect(registry.live().map((r) => r.childSessionId)).toEqual(['live']);
    });

    it(`pins the ended-history bound at 20; a pruned child is no longer known (attributed or depth-guarded)`, () => {
      expect(SESSION_CHILD_ENDED_HISTORY_SIZE).toBe(20);

      const registry = new SessionChildRegistry();
      for (let i = 0; i <= SESSION_CHILD_ENDED_HISTORY_SIZE; i++) {
        addChild(registry, `e${i}`);
        registry.markEnded(`e${i}`, 'ended', 'done');
      }

      // The 21st ended record pushed the oldest out of the history.
      expect(registry.isChild('e0')).toBe(false);
      expect(registry.get('e0')).toBeUndefined();
      expect(registry.isChild('e1')).toBe(true);
      expect(registry.childrenOf([PARENT])).toHaveLength(
        SESSION_CHILD_ENDED_HISTORY_SIZE,
      );
    });

    it('prunes to an explicit bound on demand', () => {
      const registry = new SessionChildRegistry();
      for (let i = 0; i < 3; i++) {
        addChild(registry, `e${i}`);
        registry.markEnded(`e${i}`, 'ended', 'done');
      }

      registry.pruneEnded(1);

      expect(registry.get('e0')).toBeUndefined();
      expect(registry.get('e1')).toBeUndefined();
      expect(registry.get('e2')).toBeDefined();
    });
  });

  describe('pending starts (TASK_2026_932 E2)', () => {
    it('lists a pending start by parent without counting it or exposing it to get', () => {
      const registry = new SessionChildRegistry();
      registry.addPending(record('p1', { parentSdkSessionId: PARENT_SDK }));
      expect(registry.pendingOf([PARENT_SDK]).map((r) => r.childSessionId)).toEqual(['p1']);
      expect(registry.pendingOf(['someone-else'])).toEqual([]);
      expect(registry.get('p1')).toBeUndefined();
      expect(registry.childrenOf([PARENT])).toEqual([]);
      expect(registry.liveCount()).toBe(0);
    });

    it('replaces the pending start when the full record is added', () => {
      const registry = new SessionChildRegistry();
      registry.addPending(record('p1'));
      addChild(registry, 'p1');
      expect(registry.pendingOf([PARENT])).toEqual([]);
      expect(registry.get('p1')).toBeDefined();
    });

    it('retains a failed registered startup while releasing its live slot and allowing history clear', () => {
      const registry = new SessionChildRegistry();
      const released = jest.fn();
      const removed = jest.fn();
      registry.onSlotReleased(released);
      registry.onRemoved(removed);
      const child = addChild(registry, 'p1');
      const rollback = [{ step: 'delete-branch', ok: false }] as const;
      registry.finishPending('p1', 'failed', 'disk full', {
        ...child,
        startup: { kind: 'failed', detail: 'disk full', refusal: 'worktree-failed', rollback },
      }, rollback);
      expect(registry.childrenOf([PARENT])).toMatchObject([
        { childSessionId: 'p1', terminalStatus: 'failed', rollback },
      ]);
      expect(registry.liveCount()).toBe(0);
      expect(released).toHaveBeenCalledTimes(1);
      expect(registry.removeEnded('p1')).toBe(true);
      expect(removed).toHaveBeenCalledWith('p1');
    });

    it('removes a pending start and refuses a duplicate id', () => {
      const registry = new SessionChildRegistry();
      registry.addPending(record('p1'));
      expect(() => registry.addPending(record('p1'))).toThrow('already exists');
      expect(registry.removePending('p1')).toBe(true);
      expect(registry.removePending('p1')).toBe(false);
      expect(registry.pendingOf([PARENT])).toEqual([]);
    });
  });

  it('marks a cwd-inferred SDK binding until the child confirms it (TASK_2026_2298)', () => {
    const registry = new SessionChildRegistry();
    addChild(registry, 'a');
    expect(registry.bindSdkSessionId('a', 'sdk-a', { inferred: true })?.sdkSessionIdInferred).toBe(true);
    expect(registry.bindSdkSessionId('a', 'sdk-a', { inferred: true })?.sdkSessionIdInferred).toBe(true);
    expect(registry.bindSdkSessionId('a', 'sdk-a')?.sdkSessionIdInferred).toBeUndefined();
    expect(registry.get('sdk-a')?.childSessionId).toBe('a');
    expect(registry.bindSdkSessionId('a', 'sdk-b')?.sdkSessionIdInferred).toBeUndefined();
  });
});

it('retains the slot and notice through a live pause and clears pause on end', () => {
  const registry = new SessionChildRegistry();
  const notice = {
    actor: 'ptah-budget', action: 'paused', reason: 'runtime-cap', nextStep: 'review-live-agent',
  } as const;
  addChild(registry, 'paused-child');
  expect(registry.markPaused('paused-child', notice)).toBe(true);
  expect(registry.markPaused('paused-child', notice)).toBe(false);
  expect(registry.live()).toMatchObject([{ paused: true, notice }]);
  expect(registry.reserveSlot(1)).toBeNull();
  registry.clearPause('paused-child');
  expect(registry.get('paused-child')?.notice).toBeUndefined();
  expect(registry.get('paused-child')?.paused).toBeUndefined();
  expect(registry.markPaused('paused-child', notice)).toBe(true);
  expect(registry.markEnded('paused-child', 'stopped', 'explicit stop'))
    .toMatchObject({ terminalStatus: 'stopped', notice });
  expect(registry.get('paused-child')?.paused).toBeUndefined();
});
