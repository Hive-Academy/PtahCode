/**
 * ConnectionChecker — explicit check of a saved connection (TASK_2026_555 Batch 28c, Task 28c.2).
 */

import 'reflect-metadata';

import type { IAuthSecretsService, Logger } from '@ptah-extension/vscode-core';
import { createMockAuthSecretsService } from '@ptah-extension/vscode-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  clearCustomProviderEntries,
  setCustomProviderEntries,
} from '@ptah-extension/shared';
import type {
  AuthVerifyDraftConnectionParams,
  AuthVerifyDraftConnectionResult,
  ProviderAmbientClaudeStatus,
} from '@ptah-extension/shared';
import { DraftVerificationService } from '@ptah-extension/auth-providers';
import type { InternalQueryService } from '@ptah-extension/agent-sdk';

import { ConnectionCheckRecorder } from '../utils/connection-check-recorder';
import {
  probeCustomProvider,
  type CustomProviderProbeResult,
} from '../utils/custom-provider-probe';
import {
  ConnectionChecker,
  connectionCheckKind,
  customProbeCheckRecord,
} from './connection-check';

jest.mock('../utils/custom-provider-probe', () => ({
  ...jest.requireActual('../utils/custom-provider-probe'),
  probeCustomProvider: jest.fn(),
}));
const probeMock = probeCustomProvider as jest.MockedFunction<
  typeof probeCustomProvider
>;

const GATEWAY = {
  id: 'my-gateway',
  name: 'My Gateway',
  baseUrl: 'https://gateway.example.com',
  lane: 'anthropic',
  authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
  keyPrefix: '',
  helpUrl: '',
  createdAt: '2026-08-12T00:00:00.000Z',
};

const KEY = 'SENTINEL_TEST_CREDENTIAL_ONLY';

function draftResult(
  fields: Partial<AuthVerifyDraftConnectionResult>,
): AuthVerifyDraftConnectionResult {
  return {
    probeId: 'p',
    outcome: 'verified',
    reason: null,
    detail: null,
    latencyMs: 92,
    modelUsed: 'kimi-k2',
    checkedAt: '2026-10-01T00:00:00.000Z',
    ...fields,
  };
}

function makeChecker(
  overrides: {
    verify?: jest.Mock;
    codex?: { authenticated: boolean; stale: boolean; unavailable?: true };
    claudeStatus?: ProviderAmbientClaudeStatus;
    providerSessionAuth?: { probe: jest.Mock };
    nativeApiKeyAccess?: { status: jest.Mock; revision: jest.Mock };
  } = {},
) {
  const recorder = new ConnectionCheckRecorder();
  const logger = createMockLogger();
  const verify = overrides.verify ?? jest.fn(async () => draftResult({}));
  const codexAuth = {
    getTokenStatus: jest.fn(
      async () => overrides.codex ?? { authenticated: true, stale: false },
    ),
    clearCache: jest.fn(),
  };
  const ambientLogin = {
    read: jest.fn(async (): Promise<ProviderAmbientClaudeStatus> =>
      overrides.claudeStatus ?? { state: 'connected', checkedAt: null }),
  };
  const readProviderKey = jest.fn(async () => KEY);
  const checker = new ConnectionChecker({
    recorder,
    nativeApiKeyAccess: overrides.nativeApiKeyAccess,
    draftVerification: { verify } as never,
    codexAuth: codexAuth as never,
    ambientLogin,
    readProviderKey,
    ...(overrides.providerSessionAuth
      ? { providerSessionAuth: overrides.providerSessionAuth }
      : {}),
    logger: logger as unknown as Logger,
  });
  return {
    checker,
    recorder,
    readProviderKey,
    logger,
    verify,
    codexAuth,
    ambientLogin,
  };
}

afterEach(() => clearCustomProviderEntries());

