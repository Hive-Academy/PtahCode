import { denySessionSpawnerHandoffAccess } from './__fixtures__/session-spawner-fs-access';
import {
  SDK_TOKENS,
  SessionAdmissionRefusedError,
} from '@ptah-extension/agent-sdk';
import {
  PLATFORM_TOKENS,
  type LiveChatSessionResolver,
} from '@ptah-extension/platform-core';
import { makeHarness, PARENT } from './session-spawner.service.spec';

// The spawner looks for the handoff file with real file I/O, which fake timers
// and a microtask flush cannot settle. The file is absent in every case here.
denySessionSpawnerHandoffAccess();

const flush = async (): Promise<void> => {
  for (let i = 0; i < 50; i++) await Promise.resolve();
};

const requestHandoff = (
  h: ReturnType<typeof makeHarness>,
  childSessionId: string,
) =>
  h.spawner.succeed({
    callerSessionId: childSessionId,
    handoffPath: 'HANDOFF.md',
    prompt: 'Continue the task',
  });

describe('SessionSpawnerService succession', () => {
  it('hands off a provider-native child through its bound runtime', async () => {
    const closer = { close: jest.fn().mockResolvedValue({ kind: 'closed' }) };
    const h = makeHarness({ closer });
    const child = await h.startChild();
    const id = child.childSessionId;
    const nativeId = '11111111-aaaa-4bbb-8ccc-222222222222';
    const resolver: LiveChatSessionResolver = {
      resolve: () => ({
        kind: 'resolved',
        session: {
          runtime: 'codex-app-server',
          sessionId: nativeId,
          tabId: id,
        },
      }),
    };
    const closeSession = jest.fn().mockResolvedValue(undefined);
    h.scope.registerInstance(
      PLATFORM_TOKENS.LIVE_CHAT_SESSION_RESOLVER,
      resolver,
    );
    h.scope.registerInstance(SDK_TOKENS.CODEX_CHAT_ADAPTER, { closeSession });
    h.readLiveWork.mockReturnValue(undefined);

    const result = await requestHandoff(h, id);
    if (!result.ok) throw new Error('handoff should start');
    h.phases.set(id, 'idle');
    expect(
      h.spawner.retireAcknowledgedPredecessor(result.successor.childSessionId),
    ).toBe('retired');
    await flush();
    expect(closeSession).toHaveBeenCalledWith(nativeId);
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    expect(closer.close).toHaveBeenCalledTimes(1);
  });

  it('refuses live SDK work in a child handoff and rechecks work at retirement', async () => {
    const closer = { close: jest.fn().mockResolvedValue({ kind: 'closed' }) };
    const h = makeHarness({ closer });
    const child = await h.startChild();
    const id = child.childSessionId;
    h.readLiveWork.mockReturnValue(['child-agent']);
    expect(await requestHandoff(h, id)).toMatchObject({
      ok: false,
      refusal: 'live-work',
      detail: expect.stringContaining('child-agent'),
    });
    expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();

    h.readLiveWork.mockReturnValue([]);
    const result = await requestHandoff(h, id);
    if (!result.ok) throw new Error('handoff should start');
    h.phases.set(id, 'idle');
    h.readLiveWork.mockReturnValue(['child-shell']);
    expect(
      h.spawner.retireAcknowledgedPredecessor(result.successor.childSessionId),
    ).toBe('awaiting-work');
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    expect(closer.close).not.toHaveBeenCalled();

    h.readLiveWork.mockReturnValue([]);
    jest.advanceTimersByTime(1_000);
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(id, 'parent-stop');
    expect(closer.close).toHaveBeenCalledTimes(1);
  });

  it('closes only the retired predecessor after stop resolves', async () => {
    const closer = { close: jest.fn().mockResolvedValue({ kind: 'closed' }) };
    const h = makeHarness({
      config: { 'agentSessions.maxRuntimeMinutes': 5 },
      closer,
    });
    let finishStop: (() => void) | undefined;
    h.adapter.interruptSession.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve;
        }),
    );
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.phases.set(child.childSessionId, 'idle');
    jest.advanceTimersByTime(5 * 60_000);
    await flush();
    await requestHandoff(h, child.childSessionId);
    h.turnEnded(child.childSessionId);
    await flush();
    const successor = h.registry.resolveLatest(child.childSessionId);
    expect(closer.close).not.toHaveBeenCalled();
    expect(h.registry.liveCount()).toBe(1);
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'handed-off',
    );
    expect(
      h.registry.get(successor!.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.active.has(successor!.childSessionId)).toBe(true);
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      child.childSessionId,
      'parent-stop',
    );
    expect(h.adapter.interruptSession).not.toHaveBeenCalledWith(
      successor!.childSessionId,
      expect.anything(),
    );
    finishStop?.();
    await flush();
    expect(closer.close).toHaveBeenCalledTimes(1);
    expect(closer.close).toHaveBeenCalledWith(
      child.childSessionId,
      h.registry.get(child.childSessionId)?.sdkSessionId,
    );
    expect(closer.close).not.toHaveBeenCalledWith(
      successor!.childSessionId,
      expect.anything(),
    );
  });

  it('writes the limit of a successor under the successor session id', async () => {
    const metadataStore = {
      get: jest.fn().mockResolvedValue(null),
      setChildLimit: jest.fn().mockResolvedValue('written'),
    };
    const h = makeHarness({ metadataStore });
    h.parentLevel.value = 'ask';
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.phases.set(child.childSessionId, 'idle');
    jest.advanceTimersByTime(5 * 60_000);
    await flush();
    await requestHandoff(h, child.childSessionId);
    h.turnEnded(child.childSessionId);
    await flush();
    const successor = h.registry.resolveLatest(child.childSessionId);
    expect(successor?.childSessionId).not.toBe(child.childSessionId);
    metadataStore.setChildLimit.mockClear();
    const successorSdkId = 'bbbbbbbb-1111-4222-8333-cccccccccccc';

    h.idResolved.notifyAll({
      tabId: successor?.childSessionId as string,
      realSessionId: successorSdkId,
      timestamp: 2,
    });
    await flush();

    expect(metadataStore.setChildLimit).toHaveBeenCalledTimes(1);
    const [sessionId, limit] = metadataStore.setChildLimit.mock.calls[0];
    expect(sessionId).toBe(successorSdkId);
    expect(limit).toMatchObject({ version: 1, level: 'ask' });
  });

  it.each([{ kind: 'blocked', code: 'unsent-input' }, { kind: 'absent' }])(
    'keeps succession when close returns $kind',
    async (result) => {
      const closer = { close: jest.fn().mockResolvedValue(result) };
      const h = makeHarness({
        config: { 'agentSessions.maxRuntimeMinutes': 5 },
        closer,
      });
      const child = await h.startChild();
      h.markRan(child.childSessionId);
      h.phases.set(child.childSessionId, 'idle');
      jest.advanceTimersByTime(5 * 60_000);
      await flush();
      await requestHandoff(h, child.childSessionId);
      h.turnEnded(child.childSessionId);
      await flush();
      expect(h.registry.liveCount()).toBe(1);
      expect(closer.close).toHaveBeenCalledTimes(1);
      expect(h.lines.join('\n')).toContain(result.kind);
      if (result.kind === 'blocked')
        expect(h.lines.join('\n')).toContain(result.code);
    },
  );

  it.each(['absent', 'throws'] as const)(
    'keeps succession when closer is %s',
    async (mode) => {
      const closer =
        mode === 'throws'
          ? { close: jest.fn().mockRejectedValue(new Error('close failed')) }
          : undefined;
      const h = makeHarness({
        config: { 'agentSessions.maxRuntimeMinutes': 5 },
        ...(closer ? { closer } : {}),
      });
      const child = await h.startChild();
      h.markRan(child.childSessionId);
      h.phases.set(child.childSessionId, 'idle');
      jest.advanceTimersByTime(5 * 60_000);
      await flush();
      await requestHandoff(h, child.childSessionId);
      h.turnEnded(child.childSessionId);
      await flush();
      expect(h.registry.liveCount()).toBe(1);
      expect(h.lines.join('\n')).toContain(
        mode === 'throws' ? 'predecessor close failed' : 'closer absent',
      );
    },
  );

  it.each([
    'user-stop',
    'parent-stop',
    'workspace-close',
    'host-shutdown',
  ] as const)(
    'ends %s without a successor and records how to find the work',
    async (cause) => {
      const h = makeHarness();
      const child = await h.startChild();
      h.markRan(child.childSessionId);
      h.active.delete(child.childSessionId);
      h.sessionEnd.notifyAll({
        sessionId: child.childSessionId,
        workspaceRoot: child.worktreePath,
        cause,
      });
      jest.advanceTimersByTime(30_000);
      await flush();
      expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
        'ended',
      );
      expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
      expect(h.agents.adoptLanes).toHaveBeenCalledWith(
        expect.any(Array),
        PARENT,
      );
      expect(h.logger.info).toHaveBeenCalledWith(
        expect.stringContaining(child.worktreePath),
      );
      expect(h.logger.info).toHaveBeenCalledWith(
        expect.stringContaining(child.branch),
      );
      expect(h.logger.info).toHaveBeenCalledWith(
        expect.stringContaining(child.childSessionId),
      );
    },
  );

  it.each([
    'stream-exit',
    'provider-error',
    'config-reinit',
    'compaction-abort',
    'unknown',
  ] as const)('starts a recovery successor for %s', async (cause) => {
    const closer = { close: jest.fn().mockResolvedValue({ kind: 'closed' }) };
    const h = makeHarness({ closer });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.active.delete(child.childSessionId);
    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: child.worktreePath,
      cause,
    });
    jest.advanceTimersByTime(30_000);
    await flush();
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'handed-off',
    );
    expect(closer.close).toHaveBeenCalledTimes(1);
    expect(closer.close).toHaveBeenCalledWith(
      child.childSessionId,
      h.registry.get(child.childSessionId)?.sdkSessionId,
    );
    expect(h.registry.resolveLatest(child.childSessionId)?.worktreePath).toBe(
      child.worktreePath,
    );
    expect(h.host.startChildSession.mock.calls[1][0].prompt).toContain(
      `previous session ended unexpectedly (${cause})`,
    );
    if (cause === 'unknown')
      expect(h.lines.join('\n')).toContain('unknown cause');
  });

  it('ends after recovery successor start fails and moves lanes to parent', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.active.delete(child.childSessionId);
    (h.host.startChildSession as jest.Mock).mockResolvedValueOnce({
      started: false,
      error: 'provider failed',
    });
    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: child.worktreePath,
      cause: 'provider-error',
    });
    jest.advanceTimersByTime(30_000);
    await flush();
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe('ended');
    expect(h.registry.get(child.childSessionId)?.endReason).toContain(
      'automatic successor failed: provider failed',
    );
    expect(h.agents.adoptLanes).toHaveBeenCalledWith(expect.any(Array), PARENT);
    expect(h.provisioner.rollback).not.toHaveBeenCalled();
  });

  it('ends an unexpected session when its succession limit is zero', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxSuccessions': 0 } });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.active.delete(child.childSessionId);
    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: child.worktreePath,
      cause: 'stream-exit',
    });
    jest.advanceTimersByTime(30_000);
    await flush();
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe('ended');
    expect(h.registry.get(child.childSessionId)?.endReason).toContain(
      'max successions reached',
    );
    expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
  });

  it('warns before the cap without ending or interrupting the child', async () => {
    const h = makeHarness({
      config: {
        'agentSessions.maxRuntimeMinutes': 5,
        'agentSessions.runtimeWarnLeadMinutes': 1,
      },
    });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.phases.set(child.childSessionId, 'generating');
    jest.advanceTimersByTime(4 * 60_000);
    await flush();
    expect(h.adapter.sendMessageToSession).toHaveBeenCalledWith(
      child.childSessionId,
      expect.stringContaining(
        'This session has run for about 4 minutes. This is advice, not a stop.',
      ),
      expect.objectContaining({
        origin: expect.objectContaining({ kind: 'peer', name: 'Ptah host' }),
      }),
    );
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    jest.advanceTimersByTime(5 * 60_000);
    await flush();
    expect(h.adapter.sendMessageToSession).toHaveBeenCalledTimes(2);
    expect(h.adapter.sendMessageToSession).toHaveBeenLastCalledWith(
      child.childSessionId,
      expect.stringContaining('has run for about 9 minutes'),
      expect.anything(),
    );
  });

  it('leaves an idle child without pending work alone past the cap', async () => {
    const h = makeHarness({
      config: {
        'agentSessions.maxRuntimeMinutes': 5,
        'agentSessions.runtimeWarnLeadMinutes': 1,
      },
    });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    h.phases.set(child.childSessionId, 'idle');
    const before = h.registry.get(child.childSessionId);
    jest.advanceTimersByTime(11 * 60_000);
    await flush();
    expect(h.adapter.sendMessageToSession).not.toHaveBeenCalled();
    expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
    expect(h.registry.get(child.childSessionId)).toEqual(before);
    expect(h.adapter.interruptCurrentTurn).not.toHaveBeenCalled();
    expect(h.lines.join('\n')).toContain(
      'runtime warning skipped: idle without pending work',
    );
  });

  it('keeps a busy child running past the cap and former grace period', async () => {
    const h = makeHarness({
      config: {
        'agentSessions.maxRuntimeMinutes': 5,
        'agentSessions.runtimeWarnLeadMinutes': 1,
        'agentSessions.handoffGraceMinutes': 1,
      },
    });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const sdkSessionId = h.registry.get(child.childSessionId)?.sdkSessionId;
    h.phases.set(child.childSessionId, 'generating');
    jest.advanceTimersByTime(5 * 60_000);
    jest.advanceTimersByTime(60_000);
    await flush();

    const record = h.registry.get(child.childSessionId);
    expect(record?.terminalStatus).toBeUndefined();
    expect(record?.paused).toBeUndefined();
    expect(record?.notice).toBeUndefined();
    expect(
      h.dispositions.lookup({ tabId: child.childSessionId }),
    ).toBeUndefined();
    expect(h.dispositions.lookup({ sdkSessionId })).toBeUndefined();
    expect(h.adapter.sendMessageToSession.mock.calls).toEqual([
      [
        child.childSessionId,
        expect.stringContaining('Do not stop mid-task'),
        expect.anything(),
      ],
    ]);
    expect(h.active.has(child.childSessionId)).toBe(true);
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    expect(h.adapter.interruptCurrentTurn).not.toHaveBeenCalled();
    expect(h.adapter.endSession).not.toHaveBeenCalled();
    expect(h.agents.adoptLanes).not.toHaveBeenCalled();
    expect(h.provisioner.rollback).not.toHaveBeenCalled();
    expect(h.notifier.signalSessionChild).not.toHaveBeenCalled();
    expect(h.host.startChildSession).toHaveBeenCalledTimes(1);

    h.turnEnded(child.childSessionId);
    await flush();
    expect(h.notifier.signalSessionChild).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ status: 'completed' }),
    );
    expect(h.registry.get(child.childSessionId)?.paused).toBeUndefined();
    expect(await requestHandoff(h, child.childSessionId)).toMatchObject({
      ok: true,
    });
    expect(h.host.startChildSession).toHaveBeenCalledTimes(2);
  });

  it.each([5, 6])(
    'delivers a parent send at minute %s without changing the reminder schedule',
    async (minute) => {
      const h = makeHarness({
        config: {
          'agentSessions.maxRuntimeMinutes': 5,
          'agentSessions.runtimeWarnLeadMinutes': 1,
        },
      });
      const child = await h.startChild();
      const id = child.childSessionId;
      h.markRan(id);
      h.phases.set(id, 'generating');
      const sdkSessionId = h.registry.get(id)?.sdkSessionId;
      jest.advanceTimersByTime(minute * 60_000);
      await flush();
      expect(h.registry.get(id)?.paused).toBeUndefined();

      expect(
        await h.spawner.send({
          callerSessionId: PARENT,
          childSessionId: id,
          message: 'Continue with the tests',
          mode: 'queue',
        }),
      ).toMatchObject({ delivered: true });
      expect(h.adapter.sendMessageToSession).toHaveBeenCalledWith(
        id,
        'Continue with the tests',
        expect.anything(),
      );
      expect(h.registry.get(id)?.paused).toBeUndefined();
      expect(h.registry.get(id)?.notice).toBeUndefined();
      expect(h.dispositions.lookup({ tabId: id })).toBeUndefined();
      expect(h.dispositions.lookup({ sdkSessionId })).toBeUndefined();

      jest.advanceTimersByTime((9 - minute) * 60_000 - 1);
      expect(h.registry.get(id)?.paused).toBeUndefined();
      jest.advanceTimersByTime(1);
      await flush();
      expect(h.registry.get(id)?.paused).toBeUndefined();
      expect(h.adapter.sendMessageToSession).toHaveBeenLastCalledWith(
        id,
        expect.stringContaining('has run for about 9 minutes'),
        expect.anything(),
      );
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    },
  );

  describe('a failed send keeps the pause', () => {
    async function pausedChild() {
      const h = makeHarness({
        config: { 'agentSessions.maxSuccessions': 0 },
      });
      const child = await h.startChild();
      const id = child.childSessionId;
      h.markRan(id);
      const sdkSessionId = h.registry.get(id)?.sdkSessionId;
      expect(await requestHandoff(h, id)).toMatchObject({
        refusal: 'max-successions-reached',
      });
      await flush();
      expect(h.registry.get(id)?.paused).toBe(true);
      return { h, id, sdkSessionId };
    }

    function expectStillPaused(
      h: ReturnType<typeof makeHarness>,
      id: string,
      sdkSessionId: string | undefined,
    ) {
      expect(h.registry.get(id)?.paused).toBe(true);
      expect(h.registry.get(id)?.notice).toMatchObject({
        reason: 'succession-limit',
      });
      expect(h.dispositions.lookup({ tabId: id })).toMatchObject({
        phase: 'paused',
      });
      expect(h.dispositions.lookup({ sdkSessionId })).toMatchObject({
        phase: 'paused',
      });
    }

    it('after a refused if-idle send, with no second parent notice', async () => {
      const { h, id, sdkSessionId } = await pausedChild();
      const notices = () =>
        h.adapter.sendMessageToSession.mock.calls.filter(([t]) => t === PARENT)
          .length;
      const before = notices();
      h.adapter.sendMessageToSession.mockRejectedValueOnce(
        new SessionAdmissionRefusedError('busy', id),
      );

      await expect(
        h.spawner.send({
          callerSessionId: PARENT,
          childSessionId: id,
          message: 'm',
          mode: 'if-idle',
        }),
      ).resolves.toMatchObject({ delivered: false, reason: 'busy' });

      expectStillPaused(h, id, sdkSessionId);
      expect(notices()).toBe(before);
      jest.advanceTimersByTime(30 * 60_000);
      await flush();
      expectStillPaused(h, id, sdkSessionId);
      expect(notices()).toBe(before);
      expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    });

    it('after a queued steer whose send fails', async () => {
      const { h, id, sdkSessionId } = await pausedChild();
      h.phases.set(id, 'generating');
      h.adapter.sendMessageToSession.mockRejectedValueOnce(
        new SessionAdmissionRefusedError('busy', id),
      );
      const sends = h.adapter.sendMessageToSession.mock.calls.length;

      await expect(
        h.spawner.send({
          callerSessionId: PARENT,
          childSessionId: id,
          message: 'stop',
          mode: 'steer',
        }),
      ).resolves.toMatchObject({ delivered: false, reason: 'busy' });

      expect(h.adapter.sendMessageToSession.mock.calls.length).toBe(sends + 1);
      expect(h.adapter.interruptCurrentTurn).not.toHaveBeenCalled();
      expectStillPaused(h, id, sdkSessionId);
    });

    it('resumes once when a concurrent send is accepted even if another one fails', async () => {
      const { h, id, sdkSessionId } = await pausedChild();
      let release: (() => void) | undefined;
      h.adapter.sendMessageToSession.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            release = resolve;
          }),
      );
      h.adapter.sendMessageToSession.mockRejectedValueOnce(
        new SessionAdmissionRefusedError('busy', id),
      );
      const first = h.spawner.send({
        callerSessionId: PARENT,
        childSessionId: id,
        message: 'a',
        mode: 'queue',
      });
      const second = h.spawner.send({
        callerSessionId: PARENT,
        childSessionId: id,
        message: 'b',
        mode: 'if-idle',
      });
      await expect(second).resolves.toMatchObject({ delivered: false });
      release?.();
      await expect(first).resolves.toMatchObject({ delivered: true });

      expect(h.registry.get(id)?.paused).toBeUndefined();
      expect(h.dispositions.lookup({ tabId: id })).toBeUndefined();
      expect(h.dispositions.lookup({ sdkSessionId })).toBeUndefined();
    });
  });

  it.each(['end', 'dispose', 'sdk-resume'] as const)(
    'clears both disposition aliases on %s',
    async (action) => {
      const h = makeHarness({
        config: { 'agentSessions.maxSuccessions': 0 },
      });
      const child = await h.startChild();
      const id = child.childSessionId;
      h.markRan(id);
      const sdkSessionId = h.registry.get(id)?.sdkSessionId;
      if (!sdkSessionId) throw new Error('child SDK id was not bound');
      expect(await requestHandoff(h, id)).toMatchObject({
        refusal: 'max-successions-reached',
      });
      await flush();
      expect(h.dispositions.lookup({ tabId: id })?.phase).toBe('paused');
      expect(h.dispositions.lookup({ sdkSessionId })?.phase).toBe('paused');

      if (action === 'dispose') h.spawner.dispose();
      else if (action === 'end') {
        h.active.delete(id);
        h.sessionEnd.notifyAll({
          sessionId: sdkSessionId,
          workspaceRoot: child.worktreePath,
          cause: 'tab-close',
        });
      } else {
        h.idResolved.notifyAll({
          tabId: id,
          realSessionId: sdkSessionId,
          timestamp: Date.now(),
        });
      }
      expect(h.dispositions.lookup({ tabId: id })).toBeUndefined();
      expect(h.dispositions.lookup({ sdkSessionId })).toBeUndefined();
      expect(h.registry.get(id)?.notice).toBeUndefined();
    },
  );

  it('lets a child-requested handoff stay in flight past the former grace period', async () => {
    const h = makeHarness({
      config: {
        'agentSessions.maxRuntimeMinutes': 5,
        'agentSessions.handoffGraceMinutes': 1,
      },
    });
    const child = await h.startChild();
    const id = child.childSessionId;
    h.markRan(id);
    let failStart: () => void = () => undefined;
    h.host.startChildSession.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failStart = () => reject(new Error('start failed'));
        }),
    );
    jest.advanceTimersByTime(5 * 60_000);
    const pending = requestHandoff(h, id);
    await flush();
    expect(h.host.startChildSession).toHaveBeenCalledTimes(2);
    try {
      jest.advanceTimersByTime(60_000);
      await flush();
      expect(h.registry.get(id)?.paused).toBeUndefined();
      expect(
        h.adapter.sendMessageToSession.mock.calls.filter(
          ([target]) => target === PARENT,
        ),
      ).toHaveLength(0);
    } finally {
      failStart();
    }
    expect(await pending).toMatchObject({ refusal: 'session-start-failed' });
    expect(h.registry.get(id)?.notice).toMatchObject({
      reason: 'successor-start-failed',
    });
  });

  it('logs a dropped pause notice and carries it only on paused completions', async () => {
    const h = makeHarness({
      config: { 'agentSessions.maxSuccessions': 0 },
    });
    const child = await h.startChild();
    const id = child.childSessionId;
    h.markRan(id);
    h.active.delete(PARENT);
    expect(await requestHandoff(h, id)).toMatchObject({
      refusal: 'max-successions-reached',
    });
    await flush();
    expect(h.lines.join('\n')).toContain(
      'parent notice dropped: verified parent is inactive',
    );
    h.notifier.signalSessionChild.mockImplementation(
      async (_subject, { turn }) => ({
        delivered: false,
        reason: 'parent-session-not-active',
        envelope: {
          childSessionId: id,
          turn,
          verdict: 'unverified',
          text: 'turn completed',
        },
      }),
    );
    h.turnEnded(id);
    await flush();
    expect(h.registry.get(id)?.heldCompletion?.envelope.notice).toMatchObject({
      action: 'paused',
    });

    h.active.add(PARENT);
    await h.spawner.send({
      callerSessionId: PARENT,
      childSessionId: id,
      message: 'Resume',
      mode: 'queue',
    });
    h.turnEnded(id, { timestamp: 2_000 });
    await flush();
    expect(h.registry.get(id)?.heldCompletion?.envelope.turn).toBe(2);
    expect(h.registry.get(id)?.heldCompletion?.envelope.notice).toBeUndefined();
  });

  it('keeps a successor reachable when its succession allowance is exhausted', async () => {
    const h = makeHarness({ config: { 'agentSessions.maxSuccessions': 1 } });
    const child = await h.startChild();
    const first = await requestHandoff(h, child.childSessionId);
    if (!first.ok) throw new Error(first.detail);
    const id = first.successor.childSessionId;
    expect(await requestHandoff(h, id)).toMatchObject({
      refusal: 'max-successions-reached',
    });
    expect(await requestHandoff(h, id)).toMatchObject({
      refusal: 'max-successions-reached',
    });
    await flush();
    expect(h.registry.get(id)).toMatchObject({
      paused: true,
      notice: { reason: 'succession-limit', measured: 1, limit: 1 },
    });
    expect(h.registry.get(id)?.notice?.unit).toBeUndefined();
    expect(h.registry.get(id)?.terminalStatus).toBeUndefined();
    expect(
      h.adapter.sendMessageToSession.mock.calls.filter(
        ([target]) => target === PARENT,
      ),
    ).toHaveLength(1);
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
  });

  it('escalates a failed successor start and keeps the predecessor live', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    (h.host.startChildSession as jest.Mock).mockResolvedValueOnce({
      started: false,
      error: 'provider failed',
    });
    expect(await requestHandoff(h, child.childSessionId)).toMatchObject({
      refusal: 'session-start-failed',
    });
    await flush();
    expect(h.registry.get(child.childSessionId)).toMatchObject({
      paused: true,
      notice: { reason: 'successor-start-failed' },
    });
    expect(
      h.registry.get(child.childSessionId)?.notice?.measured,
    ).toBeUndefined();
    expect(h.registry.get(child.childSessionId)?.notice?.unit).toBeUndefined();
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.active.has(child.childSessionId)).toBe(true);
    expect(h.adapter.sendMessageToSession).toHaveBeenCalledWith(
      PARENT,
      expect.stringContaining('the successor could not start'),
      expect.anything(),
    );
    expect(h.provisioner.rollback).not.toHaveBeenCalled();
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
  });

  it('keeps the setting sources and reason of the predecessor on the successor', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const result = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'Continue the parser',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.successor).toMatchObject({
      effort: 'high',
      modelSource: 'default',
      effortSource: 'ranking',
      settingReason: { rule: 'router-unavailable', input: 'effort floor high' },
    });
  });

  it('allows a child to request succession and forwards the old id', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const result = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'Continue the parser',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(h.adapter.claimHeldPeerMessages).toHaveBeenCalledWith(
      child.childSessionId,
    );
    expect(h.adapter.sendMessageToSession).not.toHaveBeenCalled();
    const status = h.spawner.status({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
    });
    expect(status.ok).toBe(true);
    if (!status.ok) return;
    expect(status.children[0].childSessionId).toBe(
      result.successor.childSessionId,
    );
    expect(
      await h.spawner.send({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
        mode: 'queue',
        message: 'continue',
      }),
    ).toMatchObject({ delivered: true });
    expect(result.successor.succeeds).toBe(child.childSessionId);
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'handed-off',
    );
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    h.turnEnded(child.childSessionId);
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      child.childSessionId,
      'parent-stop',
    );
    expect(
      await h.spawner.stop({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
      }),
    ).toMatchObject({
      ok: false,
      reason: 'handed-off',
      requestedSessionId: child.childSessionId,
      successorId: result.successor.childSessionId,
    });
    expect(
      await h.spawner.stop({
        callerSessionId: PARENT,
        childSessionId: child.childSessionId,
        followHandoff: true,
      }),
    ).toMatchObject({
      ok: true,
      requestedSessionId: child.childSessionId,
      followed: true,
      alreadyEnded: false,
      child: {
        childSessionId: result.successor.childSessionId,
        status: 'stopped',
      },
    });
  });

  it('replays held messages in order after the successor prompt and never stops successor', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const origin = { kind: 'peer' as const, from: 'parent' };
    h.adapter.claimHeldPeerMessages.mockReturnValueOnce([
      { content: 'one', origin },
      { content: 'two', origin },
    ]);
    const result = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(h.adapter.claimHeldPeerMessages).toHaveBeenCalledWith(
      child.childSessionId,
    );
    expect(
      h.adapter.sendMessageToSession.mock.calls.map((call) => call[1]),
    ).toEqual(['one', 'two']);
    expect(
      h.adapter.sendMessageToSession.mock.calls.every(
        (call) => call[0] === result.successor.childSessionId,
      ),
    ).toBe(true);
    expect(h.adapter.sendMessageToSession.mock.calls[0][2]).toMatchObject({
      origin,
    });
    expect(h.host.startChildSession).toHaveBeenCalledTimes(2);
    expect(
      h.adapter.claimHeldPeerMessages.mock.invocationCallOrder[0],
    ).toBeLessThan(h.host.startChildSession.mock.invocationCallOrder[1]);
    expect(h.host.startChildSession.mock.invocationCallOrder[1]).toBeLessThan(
      h.adapter.sendMessageToSession.mock.invocationCallOrder[0],
    );
    expect(h.adapter.interruptSession).not.toHaveBeenCalledWith(
      result.successor.childSessionId,
      expect.anything(),
    );
  });

  it('keeps replaying after a failed held message and records the loss on the successor', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const origin = { kind: 'peer' as const, from: 'parent' };
    h.adapter.claimHeldPeerMessages.mockReturnValueOnce([
      { content: 'one', origin },
      { content: 'two\n  lost   message', origin, files: ['a.txt'] },
      { content: 'three', origin },
    ]);
    h.adapter.sendMessageToSession.mockImplementation(
      async (_id: string, content: string) => {
        if (content.startsWith('two')) throw new Error('send failed');
        return undefined;
      },
    );
    const result = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const successorId = result.successor.childSessionId;
    const calls = h.adapter.sendMessageToSession.mock.calls;
    expect(calls.map((call) => call[1])).toEqual([
      'one',
      'two\n  lost   message',
      'three',
    ]);
    expect(calls.every((call) => call[0] === successorId)).toBe(true);
    const expected = [{ index: 2, preview: 'two lost message [1 file(s)]' }];
    expect(h.registry.get(successorId)?.undeliveredHeldMessages).toEqual(
      expected,
    );
  });

  it('replays held message files and images unchanged to the successor', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const origin = { kind: 'peer' as const, from: 'parent' };
    const files = ['/tmp/a.txt', '/tmp/b.txt'];
    const images = [{ data: 'AAAA', mediaType: 'image/png' }];
    h.adapter.claimHeldPeerMessages.mockReturnValueOnce([
      { content: 'with attachments', origin, files, images },
    ]);
    const result = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const [id, content, options] = h.adapter.sendMessageToSession.mock.calls[0];
    expect(id).toBe(result.successor.childSessionId);
    expect(content).toBe('with attachments');
    expect(options).toMatchObject({ origin, files, images });
    expect(h.registry.get(id)?.undeliveredHeldMessages).toBeUndefined();
  });

  it('passes the parent live SDK id in the host descriptor and stores it on the successor after parent reparent without SDK id (Defect A)', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const newParentTab = '77777777-8888-4999-8aaa-bbbbbbbbbbbb';
    const newParentSdk = '88888888-9999-4aaa-8bbb-cccccccccccc';
    // Parent hands off: reparent clears parentSdkSessionId before the new parent's SDK id resolves.
    h.registry.reparent(child.childSessionId, newParentTab, undefined);
    expect(
      h.registry.get(child.childSessionId)?.parentSdkSessionId,
    ).toBeUndefined();
    // Later, the new parent's SDK id resolves in lifecycle.
    h.lifecycleIds.set(newParentTab, newParentSdk);

    const result = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue after parent handoff',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const secondCallInput = h.host.startChildSession.mock.calls[1][0];
    expect(secondCallInput.descriptor).toMatchObject({
      parentTabId: newParentTab,
      parentSessionId: newParentSdk,
    });
    expect(
      h.registry.get(result.successor.childSessionId)?.parentSdkSessionId,
    ).toBe(newParentSdk);
  });

  it('retires a tool-driven predecessor after the fallback timer', async () => {
    const closer = { close: jest.fn().mockResolvedValue({ kind: 'closed' }) };
    const h = makeHarness({ closer });
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    const result = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue',
    });
    expect(result.ok).toBe(true);
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    expect(closer.close).not.toHaveBeenCalled();
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(
      child.childSessionId,
      'parent-stop',
    );
    expect(closer.close).toHaveBeenCalledTimes(1);
    expect(closer.close).toHaveBeenCalledWith(
      child.childSessionId,
      h.registry.get(child.childSessionId)?.sdkSessionId,
    );
  });

  it('refuses a caller outside a live child', async () => {
    const h = makeHarness();
    expect(
      await h.spawner.succeed({
        callerSessionId: PARENT,
        handoffPath: '/tmp/HANDOFF.md',
        prompt: 'continue',
      }),
    ).toMatchObject({
      ok: false,
      refusal: 'not-a-live-child',
    });
  });

  it('keeps a tool-driven predecessor live when successor start fails', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    (h.host.startChildSession as jest.Mock).mockResolvedValueOnce({
      started: false,
      error: 'unavailable',
    });
    const result = await h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue',
    });
    expect(result).toMatchObject({
      ok: false,
      refusal: 'session-start-failed',
    });
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.registry.liveCount()).toBe(1);
    expect(h.provisioner.rollback).not.toHaveBeenCalled();
    expect(h.agents.settleLaneAdoption).toHaveBeenCalledWith([], 'reverted');
  });

  it('keeps the predecessor when clear_finished runs during a succession that then fails (review M2)', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    let settleStart: (outcome: {
      started: false;
      error: string;
    }) => void = () => undefined;
    (h.host.startChildSession as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleStart = resolve;
        }),
    );
    const handoff = h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue',
    });
    await flush();
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'handed-off',
    );

    const cleared = h.spawner.clearFinished({ callerSessionId: PARENT });
    expect(cleared).toMatchObject({ ok: true, cleared: [] });
    expect(cleared.ok && cleared.skipped).toContainEqual({
      childSessionId: child.childSessionId,
      reason: 'live',
    });

    settleStart({ started: false, error: 'unavailable' });
    expect(await handoff).toMatchObject({
      ok: false,
      refusal: 'session-start-failed',
    });
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    expect(h.registry.liveCount()).toBe(1);
  });

  const endDuringFailedHandoff = async (
    cause: 'provider-error' | 'user-stop',
  ) => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    let settleStart: (outcome: {
      started: false;
      error: string;
    }) => void = () => undefined;
    (h.host.startChildSession as jest.Mock).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settleStart = resolve;
        }),
    );
    const handoff = h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue',
    });
    await flush();
    h.active.delete(child.childSessionId);
    h.sessionEnd.notifyAll({
      sessionId: child.childSessionId,
      workspaceRoot: child.worktreePath,
      cause,
    });
    settleStart({ started: false, error: 'unavailable' });
    expect(await handoff).toMatchObject({
      ok: false,
      refusal: 'session-start-failed',
    });
    expect(
      h.registry.get(child.childSessionId)?.terminalStatus,
    ).toBeUndefined();
    jest.advanceTimersByTime(30_000);
    await flush();
    return { h, child };
  };

  it('does not start a successor that a parent stop ended during the MCP root retain', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    h.markRan(child.childSessionId);
    let releaseRetain: (value: { registered: boolean }) => void = () =>
      undefined;
    h.registrar.retainRoot.mockImplementationOnce(
      () =>
        new Promise<{ registered: boolean }>((resolve) => {
          releaseRetain = resolve;
        }),
    );
    const starts = (h.host.startChildSession as jest.Mock).mock.calls.length;
    const pending = h.spawner.succeed({
      callerSessionId: child.childSessionId,
      handoffPath: `${child.worktreePath}/HANDOFF.md`,
      prompt: 'continue',
    });
    await flush();
    const successorId = h.registry.get(child.childSessionId)?.succeededBy;
    expect(successorId).toBeDefined();
    const stopped = await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: child.childSessionId,
      followHandoff: true,
    });
    expect(stopped.ok).toBe(true);
    releaseRetain({ registered: true });
    const result = await pending;
    expect(result.ok).toBe(false);
    expect((h.host.startChildSession as jest.Mock).mock.calls.length).toBe(
      starts,
    );
    // The stop stays a stop: the predecessor is not made live again.
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'handed-off',
    );
    expect(h.registry.get(successorId as string)?.terminalStatus).toBe(
      'stopped',
    );
  });

  it('recovers a child whose session ended during a failed handoff', async () => {
    const { h, child } = await endDuringFailedHandoff('provider-error');
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe(
      'handed-off',
    );
    expect(h.host.startChildSession).toHaveBeenCalledTimes(3);
    expect(h.host.startChildSession.mock.calls[2][0].prompt).toContain(
      'previous session ended unexpectedly (provider-error)',
    );
  });

  it('keeps a user stop during a failed handoff as a stop', async () => {
    const { h, child } = await endDuringFailedHandoff('user-stop');
    expect(h.registry.get(child.childSessionId)?.terminalStatus).toBe('ended');
    expect(h.host.startChildSession).toHaveBeenCalledTimes(2);
    expect(h.agents.adoptLanes).toHaveBeenLastCalledWith(
      expect.any(Array),
      PARENT,
    );
  });
});

