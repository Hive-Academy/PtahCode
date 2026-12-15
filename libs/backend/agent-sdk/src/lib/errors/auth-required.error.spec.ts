import { providerSessionNativeRuntimeRequiredMessage } from '@ptah-extension/shared';
import {
  assertSdkAuthProvider,
  AuthRequiredError,
  CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
  isCodexNativeRuntimeRefusal,
  isNativeRuntimeRefusal,
} from './auth-required.error';

/** Named like the auth-providers class. agent-sdk must not import that library. */
class ProviderAuthError extends Error {
  readonly providerId: string;

  constructor(providerId: string, message: string) {
    super(message);
    this.name = 'ProviderAuthError';
    this.providerId = providerId;
  }
}

describe('AuthRequiredError', () => {
  it('defaults to a credential error', () => {
    expect(new AuthRequiredError('Sign in')).toMatchObject({ kind: 'credential' });
  });

  it('preserves an explicit provider mismatch', () => {
    const details = { providerId: 'anthropic', kind: 'provider-mismatch' } as const;
    const error = new AuthRequiredError('Provider changed', details);
    expect(error).toMatchObject({ kind: 'provider-mismatch' });
  });
});

describe('assertSdkAuthProvider', () => {
  it.each(['openai-codex', 'codex-api'])('refuses %s before SDK construction', (providerId) => {
    const createSdk = jest.fn();
    let error: unknown;
    try {
      assertSdkAuthProvider(providerId);
      createSdk();
    } catch (caught) {
      error = caught;
    }
    expect(createSdk).not.toHaveBeenCalled();
    expect(error).toMatchObject({ providerId, message: CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE });
    expect(isCodexNativeRuntimeRefusal(error)).toBe(true);
    expect(isNativeRuntimeRefusal(error)).toBe(true);
    expect(isCodexNativeRuntimeRefusal(new AuthRequiredError('other', { providerId }))).toBe(false);
  });

  it('refuses Gemini API with the provider-session message', () => {
    expect(() => assertSdkAuthProvider('gemini-api')).toThrow(
      providerSessionNativeRuntimeRequiredMessage('gemini-api'),
    );
  });
});

describe('isCodexNativeRuntimeRefusal', () => {
  it('holds the exact native-runtime refusal text', () => {
    expect(CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE).toBe(
      'Codex chat requires a host with the native Codex runtime.',
    );
  });

  it('is true for a codexNativeRuntimeRequired()-shaped AuthRequiredError', () => {
    const refusal = new AuthRequiredError(
      CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
      { providerId: 'openai-codex', recoveryHint: 'Use the desktop host.' },
    );

    expect(isCodexNativeRuntimeRefusal(refusal)).toBe(true);
    if (isCodexNativeRuntimeRefusal(refusal)) {
      expect(refusal.providerId).toBe('openai-codex');
    }
  });

  it('is false for Codex id with another message', () => {
    const notReady = new AuthRequiredError(
      'OpenAI Codex is not signed in.',
      { providerId: 'openai-codex' },
    );

    expect(isCodexNativeRuntimeRefusal(notReady)).toBe(false);
  });

  it('is false for another provider id with the refusal message', () => {
    const other = new AuthRequiredError(CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE, {
      providerId: 'anthropic',
    });

    expect(isCodexNativeRuntimeRefusal(other)).toBe(false);
  });

  it('is false for a plain Error with the refusal message', () => {
    expect(
      isCodexNativeRuntimeRefusal(
        new Error(CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE),
      ),
    ).toBe(false);
  });

  it('is false for a ProviderAuthError-named error', () => {
    const named = new ProviderAuthError(
      'openai-codex',
      CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
    );

    expect(named.name).toBe('ProviderAuthError');
    expect(isCodexNativeRuntimeRefusal(named)).toBe(false);
  });
});
