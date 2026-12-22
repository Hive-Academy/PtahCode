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
  VSCodeService,
} from '@ptah-extension/core';
import {
  CommandCenterSendLockService,
  TabManagerService,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import { PtahIconButtonDirective } from '@ptah-extension/ui';
import { ComposerActivityDirective } from '../../../directives/composer-activity.directive';
import { CHAT_LIVE_VOICE } from '../../../services/chat-voice/chat-live-voice.flag';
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
import { ComposerInputController } from '../../../services/composer-input.controller';
import { FilePickerService } from '../../../services/file-picker.service';
import { SESSION_CONTEXT } from '../../../tokens/session-context.token';
import { ChatInputComponent } from './chat-input.component';
import { ChatVoiceStageComponent } from './chat-voice-stage.component';
import { ComposerTypeToExpandDirective } from './composer-type-to-expand.directive';

describe('ChatInputComponent live voice', () => {
  const activeTabId = signal<string | null>('a');
  const held = signal<string | null>(null);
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

  function configure(flag = true): void {
    TestBed.configureTestingModule({
      imports: [ChatInputComponent],
      providers: [
        provideZonelessChangeDetection(),
        { provide: CHAT_LIVE_VOICE, useValue: flag },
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
      ],
    }).overrideComponent(ChatInputComponent, {
      set: {
        imports: [
          ComposerActivityDirective,
          ComposerTypeToExpandDirective,
          PtahIconButtonDirective,
          ChatVoiceStageComponent,
        ],
        providers: [
          ComposerCompactStore,
          ComposerAttachmentsService,
          ComposerInputController,
        ],
        schemas: [CUSTOM_ELEMENTS_SCHEMA],
      },
    });
  }

  beforeEach(() => {
    activeTabId.set('a');
    held.set(null);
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

  it('shows no toggle with the flag off or outside Electron', async () => {
    configure(false);
    await create();
    expect(byId('chat-live-voice-toggle')).toBeNull();
    TestBed.resetTestingModule();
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
    expect(button?.getAttribute('aria-label')).toBe('Turn on live voice');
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
    speakClip(session());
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
    speakClip(session());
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
    speakClip(session());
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
    speakClip(session());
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
    speakClip(first);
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
});
