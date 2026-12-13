import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { ClaudeRpcService, VSCodeService } from '@ptah-extension/core';
import {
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
    commandCenterOrigin: { workspaceId: '/repo', createdAt: 1, version: 1 as const },
  };
  const plain = { ...marked, id: 'plain', commandCenterOrigin: undefined };
  const handsOn = { ...marked, commandCenterHandsOn: true };
  const setHint = jest.fn();
  let selected: typeof marked | typeof plain = marked;
  let sessionRoleEnforced: boolean | undefined;
  const call = jest.fn(async (_method: string, _params: object) => ({
    success: true,
    data: sessionRoleEnforced === undefined ? {} : { sessionRoleEnforced },
  }));
  let loader: SessionLoaderService;

  beforeEach(() => {
    selected = marked;
    call.mockClear();
    sessionRoleEnforced = undefined;
    setHint.mockClear();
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
          useValue: { cleanupSessionDeduplication: jest.fn() },
        },
        {
          provide: AgentMonitorStore,
          useValue: { cliOutputDemand: signal([]) },
        },
        {
          provide: SessionHistoryReplayer,
          useValue: {
            liveArrivalMark: () => 0,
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

  it.each([false, true, undefined])('handles resume enforcement %p', async (enforced) => {
    sessionRoleEnforced = enforced;
    await loader.switchSession(SessionId.from(marked.claudeSessionId), { activate: true });
    if (enforced === undefined) expect(setHint).not.toHaveBeenCalled();
    else expect(setHint).toHaveBeenCalledWith(marked.id, !enforced);
  });

  it.each([true, false])('omits the role for Hands-on or passive resume (activate %p)', async (activate) => {
    selected = activate ? handsOn : marked;
    await loader.switchSession(SessionId.from(marked.claudeSessionId), { activate });
    const params = call.mock.calls.find(([method]) => method === 'chat:resume')?.[1];
    expect(params).not.toHaveProperty('sessionRole');
    if (activate) expect(params).toHaveProperty('systemPrompt', commandCenterPersonaFor(handsOn));
    else expect(params).not.toHaveProperty('systemPrompt');
  });

  it('sends persona for activated marked resume and omits it for unmarked resume', async () => {
    await loader.switchSession(
      SessionId.from('00000000-0000-4000-8000-000000000001'),
      { activate: true },
    );
    expect(call).toHaveBeenCalledWith(
      'chat:resume',
      expect.objectContaining({ systemPrompt: commandCenterPersonaFor(marked), sessionRole: 'command-center' }),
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
  });
});
