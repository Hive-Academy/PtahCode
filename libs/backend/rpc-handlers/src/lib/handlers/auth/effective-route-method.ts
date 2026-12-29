import { z } from 'zod';
import type { ClaudeAmbientLoginStatusReader } from '@ptah-extension/auth-providers';
import {
  getProviderSessionProfile,
  isGeminiConnectionId,
  PROVIDER_SESSION_PROVIDER_IDS,
} from '@ptah-extension/shared';
import { RpcUserError } from '@ptah-extension/vscode-core';
import type {
  ConfigManager,
  Logger,
  RpcHandler,
} from '@ptah-extension/vscode-core';
import { resolveEffectiveAuthRoute } from '@ptah-extension/auth-providers';
import type { ModelResolver } from '@ptah-extension/auth-providers';
import { resolveAuthProviderKey } from '@ptah-extension/platform-core';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';
import type {
  AuthGetEffectiveRouteResult,
  ConnectionCheckRecord,
  EffectiveRouteProvider,
  NativeApiKeyStatus,
} from '@ptah-extension/shared';
import type { ConnectionCheckRecorder } from '../../utils/connection-check-recorder';
import { resolveScopeFromKey } from '../setting-scope';
import { CODEX_PROVIDER_ID } from './auth-provider-ids';
import type { AuthStatusCache } from './auth-status-cache';

function geminiStatus(
  installed: boolean,
  key: NativeApiKeyStatus,
  check?: ConnectionCheckRecord,
): EffectiveRouteProvider['status'] {
  if (!installed) return 'not-installed';
  if (key.status === 'missing') return 'needs-key';
  if (key.status !== 'saved') return 'unauthenticated';
  if (check?.status === 'verified') return 'connected';
  if (check && check.reason !== 'authentication-deferred') return 'unauthenticated';
  return 'authentication-deferred';
}

export interface EffectiveRouteMethodDeps {
  readonly logger: Logger;
  readonly rpcHandler: RpcHandler;
  readonly configManager: ConfigManager;
  readonly scopeResolver: WorkspaceScopeResolver;
  readonly connectionChecks: ConnectionCheckRecorder;
  readonly statusCache: AuthStatusCache;
  readonly ambientLogin?: Pick<ClaudeAmbientLoginStatusReader, 'read'>;
  readonly invalidateAuthStatusCache: () => void;
  readonly modelResolver?: ModelResolver;
}

/** `auth:getEffectiveRoute`. */
export class EffectiveRouteMethod {
  constructor(private readonly deps: EffectiveRouteMethodDeps) {}

