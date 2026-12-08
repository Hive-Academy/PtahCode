/**
 * The provider-env resolver port (#1715, batch B5).
 *
 * The interface lives here in `agent-sdk`; the implementation lives in
 * `auth-providers`. No concrete import crosses into `agent-sdk` — the same
 * hexagonal split as `IProviderAuthResolver`, for the same reason: the spawn
 * paths that need an env must not depend on the auth stack that builds it.
 */

import type { AuthScope, ResolvedProviderEnv } from '@ptah-extension/shared';

/** A running translation proxy bound to one provider. */
export interface ProxyBinding {
  readonly providerId: string;
  readonly url: string;
  readonly token: string;
}

/**
 * Which provider a chat session's workspace has declared.
 *
 * A one-method port on purpose. A `chat-session` scope names a
 * `workspacePath` rather than a provider, because the declared provider comes
 * from that workspace's stored profile — but depending on the whole profile
 * resolver would pull `AuthManager` and the proxy pool into the env resolver
 * and create exactly the knot this redesign is unpicking. The resolver needs
 * one string, so it asks for one string.
 */
export interface ChatScopeProviderReader {
  /** The declared provider id for a workspace, or `null` when it has none. */
  providerIdForWorkspace(workspacePath: string): Promise<string | null>;
}

/**
 * Resolves the environment one scope's child should run with.
 *
 * ## The purity split, and why it exists
 *
 * `resolve()` and `ensureProxy()` are separate methods because they cannot
 * both be pure, and the earlier draft of this design called a single method
 * "pure" while its proxy-provider branch opened a socket and took ownership
 * of a lifecycle.
 *
 * | Method | Purity | Who calls it |
 * | --- | --- | --- |
 * | {@link resolve} | **Pure with respect to the process env and the network.** Reads the stored profile, secret storage and the ambient seed. For a proxy provider it returns the URL of the binding that **already exists**, and refuses with a named reason when there is none. It never starts one. | every spawn path |
 * | {@link ensureProxy} | **Effectful.** Idempotent; starts a proxy only if that provider has none. Owns the socket and the lifecycle. | the configure path only |
 *
 * **A spawn never starts a proxy.** That is what makes `resolve()` honestly
 * pure, and it is why a chat turn can call it on a hot path.
 *
 * Proxies stay keyed **by provider, not by scope**, so resolving per scope
 * cannot multiply live sockets.
 */
export interface IProviderEnvResolver {
  /**
   * The environment for `scope`, as an immutable positive value object.
   *
   * Does not read or write `process.env`. An empty `vars` is a first-class
   * result carrying `emptyReason` — Codex and the native-subscription
   * Ptah-CLI providers resolve to no variables at all.
   *
   * The 429 cooldown is checked on **every** call, including a cache hit: it
   * is a property of the clock rather than of the resolution.
   *
   * @throws ProviderAuthError when the provider is configured but unusable
   * (no key, not signed in, or a proxy provider with no bound proxy).
   * @throws ProviderQuotaError when the provider's upstream is still cooling
   * down from a 429.
   *
   * Those are the two *modelled* faults. An infrastructure failure in a
   * collaborator — secret storage unavailable, the OAuth check failing —
   * propagates as whatever that collaborator threw. Callers that need a
   * total mapping must handle an unknown error too; the legacy resolver
   * behaves the same way, so this is not new.
   */
  resolve(scope: AuthScope): Promise<ResolvedProviderEnv>;

  /**
   * Ensure a translation proxy is running for `providerId`, starting one only
   * if it has none, and count that as activity against the idle timer.
   *
   * Idempotent for **sequential** calls. Two *concurrent* first calls for one
   * provider can both observe "not running" and both start a socket — a
   * pre-existing property of `CuratorProxyManager`, not introduced here, and
   * harmless only because the configure path is serialised by the auth
   * mutex. Do not rely on it from an unserialised caller.
   *
   * Called by the configure path, never by a spawn.
   */
  ensureProxy(providerId: string): Promise<ProxyBinding>;

  /**
   * Drop any cached resolution for a scope, or all of them.
   *
   * Called when a credential or provider selection changes.
   */
  invalidate(scope?: AuthScope): void;
}
