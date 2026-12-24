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
import { PROJECT_PAGE_HOST_AVAILABLE } from '../project-question-cards';

describe('New Project resume question cards', () => {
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
  const wizard = { ...plain, id: 'wizard', workflow: 'harness-new-project' };
  const setHint = jest.fn();
  let selected: typeof marked | typeof plain | typeof wizard = wizard;
  let sessionRoleEnforced: boolean | undefined;
  const call = jest.fn(async (_method: string, _params: object) => ({
    success: true,
    data: sessionRoleEnforced === undefined ? {} : { sessionRoleEnforced },
  }));
  let loader: SessionLoaderService;
  let pageHost = true;

  beforeEach(() => {
    selected = wizard;
    pageHost = true;
    call.mockClear();
    sessionRoleEnforced = undefined;
    setHint.mockClear();
    TestBed.configureTestingModule({
      providers: [
        SessionLoaderService,
        { provide: PROJECT_PAGE_HOST_AVAILABLE, useValue: () => pageHost },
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

  const resumeParams = () =>
    call.mock.calls.find(([method]) => method === 'chat:resume')?.[1];

  it('sends questionCards page when it activates a New Project tab on the page host', async () => {
    await loader.switchSession(SessionId.from(marked.claudeSessionId), {
      activate: true,
    });
    expect(resumeParams()).toHaveProperty('questionCards', 'page');
  });

  it('sends cards when the host has no project page', async () => {
    pageHost = false;
    await loader.switchSession(SessionId.from(marked.claudeSessionId), {
      activate: true,
    });
    // An explicit `cards` beats a stored `page` on the host.
    expect(resumeParams()).toHaveProperty('questionCards', 'cards');
  });

  it('omits questionCards for another tab or a passive resume', async () => {
    selected = plain;
    await loader.switchSession(SessionId.from(marked.claudeSessionId), {
      activate: true,
    });
    expect(resumeParams()).not.toHaveProperty('questionCards');
    call.mockClear();
    selected = wizard;
    await loader.switchSession(SessionId.from(marked.claudeSessionId), {
      activate: false,
    });
    expect(resumeParams()).not.toHaveProperty('questionCards');
  });
});
