/**
 * AuthRpcHandlers — auth:checkConnection and route `lastCheck`
 * (TASK_2026_555 Batch 28c, Task 28c.2).
 *
 *   - Params are validated with zod at the boundary; bad or unknown ids and
 *     connections without a check get fixed RpcUserError text.
 *   - A check is recorded and read back on `auth:getEffectiveRoute`
 *     `providers[].lastCheck`; the route itself never records.
 *   - `auth:verifyDraftConnection` never writes a saved connection's record.
 *   - The serialised result carries no key and no probe detail text.
 */

import 'reflect-metadata';
import {
  assertCodexApiExecutableSupported,
  selectCodexExecutable,
} from '@ptah-extension/codex-runtime';

jest.mock('@ptah-extension/codex-runtime', () => ({
  ...jest.requireActual('@ptah-extension/codex-runtime'),
  selectCodexExecutable: jest.fn(),
  assertCodexApiExecutableSupported: jest.fn(),
}));

import type {
  ConfigManager,
  IAuthSecretsService,
  Logger,
  RpcHandler,
  SentryService,
} from '@ptah-extension/vscode-core';
import {
  createMockAuthSecretsService,
  createMockConfigManager,
  createMockRpcHandler,
  createMockSentryService,
  type MockRpcHandler,
} from '@ptah-extension/vscode-core/testing';
import type { IPlatformCommands } from '@ptah-extension/platform-core';
import { createMockPlatformCommands } from '@ptah-extension/platform-core/testing';
import type {
  ClaudeCliDetector,
  SdkAgentAdapter,
} from '@ptah-extension/agent-sdk';
import type {
  DraftVerificationService,
  ICodexAuthService,
  ProviderModelsService,
} from '@ptah-extension/auth-providers';
import {
  ActiveProviderResolver,
  NativeApiKeyAccess,
} from '@ptah-extension/auth-providers';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';
import type {
  AuthGetEffectiveRouteResult,
  AuthVerifyDraftConnectionResult,
  ConnectionCheckRecord,
  CodexHomeSnapshot,
  ProviderAmbientClaudeStatus,
} from '@ptah-extension/shared';

import { ConnectionCheckRecorder } from '../utils/connection-check-recorder';
import { AuthRpcHandlers } from './auth-rpc.handlers';
import type { ProviderSessionAuthStatusProbe } from '../chat/provider-session-host/provider-session-auth-status';

const KEY = 'FAKE0KEY1QQQ2WWW3ZZZ4XXX';

interface Harness {
  rpcHandler: MockRpcHandler;
  verify: jest.Mock;
  recorder: ConnectionCheckRecorder;
  keys: NativeApiKeyAccess;
}

