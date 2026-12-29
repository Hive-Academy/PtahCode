import {
  createExecutionChatMessage,
  createExecutionNode,
  type ExecutionChatMessage,
} from '@ptah-extension/shared';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  VoiceOwnerService,
  TabManagerService,
  type TerminalTurnPulse,
} from '@ptah-extension/chat-state';
import {
  ClaudeRpcService,
  ThemeService,
  WallClockService,
} from '@ptah-extension/core';
import { ChatStore } from '@ptah-extension/chat';
import { CommandCenterStore } from '../model/command-center.store';
import { CommandCenterVoiceService } from '../voice/command-center-voice.service';
import { CommandCenterSessionCoordinator } from '../model/session-coordinator';
import { replyExcerpt } from '@ptah-extension/live-voice';
import {
  CommandCenterPageController,
  liveDurationAnchor,
} from './command-center-page.controller';
import { CommandCenterProjectionSource } from './command-center-projection.source';
import { CommandOverlayComponent } from './command-overlay.component';

const flushMicrotasks = () =>
  new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('CommandCenterPageController', () => {
  const clockNow = signal(1_000);
  const releaseClock = jest.fn();
  const clock = {
    now: jest.fn(() => clockNow.asReadonly()),
    acquire: jest.fn(() => releaseClock),
  };
  const recordWriteFailure = signal<{
    workspacePath: string;
    record: 'lastSession';
  } | null>(null);
  const tabs = signal<
    {
      id: string;
      status: string;
      claudeSessionId?: string;
      messages?: Pick<ExecutionChatMessage, 'timestamp'>[];
      hasLiveSession?: boolean;
      lastTerminalReason?: 'completed' | 'api_error' | 'aborted_streaming';
    }[]
  >([]);
  const activeWorkspacePath = signal<string | null>('/workspace');
  const terminalTurnPulses = signal<readonly TerminalTurnPulse[]>([]);
  const lastTerminalPulseByTab = signal<ReadonlyMap<string, TerminalTurnPulse>>(
    new Map(),
  );
  const visibleTabIds = signal<ReadonlySet<string>>(new Set());
  const registrationCounts = new Map<string, number>();
  const registerVisibleTab = jest.fn((id: string) => {
    registrationCounts.set(id, (registrationCounts.get(id) ?? 0) + 1);
    visibleTabIds.update((ids) => new Set([...ids, id]));
  });
  const unregisterVisibleTab = jest.fn((id: string) => {
    const count = registrationCounts.get(id) ?? 0;
    if (count > 1) {
      registrationCounts.set(id, count - 1);
      return;
    }
    registrationCounts.delete(id);
    visibleTabIds.update((ids) => {
      const next = new Set(ids);
      next.delete(id);
      return next;
    });
  });
  const permissionRequests = signal<
    readonly {
      id: string;
      tabId: string;
      sessionId?: string;
      toolName: string;
      description: string;
    }[]
  >([]);
  const handlePermissionResponse = jest.fn();
  const rpc = { call: jest.fn() };
  const theme = { isDarkMode: signal(true), toggleTheme: jest.fn() };
  const questionRequests = signal<
    readonly {
      id: string;
      tabId: string;
      sessionId?: string;
      questions: {
        question: string;
        header: string;
        options: { label: string; description: string }[];
        multiSelect: false;
      }[];
    }[]
  >([]);
  const coordinator = {
    openStart: jest.fn(async () => 'root-tab'),
    refreshSessions: jest.fn(async () => undefined),
    newCommandCenter: jest.fn(() => {
      page.store.setSession('new-tab', null, '/workspace');
      page.store.setSessionStatus('idle');
      return 'new-tab';
    }),
    setStatusContextProvider: jest.fn(),
    answerQuestion: jest.fn(),
    send: jest.fn(async (_content: string) => true),
    sendLaunchTurn: jest.fn(async () => true),
    mute: jest.fn(),
    stop: jest.fn(async () => undefined),
  };
  let service: CommandCenterVoiceService;
  let page: CommandCenterPageController;
  beforeEach(() => {
    jest.clearAllMocks();
    recordWriteFailure.set(null);
    terminalTurnPulses.set([]);
    lastTerminalPulseByTab.set(new Map());
    visibleTabIds.set(new Set());
    registrationCounts.clear();
    tabs.set([]);
    clockNow.set(1_000);
    activeWorkspacePath.set('/workspace');
    permissionRequests.set([]);
    rpc.call.mockReset();
    questionRequests.set([]);
    TestBed.configureTestingModule({
      providers: [
        CommandCenterPageController,
        CommandCenterStore,
        { provide: WallClockService, useValue: clock },
        {
          provide: TabManagerService,
          useValue: {
            tabs,
            activeWorkspacePath$: activeWorkspacePath,
            get activeWorkspacePath() {
              return activeWorkspacePath();
            },
            terminalTurnPulses,
            lastTerminalPulseByTab,
            findTabByIdAcrossWorkspaces: (id: string) => {
              const tab = tabs().find((candidate) => candidate.id === id);
              return tab ? { tab, workspacePath: activeWorkspacePath() } : null;
            },
            visibleTabIds,
            onTabClosed: () => () => undefined,
            registerVisibleTab,
            unregisterVisibleTab,
            commandCenterRecordWriteFailure: recordWriteFailure,
          },
        },
        { provide: CommandCenterSessionCoordinator, useValue: coordinator },
        {
          provide: ChatStore,
          useValue: {
            questionRequests,
            permissionRequests,
            handlePermissionResponse,
          },
        },
        { provide: ClaudeRpcService, useValue: rpc },
        { provide: ThemeService, useValue: theme },
        {
          provide: CommandCenterProjectionSource,
          useValue: {
            input: jest.fn(() => ({
              rootTabId: 'root-tab',
              rootSessionId: 'session',
              children: [],
              persistedChildren: [],
              agents: [],
            })),
          },
        },
      ],
    });
    service = TestBed.inject(CommandCenterVoiceService);
    page = TestBed.inject(CommandCenterPageController);
  });

  it('forwards the theme action to ThemeService', () => {
    page.toggleTheme();
    expect(theme.toggleTheme).toHaveBeenCalledTimes(1);
  });

  it('uses and releases the core coarse wall clock', () => {
    TestBed.tick();
    expect(clock.acquire).toHaveBeenCalledWith('coarse');
    expect(clock.now).toHaveBeenCalledWith('coarse');
    expect(page.now()).toBe(1_000);
    clockNow.set(31_000);
    expect(page.now()).toBe(31_000);
    TestBed.resetTestingModule();
    expect(releaseClock).toHaveBeenCalledTimes(1);
  });

  it('releases and reacquires the clock across an inactive page exit and re-entry', () => {
    TestBed.tick();
    service.pageLeft();
    TestBed.tick();
    expect(releaseClock).toHaveBeenCalledTimes(1);
    service.pageEntered();
    TestBed.tick();
    expect(clock.acquire).toHaveBeenCalledTimes(2);
  });

  it('loads local provider models and download status on open', async () => {
    rpc.call.mockResolvedValue({
      success: true,
      data: {
        ok: true,
        config: {
          sttProvider: 'local',
          ttsProvider: 'local',
          local: {
            modelSource: 'curated',
            whisperModel: 'whisper-base',
            sttDownloaded: true,
            ttsDownloaded: false,
            ttsVoice: 'af_heart',
          },
          elevenlabs: {
            apiKeyConfigured: false,
            sttModelId: 'scribe_v1',
            ttsModelId: 'eleven_multilingual_v2',
            outputFormat: 'mp3',
          },
        },
      },
    });
    await page.open();
    expect(page.store.provider()).toMatchObject({
      transcription: true,
      synthesis: false,
      stt: {
        providerId: 'local',
        providerLabel: 'Local',
        modelLabel: 'whisper-base',
        ready: true,
        status: 'Ready',
      },
      tts: {
        providerId: 'local',
        providerLabel: 'Local',
        modelLabel: 'af_heart',
        ready: false,
        status: 'Not downloaded',
      },
    });
  });

  it('loads ElevenLabs model and fallback voice with key status', async () => {
    rpc.call.mockResolvedValue({
      success: true,
      data: {
        ok: true,
        config: {
          sttProvider: 'elevenlabs',
          ttsProvider: 'elevenlabs',
          local: {
            modelSource: 'curated',
            whisperModel: 'whisper-base',
            sttDownloaded: false,
            ttsDownloaded: false,
            ttsVoice: 'af_heart',
          },
          elevenlabs: {
            apiKeyConfigured: false,
            sttModelId: 'scribe_v1',
            ttsModelId: 'eleven_multilingual_v2',
            outputFormat: 'mp3',
          },
        },
      },
    });
    await page.open();
    expect(page.store.provider()).toMatchObject({
      transcription: false,
      synthesis: false,
      stt: {
        providerId: 'elevenlabs',
        providerLabel: 'ElevenLabs',
        modelLabel: 'scribe_v1',
        ready: false,
        status: 'No key',
      },
      tts: {
        providerId: 'elevenlabs',
        providerLabel: 'ElevenLabs',
        modelLabel: 'No voice chosen',
        ready: false,
        status: 'No key',
      },
    });
  });

  it('clears provider details when config loading fails', async () => {
    rpc.call.mockRejectedValue(new Error('unavailable'));
    await page.open();
    expect(page.store.provider()).toMatchObject({
      transcription: false,
      synthesis: false,
      stt: null,
      tts: null,
    });
  });

  it('routes start to the voice loop and silences speech locally, without a backend turn (gap c / defect 6)', async () => {
    const start = jest.spyOn(page.voice, 'start').mockResolvedValue(true);
    // PtahReview 4813966834: Stop work silences all queued speech, not one group.
    const silence = jest.spyOn(page.voice, 'silenceSpeech');
    const interrupt = jest.spyOn(page.voice, 'interruptSpeech');
    await page.startVoice();
    expect(coordinator.stop).not.toHaveBeenCalled();
    await page.stopWork();
    expect(start).toHaveBeenCalledTimes(1);
    expect(silence).toHaveBeenCalledTimes(1);
    expect(interrupt).not.toHaveBeenCalled();
    // Nothing streams on the backend here: a local-only Stop must not call
    // chat:abort, or a session with nothing to abort would report failure
    // after an already-successful local stop.
    expect(coordinator.stop).not.toHaveBeenCalled();
  });

  it('routes Stop work to the coordinator only while a backend turn is streaming', async () => {
    tabs.set([
      { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    TestBed.tick();
    await page.stopWork();
    expect(coordinator.stop).toHaveBeenCalledTimes(1);
  });

  it('shows the idle Ptah root before the first SDK session exists', () => {
    tabs.set([{ id: 'root-tab', status: 'loaded' }]);
    page.store.setSession('root-tab', null, '/workspace');
    expect(page.projection().nodes).toEqual([
      expect.objectContaining({
        id: 'root:root-tab',
        kind: 'root',
        label: 'Ptah',
        state: 'idle',
      }),
    ]);
    tabs.set([{ id: 'root-tab', status: 'streaming' }]);
    expect(page.projection().nodes[0]?.state).toBe('running');
    questionRequests.set([
      {
        id: 'question-1',
        tabId: 'root-tab',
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
    expect(page.projection().nodes[0]?.state).toBe('awaiting input');
  });

  it('keeps root selection and the pinned card when the SDK ID arrives', () => {
    tabs.set([{ id: 'root-tab', status: 'loaded' }]);
    page.store.setSession('root-tab', null, '/workspace');
    TestBed.tick();
    const rootId = page.projection().nodes[0]?.id;
    expect(rootId).toBe('root:root-tab');
    const fixture = TestBed.createComponent(CommandOverlayComponent);
    fixture.componentRef.setInput('projection', page.projection());
    fixture.componentRef.setInput('now', page.now());
    fixture.detectChanges();
    fixture.componentInstance.pin('root:root-tab');
    fixture.detectChanges();
    tabs.set([
      { id: 'root-tab', status: 'loaded', claudeSessionId: 'session' },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    TestBed.tick();
    fixture.componentRef.setInput('projection', page.projection());
    fixture.detectChanges();
    expect(page.projection().nodes[0]?.id).toBe(rootId);
    expect(page.store.selectedId()).toBe(rootId);
    expect(fixture.componentInstance.pinnedNodeId()).toBe(rootId);
    fixture.destroy();
  });

  it('clears a voice error and its toast before retrying Start voice', async () => {
    page.store.setVoiceError({
      kind: 'worklet',
      message: 'Voice capture could not start.',
    });
    page.store.setToast({
      message: 'Voice capture could not start.',
      tone: 'error',
    });
    jest.spyOn(page.voice, 'start').mockResolvedValue(true);
    await page.startVoice();
    expect(page.store.voiceError()).toBeNull();
    expect(page.store.toast()).toBeNull();
  });

  it('mutes Ptah output without starting the mic or aborting work', () => {
    tabs.set([{ id: 'root-tab', status: 'streaming' }]);
    page.store.setSession('root-tab', null, '/workspace');
    const start = jest.spyOn(page.voice, 'start').mockResolvedValue(true);
    page.voice.toggleOutputMute();
    expect(page.store.voiceState()).toBe('idle');
    expect(start).not.toHaveBeenCalled();
    expect(coordinator.stop).not.toHaveBeenCalled();
  });

  it('allows Stop for a streaming typed turn and settles status at the terminal pulse', () => {
    tabs.set([
      { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    // Binding flushes before the turn can end, as it does in the app.
    TestBed.tick();
    expect(page.turnAbortable()).toBe(true);
    tabs.set([
      { id: 'root-tab', status: 'loaded', claudeSessionId: 'session' },
    ]);
    lastTerminalPulseByTab.set(
      new Map([
        [
          'root-tab',
          {
            seq: 1,
            tabId: 'root-tab',
            sessionId: 'session',
            workspacePath: '/workspace',
            revision: 1,
            phase: 'idle',
            terminalReason: 'completed',
            lastAssistantMessage: 'Done',
            classification: 'success',
            title: 'Command Center',
            occurredAt: Date.now(),
          },
        ],
      ]),
    );
    TestBed.tick();
    expect(page.turnAbortable()).toBe(false);
    expect(page.store.sessionStatus()).toBe('idle');
    expect(page.store.caption()).toEqual(
      expect.objectContaining({ role: 'agent', text: 'Done' }),
    );
  });

  it('settles status at the terminal pulse even while a reply is still speaking (TASK_2026_2553_03d0 #3)', () => {
    tabs.set([
      { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    TestBed.tick();
    // Speech for an earlier reply is still queued/playing when the backend
    // turn ends: Stop must stay abortable from it, but settling the session
    // status must not wait for it (it is keyed off the backend turn alone).
    page.store.setVoiceSpeechQueued(true);
    tabs.set([
      { id: 'root-tab', status: 'loaded', claudeSessionId: 'session' },
    ]);
    lastTerminalPulseByTab.set(
      new Map([
        [
          'root-tab',
          {
            seq: 1,
            tabId: 'root-tab',
            sessionId: 'session',
            workspacePath: '/workspace',
            revision: 1,
            phase: 'idle',
            terminalReason: 'completed',
            lastAssistantMessage: 'Done',
            classification: 'success',
            title: 'Command Center',
            occurredAt: Date.now(),
          },
        ],
      ]),
    );
    TestBed.tick();
    // Stop stays abortable from the still-speaking reply (stopAvailable, the
    // wide scope); the backend turn itself has already ended (turnAbortable,
    // the narrow scope that every other reader — composer, toast, orb, Close
    // session — keys off instead).
    expect(page.stopAvailable()).toBe(true);
    expect(page.turnAbortable()).toBe(false);
    expect(page.store.sessionStatus()).toBe('idle');
  });

  it('keeps running when an older terminal pulse arrives during a second turn', () => {
    const pulse = (seq: number): TerminalTurnPulse => ({
      seq,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: seq,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: `Reply ${seq}`,
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    });
    tabs.set([
      { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    TestBed.tick();
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse(1)]]));
    TestBed.tick();
    expect(page.store.sessionStatus()).toBe('running');
    tabs.set([
      {
        id: 'root-tab',
        status: 'loaded',
        claudeSessionId: 'session',
        lastTerminalReason: 'completed',
      },
    ]);
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse(2)]]));
    TestBed.tick();
    expect(page.store.sessionStatus()).toBe('idle');
  });

  it('settles without a terminal pulse when the root stops streaming', () => {
    tabs.set([
      { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    TestBed.tick();
    tabs.set([
      { id: 'root-tab', status: 'loaded', claudeSessionId: 'session' },
    ]);
    TestBed.tick();
    expect(page.store.sessionStatus()).toBe('idle');
    lastTerminalPulseByTab.set(
      new Map([
        [
          'root-tab',
          {
            seq: 1,
            tabId: 'root-tab',
            sessionId: 'session',
            workspacePath: '/workspace',
            revision: 1,
            phase: 'idle',
            terminalReason: 'completed',
            lastAssistantMessage: 'Done',
            classification: 'success',
            title: 'Command Center',
            occurredAt: Date.now(),
          },
        ],
      ]),
    );
    TestBed.tick();
    expect(page.store.sessionStatus()).toBe('idle');
    expect(page.store.toast()).toBeNull();
  });

  it('reports a failed session start using the tab state and fixed text', () => {
    tabs.set([{ id: 'root-tab', status: 'streaming' }]);
    page.store.setSession('root-tab', null, '/workspace');
    page.store.setSessionStatus('running');
    TestBed.tick();
    tabs.set([{ id: 'root-tab', status: 'loaded', hasLiveSession: false }]);
    TestBed.tick();
    expect(page.store.sessionStatus()).toBe('error');
    expect(page.store.toast()).toEqual({
      message: 'The Command Center turn could not finish.',
      tone: 'error',
    });
  });

  it.each([true, undefined])(
    'settles a root without a session ID when hasLiveSession is %s',
    (hasLiveSession) => {
      tabs.set([{ id: 'root-tab', status: 'streaming' }]);
      page.store.setSession('root-tab', null, '/workspace');
      page.store.setSessionStatus('running');
      TestBed.tick();
      tabs.set([{ id: 'root-tab', status: 'loaded', hasLiveSession }]);
      TestBed.tick();
      expect(page.store.sessionStatus()).toBe('idle');
      expect(page.store.toast()).toBeNull();
    },
  );

  it('rebinds on workspace changes and refuses stale sends', async () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    TestBed.tick();
    activeWorkspacePath.set('/other');
    coordinator.openStart.mockImplementationOnce(async () => {
      page.store.setSession('other-tab', null, '/other');
      return 'other-tab';
    });
    expect(await page.sendCommand('Hello')).toBe(false);
    expect(coordinator.send).not.toHaveBeenCalled();
    expect(coordinator.openStart).toHaveBeenCalled();
    TestBed.tick();
    await Promise.resolve();
    expect(page.store.workspace()).toBe('/other');
    expect(page.store.markedTabId()).toBe('other-tab');
    activeWorkspacePath.set(null);
    TestBed.tick();
    expect(page.store.markedTabId()).toBeNull();
    expect(page.store.toast()?.message).toBe(
      'Open a workspace to use Command Center.',
    );
    expect(await page.sendCommand('Hello')).toBe(false);
  });

  it('settles a failed root as error without a terminal pulse', () => {
    tabs.set([
      { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    TestBed.tick();
    tabs.set([
      {
        id: 'root-tab',
        status: 'loaded',
        claudeSessionId: 'session',
        lastTerminalReason: 'api_error',
      },
    ]);
    TestBed.tick();
    expect(page.store.sessionStatus()).toBe('error');
    expect(page.store.toast()).toEqual({
      message: 'The Command Center turn could not finish.',
      tone: 'error',
    });
  });

  it('shows stopped and send error even while a stale tab remains streaming', () => {
    tabs.set([{ id: 'root-tab', status: 'streaming' }]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    expect(page.shownSessionStatus()).toBe('running');
    page.store.setSessionStatus('stopped');
    expect(page.shownSessionStatus()).toBe('stopped');
    page.store.setSessionStatus('error');
    expect(page.shownSessionStatus()).toBe('error');
  });

  it('shows a fixed error toast when a real failure emits a terminal pulse', () => {
    tabs.set([
      { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    TestBed.tick();
    tabs.set([
      {
        id: 'root-tab',
        status: 'loaded',
        claudeSessionId: 'session',
        lastTerminalReason: 'api_error',
      },
    ]);
    lastTerminalPulseByTab.set(
      new Map([
        [
          'root-tab',
          {
            seq: 1,
            tabId: 'root-tab',
            sessionId: 'session',
            workspacePath: '/workspace',
            revision: 1,
            phase: 'idle',
            terminalReason: 'api_error',
            lastAssistantMessage: null,
            classification: 'error',
            title: 'Command Center',
            occurredAt: Date.now(),
          },
        ],
      ]),
    );
    TestBed.tick();
    expect(page.shownSessionStatus()).toBe('error');
    expect(page.store.toast()).toEqual({
      message: 'The Command Center turn could not finish.',
      tone: 'error',
    });
  });

  it('shows the live tab status after resume and on a later stream without send', () => {
    tabs.set([{ id: 'root-tab', status: 'loaded' }]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    TestBed.tick();
    expect(page.shownSessionStatus()).toBe('idle');

    page.store.setSessionStatus('idle');
    tabs.set([{ id: 'root-tab', status: 'streaming' }]);
    TestBed.tick();
    expect(page.shownSessionStatus()).toBe('running');

    tabs.set([{ id: 'root-tab', status: 'awaiting-background' }]);
    TestBed.tick();
    expect(page.shownSessionStatus()).toBe('running');
    tabs.set([{ id: 'root-tab', status: 'sleeping' }]);
    TestBed.tick();
    expect(page.shownSessionStatus()).toBe('running');
  });

  it('keeps background work running when streaming ends or a pulse arrives', () => {
    tabs.set([{ id: 'root-tab', status: 'streaming' }]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setSessionStatus('running');
    TestBed.tick();

    tabs.set([{ id: 'root-tab', status: 'awaiting-background' }]);
    TestBed.tick();
    expect(page.store.sessionStatus()).toBe('running');
    const pulse: TerminalTurnPulse = {
      tabId: 'root-tab',
      seq: 1,
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: 1,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: null,
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    };
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse]]));
    TestBed.tick();
    expect(page.store.sessionStatus()).toBe('running');
    expect(page.shownSessionStatus()).toBe('running');
  });

  it('ends the voice loop when the marked session changes', async () => {
    tabs.set([{ id: 'root-tab', status: 'loaded' }]);
    page.store.setSession('root-tab', null, '/workspace');
    TestBed.tick();
    const exit = jest.spyOn(page.voice, 'exit');
    const owner = TestBed.inject(VoiceOwnerService);
    await page.voice['port'].beforeOpenCapture({
      valid: () => true,
      session: { valid: () => true },
    });
    expect(owner.isActive('root-tab')).toBe(true);
    page.voice['active'] = true;
    tabs.set([{ id: 'new-tab', status: 'loaded' }]);
    page.store.setSession('new-tab', null, '/workspace');
    page.store.setSessionStatus('idle');
    TestBed.tick();
    await Promise.resolve();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(owner.owner()).toBeNull();
    expect(page.store.voiceState()).toBe('idle');
    expect(page.voice['active']).toBe(false);
  });

  it('reports a voice exit failure on marked-tab change', async () => {
    page.store.setSession('root-tab', null, '/workspace');
    TestBed.tick();
    jest
      .spyOn(page.voice, 'exit')
      .mockRejectedValue(new Error('capture stop failed'));
    page.store.setSession('new-tab', null, '/workspace');
    TestBed.tick();
    await Promise.resolve();
    expect(page.store.toast()?.message).toBe('Could not stop voice capture.');
  });

  it('registers the marked tab for this page lifetime and releases it on change and destroy', () => {
    page.store.setSession('first-tab', null, '/workspace');
    TestBed.tick();
    expect(registerVisibleTab).toHaveBeenCalledWith('first-tab');
    expect(visibleTabIds().has('first-tab')).toBe(true);

    page.store.setSession('second-tab', null, '/workspace');
    TestBed.tick();
    expect(unregisterVisibleTab).toHaveBeenCalledWith('first-tab');
    expect(visibleTabIds().has('first-tab')).toBe(false);
    expect(visibleTabIds().has('second-tab')).toBe(true);

    TestBed.resetTestingModule();
    expect(unregisterVisibleTab).toHaveBeenCalledWith('second-tab');
    expect(visibleTabIds().has('second-tab')).toBe(false);
  });

  it('keeps a marked tab visible when an older owner unregisters after page registration', () => {
    registerVisibleTab('shared-tab');
    page.store.setSession('shared-tab', null, '/workspace');
    TestBed.tick();
    expect(registerVisibleTab).toHaveBeenCalledTimes(2);

    unregisterVisibleTab('shared-tab');
    expect(visibleTabIds().has('shared-tab')).toBe(true);

    page.store.setSession('owned-tab', null, '/workspace');
    TestBed.tick();
    expect(visibleTabIds().has('shared-tab')).toBe(false);
    expect(visibleTabIds().has('owned-tab')).toBe(true);

    TestBed.resetTestingModule();
    expect(visibleTabIds().has('owned-tab')).toBe(false);
  });

  it('exits voice transport on explicit stop', async () => {
    const exit = jest.spyOn(page.voice, 'exit').mockResolvedValue(undefined);
    await service.endVoice();
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it('restores an unsent typed draft after ending voice (PtahCode review: End voice erases the unsent typed draft)', async () => {
    page.voice.editDraft('unsent draft');
    expect(page.store.draft().text).toBe('unsent draft');
    await page.endVoice();
    expect(page.store.draft().text).toBe('unsent draft');
  });

  it('does not touch the draft when ending voice with nothing typed', async () => {
    const editDraft = jest.spyOn(page.voice, 'editDraft');
    await page.endVoice();
    expect(editDraft).not.toHaveBeenCalled();
  });

  it('restores a typed draft even when the mic already shows "sending" (PtahCode review: End voice discards unsent text while finish waits for transcription)', async () => {
    page.voice.editDraft('typed while mic settles');
    page.store.setMicState('sending');
    jest.spyOn(service, 'endVoice').mockImplementation(async () => {
      page.store.setMicState('idle');
      page.voice.editDraft('');
    });
    await page.endVoice();
    expect(page.store.draft().text).toBe('typed while mic settles');
  });

  it('never restores a draft whose send is already in flight and later succeeds, even though the mic state alone cannot tell (PtahCode review: End voice restores a draft whose send is accepted)', async () => {
    page.voice.editDraft('being sent');
    let resolveSubmit!: (result: 'sent') => void;
    jest.spyOn(service, 'submitDraft').mockReturnValue(
      new Promise((resolve) => {
        resolveSubmit = resolve;
      }),
    );
    const finishing = page.voice.finishDraft();
    await flushMicrotasks();
    expect(page.store.micState()).toBe('sending');
    const ending = page.endVoice();
    resolveSubmit('sent');
    expect(await finishing).toBe('sent');
    await ending;
    expect(page.store.draft().text).toBe('');
  });

  it('restores a typed draft after ending voice when the pending send ends up failing (PtahCode review: ending voice drops the draft if the pending send fails)', async () => {
    page.voice.editDraft('typed while send is in flight');
    let resolveSubmit!: (result: 'failed') => void;
    jest.spyOn(service, 'submitDraft').mockReturnValue(
      new Promise((resolve) => {
        resolveSubmit = resolve;
      }),
    );
    const finishing = page.voice.finishDraft();
    await flushMicrotasks();
    expect(page.store.micState()).toBe('sending');
    const ending = page.endVoice();
    resolveSubmit('failed');
    expect(await finishing).toBe('failed');
    await ending;
    expect(page.store.draft().text).toBe('typed while send is in flight');
  });

  it('never overwrites text typed while voice is tearing down (PtahCode review: End voice overwrites edits made during microphone shutdown)', async () => {
    page.voice.editDraft('stale draft');
    let resolveEndVoice!: () => void;
    const pending = new Promise<void>((resolve) => {
      resolveEndVoice = resolve;
    });
    jest.spyOn(service, 'endVoice').mockReturnValue(pending);
    const ending = page.endVoice();
    page.voice.editDraft('fresh typed text');
    resolveEndVoice();
    await ending;
    expect(page.store.draft().text).toBe('fresh typed text');
  });

  it.each(['stopWork', 'endVoice'] as const)(
    'clears armed turns on %s',
    async (action) => {
      page.voice['port'].onVoiceSend?.(1);
      expect(service['armedTurns']).toHaveLength(1);
      jest.spyOn(page.voice, 'exit').mockResolvedValue(undefined);
      await service[action]();
      expect(service['armedTurns']).toHaveLength(0);
      expect(service['voiceTurnToken']()).toBeNull();
    },
  );

  it('drops queued voice turns on Stop work so none stays awaited (CodeRabbit 4813752607)', async () => {
    page.voice['active'] = true;
    page.voice.armTypedTurn(1, { origin: 'user' });
    page.voice.armTypedTurn(2, { origin: 'user' });
    expect(service['armedTurns']).toHaveLength(1);
    await page.stopWork();
    expect(service['armedTurns']).toHaveLength(0);
    expect(page.voice['awaitingTurnToken']).toBeNull();
    expect(page.voice['queuedTurns']).toHaveLength(0);
  });

  it('builds status context from the current projection, not the stale store', () => {
    tabs.set([{ id: 'root-tab', status: 'streaming' }]);
    page.store.setSession('root-tab', null, '/workspace');
    page.store.setProjection(
      'root:old-tab',
      [
        {
          id: 'root:old-tab',
          kind: 'root',
          parentId: null,
          label: 'Ptah',
          providerId: null,
          state: 'idle',
          updatedAt: Date.now() - 5_000,
        },
      ],
      [],
    );
    const provider =
      coordinator.setStatusContextProvider.mock.calls.at(-1)?.[0];
    const context = provider?.() ?? '';
    expect(context).toContain('root:root-tab | running');
    expect(context).not.toContain('root:old-tab');
  });

  it('delivers a settled boundary from the snapshot after another reader consumes the queue', () => {
    const boundary = jest
      .spyOn(page.voice, 'onTurnBoundary')
      .mockImplementation();
    page.store.setSession('root-tab', 'session', '/workspace');
    const pulse = (seq: number, text: string): TerminalTurnPulse => ({
      seq,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: seq,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: text,
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    });
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse(1, 'Old reply')]]));
    TestBed.tick();
    page.voice['port'].onVoiceSend?.(2);
    TestBed.tick();
    expect(boundary).not.toHaveBeenCalled();
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse(2, 'New reply')]]));
    terminalTurnPulses.set([]);
    TestBed.tick();
    expect(boundary).toHaveBeenCalledTimes(1);
    expect(boundary).toHaveBeenCalledWith('New reply', 2);
    expect(page.store.caption()?.text).toBe('New reply');
  });

  it.each([
    ['reply', 'session', true],
    [undefined, 'session', false],
    ['unknown', 'session', false],
    ['other-reply', 'session', false],
    ['reply', 'rebound', false],
  ] as const)(
    'delivers one boundary and caption for id %s and tab session %s',
    (finalAssistantMessageId, claudeSessionId, full) => {
      const spoken = 'اكتمل التحديث.';
      const written = 'English and Arabic '.repeat(18) + 'ومفيش حاجة منعتني';
      const text = `<!-- spoken: ${spoken} -->\n\n${written}`;
      const recap = written.slice(0, 280);
      const caption = jest.spyOn(page.voice, 'showReplyCaption');
      const message = (id: string, content: string) =>
        createExecutionChatMessage({
          id,
          role: 'assistant',
          streamingState: createExecutionNode({
            id,
            type: 'message',
            children: [
              createExecutionNode({ id: id + '-text', type: 'text', content }),
            ],
          }),
        });
      tabs.set([
        {
          id: 'root-tab',
          status: 'loaded',
          claudeSessionId,
          messages: [message('reply', text), message('newer', 'Later turn')],
        },
        {
          id: 'other',
          status: 'loaded',
          claudeSessionId: 'session',
          messages: [message('other-reply', 'Other tab')],
        },
      ]);
      const boundary = jest
        .spyOn(page.voice, 'onTurnBoundary')
        .mockImplementation();
      page.store.setSession('root-tab', 'session', '/workspace');
      page.voice['port'].onVoiceSend?.(1);
      TestBed.tick();
      const pulse: TerminalTurnPulse = {
        seq: 1,
        tabId: 'root-tab',
        sessionId: 'session',
        workspacePath: '/workspace',
        revision: 1,
        phase: 'idle',
        terminalReason: 'completed',
        lastAssistantMessage: recap,
        finalAssistantMessageId,
        classification: 'success',
        title: 'Command Center',
        occurredAt: Date.now(),
      };
      lastTerminalPulseByTab.set(new Map([['root-tab', pulse]]));
      TestBed.tick();
      lastTerminalPulseByTab.set(new Map([['root-tab', { ...pulse }]]));
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith(full ? text : recap, 1);
      expect(caption).toHaveBeenCalledTimes(1);
      expect(page.store.caption()?.text).toBe(
        full ? spoken : replyExcerpt(recap),
      );
    },
  );

  it('captions a truncated recap instead of speaking it, while voice is actively speaking', () => {
    const written = 'English prose '.repeat(30);
    const recap = written.slice(0, 280);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setProvider({ transcription: true, synthesis: true });
    page.voice['active'] = true;
    page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
    const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
    const caption = jest.spyOn(page.voice, 'showReplyCaption');
    page.voice['port'].onVoiceSend?.(1);
    TestBed.tick();
    const pulse: TerminalTurnPulse = {
      seq: 1,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: 1,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: recap,
      // No resolvable full text: the tab carries no message for this id.
      finalAssistantMessageId: 'unresolved',
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    };
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse]]));
    TestBed.tick();
    expect(boundary).toHaveBeenCalledTimes(1);
    expect(boundary).toHaveBeenCalledWith(recap, 1, false);
    expect(caption).toHaveBeenCalledTimes(1);
    expect(caption).toHaveBeenCalledWith(replyExcerpt(recap));
    expect(page.voice['enqueueSpoken']).not.toHaveBeenCalled();
  });

  it('never leaves a truncated turn silent when its cut recap has no prose excerpt to caption', () => {
    // An unclosed fence at the cut point strips to nothing: no caption text.
    const recap = ('```python\n' + 'code line\n'.repeat(40)).slice(0, 280);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setProvider({ transcription: true, synthesis: true });
    page.voice['active'] = true;
    const enqueueSpoken = jest.fn();
    page.voice['enqueueSpoken'] = enqueueSpoken;
    const caption = jest.spyOn(page.voice, 'showReplyCaption');
    // Arms for real, so the reserved 'reply' epoch actually matches the one
    // current at boundary time, not just the awaiting-turn bookkeeping.
    page.voice.armTypedTurn(undefined, { origin: 'user' });
    TestBed.tick();
    const pulse: TerminalTurnPulse = {
      seq: 1,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: 1,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: recap,
      finalAssistantMessageId: 'unresolved',
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    };
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse]]));
    TestBed.tick();
    // No caption text was available, so the turn still gets its spoken
    // fallback: never total silence for a reply the user is waiting on.
    expect(caption).not.toHaveBeenCalled();
    expect(enqueueSpoken).toHaveBeenCalledWith(
      'The turn finished without a spoken reply.',
      expect.anything(),
      null,
    );
  });

  it('speaks a full reply resolved from the tab even when its recap looks cut to the cap', () => {
    const fullText = 'A short full reply, no truncation needed.';
    const recap = 'x'.repeat(280);
    tabs.set([
      {
        id: 'root-tab',
        status: 'loaded',
        claudeSessionId: 'session',
        messages: [
          createExecutionChatMessage({
            id: 'reply',
            role: 'assistant',
            streamingState: createExecutionNode({
              id: 'reply',
              type: 'message',
              children: [
                createExecutionNode({
                  id: 'reply-text',
                  type: 'text',
                  content: fullText,
                }),
              ],
            }),
          }),
        ],
      },
    ]);
    page.store.setSession('root-tab', 'session', '/workspace');
    page.store.setProvider({ transcription: true, synthesis: true });
    page.voice['active'] = true;
    page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
    const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
    const caption = jest.spyOn(page.voice, 'showReplyCaption');
    page.voice['port'].onVoiceSend?.(1);
    TestBed.tick();
    const pulse: TerminalTurnPulse = {
      seq: 1,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: 1,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: recap,
      finalAssistantMessageId: 'reply',
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    };
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse]]));
    TestBed.tick();
    expect(boundary).toHaveBeenCalledTimes(1);
    expect(boundary).toHaveBeenCalledWith(fullText, 1);
    expect(caption).not.toHaveBeenCalled();
  });

  it('arms a typed send during voice and delivers its pulse boundary once', async () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    page.voice['active'] = true;
    page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
    const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
    expect(await page.sendCommand('Summarize')).toBe(true);
    const pulse: TerminalTurnPulse = {
      seq: 1,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: 1,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: 'Typed reply',
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    };
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse]]));
    TestBed.tick();
    TestBed.tick();
    expect(boundary).toHaveBeenCalledTimes(1);
    expect(boundary).toHaveBeenCalledWith('Typed reply', 1);
    expect(
      [...page.voice['replies'].values()].some((r) => r.text === 'Typed reply'),
    ).toBe(true);
  });

  it('abandons a failed pulse so the next typed reply uses its own token', async () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    const abandon = jest.spyOn(page.voice, 'abandonTurn');
    const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
    page.voice['active'] = true;
    page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
    page.voice['awaitingBoundary'] = true;
    page.voice['awaitingTurnToken'] = 1;
    page.voice['nextTurnToken'] = 1;
    page.voice['port'].onVoiceSend?.(1);
    const pulse = (
      seq: number,
      classification: TerminalTurnPulse['classification'],
      lastAssistantMessage: string | null,
    ): TerminalTurnPulse => ({
      seq,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: seq,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage,
      classification,
      title: 'Command Center',
      occurredAt: Date.now(),
    });
    lastTerminalPulseByTab.set(
      new Map([['root-tab', pulse(1, 'error', null)]]),
    );
    TestBed.tick();
    expect(abandon).toHaveBeenCalledTimes(1);
    expect(boundary).not.toHaveBeenCalled();
    expect(service['armedTurns']).toHaveLength(0);
    expect(await page.sendCommand('Next turn')).toBe(true);
    lastTerminalPulseByTab.set(
      new Map([['root-tab', pulse(2, 'success', 'Next reply')]]),
    );
    TestBed.tick();
    expect(
      [...page.voice['replies'].values()].some((r) => r.text === 'Next reply'),
    ).toBe(true);
  });

  it('does not deliver a typed pulse boundary while voice is inactive', async () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
    expect(await page.sendCommand('Summarize')).toBe(true);
    lastTerminalPulseByTab.set(
      new Map([
        [
          'root-tab',
          {
            seq: 1,
            tabId: 'root-tab',
            sessionId: 'session',
            workspacePath: '/workspace',
            revision: 1,
            phase: 'idle',
            terminalReason: 'completed',
            lastAssistantMessage: 'Quiet reply',
            classification: 'success',
            title: 'Command Center',
            occurredAt: Date.now(),
          },
        ],
      ]),
    );
    TestBed.tick();
    expect(boundary).not.toHaveBeenCalled();
  });

  it('settles voice pulse 5 before typed pulse 6 with separate turn tokens', async () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    page.voice['active'] = true;
    page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
    const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
    const pulse = (seq: number, text: string): TerminalTurnPulse => ({
      seq,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: seq,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: text,
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    });
    lastTerminalPulseByTab.set(new Map([['root-tab', pulse(4, 'Old')]]));
    TestBed.tick();
    page.voice['awaitingBoundary'] = true;
    page.voice['awaitingTurnToken'] = 1;
    page.voice['nextTurnToken'] = 1;
    page.voice['port'].onVoiceSend?.(1);
    expect(await page.sendCommand('Typed request')).toBe(true);
    expect(page.voice['awaitingTurnToken']).toBe(1);
    lastTerminalPulseByTab.set(
      new Map([['root-tab', pulse(5, 'Voice reply')]]),
    );
    TestBed.tick();
    expect(boundary).toHaveBeenCalledWith('Voice reply', 1);
    expect(page.voice['awaitingTurnToken']).toBe(2);
    lastTerminalPulseByTab.set(
      new Map([['root-tab', pulse(6, 'Typed reply')]]),
    );
    TestBed.tick();
    expect(boundary).toHaveBeenCalledWith('Typed reply', 2);
    expect(boundary).toHaveBeenCalledTimes(2);
  });

  describe('narrating a turn the page never sent (R-1, R-2)', () => {
    const pulse = (seq: number, text: string): TerminalTurnPulse => ({
      seq,
      tabId: 'root-tab',
      sessionId: 'session',
      workspacePath: '/workspace',
      revision: seq,
      phase: 'idle',
      terminalReason: 'completed',
      lastAssistantMessage: text,
      classification: 'success',
      title: 'Command Center',
      occurredAt: Date.now(),
    });

    it('speaks a reply from a backend-started turn with no prior send', () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      TestBed.tick();
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(1, 'Task notification reply')]]),
      );
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith(
        'Task notification reply',
        expect.any(Number),
      );
    });

    it('speaks a page-sent turn exactly once, without a duplicate auto-arm', async () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      TestBed.tick();
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      expect(await page.sendCommand('Summarize')).toBe(true);
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(1, 'Typed reply')]]),
      );
      TestBed.tick();
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith('Typed reply', expect.any(Number));
    });

    it('arms and speaks the reply after answering a pending question', () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      TestBed.tick();
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      questionRequests.set([
        {
          id: 'q1',
          tabId: 'root-tab',
          questions: [
            {
              question: 'Which branch should I use?',
              header: 'Branch',
              options: [],
              multiSelect: false,
            },
          ],
        },
      ]);
      TestBed.tick();
      expect(page.answerOrdinaryQuestion('q1', 'main')).toBe(true);
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(1, 'Using main.')]]),
      );
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith('Using main.', expect.any(Number));
    });

    it('arms and speaks the reply after approving a pending permission', () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      TestBed.tick();
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      permissionRequests.set([
        {
          id: 'p1',
          tabId: 'root-tab',
          toolName: 'Bash',
          description: 'Run command',
        },
      ]);
      TestBed.tick();
      expect(page.answerPermission('p1', 'Approve')).toBe(true);
      lastTerminalPulseByTab.set(new Map([['root-tab', pulse(1, 'Ran it.')]]));
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith('Ran it.', expect.any(Number));
    });

    it('answering a question mid-turn does not block a later backend-started turn', async () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      TestBed.tick();
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      // A send is already in flight (awaiting its own boundary) when the question is answered.
      expect(await page.sendCommand('Start the task')).toBe(true);
      questionRequests.set([
        {
          id: 'q1',
          tabId: 'root-tab',
          questions: [
            {
              question: 'Proceed?',
              header: 'Confirm',
              options: [],
              multiSelect: false,
            },
          ],
        },
      ]);
      TestBed.tick();
      expect(page.answerOrdinaryQuestion('q1', 'yes')).toBe(true);
      // The in-flight send's own pulse resolves the turn, not a separate arm from the answer.
      lastTerminalPulseByTab.set(new Map([['root-tab', pulse(1, 'Started.')]]));
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith('Started.', expect.any(Number));
      // A later, unrelated backend-started turn must still speak: no phantom entry left behind.
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(2, 'Task notification reply')]]),
      );
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(2);
      expect(boundary).toHaveBeenLastCalledWith(
        'Task notification reply',
        expect.any(Number),
      );
    });

    it('does not speak a backend-started turn while voice is off', () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(1, 'Task notification reply')]]),
      );
      TestBed.tick();
      expect(boundary).not.toHaveBeenCalled();
    });

    it('does not leave a stale arm when a fast reply beats the send RPC', async () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      TestBed.tick();
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      let finishSend: ((value: boolean) => void) | undefined;
      coordinator.send.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishSend = resolve;
          }),
      );
      const pending = page.sendCommand('Start the task');
      // The reply's terminal pulse races ahead of the still-pending send RPC.
      lastTerminalPulseByTab.set(new Map([['root-tab', pulse(1, 'Started.')]]));
      TestBed.tick();
      expect(boundary).not.toHaveBeenCalled();
      finishSend?.(true);
      expect(await pending).toBe(true);
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith('Started.', expect.any(Number));
      // No phantom arm survives to misattribute an unrelated later reply.
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(2, 'Task notification reply')]]),
      );
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(2);
      expect(boundary).toHaveBeenLastCalledWith(
        'Task notification reply',
        expect.any(Number),
      );
    });

    it("does not speak a tab's old finished reply when push-to-talk sends before any tab is marked", async () => {
      // No tab marked yet, but a workspace is open: a send can still be accepted.
      page.store.setSession(null, null, '/workspace');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      TestBed.tick();
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      // The only open tab already carries an old, finished reply from before this voice session.
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(9, 'Old finished reply')]]),
      );
      TestBed.tick();
      expect(page.store.markedTabId()).toBeNull();
      let finishSend: ((value: boolean) => void) | undefined;
      coordinator.send.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishSend = resolve;
          }),
      );
      const pending = page.sendCommand('Check status');
      // The send binds the first (only) open tab, which carries that old reply.
      page.store.setSession('root-tab', 'session', '/workspace');
      TestBed.tick();
      expect(boundary).not.toHaveBeenCalled();
      finishSend?.(true);
      expect(await pending).toBe(true);
      TestBed.tick();
      // The pre-existing reply must never be spoken, even once the send settles.
      expect(boundary).not.toHaveBeenCalled();
      // A genuinely new reply to this turn must still speak.
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(10, 'Status is green.')]]),
      );
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith(
        'Status is green.',
        expect.any(Number),
      );
    });

    it('re-evaluates a deferred pulse after a send fails', async () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      TestBed.tick();
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      let finishSend: ((value: boolean) => void) | undefined;
      coordinator.send.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishSend = resolve;
          }),
      );
      const pending = page.sendCommand('Start the task');
      // A reply arrives for the tab while the send is still pending.
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(1, 'Unrelated reply.')]]),
      );
      TestBed.tick();
      expect(boundary).not.toHaveBeenCalled();
      // The send fails, so it never arms a turn for this pulse.
      finishSend?.(false);
      expect(await pending).toBe(false);
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith(
        'Unrelated reply.',
        expect.any(Number),
      );
    });

    it('speaks a reply that finishes between activation and the first effect tick', () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      // Activation baselines synchronously, in the same call stack as
      // setVoiceActive, before a zoneless host's deferred effect tick runs.
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['port'].onCaptureOpened?.(true);
      // The reply finishes in the gap before that first tick.
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(1, 'Finished during the gap.')]]),
      );
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith(
        'Finished during the gap.',
        expect.any(Number),
      );
    });

    it('does not retroactively speak a reply that finished before voice activated', () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      // The reply already finished before voice turned on.
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(1, 'Already finished.')]]),
      );
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      page.voice['port'].onCaptureOpened?.(true);
      TestBed.tick();
      expect(boundary).not.toHaveBeenCalled();
    });

    it('does not re-baseline over an armed turn when capture reopens for the next utterance', async () => {
      page.store.setSession('root-tab', 'session', '/workspace');
      page.voice['enqueueSpoken'] = jest.fn().mockReturnValue(1);
      const boundary = jest.spyOn(page.voice, 'onTurnBoundary');
      page.store.setVoiceActive(true);
      page.voice['active'] = true;
      // First activation: nothing has finished yet.
      page.voice['port'].onCaptureOpened?.(true);
      expect(await page.sendCommand('Start the task')).toBe(true);
      // The reply's terminal pulse lands before the matching effect's next
      // tick, while a tap/ptt reopen fires onCaptureOpened again for the
      // user's next utterance. That reopen must not treat the armed turn's
      // own pulse as already seen.
      lastTerminalPulseByTab.set(
        new Map([['root-tab', pulse(1, 'Reply to the armed turn.')]]),
      );
      page.voice['port'].onCaptureOpened?.(false);
      TestBed.tick();
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(boundary).toHaveBeenCalledWith(
        'Reply to the armed turn.',
        expect.any(Number),
      );
    });
  });

  it('shows only the marked tab permission and handles Approve and Deny once by request id', () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    permissionRequests.set([
      {
        id: 'other',
        tabId: 'other-tab',
        toolName: 'Bash',
        description: 'Other',
      },
    ]);
    TestBed.tick();
    expect(page.store.pendingInput()).toBeNull();
    permissionRequests.set([
      {
        id: 'p1',
        tabId: 'root-tab',
        toolName: 'Write',
        description: 'Edit file',
      },
    ]);
    TestBed.tick();
    expect(page.store.pendingInput()).toMatchObject({
      id: 'p1',
      kind: 'approval',
    });
    expect(page.answerPermission('p1', 'Approve')).toBe(true);
    expect(handlePermissionResponse).toHaveBeenCalledWith({
      id: 'p1',
      decision: 'allow',
    });
    permissionRequests.set([
      {
        id: 'p2',
        tabId: 'root-tab',
        toolName: 'Bash',
        description: 'Run command',
      },
    ]);
    TestBed.tick();
    expect(page.answerPermission('p2', 'Deny')).toBe(true);
    expect(handlePermissionResponse).toHaveBeenLastCalledWith({
      id: 'p2',
      decision: 'deny',
    });
    expect(handlePermissionResponse).toHaveBeenCalledTimes(2);
    expect(page.answerPermission('p2', 'yes')).toBe(false);
    expect(handlePermissionResponse).toHaveBeenCalledTimes(2);
  });

  it('keeps a spoken yes from answering a marked permission', async () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    permissionRequests.set([
      {
        id: 'p-voice',
        tabId: 'root-tab',
        toolName: 'Bash',
        description: 'Run command',
      },
    ]);
    TestBed.tick();
    rpc.call.mockResolvedValue({
      success: true,
      data: { ok: true, transcript: 'yes' },
    });
    page.voice['active'] = true;
    await page.voice['onClip']({
      audioBase64: 'AA==',
      mimeType: 'audio/wav',
    });
    expect(handlePermissionResponse).not.toHaveBeenCalled();
    expect(coordinator.send).not.toHaveBeenCalled();
  });

  it('exposes a safe record write failure notice signal', () => {
    recordWriteFailure.set({
      workspacePath: '/workspace',
      record: 'lastSession',
    });
    expect(page.recordWriteFailure()?.record).toBe('lastSession');
  });

  it('answers an ordinary question with its full prompt as the question key', () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    questionRequests.set([
      {
        id: 'q1',
        tabId: 'root-tab',
        questions: [
          {
            question: 'Which branch should I use?',
            header: 'Branch',
            options: [],
            multiSelect: false,
          },
        ],
      },
    ]);
    TestBed.tick();
    expect(page.answerOrdinaryQuestion('q1', 'main')).toBe(true);
    expect(coordinator.answerQuestion).toHaveBeenCalledWith({
      id: 'q1',
      answers: { 'Which branch should I use?': 'main' },
    });
  });

  it('keeps the pre-send sequence when a pulse arrives before send resolves', async () => {
    page.store.setSession('root-tab', 'session', '/workspace');
    page.voice['active'] = true;
    let finishSend: ((value: boolean) => void) | undefined;
    coordinator.send.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          finishSend = resolve;
        }),
    );
    const pending = page.sendCommand('Review');
    lastTerminalPulseByTab.set(
      new Map([
        [
          'root-tab',
          {
            tabId: 'root-tab',
            seq: 1,
            sessionId: 'session',
            workspacePath: '/workspace',
            revision: 1,
            phase: 'idle',
            terminalReason: 'completed',
            classification: 'success',
            lastAssistantMessage: 'Done',
            title: 'Command Center',
            occurredAt: Date.now(),
          },
        ],
      ]),
    );
    finishSend?.(true);
    expect(await pending).toBe(true);
    expect(
      page.voice['queuedTurns'][0]?.minPulseSeq ??
        service['armedTurns'][0]?.minPulseSeq,
    ).toBe(0);
  });

  it('expires an idle armed turn once and ignores its late pulse', () => {
    jest.useFakeTimers();
    try {
      page.store.setSession('root-tab', 'session', '/workspace');
      tabs.set([
        { id: 'root-tab', status: 'loaded', claudeSessionId: 'session' },
      ]);
      const abandon = jest
        .spyOn(page.voice, 'abandonTurn')
        .mockImplementation();
      page.voice['port'].onVoiceSend?.(1, 0);
      TestBed.tick();
      jest.advanceTimersByTime(12_000);
      expect(abandon).not.toHaveBeenCalled();
      tabs.set([
        { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
      ]);
      TestBed.tick();
      tabs.set([
        { id: 'root-tab', status: 'loaded', claudeSessionId: 'session' },
      ]);
      TestBed.tick();
      jest.advanceTimersByTime(12_000);
      expect(abandon).toHaveBeenCalledWith(1, 'timed-out');
      expect(service['armedTurns']).toHaveLength(0);
      lastTerminalPulseByTab.set(
        new Map([
          [
            'root-tab',
            {
              tabId: 'root-tab',
              seq: 1,
              sessionId: 'session',
              workspacePath: '/workspace',
              revision: 1,
              phase: 'idle',
              terminalReason: 'completed',
              classification: 'success',
              lastAssistantMessage: 'Late',
              title: 'Command Center',
              occurredAt: Date.now(),
            },
          ],
        ]),
      );
      TestBed.tick();
      expect(abandon).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['aborted_streaming', 'aborted'],
    ['aborted_tools', 'aborted'],
    ['api_error', 'failed'],
  ] as const)(
    'classifies %s pulse as %s for voice',
    (terminalReason, outcome) => {
      const caption = jest.spyOn(page.voice, 'showReplyCaption');
      page.store.setSession('root-tab', 'session', '/workspace');
      const abandon = jest
        .spyOn(page.voice, 'abandonTurn')
        .mockImplementation();
      page.voice['port'].onVoiceSend?.(1, 0);
      TestBed.tick();
      lastTerminalPulseByTab.set(
        new Map([
          [
            'root-tab',
            {
              tabId: 'root-tab',
              seq: 1,
              sessionId: 'session',
              workspacePath: '/workspace',
              revision: 1,
              phase: 'idle',
              terminalReason,
              classification: 'error',
              lastAssistantMessage: 'Partial reply.',
              title: 'Command Center',
              occurredAt: Date.now(),
            },
          ],
        ]),
      );
      TestBed.tick();
      expect(abandon).toHaveBeenCalledWith(1, outcome);
      expect(caption).not.toHaveBeenCalled();
    },
  );

  it('marks the root voice session when a capture claims it and clears it on exit', async () => {
    const owner = TestBed.inject(VoiceOwnerService);
    page.store.setSession('root-tab', 'session', '/workspace');
    jest.spyOn(page.voice, 'start').mockImplementation(async () => {
      expect(
        await page.voice['port'].beforeOpenCapture({
          valid: () => true,
          session: { valid: () => true },
        }),
      ).toBe(true);
      page.voice['port'].onCaptureOpened?.(true);
      return true;
    });
    jest.spyOn(page.voice, 'exit').mockResolvedValue(undefined);
    expect(await page.startVoice()).toBe(true);
    expect(owner.isActive('root-tab')).toBe(true);
    page.voice.toggleOutputMute();
    expect(owner.isActive('root-tab')).toBe(true);
    await service.endVoice();
    expect(owner.owner()).toBeNull();
  });

  describe('submitDraft routing (design-spec §1.5)', () => {
    const question = (id = 'question-1') => ({
      id,
      tabId: 'root-tab',
      questions: [
        {
          question: 'Which branch?',
          header: 'Branch',
          options: [],
          multiSelect: false as const,
        },
      ],
    });
    beforeEach(() => {
      tabs.set([
        { id: 'root-tab', status: 'loaded', claudeSessionId: 'session' },
      ]);
      page.store.setSession('root-tab', 'session', '/workspace');
      TestBed.tick();
    });
    afterEach(() => {
      expect(coordinator.stop).not.toHaveBeenCalled();
      expect(rpc.call).not.toHaveBeenCalledWith(
        'chat:abort',
        expect.anything(),
      );
    });

    it('returns empty for a blank draft and sends nothing', async () => {
      expect(await page.submitDraft('  \n ', 'voice')).toBe('empty');
      expect(coordinator.send).not.toHaveBeenCalled();
    });

    it('answers a pending supported question once instead of sending', async () => {
      questionRequests.set([question()]);
      TestBed.tick();
      expect(await page.submitDraft(' main ', 'voice')).toBe('answered');
      expect(coordinator.answerQuestion).toHaveBeenCalledWith({
        id: 'question-1',
        answers: { 'Which branch?': 'main' },
      });
      expect(coordinator.send).not.toHaveBeenCalled();
    });

    it('refuses an approval with a page toast and no chat send', async () => {
      permissionRequests.set([
        {
          id: 'permission-1',
          tabId: 'root-tab',
          toolName: 'Bash',
          description: 'Run tests',
        },
      ]);
      TestBed.tick();
      expect(await page.submitDraft('Approve', 'voice')).toBe('refused');
      expect(page.store.sendError()).toBe('approval');
      expect(page.store.toast()?.message).toBe(
        'Approve or deny the request on the page. Your draft is kept.',
      );
      expect(coordinator.send).not.toHaveBeenCalled();
      expect(handlePermissionResponse).not.toHaveBeenCalled();
    });

    it('refuses an unsupported question (no first question) with a page toast', async () => {
      questionRequests.set([{ ...question(), questions: [] }]);
      const answer = jest
        .spyOn(service, 'answerOrdinaryQuestion')
        .mockReturnValue(false);
      jest.spyOn(service, 'shownInput').mockReturnValue({
        id: 'question-1',
        kind: 'question',
        title: 'Branch',
        description: 'Which branch?',
        prompt: 'Which branch?',
      } as ReturnType<typeof page.shownInput>);
      expect(await page.submitDraft('main', 'text')).toBe('refused');
      expect(answer).toHaveBeenCalledTimes(1);
      expect(page.store.sendError()).toBe('question');
      expect(page.store.toast()?.message).toBe(
        'Answer the pending question on the page. Your draft is kept.',
      );
      expect(coordinator.send).not.toHaveBeenCalled();
    });

    it('sends a draft during running work as a follow-up and arms its turn', async () => {
      tabs.set([
        { id: 'root-tab', status: 'streaming', claudeSessionId: 'session' },
      ]);
      TestBed.tick();
      const arm = jest.spyOn(page.voice, 'armTypedTurn');
      expect(await page.submitDraft(' Also run lint ', 'voice')).toBe('sent');
      expect(coordinator.send).toHaveBeenCalledWith('Also run lint');
      expect(arm).toHaveBeenCalledTimes(1);
      expect(page.store.toast()?.message).toBe('Sent as a follow-up.');
    });

    it('sends a plain draft while idle even with a reply still queued, no follow-up toast (TASK_2026_2553_03d0 defect 1)', async () => {
      // The tab is idle (default 'loaded' from beforeEach): only a queued
      // reply remains, which widens stopAvailable but must not read as a
      // running backend turn here — this is the submitDraft/toast reader.
      page.store.setVoiceSpeechQueued(true);
      expect(await page.submitDraft('Also run lint', 'voice')).toBe('sent');
      expect(coordinator.send).toHaveBeenCalledWith('Also run lint');
      expect(page.store.toast()).toBeNull();
    });

    it('returns failed and keeps the send error when the send is refused or throws', async () => {
      coordinator.send.mockResolvedValueOnce(false);
      expect(await page.submitDraft('Run tests', 'text')).toBe('failed');
      expect(page.store.sendError()).toBe('failed');
      coordinator.send.mockRejectedValueOnce(new Error('host down'));
      expect(await page.submitDraft('Run tests', 'text')).toBe('failed');
      expect(page.store.sendError()).toBe('failed');
    });
  });

  describe('selectedSessionId', () => {
    it('follows the marked root tab session and a late session ID', () => {
      tabs.set([{ id: 'root-tab', status: 'streaming' }]);
      page.store.setSession('root-tab', null, '/workspace');
      expect(page.selectedSessionId()).toBeNull();
      tabs.set([
        { id: 'root-tab', status: 'streaming', claudeSessionId: 'late' },
      ]);
      expect(page.selectedSessionId()).toBe('late');
    });
  });

  describe('liveDurationMs (R-P1-6c)', () => {
    type DurationTab = Parameters<typeof tabs.set>[0][number] & {
      messages?: { timestamp: number }[];
      olderHistoryCursor?: string | null;
      agentOrigin?: { startedAt: number };
      sessionStats?: { durationMs?: number | null };
    };
    const setTabs = (list: DurationTab[]) => tabs.set(list);

    it('anchors on the root run start and ticks without new snapshots', () => {
      clockNow.set(10_000);
      setTabs([
        {
          id: 'root-tab',
          status: 'streaming',
          claudeSessionId: 'a',
          messages: [{ timestamp: 4_000 }],
          sessionStats: { durationMs: 1 },
        },
      ]);
      page.store.setSession('root-tab', 'a', '/workspace');
      expect(page.liveDurationMs()).toBe(6_000);
      clockNow.set(13_000);
      expect(page.liveDurationMs()).toBe(9_000);
    });

    it('prefers an agent start, and ignores a partial history start', () => {
      clockNow.set(10_000);
      setTabs([
        {
          id: 'root-tab',
          status: 'streaming',
          claudeSessionId: 'a',
          agentOrigin: { startedAt: 2_000 },
          messages: [{ timestamp: 4_000 }],
        },
      ]);
      page.store.setSession('root-tab', 'a', '/workspace');
      expect(page.liveDurationMs()).toBe(8_000);
      setTabs([
        {
          id: 'root-tab',
          status: 'streaming',
          claudeSessionId: 'a',
          olderHistoryCursor: 'more',
          messages: [{ timestamp: 4_000 }],
        },
      ]);
      expect(page.liveDurationMs()).toBeNull();
    });

    it('falls back to the earliest running owned-work start', () => {
      clockNow.set(10_000);
      setTabs([{ id: 'root-tab', status: 'streaming', claudeSessionId: 'a' }]);
      page.store.setSession('root-tab', 'a', '/workspace');
      const nodes = [
        { kind: 'root' as const, state: 'running' as const },
        { kind: 'agent' as const, state: 'running' as const, startedAt: 7_000 },
        { kind: 'agent' as const, state: 'running' as const, startedAt: 5_000 },
        {
          kind: 'agent' as const,
          state: 'completed' as const,
          startedAt: 1_000,
        },
      ];
      expect(liveDurationAnchor({}, nodes, 10_000)).toBe(5_000);
      expect(
        liveDurationAnchor(
          { messages: [{ timestamp: 99_000 }] },
          nodes,
          10_000,
        ),
      ).toBe(5_000);
    });

    it('is null without a valid anchor', () => {
      clockNow.set(10_000);
      setTabs([
        {
          id: 'root-tab',
          status: 'streaming',
          claudeSessionId: 'a',
          messages: [{ timestamp: 0 }],
        },
      ]);
      page.store.setSession('root-tab', 'a', '/workspace');
      expect(page.liveDurationMs()).toBeNull();
    });

    it('settles on the measured total at terminal', () => {
      clockNow.set(10_000);
      const tab = {
        id: 'root-tab',
        claudeSessionId: 'a',
        messages: [{ timestamp: 4_000 }],
      };
      setTabs([{ ...tab, status: 'streaming' }]);
      page.store.setSession('root-tab', 'a', '/workspace');
      TestBed.tick();
      setTabs([
        { ...tab, status: 'loaded', sessionStats: { durationMs: 5_500 } },
      ]);
      TestBed.tick();
      clockNow.set(60_000);
      expect(page.liveDurationMs()).toBe(5_500);
    });

    it('captures elapsed once at terminal when nothing was measured', () => {
      clockNow.set(10_000);
      const tab = {
        id: 'root-tab',
        claudeSessionId: 'a',
        messages: [{ timestamp: 4_000 }],
      };
      setTabs([{ ...tab, status: 'streaming' }]);
      page.store.setSession('root-tab', 'a', '/workspace');
      TestBed.tick();
      clockNow.set(12_000);
      setTabs([{ ...tab, status: 'loaded' }]);
      TestBed.tick();
      expect(page.liveDurationMs()).toBe(8_000);
      clockNow.set(90_000);
      TestBed.tick();
      expect(page.liveDurationMs()).toBe(8_000);
    });

    it('shows each selected session its own value across a switch and back', () => {
      clockNow.set(10_000);
      const a = {
        id: 'tab-a',
        claudeSessionId: 'a',
        messages: [{ timestamp: 4_000 }],
      };
      const b = {
        id: 'tab-b',
        claudeSessionId: 'b',
        messages: [{ timestamp: 9_000 }],
      };
      setTabs([
        { ...a, status: 'streaming' },
        { ...b, status: 'streaming' },
      ]);
      page.store.setSession('tab-a', 'a', '/workspace');
      TestBed.tick();
      clockNow.set(11_000);
      setTabs([
        { ...a, status: 'loaded' },
        { ...b, status: 'streaming' },
      ]);
      TestBed.tick();
      expect(page.liveDurationMs()).toBe(7_000);
      page.store.setSession('tab-b', 'b', '/workspace');
      TestBed.tick();
      expect(page.liveDurationMs()).toBe(2_000);
      clockNow.set(20_000);
      page.store.setSession('tab-a', 'a', '/workspace');
      TestBed.tick();
      expect(page.liveDurationMs()).toBe(7_000);
    });
  });
});
