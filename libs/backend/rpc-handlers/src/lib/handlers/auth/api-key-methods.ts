import { withProviderWriteLock } from '../../remote-access';
import type {
  ConfigManager,
  IAuthSecretsService,
  Logger,
  RpcHandler,
  SentryService,
} from '@ptah-extension/vscode-core';
import {
  DEFAULT_PROVIDER_ID,
  getAllAnthropicProviders,
} from '@ptah-extension/agent-sdk';
import type { SdkAgentAdapter } from '@ptah-extension/agent-sdk';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';
import type { NativeApiKeyAccess } from '@ptah-extension/auth-providers';
import type { ProviderModelsService } from '@ptah-extension/auth-providers';
import type { AmbientCredentialInvalidatorPort } from '@ptah-extension/auth-providers-tokens';
import type {
  CodexCommandResult,
  AuthSetApiKeyParams,
  AuthSetApiKeyResult,
  AuthApiKeyStatusEntry,
  AuthDeleteStoredKeyParams,
  AuthDeleteStoredKeyResult,
  AuthGetApiKeyStatusResult,
} from '@ptah-extension/shared';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  isNativeApiKeySlot,
  isNativeApiProviderId,
  isProviderSessionProviderId,
} from '@ptah-extension/shared';
import { resolveRemovedAmbientVar } from './ambient-credential-removal';
import { maskKeyHint } from '../../utils/mask-key-hint';
import type { ConnectionCheckRecorder } from '../../utils/connection-check-recorder';
import {
  ANTIGRAVITY_API_KEY_PROVIDER_ID,
  AuthDeleteStoredKeySchema,
  AuthSetApiKeySchema,
  AuthSetDirectAnthropicApiKeySchema,
  CODEX_API_KEY_PROVIDER_ID,
} from '../auth-rpc.schema';
import { keyStoreReadFailure } from './key-store-read-failure';

export { CODEX_API_KEY_PROVIDER_ID };

export interface ApiKeyMethodsDeps {
  readonly logger: Logger;
  readonly rpcHandler: RpcHandler;
  readonly sentryService: SentryService;
  readonly configManager: ConfigManager;
  readonly authSecretsService: IAuthSecretsService;
  readonly nativeApiKeyAccess: NativeApiKeyAccess;
  readonly sdkAdapter: SdkAgentAdapter;
  readonly scopeResolver: WorkspaceScopeResolver;
  readonly providerModels: ProviderModelsService;
  readonly connectionChecks: ConnectionCheckRecorder;
  readonly invalidateAuthStatusCache: () => void;
  /**
   * Drops a removed credential from AuthManager's ambient capture, so the
   * next configuration cannot authenticate from it (#1715). Absent in a host
   * that has not bound the port; the removal then only loses that
   * invalidation, which is the behaviour that preceded it.
   */
  readonly ambientCredentials?: AmbientCredentialInvalidatorPort;
}

/**
 * Stored API keys: `auth:getStatus`, `auth:setApiKey`, `auth:deleteStoredKey`
 * and `auth:getApiKeyStatus`.
 */
export class ApiKeyMethods {
  private readonly nativeKeys: NativeApiKeyAccess;

  constructor(private readonly deps: ApiKeyMethodsDeps) {
    this.nativeKeys = deps.nativeApiKeyAccess;
  }

