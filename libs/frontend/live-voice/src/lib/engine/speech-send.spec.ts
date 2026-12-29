import { VOICE_PROVIDER_CHANGED } from '@ptah-extension/shared';
import { scopeAnd, sendSpeech, sendWithGrant } from './speech-send';

const request = {
  method: 'voice:transcribe',
  params: { audioBase64: 'YQ==', mimeType: 'audio/webm' },
} as const;

describe('speech dispatch', () => {
  it('checks the grant and calls the host before yielding', async () => {
    const events: string[] = [];
    const grant = {
      providerId: 'local' as const,
      valid: () => {
        events.push('valid');
        return true;
      },
    };
    const call = jest.fn().mockImplementation(() => {
      events.push('call');
      return Promise.resolve({ success: true });
    });
    const sent = sendWithGrant({ call }, request, grant, 100);
    expect(events).toEqual(['valid', 'call']);
    expect(call).toHaveBeenCalledWith(
      'voice:transcribe',
      { ...request.params, expectedProviderId: 'local' },
      { timeout: 100 },
    );
    await sent;
  });

  it('sends nothing when the grant expires', async () => {
    const call = jest.fn();
    await expect(
      sendWithGrant(
        { call },
        { method: 'voice:synthesize', params: { text: 'hello' } },
        { providerId: 'local', valid: () => false },
        10,
      ),
    ).resolves.toBeNull();
    expect(call).not.toHaveBeenCalled();
  });

  it('requests a new grant when the provider changes and caps attempts at three', async () => {
    const response = {
      success: true,
      data: { ok: false, code: VOICE_PROVIDER_CHANGED },
    };
    const call = jest.fn().mockResolvedValue(response);
    const ask = jest
      .fn()
      .mockResolvedValueOnce({ providerId: 'local', valid: () => true })
      .mockResolvedValue({ providerId: 'elevenlabs', valid: () => true });
    await expect(sendSpeech({ call }, request, ask, 10)).resolves.toEqual({
      kind: 'sent',
      result: response,
    });
    expect(ask).toHaveBeenCalledTimes(3);
    expect(
      call.mock.calls.map(([, params]) => params.expectedProviderId),
    ).toEqual(['local', 'elevenlabs', 'elevenlabs']);
  });
  it('intersects the caller scope with the extra condition', () => {
    let current = true;
    let retained = true;
    const scope = scopeAnd({ valid: () => current }, () => retained);
    expect(scope.valid()).toBe(true);
    retained = false;
    expect(scope.valid()).toBe(false);
    retained = true;
    current = false;
    expect(scope.valid()).toBe(false);
  });

  it('does not ask again after a provider-change refusal when the grant has expired', async () => {
    let current = true;
    const call = jest.fn().mockImplementation(async () => {
      current = false;
      return {
        success: true,
        data: { ok: false, code: VOICE_PROVIDER_CHANGED },
      };
    });
    const ask = jest.fn(async () => ({
      providerId: 'local' as const,
      valid: () => current,
    }));
    await expect(sendSpeech({ call }, request, ask, 10)).resolves.toEqual({
      kind: 'not-sent',
      reason: 'cancelled',
    });
    expect(call).toHaveBeenCalledTimes(1);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});
