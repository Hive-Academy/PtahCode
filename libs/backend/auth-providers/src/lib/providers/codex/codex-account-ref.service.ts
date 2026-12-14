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

/** The account that claims one home, with the usage reference of that claim. */
export interface CodexHomeClaim {
  /** The ledger scope of the home: the profile ID of the named account, or an ambient reference. */
  readonly ref: string;
  /** The named account that claims the home, or null when no stored account claims it. */
  readonly profileId: string | null;
  readonly canonicalPath: string;
  readonly routeFingerprint: string;
}

@injectable()
export class CodexAccountRefService {
  constructor(
    @inject(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY)
    private readonly registry: CodexHomeRegistry,
    @inject(CodexUsageRefResolver)
    private readonly refs: CodexUsageRefResolver,
  ) {}

  async refForHome(canonicalHome: string): Promise<string> {
    return (await this.claimForHome(canonicalHome)).ref;
  }

  /** The same resolution as `refForHome`, with the claim a caller must compare later. */
  async claimForHome(canonicalHome: string): Promise<CodexHomeClaim> {
    const identity = this.registry.identifyHome(canonicalHome);
    // A missing home fails closed exactly like a degraded one: a launch needs a real home.
    if (identity.kind === 'degraded' || identity.kind === 'missing') {
      throw new ProviderAccountStoreError('unavailable-storage');
    }
    const profileId = identity.kind === 'named' ? identity.profileId : null;
    const ref = await this.resolveRef(identity.routeFingerprint, profileId);
    return { ref, profileId, canonicalPath: identity.canonicalPath, routeFingerprint: identity.routeFingerprint };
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
