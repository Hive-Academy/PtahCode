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
  it('asks again when the spoken replies also go to a cloud provider', async () => {
    const { config, confirm, consent } = setup();
    expect(await consent.check()).toEqual({ providerId: 'elevenlabs' });
    expect(await consent.check()).toEqual({ providerId: 'elevenlabs' });
    expect(confirm).toHaveBeenCalledTimes(1);

    config.ttsProvider = 'elevenlabs';
    confirm.mockResolvedValueOnce(false);
    expect(await consent.check()).toBe('declined');
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[1][0].message).toContain('is also sent to');
  });

  it('asks nothing for a clip when speech-to-text is local', async () => {
    const { config, confirm, consent } = setup();
    config.sttProvider = 'local';
    config.ttsProvider = 'elevenlabs';
    expect(await consent.check()).toEqual({ providerId: 'local' });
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
      expect(await consent.allows(cloudReplies)).toBe(false);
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
      expect(await consent.allows(cloudReplies)).toBe(false);
      expect(confirm).toHaveBeenCalledTimes(2);
    });

    it('asks once, then remembers the yes for the same setup', async () => {
      const { confirm, consent } = setup();
      expect(await consent.allows(cloudReplies)).toBe(true);
      expect(await consent.allows(cloudReplies)).toBe(true);
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('does not let that answer cover a setup that also sends the voice', async () => {
      const { confirm, consent } = setup();
      expect(await consent.allows(cloudReplies)).toBe(true);
      confirm.mockResolvedValueOnce(false);
      expect(
        await consent.allows({
          ...cloudReplies,
          stt: {
            ...cloudReplies.stt,
            providerId: 'elevenlabs',
            providerLabel: 'ElevenLabs',
          },
        }),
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
    expect(await Promise.all([consent.check(), consent.check()])).toEqual([
      { providerId: 'elevenlabs' },
      { providerId: 'elevenlabs' },
    ]);
    expect(confirm).toHaveBeenCalledTimes(1);
  });

  it('reports a setup that it cannot read', async () => {
    const { call, consent } = setup();
    call.mockRejectedValueOnce(new Error('offline'));
    expect(await consent.check()).toBe('unknown');
  });

  describe('checkSpeech()', () => {
    it('asks nothing when text-to-speech is local', async () => {
      const { config, confirm, consent } = setup();
      config.ttsProvider = 'local';
      expect(await consent.checkSpeech()).toEqual({ providerId: 'local' });
      expect(confirm).not.toHaveBeenCalled();
    });

    it('asks for a cloud provider, once for the same setup', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      config.ttsProvider = 'elevenlabs';
      expect(await consent.checkSpeech()).toEqual({
        providerId: 'elevenlabs',
      });
      expect(await consent.checkSpeech()).toEqual({
        providerId: 'elevenlabs',
      });
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('reads the setup again, so a provider that changed is asked about', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      expect(await consent.checkSpeech()).toEqual({ providerId: 'local' });
      expect(confirm).not.toHaveBeenCalled();
      config.ttsProvider = 'elevenlabs';
      confirm.mockResolvedValueOnce(false);
      expect(await consent.checkSpeech()).toBe('declined');
      expect(confirm).toHaveBeenCalledTimes(1);
    });

    it('asks nothing for a text that was dropped while the setup was read', async () => {
      const { config, confirm, consent } = setup();
      config.sttProvider = 'local';
      config.ttsProvider = 'elevenlabs';
      expect(await consent.checkSpeech(() => true)).toBe('declined');
      expect(confirm).not.toHaveBeenCalled();
    });

    it('reports a setup that it cannot read', async () => {
      const { call, consent } = setup();
      call.mockRejectedValueOnce(new Error('offline'));
      expect(await consent.checkSpeech()).toBe('unknown');
    });
  });
});
