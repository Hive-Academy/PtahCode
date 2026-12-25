import type { AuthStrategyType } from '../auth-strategy.types';
import type { ProviderModelTier } from './rpc-providers.types';
import type { ProviderSessionProfileId } from '../provider-session-profile.types';
import type { NativeApiProviderId } from '../../providers/native-connection-ids';

/**
 * Authentication RPC Type Definitions
 *
 * Types for auth:getHealth, auth:saveSettings, auth:testConnection,
 * auth:codexLogin, auth:getAuthStatus
 */

/** Supported authentication methods */
export type AuthMethod = 'apiKey' | 'claudeCli' | 'thirdParty';

/** Parameters for auth:getHealth RPC method */
export type AuthGetHealthParams = Record<string, never>;

/** Response from auth:getHealth RPC method */
export interface AuthGetHealthResponse {
  success: boolean;
  health: {
    status: string;
    lastCheck: number;
    errorMessage?: string;
    responseTime?: number;
    uptime?: number;
  };
}

/** Parameters for auth:saveSettings RPC method */
export interface AuthSaveSettingsParams {
  authMethod: AuthMethod;
  anthropicApiKey?: string;
  /** Provider API key - used for OpenRouter, Z.AI, etc. */
  providerApiKey?: string;
  /** Selected Anthropic-compatible provider ID */
  anthropicProviderId?: string;
  applyTo?: 'global' | 'app' | 'workspace';
}

/** Response from auth:saveSettings RPC method */
export interface AuthSaveSettingsResponse {
  success: boolean;
  error?: string;
}

/** Parameters for auth:testConnection RPC method */
export type AuthTestConnectionParams = Record<string, never>;

/** Response from auth:testConnection RPC method */
export interface AuthTestConnectionResponse {
  success: boolean;
  health: {
    status: string;
    lastCheck: number;
    errorMessage?: string;
    responseTime?: number;
    uptime?: number;
  } | null;
  errorMessage?: string;
}

/** In-app Codex sign-in mode. */
export type CodexLoginMode = 'browser' | 'device';

/** Phase of an in-app Codex sign-in. The last three states are terminal. */
export type CodexLoginStatus =
  | 'starting'
  | 'running'
  | 'awaiting-user'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

/** Display-safe failure category for an in-app Codex sign-in. */
export type CodexLoginErrorCode =
  | 'unavailable'
  | 'spawn-failed'
  | 'exited'
  | 'timeout'
  | 'no-credentials';

/** Sign-in snapshot returned by the RPC and sent as a status push. */
export interface CodexLoginState {
  readonly attemptId: string;
  readonly status: CodexLoginStatus;
  readonly mode: CodexLoginMode;
  readonly executableSource?: 'installed' | 'bundled';
  /** Validated HTTPS URL only. */
  readonly verificationUrl?: string;
  readonly userCode?: string;
  /** Set after the host's browser-open attempt returns or throws. */
  readonly browserOpened?: boolean;
  readonly errorCode?: CodexLoginErrorCode;
  readonly exitCode?: number | null;
  /** Fixed host copy; never raw CLI output or provider errors. */
  readonly error?: string;
}

/** Safe projection of the host snapshot. Only the host resolves the home. */
export interface CodexHomeSnapshot {
  readonly homeAccount:
    | 'chatgpt'
    | 'apiKey'
    | 'signedOut'
    | 'unknown'
    | 'homeMissing';
  readonly installed: boolean;
  readonly ptahActivated: boolean;
  readonly activeAccountConfirmed: boolean;
  readonly revision: number;
  readonly busy: boolean;
  readonly reason?:
    | 'missing-executable'
    | 'unknown'
    | 'home-missing'
    | 'storage'
    | 'slot'
    | 'stale';
}

export type CodexActivationConfirmation = 'A' | 'F' | 'H';
/** @deprecated Legacy client contract. Activation and consent are unavailable. */
export type CodexKeyIntent = 'store-only' | 'store-and-activate';

