/**
 * Auth Strategy Interface
 *
 * Every auth strategy implements this interface. The AuthManager delegates
 * to the appropriate strategy based on resolveStrategy().
 *
 * Lifecycle:
 *   1. configure(context) — set up auth env vars, start proxies, validate credentials
 *   2. teardown()         — stop proxies, clear caches
 *
 * The strategy OWNS the proxy lifecycle: configure() starts it, teardown() stops it.
 * AuthManager never touches proxies directly.
 */

import type { AuthEnv } from '@ptah-extension/shared';
import type { ITranslationProxy } from '../translation';
import { z } from 'zod';

/** Explicit intent for global auth operations; hosts must opt in to native Codex. */
export const authOperationContextSchema = z.object({
  reason: z.enum([
    'startup',
    'provider-selection',
    'reauth',
    'auth-file-changed',
    'legacy-session-start',
  ]),
  hostNativeCodex: z.boolean().default(false),
  providerId: z.string().min(1),
  normalizedHome: z.string().min(1).optional(),
});

export type AuthOperationContext = z.infer<typeof authOperationContextSchema>;

/** Registered built-in API-key proxies owned by the global strategy. */
export interface ApiKeyProxyBinding {
  readonly providerId: string;
  readonly proxy: ITranslationProxy;
  readonly placeholder: string;
}

/** Result of strategy.configure() */
export interface AuthConfigureResult {
  /** Whether authentication was successfully configured */
  configured: boolean;
  /** Human-readable details for logging */
  details: string[];
  /** Error message when configured === false */
  errorMessage?: string;
  /**
   * The provider variables this configuration resolved — the strategy's
   * **return value** rather than a side effect on a shared object.
   *
   * Positive only: a key is present because this provider wants that value
   * sent to its children. A strategy that authenticates without any variable
   * at all (the Claude CLI reads its own credential store; Codex owns its
   * app-server env) omits this field entirely, which is why it is optional —
   * absence means "this strategy resolved no variables", and
   * {@link AuthConfigureResult.configured} already distinguishes success from
   * failure, so absence is never an error signal.
   *
   * Deliberately `Readonly<AuthEnv>` and **not** `ResolvedProviderEnv`:
   * `configure` is the global, pre-scope configuration path, so it has no
   * honest `scopeKind` to report, and inventing one would misrepresent where
   * the env came from. Per-scope resolution is `IProviderEnvResolver`'s job.
   *
   * {@link AuthManager} merges this into the shared carrier; see
   * {@link AuthConfigureContext.authEnv}.
   */
  providerEnv?: Readonly<AuthEnv>;
}

/** Context passed to every strategy's configure() method */
export interface AuthConfigureContext {
  /** Validated operation intent, absent for existing callers. */
  operationContext?: AuthOperationContext;
  /** The provider ID (e.g., 'openrouter', 'openai-codex', 'ollama') */
  providerId: string;
  /**
   * The shared mutable `AuthEnv` singleton, kept as an **explicit, temporary
   * compatibility carrier** (GitHub issue #1715).
   *
   * It survives only because the existing readers of `AuthManager.getAuthEnv()`
   * still expect a populated singleton. The authoritative channel is now
   * {@link AuthConfigureResult.providerEnv}: a strategy *returns* what it
   * resolved, and {@link AuthManager} merges that into this object. Strategies
   * also mirror their values here directly, which is redundant **on purpose**
   * — the two writes carry identical values, so the mirror can be deleted
   * without changing any observable value.
   *
   * This field, the singleton behind it and the strategy-side mirror writes are
   * all removed together once every consumer reads the per-scope resolver. Do
   * **not** add a new reader of this object, and never write provider state to
   * `process.env` from a strategy: that global write is the defect #1715 is
   * about.
   */
  authEnv: AuthEnv;
  /**
   * Process.env values captured before clean slate wipe (for fallback detection).
   *
   * `ANTHROPIC_API_KEY` supports the direct-Anthropic flow. `ANTHROPIC_AUTH_TOKEN`
   * + `ANTHROPIC_BASE_URL` support headless third-party flows (e.g. the openclaw
   * bridge that pre-sets these instead of populating the secret store).
   */
  envSnapshot?: {
    ANTHROPIC_API_KEY?: string;
    ANTHROPIC_AUTH_TOKEN?: string;
    ANTHROPIC_BASE_URL?: string;
  };
}

/**
 * Interface that all 5 auth strategies implement.
 *
 * Each strategy handles one authentication flow pattern:
 * - ApiKeyStrategy:       SecretStorage → env var
 * - OAuthProxyStrategy:   OAuth token → translation proxy → env var
 * - LocalNativeStrategy:  Local server → env var (no proxy)
 * - LocalProxyStrategy:   Local server → translation proxy → env var
 * - CliStrategy:          Claude CLI health check (no env vars)
 */
export interface IAuthStrategy {
  /** Human-readable name for logging (e.g., 'ApiKeyStrategy') */
  readonly name: string;

  /**
   * Configure authentication for this strategy.
   *
   * Responsibilities:
   * - Return the resolved variables in {@link AuthConfigureResult.providerEnv}
   *   (`ANTHROPIC_API_KEY` / `ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN`, ...)
   *   and mirror them into {@link AuthConfigureContext.authEnv} while that
   *   carrier still exists
   * - Start translation proxy if needed
   * - Apply tier mappings via ProviderModelsService
   * - Register dynamic model fetchers if needed
   * - Validate credentials format
   *
   * **Never touch `process.env`.** A strategy that writes provider auth or
   * routing into the global process env exports it to every child the host
   * spawns — unrelated CLI lanes included — and leaves it behind for the next
   * provider's configuration to pick up as its own. That is GitHub issue
   * #1715, and this interface previously specified it ("sync to process.env").
   */
  configure(context: AuthConfigureContext): Promise<AuthConfigureResult>;

  /**
   * Tear down this strategy's resources.
   *
   * Responsibilities:
   * - Stop translation proxy if running
   * - Clear any caches (model cache, auth cache)
   * - Does NOT clear env vars (AuthManager handles clean slate)
   */
  teardown(): Promise<void>;
}
