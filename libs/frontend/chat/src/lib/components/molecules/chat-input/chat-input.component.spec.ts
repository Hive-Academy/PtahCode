/**
 * Unit tests for ChatInputComponent - Event handler logic
 *
 * Tests the @ trigger autocomplete race condition fix:
 * - handleAtActivated opens dropdown IMMEDIATELY (sets mode, query, shows suggestions)
 * - handleAtTriggered (debounced) does NOT overwrite _currentQuery
 * - handleQueryChanged updates _currentQuery immediately
 * - handleAtClosed closes dropdown properly
 * - filteredSuggestions uses FilePickerService.searchFiles() for relevance sorting
 * - Same patterns for slash trigger handlers
 *
 * Testing approach: Test the component class methods directly with mocked dependencies
 * to verify the race condition fix without needing full template rendering.
 */

// Stub ngx-markdown BEFORE importing the component under test. The component
// imports from `@ptah-extension/chat-ui` whose barrel transitively pulls
// `ngx-markdown` (an ESM-only bundle that Jest cannot parse out of the box).
import type { BotTabBinding } from '@ptah-extension/chat-types';
import {
  Component,
  CUSTOM_ELEMENTS_SCHEMA,
  Input,
  NgModule,
  ChangeDetectionStrategy,
  provideZonelessChangeDetection,
} from '@angular/core';
jest.mock('ngx-markdown', () => {
  @Component({
    // eslint-disable-next-line @angular-eslint/component-selector
    selector: 'markdown',
    standalone: true,
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `<div data-test="markdown-stub">{{ data }}</div>`,
  })
  class MarkdownStubComponent {
    @Input() data: string | null | undefined = '';
  }

  @NgModule({
    imports: [MarkdownStubComponent],
    exports: [MarkdownStubComponent],
  })
  class MarkdownModule {}

  return {
    MarkdownModule,
    MarkdownComponent: MarkdownStubComponent,
    provideMarkdown: () => [],
    MARKED_OPTIONS: 'MARKED_OPTIONS',
    CLIPBOARD_OPTIONS: 'CLIPBOARD_OPTIONS',
    MARKED_EXTENSIONS: 'MARKED_EXTENSIONS',
    MERMAID_OPTIONS: 'MERMAID_OPTIONS',
    SANITIZE: 'SANITIZE',
  };
});