  /** Store or delete the direct Anthropic secret without changing the route. */
  registerSetDirectAnthropicApiKey(): void {
    const { authSecretsService, connectionChecks, logger, sentryService } =
      this.deps;
    this.deps.rpcHandler.registerMethod<
      unknown,
      { success: boolean; error?: string }
    >('auth:setDirectAnthropicApiKey', async (raw: unknown) => {
      const parsed = AuthSetDirectAnthropicApiKeySchema.safeParse(raw);
      if (!parsed.success) {
        return { success: false, error: 'Invalid API key request.' };
      }
      try {
        if (parsed.data.apiKey === null) {
          await authSecretsService.deleteCredential('apiKey');
        } else {
          await authSecretsService.setCredential('apiKey', parsed.data.apiKey);
          // Refresh only an active Claude API route; preserve all auth settings and scope overrides.
          if (
            this.deps.scopeResolver.read<string>('authMethod', true) ===
            'apiKey'
          ) {
            try {
              await this.deps.sdkAdapter.reset();
            } catch {
              logger.error(
                'RPC: auth:setDirectAnthropicApiKey adapter refresh failed',
                new Error('Adapter refresh failed'),
              );
              return {
                success: true,
                error: 'API key saved, but the active agent could not refresh.',
              };
            }
          }
        }
        return { success: true };
      } catch (error: unknown) {
        const errorType = error instanceof Error ? error.name : 'unknown';
        logger.error('RPC: auth:setDirectAnthropicApiKey failed', {
          errorType,
        });
        sentryService.captureException(
          new Error(`auth:setDirectAnthropicApiKey failed (${errorType})`),
          { errorSource: 'AuthRpcHandlers.registerSetDirectAnthropicApiKey' },
        );
        return {
          success: false,
          error:
            parsed.data.apiKey === null
              ? 'Could not delete the stored key.'
              : 'Could not save the API key.',
        };
      } finally {
        connectionChecks.clear(ANTHROPIC_DIRECT_PROVIDER_ID);
        this.deps.invalidateAuthStatusCache();
      }
    });
  }

  /**
   * auth:getStatus - Compact auth status for the active Anthropic provider.
   *
   * Lifted from
   * `apps/ptah-electron/src/services/rpc/handlers/config-extended-rpc.handlers.ts`.
   * Distinct from `auth:getAuthStatus` (which returns full provider list +
   * Copilot/Codex/Claude CLI flags); this method is the lightweight check
   * the Electron renderer uses on startup.
   */
  registerGetStatus(): void {
    const { logger, sentryService, configManager, authSecretsService } =
      this.deps;
    this.deps.rpcHandler.registerMethod<
      Record<string, never>,
      { isAuthenticated: boolean; provider: string; hasApiKey: boolean }
    >('auth:getStatus', async () => {
      try {
        const provider = configManager.getWithDefault<string>(
          'anthropicProviderId',
          DEFAULT_PROVIDER_ID,
        );
        const hasApiKey = await authSecretsService.hasProviderKey(provider);
        return { isAuthenticated: hasApiKey, provider, hasApiKey };
      } catch (error) {
        logger.error(
          'RPC: auth:getStatus failed',
          error instanceof Error ? error : new Error(String(error)),
        );
        sentryService.captureException(
          error instanceof Error ? error : new Error(String(error)),
          { errorSource: 'AuthRpcHandlers.registerGetStatus' },
        );
        return {
          isAuthenticated: false,
          provider: DEFAULT_PROVIDER_ID,
          hasApiKey: false,
        };
      }
    });
  }

