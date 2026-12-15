import { TestBed } from '@angular/core/testing';
import {
  ChatStore,
  CommandCenterOriginStampAdapter,
  MessageSenderService,
} from '@ptah-extension/chat';
import {
  CommandCenterRecordsService,
  CommandCenterSendLockService,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import { CommandCenterStore } from './command-center.store';
import { CommandCenterSessionCoordinator } from './session-coordinator';

describe('CommandCenterSessionCoordinator', () => {
  const sdkId = '11111111-1111-4111-8111-111111111111';
  const rootId = '22222222-2222-4222-8222-222222222222';
  const otherId = '33333333-3333-4333-8333-333333333333';
  const root = {
    id: rootId,
    status: 'loaded',
    claudeSessionId: sdkId,
    messages: [{}],
    hasLiveSession: false,
    commandCenterOrigin: { workspaceId: '/repo', createdAt: 1, version: 1 },
  };
  const other = {
    id: otherId,
    claudeSessionId: 'other',
    commandCenterOrigin: undefined,
  };
  let tabs: {
    activeWorkspacePath: string;
    tabs: jest.Mock;
    onTabClosed: jest.Mock;
    switchTab: jest.Mock;
    createCommandCenterTab: jest.Mock;
    attachSession: jest.Mock;
    forceCloseTab: jest.Mock;
    findTabBySessionId: jest.Mock;
    findTabByIdAcrossWorkspaces: jest.Mock;
  };
  let records: {
    readActiveTabId: jest.Mock;
    readLastSession: jest.Mock;
    readRunManifestRootIds: jest.Mock;
    setActiveTabId: jest.Mock;
  };
  let rpc: { call: jest.Mock };
  let stampAndWait: jest.Mock;
  let requestCanvasTab: jest.Mock;
  let canvasTabRequests: jest.Mock;
  let sender: { send: jest.Mock };
  let chat: { switchSession: jest.Mock; handleQuestionResponse: jest.Mock };
  let coordinator: CommandCenterSessionCoordinator;
  let store: CommandCenterStore;

  beforeEach(() => {
    tabs = {
      activeWorkspacePath: '/repo',
      tabs: jest.fn(() => [root, other]),
      onTabClosed: jest.fn(() => jest.fn()),
      switchTab: jest.fn(),
      createCommandCenterTab: jest.fn(() => rootId),
      attachSession: jest.fn(),
      forceCloseTab: jest.fn(),
      findTabBySessionId: jest.fn(() => null),
      findTabByIdAcrossWorkspaces: jest.fn((id: string) => ({
        tab: id === rootId ? root : other,
      })),
    };
    records = {
      readActiveTabId: jest.fn(() => rootId),
      readLastSession: jest.fn(),
      readRunManifestRootIds: jest.fn(() => []),
      setActiveTabId: jest.fn(),
    };
    rpc = {
      call: jest.fn(async () => ({
        success: true,
        data: { sessions: [{ id: sdkId }], organizationAvailable: true },
      })),
    };
    stampAndWait = jest.fn().mockResolvedValue(undefined);
    canvasTabRequests = jest.fn(() => []);
    requestCanvasTab = jest.fn().mockResolvedValue(true);
    sender = { send: jest.fn(async () => ({ success: true })) };
    chat = {
      switchSession: jest.fn(async () => undefined),
      handleQuestionResponse: jest.fn(),
    };
    TestBed.configureTestingModule({
      providers: [
        CommandCenterSessionCoordinator,
        CommandCenterStore,
        CommandCenterSendLockService,
        { provide: TabManagerService, useValue: tabs },
        { provide: CommandCenterRecordsService, useValue: records },
        { provide: ClaudeRpcService, useValue: rpc },
        { provide: CommandCenterOriginStampAdapter, useValue: { stampAndWait } },
        { provide: AppStateManager, useValue: { requestCanvasTab, canvasTabRequests } },
        { provide: MessageSenderService, useValue: sender },
        { provide: ChatStore, useValue: chat },
      ],
    });
    coordinator = TestBed.inject(CommandCenterSessionCoordinator);
    store = TestBed.inject(CommandCenterStore);
  });

  afterEach(() => TestBed.resetTestingModule());

  it('opens on the start state without selecting the existing tab or saved session', async () => {
    records.readLastSession.mockReturnValue({ sdkSessionId: sdkId });
    expect(await coordinator.openStart()).toBeNull();
    expect(store.markedTabId()).toBeNull();
    expect(coordinator.currentTabId()).toBe(rootId);
    expect(coordinator.recordedSessionId()).toBe(sdkId);
    expect(tabs.switchTab).not.toHaveBeenCalled();
    expect(chat.switchSession).not.toHaveBeenCalled();
  });

  it('backfills distinct marked, recorded and manifest roots before loading the list', async () => {
    const foreign = {
      ...root,
      id: otherId,
      claudeSessionId: 'foreign',
      commandCenterOrigin: { ...root.commandCenterOrigin, workspaceId: '/other' },
    };
    tabs.tabs.mockReturnValue([root, other, foreign]);
    records.readLastSession.mockReturnValue({ sdkSessionId: 'recorded' });
    records.readRunManifestRootIds.mockReturnValue([
      sdkId,
      'recorded',
      'manifest-only',
      'fourth',
      'fifth',
    ]);
    let finish!: () => void;
    stampAndWait
      .mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }))
      .mockRejectedValueOnce(new Error('unavailable'));
    const opened = coordinator.openStart();
    expect(stampAndWait.mock.calls).toEqual([
      ['/repo', sdkId],
      ['/repo', 'recorded'],
      ['/repo', 'manifest-only'],
      ['/repo', 'fourth'],
    ]);
    expect(rpc.call).not.toHaveBeenCalled();
    finish();
    await opened;
    expect(stampAndWait).toHaveBeenCalledTimes(5);
    expect(stampAndWait).toHaveBeenLastCalledWith('/repo', 'fifth');
    expect(rpc.call).toHaveBeenCalledWith(
      'session:list',
      { workspacePath: '/repo', limit: 10, offset: 0, origin: ['command-center'] },
      expect.anything(),
    );
  });

  it('waits five seconds total, finishes later batches after a late rejection and re-reads the list', async () => {
    jest.useFakeTimers();
    try {
      records.readRunManifestRootIds.mockReturnValue(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'last']);
      let rejectLate!: (reason: Error) => void;
      stampAndWait.mockImplementation((_workspace, id) => {
        if (id === sdkId) return new Promise((resolve) => setTimeout(resolve, 3000));
        if (id === 'd') return new Promise((_, reject) => { rejectLate = reject; });
        return Promise.resolve();
      });
      const opened = coordinator.openStart();
      await jest.advanceTimersByTimeAsync(4999);
      expect(stampAndWait).toHaveBeenCalledTimes(8);
      expect(rpc.call).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(rpc.call).toHaveBeenCalledTimes(1);
      await opened;
      rejectLate(new Error('late stamp'));
      await jest.advanceTimersByTimeAsync(0);
      expect(stampAndWait).toHaveBeenLastCalledWith('/repo', 'last');
      await jest.advanceTimersByTimeAsync(0);
      expect(rpc.call).toHaveBeenCalledTimes(2);
      expect(rpc.call).toHaveBeenLastCalledWith(
        'session:list',
        expect.objectContaining({ offset: 0, origin: ['command-center'] }),
        expect.anything(),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not re-read the list after late stamps when the workspace changed', async () => {
    jest.useFakeTimers();
    try {
      records.readRunManifestRootIds.mockReturnValue(['a']);
      let finish!: () => void;
      stampAndWait.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
      const opened = coordinator.openStart();
      await jest.advanceTimersByTimeAsync(5000);
      expect(stampAndWait).toHaveBeenCalledWith('/repo', 'a');
      await opened;
      expect(rpc.call).toHaveBeenCalledTimes(1);
      tabs.activeWorkspacePath = '/other';
      finish();
      await jest.advanceTimersByTimeAsync(0);
      expect(rpc.call).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['reopen', 'refresh', 'all sessions'])(
    'cancels the late re-read after a newer %s',
    async (change) => {
      jest.useFakeTimers();
      try {
        records.readRunManifestRootIds.mockReturnValue(['a']);
        let finish!: () => void;
        stampAndWait.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
        const opened = coordinator.openStart();
        await jest.advanceTimersByTimeAsync(5000);
        await opened;
        expect(rpc.call).toHaveBeenCalledTimes(1);
        if (change === 'reopen') await coordinator.openStart();
        else if (change === 'refresh') await coordinator.refreshSessions();
        else coordinator.showAll.set(true);
        const calls = rpc.call.mock.calls.length;
        finish();
        await jest.advanceTimersByTimeAsync(0);
        expect(rpc.call).toHaveBeenCalledTimes(calls);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it('cancels the late re-read after a refresh that starts during the first read', async () => {
    jest.useFakeTimers();
    try {
      records.readRunManifestRootIds.mockReturnValue(['a']);
      let finish!: () => void;
      stampAndWait.mockReturnValueOnce(new Promise<void>((resolve) => { finish = resolve; }));
      const listed = {
        success: true,
        data: { sessions: [{ id: sdkId }], organizationAvailable: true },
      };
      let releaseFirst!: () => void;
      rpc.call.mockImplementationOnce(
        () => new Promise((resolve) => { releaseFirst = () => resolve(listed); }),
      );
      const opened = coordinator.openStart();
      await jest.advanceTimersByTimeAsync(5000);
      expect(rpc.call).toHaveBeenCalledTimes(1);
      const manual = coordinator.refreshSessions();
      releaseFirst();
      await opened;
      await manual;
      finish();
      await jest.advanceTimersByTimeAsync(0);
      expect(rpc.call).toHaveBeenCalledTimes(2);
      expect(coordinator.listStatus()).toBe('ready');
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not re-read the list when the backfill finishes before the deadline', async () => {
    records.readRunManifestRootIds.mockReturnValue(['a', 'b']);
    await coordinator.openStart();
    await Promise.resolve();
    expect(rpc.call).toHaveBeenCalledTimes(1);
  });

  it.each(['workspace', 'request'])(
    'skips the stale list after a %s change and continues stamps only in the same workspace',
    async (change) => {
      records.readRunManifestRootIds.mockReturnValue(['a', 'b', 'c', 'later']);
      let finish!: () => void;
      stampAndWait.mockReturnValueOnce(
        new Promise<void>((resolve) => { finish = resolve; }),
      );
      const opened = coordinator.openStart();
      if (change === 'workspace') tabs.activeWorkspacePath = '/other';
      else await coordinator.refreshSessions();
      finish();
      await opened;
      expect(stampAndWait).toHaveBeenCalledTimes(change === 'workspace' ? 4 : 5);
      expect(rpc.call).toHaveBeenCalledTimes(change === 'workspace' ? 0 : 1);
    },
  );

  it('loads a chosen session through the Command Center restore path', async () => {
    await coordinator.openStart();
    expect(
      await coordinator.chooseSession('33333333-3333-4333-8333-333333333333'),
    ).toBe(rootId);
    expect(tabs.createCommandCenterTab).toHaveBeenCalledWith('Command Center');
    expect(tabs.attachSession).toHaveBeenCalledWith(
      rootId,
      '33333333-3333-4333-8333-333333333333',
    );
    expect(chat.switchSession).toHaveBeenCalledWith(
      '33333333-3333-4333-8333-333333333333',
      { targetTabId: rootId },
    );
    expect(store.sessionId()).toBe('33333333-3333-4333-8333-333333333333');
    expect(requestCanvasTab).toHaveBeenLastCalledWith(
      rootId,
      '/repo',
      'Command Center',
      false,
    );
  });

  it('creates a new session on send from the start state', async () => {
    tabs.tabs.mockReturnValue([other]);
    await coordinator.openStart();
    requestCanvasTab.mockClear();
    expect(await coordinator.send('objective')).toBe(true);
    expect(tabs.createCommandCenterTab).toHaveBeenCalledWith('Command Center');
    expect(requestCanvasTab).toHaveBeenCalledWith(rootId, '/repo', 'Command Center', false);
    expect(sender.send).toHaveBeenCalledWith(
      'objective',
      expect.objectContaining({ tabId: rootId }),
    );
  });

  it('uses only the chosen root when another tab has interleaved activity', async () => {
    await coordinator.openStart();
    expect(await coordinator.chooseSession(sdkId)).toBe(rootId);
    expect(store.markedTabId()).toBe(rootId);
    expect(store.sessionId()).toBe(sdkId);
    expect(tabs.switchTab).toHaveBeenCalledWith(rootId);
    coordinator.answerQuestion({ id: 'question', answers: {} });
    expect(chat.handleQuestionResponse).toHaveBeenCalledWith(
      expect.anything(),
      rootId,
    );
  });

  it('retries an unfinished marked-tab restore before reporting idle', async () => {
    const unfinished = { ...root, messages: [], hasLiveSession: false };
    tabs.tabs.mockReturnValue([unfinished, other]);
    chat.switchSession.mockRejectedValueOnce(new Error('restore failed'));

    await coordinator.openStart();
    expect(await coordinator.chooseSession(sdkId)).toBeNull();
    expect(requestCanvasTab).not.toHaveBeenCalled();
    expect(store.sessionStatus()).toBe('error');
    expect(chat.switchSession).toHaveBeenCalledWith(sdkId, {
      targetTabId: rootId,
    });

    expect(await coordinator.chooseSession(sdkId)).toBe(rootId);
    expect(requestCanvasTab).toHaveBeenCalledWith(rootId, '/repo', 'Command Center', false);
    expect(chat.switchSession).toHaveBeenCalledTimes(2);
    expect(store.sessionStatus()).toBe('idle');
  });

  it('skips queued tab ids and retries once the queue drops the request', async () => {
    canvasTabRequests.mockReturnValue([{ tabId: rootId }]);
    await coordinator.openStart();
    expect(requestCanvasTab).not.toHaveBeenCalled();
    canvasTabRequests.mockReturnValue([{ tabId: otherId }]);
    await coordinator.openStart();
    expect(requestCanvasTab).toHaveBeenCalledTimes(1);
  });

  it('resumes an idle marked tab without requeuing its confirmed tile', async () => {
    await coordinator.openStart();
    requestCanvasTab.mockClear();
    expect(await coordinator.chooseSession(sdkId)).toBe(rootId);
    expect(store.sessionStatus()).toBe('idle');
    await coordinator.openStart();
    expect(requestCanvasTab).not.toHaveBeenCalled();
  });

  it('forgets an adopted tab on close but keeps it across a reset', async () => {
    await coordinator.openStart();
    const closed = tabs.onTabClosed.mock.calls[0][0];
    closed({ kind: 'reset', tabId: rootId });
    await coordinator.openStart();
    expect(requestCanvasTab).toHaveBeenCalledTimes(1);
    closed({ kind: 'close', tabId: rootId });
    await coordinator.openStart();
    expect(requestCanvasTab).toHaveBeenCalledTimes(2);
  });

  it('requests a non-focusing tile when reusing a marked draft and retries on entry', async () => {
    tabs.tabs.mockReturnValue([{ ...root, claudeSessionId: undefined, messages: [] }]);
    requestCanvasTab.mockResolvedValue(false);
    await coordinator.openStart();
    requestCanvasTab.mockClear();
    expect(coordinator.chooseCurrentTab()).toBe(rootId);
    await coordinator.openStart();
    expect(requestCanvasTab.mock.calls).toEqual([
      [rootId, '/repo', 'Command Center', false],
      [rootId, '/repo', 'Command Center', false],
    ]);
    expect(chat.switchSession).not.toHaveBeenCalled();
  });

  it('shows an error state without a workspace', async () => {
    tabs.activeWorkspacePath = '';
    await coordinator.openStart();
    expect(coordinator.listStatus()).toBe('error');
    expect(store.toast()?.message).toBe(
      'Open a workspace to use Command Center.',
    );
  });

  it('closes a failed new restore and permits retry', async () => {
    records.readActiveTabId.mockReturnValueOnce(rootId);
    chat.switchSession.mockRejectedValueOnce(new Error('restore failed'));
    await coordinator.openStart();
    requestCanvasTab.mockClear();
    expect(await coordinator.chooseSession(otherId)).toBeNull();
    expect(requestCanvasTab).not.toHaveBeenCalled();
    expect(tabs.forceCloseTab).toHaveBeenCalledWith(rootId);
    expect(records.setActiveTabId).toHaveBeenCalledWith('/repo', null);
    expect(await coordinator.chooseSession(otherId)).toBe(rootId);
    expect(chat.switchSession).toHaveBeenCalledTimes(2);
  });

  it('ignores a second selection while restore is in flight', async () => {
    let finish!: () => void;
    chat.switchSession.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
    );
    await coordinator.openStart();
    const first = coordinator.chooseSession(otherId);
    expect(coordinator.choosing()).toBe(true);
    expect(await coordinator.chooseSession(sdkId)).toBeNull();
    expect(tabs.createCommandCenterTab).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(coordinator.choosing()).toBe(false);
  });

  it('paginates All sessions and retries after a failed page', async () => {
    const page = Array.from({ length: 50 }, (_, i) => ({
      id: `${i}`,
      lastActivityAt: i,
    }));
    rpc.call
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: page, hasMore: true, organizationAvailable: true },
      })
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: page, hasMore: true, organizationAvailable: true },
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [{ id: 'last', lastActivityAt: 51 }],
          hasMore: false,
          organizationAvailable: true,
        },
      });
    coordinator.showAll.set(true);
    await coordinator.refreshSessions();
    expect(coordinator.listStatus()).toBe('error');
    await coordinator.refreshSessions();
    expect(coordinator.listStatus()).toBe('ready');
    expect(coordinator.sessions()).toHaveLength(51);
    expect(rpc.call).toHaveBeenLastCalledWith(
      'session:list',
      expect.objectContaining({ offset: 50 }),
      expect.anything(),
    );
  });

  it('keeps filtered backend order and advances by raw page length across duplicates', async () => {
    const pinned = { id: 'pinned', lastActivityAt: 1 };
    const recent = { id: 'recent', lastActivityAt: 3 };
    const older = { id: 'older', lastActivityAt: 2 };
    rpc.call
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: [pinned, recent], hasMore: true, organizationAvailable: true },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: [recent, older], hasMore: true, organizationAvailable: true },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: [], hasMore: false, organizationAvailable: true },
      });
    coordinator.showAll.set(true);
    await coordinator.refreshSessions();
    expect(coordinator.sessions()).toEqual([pinned, recent, older]);
    expect(rpc.call.mock.calls.map(([, params]) => [params.offset, params.origin]))
      .toEqual([[0, ['command-center']], [2, ['command-center']], [4, ['command-center']]]);
  });

  it.each([false, undefined])('restarts at offset zero in legacy mode for availability %s', async (availability) => {
    const older = { id: 'older', lastActivityAt: 1 };
    const recent = { id: 'recent', lastActivityAt: 2 };
    rpc.call
      .mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [{ id: 'discarded' }],
          hasMore: true,
          organizationAvailable: availability,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: [older], hasMore: true },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: [older, recent], hasMore: false },
      });
    coordinator.showAll.set(true);
    await coordinator.refreshSessions();
    expect(coordinator.sessions()).toEqual([recent, older]);
    expect(rpc.call.mock.calls.map(([, params]) => params)).toEqual([
      { workspacePath: '/repo', limit: 50, offset: 0, origin: ['command-center'] },
      { workspacePath: '/repo', limit: 50, offset: 0 },
      { workspacePath: '/repo', limit: 50, offset: 1 },
    ]);
  });

  it('fails a filtered list if a later page loses organization support', async () => {
    rpc.call
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: [{ id: 'filtered' }], hasMore: true, organizationAvailable: true },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: [{ id: 'unfiltered' }] },
      });
    coordinator.showAll.set(true);
    await coordinator.refreshSessions();
    expect(rpc.call).toHaveBeenCalledTimes(2);
    expect(coordinator.listStatus()).toBe('error');
    expect(coordinator.sessions()).toEqual([]);
  });

  it('refuses to resume an SDK session already open in another tab', async () => {
    tabs.findTabBySessionId.mockReturnValue(other);

    await coordinator.openStart();
    expect(await coordinator.chooseSession(otherId)).toBeNull();
    expect(tabs.switchTab).toHaveBeenCalledWith(otherId);
    expect(tabs.createCommandCenterTab).not.toHaveBeenCalled();
    expect(tabs.attachSession).not.toHaveBeenCalled();
    expect(chat.switchSession).not.toHaveBeenCalled();
    expect(store.toast()?.message).toBe(
      'This session is already open in another tab. Close it there to resume it in Command Center.',
    );
  });

  it('ignores an older session-list response after a newer refresh completes', async () => {
    let resolveOld!: (value: {
      success: boolean;
      data: { sessions: typeof sessions };
    }) => void;
    const sessions = [{ id: sdkId, name: 'Old', lastActivityAt: 1 }];
    rpc.call.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveOld = resolve;
      }),
    );
    rpc.call.mockResolvedValueOnce({
      success: true,
      data: {
        sessions: [{ ...sessions[0], name: 'New' }],
        organizationAvailable: true,
      },
    });

    const oldRequest = coordinator.refreshSessions();
    await coordinator.refreshSessions();
    resolveOld({ success: true, data: { sessions } });
    await oldRequest;

    expect(coordinator.sessions()[0].name).toBe('New');
    expect(coordinator.listStatus()).toBe('ready');
  });

  it('releases voice and resets meters when starting a new Command Center', async () => {
    coordinator.newCommandCenter();
    const lock = TestBed.inject(CommandCenterSendLockService);
    coordinator.startVoice();
    store.updateLevels(0.8, 0.8);

    expect(coordinator.newCommandCenter()).toBe(rootId);
    expect(lock.isHeld(rootId)).toBe(false);
    expect([store.inputLevel(), store.outputLevel()]).toEqual([0, 0]);
  });

  it('holds voice sends for nonowners while capture holds the lock and releases it locally without abort', async () => {
    await coordinator.openStart();
    await coordinator.chooseSession(sdkId);
    const lock = TestBed.inject(CommandCenterSendLockService);
    coordinator.startVoice();
    expect(lock.isHeld(rootId)).toBe(true);
    expect(lock.isHeld(otherId)).toBe(false);
    await coordinator.send('objective');
    expect(sender.send).toHaveBeenCalledWith(
      'objective',
      expect.objectContaining({
        tabId: rootId,
        ownerToken: expect.any(String),
      }),
    );
    store.updateLevels(0.8, 0.8);
    coordinator.stopVoiceLocally();
    expect(lock.isHeld(rootId)).toBe(false);
    expect([store.inputLevel(), store.outputLevel()]).toEqual([0, 0]);
    coordinator.startVoice();
    expect(lock.isHeld(rootId)).toBe(true);
    expect(rpc.call).not.toHaveBeenCalledWith('chat:abort', expect.anything());
  });

  it('confirmed Stop aborts the owned session and leaves capture and its lock alive', async () => {
    await coordinator.openStart();
    await coordinator.chooseSession(sdkId);
    const lock = TestBed.inject(CommandCenterSendLockService);
    coordinator.startVoice();
    store.updateLevels(0.4, 0.6);
    store.setSessionStatus('running');
    expect(await coordinator.stop()).toBe(true);
    expect(rpc.call).toHaveBeenCalledWith('chat:abort', {
      sessionId: sdkId,
      source: 'command-center',
    });
    expect(store.sessionStatus()).toBe('stopped');
    expect(lock.isHeld(rootId)).toBe(true);
    expect([store.inputLevel(), store.outputLevel()]).toEqual([0.4, 0.6]);
  });

  it.each([
    ['a rejected abort', () => rpc.call.mockResolvedValueOnce({ success: false })],
    ['an abort exception', () => rpc.call.mockRejectedValueOnce(new Error('x'))],
  ])('reports %s without showing Stopped', async (_name, arrange) => {
    store.setSession(rootId, sdkId, '/repo');
    store.setSessionStatus('running');
    arrange();
    // CodeRabbit 4813752557: a failed abort reports false so no success toast follows.
    expect(await coordinator.stop()).toBe(false);
    expect(store.sessionStatus()).toBe('error');
    expect(store.toast()).toEqual({
      message: 'Could not stop the session.',
      tone: 'error',
    });
  });

  it('leaves a newer binding untouched when an abort settles late', async () => {
    store.setSession(rootId, sdkId, '/repo');
    let resolveAbort!: (value: { success: boolean }) => void;
    rpc.call.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAbort = resolve;
      }),
    );
    const pending = coordinator.stop();
    store.setSession(otherId, 'new-session', '/repo');
    store.setSessionStatus('idle');
    resolveAbort({ success: false });
    expect(await pending).toBe(false);
    expect(store.sessionStatus()).toBe('idle');
    expect(store.toast()).toBeNull();
  });

  it('sends a status turn as the plain request with its context on the private option', async () => {
    await coordinator.openStart();
    await coordinator.chooseSession(sdkId);
    coordinator.setStatusContextProvider(
      () => '<COMMAND_CENTER_STATUS_CONTEXT>\nx\n</COMMAND_CENTER_STATUS_CONTEXT>',
    );
    await coordinator.send('normal');
    await coordinator.sendStatusTurn('status');
    expect(sender.send.mock.calls[0][0]).toBe('normal');
    expect(sender.send.mock.calls[0][1]).not.toHaveProperty(
      'commandCenterStatusContext',
    );
    expect(sender.send.mock.calls[1][0]).toBe('status');
    expect(sender.send.mock.calls[1][1]).toEqual(
      expect.objectContaining({
        tabId: rootId,
        commandCenterStatusContext:
          '<COMMAND_CENTER_STATUS_CONTEXT>\nx\n</COMMAND_CENTER_STATUS_CONTEXT>',
      }),
    );
  });

  it('releases a page attachments provider on an ownership-checked callback', async () => {
    await coordinator.openStart();
    await coordinator.chooseSession(sdkId);
    const removeSentA = jest.fn();
    const releaseA = coordinator.setAttachmentsProvider(() => ({
      options: { files: ['a.txt'] },
      removeSent: removeSentA,
    }));

    await coordinator.send('with a attached');
    expect(sender.send.mock.calls[0][1]).toEqual(
      expect.objectContaining({ files: ['a.txt'] }),
    );
    expect(removeSentA).toHaveBeenCalledTimes(1);

    releaseA();
    await coordinator.send('after release');
    expect(sender.send.mock.calls[1][1]).not.toHaveProperty('files');
  });

  it('does not clear a newer attachments provider when an older release runs late', async () => {
    await coordinator.openStart();
    await coordinator.chooseSession(sdkId);
    const releaseA = coordinator.setAttachmentsProvider(() => ({
      options: { files: ['a.txt'] },
      removeSent: jest.fn(),
    }));
    coordinator.setAttachmentsProvider(() => ({
      options: { files: ['b.txt'] },
      removeSent: jest.fn(),
    }));

    releaseA();
    await coordinator.send('after a stale release');
    expect(sender.send.mock.calls[0][1]).toEqual(
      expect.objectContaining({ files: ['b.txt'] }),
    );
  });

  it('omits the private option when no status context is available', async () => {
    store.setSession(rootId, sdkId, '/repo');
    coordinator.setStatusContextProvider(() => null);
    await coordinator.sendStatusTurn('status');
    expect(sender.send).toHaveBeenCalledWith('status', expect.any(Object));
    expect(sender.send.mock.calls[0][1]).not.toHaveProperty(
      'commandCenterStatusContext',
    );
  });

  it.each([
    [
      'send',
      (subject: CommandCenterSessionCoordinator) => subject.send('turn'),
    ],
    [
      'sendStatusTurn',
      (subject: CommandCenterSessionCoordinator) =>
        subject.sendStatusTurn('status'),
    ],
    [
      'sendLaunchTurn',
      (subject: CommandCenterSessionCoordinator) =>
        subject.sendLaunchTurn('launch'),
    ],
  ])(
    'refuses %s while the marked tab belongs to another workspace',
    async (_name, send) => {
      store.setSession(rootId, sdkId, '/repo');
      store.setSessionStatus('running');
      tabs.activeWorkspacePath = '/other';

      expect(await send(coordinator)).toBe(false);
      expect(sender.send).not.toHaveBeenCalled();
      expect(store.sessionStatus()).toBe('running');
      expect(store.toast()).toEqual({
        message:
          'Command Center is switching to the selected workspace. Send again when it is ready.',
        tone: 'error',
      });
    },
  );

  it.each([
    [
      'send',
      (subject: CommandCenterSessionCoordinator) => subject.send('turn'),
    ],
    [
      'sendStatusTurn',
      (subject: CommandCenterSessionCoordinator) =>
        subject.sendStatusTurn('status'),
    ],
    [
      'sendLaunchTurn',
      (subject: CommandCenterSessionCoordinator) =>
        subject.sendLaunchTurn('launch'),
    ],
  ])(
    'sends %s when the marked tab matches the workspace',
    async (_name, send) => {
      store.setSession(rootId, sdkId, '/repo');

      expect(await send(coordinator)).toBe(true);
      expect(sender.send).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ tabId: rootId }),
      );
      expect(store.sessionStatus()).toBe('running');
    },
  );

  it('reports a send rejection with safe text and an error status', async () => {
    await coordinator.openStart();
    await coordinator.chooseSession(sdkId);
    sender.send.mockResolvedValueOnce({
      success: false,
      error: 'private path',
    });
    expect(await coordinator.send('turn')).toBe(false);
    expect(store.sessionStatus()).toBe('error');
    expect(store.toast()).toEqual({
      message: 'Could not send the Command Center message.',
      tone: 'error',
    });
  });

  it.each([
    ['success', { success: true }, true],
    ['failure', { success: false }, false],
  ])(
    'leaves a newer binding untouched after an in-flight %s',
    async (_name, result, expected) => {
      store.setSession(rootId, sdkId, '/repo');
      let resolveSend!: (value: { success: boolean }) => void;
      sender.send.mockReturnValueOnce(
        new Promise<{ success: boolean }>((resolve) => {
          resolveSend = resolve;
        }),
      );
      const pending = coordinator.send('turn');
      store.setSession(otherId, 'new-session', '/other');
      store.setSessionStatus('idle');
      resolveSend(result);
      expect(await pending).toBe(expected);
      expect(store.markedTabId()).toBe(otherId);
      expect(store.workspace()).toBe('/other');
      expect(store.sessionId()).toBe('new-session');
      expect(store.sessionStatus()).toBe('idle');
      expect(store.toast()).toBeNull();
    },
  );

  it('does not show a send exception on a newer binding', async () => {
    store.setSession(rootId, sdkId, '/repo');
    let rejectSend!: (error: Error) => void;
    sender.send.mockReturnValueOnce(
      new Promise((_, reject) => {
        rejectSend = reject;
      }),
    );
    const pending = coordinator.send('turn');
    store.setSession(otherId, 'new-session', '/other');
    store.setSessionStatus('idle');
    rejectSend(new Error('private path'));
    expect(await pending).toBe(false);
    expect(store.markedTabId()).toBe(otherId);
    expect(store.workspace()).toBe('/other');
    expect(store.sessionStatus()).toBe('idle');
    expect(store.toast()).toBeNull();
  });

  it('sets the current session and running status after a successful send', async () => {
    store.setSession(rootId, null, '/repo');
    expect(await coordinator.send('turn')).toBe(true);
    expect(store.sessionId()).toBe(sdkId);
    expect(store.sessionStatus()).toBe('running');
  });

  it('refuses a send if the workspace changes while opening a tab', async () => {
    jest.spyOn(coordinator, 'newCommandCenter').mockImplementationOnce(() => {
      tabs.activeWorkspacePath = '/other';
      return rootId;
    });
    const pending = coordinator.send('turn');
    expect(await pending).toBe(false);
    expect(sender.send).not.toHaveBeenCalled();
    expect(store.toast()).toEqual({
      message:
        'Command Center is switching to the selected workspace. Send again when it is ready.',
      tone: 'error',
    });
  });
});
