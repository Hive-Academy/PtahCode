import 'reflect-metadata';
import type {
  ISessionHandoff,
  ISessionSpawner,
  SessionChildSnapshot,
} from '@ptah-extension/cli-agent-runtime';
import { handleSessionToolCall } from '../mcp-core/session-tool-handlers';
import {
  SESSION_PRIVATE_MESSAGE,
  SESSION_HANDOFF_UNAVAILABLE_MESSAGE,
  SESSION_SPAWNER_UNAVAILABLE_MESSAGE,
  buildSessionNamespace,
  type SessionNamespaceDependencies,
} from './session-namespace.builder';

const CHILD = {
  childSessionId: 'c-1',
  branch: 'feat/x',
  worktreePath: '/repo/.worktrees/feat-x',
} as SessionChildSnapshot;

function fakeSpawner(): jest.Mocked<ISessionSpawner> {
  return {
    onQueuedStart: jest.fn(),
    isChildSession: jest.fn().mockReturnValue(false),
    canStart: jest.fn().mockReturnValue({ ok: true }),
    start: jest.fn().mockResolvedValue({ ok: true, child: CHILD }),
    succeed: jest.fn().mockResolvedValue({
      ok: true,
      successor: CHILD,
      adoptedLanes: [],
      tabOpened: true,
    }),
    send: jest
      .fn()
      .mockResolvedValue({ delivered: true, effect: 'started-turn' }),
    status: jest.fn().mockReturnValue({ ok: true, children: [] }),
    read: jest.fn().mockResolvedValue({ ok: false, reason: 'unknown-child' }),
    stop: jest.fn().mockResolvedValue({
      ok: true,
      child: CHILD,
      requestedSessionId: 'c-1',
      followed: false,
      alreadyEnded: false,
    }),
    close: jest.fn().mockResolvedValue({
      ok: true,
      childSessionId: 'c-1',
      label: CHILD.label,
      alreadyFinished: false,
      cleared: true,
      tab: { outcome: 'closed' },
    }),
    clearFinishedAndCloseTabs: jest
      .fn()
      .mockResolvedValue({ ok: true, cleared: [], skipped: [], tabs: [] }),
    clearFinished: jest
      .fn()
      .mockReturnValue({ ok: true, cleared: [], skipped: [] }),
    listUiDescriptors: jest.fn(),
    takeHeldCompletions: jest.fn().mockReturnValue([]),
    dispose: jest.fn(),
  };
}

const HANDED_OFF = {
  ok: true,
  tabId: 'tab-new',
  label: 'Continued: x',
  workspaceRoot: '/repo',
  cwd: '/repo',
  tabOpened: true,
  adoptedLanes: [],
  adoptedChildSessions: [],
} as const;

function harness(overrides: Partial<SessionNamespaceDependencies> = {}) {
  const spawner = fakeSpawner();
  const handoff: jest.Mocked<ISessionHandoff> = {
    handoff: jest.fn().mockResolvedValue(HANDED_OFF),
    acknowledge: jest
      .fn()
      .mockResolvedValue({ status: 'closed', reason: 'Closed.' }),
    status: jest.fn().mockResolvedValue({ state: 'absent' }),
  };
  let caller: string | undefined = 'tab-parent';
  const onWorktreeChanged = jest.fn();
  const getSpawner = jest.fn((): ISessionSpawner | undefined => spawner);
  const getHandoff = jest.fn((): ISessionHandoff | undefined => handoff);
  const session = buildSessionNamespace({
    getSpawner,
    getHandoff,
    getCallerSessionId: () => caller,
    onWorktreeChanged,
    ...overrides,
  });
  return {
    session,
    spawner,
    handoff,
    getSpawner,
    getHandoff,
    onWorktreeChanged,
    setCaller: (id: string | undefined) => {
      caller = id;
    },
  };
}