/** @deprecated Legacy client contract. Activation and consent are unavailable. */
export interface AuthActivateSavedCodexKeyParams {
  readonly expectedRevision: number;
  readonly confirmation: CodexActivationConfirmation;
}

/** @deprecated Legacy client contract. Activation and consent are unavailable. */
export type AuthSetCodexActiveAccountConsentParams = {
  readonly expectedRevision: number;
} & (
  | { readonly use: true; readonly confirmation: 'E' }
  | { readonly use: false; readonly confirmation?: never }
);

/** @deprecated Retained for the refusal returned to legacy activation and consent clients. */
export interface CodexCommandResult {
  readonly success: boolean;
  readonly codexHome: CodexHomeSnapshot;
  readonly storage: 'unchanged' | 'saved' | 'deleted' | 'failed';
  readonly activation: 'unchanged' | 'activated' | 'failed' | 'unconfirmed';
  readonly logout: 'unchanged' | 'signed-out' | 'skipped' | 'failed';
  readonly reason?:
    | 'confirmation-required'
    | 'busy'
    | 'unavailable'
    | 'key-missing'
    | 'key-unreadable'
    | 'storage-failed'
    | 'activation-failed'
    | 'ownership-unconfirmed'
    | 'logout-failed'
    | 'consent-failed';
}

/** B is required when switching away from an API or unknown account. */
export interface AuthCodexLoginParams {
  readonly expectedRevision: number;
  readonly confirmation?: 'B';
  readonly mode?: CodexLoginMode;
  readonly restart?: boolean;
}

/** Response from auth:codexLogin RPC method */
export interface AuthCodexLoginResponse {
  readonly codexHome?: CodexHomeSnapshot;
  readonly reason?: CodexCommandResult['reason'];
  /** With state, true for a live or succeeded attempt; false for failed or cancelled. */
  success: boolean;
  /** Fixed copy for failed attempts; absent for cancelled attempts. */
  error?: string;
  /** Current sign-in state; absent for the existing CLI login path. */
  state?: CodexLoginState;
}

export type AuthCodexLoginCancelParams = Record<string, never>;

export interface AuthCodexLoginCancelResponse {
  cancelled: boolean;
}

export type ReadinessTrigger = 'mount' | 'follow-up' | 'recheck';

export type CodexSignInOutcome =
  | 'signed-in'
  | 'stale'
  | 'signed-out'
  | 'unreadable'
  | 'timeout';

export type CodexReadinessBinary =
  | { readonly state: 'found'; readonly path: string; readonly version: string; readonly source: 'installed' | 'bundled' }
  | { readonly state: 'missing' }
  | { readonly state: 'unknown'; readonly reason: 'timeout' | 'local' };

export interface CodexReadinessSignIn {
  readonly outcome: CodexSignInOutcome;
  readonly unreadable?: 'auth-file' | 'home';
}

export interface AuthGetCodexReadinessParams {
  readonly refresh?: boolean;
  readonly trigger?: ReadinessTrigger;
}

export interface AuthGetCodexReadinessResponse {
  readonly binary: CodexReadinessBinary;
  readonly signIn: CodexReadinessSignIn;
  readonly checkedAt: string;
}

/** Parameters for auth:getAuthStatus RPC method */
export interface AuthGetAuthStatusParams {
  /** Optional provider ID to check key status for (defaults to persisted config value) */
  providerId?: string;
}

/**
 * Anthropic-compatible provider info for UI display
 *
 * NOTE: This interface mirrors `AnthropicProvider` from `@ptah-extension/agent-sdk`
 * (libs/backend/agent-sdk/src/lib/helpers/anthropic-provider-registry.ts).
 * Any changes to the shared fields in AnthropicProvider must be reflected here,
 * and vice versa.
 * The `shared` library cannot import from `agent-sdk` due to dependency direction constraints.
 */
