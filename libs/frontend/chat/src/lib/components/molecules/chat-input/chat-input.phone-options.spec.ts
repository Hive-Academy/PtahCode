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
  LayoutBreakpointService,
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
import { McpStatusChipComponent } from '../mcp-status-chip.component';

describe('ChatInputComponent phone options tray', () => {
  let fixture: ComponentFixture<ChatInputComponent>;
  const phone = signal(true);
  /** The compact layout (below 640 px); on for a phone and for 480 to 639 px. */
  const compact = signal(true);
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
    compact.set(true);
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
        { provide: LayoutBreakpointService, useValue: { isCompact: compact } },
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
            restoreFor: (id: string) => draft.get(id),
            revisionOf: () => 0,
            notKept: () => new Set<string>(),
            beginSend: () => undefined,
            endSend: () => undefined,
            settleSend: (id: string) => draft.delete(id),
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
            // The attach menu and the MCP chip render for real; the other
            // toolbar controls stay unknown elements under the custom-elements
            // schema.
            ComposerAttachMenuComponent,
            McpStatusChipComponent,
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

  function recordServers(status: SessionMcpServerEntry['status']): void {
    TestBed.inject(SessionMcpStatusRegistry).record('tab-1', {
      servers: [{ name: 'docs', status }],
      notices: [],
    });
  }

  /** The MCP chip buttons that are mounted anywhere in the composer. */
  function chips(): HTMLElement[] {
    return Array.from(root().querySelectorAll('ptah-mcp-status-chip button'));
  }

  async function settleLayout(): Promise<void> {
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  }

  describe('around the 480 px line', () => {
    const strip = (): HTMLElement | null =>
      root().querySelector('[data-testid="composer-top-strip"]');
    const statusLine = (): HTMLElement | null =>
      root().querySelector('.ptah-composer-status-line');

    it('keeps the top strip, and no tray, from 480 to 639 px', async () => {
      phone.set(false);
      recordServers('connected');
      await settleLayout();
      expect(optionsToggle()).toBeNull();
      expect(root().querySelector('.ptah-composer-extras')).toBeNull();
      expect(toolbar().hasAttribute('data-phone')).toBe(false);
      expect(statusLine()).toBeNull();
      expect(strip()).not.toBeNull();
      expect(chips()).toHaveLength(1);
      expect(chips()[0].closest('[data-testid="composer-top-strip"]')).toBe(
        strip(),
      );
    });

    it('keeps the status line under the card from 640 px up', async () => {
      phone.set(false);
      compact.set(false);
      recordServers('connected');
      await settleLayout();
      expect(optionsToggle()).toBeNull();
      // The strip keeps its hints; the chip is not in it.
      expect(strip()?.querySelector('ptah-mcp-status-chip') ?? null).toBeNull();
      expect(chips()).toHaveLength(1);
      expect(chips()[0].closest('.ptah-composer-status-line')).toBe(
        statusLine(),
      );
    });

    it('puts the one MCP chip in the tray on a phone, with no strip and no status line', async () => {
      recordServers('connected');
      await settleLayout();
      expect(strip()).toBeNull();
      expect(statusLine()).toBeNull();
      expect(chips()).toHaveLength(1);
      expect(chips()[0].closest('.ptah-composer-extras-status')).not.toBeNull();
      expect(chips()[0].closest('.ptah-composer-extras')).not.toBeNull();
    });
  });

  describe('tray structure', () => {
    it('follows the reading order in the DOM, so Tab does too', async () => {
      await settleLayout();
      const follows = (earlier: Element, later: Element): boolean =>
        Boolean(
          earlier.compareDocumentPosition(later) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
      const toggle = optionsToggle()!;
      const start = root().querySelector('.ptah-composer-toolbar-start')!;
      const extras = root().querySelector('.ptah-composer-extras')!;
      const model = root().querySelector('.ptah-composer-model-group')!;
      const send = button('chat-send-btn');
      expect(follows(toggle, start)).toBe(true);
      expect(follows(start, extras)).toBe(true);
      expect(follows(extras, model)).toBe(true);
      expect(follows(model, send)).toBe(true);
    });

    it('names the tray groups the options button controls', async () => {
      await settleLayout();
      const ids = optionsToggle()!.getAttribute('aria-controls')!.split(' ');
      expect(ids).toHaveLength(3);
      for (const id of ids) {
        expect(root().querySelector(`[id="${id}"]`)).not.toBeNull();
      }
    });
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
      // The chip that carries the problem is in the open tray.
      expect(chips()).toHaveLength(1);
      expect(chips()[0].closest('.ptah-composer-extras')).not.toBeNull();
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

    it('does not close the peer dialog after the viewport widened past a phone', async () => {
      const peer = TestBed.inject(PeerSessionSendState);
      await openTrayWithText();
      phone.set(false);
      await settle();
      peer.isOpen.set(true);

      await typeAndSend();

      expect(chatStoreStub.sendOrQueueMessage).toHaveBeenCalled();
      expect(peer.isOpen()).toBe(true);
    });

    it('keeps a tray the user closed and reopened while the send was pending', async () => {
      await openTrayWithText();
      const send = pendingSend();
      optionsToggle()!.click();
      fixture.detectChanges();
      optionsToggle()!.click();
      fixture.detectChanges();
      expect(toolbar().hasAttribute('data-options-open')).toBe(true);

      await send.finish();

      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
    });

    it('keeps the tray open while a tray menu is open at the result', async () => {
      await openTrayWithText();
      const send = pendingSend();
      button('chat-attach-btn').click();
      fixture.detectChanges();
      expect(button('chat-attach-btn').getAttribute('aria-expanded')).toBe(
        'true',
      );

      await send.finish();

      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
    });

    it('keeps the tray open while a tray control has focus at the result', async () => {
      await openTrayWithText();
      const send = pendingSend();
      button('chat-attach-btn').focus();
      expect(document.activeElement).toBe(button('chat-attach-btn'));

      await send.finish();

      expect(toolbar().hasAttribute('data-options-open')).toBe(true);
    });
  });

  describe('across the 480 px line', () => {
    async function settle(): Promise<void> {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    }

    const tray = (): boolean => toolbar().hasAttribute('data-options-open');

    it('opens the tray around a tray control that has focus when the viewport narrows', async () => {
      phone.set(false);
      await settle();
      button('chat-attach-btn').focus();

      phone.set(true);
      await settle();

      expect(tray()).toBe(true);
      expect(document.activeElement).toBe(button('chat-attach-btn'));
    });

    it('opens the tray around an open menu when the viewport narrows', async () => {
      phone.set(false);
      await settle();
      button('chat-attach-btn').click();
      await settle();
      expect(button('chat-attach-btn').getAttribute('aria-expanded')).toBe(
        'true',
      );

      phone.set(true);
      await settle();

      expect(tray()).toBe(true);
    });

    it('leaves the tray closed when nothing in it is in use at the narrowing', async () => {
      phone.set(false);
      await settle();
      textarea().focus();

      phone.set(true);
      await settle();

      expect(tray()).toBe(false);
    });

    it('moves focus from the options button to the textarea when the viewport widens', async () => {
      await settle();
      optionsToggle()!.focus();
      expect(document.activeElement).toBe(optionsToggle());

      phone.set(false);
      await settle();

      expect(optionsToggle()).toBeNull();
      expect(document.activeElement).toBe(textarea());
    });

    it('starts the next phone stretch with a closed tray', async () => {
      await settle();
      optionsToggle()!.click();
      fixture.detectChanges();
      expect(tray()).toBe(true);

      phone.set(false);
      await settle();
      phone.set(true);
      await settle();

      expect(tray()).toBe(false);
    });

    it('moves focus to the textarea when the MCP chip in the tray is redrawn as the viewport widens', async () => {
      recordServers('connected');
      await settle();
      optionsToggle()!.click();
      await settle();
      chips()[0].focus();
      expect(document.activeElement).toBe(chips()[0]);

      phone.set(false);
      await settle();

      expect(document.activeElement).toBe(textarea());
    });

    it('moves focus to the options button when the MCP chip in the top strip is redrawn as the viewport narrows', async () => {
      phone.set(false);
      recordServers('connected');
      await settle();
      chips()[0].focus();
      expect(document.activeElement).toBe(chips()[0]);

      phone.set(true);
      await settle();

      expect(tray()).toBe(false);
      expect(document.activeElement).toBe(optionsToggle());
    });

    it('moves focus to the options button when the tray closes around a focused control', async () => {
      await settle();
      optionsToggle()!.click();
      fixture.detectChanges();
      button('chat-attach-btn').focus();

      optionsToggle()!.click();
      await settle();

      expect(tray()).toBe(false);
      expect(document.activeElement).toBe(optionsToggle());
    });
  });
});
