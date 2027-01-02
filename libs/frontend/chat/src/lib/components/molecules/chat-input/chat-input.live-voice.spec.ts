import {
  ApplicationRef,
  type ComponentRef,
  createComponent,
  createEnvironmentInjector,
  CUSTOM_ELEMENTS_SCHEMA,
  EnvironmentInjector,
  provideZonelessChangeDetection,
  signal,
} from '@angular/core';
import { type ComponentFixture, TestBed } from '@angular/core/testing';

jest.mock('ngx-markdown', () => ({
  MarkdownModule: class MarkdownModule {},
  MarkdownComponent: class MarkdownComponent {},
  provideMarkdown: () => [],
}));

import {
  AppStateManager,
  AuthStateService,
  AutopilotStateService,
  ClaudeRpcService,
  CommandDiscoveryFacade,
  LayoutBreakpointService,
  PeerSessionFacade,
  PhoneWidthService,
  SURFACE_ACTIVE,
  VSCodeService,
} from '@ptah-extension/core';
import {
  CommandCenterSendLockService,
  SessionMcpStatusRegistry,
  TabManagerService,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import { ComposerCompactBarComponent } from '@ptah-extension/chat-ui';
import { PcmCapture, VoiceOrbComponent } from '@ptah-extension/live-voice';
import { PtahIconButtonDirective } from '@ptah-extension/ui';
import { ComposerActivityDirective } from '../../../directives/composer-activity.directive';
import { ChatVoiceRegistry } from '../../../services/chat-voice/chat-voice-registry.service';
import {
  speakClip,
  speakThenPause,
  stubVoiceDevices,
  voiceRpc,
  voiceTabs,
} from '../../../services/chat-voice/testing/chat-voice.testing';
import { ChatStore } from '../../../services/chat.store';
import { SESSION_FOLDER_UNAVAILABLE_CODE } from '../../../services/message-sender.service';
import { ComposerAttachmentsService } from '../../../services/composer-attachments.service';
import { ComposerCompactStore } from '../../../services/composer-compact.store';
import { McpStatusChipComponent } from '../mcp-status-chip.component';
import { PeerSessionSendComponent } from '../peer-session-send/peer-session-send.component';
import { PeerSessionSendState } from '../peer-session-send/peer-session-send-state';
import { ComposerDraftStore } from '../../../services/composer-draft.store';
import {
  REMOTE_DEVICE_TOKEN_STORAGE_KEY,
  REMOTE_DRAFT_DEBOUNCE_MS,
  REMOTE_DRAFTS_KEY_PREFIX,
  RemoteDraftStorage,
} from '../../../services/remote-draft-storage';
import { ComposerRestoreService } from '../../../services/composer-restore.service';
import { ComposerInputController } from '../../../services/composer-input.controller';
import { FilePickerService } from '../../../services/file-picker.service';
import { SESSION_CONTEXT } from '../../../tokens/session-context.token';
import { AudioLines, Mic } from 'lucide-angular';
import { ChatInputComponent } from './chat-input.component';
import { ChatVoiceStageComponent } from './chat-voice-stage.component';
import { ComposerTypeToExpandDirective } from './composer-type-to-expand.directive';

describe('ChatInputComponent live voice', () => {
  const activeTabId = signal<string | null>('a');
  const held = signal<string | null>(null);
  const pageActive = signal(true);
  let tabs: ReturnType<typeof voiceTabs>;
  const setDelegateFirst = jest.fn((tabId: string, enabled: boolean) => {
    tabs.tabs.update((items) =>
      items.map((tab) =>
        tab.id === tabId ? { ...tab, delegateFirst: enabled } : tab,
      ),
    );
  });
  let rpc: ReturnType<typeof voiceRpc>;
  let devices: ReturnType<typeof stubVoiceDevices>;
  let fixture: ComponentFixture<ChatInputComponent>;
  const micMode = signal<'tap' | 'ptt' | 'hands-free'>('tap');
  /** Viewport below 480 px; off unless a spec turns it on. */
  const phone = signal(false);
  const appState = {
    setCurrentView: jest.fn(),
    chatMicMode: micMode.asReadonly(),
    setChatMicMode: jest.fn((mode: 'tap' | 'ptt' | 'hands-free') => {
      micMode.set(mode);
      return true;
    }),
    commandCenterHandsFreePreset: signal('normal'),
  };
  const vscode = {
    isElectron: true,
    isRemoteClient: false,
    config: () => ({ workspaceRoot: '' }),
  };
  const chat = {
    activeTab: signal(null),
    currentSessionId: signal(null),
    queueRestoreContent: signal(null),
    permissionRequests: signal([]),
    questionRequests: signal<object[]>([]),
    handleQuestionResponse: jest.fn(),
    sendOrQueueMessage: jest.fn(),
    abortWithConfirmation: jest.fn(),
    isCompactingForTab: () => false,
  };

  /** Peer facade for the specs that render the real peer-send control. */
  const peerFacade = {
    sessions: signal([]),
    isSending: signal(false),
    refreshSessions: jest.fn().mockResolvedValue(undefined),
    send: jest.fn(),
  };

  /**
   * `realPeer` renders the real PeerSessionSendComponent and keeps the
   * component's own provider list (the production PeerSessionSendState).
   */
  function configure(options: { realPeer?: boolean } = {}): void {
    TestBed.configureTestingModule({
      imports: [ChatInputComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: SURFACE_ACTIVE, useValue: pageActive },
        { provide: ChatStore, useValue: chat },
        {
          provide: TabManagerService,
          useValue: {
            ...tabs,
            activeTabId,
            setDelegateFirst,
            activeTabQueuedContent: signal(null),
          },
        },
        {
          provide: CommandCenterSendLockService,
          useValue: { state: held, isHeld: (id: string) => held() === id },
        },
        {
          provide: AutopilotStateService,
          useValue: {
            enabled: signal(false),
            agentPlanMode: signal(false),
            permissionLevel: signal('default'),
          },
        },
        {
          provide: FilePickerService,
          useValue: {
            fetchError: signal(null),
            workspaceFiles: signal([]),
            clearRemoteResults: jest.fn(),
          },
        },
        {
          provide: CommandDiscoveryFacade,
          useValue: { clearCache: jest.fn(), searchCommands: () => [] },
        },
        { provide: ClaudeRpcService, useValue: rpc },
        { provide: VSCodeService, useValue: vscode },
        {
          provide: AuthStateService,
          useValue: {
            authMethodLabel: signal(null),
            loadAuthStatus: async () => undefined,
          },
        },
        { provide: AppStateManager, useValue: appState },
        { provide: PeerSessionFacade, useValue: peerFacade },
        { provide: PhoneWidthService, useValue: { isPhone: phone } },
      ],
    }).overrideComponent(ChatInputComponent, {
      set: {
        imports: [
          ...(options.realPeer
            ? [PeerSessionSendComponent, McpStatusChipComponent]
            : []),
          ComposerActivityDirective,
          ComposerTypeToExpandDirective,
          PtahIconButtonDirective,
          ChatVoiceStageComponent,
          ComposerCompactBarComponent,
          VoiceOrbComponent,
        ],
        ...(options.realPeer
          ? {}
          : {
              providers: [
                ComposerCompactStore,
                PeerSessionSendState,
                ComposerAttachmentsService,
                ComposerInputController,
              ],
            }),
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
  }

  beforeEach(() => {
    activeTabId.set('a');
    held.set(null);
    pageActive.set(true);
    vscode.isElectron = true;
    vscode.isRemoteClient = false;
    micMode.set('tap');
    phone.set(false);
    appState.setCurrentView.mockClear();
    appState.setChatMicMode.mockClear();
    chat.handleQuestionResponse.mockClear();
    chat.sendOrQueueMessage.mockReset().mockResolvedValue({ success: true });
    devices = stubVoiceDevices();
    rpc = voiceRpc();
    tabs = voiceTabs([
      { id: 'a', status: 'loaded' },
      { id: 'b', status: 'loaded' },
    ]);
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
  });

  async function create(): Promise<void> {
    fixture = TestBed.createComponent(ChatInputComponent);
    await settle();
  }

  async function settle(): Promise<void> {
    for (let i = 0; i < 4; i++) {
      TestBed.tick();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      await fixture.whenStable();
    }
  }

  const query = <T extends HTMLElement>(selector: string) =>
    (fixture.nativeElement as HTMLElement).querySelector<T>(selector);
  const byId = <T extends HTMLElement>(id: string) =>
    query<T>(`[data-testid="${id}"]`);
  const field = () => query<HTMLTextAreaElement>('textarea')!;

  function type(text: string): void {
    field().value = text;
    field().dispatchEvent(new Event('input'));
  }

  async function toggle(): Promise<void> {
    byId('chat-live-voice-toggle')?.click();
    await settle();
  }

  function session(tabId = 'a') {
    const active = TestBed.inject(ChatVoiceRegistry).sessionFor(tabId);
    if (!active) throw new Error(`no voice session in ${tabId}`);
    return active;
  }

  it('shows no toggle outside Electron', async () => {
    vscode.isElectron = false;
    configure();
    await create();
    expect(byId('chat-live-voice-toggle')).toBeNull();
  });

  it('marks the phone toolbar while voice is on, so its off switch stays on the first row', async () => {
    configure();
    phone.set(true);
    await create();
    const bar = () => query('.ptah-composer-toolbar');
    expect(bar()?.hasAttribute('data-voice-on')).toBe(false);

    await toggle();
    expect(bar()?.hasAttribute('data-voice-on')).toBe(true);
    // The switch is the same control, in the tray's wrapper that the CSS
    // dissolves; it is not in the start or model group.
    const off = byId('chat-live-voice-toggle');
    expect(off?.closest('.ptah-composer-extras')).not.toBeNull();
    expect(off?.closest('.ptah-composer-toolbar-start')).toBeNull();
    expect(off?.closest('.ptah-composer-model-group')).toBeNull();
    // A user can see that voice is on: the icon is the audio-lines icon (not
    // a mic), the state colour is set, the button is pressed and its label
    // offers the off switch.
    const icon = () =>
      (
        fixture.componentInstance as unknown as {
          voiceToggleIcon(): unknown;
        }
      ).voiceToggleIcon();
    expect(icon()).toBe(AudioLines);
    expect(off?.getAttribute('aria-pressed')).toBe('true');
    expect(off?.style.color).toContain('--ptah-state-you');
    expect(off?.getAttribute('aria-label')).toBe('Turn off live voice');

    await toggle();
    expect(bar()?.hasAttribute('data-voice-on')).toBe(false);
    expect(icon()).toBe(Mic);
    expect(byId('chat-live-voice-toggle')?.getAttribute('aria-pressed')).toBe(
      'false',
    );
  });

  it('moves focus to the options button when the phone mic is used to turn voice off with the tray closed', async () => {
    configure();
    phone.set(true);
    await create();
    await toggle();
    const mic = byId<HTMLButtonElement>('chat-live-voice-toggle')!;
    mic.focus();
    expect(document.activeElement).toBe(mic);

    await toggle();

    expect(query('.ptah-composer-toolbar')?.hasAttribute('data-voice-on')).toBe(
      false,
    );
    expect(document.activeElement).toBe(byId('composer-options-toggle'));
  });

  it('keeps focus on the mic when it turns voice off with the tray open', async () => {
    configure();
    phone.set(true);
    await create();
    byId('composer-options-toggle')?.click();
    await settle();
    await toggle();
    const mic = byId<HTMLButtonElement>('chat-live-voice-toggle')!;
    mic.focus();

    await toggle();

    expect(document.activeElement).toBe(mic);
  });

  it('shows the plain composer while off and the voice stage while on', async () => {
    configure();
    await create();
    const form = byId('chat-composer-form');
    const button = byId('chat-live-voice-toggle');
    expect(button?.getAttribute('aria-pressed')).toBe('false');
    expect(button?.getAttribute('aria-label')).toBe(
      'Turn on live voice (on-device speech)',
    );
    expect(form?.hasAttribute('data-composer-layout')).toBe(false);
    expect(byId('chat-voice-stage')).toBeNull();

    await toggle();
    expect(button?.getAttribute('aria-pressed')).toBe('true');
    expect(form?.getAttribute('data-composer-layout')).toBe('voice-first');
    expect(byId('voice-orb')?.dataset['size']).toBe('md');
    expect(byId('chat-voice-status')?.textContent).toContain('Listening');
    // The whole toolbar stays.
    for (const part of [
      'ptah-composer-attach-menu',
      'ptah-autopilot-popover',
      'ptah-model-selector',
      'ptah-effort-selector',
      '[data-testid="chat-send-btn"]',
    ])
      expect(query(part)).not.toBeNull();

    await toggle();
    expect(form?.hasAttribute('data-composer-layout')).toBe(false);
    expect(byId('chat-voice-stage')).toBeNull();
    expect(TestBed.inject(VoiceOwnerService).owner()).toBeNull();
  });

  it('opens Voice settings, not the microphone, when voice is not set up', async () => {
    rpc.state.ready = false;
    configure();
    await create();
    const button = byId('chat-live-voice-toggle');
    expect(button?.getAttribute('aria-label')).toContain('not set up');
    await toggle();
    expect(appState.setCurrentView).toHaveBeenCalledWith('settings');
    expect(devices.start).not.toHaveBeenCalled();
  });

  it('refuses while the Command Center holds the session', async () => {
    configure();
    await create();
    held.set('a');
    await settle();
    const button = byId('chat-live-voice-toggle');
    expect(button?.getAttribute('aria-disabled')).toBe('true');
    await toggle();
    expect(devices.start).not.toHaveBeenCalled();
  });

  it('puts dictated words where they were said, in the draft the user types in', async () => {
    configure();
    await create();
    type('fix');
    await toggle();
    await speakClip(session());
    await settle();
    type('fix this');
    rpc.transcriptions[0]('in the owner spec');
    await settle();
    expect(field().value).toBe('fix in the owner spec this');
    type('fix this in the spec');
    await settle();
    expect(session().store.draft().text).toBe('fix this in the spec');
  });

  it('keeps the caret at the same words when a transcript arrives', async () => {
    configure();
    await create();
    document.body.appendChild(fixture.nativeElement);
    type('ab cd');
    await toggle();
    field().focus();
    field().setSelectionRange(2, 2);
    await speakClip(session());
    rpc.transcriptions[0]('ef');
    await settle();
    expect(field().value).toBe('ab cd ef');
    expect(field().selectionStart).toBe(2);
    fixture.nativeElement.remove();
  });

  it('waits for the transcript, then sends once with the attachments', async () => {
    configure();
    await create();
    const attachments = fixture.debugElement.injector.get(
      ComposerAttachmentsService,
    );
    attachments.files.set([{ path: '/ws/a.ts', name: 'a.ts' } as never]);
    await toggle();
    type('look at');
    await speakClip(session());
    byId('chat-send-btn')?.click();
    byId('chat-send-btn')?.click();
    await settle();
    expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
    expect(field().readOnly).toBe(true);

    rpc.transcriptions[0]('the owner spec');
    await settle();
    expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
    expect(chat.sendOrQueueMessage).toHaveBeenCalledWith(
      'look at the owner spec',
      expect.objectContaining({ files: ['/ws/a.ts'] }),
    );
    expect(field().value).toBe('');
    expect(field().readOnly).toBe(false);
    expect(attachments.files()).toEqual([]);
  });

  it('keeps the text when live voice is turned off', async () => {
    configure();
    await create();
    await toggle();
    await speakClip(session());
    rpc.transcriptions[0]('keep these words');
    await settle();
    await toggle();
    expect(field().value).toBe('keep these words');
    type('');
    await settle();
    expect(field().value).toBe('');
  });

  it('closes the microphone on a tab switch and keeps the words as text', async () => {
    configure();
    await create();
    await toggle();
    const first = session();
    await speakClip(first);
    activeTabId.set('b');
    await settle();
    expect(byId('chat-voice-stage')).toBeNull();
    expect(first.store.captureOpen()).toBe(false);
    expect(first.store.voiceActive()).toBe(false);
    rpc.transcriptions[0]('said while away');
    await settle();
    expect(field().value).toBe('');
    activeTabId.set('a');
    await settle();
    expect(field().value).toBe('said while away');
    expect(byId('chat-voice-stage')).toBeNull();
    expect(devices.start).toHaveBeenCalledTimes(1);
  });

  it('shows the caption only while Ptah speaks', async () => {
    configure();
    await create();
    await toggle();
    const { store } = session();
    store.setCaption('user', 'my own words');
    await settle();
    expect(byId('caption-strip')).toBeNull();
    store.setCaption('agent', 'Three tests fail.');
    await settle();
    expect(byId('caption-strip')?.textContent).toContain('Three tests fail.');
    expect(byId('caption-strip')?.getAttribute('aria-hidden')).toBe('true');
  });

  describe('the Delegate first hint', () => {
    const KEY = 'ptah.voice.delegateFirstHint.dismissed';
    const hint = () => byId('chat-voice-delegate-hint');

    function focusAndClick(id: string): HTMLElement {
      const control = byId<HTMLElement>(id);
      if (!control) throw new Error(`Missing control ${id}`);
      control.focus();
      expect(document.activeElement).toBe(control);
      control.click();
      return control;
    }

    async function clickToolbarToggle(enabled: boolean): Promise<void> {
      const control = focusAndClick('composer-delegate-first-toggle');
      await settle();
      expect(document.activeElement).toBe(control);
      expect(setDelegateFirst).toHaveBeenLastCalledWith('a', enabled);
    }

    beforeEach(() => {
      localStorage.removeItem(KEY);
      setDelegateFirst.mockClear();
    });
    afterAll(() => localStorage.removeItem(KEY));

    it('offers the switch once voice starts and changes nothing by itself', async () => {
      configure();
      await create();
      expect(hint()).toBeNull();
      await toggle();
      expect(hint()?.querySelector('[role="status"]')?.textContent).toContain(
        'Delegate first',
      );
      expect(setDelegateFirst).not.toHaveBeenCalled();
    });

    it('turns the switch on from the hint and does not come back', async () => {
      configure();
      await create();
      await toggle();
      focusAndClick('chat-voice-delegate-hint-enable');
      await settle();
      expect(document.activeElement).toBe(field());
      expect(setDelegateFirst).toHaveBeenCalledWith('a', true);
      expect(localStorage.getItem(KEY)).toBe('true');
      expect(hint()).toBeNull();
      await toggle();
      await toggle();
      expect(hint()).toBeNull();
    });

    it('stays dismissed when the toolbar turns delegation on then off during voice', async () => {
      configure();
      await create();
      await toggle();
      expect(hint()).not.toBeNull();
      await clickToolbarToggle(true);
      expect(localStorage.getItem(KEY)).toBe('true');
      await clickToolbarToggle(false);
      expect(hint()).toBeNull();
    });

    it('still offers delegation after using the toolbar before live voice', async () => {
      configure();
      await create();
      await clickToolbarToggle(true);
      await clickToolbarToggle(false);
      expect(localStorage.getItem(KEY)).toBeNull();
      await toggle();
      expect(hint()).not.toBeNull();
    });

    it('stays away after a dismissal, when voice starts again', async () => {
      configure();
      await create();
      await toggle();
      focusAndClick('chat-voice-delegate-hint-dismiss');
      await settle();
      expect(document.activeElement).toBe(field());
      expect(hint()).toBeNull();
      expect(setDelegateFirst).not.toHaveBeenCalled();
      await toggle();
      await toggle();
      expect(hint()).toBeNull();
    });

    it('does not show when the switch is on or the provider has none', async () => {
      tabs.tabs.set([
        { id: 'a', status: 'loaded', delegateFirst: true },
        { id: 'b', status: 'loaded', providerId: 'ptah-cli' },
      ]);
      configure();
      await create();
      await toggle();
      expect(hint()).toBeNull();
      await toggle();
      activeTabId.set('b');
      await settle();
      await toggle();
      expect(byId('chat-voice-stage')).not.toBeNull();
      expect(hint()).toBeNull();
    });
  });

  it('says where speech goes before the user turns it on', async () => {
    rpc.state.stt = 'elevenlabs';
    configure();
    await create();
    expect(byId('chat-live-voice-toggle')?.getAttribute('aria-label')).toBe(
      'Turn on live voice (your voice goes to ElevenLabs)',
    );
  });

  it('offers Retry and Remove for a part without a transcript', async () => {
    configure();
    await create();
    await toggle();
    const press = async (name: string) => {
      query(`[aria-label="${name}"]`)?.click();
      await settle();
    };
    await speakClip(session());
    await settle();
    rpc.transcriptions[0](null);
    await settle();
    expect(byId('chat-voice-failed-clip')?.textContent).toContain(
      "Couldn't transcribe the last part.",
    );
    expect(byId('chat-voice-alert')).toBeNull();
    await press('Retry the transcription');
    expect(byId('chat-voice-failed-clip')).toBeNull();
    rpc.transcriptions[1](null);
    await settle();
    await press('Remove the part without text');
    expect(byId('chat-voice-failed-clip')).toBeNull();
    expect(byId('chat-voice-alert')).toBeNull();
    expect(session().store.voiceError()).toBeNull();
  });

  it('offers the way out of a failed send', async () => {
    configure();
    await create();
    await toggle();
    type('hello');
    chat.sendOrQueueMessage.mockResolvedValueOnce({
      success: false,
      errorCode: SESSION_FOLDER_UNAVAILABLE_CODE,
    });
    byId('chat-send-btn')?.click();
    await settle();
    expect(field().value).toBe('hello');
    const retry = byId('chat-voice-alert-action');
    expect(retry?.textContent).toContain('Retry send');
    retry?.click();
    await settle();
    expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(2);
    expect(field().value).toBe('');
  });

  it('shows the stage only in the split pane that owns the voice', async () => {
    configure();
    await create();
    const pane = (tabId: string): ComponentRef<ChatInputComponent> => {
      const ref = createComponent(ChatInputComponent, {
        environmentInjector: createEnvironmentInjector(
          [{ provide: SESSION_CONTEXT, useValue: signal(tabId) }],
          TestBed.inject(EnvironmentInjector),
        ),
      });
      TestBed.inject(ApplicationRef).attachView(ref.hostView);
      return ref;
    };
    const part = (ref: ComponentRef<ChatInputComponent>, id: string) =>
      (ref.location.nativeElement as HTMLElement).querySelector<HTMLElement>(
        `[data-testid="${id}"]`,
      );
    const left = pane('a');
    const right = pane('b');
    await settle();
    part(right, 'chat-live-voice-toggle')?.click();
    await settle();
    expect(part(left, 'chat-voice-stage')).toBeNull();
    expect(part(right, 'chat-voice-stage')).not.toBeNull();

    part(left, 'chat-live-voice-toggle')?.click();
    await settle();
    expect(part(left, 'chat-voice-stage')).not.toBeNull();
    expect(part(right, 'chat-voice-stage')).toBeNull();
    left.destroy();
    right.destroy();
  });

  describe('mute', () => {
    const mute = () => query<HTMLButtonElement>('[data-output-mute]');

    it('is always on screen, keeps the microphone open and survives a handover', async () => {
      configure();
      await create();
      await toggle();
      expect(mute()?.getAttribute('aria-pressed')).toBe('false');
      mute()?.click();
      await settle();
      expect(mute()?.getAttribute('aria-pressed')).toBe('true');
      expect(session().store.captureOpen()).toBe(true);
      session().store.setCaption('agent', 'not spoken');
      tabs.finishTurn('a', 'A reply.');
      await settle();
      expect(
        rpc.call.mock.calls.some(([method]) => method === 'voice:synthesize'),
      ).toBe(false);

      activeTabId.set('b');
      await settle();
      await toggle();
      expect(session('b').store.voiceActive()).toBe(true);
      expect(mute()?.getAttribute('aria-pressed')).toBe('true');
    });
  });

  describe('shortcuts', () => {
    function press(
      init: KeyboardEventInit,
      target: EventTarget = document.body,
    ): KeyboardEvent {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      target.dispatchEvent(event);
      return event;
    }
    const chord = (code: string): KeyboardEventInit => ({
      code,
      key: code,
      ctrlKey: true,
      shiftKey: true,
    });

    it('do nothing while voice is off', async () => {
      configure();
      await create();
      expect(press(chord('KeyM')).defaultPrevented).toBe(false);
      await toggle();
      expect(press(chord('KeyM')).defaultPrevented).toBe(true);
      await toggle();
      expect(press(chord('KeyM')).defaultPrevented).toBe(false);
    });

    it('do nothing while another page is in front', async () => {
      configure();
      await create();
      await toggle();
      pageActive.set(false);
      expect(press(chord('KeyM')).defaultPrevented).toBe(false);
      expect(session().store.muted()).toBe(false);
    });

    it('tap the orb, mute, pause and skip', async () => {
      configure();
      await create();
      await toggle();
      const { loop, store } = session();
      press(chord('KeyM'));
      expect(store.muted()).toBe(true);
      press(chord('KeyM'));
      expect(store.muted()).toBe(false);

      const pause = jest.spyOn(loop, 'toggleOutputPause');
      const skip = jest.spyOn(loop, 'interruptSpeech');
      press(chord('Period'));
      expect(pause).not.toHaveBeenCalled();
      store.setVoiceOutputState('speaking');
      press(chord('Period'));
      store.setVoiceOutputState('speaking');
      press(chord('KeyS'));
      expect(pause).toHaveBeenCalledTimes(1);
      expect(skip).toHaveBeenCalledTimes(1);

      type('typed words');
      await settle();
      press(chord('Space'));
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
    });

    it('leave a bare Space and the Command Center keys alone', async () => {
      configure();
      await create();
      await toggle();
      for (const init of [{ key: ' ' }, chord('KeyT'), chord('KeyA')])
        expect(press(init).defaultPrevented).toBe(false);
    });

    it('Escape drops the dictated words, keeps the typed ones and offers Undo', async () => {
      configure();
      await create();
      type('typed first');
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('and dictated');
      await settle();
      expect(field().value).toBe('typed first and dictated');

      press({ key: 'Escape' }, field());
      await settle();
      expect(field().value).toBe('typed first');
      expect(session().store.captureOpen()).toBe(false);
      expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();

      expect(byId('chat-voice-alert-action')?.textContent).toContain('Undo');
      byId('chat-voice-alert-action')?.click();
      await settle();
      expect(field().value).toBe('typed first and dictated');
    });

    it('Enter and Escape belong to an open suggestion list', async () => {
      configure();
      await create();
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('dictated words');
      await settle();
      const { composerInput } = fixture.componentInstance;
      const list = jest
        .spyOn(composerInput, 'showSuggestions')
        .mockReturnValue(true);
      press({ key: 'Enter' }, field());
      press({ key: 'Escape' }, field());
      // The list itself is a stub here, so it cannot render.
      list.mockRestore();
      await settle();
      expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
      expect(field().value).toBe('dictated words');

      press({ key: 'Enter' }, field());
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
    });

    it('Escape in another field does not touch the draft', async () => {
      configure();
      await create();
      await toggle();
      const other = document.body.appendChild(document.createElement('input'));
      expect(press({ key: 'Escape' }, other).defaultPrevented).toBe(false);
      expect(session().store.captureOpen()).toBe(true);
      other.remove();
    });
  });

  describe('the folded bar', () => {
    async function fold(): Promise<void> {
      await create();
      await toggle();
      session().loop.cancelDraft();
      tabs.tabs.set([
        { id: 'a', status: 'streaming' },
        { id: 'b', status: 'loaded' },
      ]);
      await settle();
    }
    const announcers = () =>
      (fixture.nativeElement as HTMLElement).querySelectorAll(
        '[data-testid="chat-voice-status"][role="status"], [data-testid="chat-voice-compact-status"][role="status"]',
      );

    it('shows the voice state and Pause, and announces once', async () => {
      configure();
      await create();
      await toggle();
      expect(announcers()).toHaveLength(1);
      fixture.destroy();
      TestBed.resetTestingModule();
      configure();
      await fold();
      expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(true);
      expect(announcers()).toHaveLength(1);
      expect(byId('chat-voice-compact-pause')).toBeNull();

      const { loop, store } = session();
      store.setVoiceOutputState('speaking');
      await settle();
      const bar = byId('composer-compact-bar');
      expect(byId('composer-compact-status')?.textContent).toContain(
        'Ptah is speaking',
      );
      expect(bar?.querySelector('button button')).toBeNull();
      expect(bar?.querySelector('[data-testid="voice-orb"]')).not.toBeNull();
      const pause = jest.spyOn(loop, 'toggleOutputPause');
      byId('chat-voice-compact-pause')?.click();
      expect(pause).toHaveBeenCalledTimes(1);
      expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(true);
      expect(byId('chat-stop-btn')).not.toBeNull();
    });

    it('opens when the user starts to talk', async () => {
      configure();
      await fold();
      expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(true);
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'Space',
          key: ' ',
          ctrlKey: true,
          shiftKey: true,
          cancelable: true,
        }),
      );
      await settle();
      expect(session().store.captureOpen()).toBe(true);
      expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(false);
    });
  });

  describe('what a paired browser keeps of a voice send', () => {
    beforeEach(() => {
      vscode.isRemoteClient = true;
      window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test');
      chat.questionRequests.set([]);
    });
    afterEach(() => {
      chat.questionRequests.set([]);
      window.localStorage.clear();
    });

    /** What a reload would restore if the browser discarded the page now. */
    function stored(): string | undefined {
      const hidden = jest
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      hidden.mockRestore();
      return new RemoteDraftStorage().read('a');
    }
    const drafts = () => TestBed.inject(ComposerDraftStore);

    /** Typed and spoken text on screen, with the microphone open. */
    async function dictated(): Promise<void> {
      configure();
      await create();
      type('run');
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('the tests');
      await settle();
      expect(field().value).toBe('run the tests');
      expect(stored()).toBe('run the tests');
    }

    /** The same, with the send waiting for its reply. */
    async function sending() {
      await dictated();
      let settleSend: (outcome: object) => void = () => undefined;
      chat.sendOrQueueMessage.mockReturnValueOnce(
        new Promise((resolve) => (settleSend = resolve)),
      );
      byId('chat-send-btn')?.click();
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      // Stored with its mark: a page that dies now loses nothing.
      expect(stored()).toBe('run the tests');
      return async (outcome: object) => {
        settleSend(outcome);
        await settle();
      };
    }

    function expectNothingKept(): void {
      expect(drafts().get('a')?.text ?? '').toBe('');
      expect(stored()).toBeUndefined();
      // The mark of the send is released: new text is stored.
      drafts().save('a', { text: 'next', files: [], images: [] });
      expect(stored()).toBe('next');
    }

    it('nothing after a send', async () => {
      const reply = await sending();
      await reply({ success: true });
      expect(field().value).toBe('');
      expectNothingKept();
    });

    it('the text again when the draft is kept', async () => {
      const reply = await sending();
      await reply({ success: false, keepDraft: true });
      expect(field().value).toBe('run the tests');
      expect(stored()).toBe('run the tests');
    });

    it('nothing when voice is turned off during the send', async () => {
      const reply = await sending();
      await toggle();
      expect(stored()).toBe('run the tests');
      await reply({ success: true });
      expect(field().value).toBe('');
      expectNothingKept();
    });

    it('nothing when the user leaves the tab during the send', async () => {
      const reply = await sending();
      activeTabId.set('b');
      await settle();
      expect(stored()).toBe('run the tests');
      await reply({ success: true });
      expectNothingKept();
    });

    it('nothing when the user leaves, returns and leaves during the send', async () => {
      const reply = await sending();
      for (const tabId of ['b', 'a', 'b']) {
        activeTabId.set(tabId);
        await settle();
      }
      expect(stored()).toBe('run the tests');
      await reply({ success: true });
      expectNothingKept();
    });

    it('nothing when the tab is left while the last words get their text', async () => {
      await dictated();
      await speakClip(session());
      byId('chat-send-btn')?.click();
      await settle();
      activeTabId.set('b');
      await settle();
      rpc.transcriptions[1]('now');
      await settle();
      expect(chat.sendOrQueueMessage.mock.calls[0][0]).toBe(
        'run the tests now',
      );
      expectNothingKept();
    });

    it('nothing when the composer is destroyed during the send', async () => {
      const reply = await sending();
      fixture.destroy();
      await reply({ success: true });
      expectNothingKept();
    });

    it('nothing after Escape during and after the send', async () => {
      const escape = () =>
        field().dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
      const reply = await sending();
      escape();
      await settle();
      expect(stored()).toBe('run the tests');
      await reply({ success: true });
      escape();
      await settle();
      expect(byId('chat-voice-alert-action')).toBeNull();
      expect(field().value).toBe('');
      expectNothingKept();
    });

    it.each([
      ['on screen', false],
      ['left before the words have their text', true],
    ])('nothing after a spoken answer, composer %s', async (_name, leave) => {
      await dictated();
      chat.questionRequests.set([
        {
          id: 'q1',
          tabId: 'a',
          questions: [{ question: 'Which branch?', options: [] }],
        },
      ]);
      await speakClip(session());
      byId('chat-send-btn')?.click();
      await settle();
      if (leave) activeTabId.set('b');
      await settle();
      rpc.transcriptions[1]('now');
      await settle();
      expect(chat.handleQuestionResponse).toHaveBeenCalledTimes(1);
      expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
      expectNothingKept();
    });
  });

  describe('what a paired browser keeps of cancelled words', () => {
    const DEBOUNCE_OVER_MS = REMOTE_DRAFT_DEBOUNCE_MS + 50;

    beforeEach(() => {
      vscode.isRemoteClient = true;
      window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test');
      chat.questionRequests.set([]);
    });
    afterEach(() => window.localStorage.clear());

    const pagehide = () => window.dispatchEvent(new Event('pagehide'));
    /** Stores pending text, but keeps live voice on, which `pagehide` ends. */
    function hide(): void {
      const hidden = jest
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      hidden.mockRestore();
    }
    /** What a new page finds. Without `pagehide()` first, the old one was killed. */
    const stored = () => new RemoteDraftStorage().read('a');
    const reloaded = () =>
      TestBed.runInInjectionContext(() => new ComposerDraftStore()).restoreFor(
        'a',
      )?.text;
    const pause = () =>
      new Promise<void>((resolve) => setTimeout(resolve, DEBOUNCE_OVER_MS));

    const escape = () =>
      field().dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );

    /** Dictates "the tests" after `typed` and presses Escape, without a render. */
    async function cancel(typed: string): Promise<void> {
      configure();
      await create();
      type(typed);
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('the tests');
      await settle();
      hide();
      expect(stored()).toBe(`${typed} the tests`.trim());
      escape();
    }

    it.each(['run', ''])(
      'none of them when the page is killed at once (typed: "%s")',
      async (typed) => {
        await cancel(typed);
        expect(stored()).toBeUndefined();
        expect(reloaded()).toBeUndefined();
      },
    );

    it.each([
      ['run', 'run'],
      ['', undefined],
    ])(
      'only the typed text "%s" when the page is hidden at once',
      async (typed, left) => {
        await cancel(typed);
        pagehide();
        expect(stored()).toBe(left);
        expect(reloaded()).toBe(left);
      },
    );

    it('the typed text after the pause, and all words again after Undo', async () => {
      await cancel('run');
      await settle();
      await pause();
      expect(field().value).toBe('run');
      expect(stored()).toBe('run');

      byId('chat-voice-alert-action')?.click();
      // No render: the words are back in the draft at once.
      hide();
      expect(stored()).toBe('run the tests');
      await settle();
      await pause();
      expect(field().value).toBe('run the tests');
      expect(TestBed.inject(ComposerDraftStore).get('a')?.text).toBe(
        'run the tests',
      );
      expect(reloaded()).toBe('run the tests');
    });

    it('all words again after Undo when nothing was typed', async () => {
      await cancel('');
      await settle();
      expect(field().value).toBe('');
      byId('chat-voice-alert-action')?.click();
      await settle();
      await pause();
      expect(field().value).toBe('the tests');
      expect(reloaded()).toBe('the tests');
    });

    it('all words again after Undo, stored when the page hides before it renders', async () => {
      await cancel('');
      await settle();
      expect(stored()).toBeUndefined();
      byId('chat-voice-alert-action')?.click();
      // No render and no timer: only the hide-time flush can store the words.
      hide();
      expect(stored()).toBe('the tests');
    });

    it('nothing on the desktop', async () => {
      vscode.isRemoteClient = false;
      const setItem = jest.spyOn(Storage.prototype, 'setItem');
      configure();
      await create();
      type('run');
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('the tests');
      await settle();
      escape();
      await settle();
      expect(field().value).toBe('run');
      pagehide();
      expect(
        setItem.mock.calls.filter(([key]) =>
          key.startsWith(REMOTE_DRAFTS_KEY_PREFIX),
        ),
      ).toEqual([]);
    });
  });

  describe('text and files that change around a voice send', () => {
    const restore = (tabId: string, text: string) =>
      TestBed.inject(ComposerRestoreService).restore(tabId, [text]);

    it('joins a withdrawn follow-up to the voice draft of its tab', async () => {
      configure();
      await create();
      await toggle();
      // With the microphone closed, voice stays on across the tab switch.
      session().loop.cancelDraft();
      type('draft a');
      await settle();
      activeTabId.set('b');
      await settle();
      restore('a', 'queued follow-up');
      activeTabId.set('a');
      await settle();
      expect(field().value).toBe('queued follow-up\ndraft a');
      expect(session().store.draft().text).toBe('queued follow-up\ndraft a');
    });

    it('holds a withdrawn follow-up until the running send settles', async () => {
      configure();
      await create();
      await toggle();
      await speakClip(session());
      byId('chat-send-btn')?.click();
      await settle();
      restore('a', 'queued follow-up');
      await settle();
      rpc.transcriptions[0]('look at this');
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      expect(chat.sendOrQueueMessage.mock.calls[0][0]).toBe('look at this');
      expect(field().value).toBe('queued follow-up');
    });

    it('sends an image alone while the microphone is open', async () => {
      configure();
      await create();
      const attachments = fixture.debugElement.injector.get(
        ComposerAttachmentsService,
      );
      attachments.images.set([
        { name: 'a.png', data: 'x', mediaType: 'image/png' } as never,
      ]);
      await toggle();
      byId('chat-send-btn')?.click();
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      expect(session().store.toast()).toBeNull();
      expect(attachments.images()).toEqual([]);
    });

    it('clears a sent file when the user comes back before the send ends', async () => {
      configure();
      await create();
      const attachments = fixture.debugElement.injector.get(
        ComposerAttachmentsService,
      );
      attachments.files.set([{ path: '/ws/a.ts', name: 'a.ts' } as never]);
      let accept: () => void = () => undefined;
      chat.sendOrQueueMessage.mockReturnValueOnce(
        new Promise<void>((resolve) => (accept = resolve)),
      );
      await toggle();
      await speakClip(session());
      byId('chat-send-btn')?.click();
      await settle();
      activeTabId.set('b');
      await settle();
      rpc.transcriptions[0]('look');
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      activeTabId.set('a');
      await settle();
      accept();
      await settle();
      expect(field().value).toBe('');
      expect(attachments.files()).toEqual([]);
    });

    it.each([
      ['the same text', ''],
      ['a newer text', 'newer'],
    ])(
      'drops recreated sent files and keeps a running upload when the user is back with %s',
      async (_name, edit) => {
        configure();
        await create();
        const attachments = fixture.debugElement.injector.get(
          ComposerAttachmentsService,
        );
        const file = (path: string) => ({ path, name: path }) as never;
        const image = (id: string) =>
          ({ id, name: id, data: 'x', mediaType: 'image/png' }) as never;
        attachments.files.set([file('/ws/a.ts')]);
        attachments.images.set([image('img-1')]);
        let accept: () => void = () => undefined;
        chat.sendOrQueueMessage.mockReturnValueOnce(
          new Promise<void>((resolve) => (accept = resolve)),
        );
        await toggle();
        await speakClip(session());
        byId('chat-send-btn')?.click();
        await settle();
        activeTabId.set('b');
        await settle();
        rpc.transcriptions[0]('look');
        await settle();
        activeTabId.set('a');
        await settle();
        const aborted = jest.spyOn(
          attachments as unknown as { abortPendingPicks(): void },
          'abortPendingPicks',
        );
        attachments.files.set([file('/ws/a.ts'), file('/ws/b.ts')]);
        attachments.images.set([image('img-1'), image('img-2')]);
        if (edit) type(edit);
        accept();
        await settle();
        expect(aborted).not.toHaveBeenCalled();
        expect(attachments.files()).toEqual([file('/ws/b.ts')]);
        expect(attachments.images()).toEqual([image('img-2')]);
        expect(field().value).toBe(edit);
      },
    );

    it('says when speech was lost after live voice was turned off', async () => {
      configure();
      await create();
      await toggle();
      await speakClip(session());
      await toggle();
      rpc.transcriptions[0](null);
      await settle();
      expect(
        fixture.debugElement.injector.get(ComposerAttachmentsService).error(),
      ).toContain('could not be transcribed');
    });
  });

  describe('the voice mark of a bot message', () => {
    const bot = {
      botId: 'bot-1',
      botName: 'Helper',
      workspaceRoot: '/ws',
      conversationId: 'conversation-1',
    };
    const sent = () => chat.sendOrQueueMessage.mock.calls;

    async function createBotTab(): Promise<void> {
      tabs.tabs.update((all) =>
        all.map((tab) => (tab.id === 'a' ? { ...tab, bot } : tab)),
      );
      configure();
      await create();
    }

    async function send(): Promise<void> {
      // Typed text enables the button on the next render.
      await settle();
      byId('chat-send-btn')?.click();
      await settle();
    }

    it('marks a spoken message', async () => {
      await createBotTab();
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('check the build');
      await settle();
      await send();
      expect(sent()).toEqual([
        ['check the build', expect.objectContaining({ voice: true })],
      ]);
    });

    it('marks a message with both typed and spoken words', async () => {
      await createBotTab();
      type('please');
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('check the build');
      await settle();
      await send();
      expect(sent()).toEqual([
        ['please check the build', expect.objectContaining({ voice: true })],
      ]);
    });

    it('does not mark text typed before live voice was turned on', async () => {
      await createBotTab();
      type('typed first');
      await toggle();
      await send();
      expect(sent()).toHaveLength(1);
      expect(sent()[0][0]).toBe('typed first');
      expect(sent()[0][1]).not.toHaveProperty('voice');
    });

    it('does not mark text typed while live voice is on, also after a spoken message', async () => {
      await createBotTab();
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('spoken');
      await settle();
      await send();
      type('typed');
      await send();
      expect(sent()).toHaveLength(2);
      expect(sent()[0][1]).toHaveProperty('voice', true);
      expect(sent()[1][0]).toBe('typed');
      expect(sent()[1][1]).not.toHaveProperty('voice');
    });

    it('does not mark a typed message while live voice is off', async () => {
      await createBotTab();
      type('typed');
      await send();
      expect(sent()).toHaveLength(1);
      expect(sent()[0][1]).not.toHaveProperty('voice');
    });

    it('does not mark an image that is sent without words', async () => {
      await createBotTab();
      fixture.debugElement.injector
        .get(ComposerAttachmentsService)
        .images.set([
          { name: 'a.png', data: 'x', mediaType: 'image/png' } as never,
        ]);
      await toggle();
      await send();
      expect(sent()).toHaveLength(1);
      expect(sent()[0][1]).not.toHaveProperty('voice');
    });
  });

  describe('a second tab or pane', () => {
    const image = { name: 'a.png', data: 'x', mediaType: 'image/png' } as never;

    it('never sends the draft of a tab the user moved to', async () => {
      configure();
      await create();
      const attachments = fixture.debugElement.injector.get(
        ComposerAttachmentsService,
      );
      attachments.images.set([image]);
      await toggle();
      await speakClip(session());
      byId('chat-send-btn')?.click();
      await settle();
      activeTabId.set('b');
      await settle();
      type('unfinished');
      attachments.images.set([image]);
      rpc.transcriptions[0]('');
      await settle();
      expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
      expect(field().value).toBe('unfinished');
    });

    it('ignores Escape in the composer of another pane', async () => {
      configure();
      await create();
      await toggle();
      const pane = document.body.appendChild(document.createElement('div'));
      pane.className = 'ptah-composer';
      const other = pane.appendChild(document.createElement('textarea'));
      other.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      expect(session().store.captureOpen()).toBe(true);
      pane.remove();
    });

    it('Escape after a tab switch in hands-free drops only the words of the new capture', async () => {
      micMode.set('hands-free');
      configure();
      await create();
      type('typed');
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('dictated');
      await settle();
      activeTabId.set('b');
      await settle();
      activeTabId.set('a');
      await settle();
      expect(field().value).toBe('typed dictated');
      expect(session().store.micState()).toBe('hands-free-paused');
      byId('orb-button')?.click();
      await settle();
      expect(session().store.micState()).toBe('hands-free-listening');
      await speakClip(session());
      rpc.transcriptions[1]('more');
      await settle();
      expect(field().value).toBe('typed dictated more');
      field().dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
      // The fixture is not in the document, so the key reaches it from the page.
      document.body.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
      await settle();
      expect(field().value).toBe('typed dictated');
      expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
    });
  });

  describe('microphone modes', () => {
    const option = (mode: string) =>
      query<HTMLButtonElement>(`[data-mic-mode-option="${mode}"]`);
    const space = (type: 'keydown' | 'keyup', init: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent(type, {
        code: 'Space',
        key: ' ',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
        ...init,
      });
      document.dispatchEvent(event);
      return event;
    };
    const escape = (init: KeyboardEventInit = {}) =>
      field().dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    async function on(mode: 'ptt' | 'hands-free'): Promise<void> {
      micMode.set(mode);
      configure();
      await create();
      await toggle();
    }

    it('remembers a new mode and opens no microphone for it', async () => {
      configure();
      await create();
      await toggle();
      session().loop.cancelDraft();
      await settle();
      expect(option('tap')?.getAttribute('aria-pressed')).toBe('true');
      option('hands-free')?.click();
      await settle();
      expect(appState.setChatMicMode).toHaveBeenCalledWith('hands-free');
      expect(option('hands-free')?.getAttribute('aria-pressed')).toBe('true');
      expect(session().store.captureOpen()).toBe(false);
      expect(devices.start).toHaveBeenCalledTimes(1);
    });

    it('holds push-to-talk with the shortcut and sends on release', async () => {
      await on('ptt');
      expect(devices.start).not.toHaveBeenCalled();
      expect(byId('chat-voice-status')?.textContent).not.toContain(
        'orb or Space',
      );
      const release = jest.spyOn(session().loop, 'releasePtt');
      expect(space('keydown').defaultPrevented).toBe(true);
      await settle();
      expect(session().store.micState()).toBe('ptt-held');
      space('keyup', { code: 'KeyA', key: 'a' });
      expect(release).not.toHaveBeenCalled();
      space('keyup');
      await settle();
      expect(release).toHaveBeenCalledTimes(1);
      expect(session().store.captureOpen()).toBe(false);
    });

    describe('typing in the text field', () => {
      // The fixture is attached to the document, so the key bubbles up as in the app.
      const key = (
        target: EventTarget,
        init: KeyboardEventInit,
      ): KeyboardEvent => {
        const event = new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        target.dispatchEvent(event);
        return event;
      };
      const bareSpace: KeyboardEventInit = { key: ' ', code: 'Space' };

      for (const mode of ['tap', 'ptt', 'hands-free'] as const) {
        it(`keeps the space of "two words" in ${mode} mode`, async () => {
          micMode.set(mode);
          configure();
          await create();
          await toggle();
          const before = devices.start.mock.calls.length;
          const state = session().store.micState();
          field().focus();
          for (const init of [
            bareSpace,
            { ...bareSpace, repeat: true },
            { ...bareSpace, shiftKey: true },
          ]) {
            expect(key(field(), init).defaultPrevented).toBe(false);
            expect(key(document.body, init).defaultPrevented).toBe(false);
          }
          await settle();
          expect(devices.start.mock.calls.length).toBe(before);
          expect(session().store.micState()).toBe(state);
          expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
        });
      }

      for (const mode of ['tap', 'ptt', 'hands-free'] as const) {
        it(`takes the repeats and the release of the shortcut in ${mode} mode`, async () => {
          micMode.set(mode);
          configure();
          await create();
          await toggle();
          field().focus();
          const chord = { ...bareSpace, ctrlKey: true, shiftKey: true };
          expect(key(field(), chord).defaultPrevented).toBe(true);
          // A held key repeats; the user may let go of the modifiers first.
          expect(
            key(field(), { ...chord, repeat: true }).defaultPrevented,
          ).toBe(true);
          expect(
            key(field(), { ...bareSpace, repeat: true }).defaultPrevented,
          ).toBe(true);
          const up = new KeyboardEvent('keyup', {
            ...bareSpace,
            bubbles: true,
            cancelable: true,
          });
          field().dispatchEvent(up);
          expect(up.defaultPrevented).toBe(true);
          await settle();
          // The next plain Space is typing again.
          expect(key(field(), bareSpace).defaultPrevented).toBe(false);
          expect(
            key(field(), { ...bareSpace, repeat: true }).defaultPrevented,
          ).toBe(false);
        });
      }

      it('forgets a shortcut whose Space keyup never came when the page is left', async () => {
        micMode.set('hands-free');
        configure();
        await create();
        await toggle();
        field().focus();
        // Space is let go after Cmd: the page sees no keyup of Space.
        expect(
          key(field(), { ...bareSpace, ctrlKey: true, shiftKey: true })
            .defaultPrevented,
        ).toBe(true);
        pageActive.set(false);
        await settle();
        const button = document.createElement('button');
        document.body.appendChild(button);
        try {
          button.focus();
          key(button, bareSpace);
          const up = new KeyboardEvent('keyup', {
            ...bareSpace,
            bubbles: true,
            cancelable: true,
          });
          button.dispatchEvent(up);
          expect(up.defaultPrevented).toBe(false);
        } finally {
          button.remove();
        }
      });

      it('still holds push-to-talk with the full shortcut from the field', async () => {
        await on('ptt');
        field().focus();
        const held = key(field(), {
          ...bareSpace,
          ctrlKey: true,
          shiftKey: true,
        });
        await settle();
        expect(held.defaultPrevented).toBe(true);
        expect(session().store.micState()).toBe('ptt-held');
        space('keyup');
        await settle();
        expect(session().store.captureOpen()).toBe(false);
      });
    });

    it('leaves a bare Space to the text field in push-to-talk', async () => {
      await on('ptt');
      const event = space('keydown', { ctrlKey: false, shiftKey: false });
      await settle();
      expect(event.defaultPrevented).toBe(false);
      expect(devices.start).not.toHaveBeenCalled();
    });

    it('ends a held shortcut unsent when the window loses focus', async () => {
      await on('ptt');
      type('typed first');
      await settle();
      space('keydown');
      await settle();
      window.dispatchEvent(new Event('blur'));
      await settle();
      expect(session().store.captureOpen()).toBe(false);
      expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
      expect(field().value).toBe('typed first');
    });

    it('closes a held microphone when the page changes', async () => {
      await on('ptt');
      const held = session();
      space('keydown');
      await settle();
      expect(held.store.captureOpen()).toBe(true);
      pageActive.set(false);
      await settle();
      expect(held.store.captureOpen()).toBe(false);
      expect(TestBed.inject(VoiceOwnerService).owner()).toBeNull();
    });

    it('cancels a hands-free message, keeps older text and listens on', async () => {
      micMode.set('hands-free');
      configure();
      await create();
      type('typed first');
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('and dictated');
      await settle();
      expect(field().value).toBe('typed first and dictated');
      byId('chat-voice-cancel-draft')?.click();
      await settle();
      expect(field().value).toBe('typed first');
      expect(session().store.micState()).toBe('hands-free-listening');
      expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
      byId('chat-voice-alert-action')?.click();
      await settle();
      expect(field().value).toBe('typed first and dictated');
    });

    it('does not bring back sent text when a later hands-free message is cancelled', async () => {
      micMode.set('hands-free');
      configure();
      await create();
      type('typed first');
      await toggle();
      await session().loop.finishDraft();
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      await speakClip(session());
      rpc.transcriptions[0]('second message');
      await settle();
      expect(field().value).toBe('second message');
      byId('chat-voice-cancel-draft')?.click();
      await settle();
      expect(field().value).toBe('');
    });

    it('never cancels text typed while hands-free listens', async () => {
      await on('hands-free');
      type('typed later');
      await settle();
      byId('chat-voice-cancel-draft')?.click();
      await settle();
      expect(field().value).toBe('typed later');
      escape();
      await settle();
      expect(field().value).toBe('typed later');

      await speakClip(session());
      rpc.transcriptions[0]('noise');
      await settle();
      expect(field().value).toBe('typed later noise');
      byId('chat-voice-cancel-draft')?.click();
      await settle();
      expect(field().value).toBe('typed later');
      expect(session().store.micState()).toBe('hands-free-listening');
    });

    it('offers no Undo over text typed after the cancel', async () => {
      await on('hands-free');
      await speakClip(session());
      rpc.transcriptions[0]('noise');
      await settle();
      byId('chat-voice-cancel-draft')?.click();
      await settle();
      expect(byId('chat-voice-alert-action')?.textContent).toContain('Undo');
      type('new text');
      await settle();
      expect(byId('chat-voice-alert-action')).toBeNull();
      expect(field().value).toBe('new text');
    });

    it('offers no Undo of cancelled words once the older text is sent', async () => {
      micMode.set('hands-free');
      configure();
      await create();
      type('typed first');
      await toggle();
      await speakClip(session());
      rpc.transcriptions[0]('noise');
      await settle();
      byId('chat-voice-cancel-draft')?.click();
      await settle();
      expect(byId('chat-voice-alert-action')?.textContent).toContain('Undo');
      await session().loop.finishDraft();
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      expect(byId('chat-voice-alert-action')).toBeNull();
      expect(session().cancelledText).toBe('');
      expect(field().value).toBe('');
    });

    it('moves focus to the text field after Cancel', async () => {
      await on('hands-free');
      document.body.appendChild(fixture.nativeElement);
      await speakClip(session());
      rpc.transcriptions[0]('noise');
      await settle();
      const cancel = byId('chat-voice-cancel-draft');
      cancel?.focus();
      cancel?.click();
      await settle();
      expect(document.activeElement).toBe(field());
    });

    describe('words transcribed during the pause, before the draft shows them', () => {
      const wait = (ms: number) =>
        new Promise<void>((resolve) => setTimeout(resolve, ms));
      /** Longer than the wait after a statement, 900 ms from the pause. */
      const PAST_THE_SEND_MS = 1_200;

      async function speakSentence(): Promise<void> {
        jest
          .spyOn(PcmCapture.prototype, 'snapshot')
          .mockReturnValue({ audioBase64: 'open', mimeType: 'audio/wav' });
        await speakThenPause(session(), rpc);
        rpc.transcriptions[0]('Run the tests now.');
        await settle();
        expect(session().store.micState()).toBe('hands-free-listening');
        expect(session().store.draft()).toMatchObject({
          text: '',
          pendingClips: 0,
        });
      }

      it('sends them when nobody cancels', async () => {
        await on('hands-free');
        await speakSentence();
        await wait(PAST_THE_SEND_MS);
        await settle();
        expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      });

      it.each([
        ['Cancel', () => byId('chat-voice-cancel-draft')?.click()],
        ['Escape', () => escape()],
      ])('%s keeps them from being sent', async (_name, cancel) => {
        await on('hands-free');
        await speakSentence();
        cancel();
        await settle();
        expect(byId('chat-voice-alert')?.textContent).toContain(
          'Cancelled. Ptah still listens.',
        );
        await wait(PAST_THE_SEND_MS);
        await settle();
        expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
        expect(field().value).toBe('');
        expect(session().store.micState()).toBe('hands-free-listening');
      });
    });

    it.each([
      ['Escape', '', () => escape()],
      ['Cancel', '', () => byId('chat-voice-cancel-draft')?.click()],
      ['Escape', 'typed first', () => escape()],
      ['Cancel', 'typed first', () => byId('chat-voice-cancel-draft')?.click()],
    ])(
      'keeps a working Undo after a second %s with the older text "%s"',
      async (_name, older, cancel) => {
        micMode.set('hands-free');
        configure();
        await create();
        if (older) type(older);
        await toggle();
        await speakClip(session());
        rpc.transcriptions[0]('noise');
        await settle();
        const spoken = field().value;
        expect(spoken).toContain('noise');
        cancel();
        await settle();
        cancel();
        await settle();
        expect(field().value).toBe(older);
        expect(byId('chat-voice-alert-action')?.textContent).toContain('Undo');
        byId('chat-voice-alert-action')?.click();
        await settle();
        expect(field().value).toBe(spoken);
        expect(byId('chat-voice-alert-action')).toBeNull();
        expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
      },
    );

    it('takes a held Escape as one cancel', async () => {
      await on('hands-free');
      await speakClip(session());
      rpc.transcriptions[0]('noise');
      await settle();
      const cancelDraft = jest.spyOn(session().loop, 'cancelDraft');
      escape();
      // False: the default action is prevented, also for the repeats.
      expect(escape({ repeat: true })).toBe(false);
      expect(escape({ repeat: true })).toBe(false);
      await settle();
      expect(cancelDraft).toHaveBeenCalledTimes(1);
      expect(field().value).toBe('');
    });

    it.each(['', 'typed first'])(
      'keeps Retry voice when a cancel removes no words from "%s"',
      async (older) => {
        micMode.set('hands-free');
        configure();
        await create();
        if (older) type(older);
        await toggle();
        session().store.setToast({
          message: 'Speech failed.',
          tone: 'error',
          action: 'retry-speech',
        });
        escape();
        await settle();
        expect(byId('chat-voice-alert')?.textContent).toContain(
          'Speech failed.',
        );
        expect(byId('chat-voice-alert-action')?.textContent).toContain(
          'Retry voice',
        );
        expect(field().value).toBe(older);
      },
    );

    it('Escape cancels a part that has no text yet', async () => {
      await on('hands-free');
      await speakClip(session());
      await settle();
      expect(session().store.draft().pendingClips).toBe(1);
      escape();
      await settle();
      expect(session().store.draft().pendingClips).toBe(0);
      rpc.transcriptions[0]('late');
      await settle();
      expect(field().value).toBe('');
    });

    it('does not cancel a message that is going out', async () => {
      await on('hands-free');
      let accept: (value: object) => void = () => undefined;
      chat.sendOrQueueMessage.mockReturnValueOnce(
        new Promise((resolve) => (accept = resolve)),
      );
      await speakClip(session());
      rpc.transcriptions[0]('on its way');
      await settle();
      const cancel = byId('chat-voice-cancel-draft');
      const cancelDraft = jest.spyOn(session().loop, 'cancelDraft');
      void session().loop.finishDraft();
      expect(session().store.micState()).toBe('sending');
      // The button is still on screen until the next render.
      cancel?.click();
      expect(cancelDraft).not.toHaveBeenCalled();
      accept({ success: true });
      await settle();
      expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
    });

    describe('the user comes back while a hands-free message still goes out', () => {
      let accept: (value: object) => void = () => undefined;

      /** The tab was left during the send, so the loop paused; the send runs on. */
      async function returnedDuringSend(): Promise<void> {
        await on('hands-free');
        type('typed');
        await settle();
        chat.sendOrQueueMessage.mockReturnValueOnce(
          new Promise((resolve) => (accept = resolve)),
        );
        await speakClip(session());
        rpc.transcriptions[0]('dictated');
        await settle();
        void session().loop.finishDraft();
        await settle();
        expect(session().store.micState()).toBe('sending');
        activeTabId.set('b');
        await settle();
        activeTabId.set('a');
        await settle();
        expect(session().store.micState()).toBe('hands-free-paused');
        expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
      }

      it('keeps the field read-only', async () => {
        await returnedDuringSend();
        expect(field().readOnly).toBe(true);
      });

      it('keeps text typed meanwhile out of the draft that is going out', async () => {
        await returnedDuringSend();
        type('typed dictated oops');
        await settle();
        expect(session().store.draft().text).toBe('typed dictated');
      });

      it('does nothing on Escape and Cancel and offers no Undo', async () => {
        await returnedDuringSend();
        const cancelDraft = jest.spyOn(session().loop, 'cancelDraft');
        // The orb and the buttons reach the same action as the key.
        (
          fixture.componentInstance as unknown as {
            onVoiceAction(action: string): void;
          }
        ).onVoiceAction('cancelDraft');
        escape();
        document.body.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
        );
        byId('chat-voice-cancel-draft')?.click();
        await settle();
        expect(cancelDraft).not.toHaveBeenCalled();
        expect(session().store.toast()?.action).toBeUndefined();
        expect(field().value).toBe('typed dictated');
      });

      it('shows an empty field and sends once when the send is accepted', async () => {
        await returnedDuringSend();
        const cancelDraft = jest.spyOn(session().loop, 'cancelDraft');
        escape();
        accept({ success: true });
        await settle();
        expect(cancelDraft).not.toHaveBeenCalled();
        expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
        expect(field().value).toBe('');
        expect(field().readOnly).toBe(false);
        expect(session().store.draft().text).toBe('');
        expect(session().store.toast()?.action).toBeUndefined();
      });

      it('gives the text back, editable, when the send fails', async () => {
        await returnedDuringSend();
        accept({
          success: false,
          errorCode: SESSION_FOLDER_UNAVAILABLE_CODE,
        });
        await settle();
        expect(field().value).toBe('typed dictated');
        expect(field().readOnly).toBe(false);
        type('typed dictated again');
        await settle();
        expect(session().store.draft().text).toBe('typed dictated again');
      });

      describe('a tap on the orb before the send ends', () => {
        const orb = async () => {
          byId('orb-button')?.click();
          await settle();
        };

        it('opens no microphone while the send runs, however often it is tapped', async () => {
          await returnedDuringSend();
          await orb();
          await orb();
          // The shortcut is the same tap.
          space('keydown');
          space('keyup');
          await settle();
          expect(devices.start).toHaveBeenCalledTimes(1);
          expect(session().store.captureOpen()).toBe(false);
          expect(session().store.micState()).toBe('hands-free-paused');
          expect(session().store.toast()?.message).toBe(
            'Ptah listens when the message is sent.',
          );
        });

        it('listens once, with an empty draft, when the send is accepted', async () => {
          await returnedDuringSend();
          await orb();
          await orb();
          accept({ success: true });
          await settle();
          expect(devices.start).toHaveBeenCalledTimes(2);
          expect(session().store.micState()).toBe('hands-free-listening');
          expect(session().store.draft().text).toBe('');
          expect(field().value).toBe('');
          expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
        });

        it('does not listen when the send fails, and gives the text back', async () => {
          await returnedDuringSend();
          await orb();
          accept({
            success: false,
            errorCode: SESSION_FOLDER_UNAVAILABLE_CODE,
          });
          await settle();
          expect(devices.start).toHaveBeenCalledTimes(1);
          expect(session().store.captureOpen()).toBe(false);
          expect(field().value).toBe('typed dictated');
        });

        it('does not listen after a retry that the user starts later', async () => {
          await returnedDuringSend();
          await orb();
          accept({
            success: false,
            errorCode: SESSION_FOLDER_UNAVAILABLE_CODE,
          });
          await settle();
          byId('chat-voice-alert-action')?.click();
          await settle();
          expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(2);
          expect(devices.start).toHaveBeenCalledTimes(1);
          expect(session().store.captureOpen()).toBe(false);
        });

        it('does not listen when voice is turned off before the send ends', async () => {
          await returnedDuringSend();
          await orb();
          await toggle();
          accept({ success: true });
          await settle();
          expect(devices.start).toHaveBeenCalledTimes(1);
          expect(TestBed.inject(ChatVoiceRegistry).activeFor('a')).toBeNull();
        });

        it('forgets the tap when the user leaves again before the send ends', async () => {
          await returnedDuringSend();
          await orb();
          activeTabId.set('b');
          await settle();
          activeTabId.set('a');
          await settle();
          accept({ success: true });
          await settle();
          expect(devices.start).toHaveBeenCalledTimes(1);
          expect(session().store.captureOpen()).toBe(false);
          // A new tap now listens at once.
          await orb();
          expect(devices.start).toHaveBeenCalledTimes(2);
        });
      });
    });

    it('says why a mode change is refused and keeps the failed part', async () => {
      await on('ptt');
      space('keydown');
      await settle();
      await speakClip(session());
      void session().loop.finishDraft();
      rpc.transcriptions[0](null);
      await settle();
      expect(byId('chat-voice-failed-clip')).not.toBeNull();
      option('tap')?.click();
      await settle();
      expect(byId('chat-voice-failed-clip')).not.toBeNull();
      expect(byId('chat-voice-alert')?.textContent).toContain(
        'Retry or remove the last part first.',
      );
      expect(option('ptt')?.getAttribute('aria-pressed')).toBe('true');
    });

    it('shows no mode buttons on a paired phone and stays on tap', async () => {
      vscode.isRemoteClient = true;
      await on('hands-free');
      expect(option('tap')).toBeNull();
      expect(session().store.micMode()).toBe('tap');
      expect(session().store.micState()).toBe('narrating');
    });

    it('pauses and resumes hands-free with the orb', async () => {
      await on('hands-free');
      expect(session().store.micState()).toBe('hands-free-listening');
      byId('orb-button')?.click();
      await settle();
      expect(session().store.micState()).toBe('hands-free-paused');
      expect(session().store.captureOpen()).toBe(false);
      byId('orb-button')?.click();
      await settle();
      expect(session().store.captureOpen()).toBe(true);
    });
  });

  describe('compact viewport layout', () => {
    const stripChips = () =>
      byId('composer-top-strip')?.querySelector('ptah-mcp-status-chip') ?? null;
    const statusLine = () => query('.ptah-composer-status-line');

    it('keeps the status line under the card on a wide viewport', async () => {
      configure();
      await create();
      expect(statusLine()).not.toBeNull();
      expect(stripChips()).toBeNull();
    });

    it('moves MCP and peer send into the top strip and drops the status row', async () => {
      configure();
      TestBed.overrideProvider(LayoutBreakpointService, {
        useValue: { isCompact: signal(true) },
      });
      await create();
      expect(statusLine()).toBeNull();
      expect(stripChips()).not.toBeNull();
      expect(
        byId('composer-top-strip')?.querySelector('ptah-peer-session-send'),
      ).not.toBeNull();
      expect(
        byId('composer-top-strip')?.querySelector(
          '[data-testid="chat-live-voice-toggle"]',
        ),
      ).not.toBeNull();
    });

    it('keeps the compact strip out of the fold fade and one row for the toolbar', async () => {
      configure();
      TestBed.overrideProvider(LayoutBreakpointService, {
        useValue: { isCompact: signal(true) },
      });
      await create();
      const strip = byId('composer-top-strip');
      // The peer dialog is inline, so no faded ancestor may hold it.
      expect(strip?.classList.contains('ptah-fold-fade')).toBe(false);
      expect(
        byId('chat-live-voice-toggle')?.classList.contains('ptah-fold-fade'),
      ).toBe(true);
      // The workspace hint is hidden by the compact variant; the top bar names it.
      expect(
        byId('composer-workspace-hint')?.classList.contains('compact:hidden'),
      ).toBe(true);
      expect(
        query('.ptah-composer-toolbar')?.classList.contains(
          'compact:min-[360px]:!flex-nowrap',
        ),
      ).toBe(true);
    });

    it('keeps MCP and peer send reachable in the folded bar, not in the inert card strip', async () => {
      configure();
      TestBed.overrideProvider(LayoutBreakpointService, {
        useValue: { isCompact: signal(true) },
      });
      await create();
      expect(stripChips()).not.toBeNull();
      await toggle();
      session().loop.cancelDraft();
      tabs.tabs.set([
        { id: 'a', status: 'streaming' },
        { id: 'b', status: 'loaded' },
      ]);
      await settle();
      expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(true);
      const bar = byId('composer-compact-bar');
      expect(bar?.querySelector('ptah-mcp-status-chip')).not.toBeNull();
      expect(bar?.querySelector('ptah-peer-session-send')).not.toBeNull();
      expect(stripChips()).toBeNull();
      expect(
        byId('composer-top-strip')?.querySelector('ptah-peer-session-send'),
      ).toBeNull();
    });

    describe('open peer dialog with the real control', () => {
      const layoutCompact = signal(true);
      const dialogs = () =>
        (fixture.nativeElement as HTMLElement).querySelectorAll(
          '[data-testid="peer-session-send-dialog"]',
        );
      const messageField = () =>
        byId<HTMLTextAreaElement>('peer-session-message-input');

      async function foldAndOpenPeerDialog(
        how: 'plain' | 'keyboard' | 'pointer' | 'none' = 'plain',
      ): Promise<void> {
        layoutCompact.set(true);
        configure({ realPeer: true });
        TestBed.overrideProvider(LayoutBreakpointService, {
          useValue: { isCompact: layoutCompact },
        });
        TestBed.inject(SessionMcpStatusRegistry).record('a', {
          servers: [
            { name: 'one', status: 'connected' },
            { name: 'two', status: 'failed' },
          ],
          notices: [],
        });
        await create();
        tabs.tabs.set([
          { id: 'a', status: 'streaming' },
          { id: 'b', status: 'loaded' },
        ]);
        await settle();
        expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(true);
        // Both real controls are in the folded bar.
        expect(
          byId('composer-compact-bar')?.querySelector(
            'ptah-mcp-status-chip button',
          )?.textContent,
        ).toContain('1/2');
        const trigger = byId(
          'composer-compact-bar',
        )?.querySelector<HTMLElement>(
          '[data-testid="peer-session-send-trigger"]',
        );
        expect(trigger).toBeTruthy();
        if (how === 'none') {
          // Folded and closed: nothing to open.
        } else if (how === 'keyboard') {
          // Enter on a focused button is a click with no pointer detail.
          trigger?.focus();
          expect(document.activeElement).toBe(trigger);
          trigger?.click();
        } else if (how === 'pointer') {
          trigger?.dispatchEvent(
            new MouseEvent('click', { bubbles: true, detail: 1 }),
          );
        } else {
          trigger?.click();
        }
        await settle();
      }

      /** One dialog, in the named place, holding the draft, focus and no inert. */
      function expectUsableDialogIn(place: HTMLElement | null): void {
        expect(place).toBeTruthy();
        expect(dialogs().length).toBe(1);
        expect(
          place?.querySelector('[data-testid="peer-session-send-dialog"]'),
        ).toBeTruthy();
        expect(messageField()?.value).toBe('a draft for the peer');
        expect(document.activeElement).toBe(messageField());
        expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(false);
      }

      it('unfolds the composer under the dialog and keeps one usable dialog across the 640 px crossing', async () => {
        await foldAndOpenPeerDialog();
        // The open dialog is an overlay: the composer unfolds, so the dialog
        // is not inert.
        expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(false);
        expect(dialogs().length).toBe(1);

        // The user is typing in the dialog.
        messageField()!.focus();
        messageField()!.value = 'a draft for the peer';
        messageField()!.dispatchEvent(new Event('input'));
        await settle();
        expect(document.activeElement).toBe(messageField());

        layoutCompact.set(false);
        await settle();
        expectUsableDialogIn(query('.ptah-composer-status-line'));

        layoutCompact.set(true);
        await settle();
        expectUsableDialogIn(byId('composer-top-strip'));
      });

      it('keeps keyboard focus after the unfold: into the message field, and back to the trigger on Escape', async () => {
        await foldAndOpenPeerDialog('keyboard');
        const dialog = query('[data-testid="peer-session-send-dialog"]');
        expect(dialogs().length).toBe(1);
        // The unfold replaced the focused trigger: focus is in the dialog.
        expect(document.activeElement).toBe(messageField());
        expect(dialog?.contains(document.activeElement)).toBe(true);

        messageField()!.dispatchEvent(
          new KeyboardEvent('keydown', {
            key: 'Escape',
            bubbles: true,
            cancelable: true,
          }),
        );
        await settle();
        expect(dialogs().length).toBe(0);
        // Keyboard focus is back on the visible trigger. The composer holds
        // focus, so it stays unfolded around it (not inert).
        const active = document.activeElement as HTMLElement | null;
        expect(active?.getAttribute('data-testid')).toBe(
          'peer-session-send-trigger',
        );
        expect(active?.closest('[inert]')).toBeNull();
      });

      it('opens from a pointer or touch tap without moving focus into the dialog (no phone keyboard)', async () => {
        await foldAndOpenPeerDialog('pointer');
        expect(dialogs().length).toBe(1);
        expect(document.activeElement).not.toBe(messageField());
        expect(
          query('[data-testid="peer-session-send-dialog"]')?.contains(
            document.activeElement,
          ),
        ).toBe(false);
      });

      describe('in a phone viewport (below 480 px)', () => {
        const toolbarEl = () => query('.ptah-composer-toolbar');
        const peerControls = () =>
          (fixture.nativeElement as HTMLElement).querySelectorAll(
            'ptah-peer-session-send',
          );

        /** One dialog, inside the open tray, with no second peer control. */
        function expectDialogInOpenTray(): void {
          expect(toolbarEl()?.hasAttribute('data-options-open')).toBe(true);
          expect(dialogs().length).toBe(1);
          expect(
            byId('composer-options-extras')?.querySelector(
              '[data-testid="peer-session-send-dialog"]',
            ),
          ).toBeTruthy();
          expect(peerControls().length).toBe(1);
        }

        it('keeps one peer control, in the bar, while folded', async () => {
          phone.set(true);
          await foldAndOpenPeerDialog('none');
          expect(peerControls().length).toBe(1);
          expect(
            byId('composer-compact-bar')?.querySelector(
              'ptah-peer-session-send',
            ),
          ).toBeTruthy();
        });

        it('opens the tray with a dialog opened by pointer from the folded bar', async () => {
          phone.set(true);
          await foldAndOpenPeerDialog('pointer');
          expectDialogInOpenTray();
        });

        it('opens the tray with a dialog opened by keyboard from the folded bar', async () => {
          phone.set(true);
          await foldAndOpenPeerDialog('keyboard');
          expectDialogInOpenTray();
        });

        it('keeps one dialog and opens the tray when the viewport crosses 480 px with the dialog open', async () => {
          // Above the line the dialog is in the top strip and there is no tray.
          await foldAndOpenPeerDialog('pointer');
          expect(dialogs().length).toBe(1);
          expect(toolbarEl()?.hasAttribute('data-options-open')).toBe(false);

          phone.set(true);
          await settle();
          expectDialogInOpenTray();

          phone.set(false);
          await settle();
          expect(dialogs().length).toBe(1);
          expect(
            byId('composer-top-strip')?.querySelector(
              '[data-testid="peer-session-send-dialog"]',
            ),
          ).toBeTruthy();
          expect(toolbarEl()?.hasAttribute('data-options-open')).toBe(false);
        });
      });

      it('folds the composer again once the dialog closes', async () => {
        await foldAndOpenPeerDialog('pointer');
        expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(false);
        byId('peer-session-cancel-btn')?.click();
        await settle();
        expect(dialogs().length).toBe(0);
        expect(byId('chat-composer-full')?.hasAttribute('inert')).toBe(true);
      });
    });
  });
});
