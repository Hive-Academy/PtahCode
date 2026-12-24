import { TestBed } from '@angular/core/testing';
import {
  CommandCenterStore,
  type CommandMicState,
  type CommandVoiceOutputState,
  type CommandVoiceState,
  type CommandWorkEdge,
  type CommandWorkNode,
} from './command-center.store';
import { NarrationDraft } from '@ptah-extension/live-voice';

describe('CommandCenterStore', () => {
  let store: CommandCenterStore;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [CommandCenterStore] });
    store = TestBed.inject(CommandCenterStore);
  });

  it('tracks session activity independently of microphone state', () => {
    expect(store.voiceActive()).toBe(false);
    store.setVoiceActive(true);
    store.setMicState('idle');
    expect(store.voiceActive()).toBe(true);
    store.setVoiceActive(false);
    expect(store.voiceActive()).toBe(false);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('keeps typed voice failures until retry, successful capture, or a new session', () => {
    store.setSession('first', null, '/workspace');
    store.setVoiceError({
      kind: 'worklet',
      message: 'Voice capture could not start.',
    });
    expect(store.voiceError()?.kind).toBe('worklet');
    store.setVoiceError(null);
    expect(store.voiceError()).toBeNull();
    store.setVoiceError({
      kind: 'mic-denied',
      message: 'Microphone permission was denied.',
    });
    store.setMicState('error');
    expect(store.voiceError()?.kind).toBe('mic-denied');
    store.setMicState('narrating');
    expect(store.voiceError()).toBeNull();
    store.setVoiceError({ kind: 'stt', message: 'Transcription failed.' });
    store.setToast({ message: 'Transcription failed.', tone: 'error' });
    store.setSendError('failed');
    store.setSession('second', null, '/workspace');
    expect(store.voiceError()).toBeNull();
    expect(store.toast()).toBeNull();
    expect(store.sendError()).toBeNull();
  });

  it('starts with tap mode, an idle mic, silent output and an empty draft', () => {
    expect(store.micMode()).toBe('tap');
    expect(store.micState()).toBe('idle');
    expect(store.voiceOutputState()).toBe('silent');
    expect(store.muted()).toBe(false);
    expect(store.sendError()).toBeNull();
    expect(store.draft()).toMatchObject({
      text: '',
      segments: [],
      pendingClips: 0,
      failedClip: false,
    });
  });

  it('holds mic mode, draft snapshot and send error as set', () => {
    const draft = new NarrationDraft();
    draft.edit('Ship it');
    const slot = draft.reserveClip();
    store.setMicMode('hands-free');
    store.setDraft(draft.snapshot());
    store.setSendError('question');

    expect(store.micMode()).toBe('hands-free');
    expect(store.draft().text).toBe('Ship it');
    expect(store.draft().pendingClips).toBe(1);
    expect(store.sendError()).toBe('question');

    draft.settleClip(slot, { state: 'text', text: 'now' });
    expect(store.draft().pendingClips).toBe(1);
    store.setDraft(draft.snapshot());
    expect(store.draft().pendingClips).toBe(0);
  });

  it('derives muted from the output state only', () => {
    store.setMicState('narrating');
    store.setVoiceOutputState('muted');
    expect(store.muted()).toBe(true);
    expect(store.micState()).toBe('narrating');
    store.setVoiceOutputState('silent');
    expect(store.muted()).toBe(false);
  });

  describe('derived scene voiceState', () => {
    const cases: readonly [
      CommandMicState,
      CommandVoiceOutputState,
      'idle' | 'running' | 'starting',
      CommandVoiceState,
    ][] = [
      ['idle', 'silent', 'idle', 'idle'],
      ['narrating', 'silent', 'idle', 'listening'],
      ['narrating', 'held', 'running', 'listening'],
      ['ptt-held', 'speaking', 'running', 'listening'],
      ['hands-free-listening', 'silent', 'idle', 'listening'],
      ['hands-free-listening', 'speaking', 'running', 'speaking'],
      ['idle', 'speaking', 'running', 'speaking'],
      ['sending', 'silent', 'idle', 'thinking'],
      ['idle', 'silent', 'running', 'thinking'],
      ['idle', 'silent', 'starting', 'thinking'],
      ['idle', 'paused', 'running', 'thinking'],
      ['narration-paused', 'held', 'idle', 'idle'],
      ['hands-free-paused', 'muted', 'idle', 'idle'],
      ['error', 'silent', 'idle', 'idle'],
    ];

    it.each(cases)(
      'mic %s, output %s, session %s → %s',
      (mic, output, session, expected) => {
        store.setMicState(mic);
        store.setVoiceOutputState(output);
        store.setSessionStatus(session);
        expect(store.voiceState()).toBe(expected);
      },
    );
  });

  it('tracks session, voice, input and display state through explicit updates', () => {
    expect(store.sessionStatus()).toBe('idle');
    expect(store.voiceState()).toBe('idle');
    store.setSession('tab-a', 'sdk-a', '/workspace');
    store.setSessionStatus('running');
    store.setMicState('narrating');
    store.setPendingInput({
      id: 'q',
      kind: 'question',
      title: 'Choose',
      description: 'Pick one',
    });
    store.setProvider({ transcription: true, synthesis: false });
    store.setToast({ message: 'Ready', tone: 'info' });
    store.setTheme('light');
    store.setReducedMotion(true);
    store.setVoiceOutputState('muted');

    expect(store.markedTabId()).toBe('tab-a');
    expect(store.sessionId()).toBe('sdk-a');
    expect(store.workspace()).toBe('/workspace');
    expect(store.sessionStatus()).toBe('running');
    expect(store.voiceState()).toBe('listening');
    expect(store.pendingInput()?.id).toBe('q');
    expect(store.provider()).toMatchObject({
      transcription: true,
      synthesis: false,
    });
    expect(store.toast()?.message).toBe('Ready');
    expect(store.theme()).toBe('light');
    expect(store.reducedMotion()).toBe(true);
    expect(store.muted()).toBe(true);

    store.setMicState('idle');
    store.setSessionStatus('stopped');
    store.setPendingInput(null);
    expect(store.voiceState()).toBe('idle');
    expect(store.sessionStatus()).toBe('stopped');
    expect(store.pendingInput()).toBeNull();
  });

  it('keeps provider details while readiness changes', () => {
    store.setProvider({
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
    expect(store.provider().stt?.modelLabel).toBe('whisper-base');
    expect(store.provider().tts?.status).toBe('Not downloaded');
    store.setProvider({ transcription: false, synthesis: false });
    expect(store.provider().stt).toMatchObject({
      modelLabel: 'whisper-base',
      ready: false,
    });
    expect(store.provider().transcription).toBe(false);
  });

  it('copies projection snapshots and excludes unrelated work', () => {
    const nodes: CommandWorkNode[] = [
      {
        id: 'child',
        kind: 'child',
        parentId: 'root',
        label: 'Child',
        providerId: 'claude',
        state: 'queued',
      },
      {
        id: 'other',
        kind: 'root',
        parentId: null,
        label: 'Other',
        providerId: null,
        state: 'running',
      },
      {
        id: 'root',
        kind: 'root',
        parentId: null,
        label: 'Root',
        providerId: null,
        state: 'running',
      },
      {
        id: 'grandchild',
        kind: 'child',
        parentId: 'child',
        label: 'Grandchild',
        providerId: 'codex',
        state: 'awaiting input',
      },
    ];
    const edges: CommandWorkEdge[] = [
      { fromId: 'root', toId: 'child' },
      { fromId: 'other', toId: 'child' },
    ];
    store.setProjection('root', nodes, edges);
    const firstNodes = store.nodes();
    const firstEdges = store.edges();
    expect(firstNodes.map((node) => node.id)).toEqual([
      'child',
      'root',
      'grandchild',
    ]);
    expect(firstEdges).toEqual([{ fromId: 'root', toId: 'child' }]);
    expect(firstNodes[0]).not.toBe(nodes[0]);
    expect(firstEdges[0]).not.toBe(edges[0]);

    store.select('child');
    expect(store.selectedId()).toBe('child');
    store.setProjection('root', [{ ...nodes[2], state: 'completed' }], []);
    expect(store.selectedId()).toBeNull();
    expect(store.nodes()).toEqual([{ ...nodes[2], state: 'completed' }]);
    expect(firstNodes[0].state).toBe('queued');
    expect(firstEdges).toEqual([{ fromId: 'root', toId: 'child' }]);
  });

  it('copies object inputs so later updates leave earlier snapshots intact', () => {
    const input = {
      id: 'a',
      kind: 'approval' as const,
      title: 'Approve',
      description: 'Action',
    };
    const provider = { transcription: true, synthesis: true };
    store.setPendingInput(input);
    store.setProvider(provider);
    const oldInput = store.pendingInput();
    const oldProvider = store.provider();
    input.title = 'Changed';
    provider.synthesis = false;
    store.setPendingInput({ ...input, id: 'b' });
    store.setProvider(provider);
    expect(oldInput).toEqual({
      id: 'a',
      kind: 'approval',
      title: 'Approve',
      description: 'Action',
    });
    expect(oldProvider).toMatchObject({ transcription: true, synthesis: true });
  });

  it('samples meter levels at most twice per second and clamps invalid values', () => {
    jest.useFakeTimers().setSystemTime(0);
    store.updateLevels(0.2, 0.3);
    expect([store.inputLevel(), store.outputLevel()]).toEqual([0.2, 0.3]);
    jest.advanceTimersByTime(499);
    store.updateLevels(0.9, 0.9);
    expect([store.inputLevel(), store.outputLevel()]).toEqual([0.2, 0.3]);
    jest.advanceTimersByTime(1);
    store.updateLevels(2, Number.NaN);
    expect([store.inputLevel(), store.outputLevel()]).toEqual([1, 0]);
    jest.advanceTimersByTime(500);
    store.updateLevels(0.8, -1);
    expect([store.inputLevel(), store.outputLevel()]).toEqual([0.8, 0]);
  });

  it('keeps mic levels and captions independent of muting Ptah voice', () => {
    jest.useFakeTimers().setSystemTime(0);
    store.setCaption('agent', 'Working on it.');
    store.updateLevels(0.5, 0.4);
    store.setVoiceOutputState('muted');
    expect(store.inputLevel()).toBe(0.5);
    expect(store.caption()?.text).toBe('Working on it.');
    jest.advanceTimersByTime(500);
    store.updateLevels(0.7, 0);
    expect(store.inputLevel()).toBe(0.7);
    store.setVoiceOutputState('silent');
    expect(store.caption()?.text).toBe('Working on it.');
  });

  it('resets both meters immediately and accepts the next sample without waiting', () => {
    jest.useFakeTimers().setSystemTime(0);
    store.updateLevels(0.8, 0.8);
    store.resetLevels();
    expect([store.inputLevel(), store.outputLevel()]).toEqual([0, 0]);
    store.updateLevels(0.4, 0.6);
    expect([store.inputLevel(), store.outputLevel()]).toEqual([0.4, 0.6]);
  });

  it('sets a trimmed caption with a rising sequence and clears blank text', () => {
    expect(store.caption()).toBeNull();
    store.setCaption('agent', '  First sentence.  ');
    const first = store.caption();
    expect(first).toMatchObject({ role: 'agent', text: 'First sentence.' });
    store.setCaption('agent', 'First sentence.');
    expect(store.caption()?.seq).toBeGreaterThan(first?.seq ?? 0);
    store.setCaption('user', '   ');
    expect(store.caption()).toBeNull();
    expect(store.captionExit()).toBe('fade');
  });

  it('records how the caption left', () => {
    store.setCaption('user', 'hello');
    store.clearCaption('cut');
    expect(store.caption()).toBeNull();
    expect(store.captionExit()).toBe('cut');
    store.setCaption('agent', 'Back again.');
    expect(store.captionExit()).toBe('fade');
  });
});
