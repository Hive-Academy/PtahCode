/**
 * The per-scope provider env resolver (#1715, batch B5).
 *
 * One resolver that turns a {@link AuthScope} into an immutable
 * {@link ResolvedProviderEnv}: the variables that scope's child should run
 * with, and nothing else.
 *
 * ## What makes this different from `ProviderAuthResolver`
 *
 * | | `ProviderAuthResolver` (legacy) | `ProviderEnvResolver` (this) |
 * | --- | --- | --- |
 * | Returns | `AuthEnv` = a copy of `process.env` with provider keys blanked to `undefined`, plus the provider's values | only the provider's own values |
 * | Reads `process.env` | yes, `buildLaneEnv` spreads it | **never** |
 * | Removal | carried by present-`undefined` sentinel keys | not its job — the composer strips by name |
 * | Starts a proxy | yes, inside `resolve()` | **no**; {@link ensureProxy} does, and only the configure path calls it |
 * | Cache | none | one entry per scope |
 *
 * The sentinel contract is the one being retired: an `undefined` value is a
 * *present* key to spread, `Object.keys`, `JSON.stringify` and
 * `structuredClone`, so "blank this out" survived some boundaries and not
 * others. Here the env is positive and the composer
 * (`compose-child-env.ts`) does the removing, driven by the strip set.
 *
 * ## Status in PR-1
 *
 * **Additive and not yet on any production path.** The legacy resolver and
 * its `buildLaneEnv` sentinel contract stay exactly as they are, because the
 * consumer that depends on them (`sdk-query-runner.service.ts`, which
 * re-spreads the full ambient `process.env` and relies on the sentinels to
 * blank it) is migrated by B11 in PR-3. Removing the sentinels before that
 * consumer moves would turn the strip into a silent no-op — reintroducing the
 * very leak this task exists to close. See `decisions.md` D-024.
 */

import { inject, injectable } from 'tsyringe';
import type { AmbientCredentialInvalidatorPort } from '@ptah-extension/auth-providers-tokens';
import {
  ConfigManager,
  Logger,
  TOKENS,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import type {
  IProviderEnvResolver,
  ProxyBinding,
} from '@ptah-extension/agent-sdk';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  isClaudeConnectionProviderId,
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
  OLLAMA_CLOUD_DIRECT_BASE_URL,
  authScopeCacheKey,
  createResolvedProviderEnv,
  emptyResolvedProviderEnv,
  getAnthropicProvider,
  getProviderAuthEnvVar,
  isCodexConnectionId,
  isNativeApiProviderId,
  isProviderSessionProviderId,
  resolveStrategy,
  type AuthEnv,
  type AuthScope,
  type AuthScopeKind,
  type ProviderTierScope,
  type ResolvedProviderEnv,
} from '@ptah-extension/shared';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import type { ProviderModelsService } from '../provider-models.service';
import type { ApiKeyProxyBinding } from './auth-strategy.types';
import { CuratorProxyManager } from './curator-proxy-manager';
import { assertGenericAuthProvider } from './provider-auth-resolver';
import {
  missingProviderKeyMessage,
  ProviderAuthError,
} from './provider-auth.error';
import { ProviderQuotaError } from './provider-quota.error';
import type { ProviderQuotaStore } from './provider-quota.store';
import type { IOpenRouterAuthService } from '../providers/openrouter/openrouter-provider.types';
import {
  buildProviderTierValues,
  resolveSavedProviderBaseUrl,
} from './provider-env-values';

/** Which persisted tier mapping a scope reads. */
function tierScopeOf(kind: AuthScopeKind): ProviderTierScope {
  // A chat session reads the main-agent mapping; everything off-foreground
  // reads the lane mapping, which is what the lane settings UI writes.
  return kind === 'chat-session' ? 'mainAgent' : 'lane';
}

