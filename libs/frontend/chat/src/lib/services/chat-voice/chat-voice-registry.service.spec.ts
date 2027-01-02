import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

jest.mock('ngx-markdown', () => ({
  MarkdownModule: class MarkdownModule {},
  MarkdownComponent: class MarkdownComponent {},
  provideMarkdown: () => [],
}));

import {
  BotTabStateStore,
  ConfirmationDialogService,
  CommandCenterSendLockService,
  TabManagerService,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import {
  AppStateManager,
  ClaudeRpcService,
  type CommandMicMode,
  VSCodeService,
} from '@ptah-extension/core';
import { QUEUED_STREAMING_STATE } from '@ptah-extension/chat-streaming';
import { CaptureError, PcmCapture } from '@ptah-extension/live-voice';
import { ChatStore } from '../chat.store';
import { BotTabSyncService } from '../bot-tab-sync.service';
import { ComposerDraftStore } from '../composer-draft.store';
import { ComposerRestoreService } from '../composer-restore.service';
import {
  REMOTE_DEVICE_TOKEN_STORAGE_KEY,
  RemoteDraftStorage,
} from '../remote-draft-storage';
import { SessionFolderUnavailableStore } from '../message-sender.service';
import {
  type ChatVoiceComposer,
  ChatVoiceRegistry,
} from './chat-voice-registry.service';
import {
  speakClip,
  stubVoiceDevices,
  voiceRpc,
  voiceTabs,
} from './testing/chat-voice.testing';

const flush = async () => {
  for (let i = 0; i < 4; i++) {
    TestBed.tick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  }
};

function setup(
  options: {
    isElectron?: boolean;
    isRemoteClient?: boolean;
    micMode?: CommandMicMode;
  } = {},
) {
  const devices = stubVoiceDevices();
  const rpc = voiceRpc();
  const tabs = voiceTabs([
    { id: 'a', status: 'loaded', claudeSessionId: 'sa' },
    { id: 'b', status: 'loaded', claudeSessionId: 'sb' },
  ]);
  const held = signal<string | null>(null);
  const permissions = signal<object[]>([]);
  const questions = signal<object[]>([]);
  const chat = {
    permissionRequests: permissions,
    questionRequests: questions,
    handleQuestionResponse: jest.fn(),
    sendOrQueueMessage: jest.fn().mockResolvedValue({ success: true }),
  };
  const dialogs = new ConfirmationDialogService();
  const confirm = jest.spyOn(dialogs, 'confirm').mockResolvedValue(true);
  const setCurrentView = jest.fn();
  const micMode = signal<CommandMicMode>(options.micMode ?? 'tap');
  const preset = signal<'fast' | 'normal' | 'patient'>('normal');
  const appState = {
    setCurrentView,
    chatMicMode: micMode.asReadonly(),
    setChatMicMode: jest.fn((mode: CommandMicMode) => {
      micMode.set(mode);
      return true;
    }),
    commandCenterHandsFreePreset: preset.asReadonly(),
  };
  const folder = { forTab: jest.fn((): string | null => null) };
  // The chat layer holds back the state of a tab nobody sees; this is its queue.
  const queuedRevision = signal(0);
  const queuedStates = new Map<string, unknown>();
  const queued = (tabId: string, state: unknown) => {
    queuedStates.set(tabId, state);
    queuedRevision.update((revision) => revision + 1);
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: QUEUED_STREAMING_STATE,
        useValue: {
          queuedRevision,
          queuedState: (tabId: string) => queuedStates.get(tabId),
        },
      },
      { provide: TabManagerService, useValue: tabs },
      { provide: ChatStore, useValue: chat },
      { provide: ClaudeRpcService, useValue: rpc },
      { provide: ConfirmationDialogService, useValue: dialogs },
      { provide: AppStateManager, useValue: appState },
      {
        provide: CommandCenterSendLockService,
        useValue: { isHeld: (id: string) => held() === id },
      },
      { provide: SessionFolderUnavailableStore, useValue: folder },
      {
        provide: VSCodeService,
        useValue: {
          isElectron: options.isElectron ?? true,
          isRemoteClient: options.isRemoteClient ?? false,
        },
      },
    ],
  });
  const registry = TestBed.inject(ChatVoiceRegistry);
  const owner = TestBed.inject(VoiceOwnerService);
  const drafts = TestBed.inject(ComposerDraftStore);
  const spoken = () =>
    rpc.call.mock.calls
      .filter(([method]) => method === 'voice:synthesize')
      .map((args) => (args as unknown as [string, { text: string }])[1].text);
  return {
    registry,
    queued,
    owner,
    drafts,
    rpc,
    tabs,
    held,
    permissions,
    questions,
    chat,
    folder,
    confirm,
    dialogs,
    setCurrentView,
    appState,
    preset,
    devices,
    spoken,
  };
}

