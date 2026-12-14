import 'reflect-metadata';
import type { ProviderSessionAuthStatusRows } from '../../chat/provider-session-host/provider-session-auth-status';
import {
  AuthStatusProbes,
  SHARED_FIRST_PROBE_MAX_AGE_MS,
  type AuthStatusProbesDeps,
} from './auth-status-probes';
import { AUTH_PROBE_TIMEOUT_MS } from './probe-timeout';

const grok: ProviderSessionAuthStatusRows = {
  grok: {
    installed: true,
    authenticated: true,
    signInHint: 'run `grok login`',
  },
};

function probes(probe?: jest.Mock) {
  const deps = {
    logger: { warn: jest.fn() },
    ...(probe ? { providerSessions: { probe } } : {}),
  } as unknown as AuthStatusProbesDeps;
  return new AuthStatusProbes(deps);
}

describe('AuthStatusProbes provider sessions', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('answers undefined when the host binds no probe', async () => {
    await expect(probes().probeProviderSessions()).resolves.toBeUndefined();
  });

  it('answers a timed-out probe with the last rows, never an empty set (M-6)', async () => {
    const probe = jest.fn(async () => grok);
    const subject = probes(probe);
    await expect(subject.probeProviderSessions()).resolves.toEqual(grok);

    probe.mockImplementationOnce(() => new Promise(() => undefined));
    const slow = subject.probeProviderSessions();
    await jest.advanceTimersByTimeAsync(AUTH_PROBE_TIMEOUT_MS);
    await expect(slow).resolves.toEqual(grok);
  });

  it('shares the slow first probe instead of starting a new one per caller', async () => {
    let finish!: (rows: ProviderSessionAuthStatusRows) => void;
    const probe = jest.fn(
      () =>
        new Promise<ProviderSessionAuthStatusRows>(
          (resolve) => (finish = resolve),
        ),
    );
    const subject = probes(probe);
    const a = subject.probeProviderSessions();
    await jest.advanceTimersByTimeAsync(AUTH_PROBE_TIMEOUT_MS);
    await expect(a).resolves.toBeUndefined();
    const b = subject.probeProviderSessions();
    expect(probe).toHaveBeenCalledTimes(1);
    finish(grok);
    await expect(b).resolves.toEqual(grok);
    // Once rows exist, each caller probes afresh.
    probe.mockImplementationOnce(async () => grok);
    await subject.probeProviderSessions();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('stops joining a hung first probe after the age limit, and after a forget', async () => {
    const probe = jest.fn(
      () => new Promise<ProviderSessionAuthStatusRows>(() => undefined),
    );
    const subject = probes(probe);
    void subject.probeProviderSessions();
    void subject.probeProviderSessions();
    expect(probe).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(SHARED_FIRST_PROBE_MAX_AGE_MS);
    void subject.probeProviderSessions();
    expect(probe).toHaveBeenCalledTimes(2);
    subject.forgetSharedProviderSessionProbe();
    void subject.probeProviderSessions();
    expect(probe).toHaveBeenCalledTimes(3);
  });

  it('omits the rows (unknown) when the first probe times out', async () => {
    const subject = probes(jest.fn(() => new Promise(() => undefined)));
    const slow = subject.probeProviderSessions();
    await jest.advanceTimersByTimeAsync(AUTH_PROBE_TIMEOUT_MS);
    await expect(slow).resolves.toBeUndefined();
  });

  it('refreshes the rows when a slow probe finishes after its timeout', async () => {
    let finish!: (rows: ProviderSessionAuthStatusRows) => void;
    const probe = jest.fn(
      () =>
        new Promise<ProviderSessionAuthStatusRows>(
          (resolve) => (finish = resolve),
        ),
    );
    const subject = probes(probe);
    const slow = subject.probeProviderSessions();
    await jest.advanceTimersByTimeAsync(AUTH_PROBE_TIMEOUT_MS);
    await expect(slow).resolves.toBeUndefined();
    finish(grok);
    await Promise.resolve();
    probe.mockImplementationOnce(() => new Promise(() => undefined));
    const next = subject.probeProviderSessions();
    await jest.advanceTimersByTimeAsync(AUTH_PROBE_TIMEOUT_MS);
    await expect(next).resolves.toEqual(grok);
  });
});

describe('AuthStatusProbes native API keys', () => {
  const agy: ProviderSessionAuthStatusRows = {
    antigravity: {
      installed: true,
      authenticated: false,
      signInHint: 'run `agy`',
    },
  };

  function native(status: jest.Mock, withProbe = true) {
    return new AuthStatusProbes({
      logger: { warn: jest.fn() },
      nativeApiKeys: { status },
      ...(withProbe ? { providerSessions: { probe: jest.fn() } } : {}),
    } as unknown as AuthStatusProbesDeps);
  }

  it('reports the saved state from the key store, keyed by connection id', async () => {
    const status = jest.fn(async () => ({
      status: 'saved',
      keyHint: '•••• 0000',
    }));
    await expect(native(status).probeNativeApiKeys(agy)).resolves.toEqual({
      'gemini-api': { status: 'saved', keyHint: '•••• 0000' },
      'codex-api': { status: 'saved', keyHint: '•••• 0000' },
    });
    expect(status).toHaveBeenCalledWith('gemini-api');
    expect(status).toHaveBeenCalledWith('codex-api');
  });

  it('keeps the key store answer while the rows are still unknown', async () => {
    const status = jest.fn(async () => ({ status: 'missing' }));
    await expect(native(status).probeNativeApiKeys(undefined)).resolves.toEqual(
      {
        'gemini-api': { status: 'missing' },
        'codex-api': { status: 'missing' },
      },
    );
  });

  it('disables Gemini (API) without a provider-session probe or without an antigravity row', async () => {
    const status = jest.fn(async () => ({ status: 'saved' }));
    await expect(
      native(status, false).probeNativeApiKeys(agy),
    ).resolves.toEqual({
      'gemini-api': { status: 'disabled' },
      'codex-api': { status: 'saved' },
    });
    await expect(native(status).probeNativeApiKeys(grok)).resolves.toEqual({
      'gemini-api': { status: 'disabled' },
      'codex-api': { status: 'saved' },
    });
    expect(status).not.toHaveBeenCalledWith('gemini-api');
    expect(status).toHaveBeenCalledWith('codex-api');
  });

  it('is disabled without key access', async () => {
    const subject = new AuthStatusProbes({
      logger: { warn: jest.fn() },
      providerSessions: { probe: jest.fn() },
    } as unknown as AuthStatusProbesDeps);
    await expect(subject.probeNativeApiKeys(agy)).resolves.toEqual({
      'gemini-api': { status: 'disabled' },
      'codex-api': { status: 'disabled' },
    });
  });
});
