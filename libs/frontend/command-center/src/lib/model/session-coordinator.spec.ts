import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ActionBannerService,
  ComposerRestoreService,
  MessageValidationService,
  StreamViewportController,
  UltracodeStateService,
  FollowUpQueueService,
  ChatStore,
  CommandCenterOriginStampAdapter,
  MessageSenderService,
  type ChatFile,
  type ComposerImage,
} from '@ptah-extension/chat';
import {
  ConversationRegistry,
  TabSessionBinding,
  CommandCenterRecordsService,
  CommandCenterSendLockService,
  QueuedFollowUpStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import {
  AppStateManager,
  ClaudeRpcService,
  AuthStateService,
  EffortStateService,
  ModelStateService,
  PtahCliStateService,
  VSCodeService,
} from '@ptah-extension/core';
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
  const sampleFile = (name = 'a.txt'): ChatFile => ({
    path: `/repo/${name}`,
    name,
    size: 12,
    type: 'text',
    isLarge: false,
    tokenEstimate: 3,
  });
  const sampleImage = (id = 'img-1'): ComposerImage => ({
    id,
    data: 'abc',
    mediaType: 'image/png',
    dataUrl: 'data:image/png;base64,abc',
    name: `${id}.png`,
  });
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
    removedWorkspace$: ReturnType<
      typeof signal<{ path: string; seq: number } | null>
    >;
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
  let sender: { send: jest.Mock; submitQueuedFollowUp: jest.Mock };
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
      removedWorkspace$: signal<{ path: string; seq: number } | null>(null),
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
    sender = {
      send: jest.fn(async () => ({ success: true })),
      submitQueuedFollowUp: jest.fn(async () => ({
        success: true,
        data: {
          success: true,
          sessionId: sdkId,
          enqueued: true,
          queueState: 'queued',
        },
      })),
    };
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
        {
          provide: CommandCenterOriginStampAdapter,
          useValue: { stampAndWait },
        },
        {
          provide: AppStateManager,
          useValue: { requestCanvasTab, canvasTabRequests },
        },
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
      commandCenterOrigin: {
        ...root.commandCenterOrigin,
        workspaceId: '/other',
      },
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
      .mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      )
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
      {
        workspacePath: '/repo',
        limit: 10,
        offset: 0,
        origin: ['command-center'],
      },
      expect.anything(),
    );
  });

  it('waits five seconds total, finishes later batches after a late rejection and re-reads the list', async () => {
    jest.useFakeTimers();
    try {
      records.readRunManifestRootIds.mockReturnValue([
        'a',
        'b',
        'c',
        'd',
        'e',
        'f',
        'g',
        'last',
      ]);
      let rejectLate!: (reason: Error) => void;
      stampAndWait.mockImplementation((_workspace, id) => {
        if (id === sdkId)
          return new Promise((resolve) => setTimeout(resolve, 3000));
        if (id === 'd')
          return new Promise((_, reject) => {
            rejectLate = reject;
          });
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
      stampAndWait.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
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
        stampAndWait.mockReturnValueOnce(
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
        );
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
      stampAndWait.mockReturnValueOnce(
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
      const listed = {
        success: true,
        data: { sessions: [{ id: sdkId }], organizationAvailable: true },
      };
      let releaseFirst!: () => void;
      rpc.call.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            releaseFirst = () => resolve(listed);
          }),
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
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      );
      const opened = coordinator.openStart();
      if (change === 'workspace') tabs.activeWorkspacePath = '/other';
      else await coordinator.refreshSessions();
      finish();
      await opened;
      expect(stampAndWait).toHaveBeenCalledTimes(
        change === 'workspace' ? 4 : 5,
      );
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
    expect(requestCanvasTab).toHaveBeenCalledWith(
      rootId,
      '/repo',
      'Command Center',
      false,
    );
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
    expect(requestCanvasTab).toHaveBeenCalledWith(
      rootId,
      '/repo',
      'Command Center',
      false,
    );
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
    tabs.tabs.mockReturnValue([
      { ...root, claudeSessionId: undefined, messages: [] },
    ]);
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
        data: {
          sessions: [pinned, recent],
          hasMore: true,
          organizationAvailable: true,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [recent, older],
          hasMore: true,
          organizationAvailable: true,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        data: { sessions: [], hasMore: false, organizationAvailable: true },
      });
    coordinator.showAll.set(true);
    await coordinator.refreshSessions();
    expect(coordinator.sessions()).toEqual([pinned, recent, older]);
    expect(
      rpc.call.mock.calls.map(([, params]) => [params.offset, params.origin]),
    ).toEqual([
      [0, ['command-center']],
      [2, ['command-center']],
      [4, ['command-center']],
    ]);
  });

  it.each([false, undefined])(
    'restarts at offset zero in legacy mode for availability %s',
    async (availability) => {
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
        {
          workspacePath: '/repo',
          limit: 50,
          offset: 0,
          origin: ['command-center'],
        },
        { workspacePath: '/repo', limit: 50, offset: 0 },
        { workspacePath: '/repo', limit: 50, offset: 1 },
      ]);
    },
  );

  it('fails a filtered list if a later page loses organization support', async () => {
    rpc.call
      .mockResolvedValueOnce({
        success: true,
        data: {
          sessions: [{ id: 'filtered' }],
          hasMore: true,
          organizationAvailable: true,
        },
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
    [
      'a rejected abort',
      () => rpc.call.mockResolvedValueOnce({ success: false }),
    ],
    [
      'an abort exception',
      () => rpc.call.mockRejectedValueOnce(new Error('x')),
    ],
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

  it('shares one Stop promise per target and frees it after an abort error', async () => {
    store.setSession(rootId, sdkId, '/repo');
    let reject!: (reason: Error) => void;
    rpc.call.mockReturnValueOnce(
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
    );
    const first = coordinator.stop();
    expect(coordinator.stop()).toBe(first);
    expect(rpc.call).toHaveBeenCalledTimes(1);
    tabs.findTabByIdAcrossWorkspaces.mockImplementation((id: string) => ({
      tab: { ...root, id, claudeSessionId: id === rootId ? sdkId : otherId },
    }));
    store.setSession(otherId, otherId, '/repo');
    expect(await coordinator.stop()).toBe(true);
    store.setSession(rootId, sdkId, '/repo');
    expect(coordinator.stop()).toBe(first);
    reject(new Error('offline'));
    expect(await first).toBe(false);
    expect(await coordinator.stop()).toBe(true);
    expect(rpc.call).toHaveBeenCalledTimes(3);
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
      () =>
        '<COMMAND_CENTER_STATUS_CONTEXT>\nx\n</COMMAND_CENTER_STATUS_CONTEXT>',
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
    const releaseA = coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: ['a.txt'] },
        removeSent: removeSentA,
      }),
      restoreAttachments: jest.fn(),
    });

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
    const releaseA = coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: ['a.txt'] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: jest.fn(),
    });
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: ['b.txt'] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: jest.fn(),
    });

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

  it('routes a running bound tab through sender.send with ownerToken and status context, records queued id, and leaves session status unchanged', async () => {
    const streamingRoot = { ...root, status: 'streaming' };
    tabs.tabs.mockReturnValue([streamingRoot, other]);
    tabs.findTabByIdAcrossWorkspaces.mockImplementation((id: string) => ({
      tab: id === rootId ? streamingRoot : other,
    }));
    store.setSession(rootId, sdkId, '/repo');
    store.setSessionStatus('idle');
    coordinator.setStatusContextProvider(() => 'status-ctx');
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: {
        clientMessageId: 'queued-msg-1',
        tabId: rootId,
        sessionId: sdkId,
      },
    });

    const pending = coordinator.sendStatusTurn('Follow up while busy');
    expect(await pending).toBe(true);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.send).toHaveBeenCalledWith(
      'Follow up while busy',
      expect.objectContaining({
        tabId: rootId,
        ownerToken: expect.any(String),
        commandCenterStatusContext: 'status-ctx',
      }),
    );
    expect(sender.submitQueuedFollowUp).not.toHaveBeenCalled();
    expect(coordinator.queuedMessageIdFor(pending)).toBe('queued-msg-1');
    expect(store.markedTabId()).toBe(rootId);
    expect(store.sessionId()).toBe(sdkId);
    expect(store.sessionStatus()).toBe('idle');
  });

  it('removes sent attachments when sender.send returns queued on a running bound tab', async () => {
    const streamingRoot = { ...root, status: 'streaming' };
    tabs.tabs.mockReturnValue([streamingRoot, other]);
    tabs.findTabByIdAcrossWorkspaces.mockImplementation((id: string) => ({
      tab: id === rootId ? streamingRoot : other,
    }));
    store.setSession(rootId, sdkId, '/repo');
    const removeSent = jest.fn();
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: ['a.txt'] },
        removeSent,
      }),
      restoreAttachments: jest.fn(),
    });
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: {
        clientMessageId: 'queued-msg-att',
        tabId: rootId,
        sessionId: sdkId,
      },
    });

    const pending = coordinator.send('Follow up with attachment');
    expect(await pending).toBe(true);
    expect(sender.send).toHaveBeenCalledWith(
      'Follow up with attachment',
      expect.objectContaining({
        tabId: rootId,
        ownerToken: expect.any(String),
        files: ['a.txt'],
      }),
    );
    expect(sender.submitQueuedFollowUp).not.toHaveBeenCalled();
    expect(coordinator.queuedMessageIdFor(pending)).toBe('queued-msg-att');
    expect(removeSent).toHaveBeenCalledTimes(1);
  });

  it('keeps an already running session status when sender.send returns queued', async () => {
    const streamingRoot = { ...root, status: 'streaming' };
    tabs.tabs.mockReturnValue([streamingRoot, other]);
    tabs.findTabByIdAcrossWorkspaces.mockImplementation((id: string) => ({
      tab: id === rootId ? streamingRoot : other,
    }));
    store.setSession(rootId, sdkId, '/repo');
    store.setSessionStatus('running');
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: {
        clientMessageId: 'queued-msg-2',
        tabId: rootId,
        sessionId: sdkId,
      },
    });

    const pending = coordinator.send('Another follow-up');
    expect(await pending).toBe(true);
    expect(coordinator.queuedMessageIdFor(pending)).toBe('queued-msg-2');
    expect(sender.submitQueuedFollowUp).not.toHaveBeenCalled();
    expect(store.sessionStatus()).toBe('running');
  });

  it('keeps the failure path unchanged and does not call submitQueuedFollowUp on failure or busy refusal', async () => {
    store.setSession(rootId, sdkId, '/repo');
    const removeSent = jest.fn();
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: ['a.txt'] },
        removeSent,
      }),
      restoreAttachments: jest.fn(),
    });
    sender.send.mockResolvedValueOnce({
      success: false,
      errorCode: 'CODEX_BUSY',
      error: 'Codex is busy',
    });

    const pending = coordinator.send('Will fail');
    expect(await pending).toBe(false);
    expect(sender.send).toHaveBeenCalledTimes(1);
    expect(sender.submitQueuedFollowUp).not.toHaveBeenCalled();
    expect(coordinator.queuedMessageIdFor(pending)).toBeNull();
    expect(removeSent).not.toHaveBeenCalled();
    expect(store.sessionStatus()).toBe('error');
    expect(store.toast()).toEqual({
      message: 'Could not send the Command Center message.',
      tone: 'error',
    });
  });

  it('subscribes to QueuedFollowUpStore and restores draft text, attachments, and failure state when a queued send fails', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    const streamingRoot = { ...root, status: 'streaming' };
    tabs.tabs.mockReturnValue([streamingRoot, other]);
    tabs.findTabByIdAcrossWorkspaces.mockImplementation((id: string) => ({
      tab: id === rootId ? streamingRoot : other,
    }));
    store.setSession(rootId, sdkId, '/repo');
    const removeSent = jest.fn();
    const restoreAttachments = jest.fn();
    const file = sampleFile();
    const image = sampleImage();
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [image] },
        removeSent,
      }),
      restoreAttachments,
    });
    const draftRestorer = jest.fn((text: string) => {
      const existing = store.draft();
      store.setDraft({
        ...existing,
        segments: text ? [{ kind: 'user', text }] : [],
        text,
      });
    });
    coordinator.setDraftRestorer(draftRestorer);
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: { clientMessageId: 'q-fail-1', tabId: rootId, sessionId: sdkId },
    });
    followUpStore.add({
      clientMessageId: 'q-fail-1',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Follow up with attachment',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Follow up with attachment')).toBe(true);
    expect(removeSent).toHaveBeenCalledTimes(1);
    expect(restoreAttachments).not.toHaveBeenCalled();

    followUpStore.settle('q-fail-1', 'failed');

    expect(restoreAttachments).toHaveBeenCalledWith([file], [image]);
    expect(draftRestorer).toHaveBeenCalledWith('Follow up with attachment');
    expect(store.draft().text).toBe('Follow up with attachment');
    expect(store.sendError()).toBe('failed');
    expect(store.toast()).toEqual({
      message: 'Could not send the Command Center message. Your draft is kept.',
      tone: 'error',
    });
  });

  it('keeps newly typed draft text without duplicating when a queued send fails', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    sender.send
      .mockResolvedValueOnce({
        success: true,
        queued: {
          clientMessageId: 'q-merge-1',
          tabId: rootId,
          sessionId: sdkId,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        queued: {
          clientMessageId: 'q-dedupe-1',
          tabId: rootId,
          sessionId: sdkId,
        },
      });

    followUpStore.add({
      clientMessageId: 'q-merge-1',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Failed message',
      isCommand: false,
      phase: 'queued',
    });
    expect(await coordinator.send('Failed message')).toBe(true);
    store.setDraft({
      ...store.draft(),
      segments: [{ kind: 'user', text: 'Typed later' }],
      text: 'Typed later',
    });

    followUpStore.settle('q-merge-1', 'failed');
    expect(store.draft().text).toBe('Failed message\nTyped later');

    followUpStore.add({
      clientMessageId: 'q-dedupe-1',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Failed message\nTyped later',
      isCommand: false,
      phase: 'queued',
    });
    expect(await coordinator.send('Failed message\nTyped later')).toBe(true);
    followUpStore.settle('q-dedupe-1', 'failed');
    expect(store.draft().text).toBe('Failed message\nTyped later');
  });

  it.each(['delivered', 'steered'] as const)(
    'does not restore draft or show error when a queued send settles %s',
    async (outcome) => {
      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      store.setSession(rootId, sdkId, '/repo');
      const restoreAttachments = jest.fn();
      const file = sampleFile();
      coordinator.setAttachmentsProvider({
        snapshot: () => ({
          options: { files: [file.path] },
          attachments: { files: [file], images: [] },
          removeSent: jest.fn(),
        }),
        restoreAttachments,
      });
      const id = `q-${outcome}`;
      sender.send.mockResolvedValueOnce({
        success: true,
        queued: { clientMessageId: id, tabId: rootId, sessionId: sdkId },
      });
      followUpStore.add({
        clientMessageId: id,
        tabId: rootId,
        sessionId: sdkId,
        content: 'Queued message',
        isCommand: false,
        phase: 'queued',
      });

      expect(await coordinator.send('Queued message')).toBe(true);
      followUpStore.settle(id, outcome);

      expect(restoreAttachments).not.toHaveBeenCalled();
      expect(store.draft().text).toBe('');
      expect(store.sendError()).toBeNull();
      expect(store.toast()).toBeNull();
    },
  );

  it('restores draft text and attachments without error state or toast when a queued send settles withdrawn', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    const restoreAttachments = jest.fn();
    const file = sampleFile();
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments,
    });
    const draftRestorer = jest.fn((text: string) => {
      const existing = store.draft();
      store.setDraft({
        ...existing,
        segments: text ? [{ kind: 'user', text }] : [],
        text,
      });
    });
    coordinator.setDraftRestorer(draftRestorer);
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: {
        clientMessageId: 'q-withdrawn',
        tabId: rootId,
        sessionId: sdkId,
      },
    });
    followUpStore.add({
      clientMessageId: 'q-withdrawn',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Withdrawn message',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Withdrawn message')).toBe(true);
    followUpStore.settle('q-withdrawn', 'withdrawn');

    expect(restoreAttachments).toHaveBeenCalledWith([file], []);
    expect(draftRestorer).toHaveBeenCalledWith('Withdrawn message');
    expect(store.draft().text).toBe('Withdrawn message');
    expect(store.sendError()).toBeNull();
    expect(store.toast()).toBeNull();
  });

  it('shows the error toast at once when a queued send fails on another tab and restores on return', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    const restoreAttachments = jest.fn();
    const file = sampleFile();
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments,
    });
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: {
        clientMessageId: 'q-fail-away',
        tabId: rootId,
        sessionId: sdkId,
      },
    });
    followUpStore.add({
      clientMessageId: 'q-fail-away',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Secret failed message',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Secret failed message')).toBe(true);
    store.setSession(otherId, 'other-sess', '/other');
    tabs.activeWorkspacePath = '/other';
    TestBed.flushEffects();

    followUpStore.settle('q-fail-away', 'failed');
    expect(restoreAttachments).not.toHaveBeenCalled();
    expect(store.draft().text).toBe('');
    expect(store.sendError()).toBeNull();
    expect(store.toast()).toEqual({
      message: 'Could not send the Command Center message. Your draft is kept.',
      tone: 'error',
    });

    // Same tabId in a different workspace must not restore the /repo entry.
    store.setSession(rootId, sdkId, '/other');
    TestBed.flushEffects();
    expect(restoreAttachments).not.toHaveBeenCalled();
    expect(store.draft().text).toBe('');

    // Returning to the original tab in the same workspace restores it.
    store.setSession(rootId, sdkId, '/repo');
    tabs.activeWorkspacePath = '/repo';
    TestBed.flushEffects();

    expect(restoreAttachments).toHaveBeenCalledWith([file], []);
    expect(store.draft().text).toBe('Secret failed message');
    expect(store.sendError()).toBe('failed');
  });

  it('queues a withdrawn send on another tab without an error toast and restores on return', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    const restoreAttachments = jest.fn();
    const file = sampleFile('b.txt');
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments,
    });
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: {
        clientMessageId: 'q-withdraw-away',
        tabId: rootId,
        sessionId: sdkId,
      },
    });
    followUpStore.add({
      clientMessageId: 'q-withdraw-away',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Withdrawn away message',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Withdrawn away message')).toBe(true);
    store.setSession(otherId, 'other-sess', '/repo');
    TestBed.flushEffects();

    followUpStore.settle('q-withdraw-away', 'withdrawn');
    expect(restoreAttachments).not.toHaveBeenCalled();
    expect(store.draft().text).toBe('');
    expect(store.sendError()).toBeNull();
    expect(store.toast()).toBeNull();

    store.setSession(rootId, sdkId, '/repo');
    TestBed.flushEffects();

    expect(restoreAttachments).toHaveBeenCalledWith([file], []);
    expect(store.draft().text).toBe('Withdrawn away message');
    expect(store.sendError()).toBeNull();
    expect(store.toast()).toBeNull();
  });

  it('drops pending restores when the tab closes and ignores settlement after destroy', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    const restoreAttachments = jest.fn();
    const file = sampleFile();
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments,
    });
    sender.send
      .mockResolvedValueOnce({
        success: true,
        queued: { clientMessageId: 'q-reset', tabId: rootId, sessionId: sdkId },
      })
      .mockResolvedValueOnce({
        success: true,
        queued: { clientMessageId: 'q-close', tabId: rootId, sessionId: sdkId },
      })
      .mockResolvedValueOnce({
        success: true,
        queued: {
          clientMessageId: 'q-close-race',
          tabId: rootId,
          sessionId: sdkId,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        queued: {
          clientMessageId: 'q-destroy',
          tabId: otherId,
          sessionId: 'other-sess',
        },
      });
    followUpStore.add({
      clientMessageId: 'q-reset',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Reset survives',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Reset survives')).toBe(true);
    store.setSession(otherId, 'other-sess', '/repo');
    TestBed.flushEffects();

    followUpStore.settle('q-reset', 'withdrawn');
    for (const [listener] of tabs.onTabClosed.mock.calls) {
      listener({ kind: 'reset', tabId: rootId, sessionId: sdkId });
    }
    store.setSession(rootId, sdkId, '/repo');
    TestBed.flushEffects();
    expect(restoreAttachments).toHaveBeenCalledTimes(1);
    expect(store.draft().text).toBe('Reset survives');

    // Clear draft and test that closing the tab drops both pending restores and active watchers.
    store.setDraft({ ...store.draft(), segments: [], text: '' });
    restoreAttachments.mockClear();
    followUpStore.add({
      clientMessageId: 'q-close',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Closed pending message',
      isCommand: false,
      phase: 'queued',
    });
    followUpStore.add({
      clientMessageId: 'q-close-race',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Closed before settle',
      isCommand: false,
      phase: 'queued',
    });
    expect(await coordinator.send('Closed pending message')).toBe(true);
    expect(await coordinator.send('Closed before settle')).toBe(true);
    store.setSession(otherId, 'other-sess', '/repo');
    TestBed.flushEffects();

    followUpStore.settle('q-close', 'withdrawn');
    for (const [listener] of tabs.onTabClosed.mock.calls) {
      listener({ kind: 'close', tabId: rootId, sessionId: sdkId });
    }
    followUpStore.settle('q-close-race', 'withdrawn');

    store.setSession(rootId, sdkId, '/repo');
    TestBed.flushEffects();
    expect(restoreAttachments).not.toHaveBeenCalled();
    expect(store.draft().text).toBe('');

    store.setSession(otherId, 'other-sess', '/repo');
    TestBed.flushEffects();
    followUpStore.add({
      clientMessageId: 'q-destroy',
      tabId: otherId,
      sessionId: 'other-sess',
      content: 'Destroyed message',
      isCommand: false,
      phase: 'queued',
    });
    expect(await coordinator.send('Destroyed message')).toBe(true);
    TestBed.resetTestingModule();
    followUpStore.settle('q-destroy', 'failed');
    expect(restoreAttachments).not.toHaveBeenCalled();
    expect(store.draft().text).toBe('');
  });

  it('skips restore and drops pending entries when settling withdrawn after tab removal before onTabClosed', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    sender.send
      .mockResolvedValueOnce({
        success: true,
        queued: {
          clientMessageId: 'q-existing-pending',
          tabId: rootId,
          sessionId: sdkId,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        queued: {
          clientMessageId: 'q-race-withdrawn',
          tabId: rootId,
          sessionId: sdkId,
        },
      });
    followUpStore.add({
      clientMessageId: 'q-existing-pending',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Earlier failed while away',
      isCommand: false,
      phase: 'queued',
    });
    followUpStore.add({
      clientMessageId: 'q-race-withdrawn',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Withdrawn during tab close',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Earlier failed while away')).toBe(true);
    expect(await coordinator.send('Withdrawn during tab close')).toBe(true);

    // First message fails while off-tab, creating a pending entry for rootId.
    store.setSession(otherId, 'other-sess', '/repo');
    TestBed.flushEffects();
    followUpStore.settle('q-existing-pending', 'failed');

    // Return to rootId, then simulate removeTab removing rootId and settling 'withdrawn'
    // BEFORE onTabClosed reaches the coordinator.
    store.setSession(rootId, sdkId, '/repo');
    store.setDraft({ ...store.draft(), segments: [], text: '' });
    store.setSendError(null);
    store.setToast(null);
    tabs.findTabByIdAcrossWorkspaces.mockImplementation((id: string) =>
      id === rootId ? null : { tab: other },
    );

    followUpStore.settle('q-race-withdrawn', 'withdrawn');
    expect(store.draft().text).toBe('');
    expect(store.sendError()).toBeNull();
    expect(store.toast()).toBeNull();

    // Even if the lookup later saw an entry, the pending entry for rootId was dropped.
    tabs.findTabByIdAcrossWorkspaces.mockImplementation((id: string) => ({
      tab: id === rootId ? root : other,
    }));
    store.setSession(otherId, 'other-sess', '/repo');
    TestBed.flushEffects();
    store.setSession(rootId, sdkId, '/repo');
    TestBed.flushEffects();
    expect(store.draft().text).toBe('');
  });

  it('prunes pending restores for a removed workspace via removedWorkspace$', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    sender.send
      .mockResolvedValueOnce({
        success: true,
        queued: {
          clientMessageId: 'q-ws-repo',
          tabId: rootId,
          sessionId: sdkId,
        },
      })
      .mockResolvedValueOnce({
        success: true,
        queued: {
          clientMessageId: 'q-ws-other',
          tabId: otherId,
          sessionId: 'other-sess',
        },
      });
    followUpStore.add({
      clientMessageId: 'q-ws-repo',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Repo pending message',
      isCommand: false,
      phase: 'queued',
    });
    followUpStore.add({
      clientMessageId: 'q-ws-other',
      tabId: otherId,
      sessionId: 'other-sess',
      content: 'Other pending message',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Repo pending message')).toBe(true);
    tabs.activeWorkspacePath = '/other';
    store.setSession(otherId, 'other-sess', '/other');
    TestBed.flushEffects();
    expect(await coordinator.send('Other pending message')).toBe(true);

    // Move away so both settle into pendingQueuedRestores.
    store.setSession('third-tab', 'third-sess', '/third');
    TestBed.flushEffects();
    followUpStore.settle('q-ws-repo', 'withdrawn');
    followUpStore.settle('q-ws-other', 'withdrawn');

    // Remove /repo workspace without emitting tab-close.
    tabs.removedWorkspace$.set({ path: '/repo', seq: 1 });
    TestBed.flushEffects();

    // Returning to (rootId, /repo) must NOT restore because /repo was pruned.
    store.setSession(rootId, sdkId, '/repo');
    TestBed.flushEffects();
    expect(store.draft().text).toBe('');

    // Returning to (otherId, /other) MUST still restore.
    store.setSession(otherId, 'other-sess', '/other');
    TestBed.flushEffects();
    expect(store.draft().text).toBe('Other pending message');
  });

  it('restores sent attachments into dock B when dock A is destroyed before the queued send fails', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    const file = sampleFile('doc.md');
    const image = sampleImage('img-a');
    const restoreA = jest.fn();
    const restoreB = jest.fn();
    const releaseA = coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: {
          files: [file.path],
          images: [{ data: image.data, mediaType: image.mediaType }],
        },
        attachments: { files: [file], images: [image] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: restoreA,
    });
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: {
        clientMessageId: 'q-dock-swap',
        tabId: rootId,
        sessionId: sdkId,
      },
    });
    followUpStore.add({
      clientMessageId: 'q-dock-swap',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Queued with attachments',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Queued with attachments')).toBe(true);

    // Dock A is destroyed and Dock B registers before settlement.
    releaseA();
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: {},
        attachments: { files: [], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: restoreB,
    });

    followUpStore.settle('q-dock-swap', 'failed');
    expect(restoreA).not.toHaveBeenCalled();
    expect(restoreB).toHaveBeenCalledTimes(1);
    expect(restoreB).toHaveBeenCalledWith([file], [image]);
  });

  it('keeps failed attachments pending when no dock is registered and applies them when the next dock registers', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    const file = sampleFile('pending.ts');
    const image = sampleImage('img-pending');
    const restoreA = jest.fn();
    const restoreB = jest.fn();
    const releaseA = coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [image] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: restoreA,
    });
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: { clientMessageId: 'q-no-dock', tabId: rootId, sessionId: sdkId },
    });
    followUpStore.add({
      clientMessageId: 'q-no-dock',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Failed while off-page',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Failed while off-page')).toBe(true);
    releaseA();

    // Settle while no dock is registered.
    followUpStore.settle('q-no-dock', 'failed');
    expect(restoreA).not.toHaveBeenCalled();
    expect(store.draft().text).toBe('Failed while off-page');

    // Dock B registers later and immediately receives the pending attachments once.
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: {},
        attachments: { files: [], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: restoreB,
    });
    expect(restoreB).toHaveBeenCalledTimes(1);
    expect(restoreB).toHaveBeenCalledWith([file], [image]);

    // A subsequent dock registration does not replay already-applied attachments.
    const restoreC = jest.fn();
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: {},
        attachments: { files: [], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: restoreC,
    });
    expect(restoreC).not.toHaveBeenCalled();
  });

  it('restores per-tab pending attachments into dock B only when returning to that tab', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    const file = sampleFile('per-tab.ts');
    const image = sampleImage('img-tab');
    const restoreA = jest.fn();
    const restoreB = jest.fn();
    const releaseA = coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [image] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: restoreA,
    });
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: {
        clientMessageId: 'q-per-tab-swap',
        tabId: rootId,
        sessionId: sdkId,
      },
    });
    followUpStore.add({
      clientMessageId: 'q-per-tab-swap',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Away message with attachments',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Away message with attachments')).toBe(true);
    store.setSession(otherId, 'other-sess', '/repo');
    TestBed.flushEffects();

    followUpStore.settle('q-per-tab-swap', 'failed');
    releaseA();

    // Register Dock B while viewing otherId: must not receive rootId's attachments yet.
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: {},
        attachments: { files: [], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: restoreB,
    });
    expect(restoreB).not.toHaveBeenCalled();

    // Return to rootId: Dock B receives the files and images.
    store.setSession(rootId, sdkId, '/repo');
    TestBed.flushEffects();
    expect(restoreA).not.toHaveBeenCalled();
    expect(restoreB).toHaveBeenCalledTimes(1);
    expect(restoreB).toHaveBeenCalledWith([file], [image]);
  });

  it('prunes pending attachment restores for a removed workspace via removedWorkspace$', async () => {
    const followUpStore = TestBed.inject(QueuedFollowUpStore);
    store.setSession(rootId, sdkId, '/repo');
    const file = sampleFile('gone.ts');
    const restoreB = jest.fn();
    const releaseA = coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: jest.fn(),
    });
    sender.send.mockResolvedValueOnce({
      success: true,
      queued: { clientMessageId: 'q-ws-att', tabId: rootId, sessionId: sdkId },
    });
    followUpStore.add({
      clientMessageId: 'q-ws-att',
      tabId: rootId,
      sessionId: sdkId,
      content: 'Failed before workspace removed',
      isCommand: false,
      phase: 'queued',
    });

    expect(await coordinator.send('Failed before workspace removed')).toBe(
      true,
    );
    releaseA();
    followUpStore.settle('q-ws-att', 'failed');

    tabs.removedWorkspace$.set({ path: '/repo', seq: 1 });
    TestBed.flushEffects();

    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: {},
        attachments: { files: [], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments: restoreB,
    });
    expect(restoreB).not.toHaveBeenCalled();
  });
});

