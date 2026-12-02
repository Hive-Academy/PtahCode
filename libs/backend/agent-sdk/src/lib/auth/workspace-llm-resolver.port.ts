import type { ModelPair, SetupPairState } from '@ptah-extension/shared';
import type { OneShotAuthOverride } from '../helpers/sdk-query-runner.service';

/**
 * Provider AND model for LLM work done on behalf of one workspace, resolved
 * together from that workspace's settings.
 *
 * A one-shot that omits `auth` rides the process-wide `AuthEnv`, which holds
 * whichever provider was configured last (the active workspace's, or another
 * one after a workspace-scoped save), while its model is read separately. The
 * two then disagree: one workspace's model is sent to another's provider.
 * Every caller that runs LLM work for a workspace hands both fields of one
 * snapshot to `InternalQueryService.execute({ model, auth })`.
 */
export interface WorkspaceLlmSnapshot {
  /** Provider registry id the snapshot targets (`'anthropic'` for direct). */
  readonly providerId: string;
  /** Concrete model id for that provider (tier aliases already resolved). */
  readonly model: string;
  /**
   * Isolated credentials for the provider. `undefined` only when no isolated
   * snapshot could be built (unknown provider, missing credentials, a proxy
   * that failed to start); the query then rides the process-wide auth, and the
   * resolver has logged why.
   */
  readonly auth?: OneShotAuthOverride;
  /**
   * Milliseconds the provider is still cooling down from an upstream 429;
   * absent when it is usable. Callers that must not spend into an exhausted
   * quota (commit message, background work) stop instead of dialling it.
   */
  readonly cooldownMs?: number;
}

export interface WorkspaceLlmResolveOptions {
  /**
   * A model the caller wants instead of the workspace's saved one (e.g. a
   * frontend selection). Kept only when the snapshot's provider offers it;
   * otherwise the workspace's model is used.
   */
  readonly requestedModel?: string;
}

/**
 * A {@link WorkspaceLlmSnapshot} whose `auth` is always present. A Setup
 * query never rides the process-wide `AuthEnv`: without isolated credentials
 * the resolution fails (`not-signed-in` / `provider-unavailable`) instead of
 * reaching whichever provider was configured last.
 */
export type ResolvedSetupSnapshot = WorkspaceLlmSnapshot & {
  readonly auth: OneShotAuthOverride;
};

/**
 * Strict resolution of the Setup provider/model pair.
 *
 * Success carries the pair's snapshot with isolated auth. `storedPair` is the
 * pair as saved, for Undo and for redisplaying a pending edit — present on
 * `'set'` (a pinned provider and model) and, since #1559, on `'unset'` too
 * when a model preference is stored without a pinned provider (`provider:
 * ''`, following the active provider with that model). It is absent on
 * `'unset'` only when nothing at all is stored.
 *
 * A failure also carries `storedPair` when the stored pair that led to it is
 * known and is not already fully represented by `provider`/`model` — the
 * follow-with-model case (#1559), whose `provider`/`model` describe the
 * active provider the resolution was attempted against, not the stored blank
 * provider. Without it, a caller that reconstructs a committed pair from a
 * failure's `provider`/`model` would otherwise synthesize a concrete pin
 * instead of the actual stored "follow" preference. Failure otherwise
 * mirrors the `invalid` / `unavailable` variants of `SetupPairState` exactly
 * (`source` separates a stored Setup pair that cannot run from an unset
 * workspace whose effective pair cannot run), so it can be surfaced as a
 * `SetupPairState` without re-mapping (strip `storedPair` first).
 */
export type SetupResolution =
  | { kind: 'set'; snapshot: ResolvedSetupSnapshot; storedPair?: ModelPair }
  | { kind: 'unset'; snapshot: ResolvedSetupSnapshot; storedPair?: ModelPair }
  | (Extract<SetupPairState, { kind: 'invalid' | 'unavailable' }> & {
      storedPair?: ModelPair;
    });

/**
 * Resolves a {@link WorkspaceLlmSnapshot} for an explicit workspace path.
 *
 * Declared in `agent-sdk`, implemented in `auth-providers` (which depends on
 * `agent-sdk`, never the reverse) — same split as `IProviderAuthResolver`.
 *
 * Policy:
 * - a workspace with a provider override resolves that provider and the model
 *   saved for it in that workspace;
 * - a workspace without one, and a rootless caller (`undefined` / `''`),
 *   resolve the app-, then global-scoped provider and model explicitly — never
 *   the active workspace's.
 */
export interface IWorkspaceLlmResolver {
  resolveForPath(
    workspaceRoot: string | undefined,
    options?: WorkspaceLlmResolveOptions,
  ): Promise<WorkspaceLlmSnapshot>;

  /**
   * Resolves a {@link WorkspaceLlmSnapshot} for an EXPLICIT third-party
   * provider id, bypassing the workspace's own active-provider resolution
   * (#1531 Phase A: a scheduled job that pins its own provider).
   *
   * Direct Anthropic (`ANTHROPIC_DIRECT_PROVIDER_ID`) is not supported: its
   * auth method (Claude CLI vs API key) is a workspace-wide choice, not a
   * per-provider credential. Codex and provider-session ids are rejected the
   * same way `resolveForPath` rejects them (no Claude-SDK route — #1530).
   *
   * Optional because {@link resolveForPath} covers every caller that has no
   * reason to pin a provider other than the workspace's own; implementing it
   * only where that capability is actually used keeps every other caller
   * and test double unchanged.
   */
  resolveForProvider?(
    providerId: string,
    workspaceRoot: string | undefined,
    requestedModel?: string,
  ): Promise<WorkspaceLlmSnapshot>;

  /**
   * Resolves the Setup provider/model pair for one workspace, strictly.
   *
   * Never reads the chat-tab `overrideModel` or the chat picker, and never
   * substitutes another workspace's provider: when the stored Setup pair
   * (or, when unset, the workspace's effective pair) cannot run, the
   * resolution fails with the reason instead of falling back.
   */
  resolveSetup(workspaceRoot: string | undefined): Promise<SetupResolution>;

  /** Validates a proposed Setup pair without changing stored settings. */
  validateSetupPair?(
    workspaceRoot: string | undefined,
    pair: ModelPair,
  ): Promise<SetupResolution>;
}
