import {
  isCodexConnectionId,
  isGeminiConnectionId,
  isNativeApiKeySlot,
  isNativeApiProviderId,
  nativeApiKeySlotFor,
  nativeApiProviderIdForSlot,
} from './index';

describe('native connection ids', () => {
  it('shares the Gemini runtime family but only gives the API connection a slot', () => {
    expect(isGeminiConnectionId('antigravity-cli')).toBe(true);
    expect(isGeminiConnectionId('gemini-api')).toBe(true);
    expect(isNativeApiProviderId('gemini-api')).toBe(true);
    expect(nativeApiKeySlotFor('gemini-api')).toBe('antigravity');
    expect(isNativeApiKeySlot('antigravity')).toBe(true);
    expect(nativeApiProviderIdForSlot('antigravity')).toBe('gemini-api');
  });

  it('reserves the Codex key slot for the API connection', () => {
    expect(isCodexConnectionId('openai-codex')).toBe(true);
    expect(isCodexConnectionId('codex-api')).toBe(true);
    expect(isNativeApiProviderId('codex-api')).toBe(true);
    expect(nativeApiKeySlotFor('codex-api')).toBe('codex');
    expect(isNativeApiKeySlot('codex')).toBe(true);
    expect(nativeApiProviderIdForSlot('codex')).toBe('codex-api');
    expect(isNativeApiProviderId('codex')).toBe(false);
    expect(nativeApiKeySlotFor('codex')).toBeUndefined();
    for (const id of ['codex', 'antigravity-cli', 'gemini-api', 'codex-api ']) {
      expect(isCodexConnectionId(id)).toBe(false);
    }
    expect(isGeminiConnectionId('codex-api')).toBe(false);
    expect(isGeminiConnectionId('openai-codex')).toBe(false);
  });

  it.each(['antigravity-cli', 'openai-codex'])(
    'never gives the sign-in connection %s a saved key',
    (id) => {
      expect(isNativeApiProviderId(id)).toBe(false);
      expect(nativeApiKeySlotFor(id)).toBeUndefined();
    },
  );

  it('keeps storage slots and provider ids separate', () => {
    expect(isGeminiConnectionId('antigravity')).toBe(false);
    expect(isNativeApiProviderId('antigravity')).toBe(false);
    expect(nativeApiKeySlotFor('antigravity')).toBeUndefined();
    for (const id of ['gemini-api', 'antigravity-cli', 'openai-codex', 'codex-api']) {
      expect(isNativeApiKeySlot(id)).toBe(false);
      expect(nativeApiProviderIdForSlot(id)).toBeUndefined();
    }
  });

  it.each(['anthropic', 'anthropic-api', 'gemini-api ', '__proto__', null, {}])(
    'rejects unrelated or malformed input %p',
    (value) => {
      expect(isGeminiConnectionId(value)).toBe(false);
      expect(isCodexConnectionId(value)).toBe(false);
      expect(isNativeApiProviderId(value)).toBe(false);
      expect(isNativeApiKeySlot(value)).toBe(false);
    },
  );
});