describe('connectionCheckKind', () => {
  it.each([
    ['anthropic', 'apiKey'],
    ['z-ai', 'apiKey'],
    ['openrouter', 'apiKey'],
    ['openai-codex', 'codex'],
    ['claude-cli', 'claude-cli'],
    ['antigravity-cli', 'provider-session'],
    ['gemini-api', 'provider-session'],
    ['ollama', null],
    ['lm-studio', null],
    ['ollama-cloud', null],
    ['no-such-provider', undefined],
  ])('%s → %s', (id, kind) => {
    expect(connectionCheckKind(id)).toBe(kind);
  });

  it('a saved custom entry is checked as custom', () => {
    setCustomProviderEntries([
      {
        id: 'my-gateway',
        name: 'My Gateway',
        baseUrl: 'https://gateway.example.com',
        lane: 'anthropic',
        authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
        keyPrefix: '',
        helpUrl: '',
        createdAt: '2026-08-12T00:00:00.000Z',
      },
    ] as never);
    expect(connectionCheckKind('my-gateway')).toBe('custom');
  });
});

describe('ConnectionChecker — key-carrying connections', () => {
  it('runs the stored-key probe against the saved endpoint and records status, latency and time', async () => {
    const { checker, recorder, verify } = makeChecker();

    const result = await checker.check('requesty', 'apiKey');

    const params = verify.mock.calls[0][0] as AuthVerifyDraftConnectionParams;
    expect(params).toEqual({
      probeId: expect.stringMatching(/^connection-check:requesty:\d+$/),
      providerId: 'requesty',
      authMode: 'apiKey',
      credential: { kind: 'stored' },
    });
    // No base URL and no model: bound to the saved endpoint, default (smallest existing) probe.
    expect(params).not.toHaveProperty('baseUrl');
    expect(params).not.toHaveProperty('model');
    expect(result).toEqual({
      status: 'verified',
      reason: null,
      latencyMs: 92,
      checkedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    });
    expect(recorder.get('requesty')).toBe(result);
  });

  it('custom entries run the same probe as provider:testCustomEntry, never the draft probe (M-1)', async () => {
    setCustomProviderEntries([GATEWAY] as never);
    probeMock.mockResolvedValueOnce({
      ok: true,
      message: 'ok',
      latencyMs: 91.6,
    });
    const { checker, verify, readProviderKey, recorder } = makeChecker();

    const result = await checker.check('my-gateway', 'custom');

    expect(verify).not.toHaveBeenCalled();
    expect(readProviderKey).toHaveBeenCalledWith('my-gateway');
    expect(probeMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'my-gateway' }),
      KEY,
    );
    expect(result).toMatchObject({
      status: 'verified',
      reason: null,
      latencyMs: 92,
    });
    expect(recorder.get('my-gateway')).toBe(result);
  });

  it('a gateway without tool support fails auth:checkConnection the same way it fails provider:testCustomEntry (M-1)', async () => {
    setCustomProviderEntries([GATEWAY] as never);
    const toolless: CustomProviderProbeResult = {
      ok: false,
      message: 'no tools',
      failure: 'no-tool-support',
      latencyMs: 300,
    };
    probeMock.mockResolvedValueOnce(toolless);
    const { checker } = makeChecker();

    const viaCheck = await checker.check('my-gateway', 'custom');

    const { checkedAt: _a, ...check } = viaCheck;
    const { checkedAt: _b, ...test } = customProbeCheckRecord(toolless);
    expect(check).toEqual(test);
    expect(check).toEqual({
      status: 'failed',
      reason: 'unclassified',
      latencyMs: null,
    });
  });

  it('a custom-entry probe that throws records failed/unclassified', async () => {
    setCustomProviderEntries([GATEWAY] as never);
    probeMock.mockRejectedValueOnce(new Error('socket hang up ' + KEY));
    const { checker } = makeChecker();
    expect(await checker.check('my-gateway', 'custom')).toMatchObject({
      status: 'failed',
      reason: 'unclassified',
      latencyMs: null,
    });
  });
  it('a failed probe records its reason with latencyMs: null and drops the probe detail', async () => {
    const verify = jest.fn(async () =>
      draftResult({
        outcome: 'failed',
        reason: 'credential-rejected',
        detail: `HTTP 401 for key ${KEY}`,
        latencyMs: 812,
      }),
    );
    const { checker } = makeChecker({ verify });

    const result = await checker.check('requesty', 'apiKey');

    expect(result).toEqual({
      status: 'failed',
      reason: 'credential-rejected',
      latencyMs: null,
      checkedAt: expect.any(String),
    });
    // checkedAt is a live ISO timestamp whose digits can contain "401".
    const persisted = JSON.stringify({ ...result, checkedAt: undefined });
    expect(persisted).not.toContain('401');
    expect(persisted).not.toContain(KEY.slice(0, 5));
  });

  it('a timed-out or cancelled probe records failed with latencyMs: null', async () => {
    const timeout = makeChecker({
      verify: jest.fn(async () =>
        draftResult({ outcome: 'failed', reason: 'timeout', latencyMs: 15000 }),
      ),
    });
    expect(await timeout.checker.check('requesty', 'apiKey')).toMatchObject({
      status: 'failed',
      reason: 'timeout',
      latencyMs: null,
    });
    const cancelled = makeChecker({
      verify: jest.fn(async () =>
        draftResult({
          outcome: 'cancelled',
          reason: 'cancelled',
          latencyMs: null,
        }),
      ),
    });
    expect(await cancelled.checker.check('requesty', 'apiKey')).toMatchObject({
      status: 'failed',
      reason: 'cancelled',
      latencyMs: null,
    });
  });

  it('a probe that throws records failed/unclassified, never rejects, and logs no error text', async () => {
    const verify = jest.fn(async () => {
      throw new Error(`SDK exploded with ${KEY}`);
    });
    const { checker, recorder, logger } = makeChecker({ verify });

    await expect(checker.check('requesty', 'apiKey')).resolves.toEqual({
      status: 'failed',
      reason: 'unclassified',
      latencyMs: null,
      checkedAt: expect.any(String),
    });
    expect(recorder.get('requesty')?.reason).toBe('unclassified');
    const logs = JSON.stringify([
      logger.warn.mock.calls,
      logger.info.mock.calls,
      logger.error.mock.calls,
    ]);
    expect(logs).not.toContain('exploded');
    expect(logs).not.toContain(KEY.slice(0, 5));
  });

  it('concurrent checks of one connection JOIN the one in flight: one provider request, one result', async () => {
    let release!: () => void;
    const verify = jest.fn(
      () =>
        new Promise<AuthVerifyDraftConnectionResult>((resolve) => {
          release = () => resolve(draftResult({ latencyMs: 120 }));
        }),
    );
    const { checker } = makeChecker({ verify });

    const first = checker.check('requesty', 'apiKey');
    const second = checker.check('requesty', 'apiKey');
    release();
    const [a, b] = await Promise.all([first, second]);

    expect(verify).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);

    // Once settled, the next check is a new request.
    const third = checker.check('requesty', 'apiKey');
    release();
    await third;
    expect(verify).toHaveBeenCalledTimes(2);
  });

  it('a check started after the key was replaced does not join the old check and records its own result (final review M-1)', async () => {
    const releases: Array<() => void> = [];
    const verify = jest.fn(
      () =>
        new Promise<AuthVerifyDraftConnectionResult>((resolve) => {
          const latencyMs = 100 + releases.length;
          releases.push(() => resolve(draftResult({ latencyMs })));
        }),
    );
    const { checker, recorder } = makeChecker({ verify });

    const oldKeyCheck = checker.check('requesty', 'apiKey');
    recorder.clear('requesty'); // the key was replaced while the check ran
    const newKeyCheck = checker.check('requesty', 'apiKey');

    expect(verify).toHaveBeenCalledTimes(2);
    expect(newKeyCheck).not.toBe(oldKeyCheck);

    releases[1]();
    const fresh = await newKeyCheck;
    releases[0]();
    await oldKeyCheck;

    expect(fresh.latencyMs).toBe(101);
    // The old-key result finished last but is not recorded.
    expect(recorder.get('requesty')).toBe(fresh);

    // A caller that arrives while the new check runs still joins it.
    const joined = [checker.check('requesty', 'apiKey')];
    joined.push(checker.check('requesty', 'apiKey'));
    expect(joined[0]).toBe(joined[1]);
    releases[2]();
    await Promise.all(joined);
    expect(verify).toHaveBeenCalledTimes(3);
  });

  it('a check started after the key was deleted records a fresh result, not the pre-delete verdict', async () => {
    let releaseOld!: () => void;
    const verify = jest
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<AuthVerifyDraftConnectionResult>((resolve) => {
            releaseOld = () => resolve(draftResult({}));
          }),
      )
      .mockImplementationOnce(async () =>
        draftResult({
          outcome: 'failed',
          reason: 'no-stored-credential',
          latencyMs: null,
        }),
      );
    const { checker, recorder } = makeChecker({ verify });

    const before = checker.check('requesty', 'apiKey');
    recorder.clear('requesty');
    const after = await checker.check('requesty', 'apiKey');
    releaseOld();
    await before;

    expect(after).toMatchObject({
      status: 'failed',
      reason: 'no-stored-credential',
    });
    expect(recorder.get('requesty')).toBe(after);
  });

  it('different connections are checked independently', async () => {
    const { checker, verify } = makeChecker();
    await Promise.all([
      checker.check('requesty', 'apiKey'),
      checker.check('z-ai', 'apiKey'),
    ]);
    expect(verify).toHaveBeenCalledTimes(2);
  });
});

