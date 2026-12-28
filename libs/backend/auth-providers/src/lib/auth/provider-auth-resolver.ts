import { inject, injectable } from 'tsyringe';
import {
  Logger,
  ConfigManager,
  TOKENS,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import { ALL_TIER_ENV_KEYS } from '@ptah-extension/agent-sdk';
import type { OneShotAuthOverride } from '@ptah-extension/agent-sdk';
import type { IProviderAuthResolver } from '@ptah-extension/agent-sdk';
import type { AuthEnv, ProviderTierScope } from '@ptah-extension/shared';
import {
  ANTHROPIC_DIRECT_PROVIDER_ID,
  CLAUDE_CLI_PROVIDER_ID,
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
  getAnthropicProvider,
  getProviderAuthEnvVar,
  isCodexConnectionId,
  isCustomProviderId,
  isNativeApiProviderId,
  isProviderSessionProviderId,
  resolveStrategy,
  stripAnthropicApiVersionSuffix,
} from '@ptah-extension/shared';
import {
  buildProviderTierValues,
  resolveDraftApiKeyBaseUrl,
  resolveSavedProviderBaseUrl,
} from './provider-env-values';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import type { ProviderModelsService } from '../provider-models.service';
import { CuratorProxyManager } from './curator-proxy-manager';
import {
  missingProviderKeyMessage,
  ProviderAuthError,
  unavailableProviderMessage,
} from './provider-auth.error';
import { ProviderQuotaError } from './provider-quota.error';
import { codexNativeRuntimeRequired } from './codex-native-runtime-refusal';
import { providerSessionNativeRuntimeRequired } from './provider-session-runtime-refusal';
import type { ProviderQuotaStore } from './provider-quota.store';
import type { IOpenRouterAuthService } from '../providers/openrouter/openrouter-provider.types';

/** Reject native connections before generic auth can read a key or start a proxy. */
export function assertGenericAuthProvider(id: string): void {
  const providerId = id.trim();
  if (isCodexConnectionId(providerId)) {
    throw codexNativeRuntimeRequired(undefined, providerId);
  }
  if (
    isNativeApiProviderId(providerId) ||
    isProviderSessionProviderId(providerId)
  ) {
    throw providerSessionNativeRuntimeRequired(providerId);
  }
}

/**
 * Ambient env a resolved provider must NOT inherit when it runs somewhere
 * other than the active chat provider.
 *
 * The tier keys belong on this list for the same reason the credential keys do:
 * they are the *chat* provider's mapping. Leaving them in place aims the
 * resolved provider's `haiku` tier at a model only the chat provider can serve
 * — a curator pinned to LM Studio would inherit Ollama Cloud's
 * `gpt-oss:20b-cloud`. Every key is cleared unconditionally and then
 * re-populated by {@link ProviderAuthResolver.buildTierValues} from the
 * resolved provider's own mapping, so absence here is a real "this provider
 * has no haiku tier" signal rather than a leftover.
 *
 * ## Why the tier half is SPREAD from `ALL_TIER_ENV_KEYS`, not restated
 *
 * TASK_2026_159 hand-listed the three `_MODEL` vars and stopped there, which
 * left the nine `_NAME` / `_DESCRIPTION` / `_SUPPORTED_CAPABILITIES` vars
 * `ProviderModelsService.applyTierMetadata` writes for the CHAT provider
 * crossing into the resolved provider's subprocess. Those are not credentials,
 * but `_SUPPORTED_CAPABILITIES` is documented at its own definition as an SDK
 * ALLOWLIST — the SDK reports anything absent from it as unsupported — so the
 * chat provider's capability list was silently gating the resolved provider's
 * features, and `_NAME` / `_DESCRIPTION` were labelling its tiers with the
 * chat provider's model names.
 *
 * Spreading the ONE definition rather than adding nine more literals is the
 * point: `ALL_TIER_ENV_KEYS` is what `clearAllTierEnvVars` and
 * `buildTierEnvDefaults` already run on, so a fourth tier or a fourth
 * per-tier var is stripped here the moment it exists. A hand-maintained copy
 * is how this list fell nine keys behind in the first place.
 */
const CHAT_AUTH_KEYS: ReadonlyArray<keyof AuthEnv> = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_BASE_URL',
  ...ALL_TIER_ENV_KEYS,
];

