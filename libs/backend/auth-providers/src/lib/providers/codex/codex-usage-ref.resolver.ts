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
    legacyEligible = false,
  }: {
    readonly routeFingerprint: string;
    readonly profileId: string | null;
    readonly legacyEligible?: boolean;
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

    const { legacyOwner, ownerExists } = await this.usageScopes
      .claimLegacyScope(routeFingerprint, { eligible: legacyEligible })
      .catch(() => {
        throw new ProviderAccountStoreError('unavailable-storage');
      });
    const usageRef = legacyOwner
      ? AMBIENT_USAGE_REF
      : `${AMBIENT_USAGE_REF_PREFIX}${routeFingerprint}`;
    if (legacyOwner || ownerExists) this.ambientRefs.set(routeFingerprint, usageRef);
    return usageRef;
  }
}
