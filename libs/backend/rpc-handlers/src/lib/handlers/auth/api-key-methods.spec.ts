import 'reflect-metadata';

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
  type MockAuthSecretsService,
  type MockRpcHandler,
} from '@ptah-extension/vscode-core/testing';
import type { SdkAgentAdapter } from '@ptah-extension/agent-sdk';
import {
  clearCustomProviderEntries,
  CustomProviderEntrySchema,
  setCustomProviderEntries,
} from '@ptah-extension/agent-sdk';
import { NativeApiKeyAccess } from '@ptah-extension/auth-providers';
import type { ProviderModelsService } from '@ptah-extension/auth-providers';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';
import type {
  AuthDeleteStoredKeyParams,
  AuthDeleteStoredKeyResult,
} from '@ptah-extension/shared';

import { withProviderWriteLock } from '../../remote-access';
import { ConnectionCheckRecorder } from '../../utils/connection-check-recorder';
import { ApiKeyMethods, CODEX_API_KEY_PROVIDER_ID } from './api-key-methods';
import { ConnectionSettingsMethods } from './connection-settings-methods';
import type { ConnectionChecker } from '../connection-check';

interface Harness {
  probe: jest.Mock;
  update: jest.Mock;
  fence: jest.Mock;
  nativeKeys: NativeApiKeyAccess;
  connectionChecks: ConnectionCheckRecorder;
  sentry: ReturnType<typeof createMockSentryService>;
  write: jest.Mock;
  logger: MockLogger;
  rpcHandler: MockRpcHandler;
  authSecrets: MockAuthSecretsService;
  providerModels: { clearCache: jest.Mock };
  invalidateAuthStatusCache: jest.Mock;
  codexLogin: { loginWithApiKey: jest.Mock; logout: jest.Mock };
  /** AuthManager's ambient-capture invalidation, narrowed (#1715). */
  ambientCredentials: { forgetAmbientCredential: jest.Mock };
}

function makeHarness(
  opts: { providerKeysSeed?: Record<string, string> } = {},
): Harness {
  const logger = createMockLogger();
  const rpcHandler = createMockRpcHandler();
  const authSecrets = createMockAuthSecretsService({
    providerKeys: opts.providerKeysSeed,
  });
  const providerModels = { clearCache: jest.fn() };
  const invalidateAuthStatusCache = jest.fn();
  const codexLogin = { loginWithApiKey: jest.fn(), logout: jest.fn() };
  /** AuthManager's ambient-capture invalidation, narrowed (#1715). */
  const ambientCredentials = { forgetAmbientCredential: jest.fn() };

  const nativeKeys = new NativeApiKeyAccess(
    authSecrets as unknown as IAuthSecretsService,
  );
  // Detect any accidental return to the legacy home and login ports.
  const probe = jest.fn();
  const update = jest.fn();
  const fence = jest.fn();
  const connectionChecks = new ConnectionCheckRecorder();
  const sentry = createMockSentryService();
  const write = jest.fn();
  const deps = {
    codexHomeAuth: { snapshot: probe, transition: update },
    statusCache: { duringCodexTransition: fence },
    codexLogin,
    logger: logger as unknown as Logger,
    rpcHandler: rpcHandler as unknown as RpcHandler,
    sentryService: sentry as unknown as SentryService,
    configManager: createMockConfigManager() as unknown as ConfigManager,
    authSecretsService: authSecrets as unknown as IAuthSecretsService,
    sdkAdapter: { reset: jest.fn() } as unknown as SdkAgentAdapter,
    scopeResolver: {
      read: () => 'gemini-api',
      write,
      clearMoreSpecific: jest.fn(),
    } as unknown as WorkspaceScopeResolver,
    providerModels: providerModels as unknown as ProviderModelsService,
    nativeApiKeyAccess: nativeKeys,
    connectionChecks,
    invalidateAuthStatusCache,
    ambientCredentials,
  };
  const methods = new ApiKeyMethods(deps);
  new ConnectionSettingsMethods({
    ...deps,
    connectionChecker: {} as ConnectionChecker,
  }).registerSaveSettings();
  methods.registerSetApiKey();
  methods.registerCodexCommands();
  methods.registerDeleteStoredKey();
  methods.registerGetApiKeyStatus();

  return {
    probe,
    update,
    fence,
    nativeKeys,
    connectionChecks,
    sentry,
    write,
    logger,
    rpcHandler,
    authSecrets,
    providerModels,
    invalidateAuthStatusCache,
    codexLogin,
    ambientCredentials,
  };
}

