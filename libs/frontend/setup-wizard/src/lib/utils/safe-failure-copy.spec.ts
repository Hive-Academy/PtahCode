import { failureKind, safeFailureCopy } from './safe-failure-copy';

const FALLBACK = 'Something went wrong.';

describe('safeFailureCopy', () => {
  it.each([
    ['RPC timeout: wizard:recommend-skills', 'timeout'],
    ['EACCES: permission denied, open /etc/x', 'permission'],
    ['ENOSPC: no space left on device', 'disk-full'],
    ['2 file(s) failed to install', 'partial'],
    ['plan token expired', 'plan-expired'],
    ['getaddrinfo ENOTFOUND registry.example', 'offline'],
    ['ENOENT: no such file', 'not-found'],
    ['', 'unknown'],
  ])('classifies %p as %s', (raw, kind) => {
    expect(failureKind(raw)).toBe(kind);
  });

  it('never returns any part of a secret-bearing message', () => {
    const raw =
      'Bearer sk-live-SECRET123 rejected by https://internal.example/api?key=abc';
    const copy = safeFailureCopy(raw, FALLBACK);
    expect(copy).toBe(FALLBACK);
    for (const leak of ['sk-live', 'internal.example', 'key=abc', 'Bearer']) {
      expect(copy).not.toContain(leak);
    }
  });

  it('never returns markup from an HTML-looking message', () => {
    const copy = safeFailureCopy(
      '<img src=x onerror="alert(1)"><b>boom</b>',
      FALLBACK,
    );
    expect(copy).toBe(FALLBACK);
    expect(copy).not.toMatch(/[<>]/);
  });

  it('keeps the known kind but drops the path of a permission error', () => {
    const copy = safeFailureCopy(
      'EACCES: permission denied, open /home/me/.ssh/id_rsa',
      FALLBACK,
    );
    expect(copy).toContain('permission denied');
    expect(copy).not.toContain('.ssh');
  });

  it.each([
    [
      'not-signed-in',
      'openrouter',
      'Sign in to OpenRouter. Then retry guidance.',
    ],
    [
      'model-stale',
      'openrouter',
      'The saved model for OpenRouter is not available. Choose another model in Settings > Background models.',
    ],
    [
      'model-missing',
      'openrouter',
      'The Setup model for OpenRouter is not set. Choose a model in Settings > Background models.',
    ],
    [
      'model-missing',
      undefined,
      'The Setup model is not set. Choose a model in Settings > Background models.',
    ],
    [
      'provider-missing',
      undefined,
      'The Setup provider is not set. Choose a provider and model in Settings > Background models.',
    ],
    [
      'provider-unknown',
      'unknown-provider',
      'The Setup provider is not recognized. Choose a provider in Settings > Background models.',
    ],
    [
      'provider-unsupported',
      'openrouter',
      'The Setup provider is not supported. Choose another provider in Settings > Background models.',
    ],
    [
      'provider-unavailable',
      'openrouter',
      'OpenRouter is unavailable. Check the provider connection and retry.',
    ],
  ])('selects fixed Setup copy for %s', (reason, provider, expected) => {
    const copy = safeFailureCopy(
      `SETUP_MODEL_INVALID reason=${reason}${provider ? ` provider=${provider}` : ''}: raw provider failure Bearer SECRET`,
      FALLBACK,
    );

    expect(copy).toBe(expected);
    expect(copy).not.toMatch(/raw provider failure|Bearer|SECRET/);
  });

  it('selects fixed Setup remediation from the transport code without raw detail', () => {
    const copy = safeFailureCopy(
      'SETUP_MODEL_INVALID: Setup failed for /private/workspace with Bearer SECRET',
      FALLBACK,
    );
    expect(copy).toBe(
      'Setup model cannot run guidance. Update Background models and retry.',
    );
    expect(copy).not.toMatch(/private|SECRET/);
  });

  it.each([
    [
      'deferred-provider',
      'This provider is not available for background tasks yet. Choose another provider.',
    ],
    [
      'role-exception',
      'This provider cannot run this step. Choose another provider.',
    ],
    [
      'not-installed',
      'This provider’s command-line app is not installed. Install it and try again.',
    ],
    ['runtime-unavailable', 'This provider could not start. Try again.'],
    [
      'cooling-down',
      'This provider has reached a usage limit. Try again in 3 seconds.',
    ],
  ])(
    'selects safe copy for a wizard launch refusal with cause %s',
    (cause, expected) => {
      const duration = cause === 'cooling-down' ? '; retryAfterMs=2001' : '';
      const raw = `SETUP_MODEL_INVALID: Setup model cannot run guidance (${cause}; provider=private-provider${duration}). Private provider detail.`;
      expect(safeFailureCopy(raw, FALLBACK)).toBe(expected);
    },
  );

  it('uses the structured transport duration and falls back when it is absent', () => {
    expect(
      safeFailureCopy(
        'SETUP_MODEL_INVALID reason=cooling-down retryAfterMs=1: private detail',
        FALLBACK,
      ),
    ).toBe('This provider has reached a usage limit. Try again in 1 second.');
    expect(
      safeFailureCopy(
        'SETUP_MODEL_INVALID: Workspace model cannot run agent generation (cooling-down).',
        FALLBACK,
      ),
    ).toBe('This provider has reached a usage limit. Try again later.');
  });

  it('uses only an allowlisted display name for a transport provider', () => {
    expect(
      safeFailureCopy(
        'SETUP_MODEL_INVALID reason=not-signed-in provider=private-account-id',
        FALLBACK,
      ),
    ).toBe('Sign in to the configured provider. Then retry guidance.');
  });

  it('uses the fallback for null and undefined', () => {
    expect(safeFailureCopy(null, FALLBACK)).toBe(FALLBACK);
    expect(safeFailureCopy(undefined, FALLBACK)).toBe(FALLBACK);
  });
});
