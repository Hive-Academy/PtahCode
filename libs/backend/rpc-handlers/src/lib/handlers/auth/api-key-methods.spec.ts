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
import { CodexHomeAuthService, NativeApiKeyAccess } from '@ptah-extension/auth-providers';
import type {
  ICodexLoginService,
  ProviderModelsService,
} from '@ptah-extension/auth-providers';
import { resolveCodexHome, type CodexAccountProbeResult } from '@ptah-extension/codex-runtime';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';
import type {
  AuthDeleteStoredKeyParams,
  AuthDeleteStoredKeyResult,
} from '@ptah-extension/shared';

import { ConnectionCheckRecorder } from '../../utils/connection-check-recorder';
import type { CodexCommandResult } from '@ptah-extension/shared';
import { ApiKeyMethods, CODEX_API_KEY_PROVIDER_ID } from './api-key-methods';
import { ConnectionSettingsMethods } from './connection-settings-methods';
import type { ConnectionChecker } from '../connection-check';

type CodexLoginResult = { success: true } | { success: false; error: string };

interface MockCodexLogin {
  loginWithApiKey: jest.Mock<Promise<CodexLoginResult>, [string, string]>;
  logout: jest.Mock<Promise<CodexLoginResult>, [string]>;
}

function createMockCodexLogin(): MockCodexLogin {
  return {
    loginWithApiKey: jest.fn<Promise<CodexLoginResult>, [string, string]>(
      async () => ({ success: true }),
    ),
    logout: jest.fn<Promise<CodexLoginResult>, [string]>(async () => ({
      success: true,
    })),
  };
}

type Kind = 'apiKey' | 'chatgpt' | 'signedOut' | 'unknown' | 'homeMissing';
interface Harness {
  auth: CodexHomeAuthService;
  account: { kind: Kind };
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
  codexLogin: MockCodexLogin;
  /** AuthManager's ambient-capture invalidation, narrowed (#1715). */
  ambientCredentials: { forgetAmbientCredential: jest.Mock };
}

