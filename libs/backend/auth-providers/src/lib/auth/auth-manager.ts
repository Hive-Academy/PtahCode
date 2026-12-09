/**
 * Authentication Manager - Thin Orchestrator
 *
 * Replaced the ~1000-line god class with a strategy-based orchestrator.
 * All authentication logic lives in 5 strategy classes under auth/strategies/.
 *
 * This class is responsible ONLY for:
 * 1. Concurrency guard (one configuration at a time)
 * 2. Clean slate (clear env vars before each reconfiguration)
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
import type {
  AuthEnv,
  AuthStrategyType,
  ProviderAuthEnvVar,
} from '@ptah-extension/shared';
import { resolveStrategy, type LegacyAuthMethod } from '@ptah-extension/shared';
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
import type { AmbientCredentialInvalidatorPort } from '@ptah-extension/auth-providers-tokens';
import type { ProviderModelsService } from '../provider-models.service';
import type {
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

/** All auth-related environment variable names (single source of truth) */
const AUTH_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'ANTHROPIC_AUTH_TOKEN',
] as const;

/** The pre-wipe auth variables handed to a strategy as `envSnapshot`. */
type AmbientAuthEnv = NonNullable<AuthConfigureContext['envSnapshot']>;

/**
 * Manages SDK authentication setup and validation.
 *
 * Delegates all provider-specific logic to IAuthStrategy implementations.
 */
