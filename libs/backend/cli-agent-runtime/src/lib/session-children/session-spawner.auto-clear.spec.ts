// Load the harness before the spawner so its filesystem mocks apply.
import { makeHarness, PARENT } from './session-spawner.service.spec';
import { CLI_AGENT_RUNTIME_TOKENS } from '../di/tokens';
import type { SessionChildCompletionDelivery } from './session-spawner.port';
import { SESSION_CHILD_GRACE_MS } from './session-spawner.service';

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

async function setup(enabled = true) {
  const config = { 'agentSessions.autoClearFinished': enabled };
  const h = makeHarness({ config });
  const closeTabs = jest.fn().mockResolvedValue([]);
  h.scope.register(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, { useValue: { closeTabs } });
  const clear = jest.spyOn(h.spawner, 'clearFinishedAndCloseTabs');
  const { childSessionId: id, workspaceRoot } = await h.startChild();
  const envelope = { childSessionId: id, turn: 1, text: 'done', verdict: 'delivered' } as const;
  const success = { delivered: true, parentSessionId: PARENT, envelope } as const;
  h.notifier.signalSessionChild.mockResolvedValue(success);
  const stop = () => h.spawner.stop({ callerSessionId: PARENT, childSessionId: id });
  const end = () => {
    h.active.delete(id);
    h.sessionEnd.notifyAll({ sessionId: id, workspaceRoot, cause: 'user-stop' });
    jest.advanceTimersByTime(SESSION_CHILD_GRACE_MS);
  };
  return { ...h, config, id, clear, closeTabs, success, stop, end };
}

function expectRetained(h: Awaited<ReturnType<typeof setup>>) {
  expect(h.registry.get(h.id)?.terminalStatus).toBeDefined();
  expect(h.clear).not.toHaveBeenCalled();
  expect(h.closeTabs).not.toHaveBeenCalled();
}

