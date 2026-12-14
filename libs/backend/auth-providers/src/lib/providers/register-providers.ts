/**
 * Provider DI Registrations — consolidated.
 *
 * Previously: 4 copy-pasted blocks at di/register.ts:407-487.
 * Now: one function called once from registerSdkServices.
 *
 * Order of registrations is preserved from the prior inlined state — all
 * provider services MUST be registered before AuthManager resolves, because
 * AuthManager's strategies (ApiKeyStrategy, OAuthProxyStrategy,
 * LocalNativeStrategy, LocalProxyStrategy) depend on these tokens.
 */

import { homedir } from 'node:os';
import { join } from 'node:path';
import {
  DependencyContainer,
  Lifecycle,
  instanceCachingFactory,
} from 'tsyringe';
import {
  Logger,
  TOKENS,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import type { OpenCodeProviderId } from '@ptah-extension/shared';
import {
  resolveCodexNativeBinaryPath,
  SDK_TOKENS,
} from '@ptah-extension/agent-sdk';
import {
  defaultBetterSqlite3Factory,
  PERSISTENCE_TOKENS,
} from '@ptah-extension/persistence-sqlite';
import {
  buildCodexAccountProbeProfile,
  CodexAccountProbe,
  CodexSelectionSnapshot,
  createNodeCodexExecutableProbes,
  type CodexAccountUsageClient,
  type CodexRuntimeRegistrationPorts,
} from '@ptah-extension/codex-runtime';
import { CodexHomeAuthService } from './codex/codex-home-auth.service';
import { CodexHomeCoordinator } from './codex/codex-home-coordinator';
import {
  CodexHomeRegistry,
  type CodexCredentialRevisionReader,
} from './codex/codex-home-registry';
import { CodexAccountRefService } from './codex/codex-account-ref.service';
import { CodexUsageRefResolver } from './codex/codex-usage-ref.resolver';
import { ProviderAccountStore } from '../accounts/provider-account.store';
import type { ApiKeyProxyBinding } from '../auth/auth-strategy.types';
import {
  OpenCodeAuthService,
  OpenCodeTranslationProxy,
  OPENCODE_PROXY_TOKEN_PLACEHOLDER,
} from './opencode';
import { OPENROUTER_PROXY_TOKEN_PLACEHOLDER } from './openrouter';
import { SAKANA_PROXY_TOKEN_PLACEHOLDER } from './sakana';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import {
  CodexAccountUsageService,
  CodexAuthService,
  CodexHomeResolver,
} from './codex';
import {
  OpenRouterAuthService,
  OpenRouterTranslationProxy,
  OpenRouterPricingService,
} from './openrouter';
import { SakanaAuthService, SakanaTranslationProxy } from './sakana';
import {
  OllamaModelDiscoveryService,
  LmStudioTranslationProxy,
  OllamaCloudMetadataService,
} from './local';

/**
 * Register all provider services in the agent-sdk DI container.
 *
 * See function-level header in di/register.ts; this helper is invoked from
 * registerSdkServices at the same call position the four inlined blocks
 * previously occupied.
 */
export function registerProviders(container: DependencyContainer): void {
  if (!container.isRegistered(CodexAccountProbe)) {
    container.register(CodexAccountProbe, {
      useFactory: instanceCachingFactory((c) => {
        const selection = new CodexSelectionSnapshot(
          createNodeCodexExecutableProbes(async () =>
            resolveCodexNativeBinaryPath(),
          ),
        );
        return CodexAccountProbe.forHost({
          spawner: c.resolve<CodexRuntimeRegistrationPorts['spawner']>(
            SDK_TOKENS.SDK_PROCESS_SPAWNER,
          ),
          executable: async () => (await selection.selectForOpen()).selected,
          profileForHome: buildCodexAccountProbeProfile,
        });
      }),
    });
  }
  container.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_AUTH, {
    useFactory: instanceCachingFactory((c) =>
      CodexHomeAuthService.forHost(c),
    ),
  });
  if (
    !container.isRegistered(AUTH_PROVIDERS_TOKENS.SDK_CODEX_USAGE_CLIENT, true)
  ) {
    container.register<CodexAccountUsageClient | null>(
      AUTH_PROVIDERS_TOKENS.SDK_CODEX_USAGE_CLIENT,
      { useFactory: () => null },
    );
  }
  // A factory, not `useClass`: `CodexHomeResolver`'s constructor parameters are
  // test seams that nothing registers, so container construction only ever
  // produced the no-argument instance this factory builds explicitly.
  // `instanceCachingFactory` and not `{ lifecycle: Lifecycle.Singleton }`
  // because tsyringe rejects a lifecycle on a factory provider — the same
  // reasoning recorded in `agent-generation/src/lib/di/register.ts`.
  container.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER, {
    useFactory: instanceCachingFactory(() => new CodexHomeResolver()),
  });
  if (
    !container.isRegistered(
      AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_COORDINATOR,
      true,
    )
  ) {
    container.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_COORDINATOR, {
      useFactory: instanceCachingFactory(
        () =>
          new CodexHomeCoordinator(
            join(homedir(), '.ptah', 'state', 'codex-home-coordination.sqlite'),
            defaultBetterSqlite3Factory,
          ),
      ),
    });
  }
  if (
    !container.isRegistered(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY, true)
  ) {
    container.register(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY, {
      useFactory: instanceCachingFactory(
        (c) =>
          new CodexHomeRegistry(
            c.resolve<CodexHomeResolver>(
              AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER,
            ),
            c.isRegistered(ProviderAccountStore, true) &&
              c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)
              ? c.resolve(ProviderAccountStore)
              : undefined,
            c.resolve<CodexCredentialRevisionReader>(
              AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_COORDINATOR,
            ),
          ),
      ),
    });
  }
  if (!container.isRegistered(CodexUsageRefResolver, true)) {
    container.registerSingleton(CodexUsageRefResolver);
  }
  if (!container.isRegistered(CodexAccountRefService, true)) {
    container.registerSingleton(CodexAccountRefService);
  }
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_CODEX_AUTH,
    { useClass: CodexAuthService },
    { lifecycle: Lifecycle.Singleton },
  );

  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_CODEX_ACCOUNT_USAGE,
    { useClass: CodexAccountUsageService },
    { lifecycle: Lifecycle.Singleton },
  );

  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_AUTH,
    { useClass: OpenRouterAuthService },
    { lifecycle: Lifecycle.Singleton },
  );

  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PROXY,
    { useClass: OpenRouterTranslationProxy },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PRICING,
    { useClass: OpenRouterPricingService },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_SAKANA_AUTH,
    { useClass: SakanaAuthService },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_SAKANA_PROXY,
    { useClass: SakanaTranslationProxy },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_OLLAMA_CLOUD_METADATA,
    { useClass: OllamaCloudMetadataService },
    { lifecycle: Lifecycle.Singleton },
  );

  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_OLLAMA_DISCOVERY,
    { useClass: OllamaModelDiscoveryService },
    { lifecycle: Lifecycle.Singleton },
  );

  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_LM_STUDIO_PROXY,
    { useClass: LmStudioTranslationProxy },
    { lifecycle: Lifecycle.Singleton },
  );
  const subscriptions: ReadonlyArray<{
    providerId: OpenCodeProviderId;
    authToken: symbol;
    proxyToken: symbol;
  }> = [
    {
      providerId: 'opencode-zen',
      authToken: AUTH_PROVIDERS_TOKENS.SDK_OPENCODE_ZEN_AUTH,
      proxyToken: AUTH_PROVIDERS_TOKENS.SDK_OPENCODE_ZEN_PROXY,
    },
    {
      providerId: 'opencode-go',
      authToken: AUTH_PROVIDERS_TOKENS.SDK_OPENCODE_GO_AUTH,
      proxyToken: AUTH_PROVIDERS_TOKENS.SDK_OPENCODE_GO_PROXY,
    },
  ];
  for (const { providerId, authToken, proxyToken } of subscriptions) {
    container.register(authToken, {
      useFactory: instanceCachingFactory(
        (c) =>
          new OpenCodeAuthService(
            providerId,
            c.resolve<IAuthSecretsService>(TOKENS.AUTH_SECRETS_SERVICE),
          ),
      ),
    });
    container.register(proxyToken, {
      useFactory: instanceCachingFactory(
        (c) =>
          new OpenCodeTranslationProxy(
            c.resolve<Logger>(TOKENS.LOGGER),
            providerId,
            c.resolve<OpenCodeAuthService>(authToken),
          ),
      ),
    });
  }
  container.register<readonly ApiKeyProxyBinding[]>(
    AUTH_PROVIDERS_TOKENS.SDK_API_KEY_PROXY_BINDINGS,
    {
      useFactory: instanceCachingFactory<readonly ApiKeyProxyBinding[]>((c) => [
        {
          providerId: 'openrouter',
          proxy: c.resolve(AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PROXY),
          placeholder: OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
        },
        {
          providerId: 'sakana',
          proxy: c.resolve(AUTH_PROVIDERS_TOKENS.SDK_SAKANA_PROXY),
          placeholder: SAKANA_PROXY_TOKEN_PLACEHOLDER,
        },
        ...subscriptions.map(({ providerId, proxyToken }) => ({
          providerId,
          proxy: c.resolve<OpenCodeTranslationProxy>(proxyToken),
          placeholder: OPENCODE_PROXY_TOKEN_PLACEHOLDER,
        })),
      ]),
    },
  );
}