describe('ConnectionChecker — no stored key (real DraftVerificationService)', () => {
  it('answers no-stored-credential without making a provider request', async () => {
    const execute = jest.fn();
    const buildDraftOverride = jest.fn();
    const draftVerification = new DraftVerificationService(
      createMockLogger() as unknown as Logger,
      { getLiveDerivedTiers: jest.fn(() => ({})) } as never,
      {
        getSavedBaseUrl: jest.fn(() => 'https://router.requesty.ai'),
        buildDraftOverride,
      } as never,
      { execute } as unknown as InternalQueryService,
      createMockAuthSecretsService() as unknown as IAuthSecretsService,
    );
    const recorder = new ConnectionCheckRecorder();
    const checker = new ConnectionChecker({
      recorder,
      draftVerification,
      codexAuth: { getTokenStatus: jest.fn(), clearCache: jest.fn() } as never,
      readProviderKey: jest.fn(),
      logger: createMockLogger() as unknown as Logger,
    });

    const result = await checker.check('requesty', 'apiKey');

    expect(result).toMatchObject({
      status: 'failed',
      reason: 'no-stored-credential',
      latencyMs: null,
    });
    expect(buildDraftOverride).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('ConnectionChecker — sign-in and CLI connections (no request, latencyMs: null)', () => {
  it.each([true, false])('reports Copilot authentication deferred = %s', async (deferred) => {
    const probe = jest.fn(async () => ({
      copilot: {
        installed: true,
        authenticated: false,
        ...(deferred && { authenticationCheckedOnOpen: true }),
      },
    }));
    const { checker, verify } = makeChecker({ providerSessionAuth: { probe } });
    expect(await checker.check('copilot-cli', 'provider-session')).toMatchObject({
      status: 'failed',
      reason: deferred ? 'authentication-deferred' : 'signed-out',
      latencyMs: null,
    });
    expect(probe).toHaveBeenCalledWith({ refreshProfile: 'copilot' });
    expect(verify).not.toHaveBeenCalled();
  });

  it('Codex: reports App Server failure as unclassified', async () => {
    const { checker } = makeChecker({
      codex: { authenticated: false, stale: false, unavailable: true },
    });
    await expect(checker.check('openai-codex', 'codex')).resolves.toMatchObject({
      status: 'failed',
      reason: 'unclassified',
    });
  });

  it('Codex: refreshes the account snapshot for an explicit check', async () => {
    const ok = makeChecker();
    expect(await ok.checker.check('openai-codex', 'codex')).toMatchObject({
      status: 'verified',
      latencyMs: null,
    });
    expect(ok.codexAuth.clearCache).toHaveBeenCalledTimes(1);
    expect(
      await makeChecker({
        codex: { authenticated: true, stale: true },
      }).checker.check('openai-codex', 'codex'),
    ).toMatchObject({
      status: 'failed',
      reason: 'signed-out',
      latencyMs: null,
    });
  });

  it.each([
    [{ state: 'connected' }, 'verified', null],
    [{ state: 'signed-out' }, 'failed', 'signed-out'],
    [{ state: 'unknown', reason: 'cli-missing' }, 'failed', 'not-installed'],
    [{ state: 'unknown', reason: 'unreadable' }, 'failed', 'unclassified'],
    [{ state: 'unknown', reason: 'timeout' }, 'failed', 'timeout'],
  ] as const)('Claude CLI status %j records %s (%s)', async (status, verdict, reason) => {
    const { checker, ambientLogin } = makeChecker({
      claudeStatus: { ...status, checkedAt: null },
    });
    expect(await checker.check('claude-cli', 'claude-cli')).toMatchObject({
      status: verdict,
      reason,
      latencyMs: null,
    });
    expect(ambientLogin.read).toHaveBeenCalledWith({ refresh: true });
  });

  it('never calls the provider probe for these connections', async () => {
    const { checker, verify } = makeChecker();
    await checker.check('openai-codex', 'codex');
    await checker.check('claude-cli', 'claude-cli');
    expect(verify).not.toHaveBeenCalled();
  });
});

describe('customProbeCheckRecord', () => {
  it('a successful round trip keeps its whole-ms latency', () => {
    expect(
      customProbeCheckRecord({ ok: true, message: 'ok', latencyMs: 91.6 }),
    ).toMatchObject({
      status: 'verified',
      reason: null,
      latencyMs: 92,
    });
  });

  it.each<[CustomProviderProbeResult['failure'], string]>([
    ['timeout', 'timeout'],
    ['dns', 'unreachable'],
    ['unreachable', 'unreachable'],
    ['tls', 'unreachable'],
    ['unauthorized', 'credential-rejected'],
    ['not-found', 'model-unavailable'],
    ['no-model', 'model-unavailable'],
    ['server-error', 'unclassified'],
    ['no-tool-support', 'unclassified'],
    ['unknown', 'unclassified'],
  ])('failure %s → %s with latencyMs: null', (failure, reason) => {
    expect(
      customProbeCheckRecord({
        ok: false,
        message: 'x',
        failure,
        latencyMs: 40,
      }),
    ).toMatchObject({ status: 'failed', reason, latencyMs: null });
  });
});

describe('ConnectionChecker — provider-session connections', () => {
  const row = (installed: boolean, authenticated: boolean) => ({
    probe: jest.fn(async () => ({
      antigravity: { installed, authenticated, signInHint: 'run `agy`' },
    })),
  });

  it.each([
    ['missing', 'no-stored-credential'],
    ['saved', 'authentication-deferred'],
    ['disabled', 'unclassified'],
    ['unreadable', 'unclassified'],
  ])('keeps CLI sign-in independent of a %s Gemini key', async (status, reason) => {
    const access = { status: jest.fn().mockResolvedValue({ status }), revision: jest.fn(() => 1) };
    const { checker, recorder, verify, readProviderKey } = makeChecker({
      providerSessionAuth: row(true, true),
      nativeApiKeyAccess: access,
    });
    await checker.check('antigravity-cli', 'provider-session');
    await checker.check('openai-codex', 'codex');
    expect(access.status).not.toHaveBeenCalled();
    expect(access.revision).not.toHaveBeenCalled();
    const result = await checker.check('gemini-api', 'provider-session');
    expect(result).toMatchObject({ status: 'failed', reason, latencyMs: null });
    expect(access.status).toHaveBeenCalledWith('gemini-api');
    expect(recorder.get('antigravity-cli')?.status).toBe('verified');
    expect(recorder.get('gemini-api')).toBe(result);
    expect(verify).not.toHaveBeenCalled();
    expect(readProviderKey).not.toHaveBeenCalled();
  });

  it('requires agy installation even with a saved Gemini key', async () => {
    const { checker } = makeChecker({
      providerSessionAuth: row(false, false),
      nativeApiKeyAccess: { status: jest.fn().mockResolvedValue({ status: 'saved' }), revision: jest.fn(() => 1) },
    });
    await expect(checker.check('gemini-api', 'provider-session'))
      .resolves.toMatchObject({ reason: 'not-installed' });
  });

  it('discards a late check after replacement and preserves native rejection on retry', async () => {
    let revision = 1;
    let release!: () => void;
    const first = new Promise<void>((resolve) => { release = resolve; });
    const auth = row(true, false);
    auth.probe.mockImplementationOnce(async () => {
      await first;
      return { antigravity: { installed: true, authenticated: true, signInHint: '' } };
    });
    const { checker, recorder } = makeChecker({
      providerSessionAuth: auth,
      nativeApiKeyAccess: { status: jest.fn().mockResolvedValue({ status: 'saved' }), revision: jest.fn(() => revision) },
    });
    const check = () => checker.check('gemini-api', 'provider-session');
    const stale = check();
    expect(check()).toBe(stale);
    revision++;
    const fresh = check();
    expect(fresh).not.toBe(stale);
    const rejected = { ...(await fresh), reason: 'credential-rejected' as const };
    recorder.complete(recorder.begin('gemini-api'), rejected);
    release();
    expect(await stale).toBe(rejected);
    expect(await check()).toBe(rejected);
    expect(recorder.get('gemini-api')).toBe(rejected);
    recorder.clear('gemini-api');
    expect((await check()).reason).toBe('authentication-deferred');
  });

  it('does not publish a result when the key changes during the status read', async () => {
    let revision = 0;
    const { checker, recorder } = makeChecker({
      providerSessionAuth: row(true, false),
      nativeApiKeyAccess: {
        revision: jest.fn(() => revision),
        status: jest.fn(async () => {
          revision++;
          return { status: 'saved' };
        }),
      },
    });
    await expect(checker.check('gemini-api', 'provider-session'))
      .resolves.toMatchObject({ reason: 'cancelled' });
    expect(recorder.get('gemini-api')).toBeUndefined();
  });

  it('keeps native status failures out of logs and results', async () => {
    const failure = Object.assign(new Error(KEY), { name: KEY });
    const { checker, logger } = makeChecker({
      providerSessionAuth: row(true, true),
      nativeApiKeyAccess: { status: jest.fn().mockRejectedValue(failure), revision: jest.fn(() => 1) },
    });
    const result = await checker.check('gemini-api', 'provider-session');
    expect(result.reason).toBe('unclassified');
    expect(JSON.stringify([result, logger.warn.mock.calls, logger.info.mock.calls])).not.toContain(KEY);
  });

  it('verifies a signed-in Antigravity from the auth row, with no request', async () => {
    const auth = row(true, true);
    const { checker, verify } = makeChecker({ providerSessionAuth: auth });
    await expect(
      checker.check('antigravity-cli', 'provider-session'),
    ).resolves.toMatchObject({ status: 'verified', reason: null, latencyMs: null });
    expect(auth.probe).toHaveBeenCalledTimes(1);
    expect(verify).not.toHaveBeenCalled();
  });

  it('reports deferred authentication for a ready ACP CLI', async () => {
    const { checker, verify } = makeChecker({
      providerSessionAuth: { probe: jest.fn(async () => ({
        antigravity: {
          installed: true, authenticated: false, authenticationCheckedOnOpen: true as const, signInHint: 'run agy',
        },
      })) },
    });
    await expect(checker.check('antigravity-cli', 'provider-session'))
      .resolves.toMatchObject({ status: 'failed', reason: 'authentication-deferred' });
    expect(verify).not.toHaveBeenCalled();
  });

  it('reports signed-out for an installed CLI without a sign-in', async () => {
    const { checker } = makeChecker({ providerSessionAuth: row(true, false) });
    await expect(
      checker.check('antigravity-cli', 'provider-session'),
    ).resolves.toMatchObject({ status: 'failed', reason: 'signed-out' });
  });

  it('reports not-installed when the CLI is missing or the host binds no probe', async () => {
    const missing = makeChecker({ providerSessionAuth: row(false, false) });
    await expect(
      missing.checker.check('antigravity-cli', 'provider-session'),
    ).resolves.toMatchObject({ status: 'failed', reason: 'not-installed' });
    const unbound = makeChecker();
    await expect(
      unbound.checker.check('antigravity-cli', 'provider-session'),
    ).resolves.toMatchObject({ status: 'failed', reason: 'not-installed' });
  });
});
