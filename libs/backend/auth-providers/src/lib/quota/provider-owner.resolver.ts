/**
 * Provider owner resolver (TASK_2026_596, Decision 3; Gate 2 G3).
 *
 * The single place that turns identity material into a quota owner. Every
 * caller that needs an owner — the ledger, the plan-usage readers, the proxy
 * 429 hook, session routes, lanes and discovery — goes through the functions
 * or the class below. No other file hashes an identity or parses a credential.
 *
 * - The owner key is `<providerId>#<identityKind>:<fp>`, where `fp` is the
 *   first 16 lowercase hex characters of SHA-256 over
 *   `"ptah-quota-owner\0" + material`. That exact shape is what
 *   `parseQuotaOwnerRef` (agent-sdk) accepts on restore.
 * - Material (an email, an API key, a path) never leaves this module: it is
 *   not logged, not returned and not stored. Only the opaque key and a generic
 *   label ("Claude account") do.
 *
 * The key functions are module-level because the proxy base is not DI-built;
 * the `ProviderOwnerResolver` class wraps them for DI callers.
 */
import { normalizeCodexHomeKey } from '@ptah-extension/codex-runtime';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, posix, resolve, win32 } from 'node:path';
import { inject, injectable } from 'tsyringe';
import {
  CONNECTION_DISPLAY_NAMES,
  isClaudeConnectionProviderId,
  isNativeApiKeySlot,
  isNativeApiProviderId,
  nativeApiKeySlotFor,
  OLLAMA_CLOUD_DIRECT_BASE_URL,
  toCatalogueProviderId,
} from '@ptah-extension/shared';
import {
  Logger,
  TOKENS,
  type IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import type { ClaudeAccountRoute } from '@ptah-extension/auth-providers-tokens';
import {
  resolveClaudeConfigDir,
  SDK_TOKENS,
  sharedAmbientEnvSeed,
  type SessionQuotaProbe,
} from '@ptah-extension/agent-sdk';
import type {
  PlanLimitOwnerSnapshot,
  QuotaOwnerIdentityKind,
  QuotaOwnerRef,
} from '@ptah-extension/shared';
import { AUTH_PROVIDERS_TOKENS } from '../di/tokens';
import { ClaudeAmbientLoginStatusReader } from '../accounts/claude-ambient-login-status';
import {
  antigravityAcpLaunchProfileDir,
  antigravityProfileDir,
} from './antigravity-home';
import {
  hasOpenCodeGoCredentialSync,
  openCodeDataDir,
} from './opencode-go-credential';
import type { CodexHomeResolver } from '../providers/codex/codex-home-resolver';
import {
  CODEX_PROXY_TOKEN_PLACEHOLDER,
  type ICodexAccountUsageService,
} from '../providers/codex/codex-provider.types';
import { CUSTOM_PROXY_TOKEN_PLACEHOLDER } from '../providers/custom/custom-provider.types';
import {
  LOCAL_PROXY_TOKEN_PLACEHOLDER,
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
} from '../providers/local/local-provider.types';
import { OPENCODE_PROXY_TOKEN_PLACEHOLDER } from '../providers/opencode/opencode-provider.types';
import { OPENROUTER_PROXY_TOKEN_PLACEHOLDER } from '../providers/openrouter/openrouter-provider.types';
import { SAKANA_PROXY_TOKEN_PLACEHOLDER } from '../providers/sakana/sakana-provider.types';

const FINGERPRINT_DOMAIN = 'ptah-quota-owner\0';
const FINGERPRINT_LENGTH = 16;
const MAX_PROVIDER_ID_LENGTH = 64;

const CLAUDE_PROVIDER_ID = 'anthropic';
const CODEX_PROVIDER_ID = 'openai-codex';
/** Used when a session has no route at all, so no provider can be named. */
const UNROUTED_PROVIDER_ID = 'unknown';
/**
 * Secret-store slot prefix of a Ptah CLI agent's key. Mirrors
 * `PTAH_CLI_KEY_PREFIX` in cli-agent-runtime, which auth-providers cannot import.
 */
const PTAH_CLI_KEY_PREFIX = 'ptahCli';
const OLLAMA_CLOUD_DIRECT_HOST = new URL(OLLAMA_CLOUD_DIRECT_BASE_URL).hostname;

/**
 * Values Ptah hands to the SDK in place of a real key while a local proxy or
 * daemon owns authentication. They identify nobody, so they give `unknown`.
 */
const PLACEHOLDER_CREDENTIALS: ReadonlySet<string> = new Set([
  CODEX_PROXY_TOKEN_PLACEHOLDER,
  CUSTOM_PROXY_TOKEN_PLACEHOLDER,
  LOCAL_PROXY_TOKEN_PLACEHOLDER,
  OLLAMA_AUTH_TOKEN_PLACEHOLDER,
  OPENCODE_PROXY_TOKEN_PLACEHOLDER,
  OPENROUTER_PROXY_TOKEN_PLACEHOLDER,
  SAKANA_PROXY_TOKEN_PLACEHOLDER,
]);

/** Generic, non-secret display names. Unlisted providers read "Provider". */
const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  [CLAUDE_PROVIDER_ID]: 'Claude',
  [CODEX_PROVIDER_ID]: 'Codex',
  'codex-api': CONNECTION_DISPLAY_NAMES['codex-api'],
  'ollama-cloud': 'Ollama Cloud',
  opencode: 'OpenCode',
  'opencode-go': 'OpenCode',
  'opencode-zen': 'OpenCode',
  antigravity: 'Antigravity',
  grok: 'Grok',
  kimi: 'Kimi Code',
  'gemini-api': 'Gemini',
};

