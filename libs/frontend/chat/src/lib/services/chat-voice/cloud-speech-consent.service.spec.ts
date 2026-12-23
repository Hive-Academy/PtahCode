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
  const confirm = jest.fn(async (_options: { message: string }) => true);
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

  it('asks nothing for local speech-to-text', async () => {
    const { config, confirm, consent } = setup();
    config.sttProvider = 'local';
    expect(await consent.check()).toEqual({ providerId: 'local' });
    expect(confirm).not.toHaveBeenCalled();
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
});
