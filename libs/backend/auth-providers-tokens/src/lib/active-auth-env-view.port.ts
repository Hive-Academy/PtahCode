/**
 * The active-provider auth view port (#1715, B14a).
 *
 * The interface lives in this neutral tokens lib so every reader can import
 * it: `agent-sdk`, the RPC handlers, and `output-styles` (which `agent-sdk`
 * itself imports, so it cannot import `agent-sdk`). The store that implements
 * it lives in `auth-providers`; no concrete import crosses to a reader.
 */

import type { AuthEnv } from '@ptah-extension/shared';

/**
 * A synchronous, provider-keyed, immutable read of what the last successful
 * configure of each provider produced.
 *
 * It exists for readers that cannot await (a catalog cache key, per-message
 * pricing) and that must follow the ACTIVE provider. A session's own launch
 * decisions do not read it; they use the session's resolved env.
 */
export interface ActiveAuthEnvView {
  /**
   * The frozen env published for `providerId`, or `null` when that provider
   * has no published configuration (never configured, failed, cleared, or
   * torn down).
   *
   * **`null` means unknown, never direct Anthropic.** A cost reader must
   * label it `unreported`; a catalog reader must take the "no configuration"
   * path.
   */
  get(providerId: string): Readonly<AuthEnv> | null;

  /**
   * The entry of the provider the last successful configure published, or
   * `null` when that entry has since been dropped (or none was published).
   * Keyed by what was CONFIGURED, not by the stored provider setting, so a
   * setting persisted ahead of its configure still reads the live provider.
   */
  active(): Readonly<AuthEnv> | null;

  /**
   * Monotonic counter bumped by every change to the view. Include it in a
   * cache key so a republish for the same provider is visible.
   */
  revision(): number;
}