const KIND_LABEL_SUFFIX: Readonly<Record<QuotaOwnerIdentityKind, string>> = {
  account: 'account',
  credential: 'API key',
  'cli-store': 'CLI login',
  unknown: '(owner unknown)',
};

/** HTTP request headers as Node delivers them (`IncomingHttpHeaders`-like). */
export type OwnerRequestHeaders = Readonly<
  Record<string, string | readonly string[] | undefined>
>;

/** The `accountInfo()` answer the probe returns, or `null` when it had none. */
export type ClaudeAccountInfo = Awaited<
  ReturnType<SessionQuotaProbe['readAccount']>
>;

/** Identity only: configuration directories never contribute to a known owner. */
export function claudeAccountOwnerKey(
  account: ClaudeAccountInfo,
): string | null {
  const email = account?.email?.trim();
  return email
    ? accountOwnerKey(
        CLAUDE_PROVIDER_ID,
        `${email}\0${account?.organization?.trim() ?? ''}`,
      )
    : null;
}

/** Derives a Claude quota owner key from the stored identity digest. */
export function claudeOwnerKeyFromIdentityReference(
  ref: string,
): string | null {
  return /^[0-9a-f]{64}$/.test(ref)
    ? `${normaliseOwnerProviderId(CLAUDE_PROVIDER_ID)}#account:${ref.slice(0, FINGERPRINT_LENGTH)}`
    : null;
}

/** CLIs whose quota owner is the CLI's own credential store. */
export type CliStoreOwner = 'opencode' | 'antigravity' | 'grok' | 'kimi';

/** Live discovery metadata; never persisted on the strict owner reference. */
export interface OwnerResolutionDetails {
  readonly unknownReason?: PlanLimitOwnerSnapshot['unknownReason'];
  /** The same SDK process and native Claude configuration as other native routes. */
  readonly nativeClaudeRoute?: boolean;
  /** True only when accountInfo returned an account object without an email. */
  readonly confirmedMissingEmail?: boolean;
}

/**
 * `fp`: the first 16 lowercase hex characters of SHA-256 over the domain tag
 * plus the material. The only fingerprint implementation in the codebase.
 */
export function ownerFingerprint(material: string): string {
  return createHash('sha256')
    .update(FINGERPRINT_DOMAIN + material, 'utf8')
    .digest('hex')
    .slice(0, FINGERPRINT_LENGTH);
}