export interface AnthropicProviderInfo {
  /** Provider identifier */
  id: string;
  /** Display name */
  name: string;
  /** Short description */
  description: string;
  /** URL to obtain API keys */
  helpUrl: string;
  /** Expected key prefix (empty if none) */
  keyPrefix: string;
  /** Placeholder text for key input */
  keyPlaceholder: string;
  /** Masked key display text */
  maskedKeyDisplay: string;
  /** Whether this provider supports dynamic model listing via API */
  hasDynamicModels?: boolean;
  /** Authentication type: 'apiKey' (default), 'oauth' (e.g., Codex), or 'none' (local providers) */
  authType?: 'apiKey' | 'oauth' | 'none';
  /** Whether this is a local provider (no API key needed) */
  isLocal?: boolean;
  /** Base URL for the provider API endpoint (used for local provider endpoint display) */
  baseUrl?: string;
  /**
   * Whether this provider supports an OPTIONAL API key.
   *
   * Distinct from `authType: 'apiKey'` (required key that drives strategy
   * routing). When true, the provider keeps its existing `authType` (typically
   * `'none'` for local-routed providers) but the UI should still surface an
   * API-key input. Currently used by `ollama-cloud` to unlock metadata-only
   * features (live model discovery, per-token pricing) while inference
   * continues to work without a key.
   */
  supportsOptionalApiKey?: boolean;
  /**
   * An OAuth provider that also accepts a stored API key when its sign-in is
   * unavailable. The UI shows the sign-in AND an
   * optional key input. Distinct from `supportsOptionalApiKey` (Ollama-style
   * metadata key) — see `AnthropicProvider.apiKeyFallback`.
   */
  apiKeyFallback?: boolean;
  /**
   * Whether this provider runs on the host's AMBIENT Claude credentials
   * (`~/.claude`) rather than any endpoint or key of its own — currently only
   * `claude-cli` ("Claude (Subscription)").
   *
   * Surfaced so UIs stop mis-rendering it. `nativeAuth` providers declare
   * `authType: 'none'` with `baseUrl: ''`, which is indistinguishable from a
   * local provider through the rest of this payload — that is exactly how the
   * TUI ended up offering the Claude Subscription tile as a localhost server
   * with a fabricated endpoint. A `nativeAuth` tile must show no endpoint and
   * collect no key.
   *
   * @see resolveStrategy — the same flag routes this provider to the `'cli'`
   * strategy so the Agent SDK keeps its default credential chain.
   */
  nativeAuth?: boolean;
}

/**
 * Masked, display-only hint of a stored key: four bullets (U+2022), a space,
 * then the LAST 4 characters of the stored secret (`'•••• 8f21'`).
 *
 * SECURITY: computed in the extension host from the stored secret; the full
 * key and every other part of it stay in the host. Absent when no key is
 * stored, when the stored key is shorter than 12 characters (the last 4 would
 * be too large a share of it), or when the key store could not be read. The
 * hint is never accepted as input, never logged and never echoed in an error.
 */
export type StoredKeyHint = string;

/** Storage evidence only. A saved key does not establish authentication. */
export type NativeApiKeyStatus =
  | { readonly status: 'saved'; readonly keyHint?: StoredKeyHint }
  | { readonly status: 'missing' | 'unreadable' | 'disabled' };

/**
 * Response from auth:getAuthStatus RPC method
 *
 * SECURITY: This response NEVER contains a credential value. It carries
 * presence flags plus, at most, the masked `apiKeyHint` ({@link StoredKeyHint}:
 * bullets + last 4 characters, host-computed, only for keys of 12 or more
 * characters).
 */
