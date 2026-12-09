import { lstat, readdir, stat } from 'node:fs/promises';
import {
  Lifecycle,
  instanceCachingFactory,
  type DependencyContainer,
} from 'tsyringe';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { createEmptyAuthEnv } from '@ptah-extension/shared';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  sharedAmbientEnvSeed,
  type ClaudeIdleUsageProbe,
} from '@ptah-extension/agent-sdk';
import { ProviderEnvResolver } from '../auth/provider-env-resolver';
import { ActiveAuthEnvStore } from '../auth/active-auth-env-store';
import { CompositeAmbientCredentialInvalidator } from '../auth/composite-ambient-credential-invalidator';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import { ProviderAccountStore } from '../accounts/provider-account.store';
import { UsageProfileRootsAdapter } from '../accounts/usage-profile-roots.adapter';
import { ProviderAccountService } from '../accounts/provider-account.service';
import { ProviderAccountActionsService } from '../accounts/provider-account-actions.service';
import {
  accountActionResult,
  ClaudeAccountCommand,
} from '../accounts/claude-account-command';
import {
  ClaudeRouteCertifier,
  type ClaudeRouteCertifierFs,
} from '../accounts/claude-route-certifier';
import { CLAUDE_SETTINGS_MAX_BYTES } from '../accounts/claude-auth-settings-scan';
import { readRegularFileUtf8 } from '../accounts/read-regular-file';
import { ClaudeLoginConsole } from '../accounts/claude-login-console';
import {
  ClaudeAmbientLoginStatusReader,
  NODE_AMBIENT_STATUS_HOST,
} from '../accounts/claude-ambient-login-status';
import type {
  AmbientCredentialInvalidatorPort,
  ClaudeAccountSelectionReader,
  ClaudeUsageProfileRoots,
  ProviderAccountAdmissionPort,
} from '@ptah-extension/auth-providers-tokens';
import { AUTH_PROVIDERS_TOKENS } from './tokens';
import { ProviderModelsService } from '../provider-models.service';
import { AuthManager } from '../auth/auth-manager';
import { ModelResolver } from '../auth/model-resolver';
import { ActiveProviderResolver } from '../auth/active-provider-resolver';
import { WorkspaceProviderProfileResolver } from '../auth/workspace-provider-profile-resolver';
import { WorkspaceLlmResolver } from '../auth/workspace-llm-resolver';
import { ProviderProxyPool } from '../auth/provider-proxy-pool';
import {
  ApiKeyStrategy,
  OAuthProxyStrategy,
  LocalNativeStrategy,
  LocalProxyStrategy,
  CliStrategy,
} from '../auth/strategies';
import { registerProviders } from '../providers/register-providers';
import { OpenRouterPricingService } from '../providers/openrouter';
import { OpenRouterTranslationProxy } from '../providers/openrouter';
import { LmStudioTranslationProxy } from '../providers/local';
import { CuratorProxyManager } from '../auth/curator-proxy-manager';
import { ProviderAuthResolver } from '../auth/provider-auth-resolver';
import { BackgroundTargetResolver } from '../auth/background-target-resolver';
import { DraftVerificationService } from '../auth/draft-verification.service';
import { providerQuotaStore } from '../auth/provider-quota.store';
import { openCodeLiveRoutes } from '../providers/opencode/opencode-live-routes';
import { ProviderOwnerResolver } from '../quota/provider-owner.resolver';
import { PlanLimitLedgerService } from '../quota/plan-limit-ledger.service';
import { PlanCredentialSource } from '../quota/plan-credential.source';
import { PlanUsageService } from '../quota/plan-usage.service';
import { createClaudeCliPlanUsageReader } from '../quota/readers/claude-cli-plan-usage.reader';

