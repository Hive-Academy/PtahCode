import { TestBed } from '@angular/core/testing';
import {
  AuthStateService,
  ClaudeRpcService,
  EffortStateService,
  ModelStateService,
  PtahCliStateService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  CommandCenterSendLockService,
  ConversationRegistry,
  TabManagerService,
  TabSessionBinding,
} from '@ptah-extension/chat-state';
import {
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import { SessionId } from '@ptah-extension/shared';
import { MessageValidationService } from './message-validation.service';
import { MessageSenderService } from './message-sender.service';
import { UltracodeStateService } from './ultracode-state.service';
import { PROJECT_PAGE_HOST_AVAILABLE } from './project-question-cards';

/**
 * `questionCards: 'page'` rides every start and continue of a New Project
 * wizard tab, and only when the project page host is available.
 */
describe('MessageSenderService question cards', () => {
  const base = {
    claudeSessionId: 'sdk',
    status: 'loaded',
    name: 'Tab',
    messages: [],
  };
  const tabs = [
    { ...base, id: 'wizard', workflow: 'harness-new-project' },
    { ...base, id: 'wizard-new', claudeSessionId: null, workflow: 'harness-new-project' },
    { ...base, id: 'configure', workflow: 'harness-configure' },
    { ...base, id: 'configure-new', claudeSessionId: null, workflow: 'harness-configure' },
    { ...base, id: 'plain' },
    { ...base, id: 'plain-new', claudeSessionId: null },
  ];
  const call = jest.fn((method: string) =>
    Promise.resolve(
      method === 'session:validate'
        ? { success: true, data: { exists: true } }
        : { success: true, data: { success: true } },
    ),
  );
  let sender: MessageSenderService;

  const setup = (pageHost: boolean, isElectron = true): void => {
    TestBed.configureTestingModule({
      providers: [
        MessageSenderService,
        CommandCenterSendLockService,
        { provide: PROJECT_PAGE_HOST_AVAILABLE, useValue: () => pageHost },
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: { isElectron, config: () => ({ workspaceRoot: '/repo' }) },
        },
        {
          provide: TabManagerService,
          useValue: {
            setCommandCenterRoleUnenforced: jest.fn(),
            setCommandCenterRolePending: jest.fn(),
            activeTabId: () => 'wizard',
            activeTab: () => tabs[0],
            activeWorkspacePath: '/repo',
            findTabByIdAcrossWorkspaces: (id: string) => ({
              tab: tabs.find((t) => t.id === id),
              workspacePath: '/repo',
            }),
            createAbortController: () => new AbortController().signal,
            getAbortSignal: () => undefined,
            setMessages: jest.fn(),
            markResuming: jest.fn(),
            markStreaming: jest.fn(),
            markLoaded: jest.fn(),
            markTabIdle: jest.fn(),
            markTabStreaming: jest.fn(),
            applyNewConversationStreaming: jest.fn(),
            appendUserMessageAndResetStreaming: jest.fn(),
            consumeFirstMessagePreamble: () => undefined,
          },
        },
        {
          provide: SessionManager,
          useValue: {
            setStatus: jest.fn(),
            clearNodeMaps: jest.fn(),
            setSessionId: jest.fn(),
          },
        },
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
          useValue: {
            currentModel: () => 'model',
            availableModels: () => [{ id: 'model', isSelected: true }],
          },
        },
        { provide: EffortStateService, useValue: { currentEffort: () => undefined } },
        { provide: PtahCliStateService, useValue: { selectedAgentId: () => null } },
        { provide: AuthStateService, useValue: { flagAuthRequired: jest.fn() } },
        { provide: UltracodeStateService, useValue: { applyKeyword: (s: string) => s } },
        { provide: ConversationRegistry, useValue: {} },
        { provide: TabSessionBinding, useValue: {} },
      ],
    });
    sender = TestBed.inject(MessageSenderService);
  };

  const paramsOf = (method: string): Record<string, unknown>[] =>
    call.mock.calls
      .filter(([name]) => name === method)
      .map((args) => (args as unknown[])[1] as Record<string, unknown>);

  beforeEach(() => call.mockClear());
  afterEach(() => TestBed.resetTestingModule());

  it('sends page on the start of a New Project tab', async () => {
    setup(true);
    await sender.send('Idea', { tabId: 'wizard-new' });
    expect(paramsOf('chat:start')[0]).toHaveProperty('questionCards', 'page');
  });

  it('sends page on a continue of a New Project tab', async () => {
    setup(true);
    await sender.send('More', { tabId: 'wizard' });
    expect(paramsOf('chat:continue')[0]).toHaveProperty('questionCards', 'page');
  });

  it('sends page on a queued follow-up of a New Project tab', async () => {
    setup(true);
    await sender.submitQueuedFollowUp({
      content: 'Later',
      tabId: 'wizard',
      sessionId: SessionId.from('00000000-0000-4000-8000-000000000001'),
      clientMessageId: 'queued',
    });
    expect(paramsOf('chat:continue')[0]).toHaveProperty('questionCards', 'page');
  });

  it.each([
    ['another workflow, start', 'configure-new', 'chat:start'],
    ['another workflow, continue', 'configure', 'chat:continue'],
    ['no workflow, start', 'plain-new', 'chat:start'],
    ['no workflow, continue', 'plain', 'chat:continue'],
  ])('omits the key for %s', async (_label, tabId, method) => {
    setup(true);
    await sender.send('Hello', { tabId });
    expect(paramsOf(method)[0]).not.toHaveProperty('questionCards');
  });

  it.each([
    ['start', 'wizard-new', 'chat:start'],
    ['continue', 'wizard', 'chat:continue'],
  ])('sends cards on %s when the page host is missing', async (_label, tabId, method) => {
    setup(false);
    await sender.send('Idea', { tabId });
    expect(paramsOf(method)[0]).toHaveProperty('questionCards', 'cards');
  });

  it('defaults the page host to the Electron host', async () => {
    TestBed.configureTestingModule({
      providers: [{ provide: VSCodeService, useValue: { isElectron: false } }],
    });
    expect(TestBed.inject(PROJECT_PAGE_HOST_AVAILABLE)()).toBe(false);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [{ provide: VSCodeService, useValue: { isElectron: true } }],
    });
    expect(TestBed.inject(PROJECT_PAGE_HOST_AVAILABLE)()).toBe(true);
  });

  it('has no page host on a paired remote client, which also reports isElectron', () => {
    TestBed.configureTestingModule({
      providers: [
        {
          provide: VSCodeService,
          useValue: { isElectron: true, isRemoteClient: true },
        },
      ],
    });
    expect(TestBed.inject(PROJECT_PAGE_HOST_AVAILABLE)()).toBe(false);
  });
});
