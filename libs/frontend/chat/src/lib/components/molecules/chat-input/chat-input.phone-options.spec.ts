import {
  CUSTOM_ELEMENTS_SCHEMA,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';

jest.mock('ngx-markdown', () => ({
  MarkdownModule: class MarkdownModule {},
  MarkdownComponent: class MarkdownComponent {},
  provideMarkdown: () => [],
  MARKED_OPTIONS: 'MARKED_OPTIONS',
  CLIPBOARD_OPTIONS: 'CLIPBOARD_OPTIONS',
  MARKED_EXTENSIONS: 'MARKED_EXTENSIONS',
  MERMAID_OPTIONS: 'MERMAID_OPTIONS',
  SANITIZE: 'SANITIZE',
}));

import { ComponentFixture, TestBed } from '@angular/core/testing';
import {
  AppStateManager,
  AuthStateService,
  AutopilotStateService,
  ClaudeRpcService,
  CommandDiscoveryFacade,
  PhoneWidthService,
  VSCodeService,
} from '@ptah-extension/core';
import { rpcSuccess } from '@ptah-extension/core/testing';
import {
  CommandCenterSendLockService,
  SessionMcpStatusRegistry,
  TabManagerService,
} from '@ptah-extension/chat-state';
import type { SessionMcpServerEntry } from '@ptah-extension/shared';
import { ChatInputComponent } from './chat-input.component';
import { ChatStore } from '../../../services/chat.store';
import { ComposerDraftStore } from '../../../services/composer-draft.store';
import { ComposerCompactStore } from '../../../services/composer-compact.store';
import { PeerSessionSendState } from '../peer-session-send/peer-session-send-state';
import { ComposerAttachmentsService } from '../../../services/composer-attachments.service';
import { COMPOSER_TRIGGER_CACHE_ENABLED } from '../../../services/composer-trigger-scheduler';
import { FilePickerService } from '../../../services/file-picker.service';
import { ComposerInputController } from '../../../services/composer-input.controller';
import { ComposerActivityDirective } from '../../../directives/composer-activity.directive';
import { ComposerCompactBarComponent } from '@ptah-extension/chat-ui';
import { PtahIconButtonDirective } from '@ptah-extension/ui';
import { ComposerTypeToExpandDirective } from './composer-type-to-expand.directive';
import { UnifiedSuggestionsDropdownComponent } from '../../file-suggestions/unified-suggestions-dropdown.component';
import { ComposerAttachMenuComponent } from '../composer-controls/composer-attach-menu.component';

describe('ChatInputComponent phone options tray', () => {
  let fixture: ComponentFixture<ChatInputComponent>;
  const phone = signal(true);
  const heldTabId = signal<string | null>(null);
  const activeTabId = signal<string | null>('tab-1');
  const tabs = signal([{ id: 'tab-1', status: 'loaded' }]);
  const draft = new Map<
    string,
    { text: string; files: never[]; images: never[] }
  >();
  const lockStub = {
    state: heldTabId,
    isHeld: (tabId: string) => heldTabId() === tabId,
  };
  const chatStoreStub = {
    activeTab: signal(null),
    isStreaming: signal(false),
    currentSessionId: signal(null),
    queueRestoreContent: signal(null),
    clearQueueRestoreSignal: jest.fn(),
    sendOrQueueMessage: jest.fn().mockResolvedValue({ success: true }),
    abortWithConfirmation: jest.fn().mockResolvedValue(true),
    isCompactingForTab: jest.fn(() => false),
  };
  const tabManagerStub = {
    tabs,
    activeTabId,
    activeTabQueuedContent: signal(null),
    isTabStreaming: jest.fn(() => false),
    onTabClosed: jest.fn(() => () => undefined),
    findTabByIdAcrossWorkspaces: jest.fn((id: string) => {
      const tab = tabs().find((candidate) => candidate.id === id);
      return tab ? { tab, workspacePath: '/ws' } : null;
    }),
  };
  const filePickerStub = {
    searchFiles: jest.fn(() => []),
    ensureFilesLoaded: jest.fn().mockResolvedValue(undefined),
    workspaceFiles: signal([]),
    searchFilesRemote: jest.fn(),
    clearRemoteResults: jest.fn(),
    remoteResults: signal([]),
    fetchError: signal(null),
  };
  const appStateStub = { setCurrentView: jest.fn() };
  /** Read when the composer is created. */
  const vscodeStub = {
    isElectron: false,
    config: () => ({ workspaceRoot: '' }),
  };

  function root(): HTMLElement {
    return fixture.nativeElement as HTMLElement;
  }

  function button(testId: string): HTMLButtonElement {
    const found = root().querySelector<HTMLButtonElement>(
      `[data-testid="${testId}"]`,
    );
    if (!found) throw new Error(`Missing button: ${testId}`);
    return found;
  }

  function textarea(): HTMLTextAreaElement {
    const found = root().querySelector('textarea');
    if (!found) throw new Error('Missing composer textarea');
    return found;
  }

  beforeEach(async () => {
    phone.set(true);
    heldTabId.set(null);
    activeTabId.set('tab-1');
    tabs.set([{ id: 'tab-1', status: 'loaded' }]);
    draft.clear();
    chatStoreStub.sendOrQueueMessage.mockClear();
    chatStoreStub.abortWithConfirmation.mockClear();
    appStateStub.setCurrentView.mockClear();
    await TestBed.configureTestingModule({
      imports: [ChatInputComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: PhoneWidthService, useValue: { isPhone: phone } },
        { provide: ChatStore, useValue: chatStoreStub },
        { provide: TabManagerService, useValue: tabManagerStub },
        { provide: CommandCenterSendLockService, useValue: lockStub },
        {
          provide: AutopilotStateService,
          useValue: {
            enabled: signal(false),
            agentPlanMode: signal(false),
            permissionLevel: signal('default'),
            statusText: signal(''),
          },
        },
        { provide: FilePickerService, useValue: filePickerStub },
        {
          provide: CommandDiscoveryFacade,
          useValue: {
            searchCommands: jest.fn(() => []),
            fetchCommands: jest.fn().mockResolvedValue(undefined),
            clearCache: jest.fn(),
          },
        },
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn(async (method: string) => {
              if (method === 'config:models-list') {
                return rpcSuccess({ models: [] });
              }
              if (method === 'config:pricing-get') {
                return rpcSuccess({ pricing: {}, hydrated: false });
              }
              return { isSuccess: () => false, data: null };
            }),
          },
        },
        {
          provide: VSCodeService,
          useValue: vscodeStub,
        },
        {
          provide: AuthStateService,
          useValue: {
            authMethodLabel: signal(null),
            loadAuthStatus: jest.fn().mockResolvedValue(undefined),
          },
        },
        { provide: AppStateManager, useValue: appStateStub },
        {
          provide: ComposerDraftStore,
          useValue: {
            get: (id: string) => draft.get(id),
            save: (
              id: string,
              value: { text: string; files: never[]; images: never[] },
            ) => draft.set(id, value),
            clear: (id: string) => draft.delete(id),
            registerLiveComposer: () => () => undefined,
          },
        },
        { provide: COMPOSER_TRIGGER_CACHE_ENABLED, useValue: false },
        // Component-level in production; the override below clears those.
        ComposerCompactStore,
        PeerSessionSendState,
      ],
    })
      .overrideComponent(ChatInputComponent, {
        set: {
          imports: [
            ComposerActivityDirective,
            ComposerCompactBarComponent,
            ComposerTypeToExpandDirective,
            UnifiedSuggestionsDropdownComponent,
            // The attach menu renders for real; the other toolbar controls
            // stay unknown elements under the custom-elements schema.
            ComposerAttachMenuComponent,
            PtahIconButtonDirective,
          ],
          providers: [ComposerAttachmentsService, ComposerInputController],
          schemas: [CUSTOM_ELEMENTS_SCHEMA],
        },
      })
      .compileComponents();
    fixture = TestBed.createComponent(ChatInputComponent);
    fixture.detectChanges();
  });

  afterEach(() => fixture.destroy());

  function toolbar(): HTMLElement {
    return root().querySelector('.ptah-composer-toolbar')!;
  }

  function optionsToggle(): HTMLButtonElement | null {
    return root().querySelector('[data-testid="composer-options-toggle"]');
  }

  it('keeps the wide toolbar and the top strip when the viewport is not a phone', async () => {
    phone.set(false);
    fixture.detectChanges();
    await fixture.whenStable();
    expect(optionsToggle()).toBeNull();
    expect(root().querySelector('.ptah-composer-extras')).toBeNull();
    expect(toolbar().hasAttribute('data-phone')).toBe(false);
  });

  it('folds the secondary controls into a closed tray on a phone', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    expect(
      root().querySelector('[data-testid="composer-top-strip"]'),
    ).toBeNull();
    expect(toolbar().hasAttribute('data-phone')).toBe(true);
    expect(toolbar().hasAttribute('data-options-open')).toBe(false);
    expect(optionsToggle()?.getAttribute('aria-expanded')).toBe('false');
    expect(
      optionsToggle()?.getAttribute('aria-label') ??
        optionsToggle()?.textContent,
    ).toBeTruthy();
  });

  it('opens and closes the tray from the options button', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    optionsToggle()!.click();
    fixture.detectChanges();
    expect(toolbar().hasAttribute('data-options-open')).toBe(true);
    expect(optionsToggle()?.getAttribute('aria-expanded')).toBe('true');

    optionsToggle()!.click();
    fixture.detectChanges();
    expect(toolbar().hasAttribute('data-options-open')).toBe(false);
  });

  it('keeps Send on the first row, outside the tray', async () => {
    fixture.detectChanges();
    await fixture.whenStable();
    const send = button('chat-send-btn');
    expect(send.classList.contains('ptah-composer-action')).toBe(true);
    expect(send.closest('.ptah-composer-extras')).toBeNull();
    expect(send.closest('.ptah-composer-toolbar-start')).toBeNull();
    expect(send.closest('.ptah-composer-model-group')).toBeNull();
  });

  it('closes an open peer dialog when the tray closes', async () => {
    const peer = TestBed.inject(PeerSessionSendState);
    fixture.detectChanges();
    await fixture.whenStable();
    optionsToggle()!.click();
    fixture.detectChanges();
    peer.isOpen.set(true);

    optionsToggle()!.click();
    fixture.detectChanges();
    expect(peer.isOpen()).toBe(false);
  });

  describe('MCP attention mark', () => {
    const mark = (): HTMLElement | null =>
      root().querySelector('[data-testid="composer-options-attention"]');

    function recordServers(status: SessionMcpServerEntry['status']): void {
      TestBed.inject(SessionMcpStatusRegistry).record('tab-1', {
        servers: [{ name: 'docs', status }],
        notices: [],
      });
    }

    it('marks the closed options button and names the problem when a server needs action', async () => {
      recordServers('failed');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(mark()).not.toBeNull();
      expect(optionsToggle()?.getAttribute('aria-label')).toBe(
        'More options, MCP needs attention',
      );
    });

    it('shows no mark when every server is connected', async () => {
      recordServers('connected');
      fixture.detectChanges();
      await fixture.whenStable();
      expect(mark()).toBeNull();
      expect(optionsToggle()?.getAttribute('aria-label')).toBe('More options');
    });

    it('drops the mark once the tray is open and shows the chip', async () => {
      recordServers('failed');
      fixture.detectChanges();
      await fixture.whenStable();
      optionsToggle()!.click();
      fixture.detectChanges();
      expect(mark()).toBeNull();
      expect(optionsToggle()?.getAttribute('aria-label')).toBe('More options');
    });
  });

  describe('after a send', () => {
    async function settle(): Promise<void> {
      fixture.detectChanges();
      await fixture.whenStable();
    }

    async function typeAndSend(): Promise<void> {
      const field = textarea();
      field.value = 'hello';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      button('chat-send-btn').click();
      await settle();
      fixture.detectChanges();
    }

    it('closes the open tray and its peer dialog after a successful send', async () => {
      const peer = TestBed.inject(PeerSessionSendState);
      await settle();
      optionsToggle()!.click();
      fixture.detectChanges();
      peer.isOpen.set(true);
      expect(toolbar().hasAttribute('data-options-open')).toBe(true);

      await typeAndSend();

      expect(chatStoreStub.sendOrQueueMessage).toHaveBeenCalled();
      expect(toolbar().hasAttribute('data-options-open')).toBe(false);
      expect(peer.isOpen()).toBe(false);
    });

    async function openTrayWithText(): Promise<void> {
      await settle();
      optionsToggle()!.click();
      fixture.detectChanges();
      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
    }

    it('keeps the tray open when the outcome keeps the draft', async () => {
      chatStoreStub.sendOrQueueMessage.mockResolvedValueOnce({
        success: false,
        keepDraft: true,
      });
      await openTrayWithText();
      await typeAndSend();
      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
    });

    it('keeps the tray open when the send reports success: false', async () => {
      chatStoreStub.sendOrQueueMessage.mockResolvedValueOnce({
        success: false,
      });
      await openTrayWithText();
      await typeAndSend();
      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
    });

    it('keeps the tray open when the send rejects', async () => {
      const logged = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      chatStoreStub.sendOrQueueMessage.mockRejectedValueOnce(
        new Error('offline'),
      );
      await openTrayWithText();
      await typeAndSend();
      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
      logged.mockRestore();
    });

    /** A send that stays pending until `finish` runs. */
    function pendingSend(): { finish: () => Promise<void> } {
      let resolveSend: (outcome: { success: boolean }) => void = () =>
        undefined;
      chatStoreStub.sendOrQueueMessage.mockReturnValueOnce(
        new Promise((resolve) => {
          resolveSend = resolve;
        }),
      );
      const field = textarea();
      field.value = 'hello';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      fixture.detectChanges();
      button('chat-send-btn').click();
      return {
        finish: async () => {
          resolveSend({ success: true });
          await settle();
          fixture.detectChanges();
        },
      };
    }

    it('keeps the tray and the dialog the user opened while the send was pending', async () => {
      const peer = TestBed.inject(PeerSessionSendState);
      await settle();
      const send = pendingSend();
      // The tray was closed when the send started; the user opens it, then Peer.
      optionsToggle()!.click();
      peer.isOpen.set(true);
      fixture.detectChanges();

      await send.finish();

      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
      expect(peer.isOpen()).toBe(true);
    });

    it('keeps the tray open when the user opens the peer dialog during an open-tray send', async () => {
      const peer = TestBed.inject(PeerSessionSendState);
      await openTrayWithText();
      const send = pendingSend();
      peer.isOpen.set(true);
      fixture.detectChanges();

      await send.finish();

      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
      expect(peer.isOpen()).toBe(true);
    });

    it('leaves the tray open when the active tab changed during the send', async () => {
      await openTrayWithText();
      const send = pendingSend();
      activeTabId.set('tab-2');
      fixture.detectChanges();

      await send.finish();

      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
    });

    it('leaves the peer dialog alone when the viewport is not a phone', async () => {
      phone.set(false);
      const peer = TestBed.inject(PeerSessionSendState);
      await settle();
      peer.isOpen.set(true);

      await typeAndSend();

      expect(chatStoreStub.sendOrQueueMessage).toHaveBeenCalled();
      expect(peer.isOpen()).toBe(true);
    });
  });
});
