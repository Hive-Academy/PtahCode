// Load the harness before the spawner so its filesystem mocks apply.
import { makeHarness, PARENT } from './session-spawner.service.spec';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import { SessionId } from '@ptah-extension/shared';
import {
  DEFERRED_TAB_CLOSE_MAX_ATTEMPTS,
  DEFERRED_TAB_CLOSE_RETRY_MS,
} from './session-child-close';
import { SESSION_CHILD_GRACE_MS } from './session-spawner.service';

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

async function setup() {
  const h = makeHarness();
  const closeTabs = jest
    .fn()
    .mockImplementation(
      async (
        targets: readonly { tabId: string; checkSessionId?: string | null }[],
      ) =>
        targets.map((t) =>
          'checkSessionId' in t
            ? { tabId: t.tabId, outcome: 'skipped', reason: 'safe-to-close' }
            : { tabId: t.tabId, outcome: 'closed' as const },
        ),
    );
  h.scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
    useValue: { closeTabs },
  });
  return { ...h, closeTabs };
}

describe('SessionSpawnerService.close and closeForTask (P6)', () => {
  it('closes a quiet live child in one step: ends it, clears registry, closes tab, keeps worktree/branch', async () => {
    const h = await setup();
    const child = await h.startChild({
      taskId: 'TASK_2026_584',
      branch: 'feat/close-quiet',
    });

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toEqual({
      ok: true,
      childSessionId: child.childSessionId,
      label: child.label,
      alreadyFinished: false,
      cleared: true,
      tab: { outcome: 'closed' },
    });
    expect(h.registry.get(child.childSessionId)).toBeUndefined();
    expect(h.closeTabs).toHaveBeenCalledWith([
      { tabId: child.childSessionId, sessionId: null },
    ]);
    expect(h.provisioner.rollback).not.toHaveBeenCalled();
  });

  it('closes an already-finished child, clearing registry and closing its tab', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/already-finished' });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'stopped',
    );

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toEqual({
      ok: true,
      childSessionId: child.childSessionId,
      label: child.label,
      alreadyFinished: true,
      cleared: true,
      tab: { outcome: 'closed' },
    });
    expect(h.registry.get(child.childSessionId)).toBeUndefined();
  });

  it('preserves a resumed session and a pending completion delivery', async () => {
    const h = await setup();
    const { childSessionId } = await h.startChild({ branch: 'feat/resumed' });
    const query = { callerSessionId: PARENT, childSessionId };
    await h.spawner.stop(query);
    h.active.add(childSessionId);
    await expect(h.spawner.close(query)).resolves.toMatchObject({
      ok: false,
      reason: 'live-turn',
    });
    expect(h.registry.get(childSessionId)).toBeDefined();
    const next = await h.startChild({ branch: 'feat/delivering' });
    h.notifier.signalSessionChild.mockReturnValueOnce(
      new Promise<never>(() => {}),
    );
    h.turnEnded(next.childSessionId);
    await flush();
    await expect(
      h.spawner.close({ ...query, childSessionId: next.childSessionId }),
    ).resolves.toMatchObject({ ok: false, reason: 'held-completion' });
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  it('keeps ownership stable and suppresses new turn delivery during a quiet stop', async () => {
    const h = await setup();
    const { childSessionId } = await h.startChild({ branch: 'feat/stopping' });
    let finishStop!: () => void;
    h.adapter.interruptSession.mockImplementationOnce(
      (id) =>
        new Promise<void>((resolve) => {
          finishStop = () => {
            h.active.delete(id);
            resolve();
          };
        }),
    );

    const closing = h.spawner.close({
      callerSessionId: PARENT,
      childSessionId,
    });
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      childSessionId,
      'parent-stop',
    );
    expect(
      h.registry.reparent(childSessionId, 'successor', undefined),
    ).toBeUndefined();
    expect(h.registry.get(childSessionId)?.parentSessionId).toBe(PARENT);
    h.turnEnded(childSessionId);
    await flush();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();

    finishStop();
    await expect(closing).resolves.toMatchObject({ ok: true, cleared: true });
  });

  it('refuses unattributed caller, unknown child, and non-owned child', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/ownership' });

    await expect(
      h.spawner.close({
        callerSessionId: undefined,
        childSessionId: child.childSessionId,
      }),
    ).resolves.toMatchObject({ ok: false, reason: 'unattributed-caller' });

    await expect(
      h.spawner.close({
        callerSessionId: PARENT,
        childSessionId: 'missing-id',
      }),
    ).resolves.toMatchObject({ ok: false, reason: 'unknown-child' });

    await expect(
      h.spawner.close({
        callerSessionId: '00000000-0000-4000-8000-000000000099',
        childSessionId: child.childSessionId,
      }),
    ).resolves.toMatchObject({ ok: false, reason: 'not-a-child-of-caller' });

    expect(h.registry.get(child.childSessionId)).toBeDefined();
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  it('refuses when the child has a live turn (generating phase)', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/live-turn' });
    h.phases.set(child.childSessionId, 'generating');

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({ ok: false, reason: 'live-turn' });
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  it('refuses when the child has queued follow-up messages', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/queued' });
    (
      h.adapter as { listQueuedFollowUps?: (id: SessionId) => unknown[] }
    ).listQueuedFollowUps = jest.fn((id: SessionId) =>
      id === child.childSessionId
        ? [{ id: 'q-1', prompt: 'next', queuedAt: 1 }]
        : [],
    );

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({ ok: false, reason: 'queued-messages' });
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  it('refuses when the child tab has unsent input and leaves the child live', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/unsent' });
    h.closeTabs.mockResolvedValueOnce([
      {
        tabId: child.childSessionId,
        outcome: 'skipped',
        reason: 'unsent-input',
      },
    ]);

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({ ok: false, reason: 'unsent-input' });
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
  });

  it('refuses when the child has a pending permission request', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/perm' });
    h.registry.update(child.childSessionId, {
      pendingPermission: {
        toolName: 'Bash',
        description: 'run',
        deniesAt: '2026-01-01T00:00:00.000Z',
      },
    });

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({ ok: false, reason: 'pending-permission' });
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  it('refuses when the child has a pending handoff or retiring succession', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/handoff' });
    h.spawner['retiring'].add(child.childSessionId);

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({ ok: false, reason: 'pending-handoff' });
    expect(h.registry.get(child.childSessionId)).toBeDefined();
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  it('refuses when the child has a held completion', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/held' });
    h.registry.update(child.childSessionId, {
      heldCompletion: {
        heldSince: '2026-01-01T00:00:00.000Z',
        envelope: {
          childSessionId: child.childSessionId,
          turn: 1,
          verdict: 'delivered',
          text: 'done',
        },
      },
    });

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({ ok: false, reason: 'held-completion' });
    expect(h.registry.get(child.childSessionId)).toBeDefined();
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  describe('with only a quiet completion to hand over', () => {
    const quietHeld = (childSessionId: string) => ({
      heldSince: '2026-01-01T00:00:00.000Z',
      quiet: true as const,
      envelope: {
        childSessionId,
        turn: 2,
        verdict: 'delivered' as const,
        text:
          '<agent-lane-completed agent-id="c" agent="a" cli="ptah-session">\nsettled\n' +
          'Not new, written after the report: Late note\n</agent-lane-completed>',
      },
    });

    it('closes at the first call and hands the note over exactly once', async () => {
      const h = await setup();
      const { childSessionId } = await h.startChild({ branch: 'feat/quiet' });
      h.registry.update(childSessionId, {
        heldCompletion: quietHeld(childSessionId),
      });

      expect(
        await h.spawner.close({ callerSessionId: PARENT, childSessionId }),
      ).toMatchObject({ ok: true, cleared: true, tab: { outcome: 'closed' } });

      const handed = h.spawner.takeHeldCompletions(PARENT);
      expect(handed).toHaveLength(1);
      expect(handed[0].text).toContain('Late note');
      expect(h.registry.get(childSessionId)).toBeUndefined();
      expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);
      expect(h.spawner.takeQuietCarried(PARENT)).toEqual([]);
    });

    it('keeps the note when the close is refused', async () => {
      const h = await setup();
      const { childSessionId } = await h.startChild({ branch: 'feat/quiet' });
      h.registry.update(childSessionId, { quietCarry: 'Late note' });
      h.closeTabs.mockResolvedValueOnce([
        { tabId: childSessionId, outcome: 'skipped', reason: 'unsent-input' },
      ]);

      expect(
        await h.spawner.close({ callerSessionId: PARENT, childSessionId }),
      ).toMatchObject({ ok: false, reason: 'unsent-input' });
      expect(h.spawner.takeHeldCompletions(PARENT)[0].text).toContain(
        'Late note',
      );
      expect(h.registry.get(childSessionId)).toBeDefined();
    });

    it('keeps the note for the next notice after a close without a tool reply, also when that notice fails', async () => {
      const h = await setup();
      const { childSessionId } = await h.startChild({
        taskId: 'TASK_2026_584',
        branch: 'feat/quiet',
      });
      h.registry.update(childSessionId, { quietCarry: 'Late note' });
      const mainRoot = h.registry.get(childSessionId)?.workspaceRoot ?? '';

      expect(
        await h.spawner.closeForTask({
          taskId: 'TASK_2026_584',
          branch: '',
          mainRoot,
        }),
      ).toMatchObject({ closed: [childSessionId], skipped: [] });

      const taken = h.spawner.takeQuietCarried(PARENT);
      expect(taken).toMatchObject([{ childSessionId, text: 'Late note' }]);
      h.spawner.restoreQuietCarried(PARENT, taken);
      expect(h.spawner.takeQuietCarried(PARENT)).toEqual(taken);
      expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([]);
      expect(h.registry.get(childSessionId)).toBeUndefined();
    });
  });

  it('keeps a finished child registered when its tab has unsent input', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/finished-unsent' });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    h.closeTabs.mockResolvedValueOnce([
      {
        tabId: child.childSessionId,
        outcome: 'skipped',
        reason: 'unsent-input',
      },
    ]);

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toMatchObject({ ok: false, reason: 'unsent-input' });
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'stopped',
    );
  });

  it('retains the child if the renderer cannot check for unsent input', async () => {
    const h = await setup();
    const { childSessionId } = await h.startChild({
      branch: 'feat/no-renderer',
    });
    h.closeTabs.mockResolvedValueOnce([
      { tabId: childSessionId, outcome: 'unavailable' },
    ]);
    await expect(
      h.spawner.close({ callerSessionId: PARENT, childSessionId }),
    ).resolves.toMatchObject({ ok: false, reason: 'still-active' });
    expect(h.registry.get(childSessionId)).toMatchObject({ childSessionId });
    expect(h.registry.get(childSessionId)?.terminalStatus).toBeUndefined();
  });

  it('does not close a linked orchestrator with children of its own', async () => {
    const h = await setup();
    const parent = await h.startChild({ branch: 'feat/orchestrator' });
    const worker = await h.startChild({ branch: 'feat/worker' });
    h.registry.reparent(
      worker.childSessionId,
      parent.childSessionId,
      undefined,
    );
    const result = await h.spawner.closeForTask({
      taskId: 'TASK_2026_584',
      branch: parent.branch,
      mainRoot: parent.workspaceRoot,
    });
    expect(result.skipped).toEqual([
      { sessionId: parent.childSessionId, reason: 'still-active' },
    ]);
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  it('serializes close requests and detects a handoff during the renderer round trip', async () => {
    const h = await setup();
    const { childSessionId } = await h.startChild({
      branch: 'feat/close-race',
    });
    const query = { callerSessionId: PARENT, childSessionId };
    const first = h.spawner.close(query);
    const duplicate = h.spawner.close(query);
    h.spawner['retiring'].add(childSessionId);
    await expect(first).resolves.toMatchObject({
      ok: false,
      reason: 'pending-handoff',
    });
    await expect(duplicate).resolves.toMatchObject({
      ok: false,
      reason: 'still-active',
    });
    expect(h.closeTabs).toHaveBeenCalledTimes(1);
    expect(h.closeTabs).toHaveBeenCalledWith([
      { tabId: childSessionId, checkSessionId: null },
    ]);
    expect(h.registry.get(childSessionId)).toMatchObject({ childSessionId });
    expect(h.registry.get(childSessionId)?.terminalStatus).toBeUndefined();
  });

  it('ignores another workspace and a branch reused by a different task', async () => {
    const h = await setup();
    const child = await h.startChild({
      taskId: 'TASK_2026_001',
      branch: 'feat/reused',
    });
    const query = {
      taskId: 'TASK_2026_001',
      branch: child.branch,
      mainRoot: '/other',
    };
    await h.spawner.closeForTask(query);
    await h.spawner.closeForTask({ ...query, mainRoot: '' });
    await h.spawner.closeForTask({
      ...query,
      mainRoot: child.workspaceRoot,
      taskId: 'TASK_2026_584',
    });
    expect(h.closeTabs).not.toHaveBeenCalled();
    expect(h.registry.get(child.childSessionId)).toBeDefined();
  });

  it('schedules a deferred tab close when a finished child tab reports live-turn and closes it once the turn settles', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/deferred-tab' });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    h.closeTabs
      .mockResolvedValueOnce([
        {
          tabId: child.childSessionId,
          outcome: 'skipped',
          reason: 'live-turn',
        },
      ])
      .mockResolvedValueOnce([
        { tabId: child.childSessionId, outcome: 'closed' },
      ]);

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(result).toEqual({
      ok: true,
      childSessionId: child.childSessionId,
      label: child.label,
      alreadyFinished: true,
      cleared: true,
      tab: { outcome: 'deferred' },
    });
    expect(h.closeTabs).toHaveBeenCalledTimes(1);

    // Turning the retry timer (or receiving turn-ended) retries and closes the tab.
    jest.advanceTimersByTime(DEFERRED_TAB_CLOSE_RETRY_MS);
    await flush();
    expect(h.closeTabs).toHaveBeenCalledTimes(2);
    expect(
      h.spawner['sessionCloser']?.hasDeferredTab(child.childSessionId),
    ).toBe(false);
  });

  it('retries a deferred tab close immediately when turnEnded arrives and stops cleanly after max attempts', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/deferred-turn-event' });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    h.closeTabs
      .mockResolvedValueOnce([
        {
          tabId: child.childSessionId,
          outcome: 'skipped',
          reason: 'live-turn',
        },
      ])
      .mockResolvedValueOnce([
        { tabId: child.childSessionId, outcome: 'closed' },
      ]);

    const result = await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(result).toMatchObject({ ok: true, tab: { outcome: 'deferred' } });

    h.turnEnded(child.childSessionId);
    await flush();
    expect(h.closeTabs).toHaveBeenCalledTimes(2);
    expect(
      h.spawner['sessionCloser']?.hasDeferredTab(child.childSessionId),
    ).toBe(false);

    // Bounded retry stops after max attempts if the tab remains stuck.
    const stuck = await h.startChild({ branch: 'feat/deferred-stuck' });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: stuck.childSessionId,
    });
    h.closeTabs.mockResolvedValue([
      { tabId: stuck.childSessionId, outcome: 'skipped', reason: 'live-turn' },
    ]);
    await h.spawner.close({
      callerSessionId: PARENT,
      childSessionId: stuck.childSessionId,
    });
    for (let i = 0; i < DEFERRED_TAB_CLOSE_MAX_ATTEMPTS + 2; i++) {
      jest.advanceTimersByTime(DEFERRED_TAB_CLOSE_RETRY_MS);
      await flush();
    }
    expect(
      h.spawner['sessionCloser']?.hasDeferredTab(stuck.childSessionId),
    ).toBe(true);
    h.closeTabs
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { tabId: stuck.childSessionId, outcome: 'closed' },
      ]);
    h.turnEnded(stuck.childSessionId);
    await flush();
    jest.advanceTimersByTime(DEFERRED_TAB_CLOSE_RETRY_MS);
    await flush();
    expect(
      h.spawner['sessionCloser']?.hasDeferredTab(stuck.childSessionId),
    ).toBe(false);
  });

  it('closes a deferred tab when the renderer returns after the turn retry budget', async () => {
    const h = await setup();
    const { childSessionId } = await h.startChild({
      branch: 'feat/renderer-return',
    });
    h.closeTabs
      .mockResolvedValueOnce([
        { tabId: childSessionId, outcome: 'skipped', reason: 'safe-to-close' },
      ])
      .mockResolvedValue([{ tabId: childSessionId, outcome: 'unavailable' }]);
    await expect(
      h.spawner.close({ callerSessionId: PARENT, childSessionId }),
    ).resolves.toMatchObject({ ok: true, tab: { outcome: 'deferred' } });

    for (
      let attempt = 0;
      attempt < DEFERRED_TAB_CLOSE_MAX_ATTEMPTS + 1;
      attempt++
    ) {
      jest.advanceTimersByTime(30_000);
      await flush();
    }
    expect(h.closeTabs).toHaveBeenCalledTimes(
      DEFERRED_TAB_CLOSE_MAX_ATTEMPTS + 3,
    );
    h.closeTabs.mockResolvedValue([
      { tabId: childSessionId, outcome: 'closed' },
    ]);
    jest.advanceTimersByTime(30_000);
    await flush();
    expect(h.spawner['sessionCloser']?.hasDeferredTab(childSessionId)).toBe(
      false,
    );
  });

  it('closeForTask closes only linked children (by taskId or branch), skips busy linked children, and leaves unlinked children untouched', async () => {
    const h = await setup();
    const linkedFinished = await h.startChild({
      taskId: 'TASK_2026_584',
      branch: 'feat/linked-finished',
    });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: linkedFinished.childSessionId,
    });

    const linkedByBranch = await h.startChild({
      branch: 'feat/linked-merged',
    });
    h.active.delete(linkedByBranch.childSessionId);
    h.sessionEnd.notifyAll({
      sessionId: linkedByBranch.childSessionId,
      workspaceRoot: linkedByBranch.workspaceRoot,
      cause: 'user-stop',
    });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);

    const linkedBusy = await h.startChild({
      taskId: 'TASK_2026_584',
      branch: 'feat/linked-busy',
    });
    h.phases.set(linkedBusy.childSessionId, 'generating');

    const unlinkedFinished = await h.startChild({
      taskId: 'TASK_2026_001',
      branch: 'feat/other-task',
    });
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: unlinkedFinished.childSessionId,
    });

    const result = await h.spawner.closeForTask({
      taskId: 'TASK_2026_584',
      branch: 'feat/linked-merged',
      mainRoot: linkedFinished.workspaceRoot,
    });

    expect(result.closed).toEqual([
      linkedFinished.childSessionId,
      linkedByBranch.childSessionId,
    ]);
    expect(result.deferred).toEqual([]);
    expect(result.skipped).toEqual([
      { sessionId: linkedBusy.childSessionId, reason: 'live-turn' },
    ]);
    expect(h.registry.get(linkedFinished.childSessionId)).toBeUndefined();
    expect(h.registry.get(linkedByBranch.childSessionId)).toBeUndefined();
    expect(h.registry.get(linkedBusy.childSessionId)).toBeDefined();
    expect(h.registry.get(unlinkedFinished.childSessionId)).toBeDefined();
  });

  it('ptah_session_stop remains unchanged: stops the child without clearing the registry or closing its tab', async () => {
    const h = await setup();
    const child = await h.startChild({ branch: 'feat/stop-unchanged' });

    const stopped = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });

    expect(stopped).toMatchObject({
      ok: true,
      alreadyEnded: false,
      child: { childSessionId: child.childSessionId, status: 'stopped' },
    });
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'stopped',
    );
    expect(h.closeTabs).not.toHaveBeenCalled();
  });
});