  /** Read-only route snapshot composed from the existing status sources. */
  registerGetEffectiveRoute(): void {
    const {
      logger,
      rpcHandler,
      configManager,
      scopeResolver,
      connectionChecks,
      statusCache,
    } = this.deps;
    const paramsSchema = z.object({ refresh: z.boolean().optional() }).strict();
    const statusSchema = z.object({
      codexAuthenticated: z.boolean().optional(),
      codexTokenStale: z.boolean().optional(),
      codexHomeMissing: z.boolean().optional(),
      nativeApiKeyStatus: z.object({
        'gemini-api': z.union([
          z.object({
            status: z.literal('saved'),
            // degradation-audit: optional-capability - Zod drops an invalid masked hint while preserving the saved key status.
            keyHint: z.string().regex(/^•••• .{4}$/u).optional().catch(undefined),
          }),
          z.object({ status: z.enum(['missing', 'unreadable', 'disabled']) }),
        ]).optional(),
      }).optional(),
      providerSessionStatus: z
        .record(
          z.string(),
          z.object({
            installed: z.boolean(),
            authenticated: z.boolean(),
            authenticationCheckedOnOpen: z.literal(true).optional(),
          }),
        )
        .optional(),
    });
    const providersSchema = z.object({
      providers: z.array(
        z.object({
          name: z.string(),
          authType: z.enum(['apiKey', 'oauth', 'cli', 'none']),
          hasApiKey: z.boolean(),
          isLocal: z.boolean(),
          requiresProxy: z.boolean(),
        }),
      ),
    });
    rpcHandler.registerMethod(
      'auth:getEffectiveRoute',
      async (raw: unknown): Promise<AuthGetEffectiveRouteResult> => {
        const params = paramsSchema.safeParse(raw ?? {});
        if (!params.success)
          throw new RpcUserError(
            'Invalid effective route request',
            'INVALID_PARAMS',
          );
        try {
          if (params.data.refresh) this.deps.invalidateAuthStatusCache();
          const generation = statusCache.generation;
          const activePath = scopeResolver.getActivePath();
          // Do not normalize: an unset/invalid stored method is a resolver blocker.
          const storedAuthMethodDiagnostic =
            scopeResolver.read<string>('authMethod', true) ?? null;
          const anthropicProviderId =
            scopeResolver.read<string>('anthropicProviderId', true) ?? null;
          const defaultProvider =
            configManager.get<string>('llm.defaultProvider') ?? null;
          const storedAuthMethodScope = resolveScopeFromKey(
            scopeResolver.effectiveKey('authMethod', true),
            'authMethod',
          ).scope;
          const fromCache =
            statusCache.getFresh(statusCache.cacheKey({})) !== undefined;
          // Reuse the registered status paths, including their coalescing and probe ceilings.
          const [authResponse, providerResponse, claudeLogin] = await Promise.all([
            rpcHandler.handleMessage({
              method: 'auth:getAuthStatus',
              params: {},
              correlationId: 'effective-route-auth',
            }),
            rpcHandler.handleMessage({
              method: 'llm:getProviderStatus',
              params: {},
              correlationId: 'effective-route-providers',
            }),
            this.deps.ambientLogin?.read({ refresh: params.data.refresh }),
          ]);
          const auth = statusSchema.safeParse(authResponse.data);
          const catalogue = providersSchema.safeParse(providerResponse.data);
          if (
            !authResponse.success ||
            !providerResponse.success ||
            !auth.success ||
            !catalogue.success
          ) {
            throw new RpcUserError(
              'Unable to read authentication status',
              'AUTH_REQUIRED',
            );
          }
          if (
            generation !== statusCache.generation ||
            activePath !== scopeResolver.getActivePath()
          ) {
            throw new RpcUserError(
              'Authentication changed during the check; refresh the route',
              'AUTH_REQUIRED',
            );
          }
          const claudeStatus: EffectiveRouteProvider['status'] =
            claudeLogin?.state === 'connected'
              ? 'connected'
              : claudeLogin?.state === 'signed-out'
                ? 'unauthenticated'
                : claudeLogin?.reason === 'cli-missing'
                  ? 'not-installed'
                  : 'unknown';
          const providers: EffectiveRouteProvider[] = catalogue.data.providers
            .filter((provider) => !isGeminiConnectionId(provider.name))
            .map((provider) => {
              if (provider.name === CODEX_PROVIDER_ID) {
                return {
                  id: provider.name,
                  type: 'oauth',
                  status: auth.data.codexHomeMissing
                    ? 'missing'
                    : auth.data.codexAuthenticated && !auth.data.codexTokenStale
                      ? 'connected'
                      : 'unauthenticated',
                };
              }
              if (
                provider.name === 'claude-cli' ||
                provider.authType === 'cli'
              ) {
                return {
                  id: provider.name,
                  type: 'cli',
                  status: provider.name === 'claude-cli' ? claudeStatus : statusCache.claudeCliHealth
                    ? statusCache.claudeCliHealth.available
                      ? 'connected'
                      : 'missing'
                    : 'unknown',
                };
              }
              if (provider.authType === 'apiKey') {
                return {
                  id: provider.name,
                  type: 'apiKey',
                  status: provider.hasApiKey ? 'connected' : 'needs-key',
                };
              }
              if (provider.authType === 'oauth') {
                return {
                  id: provider.name,
                  type: 'oauth',
                  status: 'unknown',
                };
              }
              return {
                id: provider.name,
                type: provider.isLocal
                  ? provider.requiresProxy
                    ? 'local-proxy'
                    : 'local-native'
                  : 'unknown',
                // A key-optional provider with a stored key (Ollama Cloud
                // direct) is keyed like an apiKey route; without one the host
                // still cannot check it.
                status: provider.hasApiKey ? 'connected' : 'skipped',
              };
            });
          // Only installation is shared between the two agy connections.
          for (const id of PROVIDER_SESSION_PROVIDER_IDS) {
            if (id === 'gemini-api') {
              const agy = auth.data.providerSessionStatus?.['antigravity'];
              if (!agy) continue;
              const key = auth.data.nativeApiKeyStatus?.[id] ?? { status: 'disabled' };
              providers.push({
                id,
                type: 'apiKey',
                // Status only: remote devices may call this method, so never return the key hint.
                nativeApiKeyStatus: key.status === 'saved' ? { status: 'saved' } : { status: key.status },
                status: geminiStatus(agy.installed, key, connectionChecks.get(id)),
              });
              continue;
            }
            const profile = getProviderSessionProfile(id);
            const row = profile
              ? auth.data.providerSessionStatus?.[profile]
              : undefined;
            if (!row || providers.some((provider) => provider.id === id)) {
              continue;
            }
            providers.push({
              id,
              type: 'cli',
              status: !row.installed
                ? 'not-installed'
                : row.authenticationCheckedOnOpen
                  ? 'unknown'
                  : row.authenticated ? 'connected' : 'unauthenticated',
            });
          }
          if (!providers.some((provider) => provider.id === 'claude-cli')) {
            providers.push({
              id: 'claude-cli',
              type: 'cli',
              status: claudeStatus,
            });
          }
          const effective = resolveEffectiveAuthRoute(
            {
              authMethod: storedAuthMethodDiagnostic,
              anthropicProviderId,
              defaultProvider,
            },
            providers,
          );
          // Reading the route never records an explicit connection check.
          const providersWithChecks = providers.map((provider) => {
            const lastCheck = connectionChecks.get(provider.id);
            const requiresConfirmedSignIn =
              provider.id === 'claude-cli' || getProviderSessionProfile(provider.id) !== undefined;
            if (requiresConfirmedSignIn && lastCheck?.status === 'verified' && provider.status !== 'connected') {
              return provider;
            }
            return lastCheck ? { ...provider, lastCheck } : provider;
          });
          const authKey = resolveAuthProviderKey(
            storedAuthMethodDiagnostic ?? '',
            anthropicProviderId ?? '',
          );
          const selected = scopeResolver.read<unknown>(
            `provider.${authKey}.selectedModel`,
            true,
          );
          let resolvedModel: AuthGetEffectiveRouteResult['resolvedModel'] = {
            kind: 'unresolved',
          };
          if (effective.route !== 'unresolved' && this.deps.modelResolver) {
            // Use the runtime's resolver, including dated-model remapping and provider defaults.
            const model = this.deps.modelResolver.resolve(
              typeof selected === 'string' && selected ? selected : 'default',
            );
            if (model === 'opus' || model === 'sonnet' || model === 'haiku') {
              resolvedModel = { kind: 'tier', tier: model };
            } else if (model && model !== 'default') {
              resolvedModel = { kind: 'model', id: model };
            }
            // 'default' remains SDK-selected, so no concrete identity is claimed.
          }
          return {
            ...effective,
            resolvedAuthModality:
              effective.route === 'oauth-proxy'
                ? effective.driverProviderId === 'codex-api'
                  ? 'api-key'
                  : 'oauth'
                : effective.route === 'local-native' ||
                    effective.route === 'local-proxy'
                  ? 'local'
                  : effective.route === 'unresolved'
                    ? 'unknown'
                    : effective.route,
            resolvedModel,
            storedAuthMethodDiagnostic,
            storedAuthMethodScope,
            providers: providersWithChecks,
            // These status sources prove configuration/installation, not a successful inference request.
            // Never manufacture connection timestamps from credential presence or cache age.
            lastSuccessfulProbeAt: null,
            lastFailedProbeAt: null,
            probedAt: new Date().toISOString(),
            fromCache,
          };
        } catch (error: unknown) {
          if (error instanceof RpcUserError) throw error;
          logger.warn('Unable to read the effective route', {
            errorType: error instanceof Error ? 'Error' : 'unknown',
          });
        }
        // Do not attach the status reader's potentially sensitive error as a cause.
        throw new Error('Unable to read the effective route');
      },
    );
  }
}