describe('automatic cleanup of delivered child sessions', () => {
  it('leaves delivered children alone when disabled', async () => {
    const h = await setup(false);
    h.turnEnded(h.id);
    await flush();
    h.end();
    await flush();
    expect(h.registry.get(h.id)?.terminalStatus).toBe('ended');
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('reads the setting again at grace expiry and closes only the delivered child', async () => {
    const h = await setup(false);
    const sibling = await h.startChild({ branch: 'feat/sibling' });
    await h.spawner.stop({ callerSessionId: PARENT, childSessionId: sibling.childSessionId });
    h.turnEnded(h.id);
    await flush();
    expect(h.registry.get(h.id)?.lastCompletion).toMatchObject({ delivered: true });
    expect(h.clear).not.toHaveBeenCalled();
    h.config['agentSessions.autoClearFinished'] = true;
    h.end();
    await flush();
    expect(h.clear).toHaveBeenCalledWith({
      callerSessionId: PARENT, childSessionIds: [h.id], closeTabs: true,
    });
    expect(h.closeTabs).toHaveBeenCalledWith([{ tabId: h.id, sessionId: null }]);
    expect(h.registry.get(h.id)).toBeUndefined();
    expect(h.registry.get(sibling.childSessionId)).toBeDefined();
  });

  it('waits for late delivery and ignores a duplicate check', async () => {
    const h = await setup();
    let deliver!: (result: SessionChildCompletionDelivery) => void;
    h.notifier.signalSessionChild.mockReturnValueOnce(new Promise(resolve => { deliver = resolve; }));
    h.turnEnded(h.id);
    h.end();
    await flush();
    expect(h.registry.get(h.id)?.terminalStatus).toBe('ended');
    expect(h.clear).not.toHaveBeenCalled();
    deliver(h.success);
    await Promise.resolve();
    const snapshot = h.registry.get(h.id);
    if (!snapshot) throw new Error('expected a terminal record before asynchronous cleanup');
    await h.spawner['maybeAutoClearDelivered'](snapshot);
    expect(h.registry.get(h.id)).toBeUndefined();
    expect(h.clear).toHaveBeenCalledTimes(1);
    expect(h.closeTabs).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'no-deliverable', 'unverified', 'stopped'] as const)(
    'keeps a delivered %s verdict', async verdict => {
      const h = await setup();
      h.notifier.signalSessionChild.mockResolvedValueOnce({
        ...h.success, envelope: { ...h.success.envelope, verdict },
      });
      h.turnEnded(h.id);
      await flush();
      h.end();
      await flush();
      expectRetained(h);
    },
  );

  it.each(['held only', 'paused', 'awaiting permission'])(
    'retains a held result after release and collection (%s)', async blocker => {
      const h = await setup();
      h.notifier.signalSessionChild.mockResolvedValueOnce({
        delivered: false, reason: 'parent-session-not-active', envelope: h.success.envelope,
      });
      h.turnEnded(h.id);
      await flush();
      if (blocker === 'paused') h.registry.update(h.id, { paused: true });
      if (blocker === 'awaiting permission') {
        h.registry.update(h.id, { pendingPermission: { toolName: 'Bash', description: 'run', deniesAt: '' } });
      }
      h.end();
      await flush();
      expectRetained(h);
      expect(h.spawner['runtimes'].has(h.id)).toBe(false);
      expect(h.spawner.takeHeldCompletions(PARENT)).toEqual([h.success.envelope]);
      await flush();
      expect(h.registry.get(h.id)).toMatchObject({ lastCompletion: { delivered: true }, autoClearBlocked: true });
      expectRetained(h);
    },
  );

  it('retains a prompt resolved by the interrupt before stop returns', async () => {
    const h = await setup();
    h.turnEnded(h.id);
    await flush();
    h.registry.update(h.id, { pendingPermission: { toolName: 'Bash', description: 'run', deniesAt: '' } });
    h.adapter.interruptSession.mockImplementationOnce(async id => {
      h.registry.update(id, { pendingPermission: undefined });
      h.active.delete(id);
    });
    await h.stop();
    expect(h.adapter.interruptSession).toHaveBeenCalled();
    expect(h.registry.get(h.id)?.autoClearBlocked).toBe(true);
    expectRetained(h);
  });

  it('keeps the previous success when the parent cancels a newer unsettled turn', async () => {
    const h = await setup();
    h.turnEnded(h.id);
    await flush();
    h.startGenerating(h.id);
    const stop = h.stop();
    h.phases.delete(h.id);
    await stop;
    await flush();
    expect(h.registry.get(h.id)).toMatchObject({
      turnsSettled: 1, endCause: 'parent-stop', lastCompletion: { delivered: true },
    });
    expectRetained(h);
  });

  it.each(['succeededBy', 'held', 'parent-stop', 'internal-abort', 'workspace-close'] as const)(
    'keeps an otherwise successful terminal record with %s', async blocker => {
      const h = await setup(false);
      h.turnEnded(h.id);
      await flush();
      h.end();
      await flush();
      const child = h.registry.get(h.id);
      if (!child) throw new Error('expected a completed child');
      expect(child.lastCompletion?.delivered).toBe(true);
      expect(child.autoClearBlocked).toBeUndefined();
      h.registry.removeEnded(h.id);
      const row = {
        ...child,
        ...(blocker === 'succeededBy' ? { succeededBy: 'successor' }
          : blocker === 'held' ? { heldCompletion: { heldSince: 'now', envelope: h.success.envelope } }
          : { endCause: blocker }),
      };
      h.registry.restoreStartup(row);
      h.config['agentSessions.autoClearFinished'] = true;
      await h.spawner['maybeAutoClearDelivered'](row);
      expectRetained(h);
    },
  );

  it.each([
    'blocked', 'awaiting-permission', 'undelivered', 'new turn', 'new parent',
    'pending work', 'succession', 'startup', 'retirement', 'handoff owner',
  ])(
    'keeps a child with %s at grace expiry', async reason => {
      const h = await setup();
      h.turnEnded(h.id);
      await flush();
      expect(h.clear).not.toHaveBeenCalled();
      switch (reason) {
        case 'blocked':
          h.registry.update(h.id, { paused: true });
          break;
        case 'awaiting-permission':
          h.registry.update(h.id, { pendingPermission: { toolName: 'Bash', description: 'run', deniesAt: '' } });
          break;
        case 'undelivered':
          h.registry.update(h.id, { lastCompletion: { verdict: 'delivered', turn: 1, delivered: false } });
          break;
        case 'new turn':
          h.registry.update(h.id, { turnsSettled: 2 });
          break;
        case 'new parent':
          h.registry.reparent(h.id, '33333333-4444-4555-8666-777777777777', undefined);
          break;
        case 'pending work':
          h.phases.set(h.id, 'awaiting-background');
          break;
        case 'startup':
          h.registry.update(h.id, { startup: { kind: 'provisioning', stage: 'provider' } });
          break;
        case 'retirement':
          h.spawner['retiring'].add(h.id);
          break;
        case 'handoff owner': {
          const runtime = h.spawner['runtimes'].get(h.id);
          if (runtime) runtime.handoffOwner = { runtime: 'claude-sdk', id: 'owner' };
          break;
        }
        case 'succession': {
          const runtime = h.spawner['runtimes'].get(h.id);
          if (runtime) runtime.succeeding = true;
          break;
        }
      }
      h.end();
      await flush();
      expectRetained(h);
      if (reason === 'blocked' || reason === 'awaiting-permission') {
        const ended = h.registry.get(h.id);
        if (!ended) throw new Error('missing terminal record');
        expect(ended.autoClearBlocked).toBe(true);
        await h.spawner['maybeAutoClearDelivered'](ended);
        expectRetained(h);
      }
    },
  );

  it.each(['failed', 'handed-off', 'ended'] as const)('keeps a %s row with a live runtime', async status => {
    const h = await setup();
    h.turnEnded(h.id);
    h.active.delete(h.id);
    h.registry.markEnded(h.id, status, 'test', undefined, 'user-stop');
    await flush();
    expect(h.clear).not.toHaveBeenCalled();
    if (status !== 'ended') {
      h.spawner['releaseResources'](h.id);
      await flush();
      expect(h.clear).not.toHaveBeenCalled();
    }
  });

  it('rechecks identity after the last pending-work probe', async () => {
    const h = await setup();
    h.turnEnded(h.id);
    await flush();
    Object.assign(h.adapter, { listQueuedFollowUps: () => {
      h.registry.update(h.id, { turnsSettled: 2 });
      return [];
    } });
    h.end();
    await flush();
    expect(h.registry.get(h.id)?.turnsSettled).toBe(2);
    expect(h.clear).not.toHaveBeenCalled();
  });

  it('contains a rejected clear even when the diagnostic sink throws', async () => {
    const h = await setup(false);
    h.turnEnded(h.id);
    await flush();
    h.end();
    await flush();
    const child = h.registry.get(h.id);
    if (!child) throw new Error('missing terminal record');
    h.config['agentSessions.autoClearFinished'] = true;
    h.clear.mockRejectedValueOnce(new Error('cleanup unavailable'));
    const sink = jest.spyOn(h.spawner['output'], 'appendLine').mockImplementationOnce(() => {
      throw new Error('output disposed');
    });
    await expect(h.spawner['maybeAutoClearDelivered'](child)).resolves.toBeUndefined();
    expect(sink).toHaveBeenCalledWith(expect.stringContaining('cleanup unavailable'));
    expect(h.registry.get(h.id)).toBe(child);
    expect(h.closeTabs).not.toHaveBeenCalled();
  });

  it('logs cleanup errors without rejecting settlement', async () => {
    const h = await setup();
    h.clear.mockRejectedValueOnce(new Error('cleanup unavailable'));
    h.turnEnded(h.id);
    await flush();
    h.end();
    await flush();
    expect(h.lines.join(' ')).toContain('cleanup unavailable');
  });
});
