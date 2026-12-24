import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ComposerRestoreService,
  MessageSenderService,
  PROJECT_PAGE_HOST_AVAILABLE,
} from '@ptah-extension/chat';
import {
  ConversationRegistry,
  TabManagerService,
  TabSessionBinding,
} from '@ptah-extension/chat-state';
import {
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import {
  AuthStateService,
  ClaudeRpcService,
  EffortStateService,
  ModelStateService,
  PtahCliStateService,
  VSCodeService,
} from '@ptah-extension/core';
import type {
  ExecutionChatMessage,
  ProjectDecision,
  ProjectState,
} from '@ptah-extension/shared';
import { ProjectOutboxService } from './project-outbox.service';
import { ProjectStateStore } from './project-state.store';

const ROOT = '/work/app';
const TAB = 'tab-1';
const SESSION = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

const decision: ProjectDecision = {
  id: 'auth',
  title: 'How do people sign in?',
  explain: 'x',
  expensive: true,
  affects: [],
  options: [
    { id: 'sso', label: 'Single sign-on', description: 'a', costNow: 'x', costLater: 'y' },
    { id: 'pw', label: 'Passwords', description: 'b', costNow: 'x', costLater: 'y' },
  ],
  status: 'open',
  source: 'agent',
};

const state: ProjectState = {
  schemaVersion: 1,
  stateId: '9b2d1c0e-7f6a-4b5c-9d8e-1f2a3b4c5d6e',
  revision: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  stage: { index: 1, total: 4, label: 'Brief' },
  status: 'waiting',
  facts: [],
  groups: [],
  parts: [],
  decisions: [decision],
  questions: [],
  roadmap: [],
  gate: { briefConfirmed: true, created: false },
};

interface FakeTab {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly claudeSessionId: string | null;
  readonly messages: readonly ExecutionChatMessage[];
}

type SendResult = Record<string, unknown>;

/**
 * The real sender and the real outbox over one tab: a page answer is sent
 * only when the backend accepted the message that carries it.
 */
describe('ProjectOutboxService and the outcome of a send', () => {
  const tabs = signal<readonly FakeTab[]>([]);
  let settle: { resolve: (r: SendResult) => void; reject: (e: Error) => void };
  let sentMethod: string | null;
  let outbox: ProjectOutboxService;
  let sender: MessageSenderService;

  const call = jest.fn((method: string): Promise<SendResult> => {
    if (method === 'session:validate')
      return Promise.resolve({ success: true, data: { exists: true } });
    if (method !== 'chat:start' && method !== 'chat:continue')
      return Promise.resolve({ success: true, data: {} });
    sentMethod = method;
    return new Promise((resolve, reject) => {
      settle = { resolve, reject };
    });
  });

  const setMessages = (id: string, messages: readonly ExecutionChatMessage[]) =>
    tabs.update((all) => all.map((t) => (t.id === id ? { ...t, messages } : t)));

  /** A renderer start. The tab's saved messages and `localStorage` survive it. */
  function boot(): void {
    TestBed.resetTestingModule();
    const find = (id: string) => {
      const tab = tabs().find((t) => t.id === id);
      return tab ? { tab, workspacePath: ROOT } : null;
    };
    TestBed.configureTestingModule({
      providers: [
        { provide: PROJECT_PAGE_HOST_AVAILABLE, useValue: () => true },
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: { isElectron: true, config: () => ({ workspaceRoot: ROOT }) },
        },
        {
          provide: TabManagerService,
          useValue: {
            tabs: tabs.asReadonly(),
            activeTabId: () => TAB,
            activeTab: () => tabs()[0],
            activeWorkspacePath: ROOT,
            findTabByIdAcrossWorkspaces: find,
            createAbortController: () => new AbortController().signal,
            getAbortSignal: () => undefined,
            setMessages,
            appendUserMessageAndResetStreaming: setMessages,
            consumeFirstMessagePreamble: () => null,
            setFirstMessagePreamble: jest.fn(),
            setCommandCenterRoleUnenforced: jest.fn(),
            setCommandCenterRolePending: jest.fn(),
            applyNewConversationStreaming: jest.fn(),
            setLastTerminalReason: jest.fn(),
            setStatus: jest.fn(),
            markResuming: jest.fn(),
            markStreaming: jest.fn(),
            markLoaded: jest.fn(),
            markTabIdle: jest.fn(),
            markTabStreaming: jest.fn(),
          },
        },
        {
          provide: SessionManager,
          useValue: {
            setStatus: jest.fn(),
            clearNodeMaps: jest.fn(),
            setSessionId: jest.fn(),
            failSession: jest.fn(),
          },
        },
        {
          provide: StreamingHandlerService,
          useValue: {
            recordUserPromptBoundary: jest.fn(),
            removeUserPromptBoundary: jest.fn(),
            retirePendingPrompt: jest.fn(),
          },
        },
        {
          provide: ModelStateService,
          useValue: { currentModel: () => 'm', availableModels: () => [] },
        },
        { provide: EffortStateService, useValue: { currentEffort: () => undefined } },
        { provide: PtahCliStateService, useValue: { selectedAgentId: () => null } },
        { provide: AuthStateService, useValue: { flagAuthRequired: jest.fn() } },
        { provide: ConversationRegistry, useValue: {} },
        { provide: TabSessionBinding, useValue: {} },
      ],
    });
    outbox = TestBed.inject(ProjectOutboxService);
    sender = TestBed.inject(MessageSenderService);
    TestBed.inject(ProjectStateStore).applyPull(ROOT, { kind: 'ok', state });
  }

  const record = () => outbox.recordFor(ROOT)();
  const entry = () => record().entries[0];

  function expectNotSent(): void {
    TestBed.tick();
    expect(entry().phase).toBe('in-composer');
    expect(record().confirmations).toEqual({});
    expect(localStorage.getItem(`ptah.projectOutbox.v2:${ROOT}`)).toContain(
      '"confirmations":{}',
    );
    expect(outbox.withdrawBlockReason(ROOT, entry().id)).toBeNull();
  }

  function expectSent(): void {
    TestBed.tick();
    expect(entry().phase).toBe('sent-seen');
    expect(record().confirmations).toEqual({ auth: 'sso' });
  }

  /** The composer hands over its text and the user presses Send. */
  async function press(finish: () => void): Promise<void> {
    sentMethod = null;
    TestBed.inject(ComposerRestoreService).consume(TAB);
    const sending = sender.send(entry().text, { tabId: TAB }).catch(() => null);
    for (let i = 0; i < 50 && sentMethod === null; i++) await Promise.resolve();
    expect(sentMethod).not.toBeNull();
    expect(tabs()[0].messages.at(-1)?.rawContent).toBe(entry().text);
    // The bubble is in the transcript, and nobody accepted it yet.
    expectNotSent();
    finish();
    await sending;
  }

  const accept = () => settle.resolve({ success: true, data: { success: true } });

  beforeEach(() => {
    localStorage.clear();
    call.mockClear();
    jest.spyOn(console, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  describe.each([
    ['chat:start', null],
    ['chat:continue', SESSION],
  ])('%s', (method, claudeSessionId) => {
    beforeEach(() => {
      tabs.set([
        { id: TAB, name: 'Tab', status: 'loaded', claudeSessionId, messages: [] },
      ]);
      boot();
      outbox.draftDecision(ROOT, decision, 'sso');
      outbox.composeDrafted(ROOT, TAB);
    });

    it('marks the answer sent and stores the confirmation once accepted', async () => {
      await press(accept);
      expect(sentMethod).toBe(method);
      expectSent();
    });

    it.each<[string, () => void]>([
      ['a transport failure', () => settle.resolve({ success: false, error: 'down' })],
      [
        'a refusal in the result',
        () => settle.resolve({ success: true, data: { success: false, error: 'no' } }),
      ],
      [
        'missing sign-in',
        () =>
          settle.resolve({
            success: true,
            data: { success: false, errorCode: 'AUTH_REQUIRED' },
          }),
      ],
      [
        'a cancelled send',
        () => settle.resolve({ success: true, data: { success: false, cancelled: true } }),
      ],
      [
        'a missing session folder',
        () =>
          settle.resolve({
            success: true,
            data: { success: false, errorCode: 'SESSION_FOLDER_UNAVAILABLE' },
          }),
      ],
      ['a thrown error', () => settle.reject(new Error('boom'))],
    ])('keeps the answer in the chat box after %s', async (_label, fail) => {
      await press(fail);
      expect(sentMethod).toBe(method);
      expectNotSent();
    });

    it('lets the user send again after a failure', async () => {
      await press(() => settle.resolve({ success: false, error: 'down' }));
      expectNotSent();
      expect(outbox.putBack(ROOT, TAB, entry().id)).toBe(true);
      await press(accept);
      expectSent();
    });

    it('still counts the failed bubble as unsent after a reload', async () => {
      await press(() => settle.resolve({ success: false, error: 'down' }));
      expect(tabs()[0].messages).toHaveLength(1);
      boot();
      outbox.recordFor(ROOT);
      expectNotSent();
    });

    it('keeps a sent answer sent after a reload', async () => {
      await press(accept);
      expectSent();
      boot();
      outbox.recordFor(ROOT);
      expectSent();
    });
  });

  it('keeps the answer when a running turn refuses the send', async () => {
    tabs.set([
      { id: TAB, name: 'Tab', status: 'loaded', claudeSessionId: SESSION, messages: [] },
    ]);
    boot();
    outbox.draftDecision(ROOT, decision, 'sso');
    outbox.composeDrafted(ROOT, TAB);
    await press(() =>
      settle.resolve({
        success: true,
        data: { success: false, errorCode: 'TURN_IN_FLIGHT' },
      }),
    );
    expect(tabs()[0].messages).toEqual([]);
    expectNotSent();
  });
});