export interface AuthGetAuthStatusResponse {
  readonly codexHome?: CodexHomeSnapshot;
  /** Whether API key is configured in SecretStorage */
  hasApiKey: boolean;
  /** Masked hint of the stored Claude API key; see {@link StoredKeyHint}. */
  apiKeyHint?: StoredKeyHint;
  /** Whether provider API key is configured for the currently selected provider */
  hasOpenRouterKey: boolean;
  /** Whether ANY provider has a key configured (covers all third-party providers) */
  hasAnyProviderKey?: boolean;
  /** Current auth method preference */
  authMethod: AuthMethod;
  /** Currently selected Anthropic-compatible provider ID */
  anthropicProviderId: string;
  /** Available Anthropic-compatible providers */
  availableProviders: AnthropicProviderInfo[];
  /** Whether Codex auth file exists and has valid tokens */
  codexAuthenticated?: boolean;
  /** Whether the Codex OAuth token is expired/stale */
  codexTokenStale?: boolean;
  /** The Codex home does not exist yet (first run) — distinct from a real read error. */
  codexHomeMissing?: boolean;
  /** Whether Claude CLI is installed and detected on the system */
  claudeCliInstalled?: boolean;
  /**
   * One row per provider-session profile this host admits; a profile with no
   * row is not offered. Never carries a credential.
   */
  providerSessionStatus?: Partial<
    Record<ProviderSessionProfileId, ProviderSessionAuthStatus>
  >;
  /** Per connection, independent of the CLI profile's sign-in state. */
  nativeApiKeyStatus?: Partial<Record<NativeApiProviderId, NativeApiKeyStatus>> & {
    /** The Ptah key revision is unrelated to codexHome.revision. */
    'codex-api'?: NativeApiKeyStatus & { readonly revision?: number };
  };
}

/** Install and sign-in state of one provider-session profile. */
export interface ProviderSessionAuthStatus {
  readonly installed: boolean;
  readonly authenticated: boolean;
  /** The CLI is ready; ACP checks authentication when it opens a session. */
  readonly authenticationCheckedOnOpen?: true;
  readonly version?: string;
  /** User-facing instruction for signing in (for example a CLI command). */
  readonly signInHint: string;
}

/** Response from auth:getScope RPC method */
export interface AuthGetScopeResult {
  authMethodScope: 'global' | 'app' | 'workspace';
  providerScope: 'global' | 'app' | 'workspace';
  activePath: string | null;
  runtime?: string;
}

/** Response from auth:clearWorkspaceOverride RPC method */
export interface AuthClearWorkspaceOverrideResult {
  success: boolean;
}

/**
 * Minimal provider shape consumed by `resolveEffectiveAuthRoute`. Kept
 * structurally compatible with the CLI's `DoctorProviderEntry` so callers
 * can reuse their probe results without a translation layer.
 */
export interface EffectiveRouteProvider {
  id: string;
  /** Only for the selected native API connection. */
  nativeApiKeyStatus?: NativeApiKeyStatus;
  /**
   * Auth modality reported by the registry. Mirrors
   * `LlmGetProviderStatusEntry.authType` after the local-* split:
   *   - 'apiKey'       → IAuthStrategy = 'api-key'
   *   - 'oauth'        → IAuthStrategy = 'oauth-proxy'
   *   - 'local-native' → IAuthStrategy = 'local-native'
   *   - 'local-proxy'  → IAuthStrategy = 'local-proxy'
   *   - 'cli'          → IAuthStrategy = 'cli'
   */
  type: 'apiKey' | 'oauth' | 'local-native' | 'local-proxy' | 'cli' | 'unknown';
  /**
   * Connectivity verdict from the host. For deferred authentication, the
   * CLI is available and checks sign-in when the session opens.
   */
  status:
    | 'connected'
    | 'authentication-deferred'
    | 'needs-key'
    | 'unauthenticated'
    | 'reachable'
    | 'unreachable'
    | 'not-installed'
    | 'missing'
    | 'unknown'
    | 'skipped';
  /**
   * The last explicit check of this connection in this host session
   * (`auth:checkConnection`, `provider:testCustomEntry`). Absent until one ran.
   */
  lastCheck?: ConnectionCheckRecord;
}

/**
 * Why a connection check failed: the draft-probe reasons, plus the
 * verdicts of connections that sign in or run a local CLI.
 */