describe('buildSessionNamespace', () => {
  it('acknowledges with the transport caller and resolves the service for each call', async () => {
    const h = harness();
    const input = {
      predecessorSessionId: 'old',
      handoffPath: '/repo/HANDOFF.md',
    };
    await h.session.acknowledge(input);
    await h.session.acknowledge(input);
    expect(h.handoff.acknowledge).toHaveBeenCalledWith({
      ...input,
      callerSessionId: 'tab-parent',
    });
    expect(h.getHandoff).toHaveBeenCalledTimes(2);
  });
  it('requests guarded closure only when opted in', async () => {
    const h = harness();
    await h.session.clearFinished(undefined, { closeTabs: false });
    expect(h.spawner.clearFinishedAndCloseTabs).not.toHaveBeenCalled();
    await h.session.clearFinished(['c-1'], { closeTabs: true });
    expect(h.spawner.clearFinishedAndCloseTabs).toHaveBeenCalledWith({
      callerSessionId: 'tab-parent',
      childSessionIds: ['c-1'],
      closeTabs: true,
    });
  });

  it('passes the transport caller to every operation, never an argument', async () => {
    const h = harness();

    await h.session.start({ task: 't', branch: 'b' });
    await h.session.send({ childSessionId: 'c-1', message: 'm' });
    await h.session.status();
    await h.session.read('c-1', 8);
    await h.session.stop('c-1');
    await h.session.stop('c-1', { followHandoff: true });
    await h.session.close('c-1');
    await h.session.clearFinished(['c-1']);
    h.session.takeHeldCompletions();

    expect(h.spawner.start).toHaveBeenCalledWith({
      task: 't',
      branch: 'b',
      callerSessionId: 'tab-parent',
    });
    expect(h.spawner.send).toHaveBeenCalledWith({
      callerSessionId: 'tab-parent',
      childSessionId: 'c-1',
      message: 'm',
      mode: 'queue',
    });
    expect(h.spawner.status).toHaveBeenCalledWith({
      callerSessionId: 'tab-parent',
      childSessionId: undefined,
    });
    expect(h.spawner.read).toHaveBeenCalledWith({
      callerSessionId: 'tab-parent',
      childSessionId: 'c-1',
      tailKiB: 8,
    });
    expect(h.spawner.stop).toHaveBeenNthCalledWith(1, {
      callerSessionId: 'tab-parent',
      childSessionId: 'c-1',
    });
    expect(h.spawner.stop).toHaveBeenNthCalledWith(2, {
      callerSessionId: 'tab-parent',
      childSessionId: 'c-1',
      followHandoff: true,
    });
    expect(h.spawner.clearFinished).toHaveBeenCalledWith({
      callerSessionId: 'tab-parent',
      childSessionIds: ['c-1'],
    });
    expect(h.spawner.close).toHaveBeenCalledWith({
      callerSessionId: 'tab-parent',
      childSessionId: 'c-1',
    });
    expect(h.spawner.takeHeldCompletions).toHaveBeenCalledWith('tab-parent');
  });

  it('reads the caller at call time', async () => {
    const h = harness();
    h.setCaller('tab-later');
    await h.session.status();
    expect(h.spawner.status).toHaveBeenCalledWith({
      callerSessionId: 'tab-later',
      childSessionId: undefined,
    });
  });

  it('fires the worktree change handler after a successful start only', async () => {
    const h = harness();
    await h.session.start({ task: 't', branch: 'b' });
    expect(h.onWorktreeChanged).toHaveBeenCalledWith({
      action: 'created',
      worktreePath: CHILD.worktreePath,
      branch: CHILD.branch,
    });

    h.onWorktreeChanged.mockClear();
    h.spawner.start.mockResolvedValueOnce({
      ok: false,
      refusal: 'branch-exists',
      detail: 'x',
    });
    await h.session.start({ task: 't', branch: 'b' });
    expect(h.onWorktreeChanged).not.toHaveBeenCalled();

    h.spawner.start.mockResolvedValueOnce({
      ok: true,
      child: { ...CHILD, status: 'queued' },
    });
    await h.session.start({ task: 't', branch: 'b' });
    expect(h.onWorktreeChanged).not.toHaveBeenCalled();
    expect(h.spawner.onQueuedStart).toHaveBeenCalledWith(
      'c-1',
      expect.any(Function),
    );
    if (!h.spawner.onQueuedStart)
      throw new Error('queued listener unavailable');
    const listener = jest.mocked(h.spawner.onQueuedStart).mock.calls[0][1];
    listener({ ...CHILD, status: 'working' });
    expect(h.onWorktreeChanged).toHaveBeenCalledWith({
      action: 'created',
      worktreePath: CHILD.worktreePath,
      branch: CHILD.branch,
    });
  });

  it('looks the spawner up on every call (lazy)', async () => {
    const h = harness();
    expect(h.getSpawner).not.toHaveBeenCalled();
    await h.session.status();
    await h.session.status();
    expect(h.getSpawner).toHaveBeenCalledTimes(2);
  });

  describe('handoff (TASK_2026_655)', () => {
    const input = { handoffPath: '/repo/HANDOFF.md', prompt: 'p' };

    it('passes the transport caller and returns the service result', async () => {
      const h = harness();
      await expect(h.session.handoff(input)).resolves.toEqual(HANDED_OFF);
      expect(h.handoff.handoff).toHaveBeenCalledWith({
        ...input,
        callerSessionId: 'tab-parent',
      });
    });

    it('looks the service up on every call, never at build time', async () => {
      const h = harness();
      expect(h.getHandoff).not.toHaveBeenCalled();
      await h.session.handoff(input);
      await h.session.handoff(input);
      expect(h.getHandoff).toHaveBeenCalledTimes(2);
    });

    it('rejects with the named error when the host has no handoff service', async () => {
      const { session } = harness({ getHandoff: () => undefined });
      await expect(session.handoff(input)).rejects.toThrow(
        SESSION_HANDOFF_UNAVAILABLE_MESSAGE,
      );
    });

    it('does not need a spawner', async () => {
      const { session } = harness({ getSpawner: () => undefined });
      await expect(session.handoff(input)).resolves.toEqual(HANDED_OFF);
    });
  });

  describe('without a spawner', () => {
    const absent = () => harness({ getSpawner: () => undefined }).session;

    it.each([
      [
        'start',
        (s: ReturnType<typeof absent>) => s.start({ task: 't', branch: 'b' }),
      ],
      [
        'send',
        (s: ReturnType<typeof absent>) =>
          s.send({ childSessionId: 'c', message: 'm' }),
      ],
      ['status', (s: ReturnType<typeof absent>) => s.status()],
      ['read', (s: ReturnType<typeof absent>) => s.read('c')],
      ['stop', (s: ReturnType<typeof absent>) => s.stop('c')],
      ['close', (s: ReturnType<typeof absent>) => s.close('c')],
      [
        'clearFinished',
        (s: ReturnType<typeof absent>) => s.clearFinished(['c']),
      ],
    ])('%s rejects with the named error', async (_name, op) => {
      await expect(op(absent())).rejects.toThrow(
        SESSION_SPAWNER_UNAVAILABLE_MESSAGE,
      );
    });

    it('takeHeldCompletions returns nothing', () => {
      expect(absent().takeHeldCompletions()).toEqual([]);
    });
  });
});