export function registerAuthProvidersServices(
  container: DependencyContainer,
  logger: Logger,
): void {
  logger.info('[auth-providers] Registering auth + provider services...');
  container.registerInstance(
    AUTH_PROVIDERS_TOKENS.SDK_AUTH_ENV,
    createEmptyAuthEnv(),
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
    { useClass: ProviderModelsService },
    { lifecycle: Lifecycle.Singleton },
  );
  // OpenCode request routing reads and writes the same versioned persisted
  // catalog as the model picker. Resolved lazily, at the first routed
  // request: nothing is resolved at registration, so registration order
  // does not matter. A resolution failure is caught by the routes and
  // treated as "no saved catalog".
  const providerModels = (): ProviderModelsService =>
    container.resolve<ProviderModelsService>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
    );
  openCodeLiveRoutes.usePersistedCatalog({
    read: (providerId) => providerModels().getPersistedCatalog(providerId),
    write: (providerId, models) =>
      providerModels().savePersistedCatalog(providerId, models),
  });
  // `registerInstance` and not `useClass`: the translation proxies reach the
  // store by import (two of the six are built per provider id at runtime, not
  // by the container), so a container-minted second instance would leave the
  // resolver reading a store nothing ever writes.
  container.registerInstance(
    AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_QUOTA_STORE,
    providerQuotaStore,
  );
  registerProviders(container);
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_API_KEY_STRATEGY,
    { useClass: ApiKeyStrategy },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_OAUTH_PROXY_STRATEGY,
    { useClass: OAuthProxyStrategy },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_LOCAL_NATIVE_STRATEGY,
    { useClass: LocalNativeStrategy },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_LOCAL_PROXY_STRATEGY,
    { useClass: LocalProxyStrategy },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_CLI_STRATEGY,
    { useClass: CliStrategy },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_MODEL_RESOLVER,
    { useClass: ModelResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER,
    { useClass: ActiveProviderResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_PROXY_POOL,
    { useClass: ProviderProxyPool },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
    { useClass: WorkspaceProviderProfileResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  // Provider + model snapshot for one workspace path, for every one-shot
  // workflow (harness, wizard, cron, commit message, curator).
  container.register(
    SDK_TOKENS.SDK_WORKSPACE_LLM_RESOLVER,
    { useClass: WorkspaceLlmResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  // The provider-keyed active auth view (#1715). AuthManager publishes to it;
  // every active-provider reader reads it. Only the writers still touch the
  // `SDK_AUTH_ENV` carrier.
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW,
    { useClass: ActiveAuthEnvStore },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER,
    { useClass: AuthManager },
    { lifecycle: Lifecycle.Singleton },
  );
  // The captured ambient provider environment (#1715). A singleton because
  // the capture must happen once, as early as possible: its guarantee is
  // only as strong as it being earlier than any provider write.
  // The PROCESS-wide seed, not a per-container one. This function runs once
  // per container (`cli-engine/container.ts` builds one per run), and a
  // second capture would read an environment the strategies had already
  // written to — reinstating the provenance bug. `sharedAmbientEnvSeed()`
  // captures on first call and returns that same instance forever.
  container.register(AUTH_PROVIDERS_TOKENS.AMBIENT_ENV_SEED, {
    useValue: sharedAmbientEnvSeed(),
  });
  // The ambient-capture invalidation port (#1715), so a credential-removal
  // handler never has to depend on `AuthManager` or the seed itself.
  //
  // It reaches every live capture. It was an alias for `AuthManager` alone
  // while the seed was additive and unread; B9 made the seed the source of
  // every CLI lane child's provider environment, so a removal that forgot in
  // `AuthManager` only left the seed handing a deleted `ANTHROPIC_API_KEY` to
  // the next opencode or pi child (CodeRabbit Major on PR #1723). Pointing
  // the port at the seed instead would have swapped that leak for the chat
  // one, because a configuration still rebuilds the `AuthEnv` carrier from
  // `AuthManager`'s capture. B11 put the per-scope resolver on the one-shot
  // and chat-session paths, so its own cache joins the fan-out too (#1715,
  // criterion 4/D-036): without this a removal would leave the resolver
  // still handing the deleted credential to a cache hit until something else
  // happened to call `resolve()` for a fresh scope.
  container.register(AUTH_PROVIDERS_TOKENS.AMBIENT_CREDENTIAL_INVALIDATOR, {
    useFactory: instanceCachingFactory<AmbientCredentialInvalidatorPort>(
      (c) =>
        new CompositeAmbientCredentialInvalidator(
          c.resolve<AuthManager>(AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER),
          c.resolve<AmbientCredentialInvalidatorPort>(
            AUTH_PROVIDERS_TOKENS.AMBIENT_ENV_SEED,
          ),
          c.resolve<AmbientCredentialInvalidatorPort>(
            AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
          ),
        ),
    ),
  });
  // The per-scope provider env resolver (#1715). B11 put it on the
  // one-shot and chat-session spawn paths; the legacy `ProviderAuthResolver`
  // still serves the lane/background/probe paths B13 has not yet migrated.
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
    { useClass: ProviderEnvResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_DRAFT_VERIFICATION,
    { useClass: DraftVerificationService },
    { lifecycle: Lifecycle.Singleton },
  );
  // Draft verification is required on every host, including VS Code, which
  // never registers the memory curator. Register the resolver's complete proxy
  // graph here; none of these lazy registrations starts a proxy server.
  registerCuratorAuthServices(container, logger);
  registerPlanLimitServices(container);
  registerProviderAccountServices(container);

  container.register(SDK_TOKENS.PRICING_PROVIDER, {
    useFactory: instanceCachingFactory((c) =>
      c.resolve<OpenRouterPricingService>(
        AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PRICING,
      ),
    ),
  });

  logger.info('[auth-providers] Services registered');

  warmupPricing(container, logger);
  wireTierChangeInvalidation(container, logger);
}

/**
 * Closes the D-071 follow-up a code review on #1715/PR-3 found: without this,
 * a `ProviderModelsService.applyPersistedTiers` change (a Settings tier-map
 * edit) is invisible to `ProviderEnvResolver`'s per-scope cache until
 * something else invalidates that entry (provider switch, credential
 * reconfigure, new session) — a staleness window that did not exist before
 * B11 added caching, since the pre-B11 chat/one-shot env was rebuilt fresh on
 * every query.
 *
 * Wired here, post-construction, rather than through either constructor:
 * `ProviderEnvResolver` already injects `ProviderModelsService`, so having
 * `ProviderModelsService` inject `ProviderEnvResolver` (or anything that
 * resolves it, including `AMBIENT_CREDENTIAL_INVALIDATOR`) back would be a
 * real DI cycle, not just an assumed one.
 */
function wireTierChangeInvalidation(
  container: DependencyContainer,
  logger: Logger,
): void {
  try {
    const providerModels = container.resolve<ProviderModelsService>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS,
    );
    const providerEnvResolver = container.resolve<ProviderEnvResolver>(
      AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER,
    );
    providerModels.onTiersApplied(() => providerEnvResolver.invalidate());
    // A tier edit changes the carrier, so the active view republishes it.
    // Resolved inside the listener: AuthManager is not built at wiring time.
    // A failure is logged, not thrown: it must not abort the tier apply that
    // fired it, and the next configure publishes the view again anyway.
    providerModels.onTiersApplied(() => {
      try {
        container
          .resolve<AuthManager>(AUTH_PROVIDERS_TOKENS.SDK_AUTH_MANAGER)
          .republishActiveAuthEnvView();
      } catch (error: unknown) {
        logger.warn(
          `[auth-providers] Active auth view republish skipped: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    });
  } catch (error: unknown) {
    logger.warn(
      `[auth-providers] Tier-change cache invalidation wiring skipped: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

/** Read-only fs of the certifier (D14 note 1): UTF-8 reads, typed dir entries, `stat` follows links. */
const certifierFs: ClaudeRouteCertifierFs = {
  // Regular files only and a size limit: a FIFO at a settings path must not block the scan.
  readFile: (path) => readRegularFileUtf8(path, CLAUDE_SETTINGS_MAX_BYTES),
  lstat: (path) => lstat(path),
  readdir: (path) => readdir(path, { withFileTypes: true }),
  stat: (path) => stat(path),
};

function registerProviderAccountServices(container: DependencyContainer): void {
  container.register(ClaudeAccountCommand, {
    useFactory: instanceCachingFactory(
      (c) =>
        new ClaudeAccountCommand(
          c.resolve(SDK_TOKENS.SDK_CLI_DETECTOR),
          c.resolve(SDK_TOKENS.SDK_PROCESS_SPAWNER),
        ),
    ),
  });
  // Not decorated: the host (process env and clock) is a runtime value, not a token.
  container.register(ClaudeAmbientLoginStatusReader, {
    useFactory: instanceCachingFactory(
      (c) =>
        new ClaudeAmbientLoginStatusReader(
          c.resolve(ClaudeAccountCommand),
          NODE_AMBIENT_STATUS_HOST,
          c.resolve<Logger>(TOKENS.LOGGER),
        ),
    ),
  });
  // Neither class is decorated: the platform is a runtime value, not a token.
  container.register(ClaudeRouteCertifier, {
    useFactory: instanceCachingFactory(
      (c) =>
        new ClaudeRouteCertifier(
          c.resolve(ClaudeAccountCommand),
          process.platform,
          certifierFs,
          c.isRegistered(TOKENS.LOGGER, true)
            ? c.resolve<Logger>(TOKENS.LOGGER)
            : null,
        ),
    ),
  });
  container.register(ClaudeLoginConsole, {
    useFactory: instanceCachingFactory(
      (c) =>
        new ClaudeLoginConsole(
          c.resolve(SDK_TOKENS.SDK_PROCESS_SPAWNER),
          process.platform,
        ),
    ),
  });
  container.register(
    ProviderAccountStore,
    {
      useClass: ProviderAccountStore,
    },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(AUTH_PROVIDERS_TOKENS.SDK_CLAUDE_USAGE_PROFILE_ROOTS, {
    useFactory: instanceCachingFactory<ClaudeUsageProfileRoots>((c) =>
      c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)
        ? new UsageProfileRootsAdapter(c.resolve(ProviderAccountStore))
        : {
            listActiveRoots: async () => [],
            listSignedInAccounts: async () => [],
          },
    ),
  });
  container.register(
    ProviderAccountService,
    {
      useClass: ProviderAccountService,
    },
    { lifecycle: Lifecycle.Singleton },
  );
  // Hosts without account storage refuse every admission with a typed code
  // and summary, so optional consumers construct and fail closed.
  function storagelessProviderAccountAdmission(): ProviderAccountAdmissionPort {
    const refusal = (code: 'unavailable-storage' | 'conflict') => ({
      code,
      summary: accountActionResult(code).summary,
    });
    return {
      admitClaudeRoute: async () => refusal('unavailable-storage'),
      releaseReservation: async () => refusal('conflict'),
      retainUnresolvedReservation: async () => refusal('conflict'),
    };
  }
  // Registration stays unconditional: Electron registers this module before
  // SQLITE_CONNECTION. VS Code never registers the connection at all, and the
  // service constructor requires it, so resolve the service only when the
  // connection exists. Without the connection the factories hand out the
  // fail-closed port above (and the default-route reader below) instead of
  // throwing inside the factory.
  container.register(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ADMISSION, {
    useFactory: instanceCachingFactory<ProviderAccountAdmissionPort>((c) =>
      c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)
        ? c.resolve(ProviderAccountService)
        : storagelessProviderAccountAdmission(),
    ),
  });
  // Without storage no named account can be stored, so the stored selection
  // is the default route.
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_SELECTION_READER,
    {
      useFactory: instanceCachingFactory<ClaudeAccountSelectionReader>((c) =>
        c.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)
          ? c.resolve(ProviderAccountService)
          : {
              readStoredSelection: async () => ({
                profileId: null,
                revision: -1,
              }),
            },
      ),
    },
  );
  container.register(
    ProviderAccountActionsService,
    {
      useClass: ProviderAccountActionsService,
    },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ACCOUNT_ACTIONS, {
    useFactory: instanceCachingFactory((c) =>
      c.resolve(ProviderAccountActionsService),
    ),
  });
}

export function registerCuratorAuthServices(
  container: DependencyContainer,
  logger: Logger,
): void {
  // Electron and CLI also call this from their curator setup. Re-registering
  // singletons would replace live resolver/proxy instances, so keep this
  // shared graph intact when the required auth phase already supplied it.
  if (
    container.isRegistered(SDK_TOKENS.SDK_PROVIDER_AUTH_RESOLVER) &&
    container.isRegistered(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_PROXY_MANAGER)
  )
    return;

  logger.info('[auth-providers] Registering curator auth services...');

  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_CURATOR_OPENROUTER_PROXY,
    { useClass: OpenRouterTranslationProxy },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.SDK_CURATOR_LM_STUDIO_PROXY,
    { useClass: LmStudioTranslationProxy },
    { lifecycle: Lifecycle.Singleton },
  );

  // The final numeric constructor argument is a test-only TTL override, not
  // a DI dependency. A factory preserves its default with decorator metadata
  // enabled too (tsyringe otherwise attempts to resolve Number).
  container.register(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_PROXY_MANAGER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new CuratorProxyManager(
          c.resolve(TOKENS.LOGGER),
          c.resolve(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_OPENROUTER_PROXY),
          c.resolve(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_LM_STUDIO_PROXY),
        ),
    ),
  });
  container.register(
    SDK_TOKENS.SDK_PROVIDER_AUTH_RESOLVER,
    { useClass: ProviderAuthResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    SDK_TOKENS.SDK_BACKGROUND_TARGET_RESOLVER,
    { useClass: BackgroundTargetResolver },
    { lifecycle: Lifecycle.Singleton },
  );

  logger.info('[auth-providers] Curator auth services registered');
}

/**
 * Plan-limit services (TASK_2026_596). All four resolve lazily: on every host
 * `registerSdkServices` runs AFTER this function, and it registers the
 * agent-sdk tokens they depend on (`SDK_SESSION_QUOTA_PROBE`,
 * `SDK_SESSION_PLAN_LIMIT_REGISTRY`). Nothing here resolves anything.
 */
function registerPlanLimitServices(container: DependencyContainer): void {
  container.register(
    AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER,
    { useClass: ProviderOwnerResolver },
    { lifecycle: Lifecycle.Singleton },
  );
  container.register(
    AUTH_PROVIDERS_TOKENS.PLAN_CREDENTIAL_SOURCE,
    { useClass: PlanCredentialSource },
    { lifecycle: Lifecycle.Singleton },
  );
  // A factory for the same reason as the curator proxy manager: the trailing
  // clock parameter is a test seam, not a DI dependency.
  container.register(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new PlanLimitLedgerService(
          c.resolve(TOKENS.LOGGER),
          c.resolve(PLATFORM_TOKENS.STATE_STORAGE),
          c.resolve(SDK_TOKENS.SDK_SESSION_PLAN_LIMIT_REGISTRY),
          c.resolve(AUTH_PROVIDERS_TOKENS.PROVIDER_OWNER_RESOLVER),
          c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_QUOTA_STORE),
        ),
    ),
  });
  // A factory for the same reason: the trailing clock is a test seam.
  container.register(AUTH_PROVIDERS_TOKENS.PLAN_USAGE_SERVICE, {
    useFactory: instanceCachingFactory(
      (c) =>
        new PlanUsageService(
          c.resolve(TOKENS.LOGGER),
          c.resolve(AUTH_PROVIDERS_TOKENS.PLAN_LIMIT_LEDGER),
          c.resolve(AUTH_PROVIDERS_TOKENS.PLAN_CREDENTIAL_SOURCE),
          c.resolve(SDK_TOKENS.SDK_SESSION_QUOTA_PROBE),
          c.resolve(AUTH_PROVIDERS_TOKENS.SDK_CODEX_ACCOUNT_USAGE),
          Date.now,
          createClaudeCliPlanUsageReader(
            c.resolve(TOKENS.LOGGER),
            () => c.resolve<ClaudeIdleUsageProbe>(SDK_TOKENS.SDK_CLAUDE_IDLE_USAGE_PROBE),
          ),
        ),
    ),
  });
}

function warmupPricing(container: DependencyContainer, logger: Logger): void {
  try {
    const pricing = container.resolve<OpenRouterPricingService>(
      AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_PRICING,
    );
    pricing.warmup();
  } catch (error: unknown) {
    logger.warn(
      `[auth-providers] OpenRouter pricing warmup skipped: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