function makeHarness(
  verified: Partial<AuthVerifyDraftConnectionResult> = {},
  providerSessionAuth?: ProviderSessionAuthStatusProbe,
  readClaudeStatus?: (options?: {
    readonly refresh?: boolean;
  }) => Promise<ProviderAmbientClaudeStatus>,
  snapshot?: (home: string) => Promise<CodexHomeSnapshot>,
  codexToken: { authenticated: boolean; stale: boolean } = {
    authenticated: true,
    stale: false,
  },
): Harness {
  const rpcHandler = createMockRpcHandler();
  const store = new Map<string, unknown>([['authMethod', 'apiKey']]);
  const read = jest.fn((key: string) => store.get(key));
  const scopeResolver = {
    read,
    isStored: jest.fn((key: string) => read(key) !== undefined),
    hasOverride: jest.fn(() => false),
    write: jest.fn(async () => undefined),
    clearOverride: jest.fn(async () => undefined),
    clearMoreSpecific: jest.fn(async () => undefined),
    effectiveKey: jest.fn((key: string) => key),
    getActivePath: jest.fn(() => undefined),
  };
  const verify = jest.fn(
    async (): Promise<AuthVerifyDraftConnectionResult> => ({
      probeId: 'p',
      outcome: 'verified',
      reason: null,
      detail: `used key ${KEY}`,
      latencyMs: 92,
      modelUsed: 'kimi-k2',
      checkedAt: '2026-10-01T00:00:00.000Z',
      ...verified,
    }),
  );
  const recorder = new ConnectionCheckRecorder();
  const authSecrets = createMockAuthSecretsService({
    providerKeys: { 'z-ai': KEY },
  }) as unknown as IAuthSecretsService;
  const keys = new NativeApiKeyAccess(authSecrets);
  const handlers = new AuthRpcHandlers(
    createMockLogger() as unknown as Logger,
    rpcHandler as unknown as RpcHandler,
    createMockConfigManager() as unknown as ConfigManager,
    authSecrets,
    { getHealth: jest.fn(), reset: jest.fn() } as unknown as SdkAgentAdapter,
    {
      clearCache: jest.fn(),
      getModelTiers: jest.fn(() => ({})),
      setModelTier: jest.fn(),
    } as unknown as ProviderModelsService,
    new ActiveProviderResolver(
      scopeResolver as unknown as WorkspaceScopeResolver,
    ),
    {
      getTokenStatus: jest.fn(async () => codexToken),
      clearCache: jest.fn(),
    } as unknown as ICodexAuthService,
    createMockPlatformCommands() as unknown as IPlatformCommands,
    {
      performHealthCheck: jest.fn(async () => ({
        available: true,
        lastCheck: 0,
      })),
    } as unknown as ClaudeCliDetector,
    createMockSentryService() as unknown as SentryService,
    scopeResolver as unknown as WorkspaceScopeResolver,
    { verify, cancel: jest.fn() } as unknown as DraftVerificationService,
    recorder,
    keys,
    { forgetAmbientCredential: jest.fn() },
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    providerSessionAuth,
    readClaudeStatus ? { read: readClaudeStatus } : undefined,
    snapshot ? { snapshot, transition: jest.fn() } : undefined,
  );
  handlers.register();
  // The route composes this catalogue read; a real host registers it in LlmRpcHandlers.
  rpcHandler.registerMethod('llm:getProviderStatus', async () => ({
    providers: [
      {
        name: 'z-ai',
        authType: 'apiKey',
        hasApiKey: true,
        isLocal: false,
        requiresProxy: false,
      },
      {
        name: 'openrouter',
        authType: 'apiKey',
        hasApiKey: false,
        isLocal: false,
        requiresProxy: false,
      },
      {
        name: 'openai-codex',
        authType: 'oauth',
        hasApiKey: false,
        isLocal: false,
        requiresProxy: false,
      },
    ],
  }));
  return { rpcHandler, verify, recorder, keys };
}

async function rpc(h: Harness, method: string, params: unknown) {
  return h.rpcHandler.handleMessage({
    method,
    params: params as Record<string, unknown>,
    correlationId: `corr-${method}`,
  });
}

async function routeProvider(h: Harness, id: string, refresh?: boolean) {
  const response = await rpc(h, 'auth:getEffectiveRoute', { refresh });
  expect(response.success).toBe(true);
  return (response.data as AuthGetEffectiveRouteResult).providers.find(
    (p) => p.id === id,
  );
}