async function setApiKey(h: Harness, provider: string, apiKey: string) {
  const response = await h.rpcHandler.handleMessage({
    method: 'auth:setApiKey',
    params: { provider, apiKey },
    correlationId: `set-${provider}`,
  });
  expect(response.success).toBe(true);
  return response.data as { success: boolean; error?: string };
}

async function deleteStoredKey(h: Harness, providerId: string) {
  const response = await h.rpcHandler.handleMessage({
    method: 'auth:deleteStoredKey',
    params: { providerId } as AuthDeleteStoredKeyParams,
    correlationId: `del-${providerId}`,
  });
  expect(response.success).toBe(true);
  return response.data as AuthDeleteStoredKeyResult;
}

describe('Gemini key RPCs', () => {
  const sentinel = 'gemini-sentinel-only';

  function expectPrivate(h: Harness, result: unknown) {
    expect(JSON.stringify(result)).not.toContain(sentinel);
    for (const level of ['debug', 'info', 'warn', 'error'] as const) {
      expect(JSON.stringify(h.logger[level].mock.calls)).not.toContain(
        sentinel,
      );
    }
    expect(h.sentry.captureException).not.toHaveBeenCalled();
    expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
    expect(h.codexLogin.logout).not.toHaveBeenCalled();
    expect(h.write).not.toHaveBeenCalled();
  }

  it('serializes trimmed save and explicit delete on the shared slot', async () => {
    const h = makeHarness();
    const clear = jest.spyOn(h.connectionChecks, 'clear');
    const results = await Promise.all([
      setApiKey(h, 'antigravity', `  ${sentinel} `),
      deleteStoredKey(h, 'antigravity'),
    ]);
    expect(results).toEqual([{ success: true }, { success: true }]);
    expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(
      'antigravity',
      sentinel,
    );
    expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('antigravity');
    expect(h.nativeKeys.revision('gemini-api')).toBe(2);
    expect(await h.nativeKeys.status('gemini-api')).toEqual({
      status: 'missing',
    });
    expect(clear.mock.calls).toEqual([['gemini-api'], ['gemini-api']]);
    expect(h.providerModels.clearCache.mock.calls).toEqual(clear.mock.calls);
    expect(h.invalidateAuthStatusCache).toHaveBeenCalledTimes(2);
    expectPrivate(h, results);
  });

  it.each([
    ['antigravity', '   '],
    ['gemini-api', sentinel],
    ['unknown-id', sentinel],
  ])(
    'rejects invalid %s input without touching storage',
    async (provider, value) => {
      const h = makeHarness();
      const result = await setApiKey(h, provider, value);
      expect(result).toEqual({
        success: false,
        error: 'Invalid API key parameters.',
      });
      expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
      expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
      expectPrivate(h, result);
    },
  );

  it.each(['refused', 'threw'])('keeps a %s save private', async (failure) => {
    const h = makeHarness();
    if (failure === 'refused') {
      jest.spyOn(h.nativeKeys, 'save').mockResolvedValueOnce(false);
    } else {
      jest
        .spyOn(h.nativeKeys, 'save')
        .mockRejectedValueOnce(new Error(sentinel));
    }
    const result = await setApiKey(h, 'antigravity', sentinel);
    expect(result).toEqual({
      success: false,
      error: 'Could not save the API key.',
    });
    expect(h.nativeKeys.revision('gemini-api')).toBe(0);
    expect(h.invalidateAuthStatusCache).not.toHaveBeenCalled();
    expectPrivate(h, result);
  });

  it('re-reads the physical slot after uncertain deletion', async () => {
    const h = makeHarness({ providerKeysSeed: { antigravity: sentinel } });
    (h.authSecrets.deleteProviderKey as jest.Mock).mockRejectedValueOnce(
      new Error(sentinel),
    );
    const result = await deleteStoredKey(h, 'antigravity');
    expect(result).toEqual({
      success: false,
      error: 'Could not delete the stored key.',
    });
    expect(h.authSecrets.getProviderKey).toHaveBeenCalledWith('antigravity');
    expect(h.nativeKeys.revision('gemini-api')).toBe(0);
    expectPrivate(h, result);
  });

  it.each([sentinel, ''])(
    'blocks inferred Gemini settings writes before assignment (%#)',
    async (providerApiKey) => {
      const h = makeHarness();
      const result = await h.rpcHandler.handleMessage({
        method: 'auth:saveSettings',
        params: { authMethod: 'thirdParty', providerApiKey },
        correlationId: 'settings',
      });
      expect(result.success).toBe(false);
      expect(JSON.stringify(result)).toContain(
        'This connection does not take a key here',
      );
      expect(h.write).not.toHaveBeenCalled();
      expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
      expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain(sentinel);
      expect(JSON.stringify(h.logger.debug.mock.calls)).not.toContain(sentinel);
    },
  );

  it('returns only a masked physical key row for Gemini', async () => {
    const h = makeHarness({ providerKeysSeed: { antigravity: sentinel } });
    const result = await h.rpcHandler.handleMessage({
      method: 'auth:getApiKeyStatus',
      params: {},
      correlationId: 'status',
    });
    const { providers } = result.data as { providers: { provider: string }[] };
    expect(
      providers.filter(({ provider }) =>
        ['antigravity', 'gemini-api', 'antigravity-cli'].includes(provider),
      ),
    ).toEqual([
      expect.objectContaining({
        provider: 'antigravity',
        hasApiKey: true,
        keyHint: '•••• only',
      }),
    ]);
    expectPrivate(h, result);
  });

  it('keeps registered custom provider ids writable', async () => {
    const h = makeHarness();
    const id = 'custom-sentinel';
    setCustomProviderEntries([
      CustomProviderEntrySchema.parse({
        id,
        name: 'Custom',
        baseUrl: 'http://localhost:8000',
        lane: 'openai',
      }),
    ]);
    try {
      const result = await setApiKey(h, id, sentinel);
      expect(result).toEqual({ success: true });
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(id, sentinel);
      expectPrivate(h, result);
    } finally {
      clearCustomProviderEntries();
    }
  });
});

