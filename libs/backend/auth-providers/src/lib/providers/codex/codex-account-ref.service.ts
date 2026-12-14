import {
  AUTH_PROVIDERS_TOKENS,
  type CodexImportRoot,
  type CodexRootListing,
} from '@ptah-extension/auth-providers-tokens';
import { inject, injectable } from 'tsyringe';
import { ProviderAccountStoreError } from '../../accounts/provider-account-route';
import type { CodexHomeRegistry } from './codex-home-registry';
import { codexSessionsRootFor } from './codex-sessions-root';
import { CodexUsageRefResolver } from './codex-usage-ref.resolver';

@injectable()
export class CodexAccountRefService {
  constructor(
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY)
    private readonly registry: CodexHomeRegistry,
    @inject(CodexUsageRefResolver)
    private readonly refs: CodexUsageRefResolver,
  ) {}

  async refForHome(canonicalHome: string): Promise<string> {
    const identity = this.registry.identifyHome(canonicalHome);
    if (identity.kind === 'degraded') throw new ProviderAccountStoreError('unavailable-storage');
    return this.resolveRef(identity.routeFingerprint, identity.kind === 'named' ? identity.profileId : null);
  }

  async usageRoots(): Promise<CodexRootListing> {
    const listing = this.registry.distinctUsageRoots();
    let coverage = listing.coverage;
    const roots: CodexImportRoot[] = [];
    for (const { canonicalPath, routeFingerprint, profileId } of listing.roots) {
      try {
        const root = codexSessionsRootFor(canonicalPath);
        if (root === undefined) continue;
        const accountRef = await this.resolveRef(routeFingerprint, profileId);
        roots.push({ root, accountRef, routeFingerprint, homePath: canonicalPath });
      } catch {
        coverage = 'partial';
      }
    }
    return { roots, coverage };
  }

  private async resolveRef(routeFingerprint: string, profileId: string | null): Promise<string> {
    try {
      return await this.refs.resolve({ routeFingerprint, profileId, legacyEligible: profileId === null });
    } catch {
      throw new ProviderAccountStoreError('unavailable-storage');
    }
  }
}
