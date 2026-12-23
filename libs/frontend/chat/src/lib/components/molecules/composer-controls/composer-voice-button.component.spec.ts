import {
  sendSpeech,
  transcriptionRequest,
  type SpeechConsent,
  type SpeechScope,
} from '@ptah-extension/live-voice';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ConfirmationDialogService,
  TabManagerService,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import {
  AppStateManager,
  ClaudeRpcService,
  VSCodeService,
} from '@ptah-extension/core';
import {
  VoiceInputService,
  type VoiceTranscriptionResult,
} from '../../../services/voice-input.service';
import { CloudSpeechConsentService } from '../../../services/chat-voice/cloud-speech-consent.service';
import { ComposerVoiceButtonComponent } from './composer-voice-button.component';

import {
  SESSION_CONTEXT,
  SESSION_VISIBLE,
} from '../../../tokens/session-context.token';
import { voiceRpc } from '../../../services/chat-voice/testing/chat-voice.testing';

function setup(options: { electron?: boolean; realConsent?: boolean } = {}) {
  const activeTabId = signal('a');
  const visible = signal(true);
  const rpc = voiceRpc();
  const state = signal<'idle' | 'recording' | 'transcribing'>('idle');
  const error = signal<string | null>(null);
  const elapsed = signal(0);
  let stopResult: VoiceTranscriptionResult | null = null;
  let startError: string | null = null;
  const voice = {
    isRecording: () => state() === 'recording',
    isTranscribing: () => state() === 'transcribing',
    isBusy: () => state() !== 'idle',
    cancelRecording: jest.fn(() => state.set('idle')),
    elapsedSeconds: elapsed,
    error,
    startRecording: jest.fn(async (_onLimit: () => void) => {
      error.set(startError);
      if (!startError) state.set('recording');
    }),
    stopRecording: jest.fn(async (ask: () => Promise<SpeechConsent>) => {
      // The real service leaves the recording state as soon as a stop begins.
      state.set('transcribing');
      const outcome = await sendSpeech(
        TestBed.inject(ClaudeRpcService),
        transcriptionRequest({ audioBase64: 'AA==', mimeType: 'audio/wav' }),
        ask,
        30_000,
      );
      state.set('idle');
      return outcome.kind === 'not-sent'
        ? {
            ok: false,
            error:
              outcome.reason === 'unknown'
                ? 'Could not read the voice settings. The recording was not sent.'
                : 'The recording was not sent for transcription.',
          }
        : stopResult;
    }),
  };
  TestBed.configureTestingModule({
    providers: [
      {
        provide: VSCodeService,
        useValue: { isElectron: options.electron ?? true },
      },
      { provide: VoiceInputService, useValue: voice },
      { provide: SESSION_CONTEXT, useValue: signal('a') },
      { provide: SESSION_VISIBLE, useValue: visible },
      { provide: TabManagerService, useValue: { activeTabId } },
      { provide: AppStateManager, useValue: {} },
      {
        provide: ClaudeRpcService,
        useValue: options.realConsent
          ? rpc
          : {
              call: jest
                .fn()
                .mockResolvedValue({ success: true, data: { ok: true } }),
            },
      },
      ...(options.realConsent
        ? []
        : [
            {
              provide: CloudSpeechConsentService,
              useValue: {
                check: jest.fn(async (scope: SpeechScope) => ({
                  providerId: 'local',
                  valid: scope.valid,
                })),
              },
            },
          ]),
    ],
  });
  const consent = TestBed.inject(CloudSpeechConsentService);
  const fixture = TestBed.createComponent(ComposerVoiceButtonComponent);
  fixture.detectChanges();
  const component = fixture.componentInstance;
  const transcripts: string[] = [];
  const failures: string[] = [];
  component.transcript.subscribe((t) => transcripts.push(t));
  component.failed.subscribe((e) => failures.push(e));
  const button = (): HTMLButtonElement | null =>
    fixture.nativeElement.querySelector('[data-testid="chat-voice-btn"]');
  return {
    activeTabId,
    visible,
    rpc,
    fixture,
    component,
    consent: jest.mocked(consent),
    voice,
    state,
    elapsed,
    transcripts,
    failures,
    button,
    setStopResult: (r: VoiceTranscriptionResult | null) => {
      stopResult = r;
    },
    setStartError: (e: string | null) => {
      startError = e;
    },
  };
}

