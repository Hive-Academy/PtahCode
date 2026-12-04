/**
 * Install and sign-in state of each provider-session profile this host
 * admits, for `auth:getAuthStatus` (`providerSessionStatus`). One row per
 * admitted profile, from that profile's lane adapter: `detect()` for the
 * install, `ensureTokensFresh()` for the sign-in. A host that binds no probe
 * (or admits no profile) sends no rows, so the renderer offers no
 * provider-session card.
 */
import type {
  CliDetectionResult,
  ProviderSessionAuthStatus,
  ProviderSessionProfileId,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';

/** The lane-adapter surface the probe reads; never refreshes a credential. */
export interface ProviderSessionAuthLane {
  detect(): Promise<Pick<CliDetectionResult, 'installed' | 'version'>>;
  /** Reports sign-in for profiles with a separate authentication check. */
  ensureTokensFresh?(): Promise<boolean>;
}

/** One admitted profile, as the host composition supplies it. */
export interface ProviderSessionAuthProfile {
  readonly profile: ProviderSessionProfileId;
  readonly lane: ProviderSessionAuthLane;
  /** The runtime profile's sign-in instruction (for example `run \`grok login\``). */
  readonly signInHint: string;
}

export type ProviderSessionAuthStatusRows = Partial<
  Record<ProviderSessionProfileId, ProviderSessionAuthStatus>
>;

export type ProviderSessionEligibilityStatus = Pick<
  ProviderSessionAuthStatus,
  'installed' | 'authenticated' | 'authenticationCheckedOnOpen'
> & { readonly freshnessConfirmed?: boolean };

export interface ProviderSessionAuthStatusProbe {
  /** A host may actively refresh the profile for an explicit check. */
  probe(options?: {
    readonly refreshProfile: ProviderSessionProfileId;
  }): Promise<ProviderSessionAuthStatusRows>;
  /** Returns the last observation without running detection or checking sign-in. */
  readEligibility?(profile: ProviderSessionProfileId): ProviderSessionEligibilityStatus | undefined;
}

export function createProviderSessionAuthStatusProbe(deps: {
  readonly profiles: readonly ProviderSessionAuthProfile[];
  readonly logger: Pick<Logger, 'warn'>;
}): ProviderSessionAuthStatusProbe {
  const eligibility = new Map<ProviderSessionProfileId, ProviderSessionEligibilityStatus>();
  let probeRevision = 0;
  const probeOne = async ({
    profile,
    lane,
    signInHint,
  }: ProviderSessionAuthProfile, revision: number): Promise<ProviderSessionAuthStatus> => {
    try {
      const detection = await lane.detect();
      if (!detection.installed) {
        if (revision === probeRevision) {
          eligibility.set(profile, { installed: false, authenticated: false });
        }
        return { installed: false, authenticated: false, signInHint };
      }
      const checksOnOpen = profile === 'antigravity' || profile === 'grok';
      const freshness = checksOnOpen ? undefined : await lane.ensureTokensFresh?.();
      const authenticated = checksOnOpen ? false : freshness ?? true;
      if (revision === probeRevision) {
        eligibility.set(profile, {
          installed: true,
          authenticated,
          ...(checksOnOpen && { authenticationCheckedOnOpen: true }),
          ...(profile === 'kimi' && freshness === true && { freshnessConfirmed: true }),
        });
      }
      return {
        installed: true,
        authenticated,
        ...(checksOnOpen && { authenticationCheckedOnOpen: true }),
        ...(detection.version ? { version: detection.version } : {}),
        signInHint,
      };
    } catch (error: unknown) {
      if (revision === probeRevision) eligibility.delete(profile);
      // The row still answers (not installed, not signed in); the cause is logged.
      deps.logger.warn('Provider-session auth status check failed (non-fatal)', {
        profile,
        error: error instanceof Error ? error.message : String(error),
      });
      return { installed: false, authenticated: false, signInHint };
    }
  };
  return {
    async probe() {
      const revision = ++probeRevision;
      const rows = await Promise.all(
        deps.profiles.map(
          async (entry) => [entry.profile, await probeOne(entry, revision)] as const,
        ),
      );
      return Object.fromEntries(rows);
    },
    readEligibility: (profile) => eligibility.get(profile),
  };
}