const sentinel = 'sentinel-codex-only';
const save = 'auth:setApiKey';
const remove = 'auth:deleteStoredKey';
const activate = 'auth:activateSavedCodexKey';
const consent = 'auth:setCodexActiveAccountConsent';
const store = {
  provider: 'codex',
  apiKey: '  ' + sentinel + ' ',
  expectedKeyRevision: 0,
};
const del = { providerId: 'codex', expectedKeyRevision: 1 };
const seeded = { providerKeysSeed: { codex: sentinel } };

async function invoke(
  h: Harness,
  method: string,
  params: Record<string, unknown>,
) {
  const response = await h.rpcHandler.handleMessage({
    method,
    params,
    correlationId: 'test',
  });
  expect(response.success).toBe(true);
  expect(
    JSON.stringify([
      response,
      h.providerModels.clearCache.mock.calls,
      ...(['debug', 'info', 'warn', 'error'] as const).map(
        (level) => h.logger[level].mock.calls,
      ),
    ]),
  ).not.toContain(sentinel);
  expect(h.sentry.captureException).not.toHaveBeenCalled();
  expect(h.write).not.toHaveBeenCalled();
  expect(h.probe).not.toHaveBeenCalled();
  expect(h.update).not.toHaveBeenCalled();
  expect(h.fence).not.toHaveBeenCalled();
  expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
  expect(h.codexLogin.logout).not.toHaveBeenCalled();
  return response.data;
}

