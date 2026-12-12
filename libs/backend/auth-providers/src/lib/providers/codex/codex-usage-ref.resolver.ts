import { CodexUsageScopeRepository } from '@ptah-extension/persistence-sqlite';
import { inject, injectable } from 'tsyringe';
import { ProviderAccountStoreError } from '../../accounts/provider-account-route';

const AMBIENT_USAGE_REF = 'ambient';
const AMBIENT_USAGE_REF_PREFIX = `${AMBIENT_USAGE_REF}:`;
const MAX_USAGE_REF_LENGTH = 128;

@injectable()
export class CodexUsageRefResolver {
  private readonly ambientRefs = new Map<string, string>();

  constructor(
    @inject(CodexUsageScopeRepository)
    private readonly usageScopes: CodexUsageScopeRepository,
  ) {}

  async resolve({
    routeFingerprint,
    profileId,
  }: {
    readonly routeFingerprint: string;
    readonly profileId: string | null;
  }): Promise<string> {
    if (profileId !== null) {
      if (
        typeof profileId !== 'string' ||
        profileId.length < 1 ||
        profileId.length > MAX_USAGE_REF_LENGTH ||
        profileId === AMBIENT_USAGE_REF ||
        profileId.startsWith(AMBIENT_USAGE_REF_PREFIX)
      ) {
        throw new Error('Invalid Codex usage profile ID');
      }
      return profileId;
    }

    const cached = this.ambientRefs.get(routeFingerprint);
    if (cached !== undefined) return cached;

    const { legacyOwner } = await this.usageScopes
      .claimLegacyScope(routeFingerprint)
      .catch(() => {
        throw new ProviderAccountStoreError('unavailable-storage');
      });
    const usageRef = legacyOwner
      ? AMBIENT_USAGE_REF
      : `${AMBIENT_USAGE_REF_PREFIX}${routeFingerprint}`;
    this.ambientRefs.set(routeFingerprint, usageRef);
    return usageRef;
  }
}