describe('auth:checkConnection — boundary validation', () => {
  it.each([
    ['no params', undefined],
    ['an empty id', { providerId: '' }],
    ['a whitespace id', { providerId: '   ' }],
    ['a non-string id', { providerId: 42 }],
    ['an extra field', { providerId: 'z-ai', baseUrl: 'https://evil.example' }],
    ['an over-long id', { providerId: 'x'.repeat(129) }],
  ])(
    'rejects %s with the standard invalid-params text and no probe (M-2)',
    async (_label, params) => {
      const h = makeHarness();
      const response = await rpc(h, 'auth:checkConnection', params);

      expect(response).toMatchObject({
        success: false,
        error: 'Invalid parameters for auth:checkConnection',
        errorCode: 'INVALID_PARAMS',
      });
      expect(h.verify).not.toHaveBeenCalled();
    },
  );

  it('keeps "Unknown provider id" for a well-formed but unknown id (M-2)', async () => {
    const h = makeHarness();
    const response = await rpc(h, 'auth:checkConnection', {
      providerId: 'no-such-provider',
    });
    expect(response).toMatchObject({
      success: false,
      error: 'Unknown provider id',
      errorCode: 'INVALID_PARAMS',
    });
  });

  it('refuses a connection that has no check (a local server) without probing', async () => {
    const h = makeHarness();
    const response = await rpc(h, 'auth:checkConnection', {
      providerId: 'ollama',
    });
    expect(response).toMatchObject({
      success: false,
      error: 'This connection cannot be checked here.',
      errorCode: 'INVALID_PARAMS',
    });
    expect(h.verify).not.toHaveBeenCalled();
  });
});

describe('auth:checkConnection Codex home', () => {
  const home = {
    homeAccount: 'chatgpt',
    revision: 9,
    installed: true,
    busy: false,
    ptahActivated: false,
    activeAccountConfirmed: false,
  } as const;

  it.each(['openai-codex'])(
    'only attaches fresh public facts to the %s reply',
    async (providerId) => {
      const snapshot = jest
        .fn()
        .mockResolvedValueOnce({ ...home, path: KEY, key: KEY });
      const h = makeHarness({}, undefined, undefined, snapshot);
      const check = () => rpc(h, 'auth:checkConnection', { providerId });
      const response = await check();
      expect(response.data).toMatchObject({
        codexHome: home,
        status: 'verified',
      });
      expect(JSON.stringify(response)).not.toContain(KEY);
      expect(h.recorder.get(providerId)).toBeDefined();
      expect(h.recorder.get(providerId)).not.toHaveProperty('codexHome');
      const api = {
        ...home,
        homeAccount: 'apiKey',
        ptahActivated: true,
        revision: 10,
      };
      snapshot.mockResolvedValueOnce(api);
      expect((await check()).data).toMatchObject({
        codexHome: api,
        status: 'failed',
      });
      const busy = {
        ...home,
        homeAccount: 'unknown',
        busy: true,
        reason: 'stale',
        revision: 11,
      };
      snapshot.mockResolvedValueOnce(busy);
      expect((await check()).data).toMatchObject({
        codexHome: busy,
        status: 'failed',
      });
      expect(h.recorder.get(providerId)).not.toHaveProperty('codexHome');
      expect(h.verify).not.toHaveBeenCalled();
    },
  );

  it.each(['openai-codex'])(
    'omits the snapshot without a host for %s',
    async (providerId) => {
      const response = await rpc(makeHarness(), 'auth:checkConnection', {
        providerId,
      });
      expect(response.success).toBe(true);
      expect(response.data).not.toHaveProperty('codexHome');
    },
  );

  const selected = { path: 'test-cli', version: '0.177.3', source: 'installed', reason: 'test' } as const;
  const bundledFallback = { ...selected, path: 'fallback', source: 'bundled' } as const;
  beforeEach(() => {
    jest.mocked(selectCodexExecutable).mockResolvedValue({ selected, bundledFallback });
    jest.mocked(assertCodexApiExecutableSupported).mockResolvedValue(undefined);
  });

  it('checks binary support before the slot and never reads the home', async () => {
    const snapshot = jest.fn();
    const h = makeHarness({}, undefined, undefined, snapshot);
    const status = jest.spyOn(h.keys, 'status');
    const check = () => rpc(h, 'auth:checkConnection', { providerId: 'codex-api' });
    jest.mocked(assertCodexApiExecutableSupported).mockRejectedValueOnce(new Error(KEY));
    const unsupported = await check();
    expect(unsupported.data).toMatchObject({ status: 'failed', reason: 'not-installed' });
    expect(JSON.stringify(unsupported)).not.toContain(KEY);
    expect(status).not.toHaveBeenCalled();
    expect(assertCodexApiExecutableSupported).toHaveBeenCalledWith(selected, bundledFallback);
    expect((await check()).data).toMatchObject({ reason: 'no-stored-credential' });
    status.mockResolvedValueOnce({ status: 'unreadable' });
    expect((await check()).data).toMatchObject({ reason: 'unclassified' });
    await h.keys.save('codex', KEY);
    const saved = await check();
    expect(saved.data).toMatchObject({ status: 'verified' });
    expect(saved.data).not.toHaveProperty('codexHome');
    expect(JSON.stringify(saved)).not.toContain(KEY);
    expect(snapshot).not.toHaveBeenCalled();
    expect(h.verify).not.toHaveBeenCalled();
  });

  it('preserves a rejected key across a local check', async () => {
    const snapshot = jest.fn();
    const h = makeHarness({}, undefined, undefined, snapshot);
    const providerId = 'codex-api';
    const rejected = {
      status: 'failed',
      reason: 'credential-rejected',
      latencyMs: null,
      checkedAt: new Date().toISOString(),
    } as const;
    h.recorder.complete(h.recorder.begin(providerId), rejected);
    await h.keys.save('codex', KEY);
    const result = await rpc(h, 'auth:checkConnection', { providerId });
    expect(result.data).toEqual(rejected);
    expect(h.recorder.get(providerId)).toEqual(rejected);
    expect(snapshot).not.toHaveBeenCalled();
  });

  it.each([
    ['stale', { authenticated: true, stale: true }],
    ['signed-out', { authenticated: false, stale: false }],
  ])(
    'refuses a ChatGPT home whose sign-in token is %s',
    async (_label, token) => {
      const snapshot = jest.fn(async () => home);
      const h = makeHarness({}, undefined, undefined, snapshot, token);
      const response = await rpc(h, 'auth:checkConnection', {
        providerId: 'openai-codex',
      });
      expect(response.data).toMatchObject({
        status: 'failed',
        reason: 'signed-out',
        codexHome: home,
      });
    },
  );

  it('never reads a Codex home for other providers', async () => {
    const snapshot = jest.fn(async () => home);
    const h = makeHarness({}, undefined, undefined, snapshot);
    const response = await rpc(h, 'auth:checkConnection', {
      providerId: 'z-ai',
    });
    expect(response.data).not.toHaveProperty('codexHome');
    expect(snapshot).not.toHaveBeenCalled();
  });
});