describe('SessionSpawnerService held messages during a handoff', () => {
  const origin = { kind: 'peer' as const, from: `ptah-session:${PARENT}` };
  type StartOutcome = Awaited<
    ReturnType<ReturnType<typeof makeHarness>['host']['startChildSession']>
  >;

  /** A child with a real held queue, and a handoff that waits in its start. */
  const handingOff = async (
    contents: readonly string[],
    from: string = origin.from,
  ) => {
    const h = makeHarness();
    const child = await h.startChild();
    const id = child.childSessionId;
    h.markRan(id);
    const queue = contents.map((content) => ({
      content,
      origin: { ...origin, from },
    }));
    h.adapter.claimHeldPeerMessages.mockImplementation((target: string) =>
      target === id ? queue.splice(0) : [],
    );
    let finish!: (outcome: StartOutcome) => void;
    let successorId = '';
    h.host.startChildSession.mockImplementationOnce(
      (input: { tabId: string }) => {
        successorId = input.tabId;
        return new Promise<StartOutcome>((resolve) => {
          finish = (outcome) => {
            if (outcome.started) h.active.add(input.tabId);
            resolve(outcome);
          };
        });
      },
    );
    const pending = requestHandoff(h, id);
    await flush();
    expect(successorId).not.toBe('');
    const sent = () =>
      h.adapter.sendMessageToSession.mock.calls.map((call) => [
        call[0],
        call[1],
      ]);
    // The parent also gets the pause notice of a failed handoff.
    const lostNotices = () =>
      sent().filter(
        ([target, content]) =>
          target === PARENT && String(content).includes('held message(s)'),
      );
    return {
      h,
      id,
      queue,
      lostNotices,
      pending,
      successorId,
      sent,
      succeed: () => finish({ started: true, uiAnnounced: true }),
      fail: () => finish({ started: false, error: 'unavailable' } as never),
    };
  };

  it('moves a held message when the turn of the predecessor ends during the successor start', async () => {
    const t = await handingOff(['one', 'two']);
    // The turn ends: the predecessor takes what is still in its queue.
    const ranOnPredecessor = t.queue.splice(0);
    t.queue.push({ content: 'late', origin });
    t.succeed();
    expect((await t.pending).ok).toBe(true);

    expect(ranOnPredecessor).toEqual([]);
    expect(t.sent()).toEqual([
      [t.successorId, 'one'],
      [t.successorId, 'two'],
      [t.successorId, 'late'],
    ]);
    expect(t.h.adapter.sendMessageToSession.mock.calls[0][2]).toMatchObject({
      origin,
    });
    t.h.spawner.dispose();
  });

  it('refuses a send while the handoff runs and delivers it to the started successor', async () => {
    const t = await handingOff([]);
    const send = (childSessionId: string) =>
      t.h.spawner.send({
        callerSessionId: PARENT,
        childSessionId,
        message: 'hello',
        mode: 'queue',
      });
    const refused = {
      delivered: false,
      reason: 'session-ended',
      detail: `child ${t.id} is handing off to ${t.successorId}; send again when the successor has started`,
    };
    await expect(send(t.id)).resolves.toEqual(refused);
    await expect(send(t.successorId)).resolves.toEqual(refused);
    expect(t.h.adapter.sendMessageToSession).not.toHaveBeenCalled();

    t.succeed();
    expect((await t.pending).ok).toBe(true);
    await expect(send(t.id)).resolves.toMatchObject({ delivered: true });
    expect(t.sent()).toEqual([[t.successorId, 'hello']]);
    t.h.spawner.dispose();
  });

  it('accepts a send behind the replayed messages while their turns still wait', async () => {
    const t = await handingOff(['one', 'two']);
    const admit: Array<() => void> = [];
    // A held replay resolves only when its turn is admitted; it is queued at once.
    t.h.adapter.sendMessageToSession.mockImplementation(
      (...args: unknown[]) => {
        const options = args[2] as { onQueued?: () => void } | undefined;
        return new Promise<void>((resolve) => {
          admit.push(resolve);
          options?.onQueued?.();
        });
      },
    );
    t.succeed();
    await flush();
    expect(t.sent()).toEqual([
      [t.successorId, 'one'],
      [t.successorId, 'two'],
    ]);
    const result = await t.h.spawner.send({
      callerSessionId: PARENT,
      childSessionId: t.id,
      message: 'new',
      mode: 'queue',
    });
    expect(result).toMatchObject({ delivered: true });
    // Queued behind the older held messages, never ahead of them.
    expect(t.sent().map(([, text]) => text)).toEqual(['one', 'two', 'new']);
    admit.forEach((resolve) => resolve());
    expect((await t.pending).ok).toBe(true);
    t.h.spawner.dispose();
  });

  it('arms the successor timers while a replayed message still waits for its turn', async () => {
    const t = await handingOff(['one']);
    let admit!: () => void;
    t.h.adapter.sendMessageToSession.mockImplementationOnce(
      (...args: unknown[]) =>
        new Promise<void>((resolve) => {
          admit = resolve;
          (args[2] as { onQueued?: () => void }).onQueued?.();
        }),
    );
    const runtimes = (
      t.h.spawner as unknown as {
        runtimes: Map<
          string,
          {
            runtimeTimer?: unknown;
            warnTimer?: unknown;
            firstTurnTimer?: unknown;
          }
        >;
      }
    ).runtimes;
    t.succeed();
    await flush();
    expect(t.sent()).toEqual([[t.successorId, 'one']]);
    const runtime = runtimes.get(t.successorId);
    expect(runtime?.runtimeTimer).toBeDefined();
    expect(runtime?.warnTimer).toBeDefined();
    expect(runtime?.firstTurnTimer).toBeDefined();
    admit();
    expect((await t.pending).ok).toBe(true);
    t.h.spawner.dispose();
  });

  it('returns claimed messages to the predecessor when the successor start fails', async () => {
    const t = await handingOff(['one', 'two', 'three']);
    t.h.adapter.sendMessageToSession.mockImplementation(
      async (_id: string, content: string) => {
        if (content === 'two' || content === 'three')
          throw new Error('queue full');
      },
    );
    // All three are claimed, so a turn end cannot run them meanwhile.
    expect(t.queue).toEqual([]);
    t.fail();
    expect((await t.pending).ok).toBe(false);
    await flush();

    const calls = t.sent();
    expect(calls.filter(([target]) => target === t.id)).toEqual([
      [t.id, 'one'],
      [t.id, 'two'],
      [t.id, 'three'],
    ]);
    // One notice names every message that could not go back.
    expect(t.lostNotices()).toEqual([
      [
        PARENT,
        `2 held message(s) to child session ${t.id} not delivered, because the handoff to ${t.successorId} failed: "two"; "three". Send again what is still needed.`,
      ],
    ]);
    t.h.spawner.dispose();
  });

  it('does not ask the parent to send again a lost message that it did not write', async () => {
    const t = await handingOff(['lane done'], 'ptah-host');
    t.h.adapter.sendMessageToSession.mockRejectedValue(new Error('queue full'));
    t.fail();
    expect((await t.pending).ok).toBe(false);
    await flush();
    expect(t.sent()).toContainEqual([t.id, 'lane done']);
    expect(t.lostNotices()).toEqual([]);
    expect(t.h.lines.join('\n')).toContain(
      `${t.id} lost 1 held message(s) that its parent did not send`,
    );
    t.h.spawner.dispose();
  });

  it('refuses a newer send until the older messages are back on the predecessor', async () => {
    const t = await handingOff(['one', 'two']);
    let accept!: () => void;
    t.h.adapter.sendMessageToSession.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          accept = resolve;
        }),
    );
    const send = () =>
      t.h.spawner.send({
        callerSessionId: PARENT,
        childSessionId: t.id,
        message: 'newer',
        mode: 'queue',
      });
    t.fail();
    await flush();
    expect(t.sent()).toEqual([[t.id, 'one']]);
    await expect(send()).resolves.toEqual({
      delivered: false,
      reason: 'busy',
      detail: `child ${t.id} is taking back its held messages after a failed handoff; send again`,
    });

    accept();
    expect((await t.pending).ok).toBe(false);
    await expect(send()).resolves.toMatchObject({ delivered: true });
    expect(t.sent().filter(([target]) => target === t.id)).toEqual([
      [t.id, 'one'],
      [t.id, 'two'],
      [t.id, 'newer'],
    ]);
    t.h.spawner.dispose();
  });

  it('returns a failed handoff after FIFO placement so the calling turn can finish before replay admission', async () => {
    const t = await handingOff(['one', 'two', 'three']);
    t.h.phases.set(t.id, 'generating');
    const returned = jest.fn();
    void t.pending.then(returned, returned);
    const admissions: Array<{
      accept: () => void;
      refuse: (error: Error) => void;
    }> = [];
    let queueLast!: () => void;
    t.h.adapter.sendMessageToSession.mockImplementation(
      (target: string, text: string, options: { onQueued: () => void }) => {
        if (target !== t.id || text === 'newer') return Promise.resolve();
        return new Promise<void>((accept, refuse) => {
          admissions.push({ accept, refuse });
          if (text === 'three') queueLast = options.onQueued;
          else options.onQueued();
        });
      },
    );
    const send = () =>
      t.h.spawner.send({
        callerSessionId: PARENT,
        childSessionId: t.id,
        message: 'newer',
        mode: 'queue',
      });
    try {
      t.fail();
      await flush();
      expect(admissions).toHaveLength(3);
      expect(returned).not.toHaveBeenCalled();
      await expect(send()).resolves.toMatchObject({
        delivered: false,
        reason: 'busy',
      });

      queueLast();
      await flush();
      // This tool call belongs to the active turn. The adapter cannot admit
      // any replay until the tool returns and that turn ends.
      expect(returned).toHaveBeenCalledWith(
        expect.objectContaining({ ok: false, refusal: 'session-start-failed' }),
      );
      expect(t.lostNotices()).toEqual([]);
      await expect(send()).resolves.toMatchObject({ delivered: true });
      expect(t.sent().filter(([target]) => target === t.id)).toEqual([
        [t.id, 'one'],
        [t.id, 'two'],
        [t.id, 'three'],
        [t.id, 'newer'],
      ]);

      t.h.phases.set(t.id, 'idle');
      admissions[2].refuse(new Error('last refused'));
      admissions[1].accept();
      await flush();
      expect(t.lostNotices()).toEqual([]);
      admissions[0].refuse(new Error('first refused'));
      await flush();
      expect(t.lostNotices()).toEqual([
        [
          PARENT,
          `2 held message(s) to child session ${t.id} not delivered, because the handoff to ${t.successorId} failed: "one"; "three". Send again what is still needed.`,
        ],
      ]);
    } finally {
      for (const admission of admissions) admission.accept();
      await flush();
      t.h.spawner.dispose();
    }
  });

  it('returns claimed messages when the cleanup of a failed handoff throws', async () => {
    const t = await handingOff(['one']);
    t.h.agents.settleLaneAdoption.mockImplementationOnce(() => {
      throw new Error('cleanup failed');
    });
    t.fail();
    await expect(t.pending).rejects.toThrow('cleanup failed');
    expect(t.sent()).toEqual([[t.id, 'one']]);
    t.h.spawner.dispose();
  });

  it('still moves claimed messages when the second claim throws', async () => {
    const t = await handingOff(['one', 'two']);
    t.h.adapter.claimHeldPeerMessages.mockImplementation(() => {
      throw new Error('claim failed');
    });
    t.succeed();
    expect((await t.pending).ok).toBe(true);
    expect(t.sent()).toEqual([
      [t.successorId, 'one'],
      [t.successorId, 'two'],
    ]);
    expect(t.h.lines.join('\n')).toContain('claim failed');
    t.h.spawner.dispose();
  });

  it('reports only the claimed message whose replay to the successor fails', async () => {
    const t = await handingOff(['one', 'two']);
    // The turn ends before the start does: only claimed messages can move.
    const ranOnPredecessor = t.queue.splice(0);
    t.h.adapter.sendMessageToSession.mockImplementation(
      async (_id: string, content: string) => {
        if (content === 'one') throw new Error('send failed');
      },
    );
    t.succeed();
    expect((await t.pending).ok).toBe(true);
    expect(ranOnPredecessor).toEqual([]);
    expect(t.sent()).toEqual([
      [t.successorId, 'one'],
      [t.successorId, 'two'],
    ]);
    expect(t.h.registry.get(t.successorId)?.undeliveredHeldMessages).toEqual([
      { index: 1, preview: 'one' },
    ]);
    t.h.spawner.dispose();
  });

  it('reports claimed messages to the parent when a parent stop ends the handoff', async () => {
    const h = makeHarness();
    const child = await h.startChild();
    const id = child.childSessionId;
    h.markRan(id);
    h.adapter.claimHeldPeerMessages.mockReturnValueOnce([
      { content: 'one', origin },
    ]);
    let releaseRetain!: (value: { registered: boolean }) => void;
    h.registrar.retainRoot.mockImplementationOnce(
      () =>
        new Promise<{ registered: boolean }>((resolve) => {
          releaseRetain = resolve;
        }),
    );
    const pending = requestHandoff(h, id);
    await flush();
    const successorId = h.registry.get(id)?.succeededBy;
    await h.spawner.stop({
      callerSessionId: PARENT,
      childSessionId: id,
      followHandoff: true,
    });
    releaseRetain({ registered: true });
    expect((await pending).ok).toBe(false);
    await flush();
    const calls = h.adapter.sendMessageToSession.mock.calls;
    expect(calls.filter((call) => call[1] === 'one')).toEqual([]);
    expect(
      calls.filter(
        (call) =>
          call[0] === PARENT &&
          String(call[1]).includes(
            `because the handoff to ${successorId} failed: "one"`,
          ),
      ),
    ).toHaveLength(1);
    h.spawner.dispose();
  });
});