/**
 * A draft connection the setup wizard asked `auth:verifyDraftConnection` to
 * probe: the wire params minus the fields this class does not need (`probeId`,
 * `model`, `timeoutMs`). See `rpc-auth.types.ts` for the wire shape.
 */
export interface DraftConnectionInput {
  readonly providerId: string;
  readonly authMode:
    'apiKey' | 'oauth' | 'cli' | 'local-native' | 'local-proxy' | 'custom';
  /**
   * TRANSIENT: supplied only for key-carrying modes and held solely inside
   * `DraftVerificationService`'s in-memory entry. Never persisted, never
   * logged, never echoed back.
   */
  readonly credential?: { readonly kind: 'apiKey'; readonly value: string };
  readonly baseUrl?: string;
}

/**
 * Builds the credential + tier snapshot for running one query on a provider
 * that is not the active chat provider.
 *
 * Serves every caller that needs an off-foreground provider: the memory
 * curator today, background skill-synthesis lanes next. Nothing here is
 * caller-specific — the only caller-visible knob is `scope`, which selects
 * WHICH persisted tier mapping is read. Provider behaviour is driven entirely
 * off `resolveStrategy` and the registry entry, never off a caller identity.
 *
 * ## Two throws, and they are not the same fault
 *
 * `ProviderAuthError` — the provider is configured but unusable (no key, not
 * signed in, proxy would not start). A USER fixes it.
 * `ProviderQuotaError` — the provider is fine and its upstream is rate-limiting
 * it. A CLOCK fixes it, which is why it carries `retryAfterMs`. See
 * {@link ProviderAuthResolver.assertNotCoolingDown}, which runs before every
 * other line of `resolve()` for a reason stated there.
 */