/**
 * The raw credential a request carries, or `null`.
 *
 * - Header names match case-insensitively; a repeated header uses its first value.
 * - A non-empty `x-api-key` wins and is taken as is (trimmed).
 * - Otherwise `authorization` loses exactly one `Bearer` or `Basic` scheme
 *   (case-insensitive, followed by whitespace). `Bearer Bearer K` gives
 *   `Bearer K`. A value without a recognised scheme is used raw.
 * - An empty result is `null`.
 */
export function credentialFromHeaders(
  headers: OwnerRequestHeaders,
): string | null {
  const apiKey = headerValue(headers, 'x-api-key');
  if (apiKey) return isPlaceholderCredential(apiKey) ? null : apiKey;
  const authorization = headerValue(headers, 'authorization');
  if (!authorization) return null;
  const credential = authorization
    .replace(/^(?:bearer|basic)(?:\s+|$)/i, '')
    .trim();
  return credential.length > 0 && !isPlaceholderCredential(credential)
    ? credential
    : null;
}

/** `<providerId>#credential:<fp>` over the trimmed raw credential. */
export function credentialOwnerKey(
  providerId: string,
  rawCredential: string,
): string {
  return ownerKey(providerId, 'credential', rawCredential.trim());
}

/** `<providerId>#account:<fp>` over a provider-verified account identity. */
export function accountOwnerKey(
  providerId: string,
  accountMaterial: string,
): string {
  return ownerKey(providerId, 'account', accountMaterial);
}

/**
 * `<providerId>#cli-store:<fp>` over the resolved store path, lower-cased on
 * Windows so drive-letter and folder case differences stay one owner.
 */
export function cliStoreOwnerKey(providerId: string, path: string): string {
  return ownerKey(providerId, 'cli-store', canonicalPath(path));
}

/**
 * `<providerId>#unknown:<fp>` over route material (a proxy instance id, a
 * `CODEX_HOME` path, a session or run id). Never treated as shared.
 */
export function unknownOwnerKey(
  providerId: string,
  routeMaterial: string,
): string {
  return ownerKey(providerId, 'unknown', routeMaterial);
}

/**
 * Lowercase slug accepted by `parseQuotaOwnerRef`
 * (`/^[a-z0-9][a-z0-9._-]{0,63}$/`). Anything outside it becomes `-`; an id
 * with nothing usable left becomes `unknown`. A native API connection keeps
 * its own id: it shares a catalogue, never an owner, with its CLI sibling.
 */
export function normaliseOwnerProviderId(providerId: string): string {
  const slug = providerId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .slice(0, MAX_PROVIDER_ID_LENGTH);
  if (slug.length === 0) return UNROUTED_PROVIDER_ID;
  return isNativeApiProviderId(slug) ? slug : toCatalogueProviderId(slug);
}

/**
 * The full owner reference for a key built by the functions above. The
 * identity kind is read back from the key, so a key and its ref never disagree.
 */
