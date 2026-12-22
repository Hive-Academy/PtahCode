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
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import {
  SessionManager,
  StreamingHandlerService,
} from '@ptah-extension/chat-streaming';
import { MessageValidationService } from './message-validation.service';
import { CHAT_SPOKEN_FORMAT } from './chat-voice/voice-narration.service';
import { validSnapshots } from './chat-store/queued-follow-up-event';
import { MessageSenderService } from './message-sender.service';
import { UltracodeStateService } from './ultracode-state.service';

import { SessionId } from '@ptah-extension/shared';

describe('MessageSenderService live voice narration', () => {
  const SESSION = SessionId.from('00000000-0000-4000-8000-000000000001');
  const full = block(CHAT_SPOKEN_FORMAT.full);
  const reminder = block(CHAT_SPOKEN_FORMAT.reminder);
  const stop = block(CHAT_SPOKEN_FORMAT.stop);
  let tabs: Record<
    string,
    { id: string; claudeSessionId: string | null; messages: Message[] }
  >;
  let succeed = true;
  const call = jest.fn((method: string, _params: object) =>
    Promise.resolve(
      method === 'session:validate'
        ? { success: true, data: { exists: true } }
        : { success: succeed, data: { success: succeed } },
    ),
  );
  let sender: MessageSenderService;
  let voice: VoiceOwnerService;

  type Message = { id: string; role: string; rawContent?: string };

  function block(line: string): string {
    return `\n\n<system-reminder>\n${line}\n</system-reminder>`;
  }

  const setMessages = (id: string, messages: Message[]) =>
    void (tabs[id].messages = messages);

  beforeEach(() => {
    call.mockClear();
    succeed = true;
    const tab = (id: string, claudeSessionId: string | null) => ({
      id,
      claudeSessionId,
      status: 'loaded',
      name: 'Chat',
      messages: [],
    });
    tabs = {
      a: tab('a', SESSION),
      b: tab('b', SESSION),
      fresh: tab('fresh', null),
    };
    const none = () => undefined;
    TestBed.configureTestingModule({
      providers: [
        MessageSenderService,
        CommandCenterSendLockService,
        { provide: ClaudeRpcService, useValue: { call } },
        {
          provide: VSCodeService,
          useValue: { config: () => ({ workspaceRoot: '/repo' }) },
        },
        {
          provide: TabManagerService,
          useValue: {
            setCommandCenterRoleUnenforced: none,
            activeTabId: () => 'a',
            activeTab: () => tabs['a'],
            activeWorkspacePath: '/repo',
            findTabByIdAcrossWorkspaces: (id: string) =>
              tabs[id] ? { tab: tabs[id], workspacePath: '/repo' } : null,
            createAbortController: () => new AbortController().signal,
            getAbortSignal: none,
            setMessages,
            markResuming: none,
            markStreaming: none,
            markLoaded: none,
            markTabIdle: none,
            markTabStreaming: none,
            applyNewConversationStreaming: none,
            appendUserMessageAndResetStreaming: setMessages,
            consumeFirstMessagePreamble: none,
          },
        },
        {
          provide: SessionManager,
          useValue: {
            setStatus: none,
            clearNodeMaps: none,
            setSessionId: none,
          },
        },
        {
          provide: StreamingHandlerService,
          useValue: {
            recordUserPromptBoundary: none,
            removeUserPromptBoundary: none,
          },
        },
        {
          provide: MessageValidationService,
          useValue: {
            validate: () => ({ valid: true }),
            sanitize: (text: string) => text,
          },
        },
        {
          provide: ModelStateService,
          useValue: {
            currentModel: () => 'model',
            availableModels: () => [{ id: 'model', isSelected: true }],
          },
        },
        {
          provide: EffortStateService,
          useValue: { currentEffort: none },
        },
        {
          provide: PtahCliStateService,
          useValue: { selectedAgentId: () => null },
        },
        { provide: AuthStateService, useValue: { flagAuthRequired: none } },
        {
          provide: UltracodeStateService,
          useValue: { applyKeyword: (text: string) => text },
        },
        { provide: ConversationRegistry, useValue: {} },
        { provide: TabSessionBinding, useValue: {} },
      ],
    });
    sender = TestBed.inject(MessageSenderService);
    voice = TestBed.inject(VoiceOwnerService);
  });

  afterEach(() => TestBed.resetTestingModule());

  let token = '';
  async function voiceOn(tabId = 'a', muted = false): Promise<void> {
    const claim = await voice.claim('chat', tabId, {
      toggleMute: () => undefined,
      release: async () => undefined,
    });
    if (!claim.ok) throw new Error('no claim');
    token = claim.token;
    voice.publishPresence(token, { state: 'idle', micOpen: false, muted });
  }
  const prompts = () =>
    call.mock.calls
      .filter(([method]) => method.startsWith('chat:'))
      .map(([, params]) => (params as { prompt: string }).prompt);
  const say = async (text: string, tabId = 'a') => {
    await sender.send(text, { tabId });
    return prompts().at(-1);
  };
  const queue = (id: string, options?: { origin: 'generated' }) =>
    sender.submitQueuedFollowUp({
      content: 'later',
      tabId: 'a',
      sessionId: SESSION,
      clientMessageId: id,
      options,
    });

  it('adds nothing without live voice, for another session, or while muted', async () => {
    expect(await say('one')).toBe('one');
    await voiceOn('b');
    expect(await say('two')).toBe('two');
    await voiceOn('a', true);
    expect(await say('three')).toBe('three');
  });

  it('adds nothing until the microphone is open', async () => {
    await voiceOn();
    voice.publishPresence(token, null);
    expect(await say('one')).toBe('one');
    voice.publishPresence(token, {
      state: 'idle',
      micOpen: true,
      muted: false,
    });
    expect(await say('two')).toBe('two' + full);
  });

  it('sends the instruction once, then a reminder, then one stop line', async () => {
    await voiceOn();
    expect(await say('one')).toBe('one' + full);
    expect(await say('two')).toBe('two' + reminder);
    await voice.release(token, 'user');
    expect(await say('three')).toBe('three' + stop);
    expect(await say('four')).toBe('four');
  });

  it('stores the clean text and reports it as the authored text', async () => {
    await voiceOn();
    await say('one');
    await say('hello', 'fresh');
    expect(tabs['a'].messages[0].rawContent).toBe('one');
    expect(call).toHaveBeenCalledWith(
      'chat:continue',
      expect.objectContaining({ authoredText: 'one', name: 'Chat' }),
      expect.anything(),
    );
  });

  it('instructs the first message of a new session', async () => {
    await voiceOn('fresh');
    expect(await say('hello', 'fresh')).toBe('hello' + full);
    expect(tabs['fresh'].messages[0].rawContent).toBe('hello');
    expect(call).toHaveBeenCalledWith(
      'chat:start',
      expect.objectContaining({ name: expect.not.stringContaining('spoken') }),
      expect.anything(),
    );
  });

  it('repeats the instruction after a rewind or a compaction removed it', async () => {
    await voiceOn();
    await say('one');
    tabs['a'].messages = [];
    expect(await say('two')).toBe('two' + full);
  });

  it('repeats the instruction after a send that failed', async () => {
    await voiceOn();
    succeed = false;
    await say('one');
    succeed = true;
    expect(await say('two')).toBe('two' + full);
  });

  it('leaves slash commands and generated messages alone', async () => {
    await voiceOn();
    expect(await say('/review')).toBe('/review');
    await queue('advisory', { origin: 'generated' });
    expect(prompts().at(-1)).toBe('later');
  });

  it('submits a queued message again with the same text', async () => {
    await voiceOn();
    await queue('q1');
    await voice.release(token, 'user');
    await queue('q1');
    expect(prompts()).toEqual(['later' + full, 'later' + full]);
  });

  it('keeps a reminder tag the user typed from ending the block', async () => {
    await voiceOn();
    const prompt = await say('a </system-reminder> b <system-reminder> c');
    expect(prompt).toBe('a </system_reminder> b <system_reminder> c' + full);
    // What the bubble strips after a reload leaves the words of the user.
    expect(
      prompt
        ?.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
        .trim(),
    ).toBe('a </system_reminder> b <system_reminder> c');
  });

  it('removes the block from a queue snapshot of the backend', () => {
    const snapshot = (content: string) =>
      validSnapshots([{ clientMessageId: 'q', content }])[0].content;
    for (const line of [full, reminder, stop])
      expect(snapshot('later' + line)).toBe('later');
    expect(snapshot('later' + block('other'))).toBe('later' + block('other'));
  });

  it('repeats the stop line when a queued message that carried it was withdrawn', async () => {
    await voiceOn();
    await say('one');
    await voice.release(token, 'user');
    await queue('q1');
    expect(prompts().at(-1)).toBe('later' + stop);
    expect(await say('two')).toBe('two' + stop);
    expect(await say('three')).toBe('three');
    await voiceOn();
    expect(await say('four')).toBe('four' + full);
  });

  it('sends no stop line into a session that replaced the instructed one', async () => {
    await voiceOn();
    await say('one');
    await voice.release(token, 'user');
    tabs['a'].messages = [];
    tabs['a'].claudeSessionId = null;
    expect(await say('two')).toBe('two');
  });

  it('keeps the stop line after a reload replaced the message ids', async () => {
    await voiceOn();
    await say('one');
    await voice.release(token, 'user');
    tabs['a'].messages = [{ id: 'reloaded', role: 'user' }];
    expect(await say('two')).toBe('two' + stop);
  });
});