  /**
   * auth:setApiKey - Store or clear an API key for a provider.
   *
   * Lifted from
   * `apps/ptah-electron/src/services/rpc/handlers/config-extended-rpc.handlers.ts`
   * so all three apps (VS Code, Electron, CLI) consume it via
   * `registerAllRpcHandlers()`. Gemini requires an explicit delete.
   */
  registerSetApiKey(): void {
    const {
      logger,
      sentryService,
      authSecretsService,
      providerModels,
      connectionChecks,
    } = this.deps;
    this.deps.rpcHandler.registerMethod<
      AuthSetApiKeyParams,
      AuthSetApiKeyResult
    >('auth:setApiKey', async (input) => {
      const parsed = AuthSetApiKeySchema.safeParse(input);
      if (!parsed.success) {
        return { success: false, error: 'Invalid API key parameters.' };
      }
      const params = parsed.data;
      if ('expectedKeyRevision' in params) {
        return this.changeCodexKey(params.expectedKeyRevision, params.apiKey);
      }
      if (params.provider === ANTIGRAVITY_API_KEY_PROVIDER_ID) {
        return this.changeGeminiKey(params.apiKey.trim());
      }
      return withProviderWriteLock(params.provider, async () => {
        try {
          try {
            if (params.apiKey?.trim()) {
              await authSecretsService.setProviderKey(
                params.provider,
                params.apiKey,
              );
            } else {
              await authSecretsService.deleteProviderKey(params.provider);
            }
          } finally {
            // A replaced or cleared key makes the last check stale. Cleared after
            // the write (also when it failed), so no check of the old key survives.
            connectionChecks.clear(params.provider);
          }
          providerModels.clearCache(params.provider);
          this.deps.invalidateAuthStatusCache();
          return { success: true };
        } catch (error: unknown) {
          const errorType = error instanceof Error ? error.name : 'unknown';
          logger.error('RPC: auth:setApiKey failed', { errorType });
          sentryService.captureException(
            new Error(`auth:setApiKey failed (${errorType})`),
            { errorSource: 'AuthRpcHandlers.registerSetApiKey' },
          );
          // Fixed copy: a secret-store error can echo the key it was given.
          return {
            success: false,
            error: params.apiKey?.trim()
              ? 'Could not save the API key.'
              : 'Could not delete the stored key.',
          };
        }
      });
    });
  }

  private async changeGeminiKey(
    apiKey?: string,
  ): Promise<AuthDeleteStoredKeyResult> {
    const slot = ANTIGRAVITY_API_KEY_PROVIDER_ID;
    const deleting = apiKey === undefined;
    let success = false;
    try {
      success = deleting
        ? await this.nativeKeys.delete(slot)
        : await this.nativeKeys.save(slot, apiKey);
    } catch {
      // Discard store exceptions entirely, including their names and causes.
      this.deps.logger.error('RPC: Gemini key change failed');
    }
    if (deleting && !success) {
      // A failed delete may have reached the store. Never claim it succeeded.
      // degradation-audit: reported - The failed Gemini delete remains a failure even if the follow-up status probe fails.
      await this.nativeKeys.status('gemini-api').catch(() => undefined);
    }
    if (success || deleting) {
      try {
        this.deps.connectionChecks.clear('gemini-api');
        this.deps.invalidateAuthStatusCache();
        this.deps.providerModels.clearCache('gemini-api');
      } catch {
        // A cache failure cannot undo the store mutation.
        this.deps.logger.warn('RPC: Gemini key cache invalidation failed');
      }
    }
    return success
      ? { success: true }
      : {
          success: false,
          error: deleting
            ? 'Could not delete the stored key.'
            : 'Could not save the API key.',
        };
  }

  registerCodexCommands(): void {
    // Preserve the old response envelope without probing the subscription home.
    const unavailable = async (): Promise<CodexCommandResult> => ({
      success: false,
      reason: 'unavailable',
      storage: 'unchanged',
      activation: 'unchanged',
      logout: 'unchanged',
      codexHome: {
        homeAccount: 'unknown',
        installed: false,
        revision: 0,
        busy: false,
        ptahActivated: false,
        activeAccountConfirmed: false,
        reason: 'stale',
      },
    });
    this.deps.rpcHandler.registerMethod(
      'auth:activateSavedCodexKey',
      unavailable,
    );
    this.deps.rpcHandler.registerMethod(
      'auth:setCodexActiveAccountConsent',
      unavailable,
    );
  }

  // The store increments its revision only after commit. Refuse a second
  // writer while the first still owns the same revision.
  private codexWritePending = false;