describe('auth:checkConnection — record and read back', () => {
  it('publishes a refreshed Copilot verdict through the auth status cache', async () => {
    let terminalSignedIn = false;
    let authenticated = false;
    const h = makeHarness(
      {},
      {
        async probe(options) {
          if (options?.refreshProfile === 'copilot')
            authenticated = terminalSignedIn;
          return {
            copilot: {
              installed: true,
              authenticated,
              signInHint: 'Run copilot then /login.',
            },
          };
        },
      },
    );
    const provider = { providerId: 'copilot-cli' };
    const status = () => rpc(h, 'auth:getAuthStatus', provider);
    const check = () => rpc(h, 'auth:checkConnection', provider);

    expect(await status()).toMatchObject({
      success: true,
      data: { providerSessionStatus: { copilot: { authenticated: false } } },
    });
    terminalSignedIn = true;
    expect(await check()).toMatchObject({
      success: true,
      data: { status: 'verified' },
    });
    expect(await status()).toMatchObject({
      success: true,
      data: { providerSessionStatus: { copilot: { authenticated: true } } },
    });
    terminalSignedIn = false;
    expect(await check()).toMatchObject({
      success: true,
      data: { status: 'failed', reason: 'signed-out' },
    });
    expect(await status()).toMatchObject({
      success: true,
      data: { providerSessionStatus: { copilot: { authenticated: false } } },
    });
  });

  it('returns the record, which the route then reports as providers[].lastCheck', async () => {
    const h = makeHarness();

    const response = await rpc(h, 'auth:checkConnection', {
      providerId: 'z-ai',
    });
    const record = response.data as ConnectionCheckRecord;

    expect(response.success).toBe(true);
    expect(record).toEqual({
      status: 'verified',
      reason: null,
      latencyMs: 92,
      checkedAt: expect.any(String),
    });
    expect((await routeProvider(h, 'z-ai'))?.lastCheck).toEqual(record);
    expect(await routeProvider(h, 'openrouter')).not.toHaveProperty(
      'lastCheck',
    );
  });

  it('the serialised result holds no key material and no probe detail', async () => {
    const h = makeHarness();
    const response = await rpc(h, 'auth:checkConnection', {
      providerId: 'z-ai',
    });
    const serialised = JSON.stringify(response);

    expect(serialised).not.toContain('used key');
    for (let i = 0; i + 5 <= KEY.length; i++) {
      expect(serialised).not.toContain(KEY.slice(i, i + 5));
    }
  });

  it('a sign-in connection records status and time with latencyMs: null', async () => {
    const h = makeHarness();
    await rpc(h, 'auth:checkConnection', { providerId: 'openai-codex' });

    expect((await routeProvider(h, 'openai-codex'))?.lastCheck).toMatchObject({
      status: 'verified',
      latencyMs: null,
    });
    expect(h.verify).not.toHaveBeenCalled();
  });

  it('reading the route (even with refresh) never records a check', async () => {
    const h = makeHarness();
    await rpc(h, 'auth:getEffectiveRoute', { refresh: true });
    expect(h.recorder.get('z-ai')).toBeUndefined();
  });

  it('auth:verifyDraftConnection never writes the saved connection record', async () => {
    const h = makeHarness();
    await rpc(h, 'auth:verifyDraftConnection', {
      probeId: 'draft-1',
      providerId: 'z-ai',
      authMode: 'apiKey',
      credential: { kind: 'stored' },
    });

    expect(h.verify).toHaveBeenCalledTimes(1);
    expect(h.recorder.get('z-ai')).toBeUndefined();
    expect(await routeProvider(h, 'z-ai')).not.toHaveProperty('lastCheck');
  });

  it('two concurrent checks of one connection send one provider request', async () => {
    const h = makeHarness();
    const [a, b] = await Promise.all([
      rpc(h, 'auth:checkConnection', { providerId: 'z-ai' }),
      rpc(h, 'auth:checkConnection', { providerId: 'z-ai' }),
    ]);
    expect(h.verify).toHaveBeenCalledTimes(1);
    expect(a.data).toEqual(b.data);
  });
});

