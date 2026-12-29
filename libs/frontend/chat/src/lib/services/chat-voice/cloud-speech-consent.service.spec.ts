import { TestBed } from '@angular/core/testing';
import { ConfirmationDialogService } from '@ptah-extension/chat-state';
import { AppStateManager, ClaudeRpcService } from '@ptah-extension/core';
import { CloudSpeechConsentService } from './cloud-speech-consent.service';

function setup() {
  const config = {
    sttProvider: 'elevenlabs',
    ttsProvider: 'local',
    local: { sttDownloaded: true, ttsDownloaded: true },
    elevenlabs: { apiKeyConfigured: true },
  };
  const confirm = jest.fn(
    async (_options: { title: string; message: string }) => true,
  );
  const call = jest.fn(async () => ({
    success: true,
    data: { ok: true, config: { ...config } },
  }));
  TestBed.configureTestingModule({
    providers: [
      { provide: ConfirmationDialogService, useValue: { confirm } },
      { provide: AppStateManager, useValue: { setCurrentView: jest.fn() } },
      { provide: ClaudeRpcService, useValue: { call } },
    ],
  });
  return {
    config,
    confirm,
    call,
    consent: TestBed.inject(CloudSpeechConsentService),
  };
}

describe('CloudSpeechConsentService', () => {
  const scope = { valid: () => true };
  it('asks again when the spoken replies also go to a cloud provider', async () => {
    const { config, confirm, consent } = setup();
    expect(await consent.check(scope)).toEqual(
      expect.objectContaining({ providerId: 'elevenlabs' }),
    );
    expect(await consent.check(scope)).toEqual(
      expect.objectContaining({ providerId: 'elevenlabs' }),
    );
    expect(confirm).toHaveBeenCalledTimes(1);

    config.ttsProvider = 'elevenlabs';
    confirm.mockResolvedValueOnce(false);
    expect(await consent.check(scope)).toBe('declined');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1][0].message).toContain('is also sent to');
  });

  it('asks nothing for a clip when speech-to-text is local', async () => {
    const { config, confirm, consent } = setup();
    config.sttProvider = 'local';
    config.ttsProvider = 'elevenlabs';
    expect(await consent.check(scope)).toEqual(
      expect.objectContaining({ providerId: 'local' }),
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  describe('live voice with cloud text-to-speech and local speech-to-text', () => {
    const cloudReplies = {
      transcription: true,
      synthesis: true,
      stt: {
        providerId: 'local',
        providerLabel: 'Local',
        modelLabel: 'm',
        ready: true,
        status: 'Ready',
      },
      tts: {
        providerId: 'elevenlabs',
        providerLabel: 'ElevenLabs',
        modelLabel: 'm',
        ready: true,
        status: 'Ready',
      },
    };

    it('asks before the first use, and sends nothing when the answer is no', async () => {
      const { confirm, consent } = setup();
      confirm.mockResolvedValueOnce(false);
      expect(await consent.allows(cloudReplies, scope)).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirm.mock.calls[0][0].message).toContain(
        'will be sent to ElevenLabs to be spoken',
      );
      // Only text leaves the device, so the title does not speak of the voice.
      expect(confirm.mock.calls[0][0].title).toBe(
        'Send spoken replies to the cloud?',
      );
      // A refusal is not remembered as a yes.
      confirm.mockResolvedValueOnce(false);
      expect(await consent.allows(cloudReplies, scope)).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(2);
    });

    it('asks once, then remembers the yes for the same setup', async () => {
      const { confirm, consent } = setup();
      expect(await consent.allows(cloudReplies, scope)).toBe(true);
      expect(await consent.allows(cloudReplies, scope)).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('does not let that answer cover a setup that also sends the voice', async () => {
      const { confirm, consent } = setup();
      expect(await consent.allows(cloudReplies, scope)).toBe(true);
      confirm.mockResolvedValueOnce(false);
      expect(
        await consent.allows(
          {
            ...cloudReplies,
            stt: {
              ...cloudReplies.stt,
              providerId: 'elevenlabs',
              providerLabel: 'ElevenLabs',
            },
          },
          scope,
        ),
      ).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm.mock.calls[1][0].message).toContain(
        'Your voice will be sent to ElevenLabs',
      );
      expect(confirm.mock.calls[1][0].title).toBe(
        'Send your voice and replies to the cloud?',
      );
    });
  });

  it('asks one question for callers that wait at the same time', async () => {
    const { confirm, consent } = setup();
    expect(
      await Promise.all([consent.check(scope), consent.check(scope)]),
    ).toEqual([
      expect.objectContaining({ providerId: 'elevenlabs' }),
      expect.objectContaining({ providerId: 'elevenlabs' }),
    ]);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('retries a transient provider-config read failure once and succeeds', async () => {
    const { config, call, consent } = setup();
    config.sttProvider = 'local';
    call.mockRejectedValueOnce(new Error('offline'));
    expect(await consent.check(scope)).toEqual(
      expect.objectContaining({ providerId: 'local' }),
    );
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('reports unknown after retrying a persistent provider-config failure once', async () => {
    const { call, consent } = setup();
    call
      .mockRejectedValueOnce(new Error('offline'))
      .mockRejectedValueOnce(new Error('offline'));
    expect(await consent.check(scope)).toBe('unknown');
    expect(call).toHaveBeenCalledTimes(2);
  });

  it('never retries a declined consent', async () => {
    const { call, confirm, consent } = setup();
    confirm.mockResolvedValueOnce(false);
    expect(await consent.check(scope)).toBe('declined');
    expect(call).toHaveBeenCalledTimes(1);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  describe('check() with askUser false (a pause-time snapshot)', () => {
    it('shows no question before consent and answers cancelled', async () => {
      const { confirm, consent } = setup();
      expect(await consent.check(scope, { askUser: false })).toBe('cancelled');
      expect(confirm).not.toHaveBeenCalled();
    });

    it('does not close a question that is already open', async () => {
      const { confirm, consent } = setup();
      let answer: (value: boolean) => void = () => undefined;
      let signal: AbortSignal | undefined;
      confirm.mockImplementationOnce(
        (options: { title: string; message: string; signal?: AbortSignal }) => {
          signal = options.signal;
          return new Promise<boolean>((resolve) => (answer = resolve));
        },
      );
      const asking = consent.check(scope);
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(await consent.check(scope, { askUser: false })).toBe('cancelled');
      expect(signal?.aborted).toBe(false);
      answer(true);
      expect(await asking).toEqual(
        expect.objectContaining({ providerId: 'elevenlabs' }),
      );
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('grants once the same setup was accepted', async () => {
      const { confirm, consent } = setup();
      expect(await consent.check(scope)).toEqual(
        expect.objectContaining({ providerId: 'elevenlabs' }),
      );
      expect(await consent.check(scope, { askUser: false })).toEqual(
        expect.objectContaining({ providerId: 'elevenlabs' }),
      );
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('answers cancelled without a question when the setup changed after the yes', async () => {
      const { config, confirm, consent } = setup();
      await consent.check(scope);
      config.ttsProvider = 'elevenlabs';
      expect(await consent.check(scope, { askUser: false })).toBe('cancelled');
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('grants local speech-to-text without a question', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      expect(await consent.check(scope, { askUser: false })).toEqual(
        expect.objectContaining({ providerId: 'local' }),
      );
      expect(confirm).not.toHaveBeenCalled();
    });
  });

  describe('checkSpeech()', () => {
    it('asks nothing when text-to-speech is local', async () => {
      const { config, confirm, consent } = setup();
      config.ttsProvider = 'local';
      expect(await consent.checkSpeech(scope)).toEqual(
        expect.objectContaining({ providerId: 'local' }),
      );
      expect(confirm).not.toHaveBeenCalled();
    });

    it('asks for a cloud provider, once for the same setup', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      config.ttsProvider = 'elevenlabs';
      expect(await consent.checkSpeech(scope)).toEqual(
        expect.objectContaining({ providerId: 'elevenlabs' }),
      );
      expect(await consent.checkSpeech(scope)).toEqual(
        expect.objectContaining({ providerId: 'elevenlabs' }),
      );
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('reads the setup again, so a provider that changed is asked about', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      expect(await consent.checkSpeech(scope)).toEqual(
        expect.objectContaining({ providerId: 'local' }),
      );
      expect(confirm).not.toHaveBeenCalled();
      config.ttsProvider = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      expect(await consent.checkSpeech(scope)).toBe('declined');
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('asks again, and does not count a refusal, when another question replaces the open one', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      config.ttsProvider = 'elevenlabs';
      confirm.mockImplementationOnce(
        (options: { signal?: AbortSignal }) =>
          new Promise<boolean>((resolve) =>
            options.signal?.addEventListener('abort', () => resolve(false)),
          ),
      );
      const first = consent.checkSpeech(scope);
      await new Promise((resolve) => setTimeout(resolve, 0));
      // Another client changed the other direction: its question replaces the open one.
      config.sttProvider = 'elevenlabs';
      const second = consent.checkSpeech(scope);

      expect(await first).toEqual(
        expect.objectContaining({ providerId: 'elevenlabs' }),
      );
      expect(await second).toEqual(
        expect.objectContaining({ providerId: 'elevenlabs' }),
      );
      expect(confirm).toHaveBeenCalledTimes(2);
    });

    it('asks again when the other direction changed while the question was open', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      config.ttsProvider = 'elevenlabs';
      confirm.mockImplementationOnce(async () => {
        // The answer is Yes, but it was given for the old provider pair.
        config.sttProvider = 'elevenlabs';
        return true;
      });
      expect(await consent.checkSpeech(scope)).toEqual(
        expect.objectContaining({ providerId: 'elevenlabs' }),
      );
      expect(confirm).toHaveBeenCalledTimes(2);
      expect(confirm.mock.calls[1][0].message).toContain(
        'Your voice will be sent to ElevenLabs',
      );
    });

    it('asks nothing for a text that was dropped while the setup was read', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      config.ttsProvider = 'elevenlabs';
      expect(await consent.checkSpeech({ valid: () => false })).toBe(
        'cancelled',
      );
      expect(confirm).not.toHaveBeenCalled();
    });

    it('retries a transient read failure once and reports unknown when both reads fail', async () => {
      const { config, call, consent } = setup();
      call.mockRejectedValueOnce(new Error('offline'));
      expect(await consent.checkSpeech(scope)).toEqual(
        expect.objectContaining({ providerId: 'local' }),
      );
      expect(call).toHaveBeenCalledTimes(2);

      call.mockClear();
      call
        .mockResolvedValueOnce({
          success: false,
          data: { ok: false, config: { ...config } },
        })
        .mockResolvedValueOnce({
          success: false,
          data: { ok: false, config: { ...config } },
        });
      expect(await consent.checkSpeech(scope)).toBe('unknown');
      expect(call).toHaveBeenCalledTimes(2);
    });

    it('never retries a declined speech consent', async () => {
      const { config, call, confirm, consent } = setup();
      config.sttProvider = 'local';
      config.ttsProvider = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      expect(await consent.checkSpeech(scope)).toBe('declined');
      expect(call).toHaveBeenCalledTimes(1);
      expect(confirm).toHaveBeenCalledTimes(1);
    });
  });
  it('closes a shared question only after every waiting scope expires', async () => {
    const { confirm, consent } = setup();
    let firstValid = true;
    let secondValid = true;
    const first = { valid: () => firstValid };
    const second = { valid: () => secondValid };
    let close: (() => void) | undefined;
    confirm.mockImplementation(
      (options: { signal?: AbortSignal }) =>
        new Promise<boolean>((resolve) => {
          close = () => resolve(false);
          options.signal?.addEventListener('abort', close, { once: true });
        }),
    );
    const firstAnswer = consent.check(first);
    const secondAnswer = consent.check(second);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(confirm).toHaveBeenCalledTimes(1);
    firstValid = false;
    await new Promise((resolve) => setTimeout(resolve, 165));
    expect(close).toBeDefined();
    expect(confirm.mock.calls[0][0].signal.aborted).toBe(false);
    secondValid = false;
    await expect(Promise.all([firstAnswer, secondAnswer])).resolves.toEqual([
      'cancelled',
      'cancelled',
    ]);
    expect(confirm.mock.calls[0][0].signal.aborted).toBe(true);
  });

  it('returns a grant bound to the caller scope', async () => {
    const { config, consent, confirm } = setup();
    config.sttProvider = 'local';
    let current = true;
    const grant = await consent.check({ valid: () => current });
    expect(confirm).not.toHaveBeenCalled();
    if (typeof grant === 'string') throw new Error('expected a grant');
    expect(grant.valid()).toBe(true);
    current = false;
    expect(grant.valid()).toBe(false);
  });
});