@injectable()
export class ProviderEnvResolver
  implements IProviderEnvResolver, AmbientCredentialInvalidatorPort
{
  /** One entry per scope. Keyed by {@link authScopeCacheKey}. */
  private readonly cache = new Map<string, Promise<ResolvedProviderEnv>>();

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.CONFIG_MANAGER) private readonly config: ConfigManager,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    private readonly authSecrets: IAuthSecretsService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: ProviderModelsService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_PROXY_MANAGER)
    private readonly proxies: CuratorProxyManager,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_AUTH)
    private readonly openRouterAuth: IOpenRouterAuthService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_QUOTA_STORE)
    private readonly quota: ProviderQuotaStore,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_API_KEY_PROXY_BINDINGS)
    private readonly apiKeyProxyBindings: readonly ApiKeyProxyBinding[],
  ) {}

  async resolve(scope: AuthScope): Promise<ResolvedProviderEnv> {
    // The 429 gate runs on EVERY call, before the cache is consulted. A
    // cached success must not keep handing out credentials after the
    // provider's upstream started rate-limiting it: the cooldown is a
    // property of the clock, not of the resolution, and the legacy resolver
    // checked it per call for exactly that reason. Cheap: a synchronous
    // store read.
    const providerId = await this.providerIdOf(scope);
    this.assertNotCoolingDown(providerId);

    // The legacy dispatch alias has no credential authority.
    if (isCodexConnectionId(providerId) || providerId === 'codex') {
      return emptyResolvedProviderEnv(
        providerId,
        scope.kind,
        'Codex authenticates through its own app-server session, not through environment variables.',
      );
    }
    // Only the native child receives its key. Skip even proxy binding lookup.
    if (isNativeApiProviderId(providerId)) {
      return emptyResolvedProviderEnv(
        providerId,
        scope.kind,
        `${providerId} authenticates in its native runtime only.`,
      );
    }

    // A proxy-backed resolution is NEVER cached. Its base URL and token
    // belong to a live loopback socket that `CuratorProxyManager` can dispose
    // under this resolver's feet — the 10-minute idle TTL fires, or
    // `ensureProxy` for another proxy provider calls `disposeProvider` on
    // this one — and a cached entry would then keep handing out a dead
    // `127.0.0.1:<port>` instead of refusing. Resolving each time also means
    // every spawn's lookup goes through `getRunningProxy`, which rearms that
    // idle timer, so a proxy in active use stays up. The legacy resolver had
    // no cache at all, so this is parity, and the cost is one stored-token
    // check per spawn.
    if (this.isProxyBacked(providerId)) {
      return this.resolveUncached(scope, providerId);
    }

    // The provider is part of the key, not just the scope. A `chat-session`
    // key is `sessionId:workspacePath`, so without this a workspace that
    // switched providers between turns would pass the new provider's cooldown
    // check above and then be served the PREVIOUS provider's credentials and
    // base URL from the cache.
    const key = `${authScopeCacheKey(scope)}:${providerId}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    // Cache the PROMISE, not the value: two concurrent spawns on one scope
    // must share a single resolution rather than race two.
    const pending = this.resolveUncached(scope, providerId).catch(
      (error: unknown) => {
        // A failed resolution must not be cached — the user fixes the cause
        // (signs in, saves a key) and retries, and a cached rejection would
        // make that retry fail forever.
        //
        // Only drop OUR entry: an `invalidate()` and a fresh `resolve()`
        // can have replaced it while this one was in flight, and deleting
        // unconditionally would evict the newer, good entry.
        if (this.cache.get(key) === pending) this.cache.delete(key);
        throw error;
      },
    );
    this.cache.set(key, pending);
    return pending;
  }

  invalidate(scope?: AuthScope): void {
    if (!scope) {
      this.cache.clear();
      return;
    }
    // Entries are keyed `<scope>:<providerId>`, and a caller invalidating a
    // scope does not know which provider's entry it holds — that is the
    // point of invalidating. So drop every provider's entry for the scope.
    const prefix = `${authScopeCacheKey(scope)}:`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  /**
   * {@link AmbientCredentialInvalidatorPort}: a stored-key removal must stop
   * this resolver from continuing to hand out a cached resolution that
   * captured the removed credential (#1715, criterion 4/D-036). Entries are
   * keyed by scope, not by credential name, so there is no cheaper
   * invalidation than clearing the whole cache; resolutions are cheap to
   * recompute and the next `resolve()` call rebuilds from the now-current
   * secrets/tier state.
   */
  forgetAmbientCredential(): void {
    this.invalidate();
  }

  /**
   * Whether `providerId` is reached through a translation proxy, mirroring
   * the dispatch in {@link resolveUncached}. Kept as its own predicate so
   * {@link resolve} can decide cacheability before doing any work.
   */
  private isProxyBacked(providerId: string): boolean {
    if (providerId === 'openrouter') return true;
    if (isClaudeConnectionProviderId(providerId) || providerId === 'apiKey') {
      return false;
    }
    if (this.apiKeyProxyBindingFor(providerId)) return true;
    const provider = getAnthropicProvider(providerId);
    if (!provider) return false;
    const strategy = resolveStrategy('thirdParty', provider);
    // Codex shares the OAuth refusal strategy without a translation proxy.
    return (
      strategy === 'local-proxy' ||
      (strategy === 'oauth-proxy' && provider.requiresProxy === true)
    );
  }

  /**
   * The strategy-owned translation proxy for an api-key provider that does
   * not speak the Anthropic Messages protocol directly (Sakana; the
   * opencode subscription ids). `ApiKeyStrategy` owns starting and stopping
   * it (`auth-strategy.types.ts` — "AuthManager never touches proxies
   * directly"); this only reads whichever binding it already started.
   */
  private apiKeyProxyBindingFor(
    providerId: string,
  ): ApiKeyProxyBinding | undefined {
    return this.apiKeyProxyBindings.find((b) => b.providerId === providerId);
  }

  /**
   * Start a translation proxy for `providerId` if it has none.
   *
   * Keyed by **provider, not by scope**, so per-scope resolution cannot
   * multiply live sockets: ten lanes on one provider share one proxy.
   * Idempotent, because `CuratorProxyManager.ensureProxy` already is.
   */
  async ensureProxy(providerId: string): Promise<ProxyBinding> {
    assertGenericAuthProvider(providerId);
    await this.assertProxyAuthenticated(providerId);
    try {
      const handle = await this.proxies.ensureProxy(providerId);
      return { providerId, url: handle.url, token: handle.token };
    } catch (error: unknown) {
      throw new ProviderAuthError(
        providerId,
        `Failed to start the local proxy for ${providerId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  private async resolveUncached(
    scope: AuthScope,
    providerId: string,
  ): Promise<ResolvedProviderEnv> {
    if (isProviderSessionProviderId(providerId)) {
      return emptyResolvedProviderEnv(
        providerId,
        scope.kind,
        `${providerId} authenticates through its own native runtime session, not through environment variables.`,
      );
    }
    if (
      providerId === ANTHROPIC_DIRECT_PROVIDER_ID ||
      providerId === 'apiKey'
    ) {
      return this.resolveDirectAnthropic(scope);
    }
    const provider = getAnthropicProvider(providerId);
    if (!provider) {
      throw new ProviderAuthError(
        providerId,
        `Unknown provider: ${providerId}`,
      );
    }
    const strategy = resolveStrategy('thirdParty', provider);
    if (strategy === 'cli') {
      return emptyResolvedProviderEnv(
        providerId,
        scope.kind,
        'This provider authenticates from its own CLI credential store.',
      );
    }
    if (
      strategy === 'oauth-proxy' ||
      strategy === 'local-proxy' ||
      providerId === 'openrouter'
    ) {
      return this.resolveProxyProvider(providerId, scope);
    }
    if (strategy === 'local-native') {
      return this.resolveLocalNative(providerId, scope);
    }
    // An api-key provider whose upstream does not speak the Anthropic
    // Messages protocol (Sakana; the opencode subscription ids) must route
    // through the translation proxy its strategy already started, never a
    // direct connection (D-044, CodeRabbit on #1721 — both the legacy
    // resolver and this one originally reproduced the direct-connection
    // bug for Sakana).
    if (this.apiKeyProxyBindingFor(providerId)) {
      return this.resolveApiKeyProxyProvider(providerId, scope);
    }
    return this.resolveThirdPartyApiKey(providerId, scope);
  }

  /**
   * The provider a scope authenticates against.
   *
   * Every `AuthScope` kind carries `providerId` (D-049), resolved at the call
   * site that builds the scope — never guessed from global active-auth
   * state, which is the dependency this task exists to remove.
   */
  private async providerIdOf(scope: AuthScope): Promise<string> {
    return scope.providerId;
  }

  /**
   * Refuse to hand out credentials for a provider whose upstream is still
   * cooling down from a 429. A `ProviderQuotaError` is a different fault from
   * a `ProviderAuthError`: a clock fixes it, not the user, which is why it
   * carries `retryAfterMs`.
   */
  private assertNotCoolingDown(providerId: string): void {
    if (!providerId) return;
    const retryAfterMs = this.quota.retryAfterMs(providerId);
    if (retryAfterMs <= 0) return;
    const minutes = Math.max(1, Math.ceil(retryAfterMs / 60_000));
    throw new ProviderQuotaError(
      providerId,
      retryAfterMs,
      `Provider quota exhausted; retrying in about ${minutes} min.`,
    );
  }

  private async resolveDirectAnthropic(
    scope: AuthScope,
  ): Promise<ResolvedProviderEnv> {
    const apiKey = await this.authSecrets.getCredential('apiKey');
    if (!apiKey?.trim()) {
      throw new ProviderAuthError(
        ANTHROPIC_DIRECT_PROVIDER_ID,
        'Anthropic API key is not configured.',
      );
    }
    // No ANTHROPIC_BASE_URL: direct Anthropic is the SDK's own default, and
    // emitting a canonical one here would override a user's ambient gateway,
    // which the user chose to keep at Gate 2 (O-7).
    return this.frozen(ANTHROPIC_DIRECT_PROVIDER_ID, scope, {
      ANTHROPIC_API_KEY: apiKey.trim(),
    });
  }

  private async resolveThirdPartyApiKey(
    providerId: string,
    scope: AuthScope,
  ): Promise<ResolvedProviderEnv> {
    const providerKey = await this.authSecrets.getProviderKey(providerId);
    if (!providerKey?.trim()) {
      throw new ProviderAuthError(
        providerId,
        await missingProviderKeyMessage(
          this.authSecrets,
          providerId,
          `API key is not configured for provider: ${providerId}`,
        ),
      );
    }
    const authEnvVar = getProviderAuthEnvVar(providerId);
    return this.frozen(providerId, scope, {
      ANTHROPIC_BASE_URL: resolveSavedProviderBaseUrl(this.config, providerId),
      [authEnvVar]: providerKey.trim(),
      ...this.tiers(providerId, scope),
    });
  }

  /**
   * Ollama and Ollama Cloud, which speak the Anthropic protocol natively.
   *
   * The route is credential-dependent, and the three cases are
   * `LocalNativeStrategy.configure()`'s (`local-native.strategy.ts:65-75`,
   * `:141-144`, `configureCloudDirect:205-216`), restated here because this
   * resolver replaces that strategy's env writes:
   *
   * | Case | `ANTHROPIC_BASE_URL` | `ANTHROPIC_AUTH_TOKEN` |
   * | --- | --- | --- |
   * | `ollama-cloud`, a saved key, no URL override | `OLLAMA_CLOUD_DIRECT_BASE_URL` | the **real** ollama.com key |
   * | otherwise (local daemon, or an explicit override) | the saved or registry URL | `OLLAMA_AUTH_TOKEN_PLACEHOLDER` |
   *
   * A URL override is the documented escape hatch back to a daemon-proxied
   * setup, so it must suppress the direct branch rather than be overridden
   * by it. The daemon's token is a placeholder, not a secret: the local
   * daemon ignores it, but the Anthropic client refuses to send a request
   * with no credential at all, which is why the strategy sets one and why
   * omitting it here would have produced a child that cannot talk to Ollama.
   */
  private async resolveLocalNative(
    providerId: string,
    scope: AuthScope,
  ): Promise<ResolvedProviderEnv> {
    const override = this.config.get<string>(`provider.${providerId}.baseUrl`);
    if (providerId === 'ollama-cloud' && !override?.trim()) {
      const cloudKey = (
        (await this.authSecrets.getProviderKey('ollama-cloud')) ?? ''
      ).trim();
      if (cloudKey.length > 0) {
        return this.frozen(providerId, scope, {
          ANTHROPIC_BASE_URL: OLLAMA_CLOUD_DIRECT_BASE_URL,
          ANTHROPIC_AUTH_TOKEN: cloudKey,
          ...this.tiers(providerId, scope),
        });
      }
    }
    return this.frozen(providerId, scope, {
      ANTHROPIC_BASE_URL: resolveSavedProviderBaseUrl(this.config, providerId),
      ANTHROPIC_AUTH_TOKEN: OLLAMA_AUTH_TOKEN_PLACEHOLDER,
      ...this.tiers(providerId, scope),
    });
  }

  /**
   * A proxy provider's env, from the binding that **already exists**.
   *
   * This method is what makes `resolve()` honestly pure: it never starts a
   * proxy. A spawn either finds one bound or is refused with a named reason,
   * and the configure path is what calls {@link ensureProxy}. The earlier
   * design had one method that claimed purity while opening a socket.
   */
  private async resolveProxyProvider(
    providerId: string,
    scope: AuthScope,
  ): Promise<ResolvedProviderEnv> {
    await this.assertProxyAuthenticated(providerId);
    const handle = this.proxies.getRunningProxy(providerId);
    if (!handle) {
      throw new ProviderAuthError(
        providerId,
        `No translation proxy is running for ${providerId}. ` +
          'Resolution never starts one: configure the provider first.',
      );
    }
    return this.frozen(providerId, scope, {
      ANTHROPIC_BASE_URL: handle.url,
      ANTHROPIC_AUTH_TOKEN: handle.token,
      ...this.tiers(providerId, scope),
    });
  }

  /**
   * An api-key provider resolved through the translation proxy its own
   * strategy started (D-044). Mirrors {@link resolveProxyProvider}'s
   * never-starts-one contract, but reads the binding from
   * {@link apiKeyProxyBindings} instead of `CuratorProxyManager`: the
   * strategy — not this resolver — owns that proxy's lifecycle.
   */
  private async resolveApiKeyProxyProvider(
    providerId: string,
    scope: AuthScope,
  ): Promise<ResolvedProviderEnv> {
    const binding = this.apiKeyProxyBindingFor(providerId);
    const url = binding?.proxy.isRunning() ? binding.proxy.getUrl() : undefined;
    if (!binding || !url) {
      throw new ProviderAuthError(
        providerId,
        `No translation proxy is running for ${providerId}. ` +
          'Resolution never starts one: configure the provider first.',
      );
    }
    return this.frozen(providerId, scope, {
      ANTHROPIC_BASE_URL: url,
      ANTHROPIC_AUTH_TOKEN: binding.placeholder,
      ...this.tiers(providerId, scope),
    });
  }

  private async assertProxyAuthenticated(providerId: string): Promise<void> {
    if (providerId !== 'openrouter') return;
    if (!(await this.openRouterAuth.isAuthenticated())) {
      throw new ProviderAuthError(
        providerId,
        'OpenRouter is not authenticated.',
      );
    }
  }

  private tiers(providerId: string, scope: AuthScope): AuthEnv {
    return buildProviderTierValues(
      this.providerModels,
      this.logger,
      providerId,
      tierScopeOf(scope.kind),
    );
  }

  /** Build the frozen value object, dropping any variable with no value. */
  private frozen(
    providerId: string,
    scope: AuthScope,
    values: Readonly<Record<string, string | undefined>>,
  ): ResolvedProviderEnv {
    const vars: Record<string, string> = {};
    for (const [key, value] of Object.entries(values)) {
      // Positive only: an absent tier is simply absent, never a sentinel.
      if (typeof value === 'string' && value.length > 0) vars[key] = value;
    }
    return createResolvedProviderEnv({
      providerId,
      scopeKind: scope.kind,
      vars,
    });
  }
}
