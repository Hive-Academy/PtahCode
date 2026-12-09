/**
 * The provider-keyed active auth view (#1715, B14a).
 *
 * Replaces, for synchronous readers, the one mutable `AuthEnv` slot that
 * every injector shared. Each provider has its own entry, every entry is a
 * frozen copy, and a write replaces an entry instead of mutating it, so a
 * value a reader already holds never changes under it.
 *
 * `AuthManager` is the only writer. Readers depend on the
 * `ActiveAuthEnvView` port, which exposes no write method.
 */

import { injectable } from 'tsyringe';
import { AUTH_ENV_KEYS, type AuthEnv } from '@ptah-extension/shared';
import type { ActiveAuthEnvView } from '@ptah-extension/auth-providers-tokens';

@injectable()
export class ActiveAuthEnvStore implements ActiveAuthEnvView {
  private readonly entries = new Map<string, Readonly<AuthEnv>>();
  private currentRevision = 0;
  /** The provider the last publish named; cleared when its entry is dropped. */
  private activeProviderId: string | null = null;

  get(providerId: string): Readonly<AuthEnv> | null {
    return this.entries.get(providerId) ?? null;
  }

  active(): Readonly<AuthEnv> | null {
    return this.activeProviderId === null
      ? null
      : (this.entries.get(this.activeProviderId) ?? null);
  }

  revision(): number {
    return this.currentRevision;
  }

  /**
   * Replace `providerId`'s entry with a frozen copy of the `AuthEnv` names
   * in `env` that hold a value. The caller's object is not retained, so
   * mutating it afterwards does not reach the store. `providerId` becomes
   * the active entry: only a successful configure (or its tier republish)
   * publishes.
   */
  publish(providerId: string, env: Readonly<AuthEnv>): void {
    const copy: AuthEnv = {};
    for (const key of AUTH_ENV_KEYS) {
      const value = env[key];
      if (typeof value === 'string' && value.length > 0) copy[key] = value;
    }
    this.entries.set(providerId, Object.freeze(copy));
    this.activeProviderId = providerId;
    this.currentRevision++;
  }

  /** Remove `providerId`'s entry. A no-op, revision included, when absent. */
  drop(providerId: string): void {
    if (this.activeProviderId === providerId) this.activeProviderId = null;
    if (this.entries.delete(providerId)) this.currentRevision++;
  }

  /** Remove every entry. A no-op, revision included, when already empty. */
  dropAll(): void {
    this.activeProviderId = null;
    if (this.entries.size === 0) return;
    this.entries.clear();
    this.currentRevision++;
  }
}