describe('SessionSpawnerService paused predecessor retirement', () => {
  async function handOffAfterFailedStart() {
    const closer = { close: jest.fn().mockResolvedValue({ kind: 'closed' }) };
    const h = makeHarness({
      closer,
    });
    const child = await h.startChild();
    const id = child.childSessionId;
    h.markRan(id);
    h.phases.set(id, 'generating');
    h.host.startChildSession.mockRejectedValueOnce(
      new Error('provider failed'),
    );
    expect(await requestHandoff(h, id)).toMatchObject({
      refusal: 'session-start-failed',
    });
    expect(h.registry.get(id)?.paused).toBe(true);
    const result = await requestHandoff(h, id);
    if (!result.ok) throw new Error(result.detail);
    await flush();
    return {
      h,
      id,
      closer,
      worktreePath: child.worktreePath,
      successorId: result.successor.childSessionId,
    };
  }

  it('keeps the mid-turn predecessor without a retire timer', async () => {
    const { h, id } = await handOffAfterFailedStart();
    jest.advanceTimersByTime(30 * 60_000);
    await flush();
    expect(h.registry.get(id)?.terminalStatus).toBe('handed-off');
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    expect(h.adapter.interruptCurrentTurn).not.toHaveBeenCalled();
    expect(h.adapter.endSession).not.toHaveBeenCalled();
    expect(h.lines.join('\n')).toContain(
      `${id} is paused; retires at its turn end`,
    );
  });

  it('releases the predecessor when its session ends', async () => {
    const { h, id, closer, worktreePath } = await handOffAfterFailedStart();
    const sdkSessionId = h.registry.get(id)?.sdkSessionId;
    h.active.delete(id);
    h.sessionEnd.notifyAll({
      sessionId: id,
      workspaceRoot: worktreePath,
      cause: 'stream-exit',
    });
    await flush();
    expect(closer.close).toHaveBeenCalledWith(id, sdkSessionId);
    expect(h.registrar.releaseRoot).toHaveBeenCalledTimes(2);
    expect(h.dispositions.lookup({ tabId: id })).toBeUndefined();
    expect(
      h.spawner.clearFinished({
        callerSessionId: PARENT,
        childSessionIds: [id],
      }),
    ).toMatchObject({ skipped: [] });
    // The end is the predecessor's own: no successor, interrupt or second close.
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(h.host.startChildSession).toHaveBeenCalledTimes(3);
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();
    expect(closer.close).toHaveBeenCalledTimes(1);
  });

  it('retires the predecessor with parent-stop at its turn end', async () => {
    const { h, id, closer, successorId } = await handOffAfterFailedStart();
    h.phases.set(id, 'idle');
    h.turnEnded(id);
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(id, 'parent-stop');
    expect(h.adapter.interruptSession).not.toHaveBeenCalledWith(
      successorId,
      expect.anything(),
    );
    expect(closer.close).toHaveBeenCalledTimes(1);
    expect(h.active.has(successorId)).toBe(true);
  });

  it('retires at once a predecessor whose turn already ended when the handoff returned', async () => {
    const closer = { close: jest.fn().mockResolvedValue({ kind: 'closed' }) };
    const h = makeHarness({
      closer,
    });
    const child = await h.startChild();
    const id = child.childSessionId;
    h.markRan(id);
    h.phases.set(id, 'idle');
    h.host.startChildSession.mockRejectedValueOnce(
      new Error('provider failed'),
    );
    expect(await requestHandoff(h, id)).toMatchObject({
      refusal: 'session-start-failed',
    });
    expect(await requestHandoff(h, id)).toMatchObject({ ok: true });
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(id, 'parent-stop');
    expect(closer.close).toHaveBeenCalledTimes(1);
    expect(h.registrar.releaseRoot).toHaveBeenCalledTimes(2);
  });

  it('ends the predecessor with parent-stop on the successor acknowledgement once it is idle', async () => {
    const { h, id, closer, successorId } = await handOffAfterFailedStart();
    expect(h.spawner.retireAcknowledgedPredecessor(successorId)).toBe(
      'awaiting-turn-end',
    );
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();

    // The turn-state phase reached idle, but no turn-end event retired it.
    h.phases.set(id, 'idle');
    expect(h.spawner.retireAcknowledgedPredecessor(successorId)).toBe(
      'retired',
    );
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(id, 'parent-stop');
    expect(h.adapter.interruptSession).not.toHaveBeenCalledWith(
      successorId,
      expect.anything(),
    );
    expect(closer.close).toHaveBeenCalledWith(
      id,
      h.registry.get(id)?.sdkSessionId,
    );
    expect(h.registrar.releaseRoot).toHaveBeenCalledTimes(2);
    expect(h.spawner.retireAcknowledgedPredecessor(successorId)).toBe('none');
    expect(h.spawner.retireAcknowledgedPredecessor(id)).toBe('none');
  });

  it('waits for the turn of a queued follow-up before it retires an idle predecessor', async () => {
    const { h, id, closer, successorId } = await handOffAfterFailedStart();
    h.phases.set(id, 'idle');
    const queued: string[] = ['follow-up'];
    Object.assign(h.adapter, { listQueuedFollowUps: jest.fn(() => queued) });
    expect(h.spawner.retireAcknowledgedPredecessor(successorId)).toBe(
      'awaiting-turn-end',
    );
    expect(h.adapter.interruptSession).not.toHaveBeenCalled();

    // The follow-up turn ran and ended: now the predecessor is idle.
    queued.length = 0;
    expect(h.spawner.retireAcknowledgedPredecessor(successorId)).toBe(
      'retired',
    );
    await flush();
    expect(h.adapter.interruptSession).toHaveBeenCalledWith(id, 'parent-stop');
    expect(closer.close).toHaveBeenCalledTimes(1);
  });
});

