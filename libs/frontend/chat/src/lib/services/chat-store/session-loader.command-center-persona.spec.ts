import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
  CHAT_DELEGATE_FIRST_PERSONA,
  commandCenterPersonaFor,
  TabManagerService,
} from '@ptah-extension/chat-state';
import {
  AgentMonitorStore,
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import { SessionHistoryReplayer } from './session-history-replayer.service';
import { SessionLivenessReconcilerService } from './session-liveness-reconciler.service';
import { StreamViewportController } from '../stream-viewport-controller.service';
import { HistoryPagingService } from './history-paging.service';
import { SessionLoaderService } from './session-loader.service';
import { SessionId } from '@ptah-extension/shared';

describe('Command Center resume persona', () => {
  const marked = {
    id: 'root',
    claudeSessionId: '00000000-0000-4000-8000-000000000001',
    status: 'loaded',
    name: 'Root',
    commandCenterOrigin: {
      workspaceId: '/repo',
      createdAt: 1,
      version: 1 as const,
    },
  };
  const plain = { ...marked, id: 'plain', commandCenterOrigin: undefined };
  const handsOn = { ...marked, commandCenterHandsOn: true };
  const setHint = jest.fn();
  const setDelegateFirst = jest.fn();
  const setChildSession = jest.fn();
  let selected: typeof marked | typeof plain = marked;
  let sessionRoleEnforced: boolean | undefined;
  let resumeExtraData: Record<string, unknown> = {};
  const call = jest.fn(async (_method: string, _params: object) => ({
    success: true,
    data: {
      ...(sessionRoleEnforced === undefined ? {} : { sessionRoleEnforced }),
      ...resumeExtraData,
    },
  }));
  let loader: SessionLoaderService;

  beforeEach(() => {
    selected = marked;
    call.mockClear();
    sessionRoleEnforced = undefined;
    resumeExtraData = {};
    setHint.mockClear();
    setDelegateFirst.mockClear();
    setChildSession.mockClear();
    TestBed.configureTestingModule({
      providers: [
        SessionLoaderService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: {
            config: () => ({ workspaceRoot: '/repo' }),
            isElectron: false,
          },
        },
        {
          provide: TabManagerService,
          useValue: {
            setCommandCenterRoleUnenforced: setHint,
            setDelegateFirst,
            setChildSession,
            pendingSessionLoad: signal(null),
            clearPendingSessionLoad: jest.fn(),
            activeTabSessionId: signal(null),
            activeTabStatus: signal(null),
            activeTabId: signal(null),
            tabs: () => [],
            findTabBySessionId: () => null,
            openSessionTab: () => selected.id,
            findTabByIdAcrossWorkspaces: (id: string) => ({
              tab: id === selected.id ? selected : null,
            }),
            applyResumingSession: jest.fn(),
          },
        },
        {
          provide: SessionManager,
          useValue: {
            setNodeMaps: jest.fn(),
            setSessionId: jest.fn(),
            setStatus: jest.fn(),
          },
        },
        {
          provide: StreamingHandlerService,
          useValue: {
            cleanupSessionDeduplication: jest.fn(),
            clearPendingUpdates: jest.fn(),
          },
        },
        {
          provide: AgentMonitorStore,
          useValue: { cliOutputDemand: signal([]) },
        },
        {
          provide: SessionHistoryReplayer,
          useValue: {
            liveArrivalMark: () => 0,
            retirePersistedFilter: jest.fn(),
            claim: () => null,
            isCurrent: () => false,
            release: jest.fn(),
          },
        },
        {
          provide: HistoryPagingService,
          useValue: { tailRequest: () => ({ maxEvents: 250 }) },
        },
        { provide: SessionLivenessReconcilerService, useValue: {} },
        { provide: StreamViewportController, useValue: {} },
      ],
    });
    loader = TestBed.inject(SessionLoaderService);
  });

  afterEach(() => TestBed.resetTestingModule());

  it.each([false, true, undefined])(
    'handles resume enforcement %p',
    async (enforced) => {
      sessionRoleEnforced = enforced;
      await loader.switchSession(SessionId.from(marked.claudeSessionId), {
        activate: true,
      });
      if (enforced === undefined) expect(setHint).not.toHaveBeenCalled();
      else expect(setHint).toHaveBeenCalledWith(marked.id, !enforced);
    },
  );

  it.each([true, false])(
    'omits the role for Hands-on or passive resume (activate %p)',
    async (activate) => {
      selected = activate ? handsOn : marked;
      await loader.switchSession(SessionId.from(marked.claudeSessionId), {
        activate,
      });
      const params = call.mock.calls.find(
        ([method]) => method === 'chat:resume',
      )?.[1];
      expect(params).not.toHaveProperty('sessionRole');
      if (activate)
        expect(params).toHaveProperty(
          'systemPrompt',
          commandCenterPersonaFor(handsOn),
        );
      else expect(params).not.toHaveProperty('systemPrompt');
    },
  );

  it('sends persona for activated marked resume and omits it for unmarked resume', async () => {
    await loader.switchSession(
      SessionId.from('00000000-0000-4000-8000-000000000001'),
      { activate: true },
    );
    expect(call).toHaveBeenCalledWith(
      'chat:resume',
      expect.objectContaining({
        systemPrompt: commandCenterPersonaFor(marked),
        sessionRole: 'command-center',
      }),
      expect.anything(),
    );
    selected = plain;
    await loader.switchSession(
      SessionId.from('00000000-0000-4000-8000-000000000002'),
      { activate: true },
    );
    const resumes = call.mock.calls.filter(
      ([method]) => method === 'chat:resume',
    );
    expect(resumes[1]?.[1]).not.toHaveProperty('systemPrompt');
    expect(resumes[1]?.[1]).not.toHaveProperty('sessionRole');
    expect(resumes[1]?.[1]).not.toHaveProperty('delegateFirst');
  });

  it('sends delegateFirst and answer-first systemPrompt on activated ordinary chat resume when enabled', async () => {
    selected = { ...plain, delegateFirst: true } as typeof plain & {
      delegateFirst: boolean;
    };
    await loader.switchSession(
      SessionId.from('00000000-0000-4000-8000-000000000003'),
      { activate: true },
    );
    expect(call).toHaveBeenCalledWith(
      'chat:resume',
      expect.objectContaining({
        delegateFirst: 'delegate-first',
        systemPrompt: CHAT_DELEGATE_FIRST_PERSONA,
      }),
      expect.anything(),
    );
    expect(
      call.mock.calls.find(([method]) => method === 'chat:resume')?.[1],
    ).not.toHaveProperty('sessionRole');
  });

  it.each([
    ['openai-codex', 'hands-on', undefined],
    ['ptah-cli', 'hands-on', undefined],
    ['anthropic', 'delegate-first', CHAT_DELEGATE_FIRST_PERSONA],
  ] as const)(
    'gates Delegate first on an activated resume by the tab provider %p',
    async (providerId, mode, persona) => {
      selected = { ...plain, delegateFirst: true, providerId } as typeof plain;
      await loader.switchSession(
        SessionId.from('00000000-0000-4000-8000-000000000007'),
        { activate: true },
      );
      const params = call.mock.calls.find(
        ([method]) => method === 'chat:resume',
      )?.[1] as Record<string, unknown>;
      expect(params['delegateFirst']).toBe(mode);
      if (persona) expect(params['systemPrompt']).toBe(persona);
      else expect(params).not.toHaveProperty('systemPrompt');
    },
  );

  it('sends nothing on an unsupported-provider resume when Delegate first was never on', async () => {
    selected = {
      ...plain,
      delegateFirst: false,
      providerId: 'openai-codex',
    } as typeof plain;
    await loader.switchSession(
      SessionId.from('00000000-0000-4000-8000-000000000008'),
      { activate: true },
    );
    const params = call.mock.calls.find(
      ([method]) => method === 'chat:resume',
    )?.[1];
    expect(params).not.toHaveProperty('delegateFirst');
    expect(params).not.toHaveProperty('systemPrompt');
  });

  it('syncs tab delegateFirst when a session is reopened from history and marks child sessions', async () => {
    selected = plain;
    resumeExtraData = { success: true, delegateFirst: 'delegate-first' };
    await loader.switchSession(
      SessionId.from('00000000-0000-4000-8000-000000000004'),
    );
    expect(setDelegateFirst).toHaveBeenCalledWith(plain.id, true);
    expect(setChildSession).not.toHaveBeenCalled();

    setDelegateFirst.mockClear();
    resumeExtraData = { success: true, delegateFirst: 'hands-on' };
    await loader.switchSession(
      SessionId.from('00000000-0000-4000-8000-000000000005'),
    );
    expect(setDelegateFirst).toHaveBeenCalledWith(plain.id, false);

    setDelegateFirst.mockClear();
    resumeExtraData = {
      success: true,
      isChildSession: true,
      delegateFirst: 'delegate-first',
    };
    await loader.switchSession(
      SessionId.from('00000000-0000-4000-8000-000000000006'),
    );
    expect(setChildSession).toHaveBeenCalledWith(plain.id, true);
    expect(setDelegateFirst).not.toHaveBeenCalled();
  });

  it('keeps an unsent user toggle when a resync or compaction resume arrives', async () => {
    const flippedOff = {
      ...plain,
      delegateFirst: false,
    } as typeof plain & { delegateFirst: boolean };
    selected = flippedOff;
    resumeExtraData = { success: true, delegateFirst: 'delegate-first' };
    await loader.switchSession(SessionId.from(marked.claudeSessionId), {
      targetTabId: flippedOff.id,
      reason: 'resync',
    });
    expect(setDelegateFirst).not.toHaveBeenCalled();

    const flippedOn = {
      ...plain,
      delegateFirst: true,
    } as typeof plain & { delegateFirst: boolean };
    selected = flippedOn;
    resumeExtraData = { success: true, delegateFirst: 'hands-on' };
    await loader.switchSession(SessionId.from(marked.claudeSessionId), {
      targetTabId: flippedOn.id,
      reason: 'compaction',
    });
    expect(setDelegateFirst).not.toHaveBeenCalled();
  });

  describe('restored cached tab', () => {
    const restore = async (tab: object, data: Record<string, unknown>) => {
      selected = { ...plain, ...tab } as typeof plain;
      resumeExtraData = { success: true, ...data };
      await (
        loader as unknown as {
          refreshResumableSubagentsForSession(
            sessionId: SessionId,
            tabId: string,
          ): Promise<unknown>;
        }
      ).refreshResumableSubagentsForSession(
        SessionId.from(plain.claudeSessionId),
        plain.id,
      );
    };

    it.each([
      ['delegate-first', true],
      ['hands-on', false],
    ])('takes the stored mode %s', async (mode, enabled) => {
      await restore({}, { delegateFirst: mode });
      expect(setDelegateFirst).toHaveBeenCalledWith(plain.id, enabled);
      expect(setChildSession).not.toHaveBeenCalled();
    });

    it('marks a child session', async () => {
      await restore(
        {},
        { isChildSession: true, delegateFirst: 'delegate-first' },
      );
      expect(setChildSession).toHaveBeenCalledWith(plain.id, true);
      expect(setDelegateFirst).not.toHaveBeenCalled();
    });

    it('keeps an unsent toggle and ignores a cancelled reply', async () => {
      await restore(
        { delegateFirst: false },
        { delegateFirst: 'delegate-first' },
      );
      await restore({}, { delegateFirst: 'delegate-first', cancelled: true });
      expect(setDelegateFirst).not.toHaveBeenCalled();
    });

    it('writes nothing into a tab that moved to another session', async () => {
      await restore(
        { claudeSessionId: '00000000-0000-4000-8000-000000000009' },
        { isChildSession: true },
      );
      expect(setChildSession).not.toHaveBeenCalled();
    });
  });
});