describe('a key change forgets the last check (revise round 1, S-1)', () => {
  async function checkedZai(): Promise<Harness> {
    const h = makeHarness();
    await rpc(h, 'auth:checkConnection', { providerId: 'z-ai' });
    expect((await routeProvider(h, 'z-ai'))?.lastCheck?.status).toBe(
      'verified',
    );
    return h;
  }

  it('auth:deleteStoredKey clears the record, so the route no longer reports verified', async () => {
    const h = await checkedZai();

    await rpc(h, 'auth:deleteStoredKey', { providerId: 'z-ai' });

    expect(await routeProvider(h, 'z-ai')).not.toHaveProperty('lastCheck');
  });

  it('auth:deleteStoredKey for the Claude API key clears the anthropic record', async () => {
    const h = makeHarness();
    await rpc(h, 'auth:checkConnection', { providerId: 'anthropic' });
    expect(h.recorder.get('anthropic')).toBeDefined();

    await rpc(h, 'auth:deleteStoredKey', { providerId: 'anthropic' });

    expect(h.recorder.get('anthropic')).toBeUndefined();
  });

  it('auth:setApiKey with a NEW key clears the record of the old key', async () => {
    const h = await checkedZai();

    await rpc(h, 'auth:setApiKey', {
      provider: 'z-ai',
      apiKey: 'FAKE0PROVIDER0KEY0AAA',
    });

    expect(await routeProvider(h, 'z-ai')).not.toHaveProperty('lastCheck');
  });

  it('auth:setApiKey with an empty key (clear) clears the record', async () => {
    const h = await checkedZai();

    await rpc(h, 'auth:setApiKey', { provider: 'z-ai', apiKey: '' });

    expect(h.recorder.get('z-ai')).toBeUndefined();
  });

  it('invalidates both Claude checks on a method change without a key edit', async () => {
    const h = await checkedZai();
    for (const id of ['anthropic', 'claude-cli']) {
      h.recorder.complete(h.recorder.begin(id), {
        status: 'verified',
        reason: null,
        latencyMs: null,
        checkedAt: new Date().toISOString(),
      });
    }
    await rpc(h, 'auth:saveSettings', { authMethod: 'claudeCli' });
    expect(h.recorder.get('anthropic')).toBeUndefined();
    expect(h.recorder.get('claude-cli')).toBeUndefined();
    expect(h.recorder.get('z-ai')).toBeDefined();
  });

  it('auth:saveSettings with a provider key or a Claude API key clears that record', async () => {
    const h = await checkedZai();
    await rpc(h, 'auth:checkConnection', { providerId: 'anthropic' });

    await rpc(h, 'auth:saveSettings', {
      authMethod: 'thirdParty',
      anthropicProviderId: 'z-ai',
      providerApiKey: 'FAKE0PROVIDER0KEY0AAA',
      anthropicApiKey: 'FAKE0ANTHROPIC0KEY0BBB',
    });

    expect(h.recorder.get('z-ai')).toBeUndefined();
    expect(h.recorder.get('anthropic')).toBeUndefined();
  });

  it('a check that started BEFORE the key was deleted and finishes AFTER it is not recorded', async () => {
    const h = makeHarness();
    let release!: () => void;
    h.verify.mockImplementationOnce(
      () =>
        new Promise<AuthVerifyDraftConnectionResult>((resolve) => {
          release = () =>
            resolve({
              probeId: 'p',
              outcome: 'verified',
              reason: null,
              detail: null,
              latencyMs: 92,
              modelUsed: 'kimi-k2',
              checkedAt: '2026-10-01T00:00:00.000Z',
            });
        }),
    );

    const check = rpc(h, 'auth:checkConnection', { providerId: 'z-ai' });
    for (let i = 0; i < 50 && h.verify.mock.calls.length === 0; i++) {
      await Promise.resolve();
    }
    expect(h.verify).toHaveBeenCalledTimes(1);
    await rpc(h, 'auth:deleteStoredKey', { providerId: 'z-ai' });
    release();
    await check;

    expect(h.recorder.get('z-ai')).toBeUndefined();
    expect(await routeProvider(h, 'z-ai')).not.toHaveProperty('lastCheck');
  });
});