  private async changeCodexKey(
    expectedKeyRevision: number,
    apiKey?: string,
  ): Promise<AuthSetApiKeyResult> {
    const id = 'codex-api';
    if (
      this.codexWritePending ||
      expectedKeyRevision !== this.nativeKeys.revision(id)
    ) {
      return {
        success: false,
        reason: 'stale-revision',
        error: 'Refresh the Codex API key status and try again.',
      };
    }

    this.codexWritePending = true;
    let success = false;
    try {
      success =
        apiKey === undefined
          ? await this.nativeKeys.delete('codex')
          : await this.nativeKeys.save('codex', apiKey);
    } catch {
      // Store errors, including their names and causes, can contain the key.
      this.deps.logger.error('RPC: Codex key change failed');
    } finally {
      this.codexWritePending = false;
      // Even an unsuccessful write may have reached the store.
      for (const invalidate of [
        () => this.deps.connectionChecks.clear(id),
        () => this.deps.invalidateAuthStatusCache(),
        () => this.deps.providerModels.clearCache(id),
      ]) {
        try {
          invalidate();
        } catch {
          this.deps.logger.warn('RPC: Codex key cache invalidation failed');
        }
      }
    }
    return success
      ? { success: true }
      : {
          success: false,
          reason: 'storage-failed',
          error:
            apiKey === undefined
              ? 'Could not delete the stored key.'
              : 'Could not save the API key.',
        };
  }

  /**
   * auth:deleteStoredKey - Delete one stored credential without activating, re-scoping or resetting.
   */
  registerDeleteStoredKey(): void {
    const {
      logger,
      sentryService,
      authSecretsService,
      providerModels,
      connectionChecks,
    } = this.deps;
    this.deps.rpcHandler.registerMethod<
      AuthDeleteStoredKeyParams,
      AuthDeleteStoredKeyResult
    >('auth:deleteStoredKey', async (params) => {
      if (params?.providerId === CODEX_API_KEY_PROVIDER_ID) {
        const parsed = AuthDeleteStoredKeySchema.safeParse(params);
        return parsed.success && 'expectedKeyRevision' in parsed.data
          ? this.changeCodexKey(parsed.data.expectedKeyRevision)
          : { success: false, error: 'Invalid API key parameters.' };
      }
      try {
        logger.debug('RPC: auth:deleteStoredKey called', {
          providerId: params?.providerId,
        });

        const parsed = AuthDeleteStoredKeySchema.safeParse(params);
        if (!parsed.success) {
          logger.warn('RPC: auth:deleteStoredKey rejected invalid params');
          return {
            success: false,
            error: 'Unknown provider id',
          };
        }

        const { providerId } = parsed.data;
        if (providerId === ANTIGRAVITY_API_KEY_PROVIDER_ID) {
          return this.changeGeminiKey();
        }
        try {
          if (providerId === ANTHROPIC_DIRECT_PROVIDER_ID) {
            await authSecretsService.setCredential('apiKey', '');
          } else {
            await withProviderWriteLock(providerId, () =>
              authSecretsService.deleteProviderKey(providerId),
            );
          }
          // The key is gone: its last check no longer describes the connection.
          connectionChecks.clear(providerId);
          // AuthManager's ambient capture survives the clean-slate wipe, so
          // without this the next configuration would authenticate from the
          // shell credential the user just removed (#1715). Only when the
          // removed credential is attributable to a variable: this method also
          // accepts secret-storage-only ids (codex, antigravity) that no
          // ambient variable carries.
          const removedVar = resolveRemovedAmbientVar(providerId);
          if (removedVar) {
            this.deps.ambientCredentials?.forgetAmbientCredential([removedVar]);
          }
        } catch {
          // The store may be half-written; forget the check either way.
          connectionChecks.clear(providerId);
          // Secret-store errors can carry credentials; discard their details (D4 / 555).
          logger.error('RPC: auth:deleteStoredKey secret deletion failed');
          return {
            success: false,
            error: 'Could not delete the stored key.',
          };
        }

        try {
          providerModels.clearCache(providerId);
          this.deps.invalidateAuthStatusCache();
        } catch {
          logger.warn('RPC: auth:deleteStoredKey cache invalidation failed');
        }

        return { success: true };
      } catch (error: unknown) {
        // A secret-store error can echo the key: log and report its type only.
        const errorType = error instanceof Error ? error.name : 'unknown';
        logger.error('RPC: auth:deleteStoredKey failed', { errorType });
        sentryService.captureException(
          new Error(`auth:deleteStoredKey failed (${errorType})`),
          { errorSource: 'AuthRpcHandlers.registerDeleteStoredKey' },
        );
        return {
          success: false,
          error: 'Could not delete the stored key.',
        };
      }
    });
  }

