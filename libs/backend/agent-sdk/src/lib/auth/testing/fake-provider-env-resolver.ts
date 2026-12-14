/**
 * Test double for the required per-scope env resolver (#1715, B14b).
 *
 * The builder and the runner no longer fall back to a process-global auth
 * env when the resolver is missing, so every spec that constructs them
 * passes one of these. By default it resolves every scope to `vars` under
 * the provider id the base-URL / credential heuristic gives, which is the
 * exact value the deleted fallback used to produce.
 */

import type {
  AuthEnv,
  AuthScope,
  ResolvedProviderEnv,
} from '@ptah-extension/shared';
import { authEnvProviderId } from '../../helpers/sdk-query-options-builder';
import type { IProviderEnvResolver } from '../provider-env-resolver.port';

export interface FakeProviderEnvResolver extends IProviderEnvResolver {
  /** Every scope `resolve` was called with, in call order. */
  readonly scopes: AuthScope[];
}

export function fakeProviderEnvResolver(
  source:
    | AuthEnv
    | ((scope: AuthScope) => ResolvedProviderEnv | Promise<ResolvedProviderEnv>) = {},
): FakeProviderEnvResolver {
  const scopes: AuthScope[] = [];
  return {
    scopes,
    async resolve(scope: AuthScope): Promise<ResolvedProviderEnv> {
      scopes.push(scope);
      if (typeof source === 'function') return source(scope);
      return {
        providerId: authEnvProviderId(source),
        scopeKind: scope.kind,
        vars: { ...source } as Readonly<Record<string, string>>,
      };
    },
    async ensureProxy(providerId: string) {
      throw new Error(`fakeProviderEnvResolver: no proxy for ${providerId}`);
    },
    invalidate(): void {
      // Nothing is cached.
    },
  };
}

/** Model the stored-key lookup separately from the active connection reader. */
export function fakeClaudeProviderEnvResolver(readKey: () => string): FakeProviderEnvResolver {
  return fakeProviderEnvResolver((scope): ResolvedProviderEnv => ({
    providerId: scope.providerId,
    scopeKind: scope.kind,
    vars: scope.providerId === 'anthropic' ? { ANTHROPIC_API_KEY: readKey() } : {},
  }));
}