describe('Claude CLI credential status', () => {
  it.each([
    ['connected', 'connected', 'verified'],
    ['signed-out', 'unauthenticated', 'failed'],
    ['unknown', 'unknown', 'failed'],
  ] as const)(
    'maps %s consistently on the route and explicit check',
    async (state, route, check) => {
      // The harness always reports that the binary is installed.
      const h = makeHarness({}, undefined, async () => ({
        state,
        checkedAt: null,
      }));
      expect((await routeProvider(h, 'claude-cli'))?.status).toBe(route);
      const result = await rpc(h, 'auth:checkConnection', {
        providerId: 'claude-cli',
      });
      expect(result.success).toBe(true);
      expect((await routeProvider(h, 'claude-cli'))?.lastCheck?.status).toBe(
        check,
      );
    },
  );
});

describe('Claude CLI route refresh', () => {
  it.each([
    [
      { state: 'signed-out', checkedAt: '2026-10-01T12:01:00.000Z' },
      'unauthenticated',
    ],
    [
      {
        state: 'unknown',
        reason: 'unreadable',
        checkedAt: '2026-10-01T12:01:00.000Z',
      },
      'unknown',
    ],
  ] as const)(
    'drops cached positive evidence when a refresh returns %j',
    async (next, routeStatus) => {
      let source: ProviderAmbientClaudeStatus = {
        state: 'connected',
        checkedAt: '2026-10-01T12:00:00.000Z',
      };
      let memo = source;
      const probe = jest.fn(() => source);
      const read = async (options?: {
        refresh?: boolean;
      }): Promise<ProviderAmbientClaudeStatus> => {
        if (options?.refresh) memo = probe();
        return memo;
      };
      const h = makeHarness({}, undefined, read);

      const check = await rpc(h, 'auth:checkConnection', {
        providerId: 'claude-cli',
      });
      expect(check.success).toBe(true);
      expect(await routeProvider(h, 'claude-cli', false)).toMatchObject({
        status: 'connected',
        lastCheck: { status: 'verified' },
      });
      expect(probe).toHaveBeenCalledTimes(1);

      source = next;
      const refreshed = await routeProvider(h, 'claude-cli', true);
      expect(refreshed?.status).toBe(routeStatus);
      expect(refreshed).not.toHaveProperty('lastCheck');
      expect(probe).toHaveBeenCalledTimes(2);
    },
  );
});