export type ConnectionCheckFailureReason =
  | ProbeFailureReason
  | 'authentication-deferred' // ACP checks sign-in when the session opens
  | 'signed-out' // Copilot / Codex: no valid sign-in
  | 'not-installed' // Claude CLI: not detected
  | 'method-unsupported'; // ACP: the agent did not offer the API-key auth method

/**
 * The result of one explicit connection check, held in memory per host
 * session (never persisted). A newer check replaces it; an older check that
 * finishes late never does.
 */
export interface ConnectionCheckRecord {
  readonly codexHome?: CodexHomeSnapshot;
  status: 'verified' | 'failed';
  /** `null` only when `status` is `'verified'`. */
  reason: ConnectionCheckFailureReason | null;
  /**
   * Whole milliseconds around the provider request. `null` when the check
   * failed, or when the connection has no request to time (CLI and sign-in
   * connections are checked by detection or a token read).
   */
  latencyMs: number | null;
  /** ISO 8601 time the check completed. */
  checkedAt: string;
}

/** Parameters for auth:checkConnection RPC method */
export interface AuthCheckConnectionParams {
  /** Saved connection to check: a registry id, a custom entry id, or `'anthropic'`. */
  providerId: string;
}

/**
 * Response from auth:checkConnection RPC method: the recorded check.
 *
 * SECURITY: carries no credential and no provider or SDK text; a failure is
 * the fixed `reason` union only.
 */
export type AuthCheckConnectionResult = ConnectionCheckRecord;

export interface EffectiveRouteResult {
  /** Resolved IAuthStrategy id, or 'unresolved' when the input is unusable. */
  route: AuthStrategyType | 'unresolved';
  /** True when no blockers are present. */
  ready: boolean;
  /** Human-readable reasons the route is not ready. Empty when ready. */
  blockers: string[];
  driverProviderId: string | null;
}

export type SettingScope = 'global' | 'app' | 'workspace';

export interface AuthGetEffectiveRouteParams {
  refresh?: boolean;
}
export interface AuthGetEffectiveRouteResult extends Omit<
  EffectiveRouteResult,
  'blockers'
> {
  blockers: readonly string[];
  resolvedAuthModality: 'api-key' | 'oauth' | 'cli' | 'local' | 'unknown';
  resolvedModel:
    | { kind: 'model'; id: string }
    | { kind: 'tier'; tier: ProviderModelTier }
    | { kind: 'unresolved' };
  /** Raw diagnostic only. Never render as a user-facing auth enum. */
  storedAuthMethodDiagnostic: string | null;
  storedAuthMethodScope: SettingScope;
  providers: readonly EffectiveRouteProvider[];
  lastSuccessfulProbeAt: string | null;
  lastFailedProbeAt: string | null;
  probedAt: string;
  fromCache: boolean;
}

export interface ScopedSettingEntry {
  key: string;
  scope: SettingScope;
  hasOverride: boolean;
  effectiveKey: string;
  supportedTargets: readonly SettingScope[];
  fallbackPreview: { scope: SettingScope; value: unknown } | null;
  credentialSource: 'machine-secret-store' | 'host-supplied' | 'not-a-secret';
  runtime?: string;
}
export interface ConfigGetScopesParams {
  keys: readonly string[];
}
export interface ConfigGetScopesResult {
  activePath: string | null;
  entries: readonly ScopedSettingEntry[];
}
export interface ConfigClearScopeOverrideParams {
  key: string;
  target?: 'nearest' | 'all-above-global';
}
export interface ConfigClearScopeOverrideResult {
  success: boolean;
  cleared: readonly string[];
  resolvesFrom: SettingScope;
}

/** Only these plain settings may be inspected or cleared through config scope RPCs.
 * Angle-bracket entries are key families, matched and validated by the handler.
 */
export const SCOPED_SETTING_KEYS: Record<
  string,
  {
    appScopable: boolean;
    supportedTargets: SettingScope[];
  }