describe('ComposerVoiceButtonComponent', () => {
  it.each(['tab switch', 'hidden composer', 'Continue after tab switch'])(
    'drops a recording during the upload question on %s',
    async (reason) => {
      const { component, rpc, activeTabId, visible, failures, transcripts } =
        setup({ realConsent: true });
      await component.toggle();
      rpc.state.stt = 'elevenlabs';
      const stop = component.toggle();
      await new Promise((resolve) => setTimeout(resolve, 0));
      const dialogs = TestBed.inject(ConfirmationDialogService);
      expect(dialogs.isOpen()).toBe(true);
      if (reason === 'hidden composer') visible.set(false);
      else activeTabId.set('b');
      if (reason.startsWith('Continue')) dialogs.handleConfirm();
      await stop;
      expect(dialogs.isOpen()).toBe(false);
      expect(
        rpc.call.mock.calls.some(([method]) => method === 'voice:transcribe'),
      ).toBe(false);
      expect(transcripts).toEqual([]);
      expect(failures).toHaveLength(1);
    },
  );

  it.each(['tab switch', 'hidden composer'])(
    'closes the microphone of a running recording on %s',
    async (reason) => {
      const { component, activeTabId, visible, failures, voice } = setup();
      await component.toggle();
      expect(voice.isRecording()).toBe(true);
      if (reason === 'hidden composer') visible.set(false);
      else activeTabId.set('b');
      TestBed.flushEffects();
      expect(voice.cancelRecording).toHaveBeenCalledTimes(1);
      expect(voice.isRecording()).toBe(false);
      expect(failures).toEqual([
        'The recording was dropped because this composer is no longer in use.',
      ]);
    },
  );

  it('reports a transcript that the composer cannot take any more', async () => {
    const { component, visible, failures, transcripts, voice } = setup();
    await component.toggle();
    voice.stopRecording.mockImplementationOnce(async () => {
      // The composer is hidden while the transcription finishes.
      visible.set(false);
      return { ok: true, transcript: 'hello' };
    });
    await component.toggle();
    expect(transcripts).toEqual([]);
    expect(failures).toEqual([
      'The recording was dropped because this composer is no longer in use.',
    ]);
  });

  it('rejects a start from a hidden composer before asking', async () => {
    const { component, visible, consent, voice } = setup();
    visible.set(false);
    await component.toggle();
    expect(consent.check).not.toHaveBeenCalled();
    expect(voice.startRecording).not.toHaveBeenCalled();
  });

  it('renders nothing outside Electron', () => {
    const { button } = setup({ electron: false });
    expect(button()).toBeNull();
  });

  it('is a labelled, focusable Dictate button at rest', () => {
    const { button } = setup();
    expect(button()?.getAttribute('aria-label')).toBe('Dictate');
    expect(button()?.getAttribute('title')).toBe('Dictate');
    expect(button()?.disabled).toBe(false);
  });

  it('starts recording, shows the elapsed time, then emits the trimmed transcript', async () => {
    const {
      component,
      fixture,
      voice,
      elapsed,
      transcripts,
      button,
      setStopResult,
    } = setup();
    await component.toggle();
    elapsed.set(65);
    fixture.detectChanges();
    expect(voice.startRecording).toHaveBeenCalled();
    expect(button()?.getAttribute('aria-label')).toBe('Stop recording');
    expect(fixture.nativeElement.textContent).toContain('1:05');

    setStopResult({ ok: true, transcript: '  hello lane  ' });
    await component.toggle();
    expect(voice.stopRecording).toHaveBeenCalled();
    expect(transcripts).toEqual(['hello lane']);
  });

  it('emits failed for a start error and for a failed transcription', async () => {
    const { component, failures, setStartError, setStopResult, state } =
      setup();
    setStartError('Microphone blocked');
    await component.toggle();
    expect(failures).toEqual(['Microphone blocked']);

    setStartError(null);
    state.set('recording');
    setStopResult({ ok: false, error: 'Transcription failed' });
    await component.toggle();
    expect(failures).toEqual(['Microphone blocked', 'Transcription failed']);
  });

  it('is disabled while transcribing and ignores toggles', async () => {
    const { component, fixture, voice, state, button } = setup();
    state.set('transcribing');
    fixture.detectChanges();
    expect(button()?.disabled).toBe(true);
    expect(button()?.getAttribute('aria-label')).toBe('Transcribing...');
    await component.toggle();
    expect(voice.startRecording).not.toHaveBeenCalled();
    expect(voice.stopRecording).not.toHaveBeenCalled();
  });

  it.each([
    ['declined', 'The recording was not sent for transcription.'],
    [
      'unknown',
      'Could not read the voice settings. The recording was not sent.',
    ],
  ] as const)(
    'checks the consent again before the upload: %s',
    async (answer, message) => {
      const { component, consent, state, transcripts, failures } = setup();
      state.set('recording');
      consent.check.mockResolvedValueOnce(answer);
      await component.toggle();
      expect(transcripts).toEqual([]);
      expect(failures).toEqual([message]);
    },
  );

  it('checks the consent and keeps the words at the time limit', async () => {
    const { component, consent, voice, transcripts, setStopResult } = setup();
    await component.toggle();
    setStopResult({ ok: true, transcript: 'a long thought' });
    voice.startRecording.mock.calls[0][0]();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(consent.check).toHaveBeenCalledTimes(2);
    expect(transcripts).toEqual(['a long thought']);
  });

  it('uploads nothing when the composer closes during the second question', async () => {
    const { component, consent, fixture, voice, state } = setup();
    state.set('recording');
    consent.check.mockImplementationOnce(async (scope) => {
      fixture.destroy();
      return { providerId: 'local', valid: scope.valid };
    });
    await component.toggle();
    expect(await voice.stopRecording.mock.results[0].value).toMatchObject({
      ok: false,
    });
  });

  it('emits nothing for an empty transcript', async () => {
    const { component, state, transcripts, failures, setStopResult } = setup();
    state.set('recording');
    setStopResult({ ok: true, transcript: '   ' });
    await component.toggle();
    expect(transcripts).toEqual([]);
    expect(failures).toEqual([]);
  });

  it('does not record while live voice is on elsewhere', async () => {
    const { component, fixture, voice, button } = setup();
    const owner = TestBed.inject(VoiceOwnerService);
    const claim = await owner.claim('chat', 'a', {
      toggleMute: () => undefined,
      release: async () => undefined,
    });
    fixture.detectChanges();
    expect(button()?.getAttribute('aria-disabled')).toBe('true');
    expect(button()?.title).toBe(
      'Live voice is on. Turn it off to dictate here',
    );
    await component.toggle();
    expect(voice.startRecording).not.toHaveBeenCalled();
    if (claim.ok) await owner.release(claim.token, 'user');
    fixture.detectChanges();
    expect(button()?.getAttribute('aria-disabled')).toBeNull();
    expect(button()?.title).toBe('Dictate');
  });

  it.each([
    ['declined', []],
    ['unknown', ['Could not read the voice settings. Try again.']],
  ] as const)(
    'opens no microphone when the consent is %s',
    async (answer, messages) => {
      const { component, voice, consent, failures } = setup();
      consent.check.mockResolvedValueOnce(answer);
      await component.toggle();
      expect(voice.startRecording).not.toHaveBeenCalled();
      expect(failures).toEqual(messages);
    },
  );

  it('ends a recording and keeps its words when live voice starts', async () => {
    const { component, fixture, voice, transcripts, setStopResult } = setup();
    await component.toggle();
    setStopResult({ ok: true, transcript: 'half a thought' });
    await TestBed.inject(VoiceOwnerService).claim('chat', 'a', {
      toggleMute: () => undefined,
      release: async () => undefined,
    });
    fixture.detectChanges();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(voice.stopRecording).toHaveBeenCalledTimes(1);
    expect(transcripts).toEqual(['half a thought']);
  });

  it('opens no microphone when it is destroyed while the question is open', async () => {
    const { component, fixture, voice, consent } = setup();
    let answer: (value: SpeechConsent) => void = () => undefined;
    consent.check.mockReturnValueOnce(
      new Promise((resolve) => (answer = resolve)),
    );
    const toggled = component.toggle();
    fixture.destroy();
    answer({ providerId: 'local', valid: () => false });
    await toggled;
    expect(voice.startRecording).not.toHaveBeenCalled();
  });

  it('closes a microphone that opens after it is destroyed', async () => {
    const { component, fixture, voice, state } = setup();
    voice.startRecording.mockImplementationOnce(async () => {
      fixture.destroy();
      state.set('recording');
    });
    await component.toggle();
    expect(voice.cancelRecording).toHaveBeenCalledTimes(1);
  });
});
