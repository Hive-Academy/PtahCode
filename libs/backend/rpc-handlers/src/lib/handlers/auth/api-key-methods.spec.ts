/**
 * ApiKeyMethods — Codex API-key branches of `auth:setApiKey` and
 * `auth:deleteStoredKey` (TASK_2026_2425 / issue 1582).
 *
 *   - Storing a non-empty `codex` key pushes it to the Codex App Server via
 *     `codexLogin.loginWithApiKey(resolveCodexHome(), key)`; a failed push still
 *     reports success (the key is stored) with the push error.
 *   - Deleting the `codex` key logs Codex out best-effort; a failed logout only
 *     warns and never fails the delete.
 *   - A host without `codexLogin` and non-Codex providers are unaffected.
 */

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
import type {
  ICodexLoginService,
  ProviderModelsService,
} from '@ptah-extension/auth-providers';
import { resolveCodexHome } from '@ptah-extension/codex-runtime';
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
import { AuthDeleteStoredKeySchema } from '../auth-rpc.schema';
import { ApiKeyMethods, CODEX_API_KEY_PROVIDER_ID } from './api-key-methods';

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

interface Harness {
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

  const methods = new ApiKeyMethods({
    logger: logger as unknown as Logger,
    rpcHandler: rpcHandler as unknown as RpcHandler,
    sentryService: createMockSentryService() as unknown as SentryService,
    configManager: createMockConfigManager() as unknown as ConfigManager,
    authSecretsService: authSecrets as unknown as IAuthSecretsService,
    sdkAdapter: {} as unknown as SdkAgentAdapter,
    scopeResolver: {} as unknown as WorkspaceScopeResolver,
    providerModels: providerModels as unknown as ProviderModelsService,
    connectionChecks: new ConnectionCheckRecorder(),
    invalidateAuthStatusCache,
    ambientCredentials,
    ...(opts.withCodexLogin !== false && {
      codexLogin: codexLogin as unknown as ICodexLoginService,
    }),
  });
  methods.registerSetApiKey();
  methods.registerDeleteStoredKey();

