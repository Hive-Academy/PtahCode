/**
 * Authentication Manager - Thin Orchestrator
 *
 * Replaced the ~1000-line god class with a strategy-based orchestrator.
 * All authentication logic lives in 5 strategy classes under auth/strategies/.
 *
 * This class is responsible ONLY for:
 * 1. Concurrency guard (one configuration at a time)
 * 2. Clean slate (forget the configured env and tiers before each reconfiguration)
 * 3. Strategy selection via resolveStrategy()
 * 4. Delegating to the selected strategy's configure() method
 * 5. Tracking the active strategy for teardown
 * 6. Environment summary logging
 *
 * Existing callers may omit the operation context:
 * - configureAuthentication(rawAuthMethod: string): Promise<AuthResult>
 * - clearAuthentication(): void
 */

import { injectable, inject } from 'tsyringe';
import {
  Logger,
  TOKENS,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import type { AuthEnv, AuthStrategyType } from '@ptah-extension/shared';
import {
  PROVIDER_IDENTITY_ENV_VARS,
  formatRedactedEnv,
  redactResolvedEnv,
  resolveStrategy,
  type LegacyAuthMethod,
} from '@ptah-extension/shared';
import {
  authOperationContextSchema,
  type AuthConfigureContext,
  type AuthOperationContext,
  type IAuthStrategy,
} from './auth-strategy.types';
import { SdkError } from '@ptah-extension/agent-sdk';
import {
  isNativeRuntimeAuthIntent,
  nativeRuntimeOwnedDetail,
} from './codex-native-runtime-refusal';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import type { ProviderModelsService } from '../provider-models.service';
import type {
  AmbientEnvSeed,
  IAuthEnvProvider,
  IProviderEnvResolver,
} from '@ptah-extension/agent-sdk';
import {
  getAnthropicProvider,
  ANTHROPIC_DIRECT_PROVIDER_ID,
} from '@ptah-extension/shared';
import { normalizeAuthMethod } from './auth-method.utils';
import {
  ActiveProviderResolver,
  createAuthCredentialProbe,
  type ActiveAuth,
  type AuthCredentialProbe,
} from './active-provider-resolver';
import { ClaudeAmbientLoginStatusReader } from '../accounts/claude-ambient-login-status';
import type { ActiveAuthEnvStore } from './active-auth-env-store';

export interface AuthResult {
  configured: boolean;
  details: string[];
  errorMessage?: string;
}

export interface AuthConfig {
  method: 'apiKey' | 'claudeCli' | 'thirdParty';
}

/** The user's own auth variables handed to a strategy as `envSnapshot`. */
type AmbientAuthEnv = NonNullable<AuthConfigureContext['envSnapshot']>;

/** What {@link AuthManager.configuredEnv} reports while nothing is configured. */
const NO_AUTH_ENV: Readonly<AuthEnv> = Object.freeze({});

/**
 * Manages SDK authentication setup and validation.
 *
 * Delegates all provider-specific logic to IAuthStrategy implementations.
 *
 * Writes no shared or process-global state (#1715, B14d): the configured
 * provider's env is the strategy's returned `providerEnv` plus the active
 * tier values `ProviderModelsService` owns, published as that provider's
 * active-view entry. The ambient capture is the startup `AmbientEnvSeed`.
 */
@injectable()
export class AuthManager implements IAuthEnvProvider {
  private readonly authFlights = new Map<string, Promise<AuthResult>>();
  private configInProgress: Promise<AuthResult> | null = null;
  private activeStrategy: IAuthStrategy | null = null;

  /**
   * The provider the active view is configured for: set when a configuration
   * succeeds, `null` while one runs, after a failed one and after
   * {@link clearAuthentication}.
   */
  private configuredAuth: ActiveAuth | null = null;

  /**
   * The `providerEnv` the configuration of {@link configuredAuth} returned,
   * frozen. Empty whenever {@link configuredAuth} is `null`. A tier edit
   * republishes it with the new tier values.
   */
  private configuredProviderEnv: Readonly<AuthEnv> = NO_AUTH_ENV;

  /**
   * Bumped by every clean slate (a configure start or
   * {@link clearAuthentication}), so a configuration can tell whether its own
   * result is still wanted by the time the strategy resolves.
   *
   * {@link configureAuthentication} serialises configurations against each
   * other, but {@link clearAuthentication} is synchronous and takes no part in
   * that mutex — `SdkAgentAdapter.dispose()` can call it in the middle of an
   * `await strategy.configure()`. Without this counter the result would
   * publish the just-cleared base URL and token again (CodeRabbit on
   * PR #1723).
   */
  private authGeneration = 0;

  /** Credential state for the default auth method when none is configured. */
  private readonly credentialProbe: AuthCredentialProbe;

  /** Strategy registry: maps AuthStrategyType to the injected strategy instance */
  private readonly strategyRegistry: ReadonlyMap<
    AuthStrategyType,
    IAuthStrategy
  >;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: ProviderModelsService,
    /**
     * The process-wide ambient capture (#1715, D-036). The only source of a
     * strategy's `envSnapshot`; it honours every credential removal.
     */
    @inject(AUTH_PROVIDERS_TOKENS.AMBIENT_ENV_SEED)
    private readonly ambientSeed: Pick<AmbientEnvSeed, 'value'>,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_API_KEY_STRATEGY)
    apiKeyStrategy: IAuthStrategy,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_OAUTH_PROXY_STRATEGY)
    oauthProxyStrategy: IAuthStrategy,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_LOCAL_NATIVE_STRATEGY)
    localNativeStrategy: IAuthStrategy,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_LOCAL_PROXY_STRATEGY)
    localProxyStrategy: IAuthStrategy,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CLI_STRATEGY)
    cliStrategy: IAuthStrategy,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER)
    private readonly activeProviderResolver: ActiveProviderResolver,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    authSecrets: Pick<IAuthSecretsService, 'getCredential'>,
    @inject(ClaudeAmbientLoginStatusReader)
    ambientLogin: Pick<ClaudeAmbientLoginStatusReader, 'read'>,
    /**
     * Invalidated on every successful configure (#1715, criterion 4/D-036):
     * entries are keyed by scope AND provider id, so a provider switch is
     * already self-invalidating, but re-saving a credential or base URL for
     * the SAME provider id is not — without this a cached resolution would
     * keep serving the value it captured before the new configure.
     * Optional so a minimal test double that does not register the
     * per-scope resolver still constructs; a real host always has it.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_ENV_RESOLVER, {
      isOptional: true,
    })
    private readonly providerEnvResolver?: IProviderEnvResolver,
    /**
     * The provider-keyed active view (#1715, B14a): the configured provider's
     * `providerEnv` plus tier values after each successful configure,
     * dropped when the provider changes or the configuration fails or is
     * cleared. Optional for the same reason as the resolver above.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW, {
      isOptional: true,
    })
    private readonly activeAuthEnvView?: ActiveAuthEnvStore,
  ) {
    this.credentialProbe = createAuthCredentialProbe(
      authSecrets,
      ambientLogin,
      () => this.ambientSeed.value('ANTHROPIC_API_KEY'),
    );
    this.strategyRegistry = new Map<AuthStrategyType, IAuthStrategy>([
      ['api-key', apiKeyStrategy],
      ['oauth-proxy', oauthProxyStrategy],
      ['local-native', localNativeStrategy],
      ['local-proxy', localProxyStrategy],
      ['cli', cliStrategy],
    ]);
    // A tier edit changes the configured provider's env, so its view entry
    // is republished. Subscribed here rather than from the composition root
    // so the listener never has to resolve (and so construct) this manager
    // inside a tier-apply callback.
    providerModels.onTiersApplied(() => this.republishActiveAuthEnvView());
  }

  /**
   * The configured provider's env (its resolved `providerEnv` plus the
   * active tier values), or an empty frozen object while nothing is
   * configured. A fresh frozen object per call; nothing shared is returned.
   * Read only to publish the active-view entry and for the presence log.
   */
  private configuredEnv(): AuthEnv {
    if (!this.configuredAuth) return NO_AUTH_ENV;
    return Object.freeze({
      ...this.providerModels.activeTierEnv(),
      ...this.configuredProviderEnv,
    });
  }

  /**
   * Configure authentication for SDK
   * Returns auth status and details for logging
   *
   * Uses the "Clean Slate" pattern:
   * 1. Forget the configured env and the active tier values
   * 2. Teardown previous active strategy
   * 3. Resolve strategy from legacy auth method + provider metadata
   * 4. Delegate to strategy.configure()
   * 5. Log env summary (boolean presence, no secrets)
   *
   * Without `rawAuthMethod` the active auth is resolved with the
   * credential-aware default
   * ({@link ActiveProviderResolver.resolveActiveAuthWithDefault}), so a
   * missing `authMethod` with no API key and a connected Claude CLI login
   * configures the Claude CLI login. An explicit value is only normalized.
   */
  async configureAuthentication(
    rawAuthMethod?: string,
    context?: AuthOperationContext,
  ): Promise<AuthResult> {
    const operationContext =
      context === undefined ? undefined : this.parseOperationContext(context);
    const authMethod =
      rawAuthMethod === undefined
        ? (
            await this.activeProviderResolver.resolveActiveAuthWithDefault(
              this.credentialProbe,
            )
          ).authMethod
        : normalizeAuthMethod(rawAuthMethod);
    const resolved = this.resolveProviderAndStrategy(authMethod);
    const providerId = operationContext?.providerId ?? resolved.providerId;
    if (
      !isNativeRuntimeAuthIntent(providerId, operationContext) &&
      authMethod !== 'thirdParty' &&
      providerId !== resolved.providerId
    ) {
      throw new SdkError('Auth operation provider does not match auth method');
    }
    const strategyType =
      authMethod === 'thirdParty'
        ? resolveStrategy('thirdParty', getAnthropicProvider(providerId))
        : resolved.strategyType;
    const key = JSON.stringify([
      authMethod,
      providerId,
      operationContext?.normalizedHome ?? null,
      operationContext?.reason ?? null,
      operationContext?.hostNativeCodex ?? false,
    ]);
    const existing = this.authFlights.get(key);
    if (existing) return existing;

    if (rawAuthMethod !== undefined && rawAuthMethod !== authMethod) {
      this.logger.warn(
        `[AuthManager] Normalized auth method '${rawAuthMethod}' → '${authMethod}'`,
      );
    }

    const run = () =>
      this.doConfigureAuthentication(
        authMethod,
        providerId,
        strategyType,
        operationContext,
      ).finally(() => this.dropUnpublishedEntry(providerId));
    // Capture provider and intent at submission, even if settings change while queued.
    const flight = this.configInProgress
      ? this.configInProgress.then(run, run)
      : run();
    this.authFlights.set(key, flight);
    this.configInProgress = flight;
    try {
      return await flight;
    } finally {
      this.authFlights.delete(key);
      if (this.configInProgress === flight) this.configInProgress = null;
    }
  }

  private parseOperationContext(
    context: AuthOperationContext,
  ): AuthOperationContext {
    const parsed = authOperationContextSchema.safeParse(context);
    if (!parsed.success) throw new SdkError('Invalid auth operation context');
    return parsed.data;
  }

  resolveActiveAuth(): ActiveAuth {
    return this.activeProviderResolver.resolveActiveAuth();
  }

  resolveActiveAuthWithDefault(): Promise<ActiveAuth> {
    return this.activeProviderResolver.resolveActiveAuthWithDefault(
      this.credentialProbe,
    );
  }

  resolveActiveAuthForPath(workspacePath: string): ActiveAuth {
    return this.activeProviderResolver.resolveActiveAuthForPath(workspacePath);
  }

  /**
   * Which provider the shared AuthEnv is configured for, or `null` when it
   * holds no usable configuration (none yet, failed, cleared, or mid-change).
   */
  getConfiguredAuth(): ActiveAuth | null {
    return this.configuredAuth;
  }

  /**
   * Republish the configured provider's entry in the active view with the
   * current tier values. Called when a tier edit changed them after the
   * configure that published it. A no-op while no configuration holds,
   * including during a configure: that configure publishes its own result.
   */
  republishActiveAuthEnvView(): void {
    if (!this.configuredAuth) return;
    this.activeAuthEnvView?.publish(
      this.configuredAuth.providerId,
      this.configuredEnv(),
    );
  }

  /**
   * The user's own auth variables from the ambient seed, as a fresh object.
   * A removed credential is absent; `ANTHROPIC_BASE_URL` is routing and is
   * never forgotten.
   */
  private ambientAuthSnapshot(): AmbientAuthEnv {
    const snapshot: AmbientAuthEnv = {};
    for (const name of PROVIDER_IDENTITY_ENV_VARS) {
      const value = this.ambientSeed.value(name);
      if (value !== undefined) snapshot[name] = value;
    }
    return snapshot;
  }

  /**
   * After a configure of `providerId` settles, drop that provider's entry
   * unless the configure published it. A same-provider reconfigure keeps
   * the old entry while it runs, so an exit that did not configure (a
   * failure, a throw, a native-runtime return, a missing strategy) must not
   * leave it behind.
   */
  private dropUnpublishedEntry(providerId: string): void {
    if (this.configuredAuth?.providerId !== providerId) {
      this.activeAuthEnvView?.drop(providerId);
    }
  }

  /**
   * Internal implementation of configureAuthentication (guarded by concurrency mutex above)
   */
  private async doConfigureAuthentication(
    authMethod: LegacyAuthMethod,
    providerId: string,
    strategyType: AuthStrategyType,
    operationContext?: AuthOperationContext,
  ): Promise<AuthResult> {
    const nativeReturn = isNativeRuntimeAuthIntent(providerId, operationContext);
    if (nativeReturn && !this.activeStrategy) {
      return {
        configured: false,
        details: [nativeRuntimeOwnedDetail(providerId)],
      };
    }

    this.logger.debug(`[AuthManager] Configuring auth method: ${authMethod}`);
    const envSnapshot = this.ambientAuthSnapshot();
    const previousProviderId = this.configuredAuth?.providerId ?? null;
    this.resetConfiguredEnv();
    // Read AFTER the reset above, so this configuration owns its generation.
    // Anything that wipes again before the strategy resolves — only
    // `clearAuthentication` can; see {@link authGeneration} — makes the
    // result that arrives afterwards stale.
    const generation = this.authGeneration;
    this.providerModels.clearAllTierEnvVars();
    if (this.activeStrategy) {
      try {
        await this.activeStrategy.teardown();
      } catch (e) {
        this.logger.warn(
          `[AuthManager] Failed to teardown previous strategy: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
      this.activeStrategy = null;
    }
    // A provider CHANGE drops the previous provider's entry here, whether or
    // not a strategy was active (the env was reset above either way). A
    // same-provider reconfigure keeps its entry until this configure resolves,
    // so a session registered meanwhile still reads the provider it will run
    // on: success overwrites the entry, and every other exit drops it (see
    // `dropUnpublishedEntry`). The entry only labels cost and capacity; no
    // launch reads its (possibly torn-down) proxy URL.
    if (previousProviderId && previousProviderId !== providerId) {
      this.activeAuthEnvView?.drop(previousProviderId);
    }

    if (nativeReturn) {
      return {
        configured: false,
        details: [nativeRuntimeOwnedDetail(providerId)],
      };
    }

    this.logger.debug(
      `[AuthManager] Resolved strategy: ${strategyType} (provider: ${providerId})`,
    );
    const strategy = this.strategyRegistry.get(strategyType);
    if (!strategy) {
      this.logger.error(
        `[AuthManager] No strategy registered for type: ${strategyType}`,
      );
      this.logEnvSummary();
      return {
        configured: false,
        details: [],
        errorMessage: `Internal error: no strategy for auth type '${strategyType}'`,
      };
    }
    if (this.authGeneration !== generation) {
      // A clear landed during the previous strategy's `teardown()` above.
      // Returning here costs the user nothing and saves a secret read and a
      // possible proxy start whose result would only be discarded.
      return this.clearedWhileConfiguring(providerId, []);
    }
    const result = await strategy.configure({
      providerId,
      envSnapshot,
      ...(operationContext ? { operationContext } : {}),
    });
    if (this.authGeneration !== generation) {
      return this.discardClearedConfiguration(strategy, result, providerId);
    }
    // The strategy's RETURN VALUE is the only channel (GitHub issue #1715).
    // Published with the tier values the strategy applied through
    // `ProviderModelsService` — the same key set the retired carrier held.
    if (result.configured) {
      this.activeStrategy = strategy;
      this.configuredAuth = { authMethod, providerId };
      this.configuredProviderEnv = Object.freeze({
        ...(result.providerEnv ?? {}),
      });
      // A fresh credential/base-URL for this provider id must not be served
      // from a resolution the per-scope resolver cached before this
      // configure (#1715, criterion 4/D-036).
      this.providerEnvResolver?.invalidate();
      this.activeAuthEnvView?.publish(providerId, this.configuredEnv());
    } else {
      this.activeAuthEnvView?.drop(providerId);
    }
    if (result.configured) {
      this.logger.info(
        `[AuthManager] Authentication configured: ${result.details.join(', ')}`,
      );
    } else if (result.errorMessage) {
      this.logger.info(`[AuthManager] ${result.errorMessage}`);
    } else {
      const infoMsg =
        'No authentication configured. Set a provider API key or sign in to a provider, then retry.';
      this.logger.info(`[AuthManager] ${infoMsg}`);
      this.logger.debug(
        '[AuthManager] Option 1 (Provider): select a provider and configure its API key',
      );
      this.logger.debug(
        '[AuthManager] Option 2 (Claude CLI): Run "claude login" to authenticate',
      );
      this.logger.debug(
        '[AuthManager] Option 3 (API Key): Get from https://console.anthropic.com/settings/keys',
      );
      result.errorMessage = infoMsg;
    }

    this.logEnvSummary();
    return result;
  }

  /**
   * Throw away a configuration whose result arrived after
   * {@link clearAuthentication} had already wiped the slate.
   *
   * **The tier values are cleared again, not merely left.**
   * `ProviderModelsService.switchActiveProvider` writes the tier ids after
   * the strategy's own await, so a clear that landed during it has already
   * been undone by the time this runs. `result.providerEnv` is never
   * published.
   *
   * Nothing of the result survives: neither `activeStrategy` nor
   * `configuredAuth` is set, so the manager still reports no configuration.
   * Re-wiping inside the configuration mutex is safe because no newer
   * configuration can have started.
   *
   * The strategy is torn down when it configured something, because it may
   * have started a proxy server during the await while
   * `clearAuthentication` had no `activeStrategy` to tear down — this is the
   * only remaining owner of it.
   */
  private async discardClearedConfiguration(
    strategy: IAuthStrategy,
    result: AuthResult,
    providerId: string,
  ): Promise<AuthResult> {
    this.providerModels.clearAllTierEnvVars();
    this.activeAuthEnvView?.drop(providerId);
    if (result.configured) {
      try {
        await strategy.teardown();
      } catch (e) {
        this.logger.warn(
          `[AuthManager] Failed to teardown ${strategy.name} after a cleared configuration: ${
            e instanceof Error ? e.message : String(e)
          }`,
        );
      }
    }
    return this.clearedWhileConfiguring(providerId, result.details);
  }

  /** The result a configuration returns once a clear has overtaken it. */
  private clearedWhileConfiguring(
    providerId: string,
    details: string[],
  ): AuthResult {
    this.logger.info(
      `[AuthManager] Authentication was cleared while configuring ${providerId}; the configuration is abandoned`,
    );
    this.logEnvSummary();
    return {
      configured: false,
      details,
      errorMessage:
        'Authentication was cleared while it was being configured. Retry.',
    };
  }

  /**
   * Clear all authentication environment variables and tear down active strategy.
   */
  clearAuthentication(): void {
    this.resetConfiguredEnv();
    this.providerModels.clearAllTierEnvVars();
    // Nothing is configured any more, so the view is emptied whole.
    this.activeAuthEnvView?.dropAll();
    if (this.activeStrategy) {
      const strategyName = this.activeStrategy.name;
      this.activeStrategy.teardown().catch((err) => {
        this.logger.warn(
          `[AuthManager] Failed to teardown ${strategyName} during cleanup: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
      this.activeStrategy = null;
    }

    this.logger.debug(
      '[AuthManager] Cleared authentication environment variables',
    );
  }

  /**
   * Resolve the provider ID and strategy type from a legacy auth method.
   *
   * For 'apiKey' and 'claudeCli', the mapping is straightforward.
   * For 'thirdParty' (which means "use configured provider"), we look up the
   * provider entry from the registry to determine the correct strategy.
   */
  private resolveProviderAndStrategy(authMethod: LegacyAuthMethod): {
    providerId: string;
    strategyType: AuthStrategyType;
  } {
    if (authMethod === 'claudeCli') {
      return {
        providerId: ANTHROPIC_DIRECT_PROVIDER_ID,
        strategyType: resolveStrategy('claudeCli'),
      };
    }

    if (authMethod === 'apiKey') {
      return {
        providerId: ANTHROPIC_DIRECT_PROVIDER_ID,
        strategyType: resolveStrategy('apiKey'),
      };
    }
    const providerId =
      this.activeProviderResolver.resolveThirdPartyProviderId();

    const provider = getAnthropicProvider(providerId);
    const strategyType = resolveStrategy('thirdParty', provider);

    return { providerId, strategyType };
  }

  /**
   * Forget the configured provider's env, and invalidate any configuration
   * still awaiting its strategy. Writes nothing shared or process-global.
   */
  private resetConfiguredEnv(): void {
    this.configuredAuth = null;
    this.configuredProviderEnv = NO_AUTH_ENV;
    this.authGeneration++;
  }

  /**
   * Log which provider names the configured env sets, and the base URL host.
   * Presence and host only: never a value (B15, `redactResolvedEnv`).
   */
  private logEnvSummary(): void {
    const summary = formatRedactedEnv(redactResolvedEnv(this.configuredEnv()));
    this.logger.debug(`[AuthManager] Env summary: ${summary}`);
  }
}