> = {
  authMethod: {
    appScopable: true,
    supportedTargets: ['global', 'app', 'workspace'],
  },
  anthropicProviderId: {
    appScopable: true,
    supportedTargets: ['global', 'app', 'workspace'],
  },
  'provider.<authKey>.selectedModel': {
    appScopable: true,
    supportedTargets: ['global', 'app', 'workspace'],
  },
  'provider.<authKey>.reasoningEffort': {
    appScopable: true,
    supportedTargets: ['global', 'app', 'workspace'],
  },
  // Tier usage scopes (mainAgent/cliAgent/lane) are not workspace write targets.
  // ProviderModelsService persists these through ConfigManager, globally.
  'provider.<id>.modelTier.opus': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'provider.<id>.modelTier.sonnet': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'provider.<id>.modelTier.haiku': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  ptahCliAgents: { appScopable: false, supportedTargets: ['global'] },
  'agentOrchestration.codexModel': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.codexReasoningEffort': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.codexWebSearch': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.subagentPromptCacheTtl': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.copilotModel': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.copilotReasoningEffort': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.piReasoningEffort': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.grokReasoningEffort': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.antigravityReasoningEffort': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.cursorModel': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.antigravityModel': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.grokModel': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.opencodeModel': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.piModel': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  // Claude system lane. Global like every other per-CLI lane setting.
  'agentOrchestration.claudeModel': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'agentOrchestration.claudeReasoningEffort': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'memory.curatorProvider': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'memory.curatorModel': { appScopable: false, supportedTargets: ['global'] },
  'setup.provider': { appScopable: false, supportedTargets: ['global'] },
  'setup.model': { appScopable: false, supportedTargets: ['global'] },
  'skills.enhancement.provider': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'skills.enhancement.model': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'skills.enhancement.timeoutMs': {
    appScopable: false,
    supportedTargets: ['global'],
  },
  'training.intern.provider': { appScopable: false, supportedTargets: ['global'] },
  'training.intern.model': { appScopable: false, supportedTargets: ['global'] },
  'voice.refiner.provider': { appScopable: false, supportedTargets: ['global'] },
  'voice.refiner.model': { appScopable: false, supportedTargets: ['global'] },
};

/**
 * Why a draft connection probe (`auth:verifyDraftConnection`) failed.
 *
 * One-to-one with the setup wizard's "Probe failure copy by reason" table: the
 * frontend selects copy from a data map keyed by this union and never parses a
 * message string. `null` on the wire only when the outcome is `verified`.
 *
 * Values are assigned by a fixed precedence table (ten rules, evaluated in
 * order — see `classifyDraftProbeFailure` in
 * `libs/backend/auth-providers/.../draft-verification.service.ts`). A probe
 * that matches several rules reports the FIRST matching one, so the order of
 * that table is behaviour, not presentation.
 */
export type ProbeFailureReason =
  | 'credential-rejected' // 401
  | 'permission-denied' // 403
  | 'unreachable' // DNS, refused, reset
  | 'timeout'
  | 'rate-limited' // 429
  | 'quota-exhausted'
  | 'model-unavailable'
  | 'cancelled'
  | 'unclassified'
  // `credential: { kind: 'stored' }` but the host holds no key for the
  // provider. Assigned before the probe starts, outside the precedence table.
  | 'no-stored-credential'
  // `credential: { kind: 'stored' }` with a mode or endpoint the key was not
  // saved for. Refused before the key is read; a typed key is required.
  | 'stored-credential-mismatch';

/**
 * Draft probe credential. `apiKey` carries a TRANSIENT typed key; `stored`
 * asks the host to use the key it already holds for `providerId` — the secret
 * never crosses the RPC boundary in either direction.
 */
export type DraftProbeCredential =
  { kind: 'apiKey'; value: string } | { kind: 'stored' };