export function quotaOwnerRefFromKey(key: string): QuotaOwnerRef {
  const match = /^([^#]+)#(account|credential|cli-store|unknown):/.exec(key);
  if (!match) {
    throw new Error('Not a canonical quota owner key');
  }
  const providerId = match[1];
  const identityKind = match[2] as QuotaOwnerIdentityKind;
  return {
    providerId,
    identityKind,
    key,
    label: ownerLabel(providerId, identityKind),
  };
}

function ownerKey(
  providerId: string,
  kind: QuotaOwnerIdentityKind,
  material: string,
): string {
  return `${normaliseOwnerProviderId(providerId)}#${kind}:${ownerFingerprint(material)}`;
}

function ownerLabel(providerId: string, kind: QuotaOwnerIdentityKind): string {
  const name = PROVIDER_DISPLAY_NAMES[providerId] ?? 'Provider';
  return `${name} ${KIND_LABEL_SUFFIX[kind]}`;
}

function headerValue(
  headers: OwnerRequestHeaders,
  name: string,
): string | null {
  for (const [headerName, value] of Object.entries(headers)) {
    if (headerName.toLowerCase() !== name) continue;
    const first = typeof value === 'string' ? value : value?.[0];
    const trimmed = typeof first === 'string' ? first.trim() : '';
    if (trimmed.length > 0) return trimmed;
  }
  return null;
}

function canonicalPath(path: string): string {
  const resolved = resolve(path);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** The Claude login directory the ambient CLI reads: `CLAUDE_CONFIG_DIR`, else `~/.claude`. */
function claudeLoginStore(): string {
  return canonicalPath(resolveClaudeConfigDir([process.env]));
}

/**
 * True for a value Ptah stores or sends in place of a real key while a local
 * proxy or daemon owns authentication. It identifies nobody.
 */
export function isPlaceholderCredential(value: string): boolean {
  return PLACEHOLDER_CREDENTIALS.has(value.trim());
}

/**
 * True when an Ollama Cloud Ptah CLI agent's own slot holds no key of its own
 * — it is empty or holds the ollama.com sign-in placeholder — so the agent
 * bills, and is read through, the shared `ollama-cloud` provider key.
 */
export function usesOllamaSignInFallback(raw: string | undefined): boolean {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return value.length === 0 || value === OLLAMA_AUTH_TOKEN_PLACEHOLDER;
}

/** Secret-store slot of a Ptah CLI agent's own key (`ptahCli.<id>`). */
export function ptahCliKeySlot(ptahCliId: string): string {
  return `${PTAH_CLI_KEY_PREFIX}.${ptahCliId}`;
}

/**
 * The secret slot that holds a provider's own key, or `null` when the provider
 * owns none. A native API connection reads its mapped slot. That slot's name
 * and the Antigravity CLI connection never read a saved API key (D-12).
 */
function providerKeySlot(providerId: string): string | null {
  const nativeSlot = nativeApiKeySlotFor(providerId);
  if (nativeSlot) return nativeSlot;
  return isNativeApiKeySlot(providerId) || providerId === 'antigravity-cli'
    ? null
    : providerId;
}

/** A stored key that identifies someone, or `null` for absent / placeholder. */
function realCredential(raw: string | undefined): string | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (trimmed.length === 0 || isPlaceholderCredential(trimmed)) return null;
  return trimmed;
}

/**
 * DI face of the owner functions. Every method returns a complete
 * {@link QuotaOwnerRef}; none throws, and none returns or logs material.
 */
@injectable()
export class ProviderOwnerResolver {
  // Metadata follows this exact owner object; copying it loses the WeakMap entry.
  private readonly details = new WeakMap<
    QuotaOwnerRef,
    OwnerResolutionDetails
  >();

  detailsFor(owner: QuotaOwnerRef): OwnerResolutionDetails {
    return this.details.get(owner) ?? {};
  }

  private mark(
    owner: QuotaOwnerRef,
    details: OwnerResolutionDetails,
  ): QuotaOwnerRef {
    this.details.set(owner, details);
    return owner;
  }
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.AUTH_SECRETS_SERVICE)
    private readonly authSecrets: IAuthSecretsService,
    @inject(SDK_TOKENS.SDK_SESSION_QUOTA_PROBE)
    private readonly probe: SessionQuotaProbe,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_ACCOUNT_USAGE)
    private readonly codexAccountUsage: ICodexAccountUsageService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER)
    private readonly codexHome: CodexHomeResolver,
    @inject(ClaudeAmbientLoginStatusReader)
    private readonly ambientClaude: Pick<
      ClaudeAmbientLoginStatusReader,
      'accountIdentity'
    >,
  ) {}

  /**
   * The owner of the key stored for a provider. A main session routed through
   * a proxy carries only a placeholder, so its owner is this stored key — the
   * same one the proxy sends upstream.
   *
   * This is the key stored now. Spend of a `gemini-api` run uses
   * {@link ownerForCredential} with the key bound at launch instead.
   */
  async ownerForProviderKey(providerId: string): Promise<QuotaOwnerRef> {
    if (providerId === 'codex-api') return this.ownerForCodexApiHome();
    if (providerId === CODEX_PROVIDER_ID) return this.ownerForCodexHome();
    const slot = providerKeySlot(providerId);
    const credential = slot ? await this.readSecret(slot, providerId) : null;
    const owner = quotaOwnerRefFromKey(
      credential
        ? credentialOwnerKey(providerId, credential)
        : unknownOwnerKey(providerId, `provider-key:${providerId}`),
    );
    return credential
      ? owner
      : this.mark(
          { ...owner, label: `${owner.label} (key unavailable)` },
          { unknownReason: 'missing-api-key' },
        );
  }

  /**
   * The owner of a credential already in hand (issue #1727), never a
   * secret-store re-read. A direct-Anthropic run's own captured key may
   * differ from what is currently stored — supplied only via
   * `ANTHROPIC_API_KEY`, or rotated after the run started — so hashing the
   * run's own value, not today's stored one, keeps its owner stable and
   * correct for the key it actually billed with.
   */
  ownerForCredential(providerId: string, rawCredential: string): QuotaOwnerRef {
    if (providerId === 'codex-api') return this.ownerForCodexApiHome();
    if (providerId === CODEX_PROVIDER_ID) return this.ownerForCodexHome();
    const credential = realCredential(rawCredential);
    return quotaOwnerRefFromKey(
      credential
        ? credentialOwnerKey(providerId, credential)
        : unknownOwnerKey(providerId, `provider-key:${providerId}`),
    );
  }

  /** The owner of a Ptah CLI agent's own key (`ptahCli.<id>` slot). */
  async ownerForPtahCli(
    ptahCliId: string,
    providerId: string,
  ): Promise<QuotaOwnerRef> {
    const raw = await this.readStoredValue(
      ptahCliKeySlot(ptahCliId),
      providerId,
    );
    // An Ollama Cloud agent signed in through ollama.com keeps the sign-in
    // placeholder (or nothing) in its own slot and bills the account behind
    // the shared `ollama-cloud` provider key; an agent with its own real key
    // bills that key's account. `PlanCredentialSource` applies the same rule,
    // so the owner and the key a usage read sends always match.
    if (
      raw !== null &&
      normaliseOwnerProviderId(providerId) === 'ollama-cloud' &&
      usesOllamaSignInFallback(raw)
    ) {
      return this.ownerForProviderKey('ollama-cloud');
    }
    const credential = raw === null ? null : realCredential(raw);
    const owner = quotaOwnerRefFromKey(
      credential
        ? credentialOwnerKey(providerId, credential)
        : unknownOwnerKey(providerId, `ptah-cli:${ptahCliId}`),
    );
    return credential
      ? owner
      : this.mark(
          { ...owner, label: `${owner.label} (key unavailable)` },
          { unknownReason: 'missing-api-key' },
        );
  }

  /**
   * A Claude subscription owner from `accountInfo()`: email plus organization.
   * Without an email the owner is unknown, keyed by `routeMaterial` (the
   * session or run the account was read for).
   */
  ownerForClaudeAccount(
    account: ClaudeAccountInfo,
    routeMaterial: string,
  ): QuotaOwnerRef {
    const key = claudeAccountOwnerKey(account);
    if (!key) {
      return this.mark(
        {
          ...quotaOwnerRefFromKey(
            unknownOwnerKey(CLAUDE_PROVIDER_ID, routeMaterial),
          ),
          label: 'Claude identity unavailable (no email)',
        },
        {
          unknownReason:
            account === null ? 'unresolved-route' : 'missing-account-email',
          confirmedMissingEmail: account !== null,
        },
      );
    }
    return quotaOwnerRefFromKey(key);
  }

  /**
   * Reads the Claude CLI login identity (bounded and cached by its reader) and
   * names the owner of that account. The identity is the same email and
   * organization digest `ownerForClaudeAccount` hashes from a lane's
   * `accountInfo()`, so a lane's recorded owner and this lookup agree. A
   * failed or email-less read stays an unknown owner keyed by the login store,
   * never shared with another one.
   */
  async resolveClaudeCliOwner(): Promise<QuotaOwnerRef> {
    const identity = await this.ambientClaude.accountIdentity();
    const key = identity ? claudeOwnerKeyFromIdentityReference(identity) : null;
    if (key) return quotaOwnerRefFromKey(key);
    return this.mark(
      {
        ...quotaOwnerRefFromKey(
          unknownOwnerKey(
            CLAUDE_PROVIDER_ID,
            `claude-cli:${claudeLoginStore()}`,
          ),
        ),
        label: 'Claude identity unavailable',
      },
      { unknownReason: 'unresolved-route' },
    );
  }

  /**
   * The Codex account last read from the requested home (default when omitted).
   * Unknown owners use that home; lexical aliases of the default share its key.
   */
  ownerForCodexHome(home?: string): QuotaOwnerRef {
    const key = this.codexAccountUsage.currentOwnerKey(home);
    if (key) return quotaOwnerRefFromKey(key);
    const owner = quotaOwnerRefFromKey(
      unknownOwnerKey(CODEX_PROVIDER_ID, this.codexOwnerHome(home)),
    );
    return this.mark(
      { ...owner, label: 'Codex identity unavailable' },
      { unknownReason: 'codex-not-read' },
    );
  }

  /** Snapshot identity only. Saved and externally confirmed keys share the home. */
  ownerForCodexApiHome(home?: string): QuotaOwnerRef {
    return {
      ...quotaOwnerRefFromKey(
        unknownOwnerKey('codex-api', this.codexOwnerHome(home)),
      ),
      label: CONNECTION_DISPLAY_NAMES['codex-api'],
    };
  }

  /** Keep all API spend at the original home address across key replacements. */
  codexApiSpendOwnerKey(home?: string): string {
    return unknownOwnerKey(CODEX_PROVIDER_ID, this.codexOwnerHome(home));
  }

  private codexOwnerHome(home?: string): string {
    if (home !== undefined) {
      try {
        if (
          normalizeCodexHomeKey(home, process.platform) ===
          normalizeCodexHomeKey(this.codexHome.path, process.platform)
        ) {
          return this.codexHome.path;
        }
      } catch {
        // Invalid homes remain isolated unknown owners, without failing discovery.
      }
    }
    return home ?? this.codexHome.path;
  }

  /**
   * Establish the Codex account owner before discovery snapshots it. The
   * account service coalesces and caches this App Server read, so the usage
   * reader immediately following discovery reuses the same result.
   */
  async resolveCodexHomeOwner(home?: string): Promise<QuotaOwnerRef> {
    if (!this.codexAccountUsage.currentOwnerKey(home)) {
      if (home === undefined) {
        await this.codexAccountUsage.getAccountUsage();
      } else {
        await this.codexAccountUsage.getAccountUsage({ home });
      }
    }
    return this.ownerForCodexHome(home);
  }

  /** A CLI whose quota follows its own on-disk credential store. */
  ownerForCliStore(cli: CliStoreOwner): QuotaOwnerRef {
    return quotaOwnerRefFromKey(cliStoreOwnerKey(cli, cliStorePath(cli)));
  }

  /**
   * The owner an OpenCode lane bills. A model with a provider prefix other than
   * `opencode-go` (Zen, a third-party key) bills the OpenCode store. Otherwise
   * an OpenCode Go key in that store makes the Go subscription the owner, keyed
   * by the same directory the Go reader reads; without one the store owns it.
   */
  ownerForOpenCode(model?: string): QuotaOwnerRef {
    const slash = model?.indexOf('/') ?? -1;
    const provider =
      model && slash > 0 ? model.slice(0, slash).trim().toLowerCase() : '';
    if (provider && provider !== 'opencode-go') {
      return this.ownerForCliStore('opencode');
    }
    if (hasOpenCodeGoCredentialSync()) {
      return quotaOwnerRefFromKey(
        cliStoreOwnerKey('opencode-go', openCodeDataDir()),
      );
    }
    return this.ownerForCliStore('opencode');
  }

  /** Antigravity usage is scoped to the CLI store. */
  ownerForAntigravity(): QuotaOwnerRef {
    return quotaOwnerRefFromKey(antigravityCliStoreOwnerKey());
  }

  /**
   * The quota owner an unchanged Antigravity subscription ACP launch uses.
   *
   * ACP lanes keep the host sign-in env by design: on Windows a `HOME`
   * override leaves `USERPROFILE` untouched, and an empty profile can still
   * use the shared OS keyring. Attribute limits to the verified launch
   * profile's CLI store when local account material is present, or mark the
   * run unverified (`unknown`) so another profile's store is never polluted.
   */
  ownerForAntigravityAcpLaunch(
    env: NodeJS.ProcessEnv = process.env,
    exists: (path: string) => boolean = existsSync,
    platform: NodeJS.Platform = process.platform,
    launchId?: string,
  ): QuotaOwnerRef {
    const profileDir = antigravityAcpLaunchProfileDir(env, exists, platform);
    if (profileDir) {
      const resolved =
        platform === 'win32'
          ? win32.resolve(profileDir).toLowerCase()
          : posix.resolve(profileDir);
      return quotaOwnerRefFromKey(
        ownerKey('antigravity', 'cli-store', resolved),
      );
    }
    return quotaOwnerRefFromKey(
      unknownOwnerKey(
        'antigravity',
        launchId ? `acp-unverified:${launchId}` : 'acp-unverified',
      ),
    );
  }

  /**
   * The owner of a main session, from the route its record was created with:
   *
   * - `native` — the Claude account of that session's own `Query`.
   * - `direct-key` — the stored key of the route's provider.
   * - `proxy` — Codex resolves through its account home, other providers
   *   through their stored key.
   * - no record, no route, or a proxy without a provider id — unknown, keyed
   *   by the session.
   */
  async ownerForSession(
    sessionId: string,
    accountRoute?: ClaudeAccountRoute,
  ): Promise<QuotaOwnerRef> {
    if (accountRoute?.kind === 'named') {
      let account: ClaudeAccountInfo = null;
      try {
        const result = await this.probe.readAccountForRoute(
          sessionId,
          accountRoute,
        );
        if (result.status === 'available') account = result.value;
      } catch {
        // degradation-audit: optional-capability - failed identity proof stays unknown.
      }
      // Failed proof remains specific to this route/run; never reuse an identity.
      return this.ownerForClaudeAccount(
        account,
        JSON.stringify([
          accountRoute.routeFingerprint,
          accountRoute.routeRevision,
          accountRoute.authEpoch,
          accountRoute.runId,
          sessionId,
        ]),
      );
    }
    const route = this.probe.sessionRoute(sessionId);
    const sessionMaterial = `session:${sessionId}`;
    if (
      route?.routeKind === 'proxy' &&
      !route.providerId &&
      route.baseUrlHost === OLLAMA_CLOUD_DIRECT_HOST
    ) {
      return this.ownerForProviderKey('ollama-cloud');
    }
    // The 127.0.0.1:11434 daemon route is shared by local Ollama and Ollama
    // Cloud fallback. Its route has no selected provider/auth-method evidence,
    // so it deliberately remains an unknown owner rather than being guessed.
    if (!route || route.routeKind === 'unknown' || !route.providerId) {
      const owner = quotaOwnerRefFromKey(
        unknownOwnerKey(
          route?.providerId ?? UNROUTED_PROVIDER_ID,
          sessionMaterial,
        ),
      );
      return this.mark(
        {
          ...owner,
          label:
            route?.providerId === 'ollama-cloud'
              ? 'Ollama route unresolved'
              : `${owner.label} (route unresolved)`,
        },
        {
          unknownReason:
            route?.providerId === 'ollama-cloud'
              ? 'unrouted-daemon'
              : 'unresolved-route',
          nativeClaudeRoute:
            route?.routeKind === 'unknown' &&
            isClaudeConnectionProviderId(route.providerId ?? ''),
        },
      );
    }
    if (route.providerId === 'codex-api') return this.ownerForCodexApiHome();
    // The route records no launch key. Reading the current slot would move
    // spend when the key is replaced, so the run stays unattributed.
    if (isNativeApiProviderId(route.providerId)) {
      const owner = quotaOwnerRefFromKey(
        unknownOwnerKey(route.providerId, sessionMaterial),
      );
      return this.mark(
        { ...owner, label: `${owner.label} (launch key not bound)` },
        { unknownReason: 'unresolved-route' },
      );
    }
    switch (route.routeKind) {
      case 'native': {
        const account = await this.probe.readAccount(sessionId);
        const owner = this.ownerForClaudeAccount(account, sessionMaterial);
        if (owner.identityKind === 'unknown') {
          return this.mark(owner, {
            ...this.detailsFor(owner),
            nativeClaudeRoute: true,
          });
        }
        return owner;
      }
      case 'direct-key':
        return this.ownerForProviderKey(route.providerId);
      case 'proxy':
        if (normaliseOwnerProviderId(route.providerId) === CODEX_PROVIDER_ID) {
          return this.ownerForCodexHome();
        }
        return this.ownerForProviderKey(route.providerId);
    }
  }

  /** The secret in `slot`, or `null`. A failed read is logged without detail. */
  private async readSecret(
    slot: string,
    providerId: string,
  ): Promise<string | null> {
    const raw = await this.readStoredValue(slot, providerId);
    return raw === null ? null : realCredential(raw);
  }

  /**
   * What `slot` holds as stored (possibly empty or a placeholder), or `null`
   * when the store could not be read. A failed read is logged without detail.
   *
   * Direct Anthropic (issue #1727) has no provider-key slot of its own: its
   * key is the dedicated `apiKey` credential a Claude run's own `AuthEnv`
   * carries (`ProviderEnvResolver.resolveDirectAnthropic`), not a
   * `provider.<id>` slot, which stays empty for it. The same credential is
   * also configurable via a bare `ANTHROPIC_API_KEY` with no stored
   * credential at all (`createAuthCredentialProbe`'s `hasAnthropicApiKey`),
   * so an empty stored value falls back to that env var, same as there.
   */
  private async readStoredValue(
    slot: string,
    providerId: string,
  ): Promise<string | undefined | null> {
    try {
      if (isClaudeConnectionProviderId(slot)) {
        const stored = await this.authSecrets.getCredential('apiKey');
        // The startup seed, not live `process.env` (scrubbed at startup, D-1).
        return stored?.trim()
          ? stored
          : sharedAmbientEnvSeed().value('ANTHROPIC_API_KEY');
      }
      return await this.authSecrets.getProviderKey(slot);
    } catch {
      // degradation-audit: reported - logged at warn with the provider id only;
      // the owner falls back to unknown.
      // The secret store's error text may quote the slot's contents; only the
      // provider id is kept, and the owner falls back to unknown.
      this.logger.warn('[ProviderOwnerResolver] provider key read failed', {
        providerId: normaliseOwnerProviderId(providerId),
      });
      return null;
    }
  }
}

export function antigravityCliStoreOwnerKey(): string {
  return cliStoreOwnerKey('antigravity', cliStorePath('antigravity'));
}

export function kimiCliStoreOwnerKey(): string {
  return cliStoreOwnerKey('kimi', cliStorePath('kimi'));
}

function cliStorePath(cli: CliStoreOwner): string {
  if (cli === 'grok') {
    return process.env['GROK_HOME']?.trim() || join(homedir(), '.grok');
  }
  if (cli === 'kimi')
    return (
      process.env['KIMI_CODE_HOME']?.trim() || join(homedir(), '.kimi-code')
    );
  if (cli === 'opencode') return openCodeDataDir();
  // Antigravity has no confirmed config-home variable; its profile is
  // `~/.gemini`, resolved the way its quota child resolves it (issue #1795).
  return antigravityProfileDir();
}