it('keeps reminders advisory when the succession allowance is exhausted', async () => {
  const h = makeHarness({
    config: {
      'agentSessions.maxRuntimeMinutes': 5,
      'agentSessions.handoffGraceMinutes': 2,
      'agentSessions.maxSuccessions': 0,
    },
  });
  const child = await h.startChild();
  h.markRan(child.childSessionId);
  h.phases.set(child.childSessionId, 'generating');
  jest.advanceTimersByTime(7 * 60_000);
  await flush();
  expect(h.registry.get(child.childSessionId)?.notice).toBeUndefined();
  expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
  expect(h.adapter.sendMessageToSession).toHaveBeenCalledWith(
    child.childSessionId,
    expect.stringContaining('This is advice, not a stop'),
    expect.anything(),
  );
});

describe('SessionSpawnerService succession level', () => {
  type Level = 'plan' | 'ask' | 'auto-edit' | 'yolo';
  /** A parent level that differs from both levels under test. */
  const decoy = (a: Level, b: Level): Level =>
    (['yolo', 'plan', 'ask', 'auto-edit'] as const).find(
      (l) => l !== a && l !== b,
    ) as Level;
  /** The child's live level lives in its own holder, apart from the parent's. */
  const withChildLevels = (h: ReturnType<typeof makeHarness>) => {
    const levels = new Map<string, Level>();
    const base = h.lifecycle.find.getMockImplementation();
    if (!base) throw new Error('lifecycle.find has no implementation');
    h.lifecycle.find.mockImplementation((id: string) => {
      const record = base(id);
      const own = levels.get(id);
      if (record && own) Object.assign(record, { permissionLevel: own });
      return record;
    });
    return levels;
  };
  const succeedAt = async (
    startLevel: Level,
    liveLevel: Level,
    options: Parameters<typeof makeHarness>[0] = {},
  ) => {
    const h = makeHarness(options);
    h.parentLevel.value = startLevel;
    const child = await h.startChild();
    // A changed child has a parent at a third level: a read of it gives a wrong answer.
    if (startLevel !== liveLevel)
      h.parentLevel.value = decoy(startLevel, liveLevel);
    withChildLevels(h).set(child.childSessionId, liveLevel);
    const result = await requestHandoff(h, child.childSessionId);
    return { h, result, child };
  };
  const succeeded = async (start: Level, live: Level) => {
    const { h, result } = await succeedAt(start, live);
    if (!result.ok) throw new Error('handoff should start');
    const input = h.host.startChildSession.mock.calls.at(-1)?.[0];
    return { h, input, successorId: result.successor.childSessionId };
  };

  it.each([
    ['auto-edit', 'ask', 'ask'],
    ['auto-edit', 'plan', 'plan'],
    ['ask', 'yolo', 'yolo'],
    ['yolo', 'plan', 'plan'],
  ] as const)(
    'starts at %s, live %s: successor is %s',
    async (start, live, want) => {
      const { input } = await succeeded(start, live);
      expect(input?.permissionLevel).toBe(want);
    },
  );

  it('marks the policy of a successor lowered from yolo as limited', async () => {
    const { h, successorId } = await succeeded('yolo', 'plan');
    expect(h.policies.get(successorId)?.limitedByChild).toBe(true);
  });

  it.each([
    ['yolo', 'ask'],
    ['ask', 'plan'],
  ] as const)(
    'starts at the lower level when the parent goes from %s to %s during the read',
    async (before, after) => {
      const records = new Map<string, unknown>();
      const metadataStore = {
        get: jest.fn(async (id: string) => records.get(id) ?? null),
        setChildLimit: jest.fn(async (id: string, childLimit: unknown) => {
          records.set(id, { childLimit });
          return 'written';
        }),
      };
      const h = makeHarness({ metadataStore });
      h.parentLevel.value = before;
      const child = await h.startChild();
      const id = child.childSessionId;
      const sdkId = '66666666-6666-4777-8888-999999999999';
      withChildLevels(h).set(id, before);
      h.idResolved.notifyAll({ tabId: id, realSessionId: sdkId, timestamp: 1 });
      await flush();
      expect(records.has(sdkId)).toBe(true);
      metadataStore.get.mockClear();

      let release: () => void = () => undefined;
      metadataStore.get.mockImplementationOnce(async (key: string) => {
        await new Promise<void>((resolve) => (release = resolve));
        return records.get(key) ?? null;
      });
      let limitedAtStart: boolean | undefined;
      const startHost = h.host.startChildSession.getMockImplementation();
      h.host.startChildSession.mockImplementationOnce(async (input) => {
        limitedAtStart = h.policies.get(input.tabId)?.limitedByChild;
        const outcome = await startHost?.(input);
        if (!outcome) throw new Error('no host');
        return outcome;
      });

      const pending = requestHandoff(h, id);
      await flush();
      expect(metadataStore.get).toHaveBeenCalledTimes(1);
      expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
      h.parentLevel.value = after;
      release();
      const result = await pending;

      expect(result.ok).toBe(true);
      const input = h.host.startChildSession.mock.calls[1][0];
      expect(input.permissionLevel).toBe(after);
      expect(input.prompt).toContain(
        'Your permission mode limits file and command rights',
      );
      expect(limitedAtStart).toBe(true);
      h.spawner.dispose();
    },
  );

  describe('without a metadata store', () => {
    it('refuses a yolo child that was lowered to plan', async () => {
      const { h, result, child } = await succeedAt('yolo', 'plan', {
        metadataStore: null,
      });
      expect(result).toEqual({
        ok: false,
        refusal: 'session-start-failed',
        detail: 'this host cannot save the limit of a limited child session',
      });
      expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
      expect(
        h.registry.get(child.childSessionId)?.terminalStatus,
      ).toBeUndefined();
    });

    it('refuses a yolo child whose parent goes lower while the successor is prepared', async () => {
      const h = makeHarness({ metadataStore: null });
      h.parentLevel.value = 'yolo';
      const child = await h.startChild();
      withChildLevels(h).set(child.childSessionId, 'yolo');
      const pending = requestHandoff(h, child.childSessionId);
      h.parentLevel.value = 'ask';
      expect(await pending).toEqual({
        ok: false,
        refusal: 'session-start-failed',
        detail: 'this host cannot save the limit of a limited child session',
      });
      expect(h.host.startChildSession).toHaveBeenCalledTimes(1);
      expect(
        h.registry.get(child.childSessionId)?.terminalStatus,
      ).toBeUndefined();
    });

    it('still hands off a yolo child that stays yolo', async () => {
      const { result } = await succeedAt('yolo', 'yolo', {
        metadataStore: null,
      });
      expect(result.ok).toBe(true);
    });
  });
});