function makeHarness(
  opts: { withCodexLogin?: boolean; providerKeysSeed?: Record<string, string> } = {},
): Harness {
  const logger = createMockLogger();
  const rpcHandler = createMockRpcHandler();
  const authSecrets = createMockAuthSecretsService({
    providerKeys: opts.providerKeysSeed,
  });
  const providerModels = { clearCache: jest.fn() };
  const invalidateAuthStatusCache = jest.fn();
  const codexLogin = createMockCodexLogin();
  /** AuthManager's ambient-capture invalidation, narrowed (#1715). */
  const ambientCredentials = { forgetAmbientCredential: jest.fn() };

  const nativeKeys = new NativeApiKeyAccess(authSecrets as unknown as IAuthSecretsService);
  const account: { kind: Kind } = { kind: 'chatgpt' };
  const probe = jest.fn(async (): Promise<CodexAccountProbeResult> => {
    const meta = { source: 'provider-cli', checkedAt: 1 } as const;
    if (account.kind === 'unknown') return { ...meta, status: 'timeout' };
    if (account.kind === 'homeMissing')
      return { ...meta, status: 'unavailable', stage: 'home', homeMissing: true };
    if (account.kind === 'signedOut') return { ...meta, status: 'signed-out' };
    return { ...meta, status: 'signed-in', account: { type: account.kind } };
  });
  let data: unknown;
  const update = jest.fn(async (_key: string, value: unknown) => { data = value; });
  const auth = new CodexHomeAuthService(
    () => ({ probe, watch: () => ({ dispose: jest.fn() }), clearCache: jest.fn() }),
    { get: <T>() => data as T, update, keys: () => [] }, () => nativeKeys,
  );
  codexLogin.loginWithApiKey.mockImplementation(async () => {
    account.kind = 'apiKey';
    return { success: true };
  });
  codexLogin.logout.mockImplementation(async () => {
    account.kind = 'signedOut';
    return { success: true };
  });
  const fence = jest.fn();
  const connectionChecks = new ConnectionCheckRecorder();
  const sentry = createMockSentryService();
  const write = jest.fn();
  const deps = {
    codexHomeAuth: auth,
    statusCache: { duringCodexTransition: <T>(command: () => Promise<T>) => {
      fence();
      return command();
    } },
    logger: logger as unknown as Logger,
    rpcHandler: rpcHandler as unknown as RpcHandler,
    sentryService: sentry as unknown as SentryService,
    configManager: createMockConfigManager() as unknown as ConfigManager,
    authSecretsService: authSecrets as unknown as IAuthSecretsService,
    sdkAdapter: {} as unknown as SdkAgentAdapter,
    scopeResolver: { read: () => 'gemini-api', write } as unknown as WorkspaceScopeResolver,
    providerModels: providerModels as unknown as ProviderModelsService,
    nativeApiKeyAccess: nativeKeys,
    connectionChecks,
    invalidateAuthStatusCache,
    ambientCredentials,
    ...(opts.withCodexLogin !== false && {
      codexLogin: codexLogin as unknown as ICodexLoginService,
    }),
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
    auth, account, probe, update, fence,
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
      expect(JSON.stringify(h.logger[level].mock.calls)).not.toContain(sentinel);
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
    expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith('antigravity', sentinel);
    expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('antigravity');
    expect(h.nativeKeys.revision('gemini-api')).toBe(2);
    expect(await h.nativeKeys.status('gemini-api')).toEqual({ status: 'missing' });
    expect(clear.mock.calls).toEqual([['gemini-api'], ['gemini-api']]);
    expect(h.providerModels.clearCache.mock.calls).toEqual(clear.mock.calls);
    expect(h.invalidateAuthStatusCache).toHaveBeenCalledTimes(2);
    expectPrivate(h, results);
  });

  it.each([['antigravity', '   '], ['gemini-api', sentinel], ['unknown-id', sentinel]])(
    'rejects invalid %s input without touching storage',
    async (provider, value) => {
      const h = makeHarness();
      const result = await setApiKey(h, provider, value);
      expect(result).toEqual({ success: false, error: 'Invalid API key parameters.' });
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
      jest.spyOn(h.nativeKeys, 'save').mockRejectedValueOnce(new Error(sentinel));
    }
    const result = await setApiKey(h, 'antigravity', sentinel);
    expect(result).toEqual({ success: false, error: 'Could not save the API key.' });
    expect(h.nativeKeys.revision('gemini-api')).toBe(0);
    expect(h.invalidateAuthStatusCache).not.toHaveBeenCalled();
    expectPrivate(h, result);
  });

  it('re-reads the physical slot after uncertain deletion', async () => {
    const h = makeHarness({ providerKeysSeed: { antigravity: sentinel } });
    (h.authSecrets.deleteProviderKey as jest.Mock).mockRejectedValueOnce(new Error(sentinel));
    const result = await deleteStoredKey(h, 'antigravity');
    expect(result).toEqual({ success: false, error: 'Could not delete the stored key.' });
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
      expect(JSON.stringify(result)).toContain('This connection does not take a key here');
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
      method: 'auth:getApiKeyStatus', params: {}, correlationId: 'status',
    });
    const { providers } = result.data as { providers: { provider: string }[] };
    expect(providers.filter(({ provider }) =>
      ['antigravity', 'gemini-api', 'antigravity-cli'].includes(provider),
    )).toEqual([expect.objectContaining({
      provider: 'antigravity', hasApiKey: true, keyHint: '•••• only',
    })]);
    expectPrivate(h, result);
  });

  it('keeps registered custom provider ids writable', async () => {
    const h = makeHarness();
    const id = 'custom-sentinel';
    setCustomProviderEntries([CustomProviderEntrySchema.parse({
      id, name: 'Custom', baseUrl: 'http://localhost:8000', lane: 'openai',
    })]);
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
const home = resolveCodexHome();
const save = 'auth:setApiKey';
const remove = 'auth:deleteStoredKey';
const activate = 'auth:activateSavedCodexKey';
const consent = 'auth:setCodexActiveAccountConsent';
const store = { provider: 'codex', apiKey: '  ' + sentinel + ' ', intent: 'store-and-activate' };
const del = { providerId: 'codex' };
const seeded = { providerKeysSeed: { codex: sentinel } };

async function invoke(h: Harness, method: string, params: Record<string, unknown>) {
  const response = await h.rpcHandler.handleMessage({ method, params, correlationId: 'test' });
  expect(response.success).toBe(true);
  expect(JSON.stringify([response, h.providerModels.clearCache.mock.calls,
    ...(['debug', 'info', 'warn', 'error'] as const).map(level => h.logger[level].mock.calls),
  ])).not.toContain(sentinel);
  expect(h.sentry.captureException).not.toHaveBeenCalled();
  expect(h.write).not.toHaveBeenCalled();
  return response.data as CodexCommandResult;
}

async function command(h: Harness, method: string, params: Record<string, unknown>) {
  const { revision } = await h.auth.snapshot(home);
  return invoke(h, method, { expectedRevision: revision, ...params });
}

describe('Codex shared-home commands', () => {
  it.each([['chatgpt', 'A'], ['apiKey', 'F'], ['signedOut', 'H']] as const)(
    'saves once and activates only the host-read slot on %s', async (kind, confirmation) => {
      const h = makeHarness();
      h.account.kind = kind;
      const read = jest.spyOn(h.nativeKeys, 'forCodexActivation');
      expect(await command(h, save, { ...store, confirmation })).toMatchObject({
        success: true, storage: 'saved', activation: 'activated', codexHome: { ptahActivated: true },
      });
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledTimes(1);
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(CODEX_API_KEY_PROVIDER_ID, sentinel);
      expect(read).toHaveBeenCalledWith(1);
      expect(h.codexLogin.loginWithApiKey.mock.calls).toEqual([[home, sentinel]]);
      expect(h.fence).toHaveBeenCalledTimes(1);
      expect((await command(h, activate, { confirmation: 'F' })).success).toBe(false);
      expect(h.codexLogin.loginWithApiKey).toHaveBeenCalledTimes(1);
    },
  );

  it.each([['chatgpt', 'A'], ['apiKey', 'F'], ['signedOut', 'H']] as const)(
    'activates without resaving on %s', async (kind, confirmation) => {
      const h = makeHarness(seeded);
      h.account.kind = kind;
      expect((await command(h, activate, { confirmation })).activation).toBe('activated');
      expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
      expect(h.codexLogin.loginWithApiKey.mock.calls).toEqual([[home, sentinel]]);
    },
  );

  // review follow-up: a missing home takes the same safe store-only path as
  // an unreadable ('unknown') home (TASK_2026_2459_fd52's S1).
  it.each(['unknown', 'homeMissing', 'chatgpt'] as const)('stores without switching %s', async kind => {
    const h = makeHarness();
    h.account.kind = kind;
    expect(await command(h, save, { ...store, intent: 'store-only' })).toMatchObject({
      storage: 'saved', activation: 'unchanged', success: true,
    });
    expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
  });

  it.each([
    [save, store], [save, { ...store, confirmation: 'F' }],
    [save, { ...store, confirmation: 'A', apiKey: ' ' }],
    [save, { ...store, confirmation: 'A', expectedRevision: 0 }],
    [activate, { confirmation: 'H' }], [activate, { confirmation: 'A', apiKey: sentinel }],
    [remove, del], [remove, { ...del, confirmation: 'C' }],
    [consent, { use: true, confirmation: 'E' }], [consent, { use: false }],
  ] as const)('refuses stale or forged %s', async (method, params) => {
    const h = makeHarness(seeded);
    expect((await command(h, method, params)).reason).toBe('confirmation-required');
    expect(h.update).not.toHaveBeenCalled();
    expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
    expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
    expect(h.codexLogin.logout).not.toHaveBeenCalled();
  });

  it.each(['apiKey', 'signedOut'] as const)('refuses store-only on %s', async kind => {
    const h = makeHarness();
    h.account.kind = kind;
    expect((await command(h, save, { ...store, intent: 'store-only' })).reason)
      .toBe('confirmation-required');
    expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
  });

  it('refuses missing, unreadable and unknown activation without login', async () => {
    const h = makeHarness();
    expect((await command(h, activate, { confirmation: 'A' })).reason).toBe('key-missing');
    (h.authSecrets.getProviderKey as jest.Mock).mockRejectedValue(new Error(sentinel));
    expect((await command(h, activate, { confirmation: 'A' })).reason).toBe('key-unreadable');
    h.account.kind = 'unknown';
    expect((await command(h, activate, { confirmation: 'A' })).reason).toBe('confirmation-required');
    expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
  });

  it('blocks a forged E when a saved key exists', async () => {
    const h = makeHarness(seeded);
    h.account.kind = 'apiKey';
    expect((await command(h, consent, { use: true, confirmation: 'E' })).reason)
      .toBe('confirmation-required');
    expect(h.update).not.toHaveBeenCalled();
  });

  it('refuses unconfirmed deletion of an owned key and skips logout if deletion fails', async () => {
    const h = makeHarness(seeded);
    await command(h, activate, { confirmation: 'A' });
    expect((await command(h, remove, { ...del, confirmation: 'I' })).reason)
      .toBe('confirmation-required');
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
    (h.authSecrets.deleteProviderKey as jest.Mock).mockRejectedValueOnce(new Error(sentinel));
    expect((await command(h, remove, { ...del, confirmation: 'C' })).storage).toBe('failed');
    expect(h.codexLogin.logout).not.toHaveBeenCalled();
  });

  it('warns and preserves deletion when the account changes during removal', async () => {
    const h = makeHarness(seeded);
    await command(h, activate, { confirmation: 'A' });
    const original = h.nativeKeys.delete.bind(h.nativeKeys);
    jest.spyOn(h.nativeKeys, 'delete').mockImplementationOnce(async slot => {
      const deleted = await original(slot);
      h.account.kind = 'chatgpt';
      return deleted;
    });
    expect(await command(h, remove, { ...del, confirmation: 'C' })).toMatchObject({
      success: true, storage: 'deleted', logout: 'skipped', reason: 'ownership-unconfirmed',
    });
    expect(h.codexLogin.logout).not.toHaveBeenCalled();
  });

  it.each([save, activate])('serializes duplicate %s on one revision', async method => {
    const h = makeHarness(seeded);
    const { revision } = await h.auth.snapshot(home);
    const run = () => invoke(h, method, {
      ...(method === save ? store : {}), expectedRevision: revision, confirmation: 'A',
    });
    const results = await Promise.all([run(), run()]);
    expect(results.filter(r => r.success)).toHaveLength(1);
    expect(h.authSecrets.setProviderKey).toHaveBeenCalledTimes(method === save ? 1 : 0);
    expect(h.codexLogin.loginWithApiKey).toHaveBeenCalledTimes(1);
  });

  it('blocks the old payer on failed replacement and permits explicit retry', async () => {
    const h = makeHarness(seeded);
    await command(h, activate, { confirmation: 'A' });
    h.codexLogin.loginWithApiKey.mockRejectedValueOnce(new Error(sentinel));
    expect(await command(h, save, { ...store, confirmation: 'F' })).toMatchObject({
      success: true, storage: 'saved', activation: 'failed', reason: 'activation-failed',
    });
    expect(await h.auth.admit(home, 'codex-api')).toBe(false);
    expect((await command(h, activate, { confirmation: 'F' })).success).toBe(true);
    expect(h.authSecrets.setProviderKey).toHaveBeenCalledTimes(1);
  });

  it('reports unconfirmed ownership after marker write failure', async () => {
    const h = makeHarness();
    h.codexLogin.loginWithApiKey.mockImplementationOnce(async () => {
      h.account.kind = 'apiKey';
      h.update.mockRejectedValueOnce(new Error(sentinel));
      return { success: true };
    });
    expect(await command(h, save, { ...store, confirmation: 'A' })).toMatchObject({
      success: true, storage: 'saved', activation: 'unconfirmed', reason: 'ownership-unconfirmed',
    });
    expect(await h.auth.admit(home, 'codex-api')).toBe(false);
  });

  it('stores with no native login capability and refuses standalone activation', async () => {
    const h = makeHarness({ withCodexLogin: false });
    expect(await command(h, save, { ...store, confirmation: 'A' })).toMatchObject({
      success: true, storage: 'saved', activation: 'failed', reason: 'unavailable',
    });
    expect((await command(h, activate, { confirmation: 'A' })).reason).toBe('unavailable');
  });

  it.each([save, remove])('stops after an uncertain %s write', async method => {
    const h = makeHarness(seeded);
    (h.authSecrets[method === save ? 'setProviderKey' : 'deleteProviderKey'] as jest.Mock)
      .mockRejectedValueOnce(new Error(sentinel));
    const result = await command(h, method, method === save
      ? { ...store, confirmation: 'A' } : { ...del, confirmation: 'D' });
    expect(result).toMatchObject({ success: false, storage: 'failed', reason: 'storage-failed' });
    expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
    expect(h.codexLogin.logout).not.toHaveBeenCalled();
  });

  it.each(['ok', 'failed', 'throws'])('deletes before owned logout (%s)', async outcome => {
    const h = makeHarness(seeded);
    await command(h, activate, { confirmation: 'A' });
    if (outcome === 'throws') h.codexLogin.logout.mockRejectedValueOnce(new Error(sentinel));
    if (outcome === 'failed') h.codexLogin.logout.mockResolvedValueOnce({ success: false, error: sentinel });
    expect(await command(h, remove, { ...del, confirmation: 'C' })).toMatchObject({
      success: true, storage: 'deleted', logout: outcome === 'ok' ? 'signed-out' : 'failed',
    });
    expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledTimes(1);
    expect(h.codexLogin.logout.mock.calls).toEqual([[home]]);
  });

  it.each([['apiKey', 'I'], ['unknown', 'I'], ['chatgpt', 'D'], ['signedOut', 'D'], ['homeMissing', 'D']] as const)(
    'deletes locally on %s', async (kind, confirmation) => {
      const h = makeHarness(seeded);
      h.account.kind = kind;
      expect(await command(h, remove, { ...del, confirmation })).toMatchObject({
        storage: 'deleted', logout: confirmation === 'I' ? 'skipped' : 'unchanged',
      });
      expect(h.codexLogin.logout).not.toHaveBeenCalled();
    },
  );

  it('confirms and stops external billing without sign-in or secret mutation', async () => {
    const h = makeHarness();
    h.account.kind = 'apiKey';
    expect((await command(h, consent, { use: true, confirmation: 'E' })).success).toBe(true);
    expect(await h.auth.admit(home, 'codex-api')).toBe(true);
    expect((await command(h, consent, { use: false })).success).toBe(true);
    expect(await h.auth.admit(home, 'codex-api')).toBe(false);
    h.update.mockRejectedValueOnce(new Error(sentinel));
    expect((await command(h, consent, { use: true, confirmation: 'E' })).reason).toBe('consent-failed');
    expect(await h.auth.admit(home, 'codex-api')).toBe(false);
    expect(h.authSecrets.setProviderKey).not.toHaveBeenCalled();
    expect(h.authSecrets.deleteProviderKey).not.toHaveBeenCalled();
    expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
    expect(h.codexLogin.logout).not.toHaveBeenCalled();
  });

  it.each(['antigravity', 'openrouter'])('preserves %s with and without unrelated consent', async provider => {
    for (const extra of [{}, { expectedRevision: 0, confirmation: 'B', intent: 'other' }]) {
      const h = makeHarness();
      expect(await invoke(h, save, { provider, apiKey: sentinel, ...extra })).toEqual({ success: true });
      expect(await invoke(h, remove, { providerId: provider, ...extra })).toEqual({ success: true });
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledTimes(1);
      expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledTimes(1);
      expect(h.probe).not.toHaveBeenCalled();
      expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
      expect(h.codexLogin.logout).not.toHaveBeenCalled();
    }
  });
});