  /**
   * auth:getApiKeyStatus - List all providers with their key presence and the
   * masked `keyHint` of each stored key (read path only; see `maskKeyHint`).
   *
   * Shared by all three apps (VS Code, Electron, CLI) via
   * `registerAllRpcHandlers()`; each host's `IAuthSecretsService` reads its own
   * secret store. Each provider's key is read on its own: an unreadable one
   * is listed with `keyUnreadable: true` and the rest still load. Only when no
   * key can be read is it an error with fixed text, never an empty list that
   * would read as "no keys stored".
   */
  registerGetApiKeyStatus(): void {
    const { logger, sentryService, configManager, authSecretsService } =
      this.deps;
    this.deps.rpcHandler.registerMethod<
      Record<string, never>,
      AuthGetApiKeyStatusResult
    >('auth:getApiKeyStatus', async () => {
      const activeProvider = configManager.getWithDefault<string>(
        'anthropicProviderId',
        DEFAULT_PROVIDER_ID,
      );
      // A provider session (e.g. Copilot, Kimi) signs in through its CLI and
      // never holds a stored key, so it has no key row from the registry.
      // Codex and Antigravity DO have one, under an id outside the
      // `AnthropicProvider` registry (#1582) — added below as extra rows.
      const all = getAllAnthropicProviders().filter(
        (p) =>
          !isProviderSessionProviderId(p.id) &&
          !isNativeApiProviderId(p.id) &&
          !isNativeApiKeySlot(p.id) &&
          p.id !== CODEX_API_KEY_PROVIDER_ID,
      );
      const entries: readonly { readonly id: string; readonly name: string }[] =
        [
          ...all,
          { id: CODEX_API_KEY_PROVIDER_ID, name: 'Codex' },
          { id: ANTIGRAVITY_API_KEY_PROVIDER_ID, name: 'Antigravity' },
        ];
      // Read once per provider for presence and hint; values stay in this scope.
      const reads = await Promise.allSettled(
        entries.map((p) => authSecretsService.getProviderKey(p.id)),
      );
      const failures = reads.flatMap((read, index) =>
        read.status === 'rejected'
          ? [{ providerId: entries[index].id, reason: read.reason as unknown }]
          : [],
      );
      if (failures.length > 0 && failures.length === reads.length) {
        throw keyStoreReadFailure(
          logger,
          sentryService,
          'auth:getApiKeyStatus',
          failures[0].reason,
        );
      }
      if (failures.length > 0) {
        // Store errors can carry key material: provider ids and types only.
        logger.warn('RPC: auth:getApiKeyStatus could not read some keys', {
          failures: failures.map(({ providerId, reason }) => ({
            providerId,
            errorType: reason instanceof Error ? reason.name : 'unknown',
          })),
        });
      }
      const providers = entries.map((p, index): AuthApiKeyStatusEntry => {
        const read = reads[index];
        const entry = {
          provider: p.id,
          displayName: p.name,
          isDefault: p.id === activeProvider,
        };
        if (read.status === 'rejected') {
          return { ...entry, hasApiKey: false, keyUnreadable: true };
        }
        const keyHint = maskKeyHint(read.value);
        return {
          ...entry,
          hasApiKey: !!read.value && read.value.length > 0,
          ...(keyHint ? { keyHint } : {}),
        };
      });
      return { providers };
    });
  }
}