describe('auth:getEffectiveRoute - provider-session entries', () => {
  // Live test of PR #1462: Antigravity is not in the API-key catalogue, so
  // the route never listed it and the main-agent picker could not offer it.
  const probe = (row: {
    installed: boolean;
    authenticated: boolean;
    authenticationCheckedOnOpen?: true;
  }): ProviderSessionAuthStatusProbe => ({
    probe: jest.fn(async () => ({
      antigravity: { ...row, signInHint: 'Run agy once.' },
    })),
  });

  it('lists an installed, signed-in profile as a connected cli route', async () => {
    const h = makeHarness({}, probe({ installed: true, authenticated: true }));
    expect(await routeProvider(h, 'antigravity-cli')).toMatchObject({
      id: 'antigravity-cli',
      type: 'cli',
      status: 'connected',
    });
  });

  it('reports a signed-out profile as unauthenticated', async () => {
    const h = makeHarness({}, probe({ installed: true, authenticated: false }));
    expect((await routeProvider(h, 'antigravity-cli'))?.status).toBe(
      'unauthenticated',
    );
  });

  it.each([
    ['antigravity-cli', 'antigravity'],
    ['copilot-cli', 'copilot'],
  ] as const)(
    'keeps %s unverified when ACP sign-in is deferred',
    async (providerId, profile) => {
      const h = makeHarness(
        {},
        {
          probe: jest.fn(async () => ({
            [profile]: {
              installed: true,
              authenticated: false,
              authenticationCheckedOnOpen: true as const,
              signInHint: 'Complete sign-in in the CLI.',
            },
          })),
        },
      );
      expect((await routeProvider(h, providerId))?.status).toBe('unknown');
      const result = await rpc(h, 'auth:checkConnection', { providerId });
      expect(result.success).toBe(true);
      expect(await routeProvider(h, providerId)).toMatchObject({
        status: 'unknown',
        lastCheck: { status: 'failed', reason: 'authentication-deferred' },
      });
    },
  );

  it('omits the entry when the host admits no provider-session profile', async () => {
    const h = makeHarness();
    expect(await routeProvider(h, 'antigravity-cli')).toBeUndefined();
  });
});