describe('sessions closed to background use', () => {
  const isSessionPrivate = async (id: string) => id === 'private';
  const transcript = (sdkSessionId: string) => ({
    ok: true as const,
    result: {
      child: { ...CHILD, sdkSessionId },
      transcript: 'secret words',
      truncated: false,
      available: true,
    },
  });
  const logger = { warn: jest.fn() } as never;

  it('ptah_session_read refuses a marked child with no content', async () => {
    const h = harness({ isSessionPrivate });
    h.spawner.read.mockResolvedValue(transcript('private'));
    const args = { sessionId: 'c0a8012e-0000-4000-8000-000000000001' };
    const refused = await handleSessionToolCall(
      'ptah_session_read',
      args,
      h.session,
      logger,
    );
    expect(refused).toEqual({
      isError: true,
      text: `ptah_session_read failed: ${SESSION_PRIVATE_MESSAGE}`,
    });

    h.spawner.read.mockResolvedValue(transcript('open'));
    const read = await handleSessionToolCall(
      'ptah_session_read',
      args,
      h.session,
      logger,
    );
    expect(read.isError).toBe(false);
    expect(read.text).toContain('secret words');
  });

  it('ptah_session_handoff refuses a marked caller and serves another', async () => {
    const h = harness({ isSessionPrivate });
    const args = { handoffPath: '/repo/HANDOFF.md', prompt: 'continue' };
    h.setCaller('private');
    await expect(
      handleSessionToolCall('ptah_session_handoff', args, h.session, logger),
    ).resolves.toEqual({
      isError: true,
      text: `ptah_session_handoff failed: ${SESSION_PRIVATE_MESSAGE}`,
    });
    expect(h.handoff.handoff).not.toHaveBeenCalled();

    h.setCaller('open');
    await handleSessionToolCall(
      'ptah_session_handoff',
      args,
      h.session,
      logger,
    );
    expect(h.handoff.handoff).toHaveBeenCalledTimes(1);
  });

  it('ptah_session_send refuses a marked caller and serves another', async () => {
    const h = harness({ isSessionPrivate });
    const input = { childSessionId: 'c', message: 'm' };
    h.setCaller('private');
    await expect(h.session.send(input)).rejects.toThrow(
      SESSION_PRIVATE_MESSAGE,
    );
    expect(h.spawner.send).not.toHaveBeenCalled();

    h.setCaller('open');
    await h.session.send(input);
    expect(h.spawner.send).toHaveBeenCalledTimes(1);
  });

  it('ptah_session_start refuses a marked caller and serves another', async () => {
    const h = harness({ isSessionPrivate });
    const input = { task: 't', branch: 'b' };
    h.setCaller('private');
    await expect(h.session.start(input)).rejects.toThrow(
      SESSION_PRIVATE_MESSAGE,
    );
    expect(h.spawner.start).not.toHaveBeenCalled();

    h.setCaller('open');
    await h.session.start(input);
    expect(h.spawner.start).toHaveBeenCalledWith({
      ...input,
      callerSessionId: 'open',
    });
  });
});