describe('Command Center Stop with the chat queue', () => {
  const sessionId = '11111111-1111-4111-8111-111111111111';
  const tabId = 'root';
  function setup(bound = true) {
    const tabs = signal([
      {
        id: tabId,
        claudeSessionId: bound ? sessionId : null,
        status: 'streaming',
        messages: [],
        name: 'Root',
        streamingState: null,
        currentMessageId: null,
        commandCenterOrigin: { workspaceId: '/repo', createdAt: 1, version: 1 },
      },
    ]);
    const tabManager = {
      tabs,
      backgroundTabsRevision: signal(0),
      streamingTabIds: signal(new Set<string>()),
      removedWorkspace$: signal(null),
      isTabStreaming: () => tabs()[0].status === 'streaming',
      onTabClosed: () => () => undefined,
      findBackgroundTabsBySessionId: () => [],
      activeWorkspacePath: '/repo',
      activeTabId: () => tabId,
      activeTab: () => tabs()[0],
      findTabByIdAcrossWorkspaces: () => ({
        tab: tabs()[0],
        workspacePath: '/repo',
      }),
      setCommandCenterRoleUnenforced: jest.fn(),
      setCommandCenterRolePending: jest.fn(),
      createAbortController: () => new AbortController().signal,
      getAbortSignal: () => undefined,
      markResuming: jest.fn(),
      markStreaming: jest.fn(),
      markTabStreaming: jest.fn(),
      setMessages: jest.fn(),
    };
    const call = jest.fn(
      async (_method: string, _params: object): Promise<unknown> => ({
        success: true,
        data:
          _method === 'session:validate'
            ? { exists: true }
            : { success: true, queueState: 'queued' },
      }),
    );
    const showInfo = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        CommandCenterStore,
        CommandCenterSessionCoordinator,
        MessageSenderService,
        FollowUpQueueService,
        { provide: TabManagerService, useValue: tabManager },
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: ActionBannerService,
          useValue: { showInfo, showError: jest.fn() },
        },
        {
          provide: VSCodeService,
          useValue: { config: () => ({ workspaceRoot: '/repo' }) },
        },
        { provide: SessionManager, useValue: { setStatus: jest.fn() } },
        {
          provide: StreamingHandlerService,
          useValue: { recordUserPromptBoundary: jest.fn() },
        },
        {
          provide: MessageValidationService,
          useValue: {
            validate: () => ({ valid: true }),
            sanitize: (s: string) => s,
          },
        },
        {
          provide: ModelStateService,
          useValue: { currentModel: () => 'model', availableModels: () => [] },
        },
        {
          provide: EffortStateService,
          useValue: { currentEffort: () => undefined },
        },
        {
          provide: PtahCliStateService,
          useValue: { selectedAgentId: () => null },
        },
        {
          provide: AuthStateService,
          useValue: { activeProviderId: signal('anthropic') },
        },
        {
          provide: StreamViewportController,
          useValue: { tierFor: () => 'focused' },
        },
        {
          provide: UltracodeStateService,
          useValue: { applyKeyword: (s: string) => s },
        },
        ...[
          ConversationRegistry,
          TabSessionBinding,
          CommandCenterRecordsService,
          CommandCenterOriginStampAdapter,
          AppStateManager,
          ChatStore,
        ].map((provide) => ({ provide, useValue: {} })),
      ],
    });
    const coordinator = TestBed.inject(CommandCenterSessionCoordinator);
    const store = TestBed.inject(CommandCenterStore);
    store.setSession(tabId, tabs()[0].claudeSessionId, '/repo');
    const flush = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
      TestBed.tick();
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };
    return {
      coordinator,
      store,
      call,
      showInfo,
      flush,
      tabs,
      composer: TestBed.inject(ComposerRestoreService),
      queue: TestBed.inject(FollowUpQueueService),
      entries: TestBed.inject(QueuedFollowUpStore).entries,
    };
  }
  afterEach(() => TestBed.resetTestingModule());

  it.each([true, false])(
    'returns held owner entries in send order ahead of the draft (bound %s)',
    async (bound) => {
      const { coordinator, store, entries, call, flush } = setup(bound);
      if (!bound)
        TestBed.inject(MessageSenderService)['beginInitialStart'](tabId);
      await coordinator.send('first');
      await flush();
      await coordinator.send('/review');
      await coordinator.send('/compact');
      expect(entries().map((e) => e.phase)).toEqual([
        bound ? 'queued' : 'held',
        'held',
        'held',
      ]);
      store.setDraft({ ...store.draft(), text: 'older draft' });
      call.mockResolvedValueOnce({
        success: true,
        data: { withdrawn: entries().slice(0, 1) },
      });
      expect(await coordinator.stop()).toBe(true);
      expect(store.draft().text).toBe('first\n/review\n/compact\nolder draft');
    },
  );

  it('keeps send order across separate backend withdrawal pushes and the reply', async () => {
    const { coordinator, store, entries, queue, call, flush } = setup();
    for (const text of ['one', 'two', 'three']) {
      await coordinator.send(text);
      await flush();
    }
    expect(entries().map((e) => e.phase)).toEqual([
      'queued',
      'queued',
      'queued',
    ]);
    const withdrawn = entries();
    store.setDraft({ ...store.draft(), text: 'older draft' });
    call.mockImplementationOnce(async () => {
      for (const entry of [withdrawn[1], withdrawn[2]]) {
        queue.handleStateEvent({ ...entry, state: 'withdrawn' });
        await flush();
      }
      return { success: true, data: { withdrawn } };
    });
    expect(await coordinator.stop()).toBe(true);
    expect(store.draft().text).toBe('one\ntwo\nthree\nolder draft');
  });

  it('omits a silent status ping and restores the ordinary message with its attachment', async () => {
    const { coordinator, store, call, entries, flush } = setup();
    coordinator.setStatusContextProvider(() => 'private context');
    const restoreAttachments = jest.fn();
    const file: ChatFile = {
      name: 'notes.txt',
      path: '/notes.txt',
      size: 1,
      type: 'text',
      tokenEstimate: 1,
      isLarge: false,
    };
    coordinator.setAttachmentsProvider({
      snapshot: () => ({
        options: { files: [file.path] },
        attachments: { files: [file], images: [] },
        removeSent: jest.fn(),
      }),
      restoreAttachments,
    });
    await coordinator.sendStatusTurn('Status');
    await flush();
    await coordinator.send('Review my notes');
    await flush();
    expect(entries()).toHaveLength(2);
    call.mockResolvedValueOnce({
      success: true,
      data: { withdrawn: entries() },
    });
    expect(await coordinator.stop()).toBe(true);
    expect(store.draft().text).toBe('Review my notes');
    expect(restoreAttachments.mock.calls).toEqual([[[file], []]]);
  });

  it('withdraws queued and held work once, idles without sending and accepts a new follow-up', async () => {
    const { coordinator, store, call, flush, tabs, composer, queue, entries } =
      setup();
    expect(await coordinator.send('follow up')).toBe(true);
    await flush();
    expect(await coordinator.send('/review')).toBe(true);
    queue.enqueue(tabId, '/compact', { files: ['/repo/local.txt'] });
    expect(entries().map((e) => e.phase)).toEqual(['queued', 'held', 'held']);
    const [first] = entries();
    call.mockClear();
    call.mockImplementationOnce(async () => {
      queue.handleStateEvent({ ...first, state: 'withdrawn' });
      return { success: true, data: { withdrawn: [first] } };
    });
    expect(await coordinator.stop()).toBe(true);
    tabs.update(([tab]) => [{ ...tab, status: 'loaded' }]);
    await flush();
    expect(call.mock.calls.map(([method]) => method)).toEqual(['chat:abort']);
    expect(entries()).toEqual([]);
    expect(store.draft().text).toBe('follow up\n/review');
    expect(composer.pendingFor(tabId)).toBe('/compact');
    expect(
      composer.pendingAttachmentsFor(tabId)?.files.map((file) => file.path),
    ).toEqual(['/repo/local.txt']);
    expect(call).toHaveBeenCalledWith('chat:abort', {
      sessionId,
      source: 'command-center',
    });
    expect(await coordinator.send('new work')).toBe(true);
    await flush();
    expect(call).toHaveBeenCalledWith(
      'chat:continue',
      expect.objectContaining({ prompt: 'new work' }),
      expect.objectContaining({ signal: expect.anything() }),
    );
  });

  it('does not retry a submitting owner message refused busy after Stop', async () => {
    const { coordinator, store, call, flush, entries, tabs, composer } =
      setup();
    let resolveSubmit!: (result: unknown) => void;
    call.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveSubmit = resolve;
      }),
    );
    await coordinator.send('in flight');
    expect(entries()[0].phase).toBe('submitting');
    expect(await coordinator.stop()).toBe(true);
    tabs.update(([tab]) => [{ ...tab, status: 'loaded' }]);
    resolveSubmit({
      success: true,
      data: { success: false, errorCode: 'CODEX_BUSY', error: 'busy' },
    });
    await flush();
    expect(entries()).toEqual([]);
    expect(store.draft().text).toBe('in flight');
    expect(composer.pendingFor(tabId)).toBeNull();
    expect(call.mock.calls.map(([method]) => method)).toEqual([
      'chat:continue',
      'chat:abort',
    ]);
  });

  it.each(['refused', 'thrown'])(
    'restores held work and pushed withdrawals on a %s abort',
    async (mode) => {
      const { coordinator, store, call, queue, entries, composer, flush } =
        setup();
      queue.enqueue(tabId, 'composer');
      await flush();
      await coordinator.send('/review');
      call.mockImplementationOnce(async () => {
        queue.handleStateEvent({ ...entries()[0], state: 'withdrawn' });
        if (mode === 'thrown') throw new Error('offline');
        return { success: false };
      });
      expect(await coordinator.stop()).toBe(false);
      expect(store.draft().text).toBe('/review');
      expect(composer.pendingFor(tabId)).toBe('composer');
      await coordinator.send('retry');
      await flush();
      expect(entries().map((e) => e.phase)).toEqual(['queued']);
    },
  );

  it('withdraws unbound held work before a late session binding', async () => {
    const { coordinator, queue, tabs, flush, composer, call } = setup(false);
    queue.enqueue(tabId, 'waiting');
    expect(await coordinator.stop()).toBe(true);
    tabs.update(([tab]) => [
      { ...tab, claudeSessionId: sessionId, status: 'loaded' },
    ]);
    await flush();
    expect(composer.pendingFor(tabId)).toBe('waiting');
    expect(call).not.toHaveBeenCalled();
  });

  it.each(['never admitted', 'failed', 'withdrawn'])(
    'restores uploads only on proven non-admission (%s)',
    async (outcome) => {
      const proved = outcome === 'never admitted';
      const { coordinator, store, call, showInfo, flush, entries } = setup();
      const local: ChatFile = {
        path: '/repo/local.txt',
        name: 'local.txt',
        type: 'text',
        size: 1,
        isLarge: false,
        tokenEstimate: 1,
      };
      const remote = {
        ...local,
        path: 'ptah-upload:remote',
        uploadId: 'remote',
      };
      const image: ComposerImage = {
        id: 'image',
        name: 'remote.png',
        uploadId: 'picture',
        data: '',
        dataUrl: '',
        mediaType: 'image/png',
      };
      const restoreAttachments = jest.fn();
      coordinator.setAttachmentsProvider({
        snapshot: () => ({
          attachments: { files: [local, remote], images: [image] },
          options: { files: [local.path, remote.path], images: [image] },
          removeSent: jest.fn(),
        }),
        restoreAttachments,
      });
      if (outcome !== 'withdrawn')
        call.mockResolvedValueOnce({
          success: true,
          data: { success: false, attachmentsNeverAdmitted: proved },
        });
      await coordinator.send('with files');
      await flush();
      if (outcome === 'withdrawn') {
        call.mockResolvedValueOnce({
          success: true,
          data: { withdrawn: entries() },
        });
        expect(await coordinator.stop()).toBe(true);
      }
      expect(store.draft().text).toBe('with files');
      expect(restoreAttachments.mock.calls).toEqual([
        [proved ? [local, remote] : [local], proved ? [image] : []],
      ]);
      expect(showInfo.mock.calls).toEqual(
        proved
          ? []
          : [
              [
                'Draft restored. Attach the files and images again before sending.',
                tabId,
              ],
            ],
      );
    },
  );
});