  return {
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

const codexKey = 'private-codex-api-key';

describe('ApiKeyMethods — Codex API key', () => {
  it('uses the dedicated "codex" secret-storage id', () => {
    expect(CODEX_API_KEY_PROVIDER_ID).toBe('codex');
  });

  describe('auth:setApiKey', () => {
    it('stores a codex key and pushes it to the resolved Codex home', async () => {
      const h = makeHarness();

      await expect(setApiKey(h, 'codex', codexKey)).resolves.toEqual({
        success: true,
      });

      expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(
        'codex',
        codexKey,
      );
      expect(h.codexLogin.loginWithApiKey).toHaveBeenCalledTimes(1);
      expect(h.codexLogin.loginWithApiKey).toHaveBeenCalledWith(
        resolveCodexHome(),
        codexKey,
      );
      expect(h.codexLogin.logout).not.toHaveBeenCalled();
      expect(h.providerModels.clearCache).toHaveBeenCalledWith('codex');
      expect(h.invalidateAuthStatusCache).toHaveBeenCalled();
    });

    it('still reports success with the push error when Codex sign-in fails', async () => {
      const h = makeHarness();
      h.codexLogin.loginWithApiKey.mockResolvedValueOnce({
        success: false,
        error: 'Codex rejected the request.',
      });

      await expect(setApiKey(h, 'codex', codexKey)).resolves.toEqual({
        success: true,
        error: 'Codex rejected the request.',
      });
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(
        'codex',
        codexKey,
      );
    });

    it('maps a throwing Codex sign-in to fixed copy without the key', async () => {
      const h = makeHarness();
      h.codexLogin.loginWithApiKey.mockRejectedValueOnce(
        new Error(`boom ${codexKey}`),
      );

      const result = await setApiKey(h, 'codex', codexKey);

      expect(result).toEqual({
        success: true,
        error: 'Could not sign in to Codex with this key.',
      });
      expect(JSON.stringify(result)).not.toContain(codexKey);
    });

    it('stores the key and reports Codex sign-in unavailable without codexLogin', async () => {
      const h = makeHarness({ withCodexLogin: false });

      await expect(setApiKey(h, 'codex', codexKey)).resolves.toEqual({
        success: true,
        error: 'Codex sign-in is unavailable.',
      });
      expect(h.authSecrets.setProviderKey).toHaveBeenCalledWith(
        'codex',
        codexKey,
      );
    });

    it('does not push or log out when a codex key is cleared with blank input', async () => {
      const h = makeHarness({ providerKeysSeed: { codex: codexKey } });

      await expect(setApiKey(h, 'codex', '   ')).resolves.toEqual({
        success: true,
      });

      expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('codex');
      expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
      expect(h.codexLogin.logout).not.toHaveBeenCalled();
    });

    it('never calls Codex for a non-codex provider', async () => {
      const h = makeHarness();

      await expect(setApiKey(h, 'openrouter', 'sk-or-key')).resolves.toEqual({
        success: true,
      });

      expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
      expect(h.codexLogin.logout).not.toHaveBeenCalled();
    });

    it('never logs the codex key', async () => {
      const h = makeHarness();
      h.codexLogin.loginWithApiKey.mockResolvedValueOnce({
        success: false,
        error: 'Codex rejected the request.',
      });

      await setApiKey(h, 'codex', codexKey);

      for (const level of ['debug', 'info', 'warn', 'error'] as const)
        expect(JSON.stringify(h.logger[level].mock.calls)).not.toContain(
          codexKey,
        );
    });
  });

  describe('auth:deleteStoredKey', () => {
    // `codex` is not a registered Anthropic provider id, so the delete schema
    // rejects it today (see the coordinator report). These cases let the id
    // through the schema to cover the Codex logout branch itself.
    let safeParse: jest.SpyInstance;
    beforeEach(() => {
      const original = AuthDeleteStoredKeySchema.safeParse.bind(
        AuthDeleteStoredKeySchema,
      );
      safeParse = jest
        .spyOn(AuthDeleteStoredKeySchema, 'safeParse')
        .mockImplementation((input: unknown) =>
          (input as { providerId?: unknown })?.providerId ===
          CODEX_API_KEY_PROVIDER_ID
            ? { success: true, data: { providerId: CODEX_API_KEY_PROVIDER_ID } }
            : original(input),
        );
    });
    afterEach(() => safeParse.mockRestore());

    it('deletes the codex key and logs Codex out of the resolved home', async () => {
      const h = makeHarness({ providerKeysSeed: { codex: codexKey } });

      await expect(deleteStoredKey(h, 'codex')).resolves.toEqual({
        success: true,
      });

      expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('codex');
      expect(h.codexLogin.logout).toHaveBeenCalledTimes(1);
      expect(h.codexLogin.logout).toHaveBeenCalledWith(resolveCodexHome());
      expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
      expect(h.logger.warn).not.toHaveBeenCalled();
    });

    it('only warns when the Codex logout reports a failure', async () => {
      const h = makeHarness({ providerKeysSeed: { codex: codexKey } });
      h.codexLogin.logout.mockResolvedValueOnce({
        success: false,
        error: 'Codex rejected the request.',
      });

      await expect(deleteStoredKey(h, 'codex')).resolves.toEqual({
        success: true,
      });
      expect(h.logger.warn).toHaveBeenCalledWith(
        'RPC: auth:deleteStoredKey Codex logout failed',
        { error: 'Codex rejected the request.' },
      );
    });

    it('only warns when the Codex logout throws', async () => {
      const h = makeHarness({ providerKeysSeed: { codex: codexKey } });
      h.codexLogin.logout.mockRejectedValueOnce(new Error('spawn failed'));

      await expect(deleteStoredKey(h, 'codex')).resolves.toEqual({
        success: true,
      });
      expect(h.logger.warn).toHaveBeenCalledWith(
        'RPC: auth:deleteStoredKey Codex logout failed',
        { error: 'Codex logout failed.' },
      );
    });

    it('deletes the codex key without throwing when codexLogin is absent', async () => {
      const h = makeHarness({
        withCodexLogin: false,
        providerKeysSeed: { codex: codexKey },
      });

      await expect(deleteStoredKey(h, 'codex')).resolves.toEqual({
        success: true,
      });
      expect(h.authSecrets.deleteProviderKey).toHaveBeenCalledWith('codex');
      expect(h.logger.warn).not.toHaveBeenCalled();
    });

    it('never logs out Codex when deleting another provider key', async () => {
      const h = makeHarness({ providerKeysSeed: { openrouter: 'sk-or-key' } });

      await expect(deleteStoredKey(h, 'openrouter')).resolves.toEqual({
        success: true,
      });
      expect(h.codexLogin.logout).not.toHaveBeenCalled();
      expect(h.codexLogin.loginWithApiKey).not.toHaveBeenCalled();
    });

    it('never logs out Codex when the store fails to delete the codex key', async () => {
      const h = makeHarness({ providerKeysSeed: { codex: codexKey } });
      h.authSecrets.deleteProviderKey.mockRejectedValueOnce(
        new Error('store failed'),
      );

      await expect(deleteStoredKey(h, 'codex')).resolves.toEqual({
        success: false,
        error: 'Could not delete the stored key.',
      });
      expect(h.codexLogin.logout).not.toHaveBeenCalled();
    });
  });
});