describe('Codex API key commands', () => {
  it('saves and deletes only the physical key and clears only API caches', async () => {
    const h = makeHarness();
    const clear = jest.spyOn(h.connectionChecks, 'clear');
    expect(await invoke(h, save, store)).toEqual({ success: true });
    expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(
      CODEX_API_KEY_PROVIDER_ID,
      sentinel,
    );
    expect(h.nativeKeys.revision('codex-api')).toBe(1);
    expect(await invoke(h, remove, del)).toEqual({ success: true });
    expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('codex');
    expect(h.nativeKeys.revision('codex-api')).toBe(2);
    expect(clear.mock.calls).toEqual([['codex-api'], ['codex-api']]);
    expect(h.providerModels.clearCache.mock.calls).toEqual(clear.mock.calls);
    expect(h.invalidateAuthStatusCache).toHaveBeenCalledTimes(2);
  });

  it('continues cache invalidation after a failure without leaking its details', async () => {
    const h = makeHarness();
    jest.spyOn(h.connectionChecks, 'clear').mockImplementationOnce(() => {
      throw new Error(sentinel);
    });
    expect(await invoke(h, save, store)).toEqual({ success: true });
    expect(h.invalidateAuthStatusCache).toHaveBeenCalledTimes(1);
    expect(h.providerModels.clearCache).toHaveBeenCalledWith('codex-api');
  });

  it('rejects stale and concurrent writers without touching the slot again', async () => {
    const h = makeHarness();
    const results = await Promise.all([
      invoke(h, save, store),
      invoke(h, save, store),
    ]);
    expect(results).toContainEqual({ success: true });
    const stale = expect.objectContaining({
      success: false,
      reason: 'stale-revision',
    });
    expect(results).toContainEqual(stale);
    expect(await invoke(h, save, store)).toEqual(stale);
    expect(await invoke(h, remove, { ...del, expectedKeyRevision: 0 })).toEqual(
      stale,
    );
    expect(h.authSecrets.setProviderKey).toHaveBeenCalledTimes(1);
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
    expect(h.invalidateAuthStatusCache).toHaveBeenCalledTimes(1);
  });

  it('rejects home revisions and blank saves without mutating the slot', async () => {
    const h = makeHarness(seeded);
    const invalid = { success: false, error: 'Invalid API key parameters.' };
    expect(await invoke(h, save, { ...store, apiKey: ' ' })).toEqual(invalid);
    expect(
      await invoke(h, save, {
        provider: 'codex',
        apiKey: sentinel,
        expectedRevision: 0,
        intent: 'store-only',
      }),
    ).toEqual(invalid);
    expect(
      await invoke(h, remove, {
        providerId: 'codex',
        expectedRevision: 0,
        confirmation: 'D',
      }),
    ).toEqual(invalid);
    expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
    expect(h.invalidateAuthStatusCache).not.toHaveBeenCalled();
  });

  it('refuses legacy activation and consent without probing or mutating', async () => {
    const h = makeHarness(seeded);
    for (const method of [activate, consent]) {
      for (const params of [
        { expectedRevision: 1, confirmation: 'A' },
        { expectedRevision: 1, use: true, confirmation: 'E' },
        { expectedRevision: 1, use: false },
        { apiKey: sentinel },
      ]) {
        expect(await invoke(h, method, params)).toMatchObject({
          success: false,
          reason: 'unavailable',
          storage: 'unchanged',
          activation: 'unchanged',
          logout: 'unchanged',
        });
      }
    }
    expect(h.authSecrets.getProviderKey).not.toHaveBeenCalled();
    expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
    expect(h.invalidateAuthStatusCache).not.toHaveBeenCalled();
    expect(h.providerModels.clearCache).not.toHaveBeenCalled();
  });

  it('discards sensitive store exceptions on both write paths', async () => {
    const h = makeHarness();
    const failure = Object.assign(new Error(sentinel), { name: sentinel });
    jest.spyOn(h.nativeKeys, 'save').mockRejectedValueOnce(failure);
    h.authSecrets.deleteProviderKey.mockRejectedValueOnce(failure);
    const refused = { success: false, reason: 'storage-failed' };
    expect(await invoke(h, save, store)).toMatchObject(refused);
    expect(
      await invoke(h, remove, { ...del, expectedKeyRevision: 0 }),
    ).toMatchObject(refused);
  });

  it.each(['antigravity', 'openrouter'])(
    'preserves %s with and without unrelated consent',
    async (provider) => {
      for (const extra of [
        {},
        { expectedRevision: 0, confirmation: 'B', intent: 'other' },
      ]) {
        const h = makeHarness();
        expect(
          await invoke(h, save, { provider, apiKey: sentinel, ...extra }),
        ).toEqual({ success: true });
        expect(
          await invoke(h, remove, { providerId: provider, ...extra }),
        ).toEqual({ success: true });
        expect(h.authSecrets.setProviderKey).toHaveBeenCalledTimes(1);
        expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledTimes(1);
        expect(h.probe).not.toHaveBeenCalled();
        expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
        expect(h.codexLogin.logout).not.toHaveBeenCalled();
      }
    },
  );
});

describe('provider key writers share the address write queue', () => {
  it.each([
    ['auth:setApiKey', { provider: 'openrouter', apiKey: 'replacement' }],
    ['auth:deleteStoredKey', { providerId: 'openrouter' }],
    [
      'auth:saveSettings',
      {
        authMethod: 'thirdParty',
        anthropicProviderId: 'openrouter',
        providerApiKey: 'replacement',
      },
    ],
  ])(
    'waits for an outstanding address save before %s',
    async (method, params) => {
      const h = makeHarness();
      let release!: () => void;
      let entered!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      const addressWrite = withProviderWriteLock('openrouter', async () => {
        entered();
        await pending;
      });
      await started;
      const keyWrite = h.rpcHandler.handleMessage({
        method,
        params,
        correlationId: method,
      });
      for (let turn = 0; turn < 20; turn++) await Promise.resolve();
      expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
      expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
      release();
      await addressWrite;
      expect(await keyWrite).toMatchObject({ success: true });
      expect(
        h.authSecrets.setProviderKey.mock.calls.length +
          h.authSecrets.deleteProviderKey.mock.calls.length,
      ).toBe(1);
    },
  );
});
