import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  AppStateManager,
  COMMAND_CENTER_ENDPOINT_MS_KEY,
  COMMAND_CENTER_HANDS_FREE_PRESET_KEY,
  COMMAND_CENTER_MIC_MODE_KEY,
  COMMAND_CENTER_SEND_WAIT_MS_KEY,
  SURFACE_ACTIVE,
} from '@ptah-extension/core';
import {
  ConfirmationDialogService,
  QueuedFollowUpStore,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import {
  ChatMessageHandler,
  CloudSpeechConsentService,
  MessageSenderService,
} from '@ptah-extension/chat';
import { StreamRouter } from '@ptah-extension/chat-routing';
import { CommandCenterPageComponent } from '../components/command-center-page.component';
import { CommandCenterProjectionSource } from '../components/command-center-projection.source';
import { createHarness } from '../integration/integration-harness.testing';
import { CommandCenterVoiceService } from './command-center-voice.service';
import {
  CaptureError,
  PcmCapture,
  summarizeVoiceProviders,
  VoiceSessionLoop,
} from '@ptah-extension/live-voice';

describe('CommandCenterVoiceService', () => {
  const create = URL.createObjectURL;
  const revoke = URL.revokeObjectURL;
  const clip = { audioBase64: 'AA==', mimeType: 'audio/wav' } as const;

  beforeEach(() => {
    jest.spyOn(PcmCapture.prototype, 'start').mockResolvedValue(undefined);
    jest.spyOn(PcmCapture.prototype, 'stop').mockResolvedValue(undefined);
    jest.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    jest
      .spyOn(HTMLMediaElement.prototype, 'pause')
      .mockImplementation(() => undefined);
    jest
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => undefined);
    URL.createObjectURL = jest.fn(() => 'blob:reply');
    URL.revokeObjectURL = jest.fn();
  });

  afterEach(() => {
    TestBed.resetTestingModule();
    jest.restoreAllMocks();
    URL.createObjectURL = create;
    URL.revokeObjectURL = revoke;
  });

  /**
   * Answers the next call of one method. Every other call, such as the
   * consent check that runs before a clip or a sentence, keeps its answer.
   */
  function answerOnce(
    rpc: { call: jest.Mock },
    method: string,
    answer: () => unknown,
  ): void {
    const previous = rpc.call.getMockImplementation();
    let used = false;
    rpc.call.mockImplementation((called: string, ...rest: unknown[]) => {
      if (!used && called === method) {
        used = true;
        return answer();
      }
      return previous?.(called, ...rest);
    });
  }

  type Provider = 'local' | 'elevenlabs';

  /** What the host answers: the provider setup, a transcript and speech. */
  function answerWith(
    rpc: { call: jest.Mock },
    stt: Provider = 'local',
    tts: Provider = 'local',
  ): void {
    rpc.call.mockImplementation(async (method: string) => ({
      success: true,
      data: {
        ok: true,
        config: {
          sttProvider: stt,
          ttsProvider: tts,
          local: { sttDownloaded: true, ttsDownloaded: true },
          elevenlabs: { apiKeyConfigured: true, sttModelId: 'm', voiceId: 'v' },
        },
        transcript: 'Check the build.',
        ...(method === 'voice:synthesize' ? clip : {}),
      },
    }));
  }

  async function prepare(stt: Provider = 'local', tts: Provider = 'local') {
    const h = createHarness();
    const page = h.fixture.componentInstance.page;
    const service = TestBed.inject(CommandCenterVoiceService);
    const port = TestBed.inject(VoiceOwnerService);
    answerWith(h.rpc, stt, tts);
    await page.open();
    page.coordinator.chooseCurrentTab();
    const tabId = page.store.markedTabId() ?? '';
    TestBed.tick();
    return { h, page, service, port, tabId };
  }

  async function start(mode: 'hands-free' | 'tap' | 'ptt' = 'hands-free') {
    const { h, page, service, port, tabId } = await prepare();
    await page.voice.setMicMode(mode);
    const started = mode === 'ptt' ? page.voice.startPtt() : page.startVoice();
    expect(await started).toBe(true);
    expect(port.presence()).not.toBeNull();
    TestBed.tick();
    expect(port.presence()).toEqual({
      ownerTabId: tabId,
      surface: 'command-center',
      state: 'listening',
      muted: false,
      micOpen: true,
    });
    expect(port.isActive(tabId)).toBe(true);

    async function reply() {
      h.pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'The build passed.',
        },
      ]);
      TestBed.tick();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalled();
      expect(port.presence()?.state).toBe('speaking');
    }

    function expectStopped() {
      expect(page.store.micState()).toBe('idle');
      expect(page.store.voiceActive()).toBe(false);
      expect(port.presence()).toBeNull();
      expect(port.isActive(tabId)).toBe(false);
      expect(PcmCapture.prototype.stop).toHaveBeenCalledTimes(1);
    }

    return { ...h, service, port, page, tabId, reply, expectStopped };
  }

  it.each([
    ['bash', { chatMode: 'agent', command: 'echo approved' }],
    ['ptah_browser_click', { origin: 'https://example.com' }],
  ])(
    'refuses voice Approve for %s while still accepting Deny',
    async (toolName, toolInput) => {
      const { h, service, tabId } = await prepare();
      h.chat.permissionRequests.set([
        {
          id: 'approval',
          tabId,
          toolName,
          toolInput,
          description: 'Review on full card',
          timestamp: 1,
          timeoutAt: 0,
        },
      ]);
      TestBed.tick();
      expect(await service.submitDraft('Approve', 'voice')).toBe('refused');
      expect(h.chat.handlePermissionResponse).not.toHaveBeenCalled();
      expect(service.answerPermission('approval', 'Deny')).toBe(true);
      expect(h.chat.handlePermissionResponse).toHaveBeenCalledWith({
        id: 'approval',
        decision: 'deny',
      });
    },
  );

  it('preserves playback and the marked session across page destruction and re-entry', async () => {
    const { fixture, page, service, port, tabId, reply } = await start();
    const exit = jest.spyOn(service.voice, 'exit');
    const open = jest.spyOn(page.coordinator, 'openStart');
    await page.sendCommand('Check the build.');
    await reply();
    fixture.destroy();
    expect(exit).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    const next = TestBed.createComponent(CommandCenterPageComponent);
    next.detectChanges();
    expect(next.componentInstance.page.voice).toBe(service.voice);
    expect(page.store.markedTabId()).toBe(tabId);
    expect(open).not.toHaveBeenCalled();
    expect(port.presence()?.state).toBe('speaking');
    expect(URL.revokeObjectURL).not.toHaveBeenCalled();
    next.destroy();
  });

  it('never speaks a template line for a delegated work transition, but keeps the visual indicator current', async () => {
    const { fixture, service, projectionInput, rpc, page } = await start();
    expect(page.projection).toBe(service.projection);
    expect(page.now).toBe(service.now);
    const synthesizeCallsBefore = rpc.call.mock.calls.filter(
      ([method]) => method === 'voice:synthesize',
    ).length;
    fixture.destroy();
    const change = (state: 'running' | 'completed') => {
      projectionInput.update((input) => ({
        ...input,
        children: [
          {
            tabId: 'child-tab',
            sessionId: 'child-session',
            parentSessionId: input.rootSessionId,
            state,
            name: 'Implementation',
          },
        ],
      }));
      TestBed.tick();
    };
    change('running');
    change('completed');
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    const synthesizeCallsAfter = rpc.call.mock.calls.filter(
      ([method]) => method === 'voice:synthesize',
    ).length;
    expect(synthesizeCallsAfter).toBe(synthesizeCallsBefore);
    const next = TestBed.createComponent(CommandCenterPageComponent);
    next.detectChanges();
    expect(next.componentInstance.page.projection().nodes[1]?.state).toBe(
      'completed',
    );
    next.destroy();
  });

  it('stops computing the projection when voice and the page are both off', async () => {
    const { fixture, service, projectionInput, page } = await start();
    const input = TestBed.inject(CommandCenterProjectionSource).input;
    fixture.destroy();
    await service.endVoice();
    TestBed.tick();
    const nodes = page.store.nodes();
    expect(nodes.length).toBeGreaterThan(0);
    jest.mocked(input).mockClear();
    projectionInput.update((value) => ({ ...value, rootSessionId: 'changed' }));
    TestBed.tick();
    expect(service.projection()).toEqual({ nodes: [], edges: [] });
    expect(input).not.toHaveBeenCalled();
    expect(page.store.nodes()).toBe(nodes);
  });

  it.each(['tap', 'ptt'] as const)(
    'reports the open device during a %s send until transcription finishes',
    async (mode) => {
      const { page, port, rpc } = await start(mode);
      let finishTranscription!: () => void;
      const pending = new Promise<void>((resolve) => {
        finishTranscription = resolve;
      });
      answerOnce(rpc, 'voice:transcribe', async () => {
        await pending;
        return {
          success: true,
          data: { ok: true, transcript: 'Check the build.' },
        };
      });
      const transcription = page.voice['onClip'](clip);
      const sending = page.voice.finishDraft();
      TestBed.tick();
      expect(page.store.micState()).toBe('sending');
      expect(PcmCapture.prototype.stop).not.toHaveBeenCalled();
      expect(port.presence()?.micOpen).toBe(true);

      finishTranscription();
      await transcription;
      expect(await sending).toBe('sent');
      TestBed.tick();
      expect(PcmCapture.prototype.stop).toHaveBeenCalledTimes(1);
      expect(port.presence()?.micOpen).toBe(false);
    },
  );

  it('cancels a pending pointer hold on page destroy without losing the draft', async () => {
    const { h, page, port } = await prepare();
    await page.voice.setMicMode('ptt');
    page.voice.editDraft('Keep this draft');
    const pending = page.voice.startPtt();
    expect(page.store.micState()).toBe('idle');
    h.fixture.destroy();
    expect(await pending).toBe(false);
    expect(PcmCapture.prototype.start).not.toHaveBeenCalled();
    expect(page.store.captureOpen()).toBe(false);
    expect(page.store.draft().text).toBe('Keep this draft');
    expect(port.presence()).toBeNull();
  });

  it('keeps an active flow toast on re-entry and clears it on an inactive visit', async () => {
    const { fixture, page, service } = await start();
    fixture.destroy();
    page.store.setToast({ message: 'Check the workspace.', tone: 'error' });
    service.pageEntered();
    expect(page.store.toast()?.message).toBe('Check the workspace.');
    service.pageLeft();
    await service.endVoice();
    page.store.setToast({ message: 'Open a workspace.', tone: 'error' });
    service.pageEntered();
    expect(page.store.toast()).toBeNull();
  });

  describe('app-wide voice owner', () => {
    const chatControls = (
      release: () => Promise<void> = async () => undefined,
    ) => ({
      toggleMute: jest.fn(),
      release: jest.fn(release),
    });

    it('releases a chat session before it opens the microphone', async () => {
      const { page, service, port, tabId } = await prepare();
      let finish: () => void = () => undefined;
      const chat = chatControls(() => new Promise((r) => (finish = r)));
      await port.claim('chat', 'chat-tab', chat);
      const starting = service.startVoice();
      await new Promise((r) => setTimeout(r, 0));
      expect(chat.release).toHaveBeenCalledWith('preempted');
      expect(PcmCapture.prototype.start).not.toHaveBeenCalled();
      expect(page.store.captureOpen()).toBe(false);
      finish();
      expect(await starting).toBe(true);
      expect(port.owner()).toMatchObject({
        surface: 'command-center',
        tabId,
      });
    });

    it('goes silent, closes the microphone and keeps the draft when a chat session takes over', async () => {
      const { rpc, page, service, port, reply, expectStopped } = await start();
      await service.sendCommand('Check the build.');
      await reply();
      expect(service.stopAvailable()).toBe(true);
      await service.sendCommand('Check it again.');
      page.voice.editDraft('Half a thought');
      const claim = port.claim('chat', 'chat-tab', chatControls());
      expect(PcmCapture.prototype.stop).toHaveBeenCalledTimes(1);
      expect((await claim).ok).toBe(true);
      expect(port.owner()?.surface).toBe('chat');
      expect(port.presence()).toBeNull();
      expect(page.store.draft().text).toBe('Half a thought');
      expectStopped();
      // The reply that was on its way arrives after the handover.
      const synthesized = () =>
        rpc.call.mock.calls.filter(([m]) => m === 'voice:synthesize').length;
      const before = synthesized();
      page.voice.onTurnBoundary('The build passes.', 2);
      TestBed.tick();
      expect(synthesized()).toBe(before);
      expect(service.stopAvailable()).toBe(false);
    });

    it('gives the claim back and keeps the draft and the error when the microphone fails', async () => {
      const { page, service, port } = await prepare();
      page.voice.editDraft('Keep this draft');
      jest
        .mocked(PcmCapture.prototype.start)
        .mockRejectedValueOnce(new CaptureError('denied'));
      expect(await service.startVoice()).toBe(false);
      expect(port.owner()).toBeNull();
      expect(page.store.voiceError()?.kind).toBe('mic-denied');
      expect(page.store.micState()).toBe('error');
      expect(page.store.draft().text).toBe('Keep this draft');
    });

    it('opens nothing when voice ends while the claim waits', async () => {
      const { service, port } = await prepare();
      let finish: () => void = () => undefined;
      await port.claim(
        'chat',
        'chat-tab',
        chatControls(() => new Promise((r) => (finish = r))),
      );
      const starting = service.startVoice();
      await new Promise((r) => setTimeout(r, 0));
      const ending = service.endVoice();
      finish();
      expect(await starting).toBe(false);
      await ending;
      expect(port.owner()).toBeNull();
      expect(PcmCapture.prototype.start).not.toHaveBeenCalled();
    });
  });

  it('starts unmuted after repeated Stop, including playback of the next reply', async () => {
    const { page, port, service, reply } = await start();
    port.toggleMute();
    expect(page.store.muted()).toBe(true);
    port.stop();
    await service.endVoice();
    expect(page.store.muted()).toBe(false);
    expect(await page.startVoice()).toBe(true);
    expect(port.presence()?.muted).toBe(false);
    await page.sendCommand('Check the build.');
    await reply();
  });

  it('sends a transcript and speaks its turn reply while away', async () => {
    const { fixture, service, sender, reply } = await start('tap');
    fixture.destroy();
    await service.voice['onClip'](clip);
    expect(await service.voice.finishDraft()).toBe('sent');
    expect(sender.send).toHaveBeenCalledWith(
      'Check the build.',
      expect.anything(),
    );
    await reply();
  });

  it('keeps the stream visible until Stop releases the device and playback', async () => {
    const { fixture, service, tabService, port, tabId, reply, expectStopped } =
      await start();
    expect(tabService.registerVisibleTab).toHaveBeenCalledTimes(2);
    fixture.destroy();
    expect(tabService.unregisterVisibleTab).toHaveBeenCalledTimes(1);
    expect(tabService.visibleTabIds().has(tabId)).toBe(true);
    await service.sendCommand('Check the build.');
    await reply();
    port.stop();
    port.stop();
    expectStopped();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:reply');
    expect(tabService.unregisterVisibleTab).toHaveBeenCalledTimes(2);
    expect(tabService.visibleTabIds().has(tabId)).toBe(false);
    expect(tabService.unregisterVisibleTab).toHaveBeenLastCalledWith(tabId);
  });

  it('keeps Stop abortable from pending speech alone, with no backend turn streaming (gap c)', async () => {
    const { service, reply } = await start();
    await service.sendCommand('Check the build.');
    await reply();
    // The turn that produced this reply has already finished (its pulse is a
    // success terminal); only the still-playing speech remains. Stop must
    // stay abortable from hasPendingSpeechWork alone, not from a streaming tab.
    expect(service.stopAvailable()).toBe(true);
  });

  it('still speaks a backend-started reply with no prior send (lane/child completion)', async () => {
    const { service, reply } = await start();
    // No sendCommand first: this pulse has no armed human send of its own,
    // so the service arms it retroactively — it must still reach the user.
    await reply();
    expect(service.stopAvailable()).toBe(true);
  });

  describe('opening block before the work (answer first)', () => {
    const OPENING = '<!-- spoken: I will check the build. -->';
    const BOTH = `${OPENING}\nChecking.\n<!-- spoken: The build passed. -->\nDone.`;
    const streamOf = (withTool: boolean, opening = OPENING) => ({
      currentMessageId: 'm1',
      eventsByMessage: new Map([
        [
          'm1',
          [
            {
              id: 'e0',
              eventType: 'text_delta',
              timestamp: 1,
              messageId: 'm1',
              blockIndex: 0,
              delta: opening,
            },
            ...(withTool
              ? [
                  {
                    id: 'e1',
                    eventType: 'tool_start',
                    timestamp: 2,
                    messageId: 'm1',
                    toolCallId: 't1',
                    toolName: 'Bash',
                    isTaskTool: false,
                  },
                ]
              : []),
          ],
        ],
      ]),
    });
    const spokenTexts = (rpc: { call: jest.Mock }): string[] =>
      rpc.call.mock.calls
        .filter(([method]) => method === 'voice:synthesize')
        .map(([, params]) => (params as { text: string }).text);
    const flushTurn = async () => {
      TestBed.tick();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
    };

    it('speaks the opening of a turn the user started while it works, then only the closing block', async () => {
      const { rpc, tabs, pulses, service, tabId, port } = await start();
      await service.sendCommand('Check the build.');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'streaming', streamingState: streamOf(true) }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['I will check the build.']);
      // The reply is not finished: the voice still waits for the turn.
      expect(port.presence()?.state).not.toBeNull();
      expect(service.voice['awaitingBoundary']).toBe(true);

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: BOTH,
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([
        'I will check the build.',
        'The build passed.',
      ]);
      expect(service.voice['awaitingBoundary']).toBe(false);
    });

    it('speaks the opening from the held-back state while the page is not the chat surface', async () => {
      const { rpc, tabs, service, tabId, queued } = await start();
      await service.sendCommand('Check the build.');
      // The tab's own state stays empty: the chat layer holds the updates back.
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([]);
      queued(tabId, streamOf(true));
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['I will check the build.']);
    });

    it('speaks the opening of its own turn when the stream starts before the send settles', async () => {
      const { rpc, tabs, sender, service, tabId } = await start();
      let accept!: () => void;
      sender.send.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            accept = () => resolve({ success: true });
          }),
      );
      const sent = service.sendCommand('Check the build.');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'streaming', streamingState: streamOf(true) }
            : tab,
        ),
      );
      await flushTurn();
      accept();
      expect(await sent).toBe(true);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['I will check the build.']);
    });

    it('streams a reply without tools as sentences close without waiting for a tool call', async () => {
      const { rpc, tabs, pulses, service, tabId } = await start();
      await service.sendCommand('Check the build.');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'streaming', streamingState: streamOf(false) }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['I will check the build.']);
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: OPENING,
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['I will check the build.']);
    });

    it('streams sentences of a block as they arrive and speaks a mid-turn block between tools', async () => {
      const { rpc, tabs, pulses, service, tabId } = await start();
      await service.sendCommand('Check the build.');
      const setStream = (deltas: string[]) =>
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId
              ? {
                  ...tab,
                  status: 'streaming',
                  streamingState: {
                    currentMessageId: 'm1',
                    eventsByMessage: new Map([
                      [
                        'm1',
                        deltas.map((delta, index) => ({
                          id: `e${index}`,
                          eventType: 'text_delta' as const,
                          timestamp: index + 1,
                          messageId: 'm1',
                          blockIndex: 0,
                          delta,
                        })),
                      ],
                    ]),
                  },
                }
              : tab,
          ),
        );

      setStream(['<!-- spoken: First sentence. Second ']);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['First sentence.']);

      setStream([
        '<!-- spoken: First sentence. Second ',
        'sentence. -->\n',
        '<!-- spoken: Mid-turn note. -->',
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([
        'First sentence.',
        'Second sentence.',
        'Mid-turn note.',
      ]);

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage:
            '<!-- spoken: First sentence. Second sentence. -->\n<!-- spoken: Mid-turn note. -->\n<!-- spoken: Final answer. -->',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([
        'First sentence.',
        'Second sentence.',
        'Mid-turn note.',
        'Final answer.',
      ]);
    });

    it('replays pre-arm deltas of the same user send once armed, while ignoring text of an earlier turn', async () => {
      const { rpc, tabs, sender, service, tabId } = await start();
      // Earlier backend turn already streaming before the user sends.
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                status: 'streaming',
                streamingState: {
                  currentMessageId: 'm0',
                  messageEventIds: ['m0'],
                  eventsByMessage: new Map([
                    [
                      'm0',
                      [
                        {
                          id: 'e0',
                          eventType: 'text_delta' as const,
                          timestamp: 1,
                          messageId: 'm0',
                          blockIndex: 0,
                          delta: '<!-- spoken: Earlier turn text. -->',
                        },
                      ],
                    ],
                  ]),
                },
              }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([]);

      let accept!: () => void;
      sender.send.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            accept = () => resolve({ success: true });
          }),
      );
      const sent = service.sendCommand('Check the build.');

      // Deltas for the new user send arrive before armVoiceTurn runs.
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                status: 'streaming',
                streamingState: {
                  currentMessageId: 'm1',
                  messageEventIds: ['m0', 'u1', 'm1'],
                  eventsByMessage: new Map([
                    [
                      'm0',
                      [
                        {
                          id: 'e0',
                          eventType: 'text_delta' as const,
                          timestamp: 1,
                          messageId: 'm0',
                          blockIndex: 0,
                          delta: '<!-- spoken: Earlier turn text. -->',
                        },
                      ],
                    ],
                    [
                      'u1',
                      [
                        {
                          id: 'u1-start',
                          eventType: 'message_start' as const,
                          timestamp: 2,
                          messageId: 'u1',
                          role: 'user' as const,
                        },
                      ],
                    ],
                    [
                      'm1',
                      [
                        {
                          id: 'e1',
                          eventType: 'text_delta' as const,
                          timestamp: 3,
                          messageId: 'm1',
                          blockIndex: 0,
                          delta: '<!-- spoken: Replayed start. -->',
                        },
                      ],
                    ],
                  ]),
                },
              }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([]);

      accept();
      expect(await sent).toBe(true);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Replayed start.']);
    });

    it('gives a backend-started turn no opening and speaks its result at the end', async () => {
      const { rpc, tabs, pulses, tabId } = await start();
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'streaming', streamingState: streamOf(true) }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([]);
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: BOTH,
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['The build passed.']);
    });

    it('reads the plain reply of a backend-started turn that has no spoken block', async () => {
      const { rpc, pulses, tabId } = await start();
      const plain =
        'The build passed. All twelve tests are green and the lane is done.';
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: plain,
        },
      ]);
      await flushTurn();
      // The speech is cut into sentences, but nothing of the reply is dropped.
      expect(spokenTexts(rpc).join(' ')).toBe(plain);
    });

    it.each([
      ['aborted_streaming', false],
      ['aborted_tools', false],
      ['api_error', true],
    ] as const)(
      'on a turn that ends with %s keeps its queued streamed speech: %s',
      async (terminalReason, kept) => {
        const { tabs, pulses, service, tabId } = await start();
        await service.sendCommand('Check the build.');
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId
              ? {
                  ...tab,
                  status: 'streaming',
                  streamingState: streamOf(
                    false,
                    `${OPENING}\n<!-- spoken: Now the tests. -->`,
                  ),
                }
              : tab,
          ),
        );
        await flushTurn();
        const attempts = [...service.voice['streamBlocks'].values()].map(
          (entry) => entry.group.attempt,
        );
        expect(attempts).toHaveLength(2);
        const queued = () =>
          attempts.map((id) => service.voice['playback'].hasAttempt(id));
        expect(queued()).toEqual([true, true]);

        // The normal chat or tile Stop: the voice layer only sees the pulse.
        pulses.set([
          { tabId, seq: 1, classification: 'error', terminalReason },
        ]);
        await flushTurn();
        expect(queued()).toEqual([kept, kept]);
      },
    );

    it('drops the opening of a turn that Stop work ended', async () => {
      const { rpc, tabs, service, tabId } = await start();
      await service.sendCommand('Check the build.');
      await service.stopWork();
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'streaming', streamingState: streamOf(true) }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([]);
    });

    it('drops streamed chunks while the tab is marked stopped even with an armed turn', async () => {
      const { rpc, tabs, service, tabId } = await start();
      await service.sendCommand('Check the build.');
      service['stoppedTabId'] = tabId;
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'streaming', streamingState: streamOf(false) }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([]);
    });

    it('drops a cut block closing tail at turn end after Skip even without a pending() poll in between', async () => {
      const { rpc, tabs, pulses, service, tabId } = await start();
      await service.sendCommand('Check the build.');
      const setStream = (deltas: string[]) =>
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId
              ? {
                  ...tab,
                  status: 'streaming',
                  streamingState: {
                    currentMessageId: 'm1',
                    messageEventIds: ['m1'],
                    eventsByMessage: new Map([
                      [
                        'm1',
                        deltas.map((delta, index) => ({
                          id: `e${index}`,
                          eventType: 'text_delta' as const,
                          timestamp: index + 1,
                          messageId: 'm1',
                          blockIndex: 0,
                          delta,
                        })),
                      ],
                    ]),
                  },
                }
              : tab,
          ),
        );

      setStream(['<!-- spoken: First sentence. Held ']);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['First sentence.']);

      // Skip cuts the block; closing delta and terminal pulse land together with no pending() in between.
      service.interruptSpeech();
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage:
            '<!-- spoken: First sentence. Held second sentence. -->',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['First sentence.']);
    });

    it('keeps mute sticky for a block started while muted so unmuting does not play from the middle', async () => {
      const { rpc, tabs, pulses, service, tabId } = await start();
      await service.sendCommand('Check the build.');
      service.voice.toggleOutputMute();
      const setStream = (deltas: string[]) =>
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId
              ? {
                  ...tab,
                  status: 'streaming',
                  streamingState: {
                    currentMessageId: 'm1',
                    messageEventIds: ['m1'],
                    eventsByMessage: new Map([
                      [
                        'm1',
                        deltas.map((delta, index) => ({
                          id: `e${index}`,
                          eventType: 'text_delta' as const,
                          timestamp: index + 1,
                          messageId: 'm1',
                          blockIndex: 0,
                          delta,
                        })),
                      ],
                    ]),
                  },
                }
              : tab,
          ),
        );

      setStream(['<!-- spoken: Muted start. Middle ']);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([]);

      service.voice.toggleOutputMute();
      setStream([
        '<!-- spoken: Muted start. Middle ',
        'part. -->\n<!-- spoken: Fresh block. -->',
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Fresh block.']);

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage:
            '<!-- spoken: Muted start. Middle part. -->\n<!-- spoken: Fresh block. -->',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Fresh block.']);
    });

    it('skips all later messages of a running backend turn at sendCommand until a user message_start', async () => {
      const { rpc, tabs, service, tabId } = await start();
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                status: 'loaded',
                streamingState: {
                  currentMessageId: 'm0',
                  messageEventIds: ['m0'],
                  eventsByMessage: new Map([
                    [
                      'm0',
                      [
                        {
                          id: 'e0',
                          eventType: 'text_delta' as const,
                          timestamp: 1,
                          messageId: 'm0',
                          blockIndex: 0,
                          delta: '<!-- spoken: Running turn first message. -->',
                        },
                      ],
                    ],
                  ]),
                },
              }
            : tab,
        ),
      );

      await service.sendCommand('New command.');

      // A later message of the still-running backend turn (no user message_start yet) must not stream.
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                status: 'streaming',
                streamingState: {
                  currentMessageId: 'm1',
                  messageEventIds: ['m0', 'm1'],
                  eventsByMessage: new Map([
                    [
                      'm0',
                      [
                        {
                          id: 'e0',
                          eventType: 'text_delta' as const,
                          timestamp: 1,
                          messageId: 'm0',
                          blockIndex: 0,
                          delta: '<!-- spoken: Running turn first message. -->',
                        },
                      ],
                    ],
                    [
                      'm1',
                      [
                        {
                          id: 'e1',
                          eventType: 'text_delta' as const,
                          timestamp: 2,
                          messageId: 'm1',
                          blockIndex: 0,
                          delta:
                            '<!-- spoken: Running turn second message. -->',
                        },
                      ],
                    ],
                  ]),
                },
              }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([]);

      // Once user message_start u1 arrives, m2 streams under the new send.
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                status: 'streaming',
                streamingState: {
                  currentMessageId: 'm2',
                  messageEventIds: ['m0', 'm1', 'u1', 'm2'],
                  eventsByMessage: new Map([
                    [
                      'u1',
                      [
                        {
                          id: 'u1-start',
                          eventType: 'message_start' as const,
                          timestamp: 3,
                          messageId: 'u1',
                          role: 'user' as const,
                        },
                      ],
                    ],
                    [
                      'm2',
                      [
                        {
                          id: 'e2',
                          eventType: 'text_delta' as const,
                          timestamp: 4,
                          messageId: 'm2',
                          blockIndex: 0,
                          delta: '<!-- spoken: User turn reply. -->',
                        },
                      ],
                    ],
                  ]),
                },
              }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['User turn reply.']);
    });

    it('passes a skipCurrent-trimmed single-block remainder with heardAny false so the skipped prefix is not repeated', async () => {
      const { rpc, tabs, pulses, service, tabId } = await start();
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                status: 'streaming',
                streamingState: {
                  currentMessageId: 'm0',
                  messageEventIds: ['m0'],
                  eventsByMessage: new Map([
                    [
                      'm0',
                      [
                        {
                          id: 'e0',
                          eventType: 'text_delta' as const,
                          timestamp: 1,
                          messageId: 'm0',
                          blockIndex: 0,
                          delta: '<!-- spoken: Skipped prefix. ',
                        },
                      ],
                    ],
                  ]),
                },
              }
            : tab,
        ),
      );
      await service.sendCommand('Check next.');
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage:
            '<!-- spoken: Skipped prefix. Untrimmed tail. -->',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Untrimmed tail.']);
    });

    it('streams a new reply when an idle reused streamingState object appends a message without a user message_start', async () => {
      const { rpc, tabs, pulses, service, tabId } = await start();

      // Case A: leftover completed state on a loaded tab (message_complete) reused for the next turn.
      const reusedCompleted: NonNullable<
        ReturnType<typeof tabs>[number]['streamingState']
      > = {
        currentMessageId: 'm0',
        messageEventIds: ['m0'],
        eventsByMessage: new Map([
          [
            'm0',
            [
              {
                id: 'e0',
                eventType: 'text_delta' as const,
                timestamp: 1,
                messageId: 'm0',
                blockIndex: 0,
                delta: '<!-- spoken: Old finished turn. -->',
              },
              {
                id: 'e0-done',
                eventType: 'message_complete' as const,
                timestamp: 2,
                messageId: 'm0',
                stopReason: 'end_turn',
              },
            ],
          ],
        ]),
      };
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'loaded', streamingState: reusedCompleted }
            : tab,
        ),
      );

      await service.sendCommand('New question.');

      reusedCompleted.currentMessageId = 'm1';
      reusedCompleted.messageEventIds.push('m1');
      reusedCompleted.eventsByMessage.set('m1', [
        {
          id: 'e1',
          eventType: 'text_delta' as const,
          timestamp: 3,
          messageId: 'm1',
          blockIndex: 0,
          delta: '<!-- spoken: Reply on reused state. -->',
        },
      ]);
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? {
                ...tab,
                status: 'streaming',
                streamingState: { ...reusedCompleted },
              }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply on reused state.']);

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: '<!-- spoken: Reply on reused state. -->',
        },
      ]);
      await flushTurn();

      // Case B: previous turn settled via terminal pulse without clearing streamingState or adding message_complete.
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'loaded', streamingState: reusedCompleted }
            : tab,
        ),
      );
      await service.sendCommand('Second question.');

      reusedCompleted.currentMessageId = 'm2';
      reusedCompleted.messageEventIds.push('m2');
      reusedCompleted.eventsByMessage.set('m2', [
        {
          id: 'e2',
          eventType: 'text_delta' as const,
          timestamp: 4,
          messageId: 'm2',
          blockIndex: 0,
          delta: '<!-- spoken: Second turn on reused state. -->',
        },
      ]);
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'streaming', streamingState: reusedCompleted }
            : tab,
        ),
      );
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([
        'Reply on reused state.',
        'Second turn on reused state.',
      ]);
    });
  });

  describe('steered follow-up into a running turn (Codex steer vs Claude queue)', () => {
    const spokenTexts = (rpc: { call: jest.Mock }): string[] =>
      rpc.call.mock.calls
        .filter(([method]) => method === 'voice:synthesize')
        .map(([, params]) => (params as { text: string }).text);
    const flushTurn = async () => {
      TestBed.tick();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
    };
    const steeredStream = (clientMessageId: string) => {
      const event = {
        id: `${clientMessageId}:steer-start`,
        eventType: 'message_start' as const,
        timestamp: 2,
        sessionId: 'sess-1',
        source: 'complete' as const,
        messageId: clientMessageId,
        clientMessageId,
        role: 'user' as const,
        promptBoundary: 'steered' as const,
      };
      return {
        currentMessageId: 'm1',
        events: new Map([[event.id, event]]),
        eventsByMessage: new Map([[clientMessageId, [event]]]),
      };
    };

    const startRealQueueHarness = async () => {
      TestBed.configureTestingModule({
        providers: [
          { provide: SURFACE_ACTIVE, useValue: signal(true) },
          { provide: StreamRouter, useValue: {} },
        ],
      });
      const h = createHarness({ realSender: true });
      (h.chat as unknown as Record<string, unknown>)['organizationAvailable'] =
        signal(false);
      const streamingHandler = TestBed.inject(
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        require('@ptah-extension/chat-streaming').StreamingHandlerService,
      ) as { removeUserPromptBoundary?: jest.Mock };
      streamingHandler.removeUserPromptBoundary = jest.fn();
      Object.assign(h.tabService, {
        activeTabId: () => h.tabs()[0]?.id ?? null,
        streamingTabIds: jest.fn(() => new Set<string>()),
        removedWorkspace$: jest.fn(() => null),
        markResuming: jest.fn(),
        markLoaded: jest.fn(),
        markTabIdle: jest.fn(),
        markStreaming: jest.fn(),
        setCommandCenterRolePending: jest.fn(),
        setMessages: jest.fn((id: string, messages: unknown[]) =>
          h.tabs.update((items) =>
            items.map((tab) =>
              tab.id === id
                ? { ...tab, messages: messages as typeof tab.messages }
                : tab,
            ),
          ),
        ),
      });
      const page = h.fixture.componentInstance.page;
      TestBed.inject(ChatMessageHandler);
      const service = TestBed.inject(CommandCenterVoiceService);
      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const continueCalls: Array<Record<string, unknown>> = [];
      let refusePlainWhenBusy = false;
      let busy = false;
      h.rpc.call.mockImplementation(async (method: string, params: unknown) => {
        if (method === 'session:validate') {
          return { success: true, data: { exists: true } };
        }
        if (method === 'workspace:getInfo') {
          return {
            success: true,
            data: { activeFolder: '/repo', folders: ['/repo'] },
          };
        }
        if (method === 'chat:continue') {
          const payload = params as Record<string, unknown>;
          continueCalls.push(payload);
          if (
            refusePlainWhenBusy &&
            busy &&
            payload['queueIntent'] !== 'next-turn'
          ) {
            return {
              success: false,
              errorCode: 'CODEX_BUSY',
              error: 'Codex is busy',
              data: {
                success: false,
                errorCode: 'CODEX_BUSY',
                error: 'Codex is busy',
              },
            };
          }
          if (payload['queueIntent'] === 'next-turn') {
            return {
              success: true,
              data: {
                success: true,
                sessionId: payload['sessionId'],
                enqueued: true,
                queueState: 'queued',
              },
            };
          }
          return {
            success: true,
            data: {
              success: true,
              sessionId: payload['sessionId'],
              enqueued: true,
            },
          };
        }
        return {
          success: true,
          data: {
            ok: true,
            config: {
              sttProvider: 'local',
              ttsProvider: 'local',
              local: { sttDownloaded: true, ttsDownloaded: true },
              elevenlabs: { apiKeyConfigured: false },
            },
            transcript: 'Check the build.',
            ...(method === 'voice:synthesize' ? clip : {}),
          },
        };
      });
      await page.open();
      page.coordinator.chooseCurrentTab();
      const tabId = page.store.markedTabId() ?? '';
      await page.voice.setMicMode('hands-free');
      expect(await page.startVoice()).toBe(true);
      TestBed.tick();
      return {
        ...h,
        page,
        service,
        followUpStore,
        tabId,
        continueCalls,
        setBusy: (value: boolean) => {
          busy = value;
        },
        setRefusePlainWhenBusy: (value: boolean) => {
          refusePlainWhenBusy = value;
        },
      };
    };

    it('keeps a Stop-restored draft after a short noise and sends it with new speech', async () => {
      const { page, service, tabs, rpc, followUpStore, continueCalls } =
        await startRealQueueHarness();
      tabs.update((items) =>
        items.map((tab) => ({ ...tab, status: 'streaming' })),
      );
      await flushTurn();
      expect(await service.submitDraft('Check tests.', 'voice')).toBe('sent');
      await flushTurn();
      const withdrawn = followUpStore.entries();
      expect(withdrawn[0].phase).toBe('queued');
      answerOnce(rpc, 'chat:abort', () => ({
        success: true,
        data: { withdrawn },
      }));
      const stopping = service.stopWork();
      expect(service.stopWork()).toBe(stopping);
      expect(await stopping).toBe(true);
      tabs.update((items) =>
        items.map((tab) => ({ ...tab, status: 'loaded' })),
      );
      await flushTurn();
      expect(page.store.draft().text).toBe('Check tests.');
      expect(page.store.micState()).toBe('hands-free-listening');
      const loop = service.voice;
      const discarded = jest.spyOn(PcmCapture.prototype, 'discardUtterance');
      jest.useFakeTimers({ doNotFake: ['performance'] });
      try {
        // 110 ms confirms onset but falls short of the minimum utterance.
        for (const time of [0, 100, 110, 2500])
          loop['onFrame'](new Float32Array([time < 110 ? 0.5 : 0]), time);
        expect(discarded).toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(10000);
        expect(continueCalls).toHaveLength(1);
        expect(page.store.draft().text).toBe('Check tests.');
        await loop['onClip'](clip);
        await jest.advanceTimersByTimeAsync(10000);
        expect(continueCalls).toHaveLength(2);
        expect(continueCalls[1]['prompt']).toContain('Check tests.');
        expect(continueCalls[1]['prompt']).toContain('Check the build');
      } finally {
        jest.useRealTimers();
      }
    });

    it('queues a hands-free follow-up with queueIntent next-turn while running instead of failing with CODEX_BUSY', async () => {
      const {
        rpc,
        tabs,
        pulses,
        service,
        followUpStore,
        tabId,
        continueCalls,
        setBusy,
        setRefusePlainWhenBusy,
      } = await startRealQueueHarness();
      setRefusePlainWhenBusy(true);

      // Turn A starts and is running.
      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      setBusy(true);
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      // Voice follow-up B while A runs must queue via queueIntent: 'next-turn', not fail with CODEX_BUSY.
      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      expect(continueCalls).toHaveLength(2);
      const idB = continueCalls[1]['clientMessageId'] as string;
      expect(continueCalls[1]['queueIntent']).toBe('next-turn');
      expect(typeof idB).toBe('string');
      expect(followUpStore.get(idB)?.phase).toBe('queued');

      // Pulse 1 finishes A (not stale while B has not spoken); Pulse 2 finishes B and speaks its reply.
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A.']);

      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
        ),
      );
      setBusy(false);
      pulses.set([
        {
          tabId,
          seq: 2,
          classification: 'success',
          lastAssistantMessage: 'Reply to B.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A.', 'Reply to B.']);
      expect(service['armedTurns']).toEqual([]);
    });

    it('keeps a normal queued follow-up (Claude) across two terminal pulses with queueIntent next-turn', async () => {
      const { rpc, tabs, pulses, service, tabId, continueCalls } =
        await startRealQueueHarness();
      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      // Claude queues B behind A without steering: two turns, two terminal pulses.
      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      expect(continueCalls[1]['queueIntent']).toBe('next-turn');
      await flushTurn();

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A.',
        },
      ]);
      await flushTurn();
      // A speaks because B has not spoken yet; B is now armed for pulse 2.
      expect(spokenTexts(rpc)).toEqual(['Reply to A.']);
      expect(service['armedTurns']).toHaveLength(1);

      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
        ),
      );
      pulses.set([
        {
          tabId,
          seq: 2,
          classification: 'success',
          lastAssistantMessage: 'Reply to B.',
        },
      ]);
      await flushTurn();

      expect(spokenTexts(rpc)).toEqual(['Reply to A.', 'Reply to B.']);
      expect(service['armedTurns']).toEqual([]);
    });

    it('gives each queued hands-free follow-up its own terminal pulse and speaks each reply when it finishes before the next speaks', async () => {
      const { rpc, tabs, pulses, service, tabId } =
        await startRealQueueHarness();
      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
      await flushTurn();

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A.']);
      expect(service['armedTurns']).toHaveLength(1);
      expect(service.voice['queuedTurns']).toHaveLength(1);

      pulses.set([
        {
          tabId,
          seq: 2,
          classification: 'success',
          lastAssistantMessage: 'Reply to B.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A.', 'Reply to B.']);
      expect(service['armedTurns']).toHaveLength(1);
      expect(service.voice['queuedTurns']).toEqual([]);

      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
        ),
      );
      pulses.set([
        {
          tabId,
          seq: 3,
          classification: 'success',
          lastAssistantMessage: 'Reply to C.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([
        'Reply to A.',
        'Reply to B.',
        'Reply to C.',
      ]);
      expect(service['armedTurns']).toEqual([]);
    });

    it('collapses a queued voice follow-up when chat:queued-steer matches its clientMessageId and aligns the next turn', async () => {
      const {
        rpc,
        tabs,
        pulses,
        queued,
        service,
        tabId,
        continueCalls,
        setBusy,
        setRefusePlainWhenBusy,
      } = await startRealQueueHarness();
      setRefusePlainWhenBusy(true);

      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      setBusy(true);
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      // B is queued while A runs, then the user steers B via chat:queued-steer.
      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      const idB = continueCalls[1]['clientMessageId'] as string;
      expect(continueCalls[1]['queueIntent']).toBe('next-turn');
      queued(tabId, steeredStream(idB));
      await flushTurn();

      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
        ),
      );
      setBusy(false);
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A and B.',
        },
      ]);
      await flushTurn();

      expect(spokenTexts(rpc)).toEqual(['Reply to A and B.']);
      expect(service['armedTurns']).toEqual([]);
      expect(service.voice['awaitingBoundary']).toBe(false);

      // Next turn C gets its own arm and speaks its own reply (no off-by-one).
      expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
        ),
      );
      pulses.set([
        {
          tabId,
          seq: 2,
          classification: 'success',
          lastAssistantMessage: 'Reply to C.',
        },
      ]);
      await flushTurn();

      expect(spokenTexts(rpc)).toEqual(['Reply to A and B.', 'Reply to C.']);
      expect(service['armedTurns']).toEqual([]);
    });

    it('does not collapse any voice arm when an unrelated steer (e.g. composer) arrives', async () => {
      const { rpc, tabs, pulses, queued, service, tabId } =
        await startRealQueueHarness();

      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      // Unrelated steer from the composer must NOT collapse voice arm B.
      queued(tabId, steeredStream('composer-unrelated-id'));
      await flushTurn();
      expect(service.voice['queuedTurns']).toHaveLength(1);

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A and composer.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A and composer.']);
      expect(service['armedTurns']).toHaveLength(1);

      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
        ),
      );
      pulses.set([
        {
          tabId,
          seq: 2,
          classification: 'success',
          lastAssistantMessage: 'Reply to B.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual([
        'Reply to A and composer.',
        'Reply to B.',
      ]);
      expect(service['armedTurns']).toEqual([]);
    });

    it('collapses directly on an early matching steer before send settles, while ignoring an early unrelated steer', async () => {
      const { rpc, tabs, pulses, queued, service, tabId } =
        await startRealQueueHarness();
      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      // Hold sender.send pending after enqueuing B so the steer arrives while
      // `sendPromise` is genuinely still in flight.
      const senderService = TestBed.inject(MessageSenderService);
      const originalSend = senderService.send.bind(senderService);
      let releaseSend!: () => void;
      jest
        .spyOn(senderService, 'send')
        .mockImplementationOnce(async (msg, opts) => {
          const result = await originalSend(msg, opts);
          await new Promise<void>((resolve) => {
            releaseSend = resolve;
          });
          return result;
        });

      const followUpStore = TestBed.inject(QueuedFollowUpStore);
      const sentB = service.sendCommand('Message B');
      let settled = false;
      void sentB.then(() => {
        settled = true;
      });
      await flushTurn();
      const idB = followUpStore.forTab(tabId).at(-1)?.clientMessageId ?? '';
      expect(idB).not.toBe('');
      expect(settled).toBe(false);

      // Unrelated early steer arrives first: must NOT collapse B; matching idB arrives before send settles.
      queued(tabId, steeredStream('composer-early'));
      await flushTurn();
      queued(tabId, steeredStream(idB));
      await flushTurn();
      expect(settled).toBe(false);

      releaseSend();
      expect(await sentB).toBe(true);
      await flushTurn();
      expect(service.voice['queuedTurns']).toHaveLength(0);
      expect(service['armedTurns']).toHaveLength(1);

      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
        ),
      );
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A and B.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A and B.']);
      expect(service['armedTurns']).toEqual([]);
    });

    it('speaks the combined reply when multiple follow-ups are queued and the newest is steered into the running turn', async () => {
      const { rpc, tabs, pulses, queued, service, tabId, continueCalls } =
        await startRealQueueHarness();
      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
      const idC = continueCalls[2]['clientMessageId'] as string;

      // C is steered into A while B remains queued.
      queued(tabId, steeredStream(idC));
      await flushTurn();
      expect(service.voice['queuedTurns']).toHaveLength(1);

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A and C.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A and C.']);
    });

    it.each(['failed', 'withdrawn'] as const)(
      'clears the awaited arm when a promoted queued voice follow-up ends %s so the next pulse is not spoken as its reply',
      async (outcome) => {
        const {
          rpc,
          tabs,
          pulses,
          followUpStore,
          service,
          tabId,
          continueCalls,
        } = await startRealQueueHarness();
        expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
          ),
        );
        await flushTurn();

        expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
        const idB = continueCalls[1]['clientMessageId'] as string;

        // A finishes and promotes B to the awaited turn.
        pulses.set([
          {
            tabId,
            seq: 1,
            classification: 'success',
            lastAssistantMessage: 'Reply to A.',
          },
        ]);
        await flushTurn();
        expect(service['armedTurns']).toHaveLength(1);
        expect(service.voice['awaitingBoundary']).toBe(true);

        // B fails or is withdrawn before producing a turn.
        followUpStore.settle(idB, outcome);
        await flushTurn();

        expect(service['armedTurns']).toEqual([]);
        expect(service.voice['awaitingBoundary']).toBe(false);
        expect(service.voice['queuedTurns']).toEqual([]);

        if (outcome === 'failed') {
          expect(service.store.draft().text).toBe('Message B');
          expect(service.store.sendError()).toBe('failed');
        }

        // An unrelated pulse arrives without an active user arm; it must not carry B's reply arm/latency mark.
        pulses.set([
          {
            tabId,
            seq: 2,
            classification: 'success',
            lastAssistantMessage: 'Unrelated pulse.',
          },
        ]);
        await flushTurn();
        expect(service['armedTurns']).toEqual([]);
        expect(service.getLatencyMarks()).toEqual([]);

        // A subsequent turn C still aligns 1:1 with its own pulse.
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
          ),
        );
        expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
        pulses.set([
          {
            tabId,
            seq: 3,
            classification: 'success',
            lastAssistantMessage: 'Reply to C.',
          },
        ]);
        await flushTurn();
        expect(spokenTexts(rpc)).toEqual([
          'Reply to A.',
          'Unrelated pulse.',
          'Reply to C.',
        ]);
        expect(service['armedTurns']).toEqual([]);
      },
    );

    it.each(['failed', 'withdrawn'] as const)(
      'retires a queued voice follow-up that ends %s before promotion without shifting a later queued turn',
      async (outcome) => {
        const {
          rpc,
          tabs,
          pulses,
          followUpStore,
          service,
          tabId,
          continueCalls,
        } = await startRealQueueHarness();
        expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
          ),
        );
        await flushTurn();

        expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
        expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
        const idB = continueCalls[1]['clientMessageId'] as string;

        followUpStore.settle(idB, outcome);
        await flushTurn();

        pulses.set([
          {
            tabId,
            seq: 1,
            classification: 'success',
            lastAssistantMessage: 'Reply to A.',
          },
        ]);
        await flushTurn();
        // B retired cleanly on promotion, leaving only C armed for pulse 2.
        expect(service['armedTurns']).toHaveLength(1);
        expect(service.voice['queuedTurns']).toEqual([]);

        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
          ),
        );
        pulses.set([
          {
            tabId,
            seq: 2,
            classification: 'success',
            lastAssistantMessage: 'Reply to C.',
          },
        ]);
        await flushTurn();
        expect(spokenTexts(rpc)).toEqual(['Reply to A.', 'Reply to C.']);
        expect(service['armedTurns']).toEqual([]);
        expect(service.voice['awaitingBoundary']).toBe(false);
      },
    );

    it('retires a promoted queued arm when a late steer arrives after the terminal pulse', async () => {
      const { rpc, tabs, pulses, queued, service, tabId, continueCalls } =
        await startRealQueueHarness();
      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      const idB = continueCalls[1]['clientMessageId'] as string;

      // Pulse 1 fires BEFORE the steered boundary reaches the renderer.
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A and B.',
        },
      ]);
      await flushTurn();
      expect(service['armedTurns']).toHaveLength(1);

      // Late steer arrives for idB: the prematurely promoted arm retires cleanly.
      queued(tabId, steeredStream(idB));
      await flushTurn();
      expect(service['armedTurns']).toEqual([]);
      expect(service.voice['awaitingBoundary']).toBe(false);

      // Next send C stays aligned with Pulse 2.
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
        ),
      );
      expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
      pulses.set([
        {
          tabId,
          seq: 2,
          classification: 'success',
          lastAssistantMessage: 'Reply to C.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A and B.', 'Reply to C.']);
    });

    it('collapses synchronously via QueuedFollowUpStore even when streamingState is cleared in the same flush as the pulse', async () => {
      const {
        rpc,
        tabs,
        pulses,
        followUpStore,
        service,
        tabId,
        continueCalls,
      } = await startRealQueueHarness();
      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      const idB = continueCalls[1]['clientMessageId'] as string;

      // Same flush: steered notification settles QueuedFollowUpStore, streamingState
      // clears to undefined, and terminal pulse 1 arrives before effects flush.
      followUpStore.settle(idB, 'steered');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId
            ? { ...tab, status: 'loaded', streamingState: undefined }
            : tab,
        ),
      );
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A and B.',
        },
      ]);
      await flushTurn();

      expect(spokenTexts(rpc)).toEqual(['Reply to A and B.']);
      expect(service['armedTurns']).toEqual([]);
    });

    it('speaks the combined reply when multiple follow-ups are queued and the newest is steered into the running turn', async () => {
      const { rpc, tabs, pulses, queued, service, tabId, continueCalls } =
        await startRealQueueHarness();
      expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
      tabs.update((items) =>
        items.map((tab) =>
          tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
        ),
      );
      await flushTurn();

      expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
      expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
      const idC = continueCalls[2]['clientMessageId'] as string;

      // C is steered into A while B remains queued.
      queued(tabId, steeredStream(idC));
      await flushTurn();
      expect(service.voice['queuedTurns']).toHaveLength(1);

      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Reply to A and C.',
        },
      ]);
      await flushTurn();
      expect(spokenTexts(rpc)).toEqual(['Reply to A and C.']);
    });

    it.each(['failed', 'withdrawn'] as const)(
      'clears the awaited arm when a promoted queued voice follow-up ends %s so the next pulse is not spoken as its reply',
      async (outcome) => {
        const {
          rpc,
          tabs,
          pulses,
          followUpStore,
          service,
          tabId,
          continueCalls,
        } = await startRealQueueHarness();
        expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
          ),
        );
        await flushTurn();

        expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
        const idB = continueCalls[1]['clientMessageId'] as string;

        // A finishes and promotes B to the awaited turn.
        pulses.set([
          {
            tabId,
            seq: 1,
            classification: 'success',
            lastAssistantMessage: 'Reply to A.',
          },
        ]);
        await flushTurn();
        expect(service['armedTurns']).toHaveLength(1);
        expect(service.voice['awaitingBoundary']).toBe(true);

        // B fails or is withdrawn before producing a turn.
        followUpStore.settle(idB, outcome);
        await flushTurn();

        expect(service['armedTurns']).toEqual([]);
        expect(service.voice['awaitingBoundary']).toBe(false);
        expect(service.voice['queuedTurns']).toEqual([]);

        if (outcome === 'failed') {
          expect(service.store.draft().text).toBe('Message B');
          expect(service.store.sendError()).toBe('failed');
        }

        // An unrelated pulse arrives without an active user arm; it must not carry B's reply arm/latency mark.
        pulses.set([
          {
            tabId,
            seq: 2,
            classification: 'success',
            lastAssistantMessage: 'Unrelated pulse.',
          },
        ]);
        await flushTurn();
        expect(service['armedTurns']).toEqual([]);
        expect(service.getLatencyMarks()).toEqual([]);

        // A subsequent turn C still aligns 1:1 with its own pulse.
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
          ),
        );
        expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
        pulses.set([
          {
            tabId,
            seq: 3,
            classification: 'success',
            lastAssistantMessage: 'Reply to C.',
          },
        ]);
        await flushTurn();
        expect(spokenTexts(rpc)).toEqual([
          'Reply to A.',
          'Unrelated pulse.',
          'Reply to C.',
        ]);
        expect(service['armedTurns']).toEqual([]);
      },
    );

    it.each(['failed', 'withdrawn'] as const)(
      'retires a queued voice follow-up that ends %s before promotion without shifting a later queued turn',
      async (outcome) => {
        const {
          rpc,
          tabs,
          pulses,
          followUpStore,
          service,
          tabId,
          continueCalls,
        } = await startRealQueueHarness();
        expect(await service.submitDraft('Message A', 'voice')).toBe('sent');
        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId ? { ...tab, status: 'streaming' } : tab,
          ),
        );
        await flushTurn();

        expect(await service.submitDraft('Message B', 'voice')).toBe('sent');
        expect(await service.submitDraft('Message C', 'voice')).toBe('sent');
        const idB = continueCalls[1]['clientMessageId'] as string;

        followUpStore.settle(idB, outcome);
        await flushTurn();

        pulses.set([
          {
            tabId,
            seq: 1,
            classification: 'success',
            lastAssistantMessage: 'Reply to A.',
          },
        ]);
        await flushTurn();
        // B retired cleanly on promotion, leaving only C armed for pulse 2.
        expect(service['armedTurns']).toHaveLength(1);
        expect(service.voice['queuedTurns']).toEqual([]);

        tabs.update((items) =>
          items.map((tab) =>
            tab.id === tabId ? { ...tab, status: 'loaded' } : tab,
          ),
        );
        pulses.set([
          {
            tabId,
            seq: 2,
            classification: 'success',
            lastAssistantMessage: 'Reply to C.',
          },
        ]);
        await flushTurn();
        expect(spokenTexts(rpc)).toEqual(['Reply to A.', 'Reply to C.']);
        expect(service['armedTurns']).toEqual([]);
        expect(service.voice['awaitingBoundary']).toBe(false);
      },
    );

    it('scans only new messageEventIds entries instead of rescanning prior messages on text deltas', async () => {
      const { service, tabId, queued } = await start();
      await service.sendCommand('Message A');

      const getSpy = jest.fn();
      const eventsByMessage = new Map<string, never[]>();
      const originalGet = eventsByMessage.get.bind(eventsByMessage);
      eventsByMessage.get = (key: string) => {
        getSpy(key);
        return originalGet(key);
      };
      const state = {
        currentMessageId: 'm1',
        events: new Map(),
        messageEventIds: ['m1'],
        eventsByMessage,
        toolCallMap: new Map(),
        textAccumulators: new Map(),
        toolInputAccumulators: new Map(),
        currentTokenUsage: null,
        revision: 1,
      };
      queued(tabId, state);
      await flushTurn();
      expect(getSpy).toHaveBeenCalledTimes(1);
      expect(getSpy).toHaveBeenCalledWith('m1');

      // Simulated text_delta: revision bumps, messageEventIds length stays 1 -> no rescan.
      state.revision = 2;
      queued(tabId, state);
      await flushTurn();
      expect(getSpy).toHaveBeenCalledTimes(1);

      // New message boundary appended -> only the new message id is inspected.
      state.messageEventIds.push('m2');
      state.revision = 3;
      queued(tabId, state);
      await flushTurn();
      expect(getSpy).toHaveBeenCalledTimes(2);
      expect(getSpy).toHaveBeenLastCalledWith('m2');
    });
  });

  it("keeps the user's own two replies after a same-tab peer reply is misattributed and dropped, and leaves a clean state after (TASK_2026_2553_03d0 pulse misattribution)", async () => {
    const { rpc, pulses, service, tabId } = await start();
    const tick = async () => {
      TestBed.tick();
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      TestBed.tick();
    };
    // Each reply's sentence only counts as finished once its audio element's
    // 'onended' fires (browserAudioFactory sets this instead of listening),
    // so capture every Audio instance created and end the latest one on cue.
    const audioInstances: HTMLAudioElement[] = [];
    const OriginalAudio = window.Audio;
    window.Audio = function (this: unknown, src?: string): HTMLAudioElement {
      const instance = new OriginalAudio(src);
      audioInstances.push(instance);
      return instance;
    } as unknown as typeof Audio;
    const endLatestAudio = () =>
      audioInstances.at(-1)?.onended?.(new Event('ended'));
    try {
      // A is armed first.
      await service.sendCommand('Message A');

      // A same-tab peer/lane completion arrives before A's own completion. The
      // service's pulse correlation has no origin check, so it wrongly treats
      // this as A's own completion and arms its reply under A's epoch. Hold
      // its synthesis pending so it is still unplayed when B is sent.
      let resolvePeerSynth!: (value: {
        success: true;
        data: typeof clip & { ok: true };
      }) => void;
      const peerSynth = new Promise<{
        success: true;
        data: typeof clip & { ok: true };
      }>((resolve) => {
        resolvePeerSynth = resolve;
      });
      answerOnce(rpc, 'voice:synthesize', () => peerSynth);
      pulses.set([
        {
          tabId,
          seq: 1,
          classification: 'success',
          lastAssistantMessage: 'Peer reply text',
        },
      ]);
      await tick();
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

      // B is confirmed before the peer reply starts playing: this bumps the
      // shared 'reply' epoch and invalidates/drops the still-pending peer
      // sentence (the accepted PR 1 limit, not a regression).
      await service.sendCommand('Message B');

      // The peer's synthesis finishes late; it must never play.
      resolvePeerSynth({ success: true, data: { ...clip, ok: true } });
      await tick();
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

      // A's real completion lands in B's slot and speaks; B's real completion
      // then finds no arm, is armed retroactively, and speaks on its own.
      // Fact 1: both of the user's own sends still get their reply spoken.
      pulses.set([
        {
          tabId,
          seq: 2,
          classification: 'success',
          lastAssistantMessage: 'Reply to A',
        },
      ]);
      await tick();
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
      endLatestAudio();
      await tick();

      pulses.set([
        {
          tabId,
          seq: 3,
          classification: 'success',
          lastAssistantMessage: 'Reply to B',
        },
      ]);
      await tick();
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(2);
      endLatestAudio();
      await tick();

      const synthesizedTexts = rpc.call.mock.calls
        .filter(([method]) => method === 'voice:synthesize')
        .map(([, params]) => (params as { text: string }).text);
      expect(synthesizedTexts).toEqual([
        'Peer reply text',
        'Reply to A',
        'Reply to B',
      ]);

      // Fact 3: state is clean afterward — no leftover armed turn, Stop is
      // gone, and the next voice send still works normally.
      expect(service.stopAvailable()).toBe(false);
      expect(service['armedTurns']).toEqual([]);

      expect(await service.sendCommand('Message C')).toBe(true);
      expect(service['armedTurns']).toHaveLength(1);
      pulses.set([
        {
          tabId,
          seq: 4,
          classification: 'success',
          lastAssistantMessage: 'Reply to C',
        },
      ]);
      await tick();
      expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(3);
      endLatestAudio();
      await tick();
      expect(service.stopAvailable()).toBe(false);
    } finally {
      window.Audio = OriginalAudio;
    }
  });

  it.each(['close', 'reset', 'forceClose'] as const)(
    'ends voice only for the marked tab on %s',
    async (kind) => {
      const { closed, tabId, service, expectStopped } = await start();
      for (const listener of closed)
        listener({ tabId: 'other', kind, sessionId: null });
      expect(service.active()).toBe(true);
      for (const listener of closed) listener({ tabId, kind, sessionId: null });
      expectStopped();
    },
  );

  it('shows a safe toast and clears presence if exit rejects after release', async () => {
    const { service, expectStopped, page } = await start();
    const exit = service.voice.exit.bind(service.voice);
    jest.spyOn(service.voice, 'exit').mockImplementationOnce(async () => {
      await exit();
      throw new Error('device shutdown failed');
    });
    await service.endVoice();
    expectStopped();
    expect(page.store.toast()?.message).toBe('Could not stop voice capture.');
  });

  it('ends voice when the marked tab changes', async () => {
    const { page, expectStopped } = await start();
    page.store.setSession('next', null, '/repo');
    TestBed.tick();
    expectStopped();
  });

  it('ends voice if the bound session changes within the same tab', async () => {
    const { page, tabId, expectStopped } = await start();
    page.store.setSession(tabId, 'different-session', '/repo');
    TestBed.tick();
    expectStopped();
  });

  it('announces a pending prompt while the page is gone', async () => {
    const { fixture, questions, tabId, service } = await start();
    fixture.destroy();
    const prompt = jest.spyOn(service.voice, 'onPendingPrompt');
    questions.set([
      {
        id: 'question',
        tabId,
        questions: [
          {
            question: 'Which branch?',
            header: 'Branch',
            options: [],
            multiSelect: false,
          },
        ],
      },
    ]);
    TestBed.tick();
    expect(prompt).toHaveBeenCalledTimes(1);
  });

  it('stops on workspace switch before an outstanding session list resolves', async () => {
    const { h, page, service, port, tabId } = await prepare();
    let finish!: () => void;
    jest.spyOn(page.coordinator, 'refreshSessions').mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const opening = service.open();
    page.coordinator.chooseCurrentTab();
    TestBed.tick();
    expect(await service.startVoice()).toBe(true);
    h.fixture.destroy();
    h.tabService.activeWorkspacePath = '/next';
    h.tabService.activeWorkspacePath$.set('/next');
    TestBed.tick();
    expect(page.store.markedTabId()).toBe(tabId);
    expect(port.presence()).toBeNull();
    expect(PcmCapture.prototype.stop).toHaveBeenCalledTimes(1);
    finish();
    await opening;
  });

  it('builds Status from the new projection before the store effect runs', async () => {
    const { h, page, tabId } = await prepare();
    expect(page.store.nodes()[0]?.id).toContain(tabId);
    h.tabs.update(([tab]) => [
      { ...tab, id: 'next', claudeSessionId: 'session-b' },
    ]);
    h.projectionInput.update((input) => ({
      ...input,
      rootTabId: 'next',
      rootSessionId: 'session-b',
    }));
    page.store.setSession('next', null, '/repo');
    await page.coordinator.sendStatusTurn('Status');
    expect(h.sender.send).toHaveBeenCalledWith(
      'Status',
      expect.objectContaining({
        commandCenterStatusContext: expect.stringContaining('root:next'),
      }),
    );
    expect(h.sender.send).not.toHaveBeenCalledWith(
      'Status',
      expect.objectContaining({
        commandCenterStatusContext: expect.stringContaining(tabId),
      }),
    );
  });

  it('keeps active readiness on failed refreshes but applies confirmed changes', async () => {
    const { service, page, rpc } = await start();
    const ready = page.store.provider();
    expect(ready.transcription).toBe(true);
    rpc.call.mockRejectedValueOnce(new Error('offline'));
    await service.open();
    expect(page.store.provider()).toBe(ready);
    rpc.call.mockResolvedValueOnce({ success: false, data: null });
    await service.open();
    expect(page.store.provider()).toBe(ready);
    rpc.call.mockResolvedValueOnce({
      success: true,
      data: {
        ok: true,
        config: {
          sttProvider: 'local',
          ttsProvider: 'local',
          local: { sttDownloaded: false, ttsDownloaded: true },
          elevenlabs: { apiKeyConfigured: false },
        },
      },
    });
    await service.open();
    expect(page.store.provider().transcription).toBe(false);
  });

  it.each(['same', 'different'])(
    'ignores an old acknowledgement after restarting on the %s tab',
    async (target) => {
      const { service, page, sender, fixture, tabs } = await start();
      let accept!: () => void;
      sender.send.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            accept = () => resolve({ success: true });
          }),
      );
      const arm = jest.spyOn(service.voice, 'armTypedTurn');
      const sent = service.sendCommand('Check the build.');
      fixture.destroy();
      await service.endVoice();
      if (target === 'different') {
        tabs.update(([tab]) => [{ ...tab, id: 'next' }]);
        page.store.setSession('next', null, '/repo');
        TestBed.tick();
      }
      expect(await service.startVoice()).toBe(true);
      accept();
      expect(await sent).toBe(true);
      expect(arm).not.toHaveBeenCalled();
    },
  );

  it('a fast completion that lands while the send is in flight still speaks exactly once confirmed (TASK_2026_2553_03d0 defect 2 #4)', async () => {
    const { service, sender, tabId, pulses } = await start();
    let accept!: () => void;
    sender.send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          accept = () => resolve({ success: true });
        }),
    );
    const sent = service.sendCommand('Check the build.');
    // The reply's own terminal pulse races ahead of the send's acceptance.
    // armTypedTurn is not reached yet for this tab (pendingSendTabs still
    // fences it), so the pulse is left unconsumed rather than mistaken for
    // a backend-started completion; the user hears nothing yet.
    pulses.set([
      {
        tabId,
        seq: 1,
        classification: 'success',
        lastAssistantMessage: 'The build passed.',
      },
    ]);
    TestBed.tick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    TestBed.tick();
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();

    // Order the user hears: silence until the send is confirmed, then the
    // one real reply to that message — never the pulse played early, and
    // never a second, duplicate playback of it once the send settles.
    accept();
    expect(await sent).toBe(true);
    TestBed.tick();
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    TestBed.tick();
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalledTimes(1);
  });

  it('invalidates a restart on reset while the old audio context closes', async () => {
    const { service, closed, tabId, expectStopped } = await start();
    let finish!: () => void;
    jest.mocked(PcmCapture.prototype.stop).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const stopping = service.endVoice();
    const restarting = service.startVoice();
    for (const listener of closed)
      listener({ tabId, kind: 'reset', sessionId: null });
    expect(await restarting).toBe(false);
    expect(PcmCapture.prototype.start).toHaveBeenCalledTimes(1);
    expectStopped();
    finish();
    await stopping;
  });

  it('ends voice when the workspace changes while away', async () => {
    const { fixture, tabService, expectStopped } = await start();
    fixture.destroy();
    tabService.activeWorkspacePath = '/next';
    tabService.activeWorkspacePath$.set('/next');
    TestBed.tick();
    expectStopped();
  });

  it('mutes only the output and ends capture on pagehide', async () => {
    const { port, expectStopped } = await start();
    port.toggleMute();
    TestBed.tick();
    expect(port.presence()).toMatchObject({ muted: true, micOpen: true });
    window.dispatchEvent(new Event('pagehide'));
    expectStopped();
  });

  it('releases capture and listeners on root destroy', async () => {
    const { closed, expectStopped } = await start();
    TestBed.resetTestingModule();
    expect(closed.size).toBe(0);
    expectStopped();
  });

  describe('saved voice timing settings', () => {
    afterEach(() => {
      localStorage.removeItem(COMMAND_CENTER_ENDPOINT_MS_KEY);
      localStorage.removeItem(COMMAND_CENTER_HANDS_FREE_PRESET_KEY);
      localStorage.removeItem(COMMAND_CENTER_SEND_WAIT_MS_KEY);
      localStorage.removeItem(COMMAND_CENTER_MIC_MODE_KEY);
    });

    it('applies the 1000 ms hands-free endpoint and defaults to the Normal preset', async () => {
      localStorage.setItem(COMMAND_CENTER_ENDPOINT_MS_KEY, '1300');
      localStorage.setItem(COMMAND_CENTER_MIC_MODE_KEY, 'hands-free');
      const setEndpointMs = jest.spyOn(
        VoiceSessionLoop.prototype,
        'setEndpointMs',
      );
      const setHandsFreePreset = jest.spyOn(
        VoiceSessionLoop.prototype,
        'setHandsFreePreset',
      );
      await prepare();
      expect(setEndpointMs).toHaveBeenLastCalledWith(1000);
      expect(setHandsFreePreset).toHaveBeenCalledWith('normal');
    });

    it('keeps the saved endpoint, capped at the send wait, for tap and push-to-talk', async () => {
      localStorage.setItem(COMMAND_CENTER_ENDPOINT_MS_KEY, '1300');
      const setEndpointMs = jest.spyOn(
        VoiceSessionLoop.prototype,
        'setEndpointMs',
      );
      await prepare();
      const appState = TestBed.inject(AppStateManager);
      // Tap is the default mic mode.
      expect(setEndpointMs).toHaveBeenLastCalledWith(1300);

      appState.setCommandCenterMicMode('ptt');
      TestBed.tick();
      expect(setEndpointMs).toHaveBeenLastCalledWith(1300);

      appState.setCommandCenterMicMode('hands-free');
      TestBed.tick();
      expect(setEndpointMs).toHaveBeenLastCalledWith(1000);

      appState.setCommandCenterMicMode('tap');
      TestBed.tick();
      expect(setEndpointMs).toHaveBeenLastCalledWith(1300);
    });

    it('caps the tap endpoint at the saved send wait', async () => {
      localStorage.setItem(COMMAND_CENTER_ENDPOINT_MS_KEY, '2500');
      localStorage.setItem(COMMAND_CENTER_SEND_WAIT_MS_KEY, '2000');
      const setEndpointMs = jest.spyOn(
        VoiceSessionLoop.prototype,
        'setEndpointMs',
      );
      await prepare();
      expect(setEndpointMs).toHaveBeenLastCalledWith(2000);
    });

    it('reads the saved hands-free preset directly when set', async () => {
      localStorage.setItem(COMMAND_CENTER_HANDS_FREE_PRESET_KEY, 'fast');
      const setHandsFreePreset = jest.spyOn(
        VoiceSessionLoop.prototype,
        'setHandsFreePreset',
      );
      await prepare();
      expect(setHandsFreePreset).toHaveBeenCalledWith('fast');

      TestBed.resetTestingModule();
      localStorage.setItem(COMMAND_CENTER_HANDS_FREE_PRESET_KEY, 'patient');
      setHandsFreePreset.mockClear();
      await prepare();
      expect(setHandsFreePreset).toHaveBeenCalledWith('patient');
    });

    it('migrates legacy send wait <= 3000 ms to fast and > 5000 ms to patient when preset key is absent', async () => {
      localStorage.setItem(COMMAND_CENTER_SEND_WAIT_MS_KEY, '2000');
      const setHandsFreePreset = jest.spyOn(
        VoiceSessionLoop.prototype,
        'setHandsFreePreset',
      );
      await prepare();
      expect(setHandsFreePreset).toHaveBeenCalledWith('fast');

      TestBed.resetTestingModule();
      localStorage.removeItem(COMMAND_CENTER_HANDS_FREE_PRESET_KEY);
      localStorage.setItem(COMMAND_CENTER_SEND_WAIT_MS_KEY, '6000');
      setHandsFreePreset.mockClear();
      await prepare();
      expect(setHandsFreePreset).toHaveBeenCalledWith('patient');
    });

    it('applies a saved preset change to the next pause without a restart, even after the Command Center page is closed', async () => {
      localStorage.setItem(COMMAND_CENTER_HANDS_FREE_PRESET_KEY, 'normal');
      const setHandsFreePreset = jest.spyOn(
        VoiceSessionLoop.prototype,
        'setHandsFreePreset',
      );
      const { h } = await prepare();
      const appState = TestBed.inject(AppStateManager);
      setHandsFreePreset.mockClear();

      // Navigate away: the page (and its now-removed effects) is destroyed,
      // but the root-scoped service must keep following the saved setting.
      h.fixture.destroy();
      appState.setCommandCenterHandsFreePreset('patient');
      TestBed.tick();

      expect(setHandsFreePreset).toHaveBeenCalledWith('patient');
    });
  });

  describe('cloud speech consent', () => {
    function dialog(answer: boolean) {
      return jest
        .spyOn(TestBed.inject(ConfirmationDialogService), 'confirm')
        .mockResolvedValue(answer);
    }
    const calls = (rpc: { call: jest.Mock }, method: string) =>
      rpc.call.mock.calls.filter(([called]) => called === method);

    it('asks nothing when all speech is local', async () => {
      const { h, page } = await prepare();
      const confirm = dialog(false);
      expect(await page.startVoice()).toBe(true);
      expect(confirm).not.toHaveBeenCalled();
      expect(calls(h.rpc, 'voice:synthesize')).toHaveLength(0);
    });

    it('asks before the microphone opens when only text-to-speech is cloud', async () => {
      const { h, page } = await prepare('local', 'elevenlabs');
      const confirm = dialog(false);

      expect(await page.startVoice()).toBe(false);

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0][0].message).toContain(
        'will be sent to ElevenLabs to be spoken',
      );
      // A refusal opens nothing and sends nothing; typing still works.
      expect(PcmCapture.prototype.start).not.toHaveBeenCalled();
      expect(page.store.voiceActive()).toBe(false);
      expect(calls(h.rpc, 'voice:synthesize')).toHaveLength(0);
      expect(calls(h.rpc, 'voice:transcribe')).toHaveLength(0);
    });

    it('asks before the microphone opens when only speech-to-text is cloud', async () => {
      const { page } = await prepare('elevenlabs', 'local');
      const confirm = dialog(false);

      expect(await page.startVoice()).toBe(false);

      expect(confirm.mock.calls[0][0].message).toContain(
        'Your voice will be sent to ElevenLabs',
      );
      expect(PcmCapture.prototype.start).not.toHaveBeenCalled();
    });

    it('asks once for a provider set, and again when the set changes', async () => {
      const { h, page, service } = await prepare('local', 'elevenlabs');
      const confirm = dialog(true);
      expect(await page.startVoice()).toBe(true);
      await service.endVoice();
      // The next microphone opening is covered by the same answer.
      expect(await page.startVoice()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);

      await service.endVoice();
      answerWith(h.rpc, 'elevenlabs', 'elevenlabs');
      expect(await page.startVoice()).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(2);
    });

    it('does not take the voice from chat when voice ended while the question was open', async () => {
      const { page, service, port } = await prepare('local', 'elevenlabs');
      let answer: (value: boolean) => void = () => undefined;
      jest
        .spyOn(TestBed.inject(ConfirmationDialogService), 'confirm')
        .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      const chat = { toggleMute: jest.fn(), release: jest.fn(async () => {}) };
      await port.claim('chat', 'chat-tab', chat);

      const starting = page.startVoice();
      await new Promise((r) => setTimeout(r, 0));
      await service.endVoice();
      answer(true);

      expect(await starting).toBe(false);
      expect(chat.release).not.toHaveBeenCalled();
      expect(port.owner()?.surface).toBe('chat');
    });

    it('does not take the voice from chat when push-to-talk is released while the question is open', async () => {
      const { page, port } = await prepare('local', 'elevenlabs');
      let answer: (value: boolean) => void = () => undefined;
      jest
        .spyOn(TestBed.inject(ConfirmationDialogService), 'confirm')
        .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      const chat = { toggleMute: jest.fn(), release: jest.fn(async () => {}) };
      await port.claim('chat', 'chat-tab', chat);
      await page.voice.setMicMode('ptt');

      const pressed = page.voice.startPtt();
      await new Promise((r) => setTimeout(r, 0));
      await page.voice.releasePtt();
      answer(true);

      expect(await pressed).toBe(false);
      expect(chat.release).not.toHaveBeenCalled();
      expect(port.owner()?.surface).toBe('chat');
    });

    it('keeps the question open after a push-to-talk release and stores the answer', async () => {
      const { page } = await prepare('local', 'elevenlabs');
      let answer: (value: boolean) => void = () => undefined;
      const confirm = jest
        .spyOn(TestBed.inject(ConfirmationDialogService), 'confirm')
        .mockReturnValue(new Promise<boolean>((resolve) => (answer = resolve)));
      await page.voice.setMicMode('ptt');

      const pressed = page.voice.startPtt();
      await new Promise((r) => setTimeout(r, 400));
      await page.voice.releasePtt();
      // The question is still there after the release and after the poll interval.
      await new Promise((r) => setTimeout(r, 400));
      const signal = confirm.mock.calls[0]?.[0].signal;
      expect(signal?.aborted).toBe(false);
      answer(true);
      expect(await pressed).toBe(false);

      // The answer was kept: the next press asks nothing.
      const again = page.voice.startPtt();
      await new Promise((r) => setTimeout(r, 0));
      expect(confirm).toHaveBeenCalledTimes(1);
      await page.voice.releasePtt();
      await again;
    });

    it('shares the answer with live voice in chat', async () => {
      const { page } = await prepare('local', 'elevenlabs');
      const confirm = dialog(true);
      const chatAsk = TestBed.inject(CloudSpeechConsentService);
      expect(
        await chatAsk.allows(
          summarizeVoiceProviders({
            sttProvider: 'local',
            ttsProvider: 'elevenlabs',
            local: { sttDownloaded: true, ttsDownloaded: true },
            elevenlabs: { apiKeyConfigured: true },
          } as never),
          { valid: () => true },
        ),
      ).toBe(true);

      expect(await page.startVoice()).toBe(true);

      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('sends no reply text to a provider that became cloud, until the user agrees', async () => {
      const { rpc, page, tabId, pulses } = await start();
      const confirm = dialog(false);
      // The user changes the provider while voice is on.
      answerWith(rpc, 'local', 'elevenlabs');
      const reply = async (seq: number, text: string) => {
        pulses.set([
          {
            tabId,
            seq,
            classification: 'success',
            lastAssistantMessage: text,
          },
        ]);
        TestBed.tick();
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        TestBed.tick();
      };

      await reply(1, 'The build passed.');

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(calls(rpc, 'voice:synthesize')).toHaveLength(0);
      expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
      // The output is off and says why; the reply stays readable.
      expect(page.store.muted()).toBe(true);
      expect(page.store.toast()?.message).toContain('declined');

      // Turning the sound on asks again, and an answer of yes sends the text.
      confirm.mockResolvedValue(true);
      page.voice.toggleOutputMute();
      await reply(2, 'The tests passed.');
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(calls(rpc, 'voice:synthesize')).toHaveLength(1);
      expect(calls(rpc, 'voice:synthesize')[0][1]).toMatchObject({
        expectedProviderId: 'elevenlabs',
      });
    });

    it('closes a clip question on preemption and keeps the typed draft with a notice', async () => {
      const { rpc, page, port } = await start();
      page.voice.editDraft('typed first');
      answerWith(rpc, 'elevenlabs', 'local');
      const pending = page.voice['onClip'](clip);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const dialogs = TestBed.inject(ConfirmationDialogService);
      expect(dialogs.isOpen()).toBe(true);
      await port.claim('chat', 'next', {
        release: async () => undefined,
        toggleMute: jest.fn(),
      });
      await pending;
      expect(dialogs.isOpen()).toBe(false);
      dialogs.handleConfirm();
      expect(calls(rpc, 'voice:transcribe')).toHaveLength(0);
      expect(page.store.draft().text).toBe('typed first');
      expect(page.store.toast()?.message).toContain('recording was dropped');
    });

    it('keeps a clip when speech-to-text became cloud and the user refuses', async () => {
      const { rpc, page } = await start();
      const confirm = dialog(false);
      answerWith(rpc, 'elevenlabs', 'local');

      await page.voice['onClip'](clip);

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(calls(rpc, 'voice:transcribe')).toHaveLength(0);

      // The clip is still in the draft. After the user agrees, a retry sends it.
      const slot = page.store
        .draft()
        .segments.find((segment) => segment.kind === 'clip');
      if (slot?.kind !== 'clip') throw new Error('the clip was dropped');
      confirm.mockResolvedValue(true);
      await page.voice.retryClip(slot.id);
      expect(calls(rpc, 'voice:transcribe')).toHaveLength(1);
      expect(calls(rpc, 'voice:transcribe')[0][1]).toMatchObject({
        audioBase64: clip.audioBase64,
        expectedProviderId: 'elevenlabs',
      });
    });
  });
});
