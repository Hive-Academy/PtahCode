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
import { VoiceOrbComponent } from '@ptah-extension/live-voice';
import { PtahIconButtonDirective } from '@ptah-extension/ui';
import { ComposerActivityDirective } from '../../../directives/composer-activity.directive';
import { ChatVoiceRegistry } from '../../../services/chat-voice/chat-voice-registry.service';
import {
  speakClip,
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
import { ComposerRestoreService } from '../../../services/composer-restore.service';
import { ComposerInputController } from '../../../services/composer-input.controller';
import { FilePickerService } from '../../../services/file-picker.service';
import { SESSION_CONTEXT } from '../../../tokens/session-context.token';
import { ChatInputComponent } from './chat-input.component';
import { ChatVoiceStageComponent } from './chat-voice-stage.component';
import { ComposerTypeToExpandDirective } from './composer-type-to-expand.directive';

describe('ChatInputComponent live voice', () => {
  const activeTabId = signal<string | null>('a');
  const held = signal<string | null>(null);
  const pageActive = signal(true);
  let tabs: ReturnType<typeof voiceTabs>;
  let rpc: ReturnType<typeof voiceRpc>;
  let devices: ReturnType<typeof stubVoiceDevices>;
  let fixture: ComponentFixture<ChatInputComponent>;
  const appState = { setCurrentView: jest.fn() };
  const vscode = { isElectron: true, config: () => ({ workspaceRoot: '' }) };
  const chat = {
    activeTab: signal(null),
    currentSessionId: signal(null),
    queueRestoreContent: signal(null),
    permissionRequests: signal([]),
    questionRequests: signal([]),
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
          useValue: { fetchError: signal(null), workspaceFiles: signal([]) },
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
    appState.setCurrentView.mockClear();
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

  it('keeps one session and its draft across a tab switch', async () => {
    configure();
    await create();
    await toggle();
    const first = session();
    activeTabId.set('b');
    await settle();
    expect(byId('chat-voice-stage')).toBeNull();
    expect(first.store.voiceActive()).toBe(true);
    await speakClip(first);
    rpc.transcriptions[0]('said while away');
    await settle();
    expect(field().value).toBe('');
    activeTabId.set('a');
    await settle();
    expect(session()).toBe(first);
    expect(field().value).toBe('said while away');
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

  describe('text and files that change around a voice send', () => {
    const restore = (tabId: string, text: string) =>
      TestBed.inject(ComposerRestoreService).restore(tabId, [text]);

    it('joins a withdrawn follow-up to the voice draft of its tab', async () => {
      configure();
      await create();
      await toggle();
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

    it('Escape drops all words of the capture, also those from before a tab switch', async () => {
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
      expect(field().value).toBe('typed');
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
        how: 'plain' | 'keyboard' | 'pointer' = 'plain',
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
        if (how === 'keyboard') {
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