import { TestBed } from '@angular/core/testing';
import {
  ChangeDetectorRef,
  EnvironmentInjector,
  computed,
  createEnvironmentInjector,
  runInInjectionContext,
  signal,
  type WritableSignal,
} from '@angular/core';
import { ChatInputComponent } from './chat-input.component';
import { readFileSync } from 'node:fs';
import { ComposerDraftStore } from '../../../services/composer-draft.store';
import { REMOTE_DRAFT_MAX_CHARS } from '../../../services/remote-draft-storage';
import {
  REMOTE_DEVICE_TOKEN_STORAGE_KEY,
  RemoteDraftStorage,
} from '../../../services/remote-draft-storage';
import { ComposerCompactStore } from '../../../services/composer-compact.store';
import { PeerSessionSendState } from '../peer-session-send/peer-session-send-state';
import { ComposerAttachmentsService } from '../../../services/composer-attachments.service';
import { COMPOSER_TRIGGER_CACHE_ENABLED } from '../../../services/composer-trigger-scheduler';
import { ChatStore } from '../../../services/chat.store';
import {
  SESSION_FOLDER_UNAVAILABLE_CODE,
  SESSION_FOLDER_UNAVAILABLE_TEXT,
  SessionFolderUnavailableStore,
  type SendOutcome,
} from '../../../services/message-sender.service';
import {
  BotTabStateStore,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { PROMPT_CATALOGUE } from '@ptah-extension/chat-ui';
import { PtahToggleDirective } from '@ptah-extension/ui';
import { FilePickerService } from '../../../services/file-picker.service';
import {
  AuthStateService,
  AutopilotStateService,
  AppStateManager,
  CommandDiscoveryFacade,
  ClaudeRpcService,
  PtahCliStateService,
  VSCodeService,
} from '@ptah-extension/core';
import { rpcSuccess } from '@ptah-extension/core/testing';
import { ChatVoiceRegistry } from '../../../services/chat-voice/chat-voice-registry.service';
import { VoiceInputService } from '../../../services/voice-input.service';
import { ComposerInputController } from '../../../services/composer-input.controller';
import type { AtTriggerEvent } from '../../../directives/at-trigger.directive';
import {
  SESSION_CONTEXT,
  SESSION_START_GUARD,
  SESSION_STOP_HANDLER,
} from '../../../tokens/session-context.token';
import { CompactionLifecycleService } from '../../../services/chat-store/compaction-lifecycle.service';
import { SessionLoaderService } from '../../../services/chat-store/session-loader.service';
import { MessageDispatchService } from '../../../services/chat-store/message-dispatch.service';
import { ChildTabCloseBlocker } from '../../../services/child-tab-close-blocker.service';
import {
  CommandCenterSendLockService,
  ConversationRegistry,
  TabSessionBinding,
} from '@ptah-extension/chat-state';
import { ComposerTypeToExpandDirective } from './composer-type-to-expand.directive';
import {
  ExecutionTreeBuilderService,
  SessionManager,
} from '@ptah-extension/chat-streaming';
import { SessionId, TabId as SharedTabId } from '@ptah-extension/shared';

const BOT: BotTabBinding = {
  botId: 'bot-1',
  botName: 'Reviewer',
  workspaceRoot: '/ws',
  conversationId: 'conversation-1',
};

describe('ChatInputComponent', () => {
  let component: ChatInputComponent;

  it('uses automatic direction on the native textarea', () => {
    const source = readFileSync(__dirname + '/chat-input.component.ts', 'utf8');
    const template = source.replace(/<!--[\s\S]*?-->/g, '');
    expect(template).toMatch(/<textarea[^>]*\bdir="auto"/);
  });

  it('applies compact geometry to the composer and preserves the desktop textarea and send sizes', () => {
    const source = readFileSync(__dirname + '/chat-input.component.ts', 'utf8');
    const textarea = source.match(/<textarea[\s\S]*?<\/textarea>/)?.[0];
    expect(textarea).toContain('compact:text-base');
    expect(textarea).toContain('text-[13px]');
    expect(textarea).toContain('compact:max-h-[clamp(60px,20dvh,96px)]');
    expect(textarea).toContain('max-h-[calc(8lh+1rem)]');
    expect(textarea).toContain('overflow-y-auto');
    expect(source).toContain(
      'compact:pb-[calc(0.5rem+env(safe-area-inset-bottom,0px))]',
    );
    expect(source.match(/<ptah-composer-attach-menu[^>]*>/)?.[0]).toContain(
      'compact:[&_button]:min-w-11',
    );
    const buttons = [...source.matchAll(/<button[\s\S]*?<\/button>/g)];
    for (const id of ['chat-send-btn', 'chat-stop-btn']) {
      const button = buttons.find(([match]) =>
        match.includes(`data-testid="${id}"`),
      )?.[0];
      expect(button).toContain('h-7 w-7');
      expect(button).toContain('compact:size-11');
    }
  });

  // Mock services
  const mockChatStore = {
    activeTab: signal(null),
    isStreaming: signal(false),
    queueRestoreContent: signal(null),
    clearQueueRestoreSignal: jest.fn(),
    sendOrQueueMessage: jest.fn().mockResolvedValue({ success: true }),
    abortCurrentMessage: jest.fn().mockResolvedValue(undefined),
    abortWithConfirmation: jest.fn().mockResolvedValue(true),
    isCompactingForTab: jest.fn(
      (_tabId: string | null | undefined): boolean => false,
    ),
  };

  const tabsSignal = signal<
    Array<{
      id: string;
      status: string;
      claudeSessionId?: string;
      providerId?: string;
      delegateFirst?: boolean;
      bot?: BotTabBinding;
      commandCenterOrigin?: {
        workspaceId: string;
        createdAt: number;
        version: 1;
      };
      streamingState?: { currentMessageId: string | null } | null;
    }>
  >([]);
  const activeTabIdSignal = signal<string | null>(null);
  let onTabClosedListener: ((event: { tabId: string }) => void) | null = null;
  const mockTabManager = {
    onTabClosed: jest.fn((listener: (event: { tabId: string }) => void) => {
      onTabClosedListener = listener;
      return () => {
        onTabClosedListener = null;
      };
    }),
    isTabStreaming: jest.fn().mockReturnValue(false),
    removedWorkspace$: signal(null),
    tabs: tabsSignal,
    activeTabId: activeTabIdSignal,
    activeTabQueuedContent: signal<string | null>(null),
    createTab: jest.fn(() => {
      const id = 'created-tab-1';
      tabsSignal.update((tabs) => [...tabs, { id, status: 'fresh' }]);
      activeTabIdSignal.set(id);
      return id;
    }),
    setDelegateFirst: jest.fn((id: string, enabled: boolean) => {
      tabsSignal.update((tabs) =>
        tabs.map((tab) =>
          tab.id === id ? { ...tab, delegateFirst: enabled } : tab,
        ),
      );
    }),
    // Production resolves the Stop-button tab across workspaces, so a canvas
    // tile or a background-workspace tab is found. The fake mirrors the shape
    // (`{ tab, workspacePath }`), reading from the same tabs signal.
    findTabByIdAcrossWorkspaces: jest.fn((id: string) => {
      const tab = tabsSignal().find((t) => t.id === id);
      return tab ? { tab, workspacePath: '/ws' } : null;
    }),
    findBotTabByConversation: jest.fn(
      (id: string) =>
        tabsSignal().find((t) => t.bot?.conversationId === id) ?? null,
    ),
  };

  const mockAutopilotState = {
    enabled: signal(false),
    agentPlanMode: signal(false),
    permissionLevel: signal('default'),
    statusText: signal(''),
  };

  const mockFilePicker = {
    searchFiles: jest.fn().mockReturnValue([]),
    ensureFilesLoaded: jest.fn().mockResolvedValue(undefined),
    workspaceFiles: signal([]),
    // Remote server-side search API (added after initial spec authored)
    searchFilesRemote: jest.fn(),
    clearRemoteResults: jest.fn(),
    remoteResults: signal([]),
  };

  const mockCommandDiscovery = {
    searchCommands: jest.fn().mockReturnValue([]),
    fetchCommands: jest.fn().mockResolvedValue(undefined),
    clearCache: jest.fn(),
  };

  const mockRpcService = {
    call: jest.fn(async (method: string) => {
      if (method === 'config:models-list') return rpcSuccess({ models: [] });
      if (method === 'config:pricing-get') {
        return rpcSuccess({ pricing: {}, hydrated: false });
      }
      return { isSuccess: () => false, data: null };
    }),
  };

  let mockIsElectron = false;
  let mockIsRemoteClient = false;
  const mockVSCodeService = {
    get isElectron(): boolean {
      return mockIsElectron;
    },
    get isRemoteClient(): boolean {
      return mockIsRemoteClient;
    },
  };

  const voiceStateSignal = signal<'idle' | 'recording' | 'transcribing'>(
    'idle',
  );
  const voiceErrorSignal = signal<string | null>(null);
  const mockVoiceInput = {
    state: voiceStateSignal,
    elapsedSeconds: signal(0),
    error: voiceErrorSignal,
    isRecording: signal(false),
    isTranscribing: signal(false),
    isBusy: signal(false),
    startRecording: jest.fn().mockResolvedValue(undefined),
    stopRecording: jest.fn().mockResolvedValue(null),
    cancelRecording: jest.fn(),
  };

  const mockChangeDetector = { detectChanges: jest.fn() };

  function createComponent(
    opts: {
      isElectron?: boolean;
      composerTriggerCacheEnabled?: boolean;
      /** Tile tab id for SESSION_CONTEXT; `undefined` = token not provided. */
      sessionContextTabId?: string | null;
      startGuard?: () => string | null;
      stopHandler?: (tabId: string) => 'handled' | 'not-handled';
    } = {},
  ): void {
    mockIsElectron = opts.isElectron ?? false;
    tabsSignal.set([]);
    activeTabIdSignal.set(null);
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        // Component-level in production; the class is built directly here.
        ComposerCompactStore,
        PeerSessionSendState,
        ComposerAttachmentsService,
        ComposerInputController,
        { provide: ChangeDetectorRef, useValue: mockChangeDetector },
        { provide: ChatStore, useValue: mockChatStore },
        {
          provide: MessageDispatchService,
          useValue: { hasPendingPermissionForTab: () => false },
        },
        { provide: TabManagerService, useValue: mockTabManager },
        { provide: AutopilotStateService, useValue: mockAutopilotState },
        { provide: AppStateManager, useValue: { setCurrentView: jest.fn() } },
        { provide: FilePickerService, useValue: mockFilePicker },
        { provide: CommandDiscoveryFacade, useValue: mockCommandDiscovery },
        { provide: ClaudeRpcService, useValue: mockRpcService },
        { provide: VSCodeService, useValue: mockVSCodeService },
        { provide: VoiceInputService, useValue: mockVoiceInput },
        ...(opts.composerTriggerCacheEnabled === undefined
          ? []
          : [
              {
                provide: COMPOSER_TRIGGER_CACHE_ENABLED,
                useValue: opts.composerTriggerCacheEnabled,
              },
            ]),
        ...(opts.sessionContextTabId === undefined
          ? []
          : [
              {
                provide: SESSION_CONTEXT,
                useValue: signal<string | null>(
                  opts.sessionContextTabId,
                ).asReadonly(),
              },
            ]),
        ...(opts.startGuard
          ? [{ provide: SESSION_START_GUARD, useValue: opts.startGuard }]
          : []),
        ...(opts.stopHandler
          ? [{ provide: SESSION_STOP_HANDLER, useValue: opts.stopHandler }]
          : []),
      ],
    });

    component = TestBed.runInInjectionContext(() => {
      return new ChatInputComponent();
    });
  }

  beforeEach(() => {
    mockVoiceInput.isRecording.set(false);
    mockVoiceInput.isTranscribing.set(false);
    voiceErrorSignal.set(null);
    mockVoiceInput.startRecording.mockResolvedValue(undefined);
    mockVoiceInput.stopRecording.mockResolvedValue(null);
    createComponent();
    jest.clearAllMocks();
  });

  it('routes handled Stop to the embedded workflow and preserves chat fallback', async () => {
    const handler = jest.fn(() => 'handled' as const);
    createComponent({
      sessionContextTabId: 'workflow-tab',
      stopHandler: handler,
    });
    await component.handleStop();
    expect(handler).toHaveBeenCalledWith('workflow-tab');
    expect(mockChatStore.abortWithConfirmation).not.toHaveBeenCalled();

    createComponent({
      sessionContextTabId: 'chat-tab',
      stopHandler: () => 'not-handled',
    });
    await component.handleStop();
    expect(mockChatStore.abortWithConfirmation).toHaveBeenCalledTimes(1);
  });

  it('should be created', () => {
    expect(component).toBeTruthy();
  });

  it('closes the command list on send', async () => {
    component.handleInput({ target: { value: '/usage' } } as unknown as Event);
    component.composerInput.handleSlashActivated({
      query: 'usage',
      cursorPosition: 6,
    });
    expect(component.composerInput.showSuggestions()).toBe(true);

    await component.handleSend();

    expect(component.currentMessage()).toBe('');
    expect(component.composerInput.showSuggestions()).toBe(false);
  });

  it('keeps the canvas draft and attachments when nine other sessions run', async () => {
    const message =
      '9 sessions are running. Wait for one to finish to start another.';
    createComponent({
      sessionContextTabId: 'idle-tile',
      startGuard: () => message,
    });
    component.handleInput({
      target: { value: 'Keep this' },
    } as unknown as Event);
    const attachments = component as unknown as {
      _selectedFiles: ReturnType<typeof signal<Array<{ path: string }>>>;
      _pastedImages: ReturnType<typeof signal<Array<{ data: string }>>>;
    };
    attachments._selectedFiles.set([{ path: '/project/a.ts' }]);
    attachments._pastedImages.set([{ data: 'image' }]);

    await component.handleSend();

    expect(mockChatStore.sendOrQueueMessage).not.toHaveBeenCalled();
    expect(component.currentMessage()).toBe('Keep this');
    expect(component.selectedFiles()).toHaveLength(1);
    expect(component.pastedImages()).toHaveLength(1);
    expect(component.imageAttachmentError()).toBe(message);
  });

  it.each(['eight running', 'already running and queueing'])(
    'sends from canvas when %s',
    async () => {
      createComponent({
        sessionContextTabId: 'tile-A',
        startGuard: () => null,
      });
      component.handleInput({
        target: { value: 'Proceed' },
      } as unknown as Event);
      await component.handleSend();
      expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledWith(
        'Proceed',
        expect.objectContaining({ tabId: 'tile-A' }),
      );
      expect(component.currentMessage()).toBe('');
    },
  );

  it('sends outside canvas without a guard token', async () => {
    component.handleInput({
      target: { value: 'Normal chat' },
    } as unknown as Event);
    await component.handleSend();
    expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalled();
  });

  it('restores a tab draft after remount and clears it on send', async () => {
    createComponent({ sessionContextTabId: 'tile-A' });
    tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
    component.handleInput({
      target: { value: 'Unsent note' },
    } as unknown as Event);
    component.ngOnDestroy();
    component = TestBed.runInInjectionContext(() => new ChatInputComponent());
    expect(component.currentMessage()).toBe('Unsent note');

    await component.handleSend();
    expect(component.currentMessage()).toBe('');
    expect(TestBed.inject(ComposerDraftStore).get('tile-A')).toBeUndefined();
  });

  it('shows the stored text after a reload in the remote client and does not send it', () => {
    mockIsRemoteClient = true;
    window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test-token');
    new RemoteDraftStorage().write('tile-A', 'Typed before the reload');
    try {
      createComponent({ sessionContextTabId: 'tile-A' });
      tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
      TestBed.tick();

      expect(component.currentMessage()).toBe('Typed before the reload');
      expect(mockChatStore.sendOrQueueMessage).not.toHaveBeenCalled();
    } finally {
      mockIsRemoteClient = false;
      window.localStorage.clear();
    }
  });

  it.each([
    ['removes it after a successful send', { success: true }, undefined],
    [
      'stores it again when the draft is kept',
      { keepDraft: true },
      'Deploy it',
    ],
  ])(
    'keeps the text marked while its send is in flight, and %s',
    async (_name, outcome, storedAfter) => {
      mockIsRemoteClient = true;
      window.localStorage.setItem(
        REMOTE_DEVICE_TOKEN_STORAGE_KEY,
        'test-token',
      );
      const stored = () => {
        window.dispatchEvent(new Event('pagehide'));
        return new RemoteDraftStorage().read('tile-A');
      };
      try {
        createComponent({ sessionContextTabId: 'tile-A' });
        tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
        component.handleInput({
          target: { value: 'Deploy it' },
        } as unknown as Event);
        TestBed.tick();
        expect(stored()).toBe('Deploy it');
        let resolveSend: (value: SendOutcome) => void = () => undefined;
        mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
          new Promise<SendOutcome>((resolve) => (resolveSend = resolve)),
        );

        const sending = component.handleSend();
        expect(stored()).toBe('Deploy it');
        resolveSend(outcome as SendOutcome);
        await sending;
        TestBed.tick();
        expect(stored()).toBe(storedAfter);
      } finally {
        mockIsRemoteClient = false;
        window.localStorage.clear();
      }
    },
  );

  it.each([
    ['', false],
    [' ', false],
    ['', true],
  ])(
    'removes the stored text in the input event that leaves "%s" (another edit in the same turn: %s)',
    (blank, editFirst) => {
      mockIsRemoteClient = true;
      window.localStorage.setItem(
        REMOTE_DEVICE_TOKEN_STORAGE_KEY,
        'test-token',
      );
      const type = (value: string) =>
        component.handleInput({ target: { value } } as unknown as Event);
      const read = () => new RemoteDraftStorage().read('tile-A');
      try {
        createComponent({ sessionContextTabId: 'tile-A' });
        tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
        type('Erase me');
        TestBed.tick();
        window.dispatchEvent(new Event('pagehide'));
        expect(read()).toBe('Erase me');

        // No TestBed.tick() from here: the save effect has not run.
        if (editFirst) type('Erase me now');
        type(blank);
        expect(read()).toBeUndefined();
        window.dispatchEvent(new Event('pagehide'));
        expect(read()).toBeUndefined();
      } finally {
        mockIsRemoteClient = false;
        window.localStorage.clear();
      }
    },
  );

  it('stores text typed just before the page hides, without a render in between', () => {
    mockIsRemoteClient = true;
    window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test-token');
    const type = (value: string) =>
      component.handleInput({ target: { value } } as unknown as Event);
    try {
      createComponent({ sessionContextTabId: 'tile-A' });
      tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
      type('old');
      TestBed.tick();
      window.dispatchEvent(new Event('pagehide'));
      expect(new RemoteDraftStorage().read('tile-A')).toBe('old');

      // No TestBed.tick() from here: the save effect has not run.
      type('old and new');
      window.dispatchEvent(new Event('pagehide'));
      expect(new RemoteDraftStorage().read('tile-A')).toBe('old and new');
    } finally {
      mockIsRemoteClient = false;
      window.localStorage.clear();
    }
  });

  it('removes the stored text at once when the user erases it beside an attachment', () => {
    mockIsRemoteClient = true;
    window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test-token');
    const type = (value: string) => {
      component.handleInput({ target: { value } } as unknown as Event);
      TestBed.tick();
    };
    try {
      createComponent({ sessionContextTabId: 'tile-A' });
      tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
      const attachments = component as unknown as {
        _selectedFiles: ReturnType<typeof signal<Array<{ path: string }>>>;
      };
      attachments._selectedFiles.set([{ path: '/project/a.ts' }]);
      type('Erase me');
      window.dispatchEvent(new Event('pagehide'));
      expect(new RemoteDraftStorage().read('tile-A')).toBe('Erase me');

      type('');
      expect(new RemoteDraftStorage().read('tile-A')).toBeUndefined();
      expect(component.selectedFiles()).toHaveLength(1);
    } finally {
      mockIsRemoteClient = false;
      window.localStorage.clear();
    }
  });

  it('flushes typed text before a same-frame child-tab close check', () => {
    createComponent({ sessionContextTabId: 'tile-A' });
    tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
    component.handleInput({
      target: { value: 'Unsent note' },
    } as unknown as Event);
    // No TestBed.tick(): the draft effect has not run in this frame, so the
    // store is empty and only the synchronous flush can show the text.
    expect(TestBed.inject(ComposerDraftStore).get('tile-A')).toBeUndefined();

    expect(TestBed.inject(ChildTabCloseBlocker).blockerOf('tile-A')).toBe(
      'unsent-input',
    );
  });

  it('reads the close check inside a computed without writing signals', () => {
    createComponent({ sessionContextTabId: 'tile-A' });
    tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
    component.handleInput({
      target: { value: 'Unsent note' },
    } as unknown as Event);
    const blocker = TestBed.inject(ChildTabCloseBlocker);
    // The canvas rail evaluates the blocker inside a computed
    // (`clearFinishedCounts`); a store write there throws NG0600.
    const check = computed(() => blocker.blockerOf('tile-A'));

    expect(check()).toBe('unsent-input');
  });

  it('sees nothing for a tab this composer does not show', () => {
    createComponent({ sessionContextTabId: 'tile-A' });
    tabsSignal.set([
      { id: 'tile-A', status: 'loaded' },
      { id: 'tile-B', status: 'loaded' },
    ]);
    component.handleInput({
      target: { value: 'Unsent note' },
    } as unknown as Event);

    expect(
      TestBed.inject(ComposerDraftStore).draftForClose('tile-B'),
    ).toBeUndefined();
  });

  it('keeps the saved draft of a tab just switched to before the effect runs', () => {
    createComponent();
    tabsSignal.set([
      { id: 'tab-A', status: 'loaded' },
      { id: 'tab-B', status: 'loaded' },
    ]);
    const drafts = TestBed.inject(ComposerDraftStore);
    drafts.save('tab-B', { text: 'B draft', files: [], images: [] });
    activeTabIdSignal.set('tab-A');
    TestBed.tick();

    // Select B and check it in the same frame: the composer still holds A's
    // empty fields, which must not override B's saved draft.
    activeTabIdSignal.set('tab-B');

    const blocker = TestBed.inject(ChildTabCloseBlocker);
    expect(blocker.blockerOf('tab-B')).toBe('unsent-input');
  });

  it('sees text typed into the previous tab after a same-frame switch', () => {
    createComponent();
    tabsSignal.set([
      { id: 'tab-A', status: 'loaded' },
      { id: 'tab-B', status: 'loaded' },
    ]);
    activeTabIdSignal.set('tab-A');
    TestBed.tick();
    component.handleInput({
      target: { value: 'Unsent note' },
    } as unknown as Event);

    // Switch to B before the save effect ran for A.
    activeTabIdSignal.set('tab-B');

    const blocker = TestBed.inject(ChildTabCloseBlocker);
    expect(blocker.blockerOf('tab-A')).toBe('unsent-input');
    expect(blocker.blockerOf('tab-B')).toBeNull();
  });

  it('clears only the sending tab draft when the user switches tabs during the send', async () => {
    tabsSignal.set([
      { id: 'tab-A', status: 'loaded' },
      { id: 'tab-B', status: 'loaded' },
    ]);
    const drafts = TestBed.inject(ComposerDraftStore);
    drafts.save('tab-B', { text: 'B draft', files: [], images: [] });
    activeTabIdSignal.set('tab-A');
    TestBed.tick();
    component.handleInput({
      target: { value: 'Send from A' },
    } as unknown as Event);
    TestBed.tick();
    let resolveSend: (value: SendOutcome) => void = () => undefined;
    mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
      new Promise<SendOutcome>((resolve) => (resolveSend = resolve)),
    );

    const sending = component.handleSend();
    activeTabIdSignal.set('tab-B');
    TestBed.tick();
    expect(component.currentMessage()).toBe('B draft');
    resolveSend({ success: true });
    await sending;
    TestBed.tick();

    expect(component.currentMessage()).toBe('B draft');
    expect(drafts.get('tab-B')?.text).toBe('B draft');
    expect(drafts.get('tab-A')).toBeUndefined();
    activeTabIdSignal.set('tab-A');
    TestBed.tick();
    expect(component.currentMessage()).toBe('');
  });

  it('keeps text typed into the composer while the send was in flight', async () => {
    tabsSignal.set([{ id: 'tab-A', status: 'loaded' }]);
    activeTabIdSignal.set('tab-A');
    TestBed.tick();
    component.handleInput({
      target: { value: 'First' },
    } as unknown as Event);
    TestBed.tick();
    let resolveSend: (value: SendOutcome) => void = () => undefined;
    mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
      new Promise<SendOutcome>((resolve) => (resolveSend = resolve)),
    );

    const sending = component.handleSend();
    component.handleInput({
      target: { value: 'Follow-up' },
    } as unknown as Event);
    TestBed.tick();
    resolveSend({ success: true });
    await sending;
    TestBed.tick();

    expect(component.currentMessage()).toBe('Follow-up');
    expect(TestBed.inject(ComposerDraftStore).get('tab-A')?.text).toBe(
      'Follow-up',
    );
  });

  describe('a draft that changes while its send is in flight', () => {
    type Attachments = {
      _selectedFiles: ReturnType<typeof signal<Array<{ path: string }>>>;
      _pastedImages: ReturnType<typeof signal<Array<{ id: string }>>>;
    };
    const fields = () => component as unknown as Attachments;
    const type = (value: string) =>
      component.handleInput({ target: { value } } as unknown as Event);
    const paths = () => component.selectedFiles().map((file) => file.path);

    beforeEach(() => {
      mockIsRemoteClient = true;
      window.localStorage.setItem(
        REMOTE_DEVICE_TOKEN_STORAGE_KEY,
        'test-token',
      );
      createComponent({ sessionContextTabId: 'tile-A' });
      tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
    });
    afterEach(() => {
      mockIsRemoteClient = false;
      window.localStorage.clear();
    });

    /** Sends `Sent` with one file and one image; `change` runs before the reply. */
    async function send(change: () => void): Promise<void> {
      type('Sent');
      fields()._selectedFiles.set([{ path: '/ws/a.ts' }]);
      fields()._pastedImages.set([{ id: 'img-1' }]);
      TestBed.tick();
      let accept: (value: SendOutcome) => void = () => undefined;
      mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
        new Promise<SendOutcome>((resolve) => (accept = resolve)),
      );
      const sending = component.handleSend();
      change();
      TestBed.tick();
      accept({ success: true });
      await sending;
      TestBed.tick();
    }

    /** The page goes away and a new one opens the same chat. */
    function reload(): string {
      window.dispatchEvent(new Event('pagehide'));
      TestBed.resetTestingModule();
      createComponent({ sessionContextTabId: 'tile-A' });
      return component.currentMessage();
    }

    it.each<[string, () => void]>([
      ['nothing', () => undefined],
      [
        'the lists, but not what is in them',
        () => {
          fields()._selectedFiles.set([{ path: '/ws/a.ts' }]);
          fields()._pastedImages.set([{ id: 'img-1' }]);
        },
      ],
    ])('is cleared when the change is %s', async (_name, change) => {
      await send(change);
      expect(component.currentMessage()).toBe('');
      expect(paths()).toEqual([]);
      expect(component.pastedImages()).toEqual([]);
      expect(TestBed.inject(ComposerDraftStore).get('tile-A')).toBeUndefined();
      expect(reload()).toBe('');
    });

    it('keeps an added file and image without the sent text', async () => {
      await send(() => {
        fields()._selectedFiles.update((all) => [...all, { path: '/ws/b.ts' }]);
        fields()._pastedImages.update((all) => [...all, { id: 'img-2' }]);
      });
      expect(component.currentMessage()).toBe('');
      expect(paths()).toEqual(['/ws/b.ts']);
      expect(component.pastedImages().map((image) => image.id)).toEqual([
        'img-2',
      ]);
      const left = TestBed.inject(ComposerDraftStore).get('tile-A');
      expect(left?.text).toBe('');
      expect(left?.files.map((file) => file.path)).toEqual(['/ws/b.ts']);
      expect(new RemoteDraftStorage().read('tile-A')).toBeUndefined();
      expect(reload()).toBe('');
    });

    it('does not abort an upload that still runs when the send ends', async () => {
      const aborted = jest.spyOn(
        component.attachments as unknown as { abortPendingPicks(): void },
        'abortPendingPicks',
      );
      await send(() =>
        fields()._selectedFiles.update((all) => [...all, { path: '/ws/b.ts' }]),
      );
      expect(paths()).toEqual(['/ws/b.ts']);
      expect(aborted).not.toHaveBeenCalled();
    });

    it('keeps a newer text and restores it after a reload', async () => {
      await send(() => type('Newer'));
      expect(component.currentMessage()).toBe('Newer');
      expect(paths()).toEqual(['/ws/a.ts']);
      expect(new RemoteDraftStorage().read('tile-A')).toBe('Newer');
      expect(reload()).toBe('Newer');
    });

    it('keeps a file added in the same turn as the reply', async () => {
      type('Sent');
      TestBed.tick();
      const sending = component.handleSend();
      // No TestBed.tick(): the save effect has not seen the file.
      fields()._selectedFiles.set([{ path: '/ws/b.ts' }]);
      await sending;
      TestBed.tick();
      const left = TestBed.inject(ComposerDraftStore).get('tile-A');
      expect(left?.text).toBe('');
      expect(left?.files.map((file) => file.path)).toEqual(['/ws/b.ts']);
    });

    it('keeps nothing when an edit is undone in the same turn as the reply', async () => {
      type('Sent');
      TestBed.tick();
      let accept: (value: SendOutcome) => void = () => undefined;
      mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
        new Promise<SendOutcome>((resolve) => (accept = resolve)),
      );
      const sending = component.handleSend();
      type('Sent more');
      TestBed.tick();
      // No TestBed.tick(): the store still holds the longer text.
      type('Sent');
      accept({ success: true });
      await sending;
      TestBed.tick();
      expect(TestBed.inject(ComposerDraftStore).get('tile-A')).toBeUndefined();
      expect(reload()).toBe('');
    });

    describe('with a second composer on the same tab', () => {
      /** A composer with its own attachments, as each canvas tile has. */
      function mount(tab = signal<string | null>('tile-A')) {
        const injector = createEnvironmentInjector(
          [
            { provide: SESSION_CONTEXT, useValue: tab },
            ComposerCompactStore,
            PeerSessionSendState,
            ComposerAttachmentsService,
            ComposerInputController,
          ],
          TestBed.inject(EnvironmentInjector),
        );
        const composer = runInInjectionContext(
          injector,
          () => new ChatInputComponent(),
        );
        return {
          composer,
          files: (composer as unknown as Attachments)._selectedFiles,
          type(value: string) {
            composer.handleInput({ target: { value } } as unknown as Event);
            TestBed.tick();
          },
          destroy() {
            composer.ngOnDestroy();
            injector.destroy();
          },
        };
      }
      const text = () =>
        TestBed.inject(ComposerDraftStore).get('tile-A')?.text ?? '';

      it.each([
        ['stays mounted', false],
        ['is destroyed during the send', true],
      ])(
        'does not bring back the sent text when the sender %s',
        async (_name, destroyed) => {
          const sender = mount();
          sender.type('Sent');
          let accept: (value: SendOutcome) => void = () => undefined;
          mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
            new Promise<SendOutcome>((resolve) => (accept = resolve)),
          );
          const sending = sender.composer.handleSend();
          if (destroyed) sender.destroy();
          const other = mount();
          TestBed.tick();
          expect(other.composer.currentMessage()).toBe('Sent');
          accept({ success: true });
          await sending;
          expect(other.composer.currentMessage()).toBe('');

          other.files.set([{ path: '/ws/late.ts' }]);
          TestBed.tick();
          expect(text()).toBe('');
          expect(reload()).toBe('');
        },
      );

      it('keeps a newer text of the other composer', async () => {
        const sender = mount();
        const other = mount();
        sender.type('Sent');
        let accept: (value: SendOutcome) => void = () => undefined;
        mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
          new Promise<SendOutcome>((resolve) => (accept = resolve)),
        );
        const sending = sender.composer.handleSend();
        other.type('Newer');
        accept({ success: true });
        await sending;
        TestBed.tick();
        sender.destroy();
        expect(sender.composer.currentMessage()).toBe('');
        expect(other.composer.currentMessage()).toBe('Newer');
        expect(text()).toBe('Newer');
        expect(reload()).toBe('Newer');
      });

      describe.each(['before the send starts', 'during the send'])(
        'keeps a text that the other composer saved %s',
        (when) => {
          it.each([
            'stays',
            'attaches a file just before the reply',
            'shows another tab',
            'is destroyed',
          ])('when the sender %s', async (then) => {
            tabsSignal.update((tabs) => [
              ...tabs,
              { id: 'tile-B', status: 'loaded' },
            ]);
            const senderTab = signal<string | null>('tile-A');
            const sender = mount(senderTab);
            const other = mount();
            sender.type('Sent');
            if (when === 'before the send starts') other.type('Newer');
            let accept: (value: SendOutcome) => void = () => undefined;
            mockChatStore.sendOrQueueMessage.mockClear();
            mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
              new Promise<SendOutcome>((resolve) => (accept = resolve)),
            );
            const sending = sender.composer.handleSend();
            expect(mockChatStore.sendOrQueueMessage.mock.calls[0][0]).toBe(
              'Sent',
            );
            if (when === 'during the send') other.type('Newer');
            expect(text()).toBe('Newer');
            if (then === 'shows another tab') senderTab.set('tile-B');
            if (then === 'is destroyed') sender.destroy();
            TestBed.tick();
            // No TestBed.tick(): the save effect has not seen the file.
            if (then === 'attaches a file just before the reply')
              sender.files.set([{ path: '/ws/late.ts' }]);
            accept({ success: true });
            await sending;
            // The emptied fields of the sender must not clear the newer text.
            TestBed.tick();
            expect(text()).toBe('Newer');
            if (then !== 'is destroyed') sender.destroy();

            expect(sender.composer.currentMessage()).toBe('');
            expect(other.composer.currentMessage()).toBe('Newer');
            expect(text()).toBe('Newer');
            expect(new RemoteDraftStorage().read('tile-A')).toBe('Newer');
            expect(new RemoteDraftStorage().read('tile-B')).toBeUndefined();
            expect(reload()).toBe('Newer');
          });
        },
      );

      it('forgets a file that was added during the send and goes out with the next one', async () => {
        const sender = mount();
        sender.type('Sent');
        const first = sender.composer.handleSend();
        sender.files.set([{ path: '/ws/b.ts' }]);
        await first;
        // No TestBed.tick(): the save effect has not run between the sends.
        sender.composer.handleInput({
          target: { value: 'Next' },
        } as unknown as Event);
        await sender.composer.handleSend();
        TestBed.tick();
        expect(sender.composer.selectedFiles()).toEqual([]);
        expect(
          TestBed.inject(ComposerDraftStore).get('tile-A'),
        ).toBeUndefined();
      });
    });
  });

  it('dispatches an unchanged draft once when Send fires twice while it is pending', async () => {
    tabsSignal.set([{ id: 'tab-A', status: 'loaded' }]);
    activeTabIdSignal.set('tab-A');
    TestBed.tick();
    component.handleInput({
      target: { value: 'Only once' },
    } as unknown as Event);
    TestBed.tick();
    let resolveSend: (value: SendOutcome) => void = () => undefined;
    mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
      new Promise<SendOutcome>((resolve) => (resolveSend = resolve)),
    );

    const first = component.handleSend();
    const second = component.handleSend();
    resolveSend({ success: true });
    await Promise.all([first, second]);

    expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledTimes(1);
    expect(component.currentMessage()).toBe('');

    // The guard is released: the next draft sends normally.
    component.handleInput({
      target: { value: 'Next' },
    } as unknown as Event);
    await component.handleSend();
    expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledTimes(2);
  });

  it('still dispatches an edited follow-up while the first send is pending', async () => {
    tabsSignal.set([{ id: 'tab-A', status: 'loaded' }]);
    activeTabIdSignal.set('tab-A');
    TestBed.tick();
    component.handleInput({
      target: { value: 'First' },
    } as unknown as Event);
    TestBed.tick();
    let resolveSend: (value: SendOutcome) => void = () => undefined;
    mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
      new Promise<SendOutcome>((resolve) => (resolveSend = resolve)),
    );

    const first = component.handleSend();
    component.handleInput({
      target: { value: 'Queued follow-up' },
    } as unknown as Event);
    await component.handleSend();
    resolveSend({ success: true });
    await first;

    expect(mockChatStore.sendOrQueueMessage).toHaveBeenNthCalledWith(
      2,
      'Queued follow-up',
      expect.anything(),
    );
    expect(component.currentMessage()).toBe('');
  });

  it.each([
    [
      'an unavailable slash command',
      '/context',
      'This command is not available for the current provider.',
    ],
    ['an unsuccessful sender outcome', 'Hello', 'Delivery failed'],
  ])('clears the draft when %s is not sent', async (_case, text, error) => {
    tabsSignal.set([{ id: 'tab-A', status: 'loaded' }]);
    activeTabIdSignal.set('tab-A');
    TestBed.tick();
    component.handleInput({ target: { value: text } } as unknown as Event);
    TestBed.tick();
    mockChatStore.sendOrQueueMessage.mockResolvedValueOnce({
      success: false,
      error,
    });

    await component.handleSend();
    TestBed.tick();

    expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledTimes(1);
    // The sender keeps the prompt as the user's bubble, so the composer clears.
    expect(component.currentMessage()).toBe('');
    expect(TestBed.inject(ComposerDraftStore).get('tab-A')).toBeUndefined();

    // The guard is released after a failure, so the same text sends again.
    component.handleInput({ target: { value: text } } as unknown as Event);
    TestBed.tick();
    await component.handleSend();
    expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledTimes(2);
  });

  it('preserves a draft when a second empty composer mounts before the first unmounts', () => {
    createComponent({ sessionContextTabId: 'tile-A' });
    tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
    const first = component;
    first.handleInput({
      target: { value: 'draft typed' },
    } as unknown as Event);
    const second = TestBed.runInInjectionContext(
      () => new ChatInputComponent(),
    );
    first.ngOnDestroy();
    second.ngOnDestroy();
    component = TestBed.runInInjectionContext(() => new ChatInputComponent());
    expect(component.currentMessage()).toBe('draft typed');
  });

  it('restores attachments and clears the draft when its tab closes', () => {
    createComponent({ sessionContextTabId: 'tile-A' });
    tabsSignal.set([{ id: 'tile-A', status: 'loaded' }]);
    const attachments = TestBed.inject(ComposerAttachmentsService);
    attachments.files.set([
      {
        path: '/project/a.ts',
        name: 'a.ts',
        size: 0,
        type: 'text',
        isLarge: false,
        tokenEstimate: 0,
      },
    ]);
    attachments.images.set([
      {
        id: 'image-1',
        data: 'abc',
        mediaType: 'image/png',
        dataUrl: 'data:image/png;base64,abc',
        name: 'paste.png',
      },
    ]);
    component.ngOnDestroy();
    component = TestBed.runInInjectionContext(() => new ChatInputComponent());
    expect(component.selectedFiles()).toHaveLength(1);
    expect(component.pastedImages()).toHaveLength(1);

    tabsSignal.set([]);
    onTabClosedListener?.({ tabId: 'tile-A' });
    component.ngOnDestroy();
    expect(TestBed.inject(ComposerDraftStore).get('tile-A')).toBeUndefined();
  });

  // R9x: split Rail panes mount one composer per pane, each scoped by its own
  // SESSION_CONTEXT tab. F5 (draft lost on a card flip) must hold per pane.
  describe('contextual F5 drafts per SESSION_CONTEXT tab', () => {
    const typed = (composer: ChatInputComponent, value: string) =>
      composer.handleInput({ target: { value } } as unknown as Event);
    function paneComposer(
      context: WritableSignal<string | null>,
    ): ChatInputComponent {
      const injector = createEnvironmentInjector(
        [{ provide: SESSION_CONTEXT, useValue: context.asReadonly() }],
        TestBed.inject(EnvironmentInjector),
      );
      return runInInjectionContext(injector, () => new ChatInputComponent());
    }

    beforeEach(() => {
      tabsSignal.set([
        { id: 'tile-A', status: 'loaded' },
        { id: 'tile-B', status: 'loaded' },
        { id: 'tile-C', status: 'loaded' },
      ]);
    });

    it('keeps each pane draft on its own tab while the active pane moves between them', () => {
      const left = paneComposer(signal<string | null>('tile-A'));
      const right = paneComposer(signal<string | null>('tile-B'));
      typed(left, 'left draft');
      typed(right, 'right draft');
      TestBed.tick();
      for (const active of ['tile-A', 'tile-B', 'tile-A', null]) {
        activeTabIdSignal.set(active);
        TestBed.tick();
        expect(left.currentMessage()).toBe('left draft');
        expect(right.currentMessage()).toBe('right draft');
      }
      const drafts = TestBed.inject(ComposerDraftStore);
      expect(drafts.get('tile-A')?.text).toBe('left draft');
      expect(drafts.get('tile-B')?.text).toBe('right draft');
    });

    it('saves the replaced pane tab draft and restores it when the tab returns, leaving the other pane alone', () => {
      const leftContext = signal<string | null>('tile-A');
      const left = paneComposer(leftContext);
      const right = paneComposer(signal<string | null>('tile-B'));
      typed(left, 'left draft');
      typed(right, 'right draft');
      TestBed.tick();
      leftContext.set('tile-C');
      TestBed.tick();
      expect(left.currentMessage()).toBe('');
      typed(left, 'replacement draft');
      TestBed.tick();
      leftContext.set('tile-A');
      TestBed.tick();
      expect(left.currentMessage()).toBe('left draft');
      expect(right.currentMessage()).toBe('right draft');
      expect(TestBed.inject(ComposerDraftStore).get('tile-C')?.text).toBe(
        'replacement draft',
      );
    });

    it('F5: both pane composers remount and each restores its own tab draft, also after a pane swap', () => {
      let left = paneComposer(signal<string | null>('tile-A'));
      let right = paneComposer(signal<string | null>('tile-B'));
      typed(left, 'left draft');
      typed(right, 'right draft');
      left.ngOnDestroy();
      right.ngOnDestroy();
      left = paneComposer(signal<string | null>('tile-A'));
      right = paneComposer(signal<string | null>('tile-B'));
      expect(left.currentMessage()).toBe('left draft');
      expect(right.currentMessage()).toBe('right draft');
      // A swap moves no composer; even a composer bound to the other tab reads that tab's draft.
      expect(
        paneComposer(signal<string | null>('tile-B')).currentMessage(),
      ).toBe('right draft');
    });
  });

  // ============================================================================
  // COMPOSER CARD — 1px mode tint replaces the old border-2 textarea ring
  // ============================================================================

  describe('composer card mode tint', () => {
    afterEach(() => {
      mockAutopilotState.enabled.set(false);
      mockAutopilotState.agentPlanMode.set(false);
      mockAutopilotState.permissionLevel.set('default');
    });

    it('uses a neutral border when no mode is active', () => {
      const classes = component.cardClasses();
      expect(classes).toContain('bg-surface-1');
      expect(classes).toContain('border-surface-border');
      expect(classes).not.toContain('border-2');
    });

    it('tints primary while autopilot is enabled', () => {
      mockAutopilotState.enabled.set(true);
      expect(component.cardClasses()).toContain('border-primary/40');
    });

    it('tints info in plan mode, taking precedence over autopilot', () => {
      mockAutopilotState.enabled.set(true);
      mockAutopilotState.permissionLevel.set('plan');
      const classes = component.cardClasses();
      expect(classes).toContain('border-info/50');
      expect(classes).toContain('chat-composer-card--plan');
      expect(classes).not.toContain('border-primary');
    });

    it('marks the card, not the status line, as the focus frame', () => {
      expect(component.cardClasses()).toContain('chat-composer-card');
      expect(component.cardClasses()).not.toContain('chat-composer-card--plan');
    });

    it('tints info when agent plan mode is on', () => {
      mockAutopilotState.agentPlanMode.set(true);
      expect(component.cardClasses()).toContain('border-info/50');
    });
  });

  describe('attach menu', () => {
    // Open / close and the menu items are pinned by the attach menu's spec;
    // the composer only opens the picker it is asked for.
    it('opens the file picker on "Attach files"', async () => {
      const attachments = TestBed.inject(ComposerAttachmentsService);
      const pick = jest
        .spyOn(attachments, 'pickFiles')
        .mockResolvedValue(undefined);
      await component.handleAttachFiles();
      expect(pick).toHaveBeenCalledTimes(1);
    });

    it('opens the image picker on "Attach images"', async () => {
      const attachments = TestBed.inject(ComposerAttachmentsService);
      const pick = jest
        .spyOn(attachments, 'pickImages')
        .mockResolvedValue(undefined);
      await component.handleAttachImages();
      expect(pick).toHaveBeenCalledTimes(1);
    });
  });

  // ============================================================================
  // COMPACTION OVERLAY — one registry derivation shared with the chat-view banner
  // ============================================================================

  describe('compaction overlay (registry-derived)', () => {
    afterEach(() => {
      mockChatStore.isCompactingForTab.mockImplementation(() => false);
    });

    it('uses chatStore.isCompactingForTab with the SESSION_CONTEXT tab id', () => {
      createComponent({ sessionContextTabId: 'tile-A' });
      activeTabIdSignal.set('tab-global');
      mockChatStore.isCompactingForTab.mockImplementation(
        (id) => id === 'tile-A',
      );
      expect(component.resolvedIsCompacting()).toBe(true);
      expect(mockChatStore.isCompactingForTab).toHaveBeenCalledWith('tile-A');
    });

    it('uses the active tab id without SESSION_CONTEXT', () => {
      createComponent();
      activeTabIdSignal.set('tab-global');
      mockChatStore.isCompactingForTab.mockImplementation(
        (id) => id === 'tab-global',
      );
      expect(component.resolvedIsCompacting()).toBe(true);
      expect(mockChatStore.isCompactingForTab).toHaveBeenCalledWith(
        'tab-global',
      );
    });

    it('returns false when SESSION_CONTEXT resolves null', () => {
      createComponent({ sessionContextTabId: null });
      activeTabIdSignal.set('tab-global');
      mockChatStore.isCompactingForTab.mockImplementation((id) => id != null);
      expect(component.resolvedIsCompacting()).toBe(false);
      expect(mockChatStore.isCompactingForTab).toHaveBeenCalledWith(null);
    });

    it('ignores a stale tab.isCompacting=true when the registry says not in flight', () => {
      createComponent();
      tabsSignal.set([
        { id: 'tab-global', status: 'loaded', isCompacting: true } as {
          id: string;
          status: string;
        },
      ]);
      activeTabIdSignal.set('tab-global');
      mockChatStore.isCompactingForTab.mockReturnValue(false);
      expect(component.resolvedIsCompacting()).toBe(false);
    });
  });

  describe('compaction overlay and banner agree (real registries)', () => {
    const TAB = SharedTabId.create();
    const SESS = SessionId.create();
    let lifecycle: CompactionLifecycleService;
    let switchSession: jest.Mock;
    const activeTab = signal<string | null>(TAB);

    /** chat-view's banner reads exactly this (see chat-view spec delegation). */
    const banner = (): boolean =>
      TestBed.inject(ChatStore).isCompactingForTab(activeTab());

    async function flushMicrotasks(): Promise<void> {
      for (let i = 0; i < 10; i += 1) await Promise.resolve();
    }

    beforeEach(() => {
      jest.useFakeTimers();
      const tabs = [
        { id: TAB, status: 'loaded', claudeSessionId: SESS, messages: [] },
      ];
      switchSession = jest.fn().mockResolvedValue(undefined);
      const tabManager = {
        ...mockTabManager,
        activeTabId: activeTab,
        tabs: () => tabs,
        findTabsBySessionId: (sessionId: string) =>
          tabs.filter((t) => t.claudeSessionId === sessionId),
        applyCompactionComplete: jest.fn(),
        applyCompactionTimeoutReset: jest.fn(),
        seedPostCompactionContext: jest.fn(),
        markTabIdle: jest.fn(),
      };
      const chatStore = {
        ...mockChatStore,
        isCompactingForTab: (id: string | null | undefined) =>
          TestBed.inject(CompactionLifecycleService).isCompactingForTab(id),
      };
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideZonelessChangeDetection(),
          ComposerCompactStore,
          PeerSessionSendState,
          ComposerAttachmentsService,
          ComposerInputController,
          { provide: ChangeDetectorRef, useValue: mockChangeDetector },
          { provide: ChatStore, useValue: chatStore },
          { provide: TabManagerService, useValue: tabManager },
          { provide: AutopilotStateService, useValue: mockAutopilotState },
          { provide: AppStateManager, useValue: { setCurrentView: jest.fn() } },
          { provide: FilePickerService, useValue: mockFilePicker },
          { provide: CommandDiscoveryFacade, useValue: mockCommandDiscovery },
          { provide: ClaudeRpcService, useValue: mockRpcService },
          { provide: VSCodeService, useValue: mockVSCodeService },
          { provide: VoiceInputService, useValue: mockVoiceInput },
          CompactionLifecycleService,
          ConversationRegistry,
          TabSessionBinding,
          {
            provide: SessionManager,
            useValue: { setStatus: jest.fn(), getCurrentSessionId: () => null },
          },
          {
            provide: ExecutionTreeBuilderService,
            useValue: { clearCache: jest.fn() },
          },
          { provide: SessionLoaderService, useValue: { switchSession } },
        ],
      });
      lifecycle = TestBed.inject(CompactionLifecycleService);
      component = TestBed.runInInjectionContext(() => new ChatInputComponent());
    });

    afterEach(() => {
      lifecycle.clearCompactionState();
      jest.useRealTimers();
    });

    it('agree through start and authoritative completion', async () => {
      expect(component.resolvedIsCompacting()).toBe(false);
      expect(banner()).toBe(false);

      lifecycle.handleCompactionStart(SESS);
      expect(component.resolvedIsCompacting()).toBe(true);
      expect(banner()).toBe(true);

      lifecycle.handleCompactionComplete({
        tabId: TAB,
        compactionSessionId: SESS,
        postTokens: 500,
      });
      await flushMicrotasks();
      expect(component.resolvedIsCompacting()).toBe(false);
      expect(banner()).toBe(false);
    });

    it('agree through the PostCompact advisory fallback', async () => {
      const debug = jest
        .spyOn(console, 'debug')
        .mockImplementation(() => undefined);
      try {
        lifecycle.handleCompactionStart(SESS);
        expect(component.resolvedIsCompacting()).toBe(banner());
        lifecycle.handleCompactionCompleteNotification({
          sessionId: SESS,
          cwd: '/workspace',
          trigger: 'auto',
          compactSummary: 'recap',
          timestamp: 1_700_000_000_000,
        });
        expect(component.resolvedIsCompacting()).toBe(banner());
        jest.advanceTimersByTime(250);
        await flushMicrotasks();
        expect(switchSession).toHaveBeenCalledTimes(1);
        expect(component.resolvedIsCompacting()).toBe(false);
        expect(banner()).toBe(false);
        expect(debug).toHaveBeenCalledTimes(2);
        expect(debug).toHaveBeenCalledWith(
          expect.stringContaining(
            'PostCompact advisory fallback applying one targeted reload',
          ),
          expect.objectContaining({ sessionId: SESS }),
        );
        expect(debug).toHaveBeenCalledWith(
          expect.stringContaining(
            '[ChatStore] PostCompact advisory received; waiting briefly for real compact_boundary',
          ),
          { sessionId: SESS },
        );
      } finally {
        debug.mockRestore();
      }
    });

    it('agree through the safety timeout', () => {
      const warn = jest
        .spyOn(console, 'warn')
        .mockImplementation(() => undefined);
      try {
        lifecycle.handleCompactionStart(SESS);
        expect(component.resolvedIsCompacting()).toBe(true);
        expect(banner()).toBe(true);
        jest.advanceTimersByTime(600000);
        expect(component.resolvedIsCompacting()).toBe(false);
        expect(banner()).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(
          expect.stringContaining(
            '[ChatStore] Compaction safety timeout reached',
          ),
        );
      } finally {
        warn.mockRestore();
      }
    });
  });

  // ============================================================================
  // RACE CONDITION FIX - handleAtActivated
  // ============================================================================

  describe('handleAtActivated (IMMEDIATE dropdown opening)', () => {
    it('should set suggestion mode to at-trigger', () => {
      const event: AtTriggerEvent = {
        query: '',
        cursorPosition: 1,
        triggerPosition: 0,
      };

      component.composerInput.handleAtActivated(event);

      expect(component.composerInput.suggestionMode()).toBe('at-trigger');
    });

    it('should show suggestions immediately', () => {
      const event: AtTriggerEvent = {
        query: 'po',
        cursorPosition: 3,
        triggerPosition: 0,
      };

      component.composerInput.handleAtActivated(event);

      expect(component.composerInput.showSuggestions()).toBe(true);
    });

    it('should set current query from activation event', () => {
      const event: AtTriggerEvent = {
        query: 'portal',
        cursorPosition: 7,
        triggerPosition: 0,
      };

      component.composerInput.handleAtActivated(event);

      // Verify by checking filteredSuggestions is called with the query
      // The _currentQuery is private, but we can verify via filteredSuggestions behavior
      expect(component.composerInput.showSuggestions()).toBe(true);
      expect(component.composerInput.suggestionMode()).toBe('at-trigger');
    });

    it('should call ensureFilesLoaded for @ trigger', () => {
      const event: AtTriggerEvent = {
        query: '',
        cursorPosition: 1,
        triggerPosition: 0,
      };

      component.composerInput.handleAtActivated(event);

      expect(mockFilePicker.ensureFilesLoaded).toHaveBeenCalled();
    });
  });

  // ============================================================================
  // RACE CONDITION FIX - handleAtTriggered does NOT overwrite query
  // ============================================================================

  describe('handleAtTriggered (debounced - NO query overwrite)', () => {
    it('should NOT overwrite _currentQuery when handleAtTriggered fires', () => {
      // Step 1: Activate with query "portal"
      component.composerInput.handleAtActivated({
        query: 'portal',
        cursorPosition: 7,
        triggerPosition: 0,
      });

      // Step 2: User keeps typing, handleQueryChanged updates to "portal.comp"
      component.composerInput.handleQueryChanged('portal.comp');

      // Step 3: handleAtTriggered fires with STALE query "portal" (150ms later)
      // This is the race condition - the debounced handler should NOT overwrite
      component.composerInput.handleAtTriggered({
        query: 'portal', // Stale value from 150ms ago
        cursorPosition: 7,
        triggerPosition: 0,
      });

      // Verify: filteredSuggestions should use searchFiles with latest query
      // Access the computed to trigger evaluation
      component.composerInput.filteredSuggestions();

      // searchFiles should have been called (from filteredSuggestions computed)
      // and the query should be the LATEST one ("portal.comp"), not the stale "portal"
      // The key point is handleAtTriggered only updates triggerPosition
      expect(mockFilePicker.searchFiles).toHaveBeenCalled();
    });

    it('should only update triggerPosition from debounced event', () => {
      // Activate
      component.composerInput.handleAtActivated({
        query: '',
        cursorPosition: 1,
        triggerPosition: 0,
      });

      // Debounced trigger fires with new position (user may have edited text before @)
      component.composerInput.handleAtTriggered({
        query: 'test',
        cursorPosition: 15,
        triggerPosition: 10,
      });

      // The method should work without error (it only sets triggerPosition)
      expect(component.composerInput.showSuggestions()).toBe(true);
    });
  });

  // ============================================================================
  // handleQueryChanged - immediate draft state, debounced trigger projection
  // ============================================================================

  describe('handleQueryChanged (immediate query update)', () => {
    it('keeps the query current while deferring trigger projection', () => {
      // Activate first
      component.composerInput.handleAtActivated({
        query: '',
        cursorPosition: 1,
        triggerPosition: 0,
      });

      // Query changes as user types
      component.composerInput.handleQueryChanged('p');
      component.composerInput.handleQueryChanged('po');
      component.composerInput.handleQueryChanged('por');
      component.composerInput.handleQueryChanged('portal');

      // The local resolver runs on the bounded trigger schedule, not on this
      // synchronous input path.
      expect(component.composerInput.showSuggestions()).toBe(true);
    });
  });

  // ============================================================================
  // PHASE 5 â€” COMPOSER RESPONSIVENESS
  // ============================================================================

  describe('composer trigger scheduling', () => {
    afterEach(() => jest.useRealTimers());

    it('keeps ordinary composer typing off the suggestion work path', () => {
      mockFilePicker.searchFiles.mockClear();
      mockFilePicker.searchFilesRemote.mockClear();

      const input = document.createElement('textarea');
      input.value = 'keep typing';
      input.addEventListener('input', (event) => component.handleInput(event), {
        once: true,
      });
      input.dispatchEvent(new Event('input'));

      expect(component.currentMessage()).toBe('keep typing');
      expect(mockFilePicker.searchFiles).not.toHaveBeenCalled();
      expect(mockFilePicker.searchFilesRemote).not.toHaveBeenCalled();
    });

    it('coalesces trigger typing to one latest-query projection', () => {
      jest.useFakeTimers();
      component.composerInput.handleAtActivated({
        query: '',
        cursorPosition: 1,
        triggerPosition: 0,
      });
      mockFilePicker.searchFiles.mockClear();
      mockFilePicker.searchFilesRemote.mockClear();

      component.composerInput.handleQueryChanged('p');
      component.composerInput.handleQueryChanged('po');
      component.composerInput.handleQueryChanged('portal');

      expect(mockFilePicker.searchFiles).not.toHaveBeenCalled();
      jest.advanceTimersByTime(49);
      expect(mockFilePicker.searchFiles).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);

      expect(mockFilePicker.searchFiles).toHaveBeenCalledTimes(1);
      expect(mockFilePicker.searchFiles).toHaveBeenCalledWith('portal');
      expect(mockFilePicker.searchFilesRemote).toHaveBeenCalledWith('portal');
    });

    it('reuses a cached trigger projection when a query is revisited', () => {
      jest.useFakeTimers();
      component.composerInput.handleAtActivated({
        query: 'portal',
        cursorPosition: 7,
        triggerPosition: 0,
      });
      mockFilePicker.searchFiles.mockClear();

      component.composerInput.handleQueryChanged('port');
      jest.advanceTimersByTime(50);
      component.composerInput.handleQueryChanged('portal');
      jest.advanceTimersByTime(50);

      expect(mockFilePicker.searchFiles).toHaveBeenCalledTimes(1);
      expect(mockFilePicker.searchFiles).toHaveBeenCalledWith('port');
    });

    it('restores immediate trigger projection when the rollback flag is off', () => {
      createComponent({ composerTriggerCacheEnabled: false });
      component.composerInput.handleAtActivated({
        query: '',
        cursorPosition: 1,
        triggerPosition: 0,
      });
      mockFilePicker.searchFiles.mockClear();

      component.composerInput.handleQueryChanged('portal');

      expect(mockFilePicker.searchFiles).toHaveBeenCalledWith('portal');
    });
  });

  // ============================================================================
  // handleAtClosed
  // ============================================================================

  describe('handleAtClosed', () => {
    it('should close suggestions when in at-trigger mode', () => {
      // Activate
      component.composerInput.handleAtActivated({
        query: 'test',
        cursorPosition: 5,
        triggerPosition: 0,
      });
      expect(component.composerInput.showSuggestions()).toBe(true);

      // Close
      component.composerInput.handleAtClosed();

      expect(component.composerInput.showSuggestions()).toBe(false);
      expect(component.composerInput.suggestionMode()).toBeNull();
    });

    it('should NOT close suggestions when in slash-trigger mode', () => {
      // Activate with slash
      component.composerInput.handleSlashActivated({
        query: 'test',
        cursorPosition: 5,
      });
      expect(component.composerInput.showSuggestions()).toBe(true);

      // Try to close with @ handler (should not affect slash mode)
      component.composerInput.handleAtClosed();

      // Should still be showing (wrong mode)
      expect(component.composerInput.showSuggestions()).toBe(true);
      expect(component.composerInput.suggestionMode()).toBe('slash-trigger');
    });
  });

  // ============================================================================
  // SLASH TRIGGER HANDLERS (same pattern)
  // ============================================================================

  describe('handleSlashActivated (IMMEDIATE)', () => {
    it('should set suggestion mode to slash-trigger', () => {
      component.composerInput.handleSlashActivated({
        query: '',
        cursorPosition: 1,
      });

      expect(component.composerInput.suggestionMode()).toBe('slash-trigger');
      expect(component.composerInput.showSuggestions()).toBe(true);
    });

    it('should fetch command suggestions', () => {
      component.composerInput.handleSlashActivated({
        query: 'orch',
        cursorPosition: 5,
      });

      expect(mockCommandDiscovery.fetchCommands).toHaveBeenCalled();
    });

    it('scopes command discovery to the active tab session, workspaceRoot, and provider', () => {
      activeTabIdSignal.set('tab-1');
      tabsSignal.set([
        {
          id: 'tab-1',
          status: 'loaded',
          claudeSessionId: 'sess-tab-1',
          providerId: 'antigravity-cli',
        },
      ]);

      component.composerInput.handleSlashActivated({
        query: '',
        cursorPosition: 1,
      });

      expect(mockCommandDiscovery.fetchCommands).toHaveBeenCalledWith({
        sessionId: 'sess-tab-1',
        workspaceRoot: '/ws',
        providerId: 'antigravity-cli',
      });
    });
  });

  describe('handleSlashTriggered (debounced - NO query overwrite)', () => {
    it('should be a no-op (no query overwrite)', () => {
      // Activate
      component.composerInput.handleSlashActivated({
        query: 'test',
        cursorPosition: 5,
      });

      // Update query
      component.composerInput.handleQueryChanged('orchestrate');

      // Debounced trigger fires - should not change anything
      component.composerInput.handleSlashTriggered();

      // Should still show suggestions (no change)
      expect(component.composerInput.showSuggestions()).toBe(true);
    });
  });

  describe('handleSlashClosed', () => {
    it('should close suggestions when in slash-trigger mode', () => {
      component.composerInput.handleSlashActivated({
        query: 'test',
        cursorPosition: 5,
      });
      expect(component.composerInput.showSuggestions()).toBe(true);

      component.composerInput.handleSlashClosed();

      expect(component.composerInput.showSuggestions()).toBe(false);
      expect(component.composerInput.suggestionMode()).toBeNull();
    });

    it('should NOT close suggestions when in at-trigger mode', () => {
      component.composerInput.handleAtActivated({
        query: 'file',
        cursorPosition: 5,
        triggerPosition: 0,
      });
      expect(component.composerInput.showSuggestions()).toBe(true);

      // Try closing with slash handler
      component.composerInput.handleSlashClosed();

      // Should still be showing
      expect(component.composerInput.showSuggestions()).toBe(true);
      expect(component.composerInput.suggestionMode()).toBe('at-trigger');
    });
  });

  // ============================================================================
  // filteredSuggestions COMPUTED
  // ============================================================================

  describe('filteredSuggestions computed', () => {
    it('should use searchFiles() for at-trigger mode', () => {
      const mockResults = [
        {
          path: '/test/portal.ts',
          name: 'portal.ts',
          directory: 'test',
          type: 'file' as const,
          isImage: false,
          isText: true,
        },
      ];
      mockFilePicker.searchFiles.mockReturnValue(mockResults);

      component.composerInput.handleAtActivated({
        query: 'portal',
        cursorPosition: 7,
        triggerPosition: 0,
      });

      const results = component.composerInput.filteredSuggestions();

      expect(mockFilePicker.searchFiles).toHaveBeenCalledWith('portal');
      expect(results.length).toBe(1);
      expect(results[0].type).toBe('file');
    });

    it('should use commandDiscovery for slash-trigger mode', () => {
      mockCommandDiscovery.searchCommands.mockReturnValue([
        { name: 'orchestrate', description: 'Orchestrate tasks', icon: '' },
      ]);

      component.composerInput.handleSlashActivated({
        query: 'orch',
        cursorPosition: 5,
      });

      const results = component.composerInput.filteredSuggestions();

      expect(mockCommandDiscovery.searchCommands).toHaveBeenCalledWith('');
      // The matching command comes first; the catalogue prompts that also
      // match the query follow it (TASK_2026_721 B8c2).
      expect(results[0]).toEqual({
        type: 'command',
        name: 'orchestrate',
        description: 'Orchestrate tasks',
        icon: '',
      });
      expect(
        results.slice(1).every((suggestion) => suggestion.type === 'prompt'),
      ).toBe(true);
    });

    it('should return empty array when no mode is set', () => {
      const results = component.composerInput.filteredSuggestions();

      expect(results).toEqual([]);
    });
  });

  // ============================================================================
  // SLASH DROPDOWN PROMPT CATALOGUE (TASK_2026_721 B8c2)
  // ============================================================================

  describe('bot tab slash menu', () => {
    beforeEach(() => {
      mockCommandDiscovery.searchCommands.mockReturnValue([
        {
          name: 'orchestrate',
          description: 'Orchestrate tasks',
          scope: 'builtin' as const,
          icon: '',
        },
      ]);
      mockCommandDiscovery.fetchCommands.mockClear();
      tabsSignal.set([
        { id: 'tab-bot', status: 'loaded', bot: BOT },
        { id: 'tab-chat', status: 'loaded' },
      ]);
      activeTabIdSignal.set('tab-bot');
    });

    it('offers only /rollover, in one group and without prompts', () => {
      component.composerInput.handleSlashActivated({
        query: '',
        cursorPosition: 1,
      });

      expect(
        component.composerInput.suggestionGroups()?.map((group) => group.label),
      ).toEqual(['Bot']);
      expect(component.composerInput.filteredSuggestions()).toEqual([
        expect.objectContaining({ type: 'command', name: 'rollover' }),
      ]);
      expect(mockCommandDiscovery.fetchCommands).not.toHaveBeenCalled();
    });

    it('offers nothing for other slash text and leaves the text as typed', () => {
      component.restoreContentToInput('/orchestrate', { replace: true });
      component.composerInput.handleSlashActivated({
        query: 'orchestrate',
        cursorPosition: 12,
      });

      expect(component.composerInput.filteredSuggestions()).toEqual([]);
      expect(component.currentMessage()).toBe('/orchestrate');
    });

    it('lists the catalogue again on an ordinary tab', () => {
      activeTabIdSignal.set('tab-chat');
      component.composerInput.handleSlashActivated({
        query: '',
        cursorPosition: 1,
      });

      expect(component.composerInput.suggestionGroups()).toBeNull();
      expect(
        component.composerInput
          .filteredSuggestions()
          .some((item) => item.type === 'prompt'),
      ).toBe(true);
    });
  });

  describe('bot tab sends', () => {
    const type = (value: string) =>
      component.handleInput({ target: { value } } as unknown as Event);
    /** The host moves the bot to a new tab while the send is pending. */
    const replaceTabDuringSend = async (text: string, reply: unknown) => {
      let resolve: (value: unknown) => void = () => undefined;
      mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
        new Promise((done) => (resolve = done)),
      );
      type(text);
      const sending = component.handleSend();
      const drafts = TestBed.inject(ComposerDraftStore);
      const draft = drafts.draftForClose('tab-bot');
      const inFlight =
        !!draft &&
        TestBed.inject(BotTabStateStore).isSubmitting('tab-bot', draft);
      tabsSignal.set([{ id: 'tab-next', status: 'loaded', bot: BOT }]);
      activeTabIdSignal.set('tab-next');
      TestBed.tick();
      resolve(reply);
      await sending;
      TestBed.tick();
      return inFlight;
    };

    beforeEach(() => {
      tabsSignal.set([{ id: 'tab-bot', status: 'loaded', bot: BOT }]);
      activeTabIdSignal.set('tab-bot');
      TestBed.tick();
    });

    it('marks a spoken message as voice, and a typed one not', async () => {
      createComponent({ isElectron: true });
      const bind = jest.spyOn(
        TestBed.inject(ChatVoiceRegistry),
        'bindComposer',
      );
      tabsSignal.set([{ id: 'tab-bot', status: 'loaded', bot: BOT }]);
      activeTabIdSignal.set('tab-bot');
      TestBed.tick();
      const [boundTabId, composer] = bind.mock.calls[0];
      expect(boundTabId).toBe('tab-bot');

      await composer.send('spoken', 'voice');
      expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      expect(mockChatStore.sendOrQueueMessage).toHaveBeenLastCalledWith(
        'spoken',
        expect.objectContaining({ voice: true }),
      );

      type('typed');
      await component.handleSend();
      expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledTimes(2);
      expect(mockChatStore.sendOrQueueMessage).toHaveBeenLastCalledWith(
        'typed',
        expect.not.objectContaining({ voice: true }),
      );
    });

    it('marks the draft while it is sent, so /rollover does not reach the new tab', async () => {
      expect(await replaceTabDuringSend('/rollover', { success: false })).toBe(
        true,
      );
      expect(component.currentMessage()).toBe('');
    });

    it('returns a refused message to the tab that replaced its own', async () => {
      await replaceTabDuringSend('hello', { success: false });
      expect(component.currentMessage()).toBe('hello');
    });

    it('does not return a message the host accepted', async () => {
      await replaceTabDuringSend('hello', { success: true });
      expect(component.currentMessage()).toBe('');
    });

    it.each([
      // The edit keeps its text; the sent text does not come back.
      ['newer words', 'newer words'],
      ['hello', ''],
    ])(
      'does not keep sent attachments with the draft "%s" that a rollover moved',
      async (edited, left) => {
        const drafts = TestBed.inject(ComposerDraftStore);
        const fields = component as unknown as {
          _selectedFiles: ReturnType<typeof signal<Array<{ path: string }>>>;
          _pastedImages: ReturnType<typeof signal<Array<{ id: string }>>>;
        };
        let resolve: (value: unknown) => void = () => undefined;
        mockChatStore.sendOrQueueMessage.mockReturnValueOnce(
          new Promise((done) => (resolve = done)),
        );
        type('hello');
        fields._selectedFiles.set([{ path: '/ws/a.ts' }]);
        fields._pastedImages.set([{ id: 'img-1' }]);
        TestBed.tick();
        const sending = component.handleSend();

        type(edited);
        fields._selectedFiles.update((all) => [...all, { path: '/ws/b.ts' }]);
        fields._pastedImages.update((all) => [...all, { id: 'img-2' }]);
        const moved = drafts.draftForClose('tab-bot');
        if (!moved) throw new Error('no draft to move');
        // What `BotTabSyncService` does with a draft that is not the sent one.
        expect(
          TestBed.inject(BotTabStateStore).isSubmitting('tab-bot', moved),
        ).toBe(false);
        tabsSignal.set([{ id: 'tab-next', status: 'loaded', bot: BOT }]);
        drafts.save('tab-next', moved);
        activeTabIdSignal.set('tab-next');
        TestBed.tick();
        expect(fields._selectedFiles()).toHaveLength(2);

        resolve({ success: true });
        await sending;
        TestBed.tick();

        expect(component.currentMessage()).toBe(left);
        expect(fields._selectedFiles()).toEqual([{ path: '/ws/b.ts' }]);
        expect(fields._pastedImages()).toEqual([{ id: 'img-2' }]);
        expect(drafts.get('tab-next')).toEqual({
          text: left,
          files: [{ path: '/ws/b.ts' }],
          images: [{ id: 'img-2' }],
        });
      },
    );

    it.each([
      ['disabled', 'This bot is disabled. Enable it on the Bots page.'],
      ['archived', 'This bot is archived. Restore it on the Bots page.'],
      ['deleted', 'This bot was deleted. It takes no more messages.'],
    ] as const)('sends nothing to a %s bot', async (reason, text) => {
      type('hello');
      TestBed.inject(BotTabStateStore).markUnavailable(
        BOT.conversationId,
        reason,
      );
      await component.handleSend();
      expect(mockChatStore.sendOrQueueMessage).not.toHaveBeenCalled();
      expect(component.currentMessage()).toBe('hello');
      expect(
        (
          component as unknown as { botUnavailableReason: () => string | null }
        ).botUnavailableReason(),
      ).toBe(text);
    });
  });

  describe('slash dropdown prompt catalogue', () => {
    const cataloguePromptCount = PROMPT_CATALOGUE.reduce(
      (count, category) => count + category.prompts.length,
      0,
    );

    beforeEach(() => {
      mockCommandDiscovery.searchCommands.mockReturnValue([
        {
          name: 'orchestrate',
          description: 'Orchestrate tasks',
          scope: 'builtin' as const,
          icon: '',
        },
      ]);
    });

    it('lists the whole catalogue after the commands when / activates', () => {
      component.composerInput.handleSlashActivated({
        query: '',
        cursorPosition: 1,
      });

      const results = component.composerInput.filteredSuggestions();

      expect(results.length).toBe(1 + cataloguePromptCount);
      expect(results[0]?.type).toBe('command');
      const firstPrompt = results.findIndex((s) => s.type === 'prompt');
      expect(firstPrompt).toBe(1);
      expect(results.slice(firstPrompt).every((s) => s.type === 'prompt')).toBe(
        true,
      );
    });

    it.each([
      ['security', 'Security vulnerability scan'], // label match
      ['owasp', 'Security vulnerability scan'], // description match
      ['creative', 'Design landing page'], // category match
      ['parallax', 'Add scroll animation'], // text match
    ])('filters catalogue prompts matching %s', (query, expectedLabel) => {
      component.composerInput.handleSlashActivated({
        query,
        cursorPosition: query.length + 1,
      });

      const prompts = component.composerInput
        .filteredSuggestions()
        .filter((s) => s.type === 'prompt');

      expect(
        prompts.some((s) => s.type === 'prompt' && s.label === expectedLabel),
      ).toBe(true);
    });

    it('exposes the category label with the matched prompt', () => {
      component.composerInput.handleSlashActivated({
        query: 'security',
        cursorPosition: 9,
      });

      const prompts = component.composerInput
        .filteredSuggestions()
        .filter((s) => s.type === 'prompt');

      expect(prompts).toEqual([
        {
          type: 'prompt',
          category: 'Review',
          label: 'Security vulnerability scan',
          text: '/review-security',
          description: 'OWASP top 10, auth, injection',
        },
      ]);
    });

    it('prefills the composer with the prompt text when a prompt is selected', () => {
      component.composerInput.handleSlashActivated({
        query: 'security',
        cursorPosition: 9,
      });
      const prompts = component.composerInput
        .filteredSuggestions()
        .filter((s) => s.type === 'prompt');
      expect(prompts.length).toBe(1);

      component.composerInput.handleSuggestionSelected(prompts[0]);

      expect(component.currentMessage()).toBe('/review-security');
      expect(component.composerInput.showSuggestions()).toBe(false);
      expect(component.composerInput.suggestionMode()).toBeNull();

      // The queued-restore default keeps FIX #2: a non-empty input is not
      // clobbered by a later restore without the explicit replace option.
      component.restoreContentToInput('/orchestrate queued restore');
      expect(component.currentMessage()).toBe('/review-security');
    });
  });

  // ============================================================================
  // closeSuggestions
  // ============================================================================

  describe('closeSuggestions()', () => {
    it('should reset all suggestion state', () => {
      // Activate
      component.composerInput.handleAtActivated({
        query: 'test',
        cursorPosition: 5,
        triggerPosition: 0,
      });

      // Close
      component.composerInput.closeSuggestions();

      expect(component.composerInput.showSuggestions()).toBe(false);
      expect(component.composerInput.suggestionMode()).toBeNull();
    });
  });

  // ============================================================================
  // SLASH COMMAND HANDLING (namespace preservation)
  // ============================================================================

  describe('slash command handling (namespace preservation)', () => {
    it('should preserve namespaced plugin commands with colon', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (component as any)._currentMessage.set(
        '/ptah-core:orchestrate Create TASK_2025_004',
      );

      await component.handleSend();

      // sendOrQueueMessage now takes an options object (files/images/tabId)
      expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledWith(
        '/ptah-core:orchestrate Create TASK_2025_004',
        { files: undefined, images: undefined, tabId: undefined },
      );
    });

    it('should pass through commands as-is without modification', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (component as any)._currentMessage.set(
        '/orchestrate:Create TASK_2025_004',
      );

      await component.handleSend();

      expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledWith(
        '/orchestrate:Create TASK_2025_004',
        { files: undefined, images: undefined, tabId: undefined },
      );
    });

    it('should NOT modify regular messages', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (component as any)._currentMessage.set('Hello, world!');

      await component.handleSend();

      expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledWith(
        'Hello, world!',
        { files: undefined, images: undefined, tabId: undefined },
      );
    });

    it('should pass through simple slash commands unchanged', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (component as any)._currentMessage.set('/compact');

      await component.handleSend();

      expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledWith(
        '/compact',
        { files: undefined, images: undefined, tabId: undefined },
      );
    });

    it('clears the draft after a failed send', async () => {
      mockChatStore.sendOrQueueMessage.mockResolvedValueOnce({
        success: false,
        error: 'not sent',
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (component as any)._currentMessage.set('cleared');

      await component.handleSend();

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      expect((component as any)._currentMessage()).toBe('');
    });

    it('should preserve colon in namespaced commands with args', async () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (component as any)._currentMessage.set('/ptah-core:review-code file.ts');

      await component.handleSend();

      expect(mockChatStore.sendOrQueueMessage).toHaveBeenCalledWith(
        '/ptah-core:review-code file.ts',
        { files: undefined, images: undefined, tabId: undefined },
      );
    });
  });

  // ============================================================================
  // REGRESSION: Full race condition scenario
  // ============================================================================

  describe('Regression: Race condition scenario (TASK_2025_163)', () => {
    it('should maintain correct query through activation -> typing -> debounce cycle', () => {
      // Simulate the exact bug scenario:
      // 1. User types "@" → atActivated fires immediately with query=""
      // 2. User types "p" → atQueryChanged fires with "p"
      // 3. User types "o" → atQueryChanged fires with "po"
      // 4. User types "r" → atQueryChanged fires with "por"
      // 5. User types "t" → atQueryChanged fires with "port"
      // 6. User types "a" → atQueryChanged fires with "porta"
      // 7. User types "l" → atQueryChanged fires with "portal"
      // 8. 150ms later → atTriggered fires with stale query (could be "p" or "")
      //    BUG: Previously this overwrote _currentQuery with stale value
      //    FIX: handleAtTriggered no longer sets _currentQuery

      // Step 1: Activation
      component.composerInput.handleAtActivated({
        query: '',
        cursorPosition: 1,
        triggerPosition: 0,
      });
      expect(component.composerInput.showSuggestions()).toBe(true);

      // Steps 2-7: Progressive typing (each handleQueryChanged is immediate)
      component.composerInput.handleQueryChanged('p');
      component.composerInput.handleQueryChanged('po');
      component.composerInput.handleQueryChanged('por');
      component.composerInput.handleQueryChanged('port');
      component.composerInput.handleQueryChanged('porta');
      component.composerInput.handleQueryChanged('portal');

      // Step 8: Debounced atTriggered fires with STALE query
      component.composerInput.handleAtTriggered({
        query: '', // Stale value from activation 150ms ago
        cursorPosition: 1,
        triggerPosition: 0,
      });

      // CRITICAL ASSERTION: Dropdown should still be showing
      expect(component.composerInput.showSuggestions()).toBe(true);
      expect(component.composerInput.suggestionMode()).toBe('at-trigger');

      // The stale debounced directive event must not close or overwrite the
      // latest draft query; projection is covered by the scheduling seam.
    });
  });

  // ============================================================================
  // VOICE INPUT (Electron-only mic button)
  // ============================================================================

  describe('voice input', () => {
    // Recording, the Electron-only render and the error hand-off are pinned
    // by the voice button's spec; the composer inserts what it hands over.
    it('inserts the transcript into the input', () => {
      component.composerInput.insertTranscript('transcribed text');
      expect(component.currentMessage()).toContain('transcribed text');
    });

    it('appends transcript with a leading space after existing text', () => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (component as any)._currentMessage.set('existing');
      component.composerInput.insertTranscript('spoken');
      expect(component.currentMessage()).toBe('existing spoken');
    });

    it('shows a recording or transcription error near the input', () => {
      component.composerInput.showError('whisper unavailable');
      expect(component.imageAttachmentError()).toBe('whisper unavailable');
      expect(component.currentMessage()).toBe('');
    });
  });

  // ============================================================================
  // SESSION ACTION BUTTONS (Save to memory, Extract skill)
  // ============================================================================

  describe('inputEnabled per-status matrix', () => {
    const matrix: Array<[string, boolean]> = [
      ['fresh', true],
      ['draft', true],
      ['loaded', true],
      ['awaiting-background', true],
      ['sleeping', true],
      ['streaming', false],
      ['resuming', false],
      ['switching', false],
    ];

    for (const [status, expected] of matrix) {
      it(`returns ${expected} for status '${status}'`, () => {
        tabsSignal.set([{ id: 'tab-x', status }]);
        activeTabIdSignal.set('tab-x');
        expect(component.inputEnabled()).toBe(expected);
      });
    }

    it('returns true when no active tab is set', () => {
      activeTabIdSignal.set(null);
      expect(component.inputEnabled()).toBe(true);
    });

    it('returns true when active tab id has no matching tab', () => {
      tabsSignal.set([]);
      activeTabIdSignal.set('missing');
      expect(component.inputEnabled()).toBe(true);
    });
  });

  // ============================================================================
  // STOP BUTTON — reads the same busy predicate the dispatcher queues on
  // ============================================================================

  describe('isActiveTabStreaming (Stop affordance, TASK_2026_382 review B5)', () => {
    it('shows Stop only on the bot requesting a new session before any push', async () => {
      mockTabManager.isTabStreaming.mockReturnValue(false);
      tabsSignal.set([
        { id: 'tab-bot', status: 'loaded', bot: BOT },
        {
          id: 'other',
          status: 'loaded',
          bot: { ...BOT, conversationId: 'other' },
        },
      ]);
      activeTabIdSignal.set('tab-bot');
      const store = TestBed.inject(BotTabStateStore);
      const finish = store.beginRollover(BOT.conversationId);
      expect(component.isActiveTabStreaming()).toBe(true);
      activeTabIdSignal.set('other');
      expect(component.isActiveTabStreaming()).toBe(false);
      activeTabIdSignal.set('tab-bot');
      await component.handleStop();
      expect(mockChatStore.abortWithConfirmation).toHaveBeenCalledTimes(1);
      finish();
      expect(component.isActiveTabStreaming()).toBe(false);
    });

    it.each(['working', 'rolling-over'] as const)(
      'shows Stop on a restored %s bot without a stream until the idle push',
      (phase) => {
        mockTabManager.isTabStreaming.mockReturnValue(false);
        tabsSignal.set([{ id: 'tab-bot', status: 'loaded', bot: BOT }]);
        activeTabIdSignal.set('tab-bot');
        const store = TestBed.inject(BotTabStateStore);
        const snapshot = {
          id: BOT.conversationId,
          botId: BOT.botId,
          botName: BOT.botName,
          workspaceRoot: BOT.workspaceRoot,
          currentRevision: 1,
          activeRun: null,
          queued: [],
          activeLink: null,
          rolloverPrompt: null,
          lastRolloverFailure: null,
        };
        store.setFromReply({ ...snapshot, phase }, store.beginRequest());
        expect(component.isActiveTabStreaming()).toBe(true);
        store.set({ ...snapshot, phase: 'idle' });
        expect(component.isActiveTabStreaming()).toBe(false);
      },
    );

    it('shows Stop while a live tree is unsettled even though the spinner set is clear', () => {
      // Exactly the window `MessageDispatchService` queues in: `status` reads
      // `loaded` and `_streamingTabIds` is empty, but the transcript is still
      // rendering a bubble from `streamingState`. Gated on `isTabStreaming`
      // alone the button was hidden here — so every send queued and the only
      // drain outside a root turn-end (Stop) was unreachable.
      mockTabManager.isTabStreaming.mockReturnValue(false);
      tabsSignal.set([
        {
          id: 'tab-x',
          status: 'loaded',
          streamingState: { currentMessageId: 'msg-live' },
        },
      ]);
      activeTabIdSignal.set('tab-x');

      expect(component.isActiveTabStreaming()).toBe(true);
    });

    it('hides Stop once the tree is debris with no currentMessageId', () => {
      // The bounded exit: the dispatcher sends in this state, so offering Stop
      // would be an abort for a turn that is not running.
      mockTabManager.isTabStreaming.mockReturnValue(false);
      tabsSignal.set([
        {
          id: 'tab-x',
          status: 'loaded',
          streamingState: { currentMessageId: null },
        },
      ]);
      activeTabIdSignal.set('tab-x');

      expect(component.isActiveTabStreaming()).toBe(false);
    });

    it('still shows Stop on the spinner set alone', () => {
      mockTabManager.isTabStreaming.mockReturnValue(true);
      tabsSignal.set([{ id: 'tab-x', status: 'loaded', streamingState: null }]);
      activeTabIdSignal.set('tab-x');

      expect(component.isActiveTabStreaming()).toBe(true);
    });

    it('hides Stop for a settled tab', () => {
      mockTabManager.isTabStreaming.mockReturnValue(false);
      tabsSignal.set([{ id: 'tab-x', status: 'loaded', streamingState: null }]);
      activeTabIdSignal.set('tab-x');

      expect(component.isActiveTabStreaming()).toBe(false);
    });

    it('hides Stop when there is no active tab at all', () => {
      activeTabIdSignal.set(null);
      expect(component.isActiveTabStreaming()).toBe(false);
    });
  });

  // ============================================================================
  // AUTO-RESIZE — CSS `field-sizing: content` replaced the JS height writes
  // (each keystroke used to force a full-document layout via scrollHeight)
  // ============================================================================

  describe('handleInput (CSS-sized textarea)', () => {
    it('updates the message signal without touching the textarea style', () => {
      const styleWrites: string[] = [];
      const target = {
        value: 'hello world',
        get style(): Record<string, string> {
          return new Proxy(
            {},
            {
              set: (_obj, prop): boolean => {
                styleWrites.push(String(prop));
                return true;
              },
            },
          );
        },
      };

      component.handleInput({ target } as unknown as Event);

      expect(component.currentMessage()).toBe('hello world');
      expect(styleWrites).toEqual([]);
    });

    it('still updates the message signal on every input event', () => {
      component.handleInput({ target: { value: 'a' } } as unknown as Event);
      expect(component.currentMessage()).toBe('a');
      component.handleInput({ target: { value: 'ab' } } as unknown as Event);
      expect(component.currentMessage()).toBe('ab');
    });
  });

  describe('session folder unavailable inline state', () => {
    it('renders the alert, blocks sends and preserves the draft for retry', async () => {
      const sendOrQueueMessage = jest.fn().mockResolvedValue({ success: true });
      activeTabIdSignal.set('tab-1');
      tabsSignal.set([{ id: 'tab-1', status: 'loaded' }]);

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [ChatInputComponent],
        providers: [
          provideZonelessChangeDetection(),
          {
            provide: ChatStore,
            useValue: {
              ...mockChatStore,
              currentSessionId: signal('sess-1'),
              sendOrQueueMessage,
            },
          },
          { provide: TabManagerService, useValue: mockTabManager },
          { provide: AutopilotStateService, useValue: mockAutopilotState },
          { provide: AppStateManager, useValue: { setCurrentView: jest.fn() } },
          {
            provide: FilePickerService,
            useValue: { ...mockFilePicker, fetchError: signal(null) },
          },
          { provide: CommandDiscoveryFacade, useValue: mockCommandDiscovery },
          { provide: ClaudeRpcService, useValue: mockRpcService },
          {
            provide: VSCodeService,
            useValue: {
              ...mockVSCodeService,
              config: () => ({ workspaceRoot: '/ws' }),
            },
          },
          { provide: VoiceInputService, useValue: mockVoiceInput },
          {
            provide: CommandCenterSendLockService,
            useValue: { state: signal(null), isHeld: () => false },
          },
          {
            provide: AuthStateService,
            useValue: {
              authMethodLabel: signal(null),
              loadAuthStatus: jest.fn(),
            },
          },
          { provide: COMPOSER_TRIGGER_CACHE_ENABLED, useValue: false },
          ComposerCompactStore,
          PeerSessionSendState,
        ],
      })
        .overrideComponent(ChatInputComponent, {
          set: {
            imports: [ComposerTypeToExpandDirective],
            providers: [ComposerAttachmentsService, ComposerInputController],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
          },
        })
        .compileComponents();

      const fixture = TestBed.createComponent(ChatInputComponent);
      const store = TestBed.inject(SessionFolderUnavailableStore);
      store.mark('tab-1', store.key('tab-1'), SESSION_FOLDER_UNAVAILABLE_TEXT);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const alert = root.querySelector('[role="alert"]');
      expect(alert?.textContent).toContain(SESSION_FOLDER_UNAVAILABLE_TEXT);

      const textarea = root.querySelector('textarea') as HTMLTextAreaElement;
      textarea.value = 'Draft while folder missing';
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();

      const sendBtn = root.querySelector<HTMLButtonElement>(
        '[data-testid="chat-send-btn"]',
      );
      expect(sendBtn?.disabled).toBe(true);
      await fixture.componentInstance.handleSend();
      textarea.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      );
      expect(sendOrQueueMessage).not.toHaveBeenCalled();

      const retryBtn = root.querySelector<HTMLButtonElement>(
        '[data-testid="chat-folder-retry-btn"]',
      );
      expect(retryBtn).not.toBeNull();
      retryBtn?.click();
      fixture.detectChanges();

      expect(store.forTab('tab-1')).toBeNull();
      expect(
        root.querySelector('[data-testid="chat-folder-unavailable-notice"]'),
      ).toBeNull();
      expect(sendBtn?.disabled).toBe(false);

      // If a retry hits SESSION_FOLDER_UNAVAILABLE, keep the draft text intact.
      sendOrQueueMessage.mockResolvedValueOnce({
        success: false,
        errorCode: SESSION_FOLDER_UNAVAILABLE_CODE,
        error: SESSION_FOLDER_UNAVAILABLE_TEXT,
        errorAlreadyShown: true,
      });
      await fixture.componentInstance.handleSend();
      expect(sendOrQueueMessage).toHaveBeenCalledTimes(1);
      expect(fixture.componentInstance.currentMessage()).toBe(
        'Draft while folder missing',
      );

      // A send refused while the tab moves to a new chat left no bubble.
      sendOrQueueMessage.mockResolvedValueOnce({
        success: false,
        error: 'A new chat is starting in this tab.',
        keepDraft: true,
      });
      await fixture.componentInstance.handleSend();
      expect(fixture.componentInstance.currentMessage()).toBe(
        'Draft while folder missing',
      );

      fixture.destroy();
    });
  });

  describe('unsent text that a paired browser cannot keep', () => {
    const TOKEN_KEY = 'ptah.remote.deviceToken.v1';

    afterEach(() => window.localStorage.clear());

    it('says so in the composer while the text is too long, and not otherwise', async () => {
      window.localStorage.setItem(TOKEN_KEY, 'test-token');
      window.localStorage.setItem('ptah.remote.pairingId.v1', 'id-1');
      activeTabIdSignal.set('tab-1');
      tabsSignal.set([{ id: 'tab-1', status: 'loaded' }]);

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [ChatInputComponent],
        providers: [
          provideZonelessChangeDetection(),
          { provide: ChatStore, useValue: mockChatStore },
          { provide: TabManagerService, useValue: mockTabManager },
          { provide: AutopilotStateService, useValue: mockAutopilotState },
          { provide: AppStateManager, useValue: { setCurrentView: jest.fn() } },
          {
            provide: FilePickerService,
            useValue: { ...mockFilePicker, fetchError: signal(null) },
          },
          { provide: CommandDiscoveryFacade, useValue: mockCommandDiscovery },
          { provide: ClaudeRpcService, useValue: mockRpcService },
          {
            provide: VSCodeService,
            useValue: {
              ...mockVSCodeService,
              isRemoteClient: true,
              config: () => ({ workspaceRoot: '/ws' }),
            },
          },
          { provide: VoiceInputService, useValue: mockVoiceInput },
          {
            provide: CommandCenterSendLockService,
            useValue: { state: signal(null), isHeld: () => false },
          },
          {
            provide: AuthStateService,
            useValue: {
              authMethodLabel: signal(null),
              loadAuthStatus: jest.fn(),
            },
          },
          { provide: COMPOSER_TRIGGER_CACHE_ENABLED, useValue: false },
          ComposerCompactStore,
          PeerSessionSendState,
        ],
      })
        .overrideComponent(ChatInputComponent, {
          set: {
            imports: [ComposerTypeToExpandDirective],
            providers: [ComposerAttachmentsService, ComposerInputController],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
          },
        })
        .compileComponents();

      const fixture = TestBed.createComponent(ChatInputComponent);
      fixture.detectChanges();
      const root = fixture.nativeElement as HTMLElement;
      const notice = () =>
        root.querySelector('[data-testid="chat-draft-not-kept"]');
      const type = (text: string) => {
        const textarea = root.querySelector('textarea') as HTMLTextAreaElement;
        textarea.value = text;
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
        fixture.detectChanges();
        // A page that is hidden stores at once.
        window.dispatchEvent(new Event('pagehide'));
        fixture.detectChanges();
      };

      type('short');
      expect(notice()).toBeNull();
      type('x'.repeat(REMOTE_DRAFT_MAX_CHARS + 1));
      expect(notice()?.textContent).toContain('not be kept after a reload');
      type('short again');
      expect(notice()).toBeNull();

      fixture.destroy();
    });
  });

  describe('Delegate first per-tab switch', () => {
    it('renders off by default, toggles per-tab state, creates a tab when fresh, and hides on Command Center tabs', async () => {
      tabsSignal.set([]);
      activeTabIdSignal.set(null);
      mockTabManager.createTab.mockClear();
      mockTabManager.setDelegateFirst.mockClear();

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [ChatInputComponent],
        providers: [
          provideZonelessChangeDetection(),
          { provide: ChatStore, useValue: mockChatStore },
          { provide: TabManagerService, useValue: mockTabManager },
          { provide: AutopilotStateService, useValue: mockAutopilotState },
          { provide: AppStateManager, useValue: { setCurrentView: jest.fn() } },
          {
            provide: FilePickerService,
            useValue: { ...mockFilePicker, fetchError: signal(null) },
          },
          { provide: CommandDiscoveryFacade, useValue: mockCommandDiscovery },
          { provide: ClaudeRpcService, useValue: mockRpcService },
          {
            provide: VSCodeService,
            useValue: {
              ...mockVSCodeService,
              config: () => ({ workspaceRoot: '/ws' }),
            },
          },
          { provide: VoiceInputService, useValue: mockVoiceInput },
          {
            provide: CommandCenterSendLockService,
            useValue: { state: signal(null), isHeld: () => false },
          },
          {
            provide: AuthStateService,
            useValue: {
              authMethodLabel: signal(null),
              loadAuthStatus: jest.fn(),
            },
          },
          { provide: COMPOSER_TRIGGER_CACHE_ENABLED, useValue: false },
          ComposerCompactStore,
          PeerSessionSendState,
        ],
      })
        .overrideComponent(ChatInputComponent, {
          set: {
            imports: [ComposerTypeToExpandDirective, PtahToggleDirective],
            providers: [ComposerAttachmentsService, ComposerInputController],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
          },
        })
        .compileComponents();

      const fixture = TestBed.createComponent(ChatInputComponent);
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      const toggle = (): HTMLInputElement | null =>
        root.querySelector<HTMLInputElement>(
          '[data-testid="composer-delegate-first-toggle"]',
        );

      expect(
        root.querySelector('[data-testid="composer-delegate-first-switch"]')
          ?.textContent,
      ).toContain('Delegate first');
      expect(toggle()?.getAttribute('role')).toBe('switch');
      expect(toggle()?.checked).toBe(false);

      const attachments = fixture.debugElement.injector.get(
        ComposerAttachmentsService,
      );
      const image = { data: 'aGk=', mediaType: 'image/png' } as never;
      fixture.componentInstance.restoreContentToInput('typed before the tab', {
        replace: true,
      });
      attachments.restore([], [image]);
      fixture.detectChanges();

      // Toggling on a fresh chat creates a tab and sets delegateFirst = true
      toggle()?.click();
      fixture.detectChanges();
      expect(fixture.componentInstance.liveDraftFor('created-tab-1')).toEqual({
        text: 'typed before the tab',
        files: [],
        images: [image],
      });
      expect(mockTabManager.createTab).toHaveBeenCalledTimes(1);
      expect(mockTabManager.setDelegateFirst).toHaveBeenCalledWith(
        'created-tab-1',
        true,
      );
      expect(toggle()?.checked).toBe(true);

      // Switching to another tab shows that tab's independent switch state (off)
      tabsSignal.update((tabs) => [
        ...tabs,
        { id: 'tab-2', status: 'loaded', delegateFirst: false },
      ]);
      activeTabIdSignal.set('tab-2');
      fixture.detectChanges();
      expect(toggle()?.checked).toBe(false);

      // Switching to a Command Center tab hides the main-chat switch
      tabsSignal.update((tabs) => [
        ...tabs,
        {
          id: 'tab-cc',
          status: 'loaded',
          commandCenterOrigin: { workspaceId: '/ws', createdAt: 1, version: 1 },
        },
      ]);
      activeTabIdSignal.set('tab-cc');
      fixture.detectChanges();
      expect(toggle()).toBeNull();

      // Switching to a child/agent tab hides the switch so it cannot lift child gates
      tabsSignal.update((tabs) => [
        ...tabs,
        {
          id: 'tab-agent',
          status: 'loaded',
          agentOrigin: { parentTabId: 'tab-2', label: 'Child', startedAt: 1 },
        },
        {
          id: 'tab-child',
          status: 'loaded',
          isChildSession: true,
        },
      ]);
      activeTabIdSignal.set('tab-agent');
      fixture.detectChanges();
      expect(toggle()).toBeNull();
      activeTabIdSignal.set('tab-child');
      fixture.detectChanges();
      expect(toggle()).toBeNull();

      // A bot tab hides the switch and hands the approval chip a reason.
      const approvalChip = () =>
        root.querySelector('ptah-autopilot-popover') as HTMLElement & {
          managedReason: string | null;
          managedLabel: string;
        };
      expect(approvalChip().managedReason).toBeNull();
      tabsSignal.update((tabs) => [
        ...tabs,
        { id: 'tab-bot', status: 'loaded', bot: BOT },
      ]);
      activeTabIdSignal.set('tab-bot');
      fixture.detectChanges();
      expect(toggle()).toBeNull();
      expect(approvalChip().managedReason).toBe('Set in the bot editor');
      expect(approvalChip().managedLabel).toBe('Set by bot');
      const names = () => {
        const field = root.querySelector('textarea');
        return [
          field?.placeholder,
          root.querySelector(`label[for="${field?.id}"]`)?.textContent?.trim(),
        ];
      };
      expect(names()).toEqual(['Message Reviewer', 'Message Reviewer']);
      activeTabIdSignal.set('tab-child');
      fixture.detectChanges();
      expect(names()).toEqual([
        'Ask the orchestrator to plan, build or review...',
        'Message the orchestrator',
      ]);
      activeTabIdSignal.set('tab-bot');
      fixture.detectChanges();
      expect(root.querySelector('ptah-composer-attach-menu')).not.toBeNull();

      fixture.destroy();
    });

    it('disables the switch with a Claude-only tooltip for non-SDK providers and states the limit when provider is unknown', async () => {
      const activeProviderId = signal<string | null>(null);
      const selectedAgentId = signal<string | null>(null);
      tabsSignal.set([
        { id: 'tab-unknown', status: 'loaded', claudeSessionId: 'sess-1' },
      ]);
      activeTabIdSignal.set('tab-unknown');
      mockTabManager.setDelegateFirst.mockClear();

      TestBed.resetTestingModule();
      await TestBed.configureTestingModule({
        imports: [ChatInputComponent],
        providers: [
          provideZonelessChangeDetection(),
          { provide: ChatStore, useValue: mockChatStore },
          { provide: TabManagerService, useValue: mockTabManager },
          { provide: AutopilotStateService, useValue: mockAutopilotState },
          { provide: AppStateManager, useValue: { setCurrentView: jest.fn() } },
          {
            provide: FilePickerService,
            useValue: { ...mockFilePicker, fetchError: signal(null) },
          },
          { provide: CommandDiscoveryFacade, useValue: mockCommandDiscovery },
          { provide: ClaudeRpcService, useValue: mockRpcService },
          {
            provide: VSCodeService,
            useValue: {
              ...mockVSCodeService,
              config: () => ({ workspaceRoot: '/ws' }),
            },
          },
          { provide: VoiceInputService, useValue: mockVoiceInput },
          {
            provide: CommandCenterSendLockService,
            useValue: { state: signal(null), isHeld: () => false },
          },
          {
            provide: AuthStateService,
            useValue: {
              authMethodLabel: signal(null),
              activeProviderId,
              loadAuthStatus: jest.fn(),
            },
          },
          {
            provide: PtahCliStateService,
            useValue: { selectedAgentId },
          },
          { provide: COMPOSER_TRIGGER_CACHE_ENABLED, useValue: false },
          ComposerCompactStore,
          PeerSessionSendState,
        ],
      })
        .overrideComponent(ChatInputComponent, {
          set: {
            imports: [ComposerTypeToExpandDirective, PtahToggleDirective],
            providers: [ComposerAttachmentsService, ComposerInputController],
            schemas: [CUSTOM_ELEMENTS_SCHEMA],
          },
        })
        .compileComponents();

      const fixture = TestBed.createComponent(ChatInputComponent);
      fixture.detectChanges();

      const root = fixture.nativeElement as HTMLElement;
      const toggle = (): HTMLInputElement | null =>
        root.querySelector<HTMLInputElement>(
          '[data-testid="composer-delegate-first-toggle"]',
        );
      const label = (): HTMLLabelElement | null =>
        root.querySelector<HTMLLabelElement>(
          '[data-testid="composer-delegate-first-switch"]',
        );

      // Unknown provider on a loaded session: enabled, tooltip states the Claude limit
      expect(toggle()?.disabled).toBe(false);
      expect(label()?.getAttribute('title')).toContain('Claude sessions');

      // Known non-SDK providers (Codex, provider-session, ptah-cli): disabled with Claude-only tooltip
      for (const providerId of [
        'openai-codex',
        'antigravity-cli',
        'ptah-cli',
      ]) {
        tabsSignal.set([
          {
            id: `tab-${providerId}`,
            status: 'loaded',
            claudeSessionId: 'sess-2',
            providerId,
          },
        ]);
        activeTabIdSignal.set(`tab-${providerId}`);
        fixture.detectChanges();
        expect(toggle()?.disabled).toBe(true);
        expect(label()?.getAttribute('title')).toContain('Claude sessions');
      }

      // Known Claude SDK provider: enabled
      tabsSignal.set([
        {
          id: 'tab-claude',
          status: 'loaded',
          claudeSessionId: 'sess-3',
          providerId: 'claude-cli',
        },
      ]);
      activeTabIdSignal.set('tab-claude');
      fixture.detectChanges();
      expect(toggle()?.disabled).toBe(false);

      // Fresh draft inherits activeProviderId when known
      tabsSignal.set([]);
      activeTabIdSignal.set(null);
      activeProviderId.set('openai-codex');
      fixture.detectChanges();
      expect(toggle()?.disabled).toBe(true);

      // Fresh draft with Ptah CLI agent selected is disabled before first send
      activeProviderId.set('anthropic');
      selectedAgentId.set('cli-1');
      fixture.detectChanges();
      expect(toggle()?.disabled).toBe(true);

      // After first send, tab carries claudeSessionId + providerId so non-SDK stays disabled
      selectedAgentId.set(null);
      tabsSignal.set([
        {
          id: 'tab-first-send-pi',
          status: 'streaming',
          claudeSessionId: 'sess-pi-1',
          providerId: 'ptah-pi',
        },
      ]);
      activeTabIdSignal.set('tab-first-send-pi');
      fixture.detectChanges();
      expect(toggle()?.disabled).toBe(true);

      fixture.destroy();
    });
  });
});