describe('ChatVoiceRegistry', () => {
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
  });

  it('never starts outside Electron', async () => {
    const { registry, devices, rpc } = setup({ isElectron: false });
    expect(registry.available).toBe(false);
    expect(await registry.turnOn('a', () => '')).toBe('cancelled');
    expect(rpc.call).not.toHaveBeenCalled();
    expect(devices.start).not.toHaveBeenCalled();
  });

  it('is off at start and opens the microphone only for the tab turned on', async () => {
    const { registry, owner, devices } = setup();
    expect(registry.activeFor('a')).toBeNull();
    expect(await registry.turnOn('a', () => 'typed')).toBe('on');
    expect(owner.owner()).toMatchObject({ surface: 'chat', tabId: 'a' });
    expect(devices.start).toHaveBeenCalledTimes(1);
    expect(registry.activeFor('a')?.store.draft().text).toBe('typed');
    expect(registry.activeFor('b')).toBeNull();
    await flush();
    expect(owner.presence()).toMatchObject({
      ownerTabId: 'a',
      state: 'listening',
      micOpen: true,
    });
  });

  it('refuses before it claims: no provider, or a Command Center hold', async () => {
    const { registry, owner, held, rpc, devices } = setup();
    held.set('a');
    expect(await registry.turnOn('a', () => '')).toBe('send-locked');
    held.set(null);
    rpc.state.ready = false;
    expect(await registry.turnOn('a', () => '')).toBe('no-provider');
    expect(registry.providerReady()).toBe(false);
    expect(owner.owner()).toBeNull();
    expect(devices.start).not.toHaveBeenCalled();
  });

  it('moves the voice between chat tabs and keeps the first draft as text', async () => {
    const { registry, owner, drafts } = setup();
    await registry.turnOn('a', () => 'half a thought');
    const first = registry.activeFor('a');
    await registry.turnOn('b', () => '');
    await flush();
    expect(registry.activeFor('a')).toBeNull();
    expect(first?.store.voiceActive()).toBe(false);
    expect(owner.owner()?.tabId).toBe('b');
    expect(registry.activeFor('b')?.store.captureOpen()).toBe(true);
    expect(drafts.get('a')?.text).toBe('half a thought');
  });

  it('gives the voice to the Command Center and takes it back', async () => {
    const { registry, owner } = setup();
    const release = jest.fn(async () => undefined);
    await registry.turnOn('a', () => '');
    await owner.claim('command-center', 'cc', {
      toggleMute: jest.fn(),
      release,
    });
    await flush();
    expect(registry.activeFor('a')).toBeNull();
    await registry.turnOn('a', () => '');
    await flush();
    expect(release).toHaveBeenCalledWith('preempted');
    expect(registry.activeFor('a')?.store.captureOpen()).toBe(true);
  });

  it('keeps the stage and gives up the claim when the microphone is denied', async () => {
    const { registry, owner, devices } = setup();
    devices.start.mockRejectedValueOnce(new CaptureError('denied'));
    await registry.turnOn('a', () => 'kept');
    await flush();
    const session = registry.activeFor('a');
    expect(session?.store.voiceError()?.kind).toBe('mic-denied');
    expect(session?.store.draft().text).toBe('kept');
    expect(owner.owner()).toBeNull();
    // It holds no claim, so only the new owner can end it.
    await owner.claim('command-center', 'cc', {
      toggleMute: jest.fn(),
      release: async () => undefined,
    });
    await flush();
    expect(registry.activeFor('a')).toBeNull();
  });

  it('lands words still in transcription after live voice is turned off, unsent', async () => {
    const { registry, drafts, rpc, chat } = setup();
    await registry.turnOn('a', () => 'one');
    const session = registry.activeFor('a');
    if (!session) throw new Error('live voice is off');
    await speakClip(session);
    await registry.turnOff();
    await flush();
    expect(registry.activeFor('a')).toBeNull();
    expect(registry.sessionFor('a')).toBe(session);
    rpc.transcriptions[0]('two');
    await flush();
    expect(registry.sessionFor('a')).toBeNull();
    expect(drafts.get('a')?.text).toBe('one two');
    expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
  });

  it('drops the session and its draft when the tab closes', async () => {
    const { registry, owner, tabs, drafts } = setup();
    await registry.turnOn('a', () => 'gone');
    tabs.close('a');
    await flush();
    expect(registry.sessionFor('a')).toBeNull();
    expect(owner.owner()).toBeNull();
    expect(drafts.get('a')).toBeUndefined();
  });

  it('closes the microphone when the workspace of its tab is removed', async () => {
    const { registry, rpc, owner, tabs } = setup();
    await registry.turnOn('a', () => 'gone');
    const session = registry.activeFor('a');
    if (!session) throw new Error('Live voice is off.');
    tabs.removeWorkspace(['b']);
    await flush();
    expect(registry.activeFor('a')).toBe(session);

    tabs.removeWorkspace(['a']);
    await flush();
    expect(registry.sessionFor('a')).toBeNull();
    expect(owner.owner()).toBeNull();
    expect(session.store.captureOpen()).toBe(false);
    await speakClip(session);
    expect(rpc.transcriptions).toHaveLength(0);
  });

  it('drops words still in transcription when their workspace is removed', async () => {
    const { registry, rpc, tabs, drafts, chat } = setup();
    await registry.turnOn('a', () => '');
    const session = registry.activeFor('a');
    if (!session) throw new Error('Live voice is off.');
    await speakClip(session);
    await registry.turnOff();
    expect(registry.sessionFor('a')).toBe(session);
    tabs.removeWorkspace(['a']);
    await flush();
    expect(registry.sessionFor('a')).toBeNull();
    rpc.transcriptions[0]('late words');
    await flush();
    expect(drafts.get('a')).toBeUndefined();
    expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
  });

  it('speaks each reply that finishes while on, and no older one', async () => {
    const { registry, tabs, spoken } = setup();
    tabs.finishTurn('a', 'Old reply.');
    await registry.turnOn('a', () => '');
    await registry.activeFor('a')?.loop.finishDraft();
    await flush();
    expect(spoken()).toEqual([]);
    tabs.finishTurn('b', 'Another session.');
    tabs.finishTurn('a', 'First reply.');
    await flush();
    tabs.finishTurn('a', 'Second reply.');
    await flush();
    expect(spoken()).toEqual(['First reply.', 'Second reply.']);
  });

  it('reports a failed turn but not one the user stopped', async () => {
    const { registry, tabs } = setup();
    await registry.turnOn('a', () => '');
    const store = registry.activeFor('a')?.store;
    registry.markStopped('a', true);
    tabs.finishTurn('a', '', { classification: 'error' });
    await flush();
    expect(store?.voiceError()).toBeNull();
    tabs.finishTurn('a', '', { classification: 'error' });
    await flush();
    expect(store?.voiceError()?.kind).toBe('chat');
  });

  it('sends for a tab with no composer on screen and clears its stored draft', async () => {
    const { registry, chat, drafts } = setup();
    drafts.save('a', { text: 'send me', files: [], images: [] });
    await registry.turnOn('a', () => 'send me');
    const result = await registry.activeFor('a')?.loop.finishDraft();
    expect(result).toBe('sent');
    expect(chat.sendOrQueueMessage).toHaveBeenCalledWith(
      'send me',
      expect.objectContaining({ tabId: 'a' }),
    );
    expect(drafts.get('a')).toBeUndefined();
    expect(registry.activeFor('a')?.store.draft().text).toBe('');
  });

  it('keeps the draft when the session folder is missing', async () => {
    const { registry, chat, folder } = setup();
    folder.forTab.mockReturnValue('Folder is missing');
    await registry.turnOn('a', () => 'keep');
    const session = registry.activeFor('a');
    expect(await session?.loop.finishDraft()).toBe('failed');
    expect(session?.store.sendError()).toBe('failed');
    expect(session?.store.draft().text).toBe('keep');
    expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
  });

  it('keeps the draft when the send is refused while the tab moves to a new chat', async () => {
    const { registry, chat, drafts } = setup();
    drafts.save('a', { text: 'keep', files: [], images: [] });
    await registry.turnOn('a', () => 'keep');
    chat.sendOrQueueMessage.mockResolvedValueOnce({
      success: false,
      keepDraft: true,
    });
    const session = registry.activeFor('a');
    expect(await session?.loop.finishDraft()).toBe('failed');
    expect(session?.store.draft().text).toBe('keep');
    expect(drafts.get('a')?.text).toBe('keep');
  });

  describe('a bot tab with no composer on screen', () => {
    const bot = {
      botId: 'bot-1',
      botName: 'Helper',
      workspaceRoot: '/ws',
      conversationId: 'conversation-1',
    };
    async function openBot() {
      const harness = setup();
      harness.tabs.tabs.update((all) =>
        all.map((tab) => (tab.id === 'a' ? { ...tab, bot } : tab)),
      );
      harness.drafts.save('a', { text: 'keep', files: [], images: [] });
      await harness.registry.turnOn('a', () => 'keep');
      return harness;
    }

    it.each(['disabled', 'archived', 'deleted'] as const)(
      'sends nothing and keeps the draft while the bot is %s',
      async (reason) => {
        const { registry, chat, drafts } = await openBot();
        TestBed.inject(BotTabStateStore).markUnavailable(
          bot.conversationId,
          reason,
        );
        const session = registry.activeFor('a');
        expect(await session?.loop.finishDraft()).toBe('failed');
        expect(session?.store.sendError()).toBe('failed');
        expect(chat.sendOrQueueMessage).not.toHaveBeenCalled();
        expect(drafts.get('a')?.text).toBe('keep');
      },
    );

    it('marks a spoken message as voice, and a typed one not', async () => {
      const { registry, chat, rpc } = await openBot();
      const session = registry.activeFor('a');
      if (!session) throw new Error('live voice is off');
      expect(await session.loop.finishDraft()).toBe('sent');
      await speakClip(session);
      rpc.transcriptions[0]('spoken');
      await flush();
      expect(await session.loop.finishDraft()).toBe('sent');
      const [typed, spoken] = chat.sendOrQueueMessage.mock.calls;
      expect(typed[0]).toBe('keep');
      expect(typed[1]).not.toHaveProperty('voice');
      expect(spoken).toEqual([
        'spoken',
        expect.objectContaining({ voice: true }),
      ]);
    });

    describe('replaced by a rollover while its message is on the way', () => {
      const files = [{ path: '/ws/a.ts', name: 'a.ts' }] as never[];
      const images = [
        { id: 'i', name: 'a.png', data: 'x', mediaType: 'image/png' },
      ] as never[];

      /** Speaks a message, moves the bot to tab `next`, then runs `settle`. */
      async function rollOver(
        settle: (reply: {
          resolve: (value: unknown) => void;
          reject: (error: Error) => void;
        }) => void,
        words = 'spoken',
        options: { remoteWordsOnly?: boolean; otherText?: string } = {},
      ) {
        const harness = setup({ isRemoteClient: options.remoteWordsOnly });
        const { tabs, chat, rpc, registry, drafts } = harness;
        Object.assign(tabs, {
          activeTabId: () => 'b',
          activeWorkspacePath: '/ws',
          findBotTabByConversation: () =>
            tabs.tabs().find((tab) => 'bot' in tab) ?? null,
          rebindBotTab: ({ newTabId }: { newTabId: string }) => {
            tabs.tabs.update((all) =>
              all.map((tab) => ('bot' in tab ? { ...tab, id: newTabId } : tab)),
            );
            tabs.close('a');
            return true;
          },
        });
        Object.assign(harness.appState, { requestCanvasTab: jest.fn() });
        tabs.tabs.update((all) =>
          all.map((tab) => (tab.id === 'a' ? { ...tab, bot } : tab)),
        );
        if (!options.remoteWordsOnly)
          drafts.save('a', { text: '', files, images });
        await registry.turnOn('a', () => '');
        const session = registry.activeFor('a');
        if (!session) throw new Error('live voice is off');
        await speakClip(session);
        rpc.transcriptions[0](words);
        await flush();
        if (options.otherText)
          drafts.save('a', { text: options.otherText, files, images });
        let endSend: () => void = () => undefined;
        chat.sendOrQueueMessage.mockReturnValueOnce(
          new Promise((resolve, reject) => {
            endSend = () => settle({ resolve, reject });
          }),
        );
        const finished = session.loop.finishDraft();
        await flush();
        expect(chat.sendOrQueueMessage).toHaveBeenCalledWith(
          words,
          options.remoteWordsOnly
            ? expect.anything()
            : expect.objectContaining({
                files: [expect.anything()],
                images: [expect.anything()],
              }),
        );
        TestBed.inject(BotTabSyncService).apply({
          id: bot.conversationId,
          activeLink: { tabId: 'next', sessionId: 'sn' },
          phase: 'idle',
        } as never);
        await flush();
        expect(tabs.findTabByIdAcrossWorkspaces('a')).toBeNull();
        endSend();
        await finished;
        await flush();
        const restore = TestBed.inject(ComposerRestoreService);
        return {
          draft: drafts.get('next'),
          text: restore.pendingFor('next'),
          attachments: restore.pendingAttachmentsFor('next'),
        };
      }

      it('leaves nothing in the new tab when the message was accepted', async () => {
        expect(
          await rollOver(({ resolve }) => resolve({ success: true })),
        ).toEqual({ draft: undefined, text: null, attachments: null });
      });

      it('returns the words and attachments of a refused message to the new tab', async () => {
        expect(
          await rollOver(({ resolve }) => resolve({ success: false })),
        ).toEqual({
          draft: undefined,
          text: 'spoken',
          attachments: { files, images },
        });
      });

      it('returns them too when the send throws', async () => {
        expect(
          await rollOver(({ reject }) => reject(new Error('no host'))),
        ).toEqual({
          draft: undefined,
          text: 'spoken',
          attachments: { files, images },
        });
      });

      it('moves other unsent text, without the attachments that went out', async () => {
        expect(
          await rollOver(
            ({ resolve }) => resolve({ success: true }),
            'spoken',
            {
              otherText: 'other',
            },
          ),
        ).toEqual({
          draft: { text: 'other', files: [], images: [] },
          text: null,
          attachments: null,
        });
      });

      it('returns refused words beside other unsent text', async () => {
        expect(
          await rollOver(
            ({ resolve }) => resolve({ success: false }),
            'spoken',
            { otherText: 'other' },
          ),
        ).toEqual({
          draft: { text: 'other', files, images },
          text: 'spoken',
          attachments: null,
        });
      });

      it.each([
        [true, null],
        [false, 'spoken'],
      ])(
        'does not move the stored copy of words in flight from a paired browser (accepted: %s)',
        async (success, text) => {
          window.localStorage.setItem(
            REMOTE_DEVICE_TOKEN_STORAGE_KEY,
            'test-token',
          );
          try {
            expect(
              await rollOver(({ resolve }) => resolve({ success }), 'spoken', {
                remoteWordsOnly: true,
              }),
            ).toEqual({ draft: undefined, text, attachments: null });
          } finally {
            window.localStorage.clear();
          }
        },
      );

      it('does not return a refused /rollover', async () => {
        expect(
          await rollOver(
            ({ resolve }) => resolve({ success: false }),
            '/rollover',
          ),
        ).toEqual({ draft: undefined, text: null, attachments: null });
      });
    });

    it('keeps the draft when the host refuses the message', async () => {
      const { registry, chat, drafts } = await openBot();
      chat.sendOrQueueMessage.mockResolvedValueOnce({ success: false });
      const session = registry.activeFor('a');
      expect(await session?.loop.finishDraft()).toBe('failed');
      expect(session?.store.draft().text).toBe('keep');
      expect(drafts.get('a')?.text).toBe('keep');
    });
  });

  it('keeps the draft of a paired browser marked while its send is in flight', async () => {
    window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test-token');
    // Not `pagehide`: that also ends live voice.
    jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const stored = () => {
      document.dispatchEvent(new Event('visibilitychange'));
      return new RemoteDraftStorage().read('a');
    };
    try {
      const { registry, chat, drafts } = setup({ isRemoteClient: true });
      drafts.save('a', { text: 'keep', files: [], images: [] });
      await registry.turnOn('a', () => 'keep');
      expect(stored()).toBe('keep');
      let duringSend: string | undefined = 'not sent';
      chat.sendOrQueueMessage.mockImplementationOnce(async () => {
        duringSend = stored();
        return { success: false, keepDraft: true };
      });
      expect(await registry.activeFor('a')?.loop.finishDraft()).toBe('failed');
      expect(duringSend).toBe('keep');
      expect(stored()).toBe('keep');
    } finally {
      window.localStorage.clear();
    }
  });

  describe('what a paired browser keeps of a voice send', () => {
    beforeEach(() => {
      window.localStorage.setItem(REMOTE_DEVICE_TOKEN_STORAGE_KEY, 'test');
      // Not `pagehide`: that also ends live voice.
      jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    });
    afterEach(() => window.localStorage.clear());

    /** What a reload would restore if the browser discarded the page now. */
    const stored = () => {
      document.dispatchEvent(new Event('visibilitychange'));
      return new RemoteDraftStorage().read('a');
    };

    /** The composer left the tab with `use`; the voice draft is `use main`. */
    async function sending() {
      const harness = setup({ isRemoteClient: true });
      const { registry, chat, drafts } = harness;
      const files = [{ path: '/ws/a.ts', name: 'a.ts' } as never];
      drafts.save('a', { text: 'use', files, images: [] });
      await registry.turnOn('a', () => 'use main');
      expect(stored()).toBe('use');
      let settle: (outcome: object | Error) => void = () => undefined;
      chat.sendOrQueueMessage.mockReturnValueOnce(
        new Promise((resolve, reject) => {
          settle = (outcome) =>
            outcome instanceof Error ? reject(outcome) : resolve(outcome);
        }),
      );
      const session = registry.activeFor('a');
      if (!session) throw new Error('live voice is off');
      return {
        ...harness,
        files,
        session,
        finish: () => session.loop.finishDraft(),
        settle: (outcome: object | Error) => settle(outcome),
      };
    }

    function expectMarkReleased(drafts: ComposerDraftStore): void {
      drafts.save('a', { text: 'next', files: [], images: [] });
      expect(stored()).toBe('next');
    }

    it('the text marked during a send without a composer, and nothing after it', async () => {
      const { drafts, finish, settle } = await sending();
      const sent = finish();
      await flush();
      expect(stored()).toBe('use main');
      settle({ success: true });
      expect(await sent).toBe('sent');
      expect(stored()).toBeUndefined();
      expectMarkReleased(drafts);
    });

    it('marks a voice-only send with no prior draft until acceptance', async () => {
      const { registry, rpc, chat, drafts } = setup({ isRemoteClient: true });
      await registry.turnOn('a', () => '');
      const session = registry.activeFor('a');
      if (!session) throw new Error('live voice is off');
      await speakClip(session);
      rpc.transcriptions[0]('use main');
      await flush();
      expect(drafts.get('a')).toBeUndefined();
      let settle: (outcome: object) => void = () => undefined;
      chat.sendOrQueueMessage.mockReturnValueOnce(
        new Promise((resolve) => (settle = resolve)),
      );
      const sent = session.loop.finishDraft();
      await flush();
      expect(new RemoteDraftStorage().readDraft('a')).toMatchObject({
        text: 'use main',
        sending: true,
      });
      settle({ success: true });
      expect(await sent).toBe('sent');
      expect(stored()).toBeUndefined();
    });

    it('nothing when a composer showed the text for a moment during the send', async () => {
      const { drafts, finish, settle } = await sending();
      const sent = finish();
      await flush();
      // The user came back and left again: the composer saved the voice draft.
      drafts.save('a', { text: 'use main', files: [], images: [] });
      settle({ success: true });
      expect(await sent).toBe('sent');
      expect(drafts.get('a')).toBeUndefined();
      expect(stored()).toBeUndefined();
      expectMarkReleased(drafts);
    });

    describe('when the draft is saved again during an accepted send', () => {
      /** The draft that a new page load restores from the same storage. */
      const reloaded = () => {
        document.dispatchEvent(new Event('visibilitychange'));
        return TestBed.runInInjectionContext(
          () => new ComposerDraftStore(),
        ).restoreFor('a');
      };
      const file = (path: string) => ({ path, name: path }) as never;

      it.each([
        [
          'nothing of an unchanged draft',
          null,
          undefined,
          undefined,
          'use main',
        ],
        [
          'nothing of the same text with new lists of the same files',
          { text: 'use main', files: [file('/ws/a.ts')], images: [] },
          undefined,
          undefined,
          'use main',
        ],
        [
          'only the file added during the send',
          {
            text: 'use main',
            files: [file('/ws/a.ts'), file('/ws/b.ts')],
            images: [],
          },
          { text: '', files: [file('/ws/b.ts')], images: [] },
          undefined,
          'use main',
        ],
        [
          'a newer text',
          { text: 'newer', files: [], images: [] },
          { text: 'newer', files: [], images: [] },
          'newer',
          'newer',
        ],
      ])('%s', async (_name, saved, kept, keptText, duringText) => {
        const { drafts, finish, settle } = await sending();
        const sent = finish();
        await flush();
        if (saved) drafts.save('a', saved);
        // A newer text is stored at once, also while the send runs; the text
        // that is being sent is stored with its mark.
        expect(reloaded()?.text).toBe(duringText);
        settle({ success: true });
        expect(await sent).toBe('sent');
        expect(drafts.get('a')).toEqual(kept);
        expect(reloaded()?.text).toBe(keptText);
        expectMarkReleased(drafts);
      });

      it('a newer text when the composer that sent left meanwhile', async () => {
        const { registry, drafts, finish } = await sending();
        const unbind = registry.bindComposer('a', {
          // Like the real composer, it settles its own send.
          send: async (text) => {
            const revision = drafts.revisionOf('a');
            drafts.beginSend('a', [text]);
            unbind();
            drafts.save('a', { text: 'newer', files: [], images: [] });
            drafts.settleSend('a', { text, files: [], images: [] }, revision);
            drafts.endSend('a', [text]);
            return true;
          },
          takeDraft: jest.fn(),
          reportLostWords: jest.fn(),
          dropAttachments: jest.fn(),
        });
        expect(await finish()).toBe('sent');
        expect(drafts.get('a')?.text).toBe('newer');
        expect(reloaded()?.text).toBe('newer');
      });

      it.each([
        ['after the send', false],
        ['during the send', true],
      ])(
        'a newer text when live voice is turned off %s',
        async (_name, during) => {
          const { registry, drafts, finish, settle } = await sending();
          const sent = finish();
          await flush();
          drafts.save('a', { text: 'newer', files: [], images: [] });
          if (during) await registry.turnOff();
          settle({ success: true });
          await sent;
          await flush();
          if (!during) await registry.turnOff();
          expect(registry.sessionFor('a')).toBeNull();
          expect(drafts.get('a')?.text).toBe('newer');
          expect(reloaded()?.text).toBe('newer');
        },
      );

      it('nothing of a newer text that a composer took over and the user cancelled', async () => {
        const { registry, drafts, session, finish, settle } = await sending();
        const sent = finish();
        await flush();
        drafts.save('a', { text: 'newer', files: [], images: [] });
        settle({ success: true });
        await sent;
        const unbind = registry.bindComposer('a', {
          send: jest.fn(),
          takeDraft: jest.fn(),
          reportLostWords: jest.fn(),
          dropAttachments: jest.fn(),
        });
        session.loop.editDraft('newer', { restored: true });
        session.loop.cancelDraft();
        unbind();
        await registry.turnOff();
        expect(drafts.get('a')).toBeUndefined();
        expect(reloaded()).toBeUndefined();
      });

      it.each([
        ['an unchanged draft', undefined],
        ['a newer text', 'newer'],
      ])('nothing on the desktop: %s', async (_name, newer) => {
        const { registry, chat, drafts } = setup();
        drafts.save('a', { text: 'use', files: [], images: [] });
        await registry.turnOn('a', () => 'use');
        chat.sendOrQueueMessage.mockImplementationOnce(async () => {
          if (newer) drafts.save('a', { text: newer, files: [], images: [] });
          return { success: true };
        });
        expect(await registry.activeFor('a')?.loop.finishDraft()).toBe('sent');
        expect(drafts.get('a')?.text).toBe(newer);
        expect(reloaded()).toBeUndefined();
        expect(Object.keys(window.localStorage)).toEqual([
          REMOTE_DEVICE_TOKEN_STORAGE_KEY,
        ]);
      });
    });

    it.each([
      ['a kept draft', { success: false, keepDraft: true }],
      ['an error', new Error('offline')],
    ])('the whole text again after %s', async (_name, outcome) => {
      const { drafts, finish, settle } = await sending();
      const sent = finish();
      await flush();
      expect(stored()).toBe('use main');
      settle(outcome);
      expect(await sent).toBe('failed');
      // Read at once, as a hidden page is: no timer has run.
      expect(stored()).toBe('use main');
      expectMarkReleased(drafts);
    });

    it('the whole text when the send is refused before it starts', async () => {
      const { held, finish } = await sending();
      held.set('a');
      expect(await finish()).toBe('failed');
      expect(stored()).toBe('use main');
    });

    it('the stored text, not the failed words, when they do not build on it', async () => {
      const harness = setup({ isRemoteClient: true });
      const { registry, chat, drafts } = harness;
      drafts.save('a', { text: 'other note', files: [], images: [] });
      await registry.turnOn('a', () => 'use main');
      chat.sendOrQueueMessage.mockRejectedValueOnce(new Error('offline'));
      expect(await registry.activeFor('a')?.loop.finishDraft()).toBe('failed');
      expect(stored()).toBe('other note');
    });

    it('the stored text that the sent words do not build on, during and after an accepted send', async () => {
      const harness = setup({ isRemoteClient: true });
      const { registry, chat, drafts } = harness;
      drafts.save('a', { text: 'other note', files: [], images: [] });
      await registry.turnOn('a', () => 'use main');
      let settle: (outcome: object) => void = () => undefined;
      chat.sendOrQueueMessage.mockReturnValueOnce(
        new Promise((resolve) => (settle = resolve)),
      );
      const sent = registry.activeFor('a')?.loop.finishDraft();
      await flush();
      expect(stored()).toBe('other note');
      settle({ success: true });
      expect(await sent).toBe('sent');
      expect(drafts.get('a')?.text).toBe('other note');
      expect(stored()).toBe('other note');
      // The voice draft that is left empty does not erase it either.
      await registry.turnOff();
      expect(drafts.get('a')?.text).toBe('other note');
      expect(stored()).toBe('other note');
    });

    it('the attachments go out with the words, and the other note stays without them', async () => {
      const { registry, chat, drafts } = setup({ isRemoteClient: true });
      const file = { path: '/ws/a.ts', name: 'a.ts' } as never;
      drafts.save('a', { text: 'other note', files: [file], images: [] });
      await registry.turnOn('a', () => 'use main');
      expect(await registry.activeFor('a')?.loop.finishDraft()).toBe('sent');
      expect(chat.sendOrQueueMessage.mock.calls[0][1].files).toHaveLength(1);
      expect(drafts.get('a')).toEqual({
        text: 'other note',
        files: [],
        images: [],
      });
      expect(stored()).toBe('other note');
    });

    it('a stored text that only starts like the words is still another text', async () => {
      const { registry, drafts } = setup({ isRemoteClient: true });
      drafts.save('a', { text: 'use', files: [], images: [] });
      await registry.turnOn('a', () => 'user guide');
      expect(await registry.activeFor('a')?.loop.finishDraft()).toBe('sent');
      expect(drafts.get('a')?.text).toBe('use');
      expect(stored()).toBe('use');
    });

    it('a stored text in a script without spaces that the words continue goes with them', async () => {
      const { registry, drafts } = setup({ isRemoteClient: true });
      drafts.save('a', { text: '你好', files: [], images: [] });
      await registry.turnOn('a', () => '你好世界');
      expect(await registry.activeFor('a')?.loop.finishDraft()).toBe('sent');
      expect(drafts.get('a')).toBeUndefined();
      expect(stored()).toBeUndefined();
    });

    it('a newer edit, not the failed words, when the user typed during the send', async () => {
      const { drafts, finish, settle } = await sending();
      const sent = finish();
      await flush();
      drafts.save('a', { text: 'newer', files: [], images: [] });
      settle({ success: false, keepDraft: true });
      expect(await sent).toBe('failed');
      expect(stored()).toBe('newer');
    });

    it('nothing of the failed words when the tab closed during the send', async () => {
      const { tabs, finish, settle } = await sending();
      const sent = finish();
      await flush();
      tabs.tabs.update((all) => all.filter((tab) => tab.id !== 'a'));
      tabs.close('a');
      await flush();
      settle(new Error('offline'));
      expect(await sent).toBe('failed');
      expect(stored()).toBeUndefined();
    });

    it.each([
      ['nothing when the send succeeds', { success: true }, undefined],
      ['the whole text when it fails', new Error('offline'), 'use main'],
    ])(
      'after live voice is turned off during the send: %s',
      async (_name, outcome, kept) => {
        const { registry, drafts, finish, settle } = await sending();
        void finish();
        await flush();
        await registry.turnOff();
        await flush();
        expect(stored()).toBe('use main');
        settle(outcome);
        await flush();
        expect(registry.sessionFor('a')).toBeNull();
        expect(drafts.get('a')?.text).toBe(kept);
        expect(stored()).toBe(kept);
        expectMarkReleased(drafts);
      },
    );

    it('nothing after the tab closes during the send', async () => {
      const { tabs, drafts, finish, settle } = await sending();
      void finish();
      await flush();
      tabs.close('a');
      await flush();
      settle({ success: true });
      await flush();
      expect(drafts.get('a')).toBeUndefined();
      expect(stored()).toBeUndefined();
      expectMarkReleased(drafts);
    });

    describe('with a composer on screen, before it renders', () => {
      const read = () => new RemoteDraftStorage().read('a');

      /** Voice text `use`, stored, with a composer that shows the tab. */
      async function shown(onSend?: (drafts: ComposerDraftStore) => void) {
        const harness = setup({ isRemoteClient: true });
        const { registry, drafts, rpc } = harness;
        const files = [{ path: '/ws/a.ts', name: 'a.ts' } as never];
        registry.bindComposer('a', {
          send: async () => {
            onSend?.(drafts);
            return true;
          },
          takeDraft: jest.fn(),
          reportLostWords: jest.fn(),
          dropAttachments: jest.fn(),
        });
        await registry.turnOn('a', () => '');
        const session = registry.activeFor('a');
        if (!session) throw new Error('live voice is off');
        await speakClip(session);
        rpc.transcriptions[0]('use');
        await flush();
        drafts.save('a', { text: 'use', files, images: [] });
        expect(stored()).toBe('use');
        // An unchanged save, so that a timer waits when the text goes out.
        drafts.save('a', { text: 'use', files, images: [] });
        return { ...harness, session, files };
      }
      const question = {
        id: 'q1',
        tabId: 'a',
        questions: [{ question: 'Which branch?', options: [] }],
      };

      it.each([
        ['an accepted answer', 'answered'],
        ['a send', 'sent'],
      ])('nothing after %s', async (_name, result) => {
        const { questions, session, drafts, files } = await shown();
        if (result === 'answered') questions.set([question]);
        expect(await session.loop.finishDraft()).toBe(result);
        expect(read()).toBeUndefined();
        window.dispatchEvent(new Event('pagehide'));
        expect(read()).toBeUndefined();
        expect(drafts.get('a')?.files).toBe(files);
      });

      it('nothing already when the answer call returns', async () => {
        const { questions, session, chat } = await shown();
        questions.set([question]);
        let afterAnswer: string | undefined = 'not read';
        chat.handleQuestionResponse.mockImplementationOnce(() => {
          queueMicrotask(() => (afterAnswer = read()));
        });
        await session.loop.finishDraft();
        expect(afterAnswer).toBeUndefined();
      });

      it.each([
        ['a newer edit', 'newer', 'newer'],
        ['a newer edit that starts like the sent words', 'us', 'us'],
        ['nothing of the sent words that the composer saves', 'use', undefined],
      ])('%s', async (_name, text, kept) => {
        const duringSend = (drafts: ComposerDraftStore) => {
          drafts.beginSend('a', ['use']);
          drafts.save('a', { text, files: [], images: [] });
          drafts.endSend('a', ['use']);
        };
        const { session } = await shown(duringSend);
        expect(await session.loop.finishDraft()).toBe('sent');
        expect(read()).toBe(kept);
        window.dispatchEvent(new Event('pagehide'));
        expect(read()).toBe(kept);
      });
    });

    it('keeps an unrelated note and attachments after a spoken answer without a composer', async () => {
      const { registry, questions, rpc, session, drafts, files } =
        await sending();
      questions.set([
        {
          id: 'q1',
          tabId: 'a',
          questions: [{ question: 'Which branch?', options: [] }],
        },
      ]);
      await speakClip(session);
      rpc.transcriptions[0]('please');
      await flush();
      const note = { text: 'other note', files, images: [] };
      drafts.save('a', note);
      expect(stored()).toBe(note.text);
      expect(await session.loop.finishDraft()).toBe('answered');
      expect(drafts.get('a')).toEqual(note);
      expect(new RemoteDraftStorage().read('a')).toBe(note.text);
      await registry.turnOff();
      expect(drafts.get('a')).toEqual(note);
      expect(stored()).toBe(note.text);
    });

    it('no text, but the attachments in memory, after a spoken answer', async () => {
      const harness = await sending();
      const { registry, questions, rpc, session, drafts, files } = harness;
      questions.set([
        {
          id: 'q1',
          tabId: 'a',
          questions: [{ question: 'Which branch?', options: [] }],
        },
      ]);
      await speakClip(session);
      rpc.transcriptions[0]('please');
      await flush();
      expect(await harness.finish()).toBe('answered');
      // Read directly: the text must be gone without a later flush.
      expect(new RemoteDraftStorage().read('a')).toBeUndefined();
      expect(harness.chat.sendOrQueueMessage).not.toHaveBeenCalled();
      expect(stored()).toBeUndefined();
      expect(drafts.get('a')).toEqual({ text: '', files, images: [] });
      await registry.turnOff();
      await flush();
      expect(stored()).toBeUndefined();
      expectMarkReleased(drafts);
    });
  });

  it.each(['tap', 'hands-free'] as const)(
    'hands no sent text back as a draft when voice ends after a send in %s',
    async (micMode) => {
      const { registry, drafts } = setup({ micMode });
      drafts.save('a', { text: 'typed', files: [], images: [] });
      await registry.turnOn('a', () => 'typed');
      const session = registry.activeFor('a');
      expect(await session?.loop.finishDraft()).toBe('sent');
      if (micMode === 'hands-free')
        expect(session?.textBeforeCapture()).toBe('');
      session?.loop.undoCancel();
      await registry.turnOff();
      await flush();
      expect(drafts.get('a')).toBeUndefined();
    },
  );

  describe('a request that waits for the user', () => {
    async function dictate(
      harness: ReturnType<typeof setup>,
      text: string,
    ): Promise<string | null | undefined> {
      await harness.registry.turnOn('a', () => '');
      const session = harness.registry.activeFor('a');
      if (!session) throw new Error('live voice is off');
      await speakClip(session);
      harness.rpc.transcriptions[0](text);
      await flush();
      return session.loop.finishDraft();
    }
    const question = (text: string) => ({ question: text, options: [] });

    it('answers a single question with the spoken words', async () => {
      const harness = setup();
      harness.questions.set([
        { id: 'q1', tabId: 'a', questions: [question('Which branch?')] },
      ]);
      expect(await dictate(harness, 'main')).toBe('answered');
      expect(harness.chat.handleQuestionResponse).toHaveBeenCalledWith(
        { id: 'q1', answers: { 'Which branch?': 'main' } },
        'a',
      );
      expect(harness.chat.sendOrQueueMessage).not.toHaveBeenCalled();
    });

    it.each([
      ['question', { questions: [question('One?'), question('Two?')] }],
      ['approval', { toolName: 'Bash' }],
    ])(
      'refuses a voice send for an open %s, then clears',
      async (kind, body) => {
        const harness = setup();
        const list =
          kind === 'approval' ? harness.permissions : harness.questions;
        list.set([{ id: 'r1', tabId: 'a', ...body }]);
        expect(await dictate(harness, 'hello')).toBe('refused');
        const store = harness.registry.activeFor('a')?.store;
        expect(store?.sendError()).toBe(kind);
        expect(store?.draft().text).toBe('hello');
        list.set([]);
        await flush();
        expect(store?.sendError()).toBeNull();
      },
    );

    it('still sends typed text', async () => {
      const harness = setup();
      harness.permissions.set([{ id: 'p', tabId: 'a', toolName: 'Bash' }]);
      await harness.registry.turnOn('a', () => 'typed');
      expect(await harness.registry.activeFor('a')?.loop.finishDraft()).toBe(
        'sent',
      );
    });
  });

  it('keeps the mute choice for the next session of the app run', async () => {
    const { registry } = setup();
    await registry.turnOn('a', () => '');
    registry.toggleMute();
    await registry.turnOn('b', () => '');
    await flush();
    expect(registry.muted()).toBe(true);
    expect(registry.activeFor('b')?.store.muted()).toBe(true);
  });

  describe('a turn that leaves background work running', () => {
    const reply = (id: string, content: string) => ({
      id,
      role: 'assistant',
      streamingState: {
        type: 'message',
        children: [{ type: 'text', content }],
      },
    });
    const show = (
      harness: ReturnType<typeof setup>,
      status: string,
      ...messages: ReturnType<typeof reply>[]
    ) =>
      harness.tabs.tabs.set([
        { id: 'a', status, claudeSessionId: 'sa', messages },
      ]);

    it('speaks its reply at once, and not again when the work ends', async () => {
      const harness = setup();
      const old = reply('m0', 'Old reply.');
      show(harness, 'loaded', old);
      await harness.registry.turnOn('a', () => '');
      show(harness, 'streaming', old);
      await flush();
      const first = reply('m1', 'I started the lanes.');
      show(harness, 'awaiting-background', old, first);
      await flush();
      expect(harness.spoken()).toEqual(['I started the lanes.']);

      show(harness, 'loaded', old, first);
      harness.tabs.finishTurn('a', 'I started the lanes.', {
        finalAssistantMessageId: 'm1',
      });
      await flush();
      expect(harness.spoken()).toHaveLength(1);

      harness.tabs.finishTurn('a', 'All lanes are done.', {
        finalAssistantMessageId: 'm2',
      });
      await flush();
      expect(harness.spoken()).toEqual([
        'I started the lanes.',
        'All lanes are done.',
      ]);
    });

    it('does not speak the partial reply of a stopped turn', async () => {
      const harness = setup();
      show(harness, 'streaming');
      await harness.registry.turnOn('a', () => '');
      harness.registry.markStopped('a', true);
      show(harness, 'awaiting-background', reply('m1', 'I started and'));
      await flush();
      expect(harness.spoken()).toEqual([]);
    });

    it('speaks the next turn after a stopped turn that left work running', async () => {
      const harness = setup();
      show(harness, 'streaming');
      await harness.registry.turnOn('a', () => '');
      harness.registry.markStopped('a', true);
      show(harness, 'awaiting-background', reply('m1', 'I started and'));
      await flush();
      show(harness, 'streaming', reply('m1', 'I started and'));
      await flush();
      show(harness, 'awaiting-background', reply('m2', 'The answer is ready.'));
      await flush();
      expect(harness.spoken()).toEqual(['The answer is ready.']);
    });

    it('counts replies in a row that had no spoken block', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      const count = () => harness.registry.activeFor('a')?.blocklessReplies();
      const finish = async (id: string, content: string) => {
        show(harness, 'loaded', reply(id, content));
        harness.tabs.finishTurn('a', 'recap', {
          sessionId: 'sa' as never,
          finalAssistantMessageId: id,
        });
        await flush();
      };
      for (const id of ['m1', 'm2', 'm3']) await finish(id, 'Plain reply.');
      expect(count()).toBe(3);
      await finish('m4', '<!-- spoken: Done. --> Written reply.');
      expect(count()).toBe(0);
      expect(harness.spoken().at(-1)).toBe('Done.');
    });

    it('does not speak a reply from before live voice was on', async () => {
      const harness = setup();
      show(harness, 'awaiting-background', reply('m1', 'Earlier.'));
      await harness.registry.turnOn('a', () => '');
      await flush();
      expect(harness.spoken()).toEqual([]);
    });
  });

  describe('opening block before the work (answer first)', () => {
    type Item = { text: string } | { tool: string };
    /** The live stream of message m1: text deltas and tool starts in order. */
    const streamOf = (items: Item[], id = 'm1') => ({
      currentMessageId: id,
      eventsByMessage: new Map([
        [
          id,
          items.map((item, index) =>
            'text' in item
              ? {
                  id: `e${index}`,
                  eventType: 'text_delta',
                  timestamp: index,
                  messageId: id,
                  blockIndex: 0,
                  delta: item.text,
                }
              : {
                  id: `e${index}`,
                  eventType: 'tool_start',
                  timestamp: index,
                  messageId: id,
                  toolCallId: item.tool,
                  toolName: 'Bash',
                  isTaskTool: false,
                },
          ),
        ],
      ]),
    });
    const stream = (
      harness: ReturnType<typeof setup>,
      items: Item[],
      id = 'm1',
    ) =>
      harness.tabs.tabs.set([
        {
          id: 'a',
          status: 'streaming',
          claudeSessionId: 'sa',
          streamingState: streamOf(items, id),
        },
      ]);
    const finalReply = (content: string) => ({
      id: 'm1',
      role: 'assistant',
      streamingState: {
        type: 'message',
        children: [{ type: 'text', content }],
      },
    });
    const finish = async (
      harness: ReturnType<typeof setup>,
      content: string,
      extra: Record<string, unknown> = {},
    ) => {
      harness.tabs.tabs.set([
        {
          id: 'a',
          status: 'loaded',
          claudeSessionId: 'sa',
          messages: [finalReply(content)],
        },
      ]);
      harness.tabs.finishTurn('a', 'recap', {
        sessionId: 'sa' as never,
        finalAssistantMessageId: 'm1',
        ...extra,
      });
      await flush();
    };
    const OPENING = '<!-- spoken: I will check the build. -->';
    const BOTH = `${OPENING}\nChecking.\n<!-- spoken: The build passed. -->\nDone.`;

    it('streams spoken blocks as they complete and speaks only the closing block at the end', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [{ text: OPENING }]);
      await flush();
      expect(harness.spoken()).toEqual(['I will check the build.']);
      stream(harness, [
        { text: OPENING },
        { tool: 't1' },
        { text: '\nChecking.' },
      ]);
      await flush();
      expect(harness.spoken()).toHaveLength(1);
      await finish(harness, BOTH);
      expect(harness.spoken()).toEqual([
        'I will check the build.',
        'The build passed.',
      ]);
    });

    it('streams a reply without tools as blocks complete and does not repeat it at the end', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [{ text: '<!-- spoken: The answer is four. --> Four.' }]);
      await flush();
      expect(harness.spoken()).toEqual(['The answer is four.']);
      await finish(harness, '<!-- spoken: The answer is four. --> Four.');
      expect(harness.spoken()).toEqual(['The answer is four.']);
    });

    it('never speaks an unclosed opening', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [
        { text: '<!-- spoken: I will check and' },
        { tool: 't1' },
      ]);
      await flush();
      expect(harness.spoken()).toEqual([]);
    });

    it('speaks a mid-turn block that completes after a tool start', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [
        { text: '<!-- spoken: I will check' },
        { tool: 't1' },
        { text: ' the build. -->' },
      ]);
      await flush();
      expect(harness.spoken()).toEqual(['I will check the build.']);
    });

    it('speaks an opening once however often the stream updates', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      const items: Item[] = [{ text: OPENING }, { tool: 't1' }];
      for (let i = 0; i < 4; i++) {
        stream(harness, [...items]);
        items.push({ text: `more ${i}` });
        await flush();
      }
      expect(harness.spoken()).toEqual(['I will check the build.']);
    });

    it('silences a playing opening when the user stops the turn', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await flush();
      const loop = harness.registry.activeFor('a')?.loop;
      expect(loop?.['playback'].hasPending).toBe(true);
      harness.registry.markStopped('a', true);
      expect(loop?.['playback'].hasPending).toBe(false);
    });

    it('does not speak the opening of a turn that was already at work when voice began', async () => {
      const harness = setup();
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await harness.registry.turnOn('a', () => '');
      await flush();
      expect(harness.spoken()).toEqual([]);
      await finish(harness, BOTH);
      expect(harness.spoken()).toEqual(['The build passed.']);
    });

    it('does not speak an opening written before voice began, when the tool starts later', async () => {
      const harness = setup();
      stream(harness, [{ text: OPENING }]);
      await harness.registry.turnOn('a', () => '');
      await flush();
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await flush();
      expect(harness.spoken()).toEqual([]);
      await finish(harness, BOTH);
      expect(harness.spoken()).toEqual(['The build passed.']);
    });

    it('speaks an opening written after voice began, when the tool starts later', async () => {
      const harness = setup();
      stream(harness, [{ text: '<!-- spoken: Earlier note. -->' }]);
      await harness.registry.turnOn('a', () => '');
      await flush();
      stream(harness, [
        { text: '<!-- spoken: Earlier note. -->' },
        { text: OPENING },
        { tool: 't1' },
      ]);
      await flush();
      expect(harness.spoken()).toEqual(['I will check the build.']);
    });

    it('speaks the opening from the held-back state of a tab nobody sees', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      harness.tabs.tabs.set([
        { id: 'a', status: 'streaming', claudeSessionId: 'sa' },
      ]);
      await flush();
      harness.queued('a', streamOf([{ text: OPENING }, { tool: 't1' }]));
      await flush();
      expect(harness.spoken()).toEqual(['I will check the build.']);
    });

    it('speaks the opening once, before turn end, for a tab of a background workspace', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      // A background stream keeps one state object and mutates it in place.
      const live = streamOf([]);
      harness.tabs.tabs.set([
        {
          id: 'a',
          status: 'streaming',
          claudeSessionId: 'sa',
          streamingState: live,
        },
      ]);
      await flush();
      const added = streamOf([{ text: OPENING }, { tool: 't1' }]);
      live.eventsByMessage
        .get('m1')
        ?.push(...(added.eventsByMessage.get('m1') ?? []));
      await flush();
      // No signal changed yet: the mutation alone is not seen.
      expect(harness.spoken()).toEqual([]);
      harness.tabs.bumpBackground();
      await flush();
      expect(harness.spoken()).toEqual(['I will check the build.']);
      // A bump with no new text speaks nothing again.
      harness.tabs.bumpBackground();
      await flush();
      expect(harness.spoken()).toEqual(['I will check the build.']);
      await finish(harness, BOTH);
      expect(harness.spoken()).toEqual([
        'I will check the build.',
        'The build passed.',
      ]);
    });

    it('still speaks the opening of a foreground tab once, with or without a background bump', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await flush();
      expect(harness.spoken()).toEqual(['I will check the build.']);
      harness.tabs.bumpBackground();
      await flush();
      expect(harness.spoken()).toEqual(['I will check the build.']);
    });

    it('speaks the opening of the next turn after voice was off during the previous one', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await flush();
      await harness.registry.turnOff();
      harness.tabs.tabs.set([
        { id: 'a', status: 'loaded', claudeSessionId: 'sa', messages: [] },
      ]);
      await harness.registry.turnOn('a', () => '');
      await flush();
      stream(harness, [{ text: OPENING }, { tool: 't1' }], 'm2');
      await flush();
      expect(harness.spoken()).toEqual([
        'I will check the build.',
        'I will check the build.',
      ]);
    });

    it('streams each spoken block via speakStreamChunk as it arrives', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      const loop = harness.registry.activeFor('a')?.loop;
      if (!loop) throw new Error('live voice is off');
      const speakChunk = jest.spyOn(loop, 'speakStreamChunk');
      stream(harness, [
        { text: '<!-- spoken: First plan. --> <!-- spoken: Second plan. -->' },
        { tool: 't1' },
      ]);
      await flush();
      expect(speakChunk).toHaveBeenCalledTimes(2);
      expect(speakChunk).toHaveBeenNthCalledWith(
        1,
        'm1:0',
        'First plan.',
        true,
      );
      expect(speakChunk).toHaveBeenNthCalledWith(
        2,
        'm1:1',
        'Second plan.',
        true,
      );
      expect(harness.spoken()).toEqual(['First plan.', 'Second plan.']);
    });

    it('does not repeat the opening for a new session of the same tab', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await flush();
      expect(harness.spoken()).toHaveLength(1);
      await harness.registry.turnOff();
      await harness.registry.turnOn('a', () => '');
      await flush();
      expect(harness.spoken()).toHaveLength(1);
      await finish(harness, BOTH);
      expect(harness.spoken()).toEqual([
        'I will check the build.',
        'The build passed.',
      ]);
    });

    it('speaks nothing for a restored transcript', async () => {
      const harness = setup();
      harness.tabs.tabs.set([
        {
          id: 'a',
          status: 'loaded',
          claudeSessionId: 'sa',
          messages: [finalReply(BOTH)],
          streamingState: streamOf([{ text: OPENING }, { tool: 't1' }]),
        },
      ]);
      await harness.registry.turnOn('a', () => '');
      await flush();
      expect(harness.spoken()).toEqual([]);
    });

    it('speaks no opening for a stopped turn', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      harness.registry.markStopped('a', true);
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await flush();
      expect(harness.spoken()).toEqual([]);
    });

    it('drops the opening while muted and speaks only the closing block', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      harness.registry.toggleMute();
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await flush();
      harness.registry.toggleMute();
      await finish(harness, BOTH);
      expect(harness.spoken()).toEqual(['The build passed.']);
    });

    it('says the failure after an opening, without the closing block', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [{ text: OPENING }, { tool: 't1' }]);
      await flush();
      await finish(harness, OPENING, {
        classification: 'failed',
        terminalReason: 'error',
      });
      expect(harness.spoken()[0]).toBe('I will check the build.');
      expect(harness.spoken().join(' ')).toContain('could not finish');
    });

    it('speaks only the result when the opening was never heard', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      await finish(harness, BOTH);
      expect(harness.spoken()).toEqual(['The build passed.']);
    });

    it('does not speak the fallback line when skipCurrent consumed the entire reply', async () => {
      const harness = setup();
      stream(harness, [{ text: OPENING }]);
      await harness.registry.turnOn('a', () => '');
      await flush();
      expect(harness.spoken()).toEqual([]);
      await finish(harness, OPENING);
      expect(harness.spoken()).toEqual([]);
    });

    it('drops a cut block closing tail at turn end after Skip even without pending() in between', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      stream(harness, [{ text: '<!-- spoken: First sentence. Held ' }]);
      await flush();
      expect(harness.spoken()).toEqual(['First sentence.']);

      harness.registry.activeFor('a')?.loop.interruptSpeech();
      await finish(
        harness,
        '<!-- spoken: First sentence. Held second sentence. -->',
      );
      expect(harness.spoken()).toEqual(['First sentence.']);
    });

    it('keeps mute sticky for a block started while muted so unmuting does not play from the middle', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      harness.registry.toggleMute();
      stream(harness, [{ text: '<!-- spoken: Muted start. Middle ' }]);
      await flush();
      expect(harness.spoken()).toEqual([]);

      harness.registry.toggleMute();
      stream(harness, [
        { text: '<!-- spoken: Muted start. Middle ' },
        { text: 'part. -->\n<!-- spoken: Fresh block. -->' },
      ]);
      await flush();
      expect(harness.spoken()).toEqual(['Fresh block.']);

      await finish(
        harness,
        '<!-- spoken: Muted start. Middle part. -->\n<!-- spoken: Fresh block. -->',
      );
      expect(harness.spoken()).toEqual(['Fresh block.']);
    });

    it('arms chat turns as backend so a newer turn lets the older answer keep playing and follows it (D5)', async () => {
      const harness = setup();
      await harness.registry.turnOn('a', () => '');
      const loop = harness.registry.activeFor('a')?.loop;
      if (!loop) throw new Error('live voice is off');
      const invalidate = jest.spyOn(loop['playback'], 'invalidate');
      const invalidateMany = jest.spyOn(loop['playback'], 'invalidateMany');

      stream(harness, [{ text: '<!-- spoken: First answer. -->' }], 'm1');
      await flush();
      await finish(harness, '<!-- spoken: First answer. -->', {
        finalAssistantMessageId: 'm1',
      });
      expect(loop['playback'].hasPending).toBe(true);

      // A newer turn streams and ends while the first turn's audio is still playing.
      stream(harness, [{ text: '<!-- spoken: Second answer. -->' }], 'm2');
      await flush();
      harness.tabs.tabs.set([
        {
          id: 'a',
          status: 'loaded',
          claudeSessionId: 'sa',
          messages: [
            finalReply('<!-- spoken: First answer. -->'),
            {
              id: 'm2',
              role: 'assistant',
              streamingState: {
                type: 'message',
                children: [
                  { type: 'text', content: '<!-- spoken: Second answer. -->' },
                ],
              },
            },
          ],
        },
      ]);
      harness.tabs.finishTurn('a', '<!-- spoken: Second answer. -->', {
        sessionId: 'sa' as never,
        finalAssistantMessageId: 'm2',
      });
      await flush();
      expect(invalidate).not.toHaveBeenCalled();
      expect(invalidateMany).not.toHaveBeenCalled();
      expect(harness.spoken()).toEqual(['First answer.', 'Second answer.']);
    });
  });

  it('reads a request that was already waiting when the microphone opens', async () => {
    const { registry, questions, devices, spoken } = setup();
    questions.set([
      { id: 'q', tabId: 'a', questions: [{ question: 'Which branch?' }] },
    ]);
    let open: () => void = () => undefined;
    devices.start.mockReturnValueOnce(
      new Promise<void>((resolve) => (open = resolve)),
    );
    const on = registry.turnOn('a', () => '');
    await flush();
    open();
    await on;
    // Speech waits while the user talks.
    await registry.activeFor('a')?.loop.finishDraft();
    await flush();
    expect(spoken()).toEqual(['Which branch?']);
  });

  it('opens the microphone after a send that was running when voice came back', async () => {
    const { registry, chat, devices, owner } = setup();
    let accept: () => void = () => undefined;
    chat.sendOrQueueMessage.mockReturnValueOnce(
      new Promise<void>((resolve) => (accept = resolve)),
    );
    await registry.turnOn('a', () => 'one');
    void registry.activeFor('a')?.loop.finishDraft();
    await flush();
    await registry.turnOff();
    expect(await registry.turnOn('a', () => '')).toBe('on');
    expect(devices.start).toHaveBeenCalledTimes(1);
    accept();
    await flush();
    expect(devices.start).toHaveBeenCalledTimes(2);
    expect(owner.owner()?.tabId).toBe('a');
    expect(chat.sendOrQueueMessage).toHaveBeenCalledTimes(1);
  });

  it('shows the failed send instead of opening the microphone over it', async () => {
    const { registry, chat, devices } = setup();
    let refuse: (error: Error) => void = () => undefined;
    chat.sendOrQueueMessage.mockReturnValueOnce(
      new Promise<void>((_resolve, reject) => (refuse = reject)),
    );
    await registry.turnOn('a', () => 'one');
    void registry.activeFor('a')?.loop.finishDraft();
    await flush();
    await registry.turnOff();
    await registry.turnOn('a', () => '');
    refuse(new Error('offline'));
    await flush();
    expect(devices.start).toHaveBeenCalledTimes(1);
    expect(registry.activeFor('a')?.store.sendError()).toBe('failed');
  });

  it('tells the next composer about speech lost after live voice was turned off', async () => {
    const { registry, rpc } = setup();
    await registry.turnOn('a', () => '');
    const session = registry.activeFor('a');
    if (!session) throw new Error('live voice is off');
    await speakClip(session);
    await registry.turnOff();
    rpc.transcriptions[0](null);
    await flush();
    const composer = {
      send: jest.fn(),
      takeDraft: jest.fn(),
      reportLostWords: jest.fn(),
      dropAttachments: jest.fn(),
    };
    registry.bindComposer('a', composer)();
    registry.bindComposer('a', composer);
    expect(composer.reportLostWords).toHaveBeenCalledTimes(1);
  });

  describe('microphone modes', () => {
    const MODES: CommandMicMode[] = ['tap', 'ptt', 'hands-free'];

    function composer(visible = signal(true)) {
      const entry: ChatVoiceComposer = {
        send: jest.fn(async () => true),
        takeDraft: jest.fn(),
        reportLostWords: jest.fn(),
        dropAttachments: jest.fn(),
        visible: () => visible(),
      };
      return { entry, visible };
    }

    /** Live voice on tab `a` in `mode`, with its microphone open. */
    async function listening(mode: CommandMicMode, prepare?: () => void) {
      const harness = setup({ micMode: mode });
      prepare?.();
      const shown = composer();
      const unbind = harness.registry.bindComposer('a', shown.entry);
      await harness.registry.turnOn('a', () => 'typed');
      const session = harness.registry.activeFor('a');
      if (!session) throw new Error('live voice is off');
      if (mode === 'ptt') await session.loop.startPtt();
      await flush();
      expect(session.store.captureOpen()).toBe(true);
      return { ...harness, ...shown, session, unbind };
    }

    it('opens the microphone in a saved hands-free mode only when voice is turned on', async () => {
      const { registry, devices, tabs } = setup({ micMode: 'hands-free' });
      const { entry, visible } = composer();
      const unbind = registry.bindComposer('a', entry);
      await flush();
      visible.set(false);
      await flush();
      visible.set(true);
      unbind();
      registry.bindComposer('b', entry);
      tabs.tabs.update((all) => [...all]);
      await flush();
      expect(await registry.setMicMode('hands-free')).toBe(false);
      expect(devices.start).not.toHaveBeenCalled();

      await registry.turnOn('b', () => '');
      expect(devices.start).toHaveBeenCalledTimes(1);
      expect(registry.activeFor('b')?.store.micState()).toBe(
        'hands-free-listening',
      );
    });

    it('turns on in a saved push-to-talk mode without the microphone', async () => {
      const { registry, devices } = setup({ micMode: 'ptt' });
      expect(await registry.turnOn('a', () => '')).toBe('on');
      await flush();
      expect(devices.start).not.toHaveBeenCalled();
      expect(registry.activeFor('a')?.store.micMode()).toBe('ptt');
      expect(registry.activeFor('a')?.store.micState()).toBe('idle');
    });

    it('remembers a mode change and never opens the microphone for it', async () => {
      const { registry, devices, appState } = setup();
      await registry.turnOn('a', () => 'kept');
      expect(await registry.setMicMode('ptt')).toBe(false);
      expect(appState.setChatMicMode).not.toHaveBeenCalled();
      const session = registry.activeFor('a');
      await session?.loop.finishDraft();
      for (const mode of ['ptt', 'hands-free', 'tap'] as const) {
        expect(await registry.setMicMode(mode)).toBe(true);
        await flush();
        expect(appState.setChatMicMode).toHaveBeenLastCalledWith(mode);
        expect(session?.store.micMode()).toBe(mode);
        expect(session?.store.captureOpen()).toBe(false);
      }
      expect(devices.start).toHaveBeenCalledTimes(1);
    });

    it.each(['tap', 'ptt'] as const)(
      'ends voice and keeps the draft when the tab is left in %s',
      async (mode) => {
        const { registry, session, visible, entry, owner, devices } =
          await listening(mode);
        visible.set(false);
        await flush();
        expect(session.store.captureOpen()).toBe(false);
        expect(registry.activeFor('a')).toBeNull();
        expect(owner.owner()).toBeNull();
        expect(entry.takeDraft).toHaveBeenCalledWith('typed');
        expect(entry.send).not.toHaveBeenCalled();
        visible.set(true);
        await flush();
        expect(devices.start).toHaveBeenCalledTimes(1);
      },
    );

    describe('left while the last words still get their text', () => {
      const mediaDevices = Object.getOwnPropertyDescriptor(
        navigator,
        'mediaDevices',
      );
      afterEach(() => {
        if (mediaDevices)
          Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
        else Reflect.deleteProperty(navigator, 'mediaDevices');
      });

      /** The user finished in `mode` and left; the clip is in transcription. */
      async function leftWhileSending(mode: 'tap' | 'ptt') {
        const stop = jest.fn();
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: {
            getUserMedia: async () => ({ getTracks: () => [{ stop }] }),
          },
        });
        // The device stub skips the factories, and with them the stream.
        const harness = await listening(mode, () =>
          jest
            .spyOn(PcmCapture.prototype, 'start')
            .mockImplementation(async function (this: PcmCapture) {
              await (
                this as unknown as {
                  factories: {
                    getUserMedia(
                      c: MediaStreamConstraints,
                    ): Promise<MediaStream>;
                  };
                }
              ).factories.getUserMedia({ audio: true });
            }),
        );
        await speakClip(harness.session);
        void harness.session.loop.finishDraft();
        await flush();
        expect(harness.session.store.micState()).toBe('sending');
        expect(stop).not.toHaveBeenCalled();
        harness.visible.set(false);
        await flush();
        return { ...harness, stop };
      }

      it.each(['tap', 'ptt'] as const)(
        'stops the device and still sends the message in %s',
        async (mode) => {
          const { registry, session, rpc, entry, stop } =
            await leftWhileSending(mode);
          expect(stop).toHaveBeenCalledTimes(1);
          expect(session.store.micState()).toBe('sending');
          expect(registry.activeFor('a')).toBe(session);
          rpc.transcriptions[0]('and spoken');
          await flush();
          expect(entry.send).toHaveBeenCalledWith('typed and spoken', 'voice');
          expect(session.store.captureOpen()).toBe(false);
          expect(session.store.voiceError()).toBeNull();
        },
      );

      it('ends voice and keeps the draft when the words get no text', async () => {
        const { registry, rpc, entry, visible, owner } =
          await leftWhileSending('tap');
        visible.set(true);
        await flush();
        rpc.transcriptions[0](null);
        await flush();
        expect(registry.activeFor('a')).toBeNull();
        expect(owner.owner()).toBeNull();
        expect(entry.send).not.toHaveBeenCalled();
        expect(entry.takeDraft).toHaveBeenCalledWith('typed');
        expect(entry.reportLostWords).toHaveBeenCalledTimes(1);
      });
    });

    it('does not open the microphone after a send when the tab was left meanwhile', async () => {
      const { registry, devices, session, visible, entry } =
        await listening('tap');
      let accept: (sent: boolean) => void = () => undefined;
      jest
        .mocked(entry.send)
        .mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
      void session.loop.finishDraft();
      await flush();
      await registry.turnOff();
      expect(await registry.turnOn('a', () => '')).toBe('on');
      visible.set(false);
      await flush();
      visible.set(true);
      await flush();
      accept(true);
      await flush();
      expect(registry.activeFor('a')).toBe(session);
      expect(devices.start).toHaveBeenCalledTimes(1);
    });

    it('refuses a mode change that would delete a part without text', async () => {
      const { registry, session, rpc, appState } = await listening('ptt');
      await speakClip(session);
      void session.loop.finishDraft();
      rpc.transcriptions[0](null);
      await flush();
      expect(session.store.micState()).toBe('idle');
      expect(session.lostWords).toBe(true);
      expect(await registry.setMicMode('tap')).toBe(false);
      expect(session.lostWords).toBe(true);
      expect(session.store.micMode()).toBe('ptt');
      expect(session.store.toast()).toEqual({
        message: 'Retry or remove the last part first.',
        tone: 'info',
      });
      expect(appState.setChatMicMode).not.toHaveBeenCalled();

      const [clip] = session.store
        .draft()
        .segments.filter((segment) => segment.kind === 'clip');
      session.loop.removeClip(clip.id);
      expect(await registry.setMicMode('tap')).toBe(true);
    });

    it('allows switching after cancelling a stalled hands-free clip', async () => {
      const { registry, session } = await listening('hands-free');
      const loop = session.loop;
      jest
        .spyOn(loop['vad'], 'processFrame')
        .mockReturnValueOnce('start')
        .mockReturnValueOnce('end');
      loop['onFrame'](new Float32Array(128).fill(0.1), 20);
      loop['onFrame'](new Float32Array(128), 40);
      expect(await registry.setMicMode('tap')).toBe(false);
      loop.cancelDraft();
      expect(await registry.setMicMode('tap')).toBe(true);
    });

    it('refuses a mode change while the user still speaks in hands-free', async () => {
      const { registry, session, appState } = await listening('hands-free');
      const loop = session.loop as unknown as {
        onFrame(samples: Float32Array, timeMs: number): void;
      };
      const now = performance.now();
      for (let ms = 1_000; ms > 0; ms -= 20)
        loop.onFrame(new Float32Array(128).fill(0.1), now - ms);
      // Nothing in the draft shows this speech yet.
      expect(session.isSettling).toBe(false);
      expect(session.lostWords).toBe(false);

      expect(await registry.setMicMode('tap')).toBe(false);
      expect(session.store.micMode()).toBe('hands-free');
      expect(session.store.captureOpen()).toBe(true);
      expect(session.loop.hasUnfinishedSpeech).toBe(true);
      expect(session.store.toast()).toEqual({
        message: 'Finish or cancel to change the mode.',
        tone: 'info',
      });
      expect(appState.setChatMicMode).not.toHaveBeenCalled();

      session.loop.cancelDraft();
      expect(await registry.setMicMode('tap')).toBe(true);
    });

    it.each(['tap', 'hands-free'] as const)(
      'takes back the Undo of cancelled words after a send in %s',
      async (mode) => {
        const { session } = await listening(mode);
        session.cancelledText = 'typed noise';
        session.store.setToast({
          message: 'New words discarded.',
          tone: 'info',
          action: 'undo',
        });
        expect(await session.loop.finishDraft()).toBe('sent');
        expect(session.cancelledText).toBe('');
        expect(session.store.toast()).toBeNull();
      },
    );

    it('keeps tap on a paired phone', async () => {
      const { registry, appState } = setup({
        isRemoteClient: true,
        micMode: 'hands-free',
      });
      expect(registry.micModesAvailable).toBe(false);
      await registry.turnOn('a', () => 'text');
      const session = registry.activeFor('a');
      expect(session?.store.micMode()).toBe('tap');
      expect(session?.store.micState()).toBe('narrating');
      await session?.loop.finishDraft();
      expect(await registry.setMicMode('ptt')).toBe(false);
      expect(session?.store.micMode()).toBe('tap');
      expect(appState.setChatMicMode).not.toHaveBeenCalled();
    });

    it('pauses hands-free when the tab is left, and does not resume by itself', async () => {
      const { registry, session, visible, devices } =
        await listening('hands-free');
      visible.set(false);
      await flush();
      expect(session.store.captureOpen()).toBe(false);
      expect(session.store.micState()).toBe('hands-free-paused');
      expect(session.store.voiceActive()).toBe(true);
      expect(await session.loop.start()).toBe(false);
      visible.set(true);
      await flush();
      expect(registry.activeFor('a')).toBe(session);
      expect(devices.start).toHaveBeenCalledTimes(1);
      expect(await session.loop.start()).toBe(true);
    });

    it('ends push-to-talk voice that never opened the microphone when the tab is left', async () => {
      const { registry, owner, devices } = setup({ micMode: 'ptt' });
      const { entry, visible } = composer();
      registry.bindComposer('a', entry);
      await registry.turnOn('a', () => 'typed');
      await flush();
      const session = registry.activeFor('a');
      expect(session?.store.micState()).toBe('idle');
      expect(session?.store.captureOpen()).toBe(false);
      visible.set(false);
      await flush();
      expect(registry.activeFor('a')).toBeNull();
      expect(owner.owner()).toBeNull();
      expect(entry.takeDraft).toHaveBeenCalledWith('typed');
      expect(entry.send).not.toHaveBeenCalled();
      expect(devices.start).not.toHaveBeenCalled();
    });

    describe.each(MODES)('a reply after the tab was left in %s', (mode) => {
      it('is spoken when the message went out before the tab was left', async () => {
        const { registry, session, visible, tabs, spoken } =
          await listening(mode);
        expect(await session.loop.finishDraft()).toBe('sent');
        await flush();
        visible.set(false);
        await flush();
        expect(session.store.captureOpen()).toBe(false);
        expect(registry.activeFor('a')).toBe(session);
        tabs.finishTurn('a', 'The reply.');
        await flush();
        expect(spoken()).toEqual(['The reply.']);
      });

      it('is spoken when the tab was left while the message went out', async () => {
        const { registry, session, visible, tabs, spoken, entry } =
          await listening(mode);
        let accept: (sent: boolean) => void = () => undefined;
        jest
          .mocked(entry.send)
          .mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
        const sending = session.loop.finishDraft();
        await flush();
        visible.set(false);
        await flush();
        accept(true);
        expect(await sending).toBe('sent');
        await flush();
        expect(session.store.captureOpen()).toBe(false);
        expect(registry.activeFor('a')).toBe(session);
        tabs.finishTurn('a', 'The reply.');
        await flush();
        expect(spoken()).toEqual(['The reply.']);
      });
    });

    it('opens no microphone when push-to-talk is pressed and the tab is left before it opens', async () => {
      const { registry, devices } = setup({ micMode: 'ptt' });
      const { entry, visible } = composer();
      registry.bindComposer('a', entry);
      await registry.turnOn('a', () => 'typed');
      await flush();
      const session = registry.activeFor('a');
      if (!session) throw new Error('live voice is off');
      let open: () => void = () => undefined;
      devices.start.mockReturnValueOnce(
        new Promise<void>((resolve) => (open = resolve)),
      );
      const press = session.loop.startPtt();
      await flush();
      expect(devices.start).toHaveBeenCalledTimes(1);
      visible.set(false);
      await flush();
      open();
      await press;
      await flush();
      expect(session.store.captureOpen()).toBe(false);
      expect(registry.activeFor('a')).toBeNull();
      expect(entry.takeDraft).toHaveBeenCalledWith('typed');
      expect(entry.send).not.toHaveBeenCalled();
    });

    it('keeps the draft and voice on when a push-to-talk send fails after the tab was left', async () => {
      const { registry, session, visible, entry } = await listening('ptt');
      let accept: (sent: boolean) => void = () => undefined;
      jest
        .mocked(entry.send)
        .mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
      const sending = session.loop.finishDraft();
      await flush();
      visible.set(false);
      await flush();
      accept(false);
      expect(await sending).toBe('failed');
      await flush();
      expect(registry.activeFor('a')).toBe(session);
      expect(session.store.captureOpen()).toBe(false);
      expect(session.store.sendError()).toBe('failed');
      expect(session.store.draft().text).toBe('typed');
      expect(entry.send).toHaveBeenCalledTimes(1);
    });

    it('keeps the mode and the draft locked while a hands-free send runs after the tab was left', async () => {
      const { registry, session, visible, entry, appState } =
        await listening('hands-free');
      let accept: (sent: boolean) => void = () => undefined;
      jest
        .mocked(entry.send)
        .mockReturnValueOnce(new Promise((resolve) => (accept = resolve)));
      const sending = session.loop.finishDraft();
      await flush();
      expect(session.store.micState()).toBe('sending');
      visible.set(false);
      await flush();
      // The microphone stopped and the loop left 'sending', but the send has not ended.
      expect(session.store.captureOpen()).toBe(false);
      expect(session.store.micState()).toBe('hands-free-paused');
      expect(session.isSettling).toBe(true);
      expect(await registry.setMicMode('tap')).toBe(false);
      expect(session.store.micMode()).toBe('hands-free');
      expect(appState.setChatMicMode).not.toHaveBeenCalled();
      expect(session.store.draft().text).toBe('typed');

      accept(true);
      expect(await sending).toBe('sent');
      await flush();
      expect(entry.send).toHaveBeenCalledTimes(1);
      expect(session.isSettling).toBe(false);
      expect(await registry.setMicMode('tap')).toBe(true);
    });

    it.each(MODES)(
      'closes the microphone when the composer goes away in %s',
      async (mode) => {
        const { session, unbind } = await listening(mode);
        unbind();
        await flush();
        expect(session.store.captureOpen()).toBe(false);
      },
    );

    it('keeps listening while another composer still shows the tab', async () => {
      const { registry, session, visible } = await listening('tap');
      registry.bindComposer('a', composer().entry);
      visible.set(false);
      await flush();
      expect(session.store.captureOpen()).toBe(true);
    });

    it('does not turn on when the user leaves the tab during the checks', async () => {
      const { registry, devices } = setup({ micMode: 'hands-free' });
      const unbind = registry.bindComposer('a', composer().entry);
      const on = registry.turnOn('a', () => '');
      unbind();
      expect(await on).toBe('cancelled');
      expect(registry.activeFor('a')).toBeNull();
      expect(devices.start).not.toHaveBeenCalled();
    });

    it('opens nothing when the user leaves while the microphone still opens', async () => {
      const { registry, devices } = setup();
      const { entry, visible } = composer();
      registry.bindComposer('a', entry);
      let open: () => void = () => undefined;
      devices.start.mockReturnValueOnce(
        new Promise<void>((resolve) => (open = resolve)),
      );
      const on = registry.turnOn('a', () => '');
      await flush();
      visible.set(false);
      await flush();
      open();
      await on;
      await flush();
      expect(registry.activeFor('a')?.store.captureOpen()).toBe(false);
    });

    it.each(MODES)(
      'closes it on turn off and tab close in %s',
      async (mode) => {
        const first = await listening(mode);
        await first.registry.turnOff();
        expect(first.session.store.captureOpen()).toBe(false);
        expect(first.owner.owner()).toBeNull();
        TestBed.resetTestingModule();

        const second = await listening(mode);
        second.tabs.close('a');
        await flush();
        expect(second.session.store.captureOpen()).toBe(false);
        expect(second.registry.sessionFor('a')).toBeNull();
      },
    );

    it.each(MODES)('has one owner in the whole app in %s', async (mode) => {
      const { registry, session, owner } = await listening(mode);
      await registry.turnOn('b', () => '');
      await flush();
      expect(session.store.captureOpen()).toBe(false);
      expect(registry.activeFor('a')).toBeNull();
      const other = registry.activeFor('b');
      if (mode === 'ptt') await other?.loop.startPtt();
      expect(owner.owner()?.tabId).toBe('b');

      await owner.claim('command-center', 'cc', {
        toggleMute: jest.fn(),
        release: jest.fn(async () => undefined),
      });
      await flush();
      expect(other?.store.captureOpen()).toBe(false);
      expect(registry.activeFor('b')).toBeNull();
    });

    it('uses the Voice settings for the waits in hands-free only', async () => {
      const { registry, preset } = setup();
      await registry.turnOn('a', () => 'text');
      const loop = registry.activeFor('a')?.loop;
      if (!loop) throw new Error('live voice is off');
      const endpoint = jest.spyOn(loop, 'setEndpointMs');
      const speed = jest.spyOn(loop, 'setHandsFreePreset');
      await loop.finishDraft();
      await flush();
      expect(endpoint).not.toHaveBeenCalled();

      await registry.setMicMode('hands-free');
      await flush();
      expect(endpoint).toHaveBeenLastCalledWith(1000);
      expect(speed).toHaveBeenLastCalledWith('normal');
      preset.set('patient');
      await flush();
      expect(speed).toHaveBeenLastCalledWith('patient');

      await registry.setMicMode('tap');
      await flush();
      expect(endpoint).toHaveBeenLastCalledWith(1300);
    });

    it('asks for cloud speech consent before hands-free listens', async () => {
      const { registry, rpc, confirm, devices } = setup({
        micMode: 'hands-free',
      });
      rpc.state.stt = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      expect(await registry.turnOn('a', () => '')).toBe('cancelled');
      expect(devices.start).not.toHaveBeenCalled();

      rpc.state.stt = 'local';
      await registry.turnOn('a', () => '');
      const loop = registry.activeFor('a')?.loop;
      await loop?.pauseListening();
      rpc.state.stt = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      expect(await loop?.start()).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(devices.start).toHaveBeenCalledTimes(1);
    });
  });

  describe('with cloud speech-to-text', () => {
    function cloud() {
      const harness = setup();
      harness.rpc.state.stt = 'elevenlabs';
      return harness;
    }

    it('closes the pending clip question on exit, keeps the draft and reports the dropped words', async () => {
      const { registry, rpc, dialogs, confirm } = setup();
      await registry.turnOn('a', () => 'keep my words');
      expect(confirm).not.toHaveBeenCalled();
      const session = registry.activeFor('a');
      if (!session) throw new Error('Live voice is off.');
      const composer = {
        send: jest.fn(),
        takeDraft: jest.fn(),
        reportLostWords: jest.fn(),
        dropAttachments: jest.fn(),
      };
      registry.bindComposer('a', composer);
      rpc.state.stt = 'elevenlabs';
      confirm.mockRestore();
      await speakClip(session);
      expect(dialogs.isOpen()).toBe(true);
      await registry.turnOff();
      await new Promise((resolve) => setTimeout(resolve, 200));
      await flush();
      expect(dialogs.isOpen()).toBe(false);
      dialogs.handleConfirm();
      expect(rpc.transcriptions).toHaveLength(0);
      expect(composer.takeDraft).toHaveBeenCalledWith('keep my words');
      expect(composer.reportLostWords).toHaveBeenCalledTimes(1);
    });

    it('asks again when a previously local reply provider joins the cloud set', async () => {
      const { registry, rpc, confirm } = cloud();
      await registry.turnOn('a', () => '');
      expect(confirm).toHaveBeenCalledTimes(1);
      rpc.state.tts = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      const session = registry.activeFor('a');
      if (!session) throw new Error('Live voice is off.');
      await speakClip(session);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(rpc.transcriptions).toHaveLength(0);
    });

    it('asks before the first microphone and only once in an app run', async () => {
      const { registry, confirm, devices, owner } = cloud();
      confirm.mockImplementationOnce(async () => {
        expect(devices.start).not.toHaveBeenCalled();
        expect(owner.owner()).toBeNull();
        return true;
      });
      expect(await registry.turnOn('a', () => '')).toBe('on');
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(
            'Your voice will be sent to ElevenLabs',
          ),
        }),
      );
      await registry.turnOff();
      expect(await registry.turnOn('b', () => '')).toBe('on');
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(devices.start).toHaveBeenCalledTimes(2);
    });

    it('claims nothing after a refusal, and asks again next time', async () => {
      const { registry, confirm, devices, owner } = cloud();
      confirm.mockResolvedValueOnce(false);
      expect(await registry.turnOn('a', () => 'text')).toBe('cancelled');
      expect(registry.activeFor('a')).toBeNull();
      expect(owner.owner()).toBeNull();
      expect(devices.start).not.toHaveBeenCalled();
      expect(await registry.turnOn('a', () => 'text')).toBe('on');
      expect(confirm).toHaveBeenCalledTimes(2);
    });

    it('leads to Voice settings', async () => {
      const { registry, confirm, setCurrentView } = cloud();
      await registry.turnOn('a', () => '');
      const [options] = confirm.mock.calls[0] as unknown as [
        { link: { open(): void } },
      ];
      options.link.open();
      expect(setCurrentView).toHaveBeenCalledWith('settings');
    });

    it('asks when the provider becomes a cloud one while voice is on', async () => {
      const { registry, confirm, devices, rpc } = setup();
      await registry.turnOn('a', () => '');
      expect(confirm).not.toHaveBeenCalled();
      const loop = registry.activeFor('a')?.loop;
      loop?.cancelDraft();
      rpc.state.stt = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      expect(await loop?.start()).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(devices.start).toHaveBeenCalledTimes(1);
    });

    it('asks again when the provider becomes a cloud one between the check and the upload', async () => {
      const { registry, rpc, confirm } = setup();
      await registry.turnOn('a', () => '');
      const session = registry.activeFor('a');
      if (!session) throw new Error('Live voice is off.');
      rpc.state.beforeUpload = () => (rpc.state.stt = 'elevenlabs');
      confirm.mockResolvedValueOnce(false);
      await speakClip(session);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(rpc.transcriptions).toHaveLength(0);
      expect(session.store.draft().failedClip).toBe(true);
    });

    it('asks before a clip leaves when the provider changed under an open microphone', async () => {
      const { registry, rpc, confirm } = setup();
      await registry.turnOn('a', () => '');
      const session = registry.activeFor('a');
      if (!session) throw new Error('Live voice is off.');
      rpc.state.stt = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      await speakClip(session);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(rpc.transcriptions).toHaveLength(0);
      expect(session.store.draft().failedClip).toBe(true);
      expect(session.store.micState()).toBe('idle');
      expect(session.store.voiceActive()).toBe(true);
    });
  });

  describe('with cloud text-to-speech', () => {
    it('asks before the first microphone, and claims nothing after a refusal', async () => {
      const { registry, confirm, devices, owner, rpc } = setup();
      rpc.state.tts = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      expect(await registry.turnOn('a', () => '')).toBe('cancelled');
      expect(confirm).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Send spoken replies to the cloud?',
          message: expect.stringContaining(
            'will be sent to ElevenLabs to be spoken',
          ),
        }),
      );
      expect(owner.owner()).toBeNull();
      expect(devices.start).not.toHaveBeenCalled();
    });

    it('sends no reply text when the provider became cloud and the user refuses', async () => {
      const { registry, tabs, spoken, confirm, rpc } = setup();
      await registry.turnOn('a', () => '');
      expect(confirm).not.toHaveBeenCalled();
      rpc.state.tts = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      tabs.finishTurn('a', 'A private reply.');
      await flush();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(spoken()).toEqual([]);
      expect(registry.activeFor('a')?.store.muted()).toBe(true);
    });

    it('sends the reply to the provider that the user approved', async () => {
      const { registry, tabs, rpc, confirm } = setup();
      await registry.turnOn('a', () => '');
      rpc.state.tts = 'elevenlabs';
      confirm.mockResolvedValue(true);
      tabs.finishTurn('a', 'A reply.');
      await flush();
      const sent = rpc.call.mock.calls.filter(
        ([method]) => method === 'voice:synthesize',
      );
      expect(sent).toHaveLength(1);
      expect(sent[0][1]).toMatchObject({ expectedProviderId: 'elevenlabs' });
    });
  });

  describe('tap mode legacy VAD thresholds (B5 fix)', () => {
    it('does not start a 100 ms click in chat live voice (tap mode)', async () => {
      const { registry } = setup();
      await registry.turnOn('a', () => '');
      const session = registry.activeFor('a');
      if (!session) throw new Error('Live voice is off.');
      const loop = session.loop as unknown as {
        onFrame(samples: Float32Array, timeMs: number): void;
        speechDetected: boolean;
      };
      const loud = new Float32Array(128).fill(0.1);
      for (let t = 0; t <= 100; t += 20) {
        loop.onFrame(loud, t);
      }
      expect(loop.speechDetected).toBe(false);
    });
  });
});