/** Parameters for auth:verifyDraftConnection RPC method */
export interface AuthVerifyDraftConnectionParams {
  /**
   * Client-generated probe identifier. Echoed back verbatim so the frontend can
   * discard results from superseded probes (a stale result whose `probeId` does
   * not match the latest issued id is dropped, not rendered).
   */
  probeId: string;
  /** Provider registry id, or the draft custom entry's id. */
  providerId: string;
  /** The connection mode the wizard step is configuring. */
  authMode:
    'apiKey' | 'oauth' | 'cli' | 'local-native' | 'local-proxy' | 'custom';
  /**
   * TRANSIENT: the draft credential, held in memory only for the duration of
   * this probe. It is never written to `~/.ptah/settings.json` or the
   * encrypted secrets file, never echoed back, and dropped when the probe
   * completes, is cancelled, or expires. `{ kind: 'stored' }` verifies the
   * key already stored on the host for `providerId` (Manage / Edit without
   * re-entry); the host reads it and uses it exactly like a typed draft key.
   */
  credential?: DraftProbeCredential;
  /** Base URL for local and custom providers. */
  baseUrl?: string;
  /** Model to probe with; the provider's default tier when absent. */
  model?: string;
  /** Probe timeout in milliseconds; clamped server-side. */
  timeoutMs?: number;
}

/**
 * Response from auth:verifyDraftConnection RPC method.
 *
 * SECURITY: `detail` is a sanitized diagnostic string. It never contains the
 * credential, an `Authorization` header, or a full request URL, and it never
 * echoes a raw provider error message.
 */
export interface AuthVerifyDraftConnectionResult {
  probeId: string;
  readonly authenticationCheckedOnOpen?: true;
  outcome: 'verified' | 'failed' | 'cancelled';
  /** `null` only when `outcome` is `'verified'`. */
  reason: ProbeFailureReason | null;
  detail: string | null;
  /** Wall-clock cost of the probe; `null` when it never started. */
  latencyMs: number | null;
  /** The model the probe ran with, when one was known. */
  modelUsed: string | null;
  /** ISO 8601 timestamp of the completed check. */
  checkedAt: string;
}

/** Parameters for auth:cancelDraftVerification RPC method */
export interface AuthCancelDraftVerificationParams {
  probeId: string;
}

/** Response from auth:cancelDraftVerification RPC method */
export interface AuthCancelDraftVerificationResult {
  cancelled: boolean;
}

export interface AuthSetApiKeyParams {
  provider: string;
  apiKey: string;
  /** Required for provider 'codex'. */
  expectedKeyRevision?: number;
}

export interface AuthSetApiKeyResult {
  success: boolean;
  error?: string;
  reason?: 'stale-revision' | 'storage-failed';
}

export interface AuthDeleteStoredKeyParams {
  providerId: string;
  /** Required for providerId 'codex'. */
  expectedKeyRevision?: number;
}

/** One provider row of auth:getApiKeyStatus. */
export interface AuthApiKeyStatusEntry {
  provider: string;
  /** API connection owning this physical slot, when applicable. */
  nativeApiProviderId?: NativeApiProviderId;
  displayName: string;
  hasApiKey: boolean;
  isDefault: boolean;
  /** Masked hint of this provider's stored key; see {@link StoredKeyHint}. */
  keyHint?: StoredKeyHint;
  /**
   * Present (`true`) when this provider's stored key could not be read. The
   * entry then has `hasApiKey: false` and no `keyHint`: whether a key is
   * stored is unknown, not "no key".
   */
  keyUnreadable?: true;
}

/**
 * Response from auth:getApiKeyStatus RPC method.
 *
 * SECURITY: never contains a key value; `keyHint` is the only key-derived
 * field. Each provider is read on its own: one unreadable key marks only its
 * entry (`keyUnreadable`). When no provider's key can be read, the call fails
 * with fixed text ("Could not read the stored keys.") instead of a list.
 */
export interface AuthGetApiKeyStatusResult {
  providers: AuthApiKeyStatusEntry[];
}

/** Response from auth:deleteStoredKey RPC method */
export type AuthDeleteStoredKeyResult = AuthSetApiKeyResult;
