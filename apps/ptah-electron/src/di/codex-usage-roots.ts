import { AUTH_PROVIDERS_TOKENS, CodexUsageRefResolver } from '@ptah-extension/auth-providers';
import type { Logger } from '@ptah-extension/vscode-core';
import type { DependencyContainer } from 'tsyringe';

interface CodexUsageRegistry {
  distinctUsageRoots(onDegraded: () => void): readonly {
    canonicalPath: string;
    routeFingerprint: string;
    profileId: string | null;
    registered: boolean;
  }[];
}

/** Live turns and rollout imports must use the same ledger scope for each home. */
export function codexUsageRoots(container: DependencyContainer, logger: Pick<Logger, 'warn'>) {
  const registry = container.resolve<CodexUsageRegistry>(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY);
  const resolver = container.resolve(CodexUsageRefResolver);
  const roots = registry.distinctUsageRoots(() =>
    logger.warn('[Codex usage] Some home registration metadata is unavailable.'),
  );
  return roots.map(({ canonicalPath, routeFingerprint, profileId, registered }) => ({
    canonicalPath,
    routeFingerprint,
    resolveRef: () => resolver.resolve({ routeFingerprint, profileId, legacyEligible: profileId === null && registered }),
  }));
}