@injectable()
export class AuthManager
  implements IAuthEnvProvider, AmbientCredentialInvalidatorPort
{
  private readonly authFlights = new Map<string, Promise<AuthResult>>();
  private configInProgress: Promise<AuthResult> | null = null;
  private activeStrategy: IAuthStrategy | null = null;

  /**
   * The provider the shared AuthEnv currently holds credentials for: set when
   * a configuration succeeds, `null` while one runs, after a failed one and
   * after {@link clearAuthentication}.
   */
  private configuredAuth: ActiveAuth | null = null;

  /**
   * The ambient auth variables the host process was launched with, captured
   * once before the first clean-slate wipe and reused by every configuration
   * after that.
   *
   * {@link clearAllAuthEnvVars} deletes these from `process.env`, so reading
   * `process.env` again on a later configuration would come back empty and
   * silently drop an ambient credential a headless caller supplied. The
   * openclaw bridge pre-sets `ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`
   * instead of populating SecretStorage, so without this capture its first
   * configuration would succeed and every later one — a provider switch or a
   * refresh — would fail.
   *
   * Capturing once is correct only because no strategy writes these
   * variables globally any more (GitHub issues #1582, #1715): whatever
   * `process.env` holds before the first wipe is purely shell-provided and
   * cannot be a value Ptah round-tripped from an earlier configuration.
   */
  private ambientAuthEnv: AmbientAuthEnv | null = null;

  /**
   * Ambient credentials the user has since removed, stripped from every
   * snapshot {@link captureAmbientAuthEnv} hands out.
   *
   * Kept separately from {@link ambientAuthEnv} so a removal works whether it
   * arrives before or after the first capture: a removal before any
   * configuration has nothing to delete yet, but must still not be
   * resurrected when the capture is finally taken.
   */
  private readonly forgottenAmbient = new Set<ProviderAuthEnvVar>();

  /**
   * Bumped by every clean-slate wipe ({@link clearAllAuthEnvVars}), so a
   * configuration can tell whether its own result is still wanted by the time
   * the strategy resolves.
   *
   * {@link configureAuthentication} serialises configurations against each
   * other, but {@link clearAuthentication} is synchronous and takes no part in
   * that mutex — `SdkAgentAdapter.dispose()` can call it in the middle of an
   * `await strategy.configure()`. Without this counter the merge of
   * `result.providerEnv` below would put the just-cleared base URL and token
   * straight back into the carrier (CodeRabbit on PR #1723): before the
   * strategies started returning their env, nothing wrote those values after
   * the await, so the race had nothing to restore.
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
    @inject(AUTH_PROVIDERS_TOKENS.SDK_AUTH_ENV)
    private readonly authEnv: AuthEnv,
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
     * The provider-keyed active view (#1715, B14a), published beside the
     * shared carrier: a frozen copy of the carrier for the configured
     * provider after each successful configure, dropped when the provider
     * changes or the configuration fails or is cleared.
     * Optional for the same reason as the resolver above.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_AUTH_ENV_VIEW, {
      isOptional: true,
    })
    private readonly activeAuthEnvView?: ActiveAuthEnvStore,
  ) {
    this.credentialProbe = createAuthCredentialProbe(authSecrets, ambientLogin);
    this.strategyRegistry = new Map<AuthStrategyType, IAuthStrategy>([
      ['api-key', apiKeyStrategy],
      ['oauth-proxy', oauthProxyStrategy],
      ['local-native', localNativeStrategy],
      ['local-proxy', localProxyStrategy],
      ['cli', cliStrategy],
    ]);
  }

  /** Exposes the AuthEnv singleton to agent-sdk via the IAuthEnvProvider port. */
  getAuthEnv(): AuthEnv {
    return this.authEnv;
  }

  /**
   * Configure authentication for SDK
   * Returns auth status and details for logging
   *
   * Uses the "Clean Slate" pattern:
   * 1. Clear ALL auth + tier env vars (single source of truth)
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
   * Republish the configured provider's entry in the active view from the
   * carrier. Called when a tier edit changed the carrier after the configure
   * that published it. A no-op while no configuration holds, including
   * during a configure: that configure publishes its own result.
   */
  republishActiveAuthEnvView(): void {
    if (!this.configuredAuth) return;
    this.activeAuthEnvView?.publish(
      this.configuredAuth.providerId,
      this.authEnv,
    );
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
    const envSnapshot = this.captureAmbientAuthEnv();
    const previousProviderId = this.configuredAuth?.providerId ?? null;
    this.configuredAuth = null;
    this.clearAllAuthEnvVars();
    // Read AFTER the wipe above, so this configuration owns its generation.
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
    // not a strategy was active (the carrier was wiped above either way). A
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
      authEnv: this.authEnv,
      envSnapshot,
      ...(operationContext ? { operationContext } : {}),
    });
    if (this.authGeneration !== generation) {
      return this.discardClearedConfiguration(strategy, result, providerId);
    }
    // Consume the strategy's RETURN VALUE, which is the authoritative channel
    // now that no strategy writes `process.env` (GitHub issue #1715). The
    // strategy also mirrors the same values into the carrier it was handed, so
    // this merge is idempotent by construction — deliberately. It is the seam
    // that lets the mirror writes, `AuthConfigureContext.authEnv` and this
    // singleton be deleted together once every consumer reads the per-scope
    // resolver, without a second change here.
    //
    // Merged rather than replaced: the carrier is cleared for the credential
    // names in `clearAllAuthEnvVars` above, and rebuilding it wholesale here
    // would also drop the tier keys that `ProviderModelsService` owns, which
    // is a behaviour change this batch does not make.
    if (result.providerEnv) Object.assign(this.authEnv, result.providerEnv);
    if (result.configured) {
      this.activeStrategy = strategy;
      this.configuredAuth = { authMethod, providerId };
      // A fresh credential/base-URL for this provider id must not be served
      // from a resolution the per-scope resolver cached before this
      // configure (#1715, criterion 4/D-036).
      this.providerEnvResolver?.invalidate();
      this.activeAuthEnvView?.publish(providerId, this.authEnv);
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
   * **The wipe is redone, not merely skipped.** Declining to merge
   * `result.providerEnv` is not enough: the strategy is handed the shared
   * carrier itself and mirrors its resolved values straight into it
   * (`api-key.strategy.ts:685`), and `ProviderModelsService.
   * switchActiveProvider` writes the tier ids there too — all of that happens
   * after the strategy's own await, so a clear that landed during it has
   * already been undone by the time this runs.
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
    this.clearAllAuthEnvVars();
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
    this.configuredAuth = null;
    this.clearAllAuthEnvVars();
    this.providerModels.clearAllTierEnvVars();
    // The carrier is wiped whole, so the view is too.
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
   * The ambient auth variables ({@link ambientAuthEnv}), taking the snapshot
   * on first use.
   *
   * Returns a copy, so a strategy that mutates the `envSnapshot` it is given
   * cannot corrupt the captured values for later configurations.
   */
  private captureAmbientAuthEnv(): AmbientAuthEnv {
    this.ambientAuthEnv ??= {
      ANTHROPIC_API_KEY: process.env['ANTHROPIC_API_KEY'],
      ANTHROPIC_AUTH_TOKEN: process.env['ANTHROPIC_AUTH_TOKEN'],
      ANTHROPIC_BASE_URL: process.env['ANTHROPIC_BASE_URL'],
    };
    const snapshot = { ...this.ambientAuthEnv };
    for (const name of this.forgottenAmbient) delete snapshot[name];
    return snapshot;
  }

  /**
   * Drop the named ambient credentials, so no later configuration can
   * resurrect them. Call this from every path that removes a stored
   * credential.
   *
   * {@link ambientAuthEnv} deliberately outlives the clean-slate wipe so an
   * ordinary refresh or provider switch keeps working — but that also means
   * it would outlive a removal. A host launched with `ANTHROPIC_API_KEY=K`
   * would keep authenticating from `K` after the user deleted the key,
   * because a removal handler can delete the live variable and both
   * credential slots but not this capture (CodeRabbit reviews on #1719).
   *
   * Takes credential variables only; `ANTHROPIC_BASE_URL` is routing, not a
   * credential, and an ordinary refresh must keep the whole snapshot.
   *
   * Touches the capture only, never the live {@link authEnv}. Several
   * providers share `ANTHROPIC_AUTH_TOKEN`, so the variable named for the
   * provider being removed can be holding the stored key of a *different*,
   * currently configured provider — deleting it here would strip the active
   * credential with nothing to reconfigure it. Blocking recapture is enough:
   * the next configuration wipes `authEnv` wholesale in
   * {@link clearAllAuthEnvVars} and rebuilds it from the snapshot this
   * removal has already been applied to.
   */
  forgetAmbientCredential(names: readonly ProviderAuthEnvVar[]): void {
    for (const name of names) {
      this.forgottenAmbient.add(name);
      if (this.ambientAuthEnv) delete this.ambientAuthEnv[name];
    }
    this.logger.debug(
      `[AuthManager] Forgot ambient credential(s): ${names.join(', ')}`,
    );
  }

  /**
   * Delete ALL auth env vars from the AuthEnv singleton - single source of truth for cleanup.
   */
  private clearAllAuthEnvVars(): void {
    // Capture before the first delete, wherever that delete comes from
    // (`clearAuthentication` can run before any configuration): once these
    // are gone from `process.env` the ambient values are unrecoverable.
    this.captureAmbientAuthEnv();
    // Every wipe invalidates any configuration still awaiting its strategy.
    this.authGeneration++;
    for (const varName of AUTH_ENV_VARS) {
      delete this.authEnv[varName as keyof AuthEnv];
      delete process.env[varName];
    }
  }

  /**
   * Log boolean presence of all auth + tier env vars (no secrets).
   */
  private logEnvSummary(): void {
    const authSummary = AUTH_ENV_VARS.map(
      (v) => `${v}=${this.authEnv[v as keyof AuthEnv] ? 'set' : 'unset'}`,
    ).join(', ');

    this.logger.debug(`[AuthManager] Env summary: ${authSummary}`);
  }
}