@injectable()
export class ProviderAuthResolver implements IProviderAuthResolver {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.CONFIG_MANAGER) private readonly config: ConfigManager,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    private readonly authSecrets: IAuthSecretsService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS)
    private readonly providerModels: ProviderModelsService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CURATOR_PROXY_MANAGER)
    private readonly curatorProxyManager: CuratorProxyManager,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_OPENROUTER_AUTH)
    private readonly openRouterAuth: IOpenRouterAuthService,
    /**
     * The shared 429 record written by the translation proxies. Registered as
     * an INSTANCE, so this is the same object they import.
     */
    @inject(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_QUOTA_STORE)
    private readonly quota: ProviderQuotaStore,
  ) {}

  /**
   * @param scope defaults to `'mainAgent'` so the pre-existing curator call
   *   site, which passes nothing, reads exactly the mapping it always read.
   * @throws ProviderQuotaError when the RESOLVED provider is still cooling down
   *   from a 429. See {@link assertNotCoolingDown} for why that check runs
   *   before anything else in this method.
   */
  async resolve(
    requestedProviderId: string,
    scope: ProviderTierScope = 'mainAgent',
  ): Promise<OneShotAuthOverride | null> {
    // Normalize older stored pins before comparing live connection ids.
    const pin = (requestedProviderId ?? '').trim();
    const requested = pin === 'claudeCli' ? CLAUDE_CLI_PROVIDER_ID : pin;
    const activeProviderId = this.providerModels.resolveActiveProviderId();
    // `''` means "inherit", so the provider that would actually be dialled is
    // the active one. Resolving it HERE, above the two early returns, is the
    // whole of the fix — see `assertNotCoolingDown`.
    const providerId = requested || activeProviderId;

    this.assertNotCoolingDown(providerId);

    assertGenericAuthProvider(providerId);
    this.assertKnownProvider(providerId);

    if (requested.length === 0) {
      return null;
    }
    if (requested === activeProviderId) {
      return null;
    }

    return this.resolveIsolatedAuth(providerId, scope);
  }

  private resolveIsolatedAuth(
    providerId: string,
    scope: ProviderTierScope,
  ): OneShotAuthOverride | Promise<OneShotAuthOverride> {
    if (
      providerId === ANTHROPIC_DIRECT_PROVIDER_ID ||
      providerId === 'apiKey'
    ) {
      return this.resolveDirectAnthropic();
    }
    const strategy = resolveStrategy(
      'thirdParty',
      getAnthropicProvider(providerId),
    );
    if (strategy === 'cli') {
      return this.resolveCli();
    }
    if (strategy === 'oauth-proxy' || strategy === 'local-proxy') {
      return this.resolveProxyProvider(providerId, scope);
    }
    if (providerId === 'openrouter') {
      return this.resolveProxyProvider(providerId, scope);
    }
    if (strategy === 'local-native') {
      return this.resolveLocalNative(providerId, scope);
    }
    return this.resolveThirdPartyApiKey(providerId, scope);
  }

  /**
   * Refuse to hand out credentials for a provider whose upstream is still
   * cooling down from a 429.
   *
   * ## Why this runs ABOVE the two `return null` branches
   *
   * `resolve()` answers `null` — "ride the active provider" — in two cases: the
   * caller named nothing, and the caller named the provider that is already
   * active. Both are the COMMON case for background work: every skill-synthesis
   * lane ships `provider: ''` by default, and in the run that produced this
   * check the exhausted subscription WAS the active provider. A quota check
   * placed after those returns is therefore dead code on precisely the path
   * that needs it — the caller would be told "ride the active provider", ride
   * it, and burn a full lane timeout against a dead endpoint, once per queued
   * row.
   *
   * So the gate is keyed on the provider that would actually be DIALLED
   * (`requested || active`), not on the one that was requested. Keying on a
   * resolved id is what the lane contract permits; naming a provider in a
   * branch is what it forbids, and there is no provider id in this method.
   *
   * Throwing rather than returning `null` is deliberate and matches
   * `ProviderAuthError`: `null` means "usable, just inherit", and a caller that
   * inherited here would put background work straight onto the exhausted
   * foreground quota — the exact defect the gate exists to stop.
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

  /**
   * Refuse a provider id the registry does not know, BEFORE the two
   * `return null` ("ride the active provider") branches below — same
   * placement reason as {@link assertNotCoolingDown}.
   *
   * `requested || activeProviderId` means an inherit call (`resolve('')`, or
   * `resolve()` naming the already-active provider) is keyed on the id that
   * would actually be dialled. Without this guard here, a session whose
   * SAVED active `anthropicProviderId` is a retired id (for example the
   * removed `kimi-code`) hits the `requested.length === 0` or
   * `requested === activeProviderId` return first and gets back `null` —
   * "usable, ride the active provider" — for a provider the registry no
   * longer has a base URL or key for, instead of the fail-closed
   * `ProviderAuthError` every other path through `resolve()` already gives
   * it (see `resolveThirdPartyApiKey`, `buildDraftOverride`, and the test
   * named for the retired `moonshot` id).
   *
   * Direct API key ids have no registry entry. The Claude CLI login
   * goes through the registry like other providers.
   */
  private assertKnownProvider(providerId: string): void {
    if (
      !providerId ||
      providerId === ANTHROPIC_DIRECT_PROVIDER_ID ||
      providerId === 'apiKey'
    ) {
      return;
    }
    if (!getAnthropicProvider(providerId)) {
      throw new ProviderAuthError(
        providerId,
        unavailableProviderMessage(providerId),
      );
    }
  }

  private async resolveDirectAnthropic(): Promise<OneShotAuthOverride> {
    const apiKey = await this.authSecrets.getCredential('apiKey');
    if (!apiKey?.trim()) {
      throw new ProviderAuthError(
        ANTHROPIC_DIRECT_PROVIDER_ID,
        'Anthropic API key is not configured.',
      );
    }
    const env = this.buildLaneEnv({ ANTHROPIC_API_KEY: apiKey.trim() });
    return { env };
  }

  private resolveCli(): OneShotAuthOverride {
    return { env: this.buildLaneEnv({}) };
  }

  private async resolveThirdPartyApiKey(
    providerId: string,
    scope: ProviderTierScope,
  ): Promise<OneShotAuthOverride> {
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
    // The Claude Agent SDK always appends `/v1/messages` to
    // ANTHROPIC_BASE_URL itself. Only a user-defined entry's base URL is free
    // text the user may have typed WITH a trailing `/v1`; a built-in
    // provider's registry base URL never carries one, so this must not run
    // for Z.AI, Requesty, and the like.
    const baseUrl = isCustomProviderId(providerId)
      ? stripAnthropicApiVersionSuffix(this.resolveProviderBaseUrl(providerId))
      : this.resolveProviderBaseUrl(providerId);
    const authEnvVar = getProviderAuthEnvVar(providerId);
    const values: AuthEnv = {
      ANTHROPIC_BASE_URL: baseUrl,
      [authEnvVar]: providerKey.trim(),
      ...this.buildTierValues(providerId, scope),
    };
    return { env: this.buildLaneEnv(values), baseUrl };
  }

  private resolveLocalNative(
    providerId: string,
    scope: ProviderTierScope,
  ): OneShotAuthOverride {
    const baseUrl = stripAnthropicApiVersionSuffix(
      this.resolveProviderBaseUrl(providerId),
    );
    // A local server needs no real credential, but the Anthropic client
    // refuses to send a request with none at all. The override is used as
    // the child's provider env as it stands, so it carries the placeholder
    // itself, as `ProviderEnvResolver.resolveLocalNative` does.
    const values: AuthEnv = {
      ANTHROPIC_BASE_URL: baseUrl,
      ANTHROPIC_AUTH_TOKEN: OLLAMA_AUTH_TOKEN_PLACEHOLDER,
      ...this.buildTierValues(providerId, scope),
    };
    return { env: this.buildLaneEnv(values), baseUrl };
  }

  private async resolveProxyProvider(
    providerId: string,
    scope: ProviderTierScope,
  ): Promise<OneShotAuthOverride> {
    await this.assertProxyAuthenticated(providerId);
    let handle: { url: string; token: string };
    try {
      handle = await this.curatorProxyManager.ensureProxy(providerId);
    } catch (error: unknown) {
      throw new ProviderAuthError(
        providerId,
        `Failed to start the local proxy for ${providerId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    const values: AuthEnv = {
      ANTHROPIC_BASE_URL: handle.url,
      ANTHROPIC_AUTH_TOKEN: handle.token,
      ...this.buildTierValues(providerId, scope),
    };
    return { env: this.buildLaneEnv(values), baseUrl: handle.url };
  }

  private async assertProxyAuthenticated(providerId: string): Promise<void> {
    if (providerId === 'openrouter') {
      if (!(await this.openRouterAuth.isAuthenticated())) {
        throw new ProviderAuthError(
          providerId,
          'OpenRouter is not authenticated.',
        );
      }
      return;
    }
  }

  /**
   * The resolved provider's tier mapping, read the same way the main agent
   * reads its own (`ProviderModelsService.applyPersistedTiers`): the user's
   * persisted override for `scope` wins, the provider entry's `defaultTiers`
   * back it, the provider's own live catalogue backs THAT, and a tier none of
   * the three can justify stays absent.
   *
   * Reading the override matters because a user who remapped haiku expects the
   * caller to follow that remap rather than the snapshot frozen into the
   * provider entry at release time.
   *
   * ## The live-catalogue link, and why this file needed its own (TASK_2026_262)
   *
   * That third link is NOT inherited from the chat path, and assuming it was is
   * the mistake this comment exists to stop. `applyPersistedTiers` writes the
   * global `authEnv` + `process.env`; {@link buildLaneEnv} then blanks every one
   * of `ALL_TIER_ENV_KEYS` out of the ambient env by design, precisely so a
   * background run cannot inherit the chat provider's mapping. So the chat
   * fix reaches this path only to be deleted by it, and the values here have to
   * be derived again from the RESOLVED provider's own catalogue.
   *
   * Without it, the case lanes exist for was the broken one: a user on direct
   * Anthropic who points the judge lane at `openrouter` to keep background work
   * off their paid quota. `resolveLaneModel` returns a bare tier alias for a
   * lane that names a provider (`lane-resolver.service.ts:110`), that alias is
   * resolved against THIS env by `SdkQueryRunner.buildOneShotOptions`
   * (`sdk-query-runner.service.ts:292-295`), and with no tier value here the
   * literal word `haiku` reached the endpoint. `openrouter`, `lm-studio` and
   * `requesty` declare no `defaultTiers`, which is exactly why the derivation
   * exists.
   *
   * `getLiveDerivedTiers` is a synchronous, global-inert read of the catalogue
   * the provider itself returned — the SAME function the chat path and the
   * per-workspace profile resolver use, so all three agree on what a tier
   * means. It writes nothing; only `setModelTier` on the `mainAgent` scope
   * does that, and this file never calls it.
   *
   * `scope` selects WHICH persisted mapping. `'lane'` reads
   * `provider.<id>.lane.modelTier.<tier>`; with nothing persisted every tier
   * comes back null and the `defaultTiers` fallback below supplies the values
   * — which is exactly "the haiku tier of the selected provider", with no
   * hardcoded model id anywhere. Reading a scope never writes globals; only
   * `ProviderModelsService.setModelTier` on the `mainAgent` scope does that.
   *
   * ## The tier-less case is NOT benign — the warning says so explicitly
   *
   * The earlier wording ("the caller will send the bare tier alias") is false
   * and was actively misleading to debug against. Traced downstream: an absent
   * `ANTHROPIC_DEFAULT_HAIKU_MODEL` means `ModelResolver.resolve('haiku')`
   * falls to `getDefaultTiers(env)` → `getActiveProviderId(env)`
   * (`agent-sdk/.../sdk-query-options-builder.ts`), which matches provider
   * entries by hostname SUBSTRING of `ANTHROPIC_BASE_URL`, ignoring port. For a
   * local-proxy provider that base url is `http://127.0.0.1:<ephemeral>`, and
   * the first registry entry whose hostname is contained in it is the
   * `127.0.0.1:11434` (Ollama) entry — so a caller pinned to LM Studio with no
   * haiku override is asked for Ollama's default haiku model. Only where NO
   * hostname matches (e.g. an OpenRouter provider) does the literal string
   * `haiku` reach the provider, which then 400s.
   *
   * This is TASK_2026_180 risk R7. The mitigation is structural rather than a
   * fix: every caller sets explicit `ANTHROPIC_DEFAULT_*_MODEL` values from
   * this method BEFORE any identification happens, so the substring match is
   * never consulted on the path that matters. Fixing
   * `getActiveProviderId`'s port-blind hostname match is a tracked follow-up
   * and deliberately out of scope here — which of hard-fail or a
   * caller-scoped default is right is a product decision about the tier-less
   * provider. The message must at least not claim the benign outcome.
   */
  private buildTierValues(
    providerId: string,
    scope: ProviderTierScope,
  ): AuthEnv {
    // Extracted to `provider-env-values.ts` so `ProviderEnvResolver` derives
    // tiers through the SAME code, not a second copy of this reasoning.
    return buildProviderTierValues(
      this.providerModels,
      this.logger,
      providerId,
      scope,
    );
  }

  /** The host-side saved endpoint for a provider (user override, else registry). */
  getSavedBaseUrl(providerId: string): string {
    return this.resolveProviderBaseUrl(providerId);
  }

  private resolveProviderBaseUrl(providerId: string): string {
    return resolveSavedProviderBaseUrl(this.config, providerId);
  }

  /**
   * Base URL for an `apiKey` draft. Ollama Cloud's registry URL is the local
   * daemon, but a key means direct ollama.com access — the same switch
   * LocalNativeStrategy makes at runtime. A saved URL override still wins.
   */
  private resolveDraftApiKeyBaseUrl(providerId: string): string {
    return resolveDraftApiKeyBaseUrl(this.config, providerId);
  }

  /**
   * The resolved provider's process env: ambient `process.env` with every
   * {@link CHAT_AUTH_KEYS} entry neutralised, then the resolved provider's own
   * values on top.
   *
   * ## The strip is carried by PRESENT keys whose value is `undefined`
   *
   * `base[key] = undefined` ASSIGNS rather than `delete`s, so each stripped key
   * is still an own enumerable property of the returned object. That is
   * load-bearing, not incidental. The consumer at
   * `agent-sdk/.../sdk-query-runner.service.ts` builds the subprocess env as
   * `{ ...process.env, ...buildTierEnvDefaults(authEnv), ...authEnv, ... }` —
   * it re-spreads the FULL ambient `process.env` and this return value lands
   * after it. A present-but-`undefined` key wins that last spread and blanks
   * the ambient value. A key that has been `delete`d does not appear in the
   * spread at all, so the chat provider's `process.env` value survives
   * untouched and the strip silently becomes a no-op.
   *
   * Anything that drops undefined-valued keys from this return breaks the
   * strip with no type error and no observable failure until a background run
   * happens on the chat provider's credentials: a JSON round-trip,
   * `Object.fromEntries(Object.entries(env).filter(([, v]) => v))`, a Zod
   * `.parse()` with a `Record<string, string>` shape, or a `structuredClone`
   * through an IPC boundary all do it. This is why the lane-side type is
   * `Readonly<Record<string, string | undefined>>` and never
   * `Record<string, string>`. `buildLaneEnv` pins the contract in
   * `provider-auth-resolver.spec.ts` with an explicit
   * `Object.prototype.hasOwnProperty` assertion rather than only
   * `toBeUndefined()`, because `toBeUndefined()` passes either way.
   */
  buildLaneEnv(values: AuthEnv): AuthEnv {
    const base: Record<string, string | undefined> = { ...process.env };
    for (const key of CHAT_AUTH_KEYS) {
      base[key] = undefined;
    }
    return { ...base, ...values } as AuthEnv;
  }

  /**
   * The credential + tier snapshot for probing a DRAFT connection
   * (`auth:verifyDraftConnection`), assembled by the SAME machinery as
   * {@link resolve}: {@link buildLaneEnv} strips the chat provider's ambient
   * identity, {@link buildTierValues} layers the named provider's tiers back
   * on, and {@link assertNotCoolingDown} gates a provider still cooling down
   * from a 429. One env assembler, not a second one.
   *
   * ## Why this is not `resolve()` with a parameter
   *
   * `resolve()` reads the PERSISTED credential on every branch
   * (`resolveDirectAnthropic`, `resolveThirdPartyApiKey`) — a draft's key is
   * not persisted, so routing a draft through `resolve` would require writing
   * it first, which is exactly what the draft flow must not do. This method
   * re-routes the same strategy matrix off the draft's own `authMode`, reads
   * the draft credential where one is needed, and delegates to the
   * persisted-OAuth paths (`'oauth'`, `'local-proxy'`) where the credential is
   * the OS token cache rather than a field the wizard holds.
   *
   * Never returns `null`, unlike `resolve()`: `null` there means "ride the
   * active provider", and a draft probe must exercise the DRAFT, never the
   * persisted route.
   *
   * @throws ProviderQuotaError when the draft's provider is still cooling down
   *   — same gate, same semantics as `resolve()`.
   * @throws ProviderAuthError when the draft cannot produce a usable
   *   credential at all (no key for a key-carrying mode, no base URL for a
   *   custom entry, proxy provider not signed in, proxy would not start).
   */
  async buildDraftOverride(
    draft: DraftConnectionInput,
  ): Promise<OneShotAuthOverride> {
    const providerId = draft.providerId.trim();
    assertGenericAuthProvider(providerId);
    const provider = getAnthropicProvider(providerId);

    // Same gate as `resolve()`, keyed on the provider that would actually be
    // dialled — the draft names exactly one, so there is no inherit case.
    this.assertNotCoolingDown(providerId);

    // Draft endpoints are per-query snapshots. Never start the persisted local
    // proxy here: that would verify its old upstream instead of the draft.
    if (
      (draft.authMode === 'local-native' || draft.authMode === 'local-proxy') &&
      draft.baseUrl?.trim()
    ) {
      const baseUrl = stripAnthropicApiVersionSuffix(draft.baseUrl.trim());
      const values: AuthEnv = {
        ANTHROPIC_BASE_URL: baseUrl,
        ...this.buildTierValues(providerId, 'mainAgent'),
        // Without a typed credential the child still needs one to send a
        // request at all; see `resolveLocalNative`.
        ...(draft.credential?.value.trim()
          ? {
              [getProviderAuthEnvVar(providerId)]:
                draft.credential.value.trim(),
            }
          : { ANTHROPIC_AUTH_TOKEN: OLLAMA_AUTH_TOKEN_PLACEHOLDER }),
      };
      return { env: this.buildLaneEnv(values), baseUrl };
    }

    switch (draft.authMode) {
      case 'cli':
        return this.resolveCli();
      // OAuth has no editable draft endpoint; use its authenticated proxy.
      case 'oauth':
        this.assertKnownProvider(providerId);
        return this.resolveProxyProvider(providerId, 'mainAgent');
      case 'local-proxy':
        return this.resolveProxyProvider(providerId, 'mainAgent');
      case 'local-native':
        return this.resolveLocalNative(providerId, 'mainAgent');
      case 'custom': {
        const draftKey = draft.credential?.value.trim();
        const rawDraftBaseUrl = draft.baseUrl?.trim();
        if (!draftKey) {
          throw new ProviderAuthError(
            providerId,
            'A draft API key is required to verify this connection.',
          );
        }
        if (!rawDraftBaseUrl) {
          throw new ProviderAuthError(
            providerId,
            'A base URL is required to verify a custom connection.',
          );
        }
        // The SDK always appends `/v1/messages` to ANTHROPIC_BASE_URL itself,
        // so a trailing `/v1` the user typed (copied from the endpoint's
        // OpenAI-style docs) must be stripped here too, or the probe doubles
        // the path exactly as the persisted connection would.
        const draftBaseUrl = stripAnthropicApiVersionSuffix(rawDraftBaseUrl);
        const values: AuthEnv = {
          ANTHROPIC_BASE_URL: draftBaseUrl,
          [getProviderAuthEnvVar(providerId)]: draftKey,
          ...this.buildTierValues(providerId, 'mainAgent'),
        };
        return { env: this.buildLaneEnv(values), baseUrl: draftBaseUrl };
      }
      case 'apiKey': {
        const draftKey = draft.credential?.value.trim();
        const isDirectAnthropic =
          providerId === ANTHROPIC_DIRECT_PROVIDER_ID ||
          providerId === 'apiKey';
        if (isDirectAnthropic) {
          if (!draftKey) {
            throw new ProviderAuthError(
              ANTHROPIC_DIRECT_PROVIDER_ID,
              'A draft API key is required to verify this connection.',
            );
          }
          return { env: this.buildLaneEnv({ ANTHROPIC_API_KEY: draftKey }) };
        }
        if (!draftKey) {
          // `getAnthropicProvider` answers undefined for a draft custom entry
          // id, so the display name is optional here.
          throw new ProviderAuthError(
            providerId,
            `A draft API key is required to verify the connection to ${
              provider?.name ?? providerId
            }.`,
          );
        }
        const draftBaseUrl = draft.baseUrl?.trim();
        // Same fail-closed guard as `resolveThirdPartyApiKey`: without a draft
        // base URL, an id the registry does not know (a retired provider such
        // as `moonshot`) would resolve through `getProviderBaseUrl` to the
        // default provider's host and send the draft key there.
        if (!draftBaseUrl && !provider) {
          throw new ProviderAuthError(
            providerId,
            unavailableProviderMessage(providerId),
          );
        }
        const baseUrl =
          draftBaseUrl || this.resolveDraftApiKeyBaseUrl(providerId);
        const authEnvVar = getProviderAuthEnvVar(providerId);
        const values: AuthEnv = {
          ANTHROPIC_BASE_URL: baseUrl,
          [authEnvVar]: draftKey,
          ...this.buildTierValues(providerId, 'mainAgent'),
        };
        return { env: this.buildLaneEnv(values), baseUrl };
      }
    }
  }
}
