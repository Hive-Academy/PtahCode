import { lstatSync, statSync } from 'node:fs';
import type { CodexHomeRef, CodexImportCoverage } from '@ptah-extension/auth-providers-tokens';
import {
  CODEX_AMBIENT_DEFAULT_LABEL,
  PROVIDER_ACCOUNT_PROVIDERS,
  type CodexAccountProvider,
  type CodexCredentialKind,
} from '@ptah-extension/shared';
import {
  ProviderAccountStoreError,
  providerAccountErrorCode,
  resolveProviderAccountRoute,
  revalidateProviderAccountRoute,
  type CanonicalProviderAccountRoute,
} from '../../accounts/provider-account-route';
import type { ProviderAccountStore, StoredProviderAccount } from '../../accounts/provider-account.store';
import type { CodexHomeResolver } from './codex-home-resolver';

export type { CodexHomeRef } from '@ptah-extension/auth-providers-tokens';

export interface CodexBoundHome {
  readonly provider: CodexAccountProvider;
  readonly profileId: string | null;
  readonly registered: boolean;
  readonly label: string;
  readonly canonicalPath: string;
  readonly routeFingerprint: string;
  readonly credentialRevision: number;
}

export type CodexHomeIdentity =
  | { kind: 'named'; profileId: string; routeFingerprint: string; canonicalPath: string }
  | { kind: 'ambient'; routeFingerprint: string; canonicalPath: string }
  /** The home is gone. A caller that remembered it can drop it: it cannot come back as itself. */
  | { kind: 'missing' }
  /** The home could not be identified now. The next attempt can still succeed. */
  | { kind: 'degraded' };

export type CodexUsageRoot = Pick<CodexBoundHome, 'canonicalPath' | 'routeFingerprint' | 'profileId' | 'registered'>;

function matchesHome(profile: StoredProviderAccount, path: string, fingerprint: string): boolean {
  return profile.canonical_route === path || profile.route_fingerprint === fingerprint;
}

export interface CodexHomeListEntry extends CodexBoundHome {
  readonly aliasOf: string | null;
}

export interface CodexCredentialRevisionReader {
  currentEpoch(routeFingerprint: string): number;
}

const SELECTED_ACCOUNT_LABEL = 'Selected Codex account';

/** Pickers show entries with a non-null aliasOf as duplicates. Named resolution refuses those aliases. */
export class CodexHomeRegistry {
  constructor(
    private readonly ambientResolver: CodexHomeResolver,
    private readonly store?: Pick<ProviderAccountStore, 'find' | 'list' | 'getAmbientRoute'>,
    private readonly revisionReader?: CodexCredentialRevisionReader,
  ) {}

  resolve(ref: CodexHomeRef): CodexBoundHome {
    if (ref.kind === 'ambient') {
      const route = this.ambientRoute();
      if (!route) {
        throw new ProviderAccountStoreError('unsupported-store', `The home for "${CODEX_AMBIENT_DEFAULT_LABEL}" is unavailable.`);
      }
      return this.bind(route, this.ambientMetadata(route.fingerprint));
    }

    const profile = this.findNamed(ref.provider, ref.profileId);
    const route = this.namedRoute(profile);
    const ambient = this.ambientRoute(profile.label);
    if (this.namedAlias(profile, route, ambient)) {
      throw new ProviderAccountStoreError('conflict', `The home for "${profile.label}" is shared with another account.`);
    }
    return this.bindNamed(route, ref.provider, profile);
  }

  /** Enumerates readable roots. Resolve the chosen reference again before launch. */
  list(provider?: CodexAccountProvider): readonly CodexHomeListEntry[] {
    const homes: CodexHomeListEntry[] = [];
    const ambient = this.ambientRoute();
    if (ambient) {
      const metadata = this.ambientMetadata(ambient.fingerprint);
      if (!provider || provider === metadata.provider) {
        homes.push({ ...this.bind(ambient, metadata), aliasOf: null });
      }
    }
    const profiles = this.registeredNamedProfiles(SELECTED_ACCOUNT_LABEL);
    for (const profile of profiles) {
      if (profile.provider === 'claude' || (provider && profile.provider !== provider)) continue;
      const route = this.readableNamedRoute(profile);
      if (!route) continue;
      const aliasOf = this.namedAlias(profile, route, ambient, profiles);
      homes.push({ ...this.bindNamed(route, profile.provider, profile), aliasOf });
    }
    return homes;
  }

  distinctRoots(): readonly CodexBoundHome[] {
    const roots = new Map<string, CodexBoundHome>();
    for (const home of this.list()) {
      if (!roots.has(home.routeFingerprint)) roots.set(home.routeFingerprint, home);
    }
    return [...roots.values()];
  }

  /** Check stored ownership before revalidation so a changed named home cannot claim ambient usage. */
  identifyHome(canonicalHome: string): CodexHomeIdentity {
    try {
      const { canonicalPath, fingerprint: routeFingerprint } = resolveProviderAccountRoute(canonicalHome);
      // Match the supplied path as well. A registered home that became a link to an unclaimed
      // directory resolves elsewhere, and its profile must still reach `namedRoute`, which fails it
      // closed. Without this, such a home falls through to ambient and takes a second reference.
      const matches = this.usageProfiles().filter(profile =>
        matchesHome(profile, canonicalPath, routeFingerprint) || profile.canonical_route === canonicalHome);
      if (matches.length > 1) return { kind: 'degraded' };
      const profile = matches[0];
      if (profile) {
        const route = this.namedRoute(profile);
        if (route.fingerprint !== routeFingerprint) return { kind: 'degraded' };
        return { kind: 'named', profileId: profile.profile_id, canonicalPath, routeFingerprint };
      }

      return { kind: 'ambient', canonicalPath, routeFingerprint };
    } catch {
      return this.vanished(canonicalHome) ? { kind: 'missing' } : { kind: 'degraded' };
    }
  }

  /** `lstatSync`, so a dangling link at the home path stays a failure rather than a missing home. */
  private vanished(home: string): boolean {
    try {
      return lstatSync(home, { throwIfNoEntry: false }) === undefined;
    } catch {
      // degradation-audit: optional-capability — this probe only separates a home that is gone
      // from one that could not be read, and `false` is the conservative answer: the caller keeps
      // the home and keeps reporting it. A probe that itself fails (no access to the parent, a
      // link loop) is exactly the unreadable case, never evidence that the home is gone.
      return false;
    }
  }

  /** Usage discovery needs route identity only, even when credential coordination is offline. */
  distinctUsageRoots(): { roots: readonly CodexUsageRoot[]; coverage: CodexImportCoverage } {
    const roots: CodexUsageRoot[] = [];
    let coverage: CodexImportCoverage = 'complete';
    let profiles: readonly StoredProviderAccount[];
    try {
      profiles = this.usageProfiles();
    } catch {
      // Without the ownership records even the default home might belong to a named profile.
      return { roots, coverage: 'partial' };
    }

    let ambient: CanonicalProviderAccountRoute | undefined;
    try {
      ambient = this.ambientRoute();
    } catch {
      coverage = 'partial';
    }

    // Reserve named paths and fingerprints even if their revalidation subsequently fails.
    if (ambient) {
      const { canonicalPath, fingerprint: routeFingerprint } = ambient;
      if (!profiles.some(profile => this.claimsRoute(profile, canonicalPath, routeFingerprint))) {
        roots.push({ canonicalPath, routeFingerprint, profileId: null, registered: false });
      }
    }
    for (const profile of profiles) {
      if (profiles.some(other => other !== profile && matchesHome(other, profile.canonical_route, profile.route_fingerprint))) {
        coverage = 'partial';
        continue;
      }
      try {
        const route = this.namedRoute(profile);
        roots.push({
          canonicalPath: route.canonicalPath, routeFingerprint: route.fingerprint, profileId: profile.profile_id, registered: true,
        });
      } catch {
        coverage = 'partial';
      }
    }
    return { roots, coverage };
  }

  /**
   * Whether this profile claims the route, by its stored identity or by where its registered path
   * leads now. `identifyHome` keeps the claim of a registered home that became a link to another
   * directory, and `namedRoute` then fails that home closed. Discovery applies the same rule, so
   * the replacement never enters a usage listing as an unclaimed root.
   */
  private claimsRoute(profile: StoredProviderAccount, canonicalPath: string, fingerprint: string): boolean {
    if (matchesHome(profile, canonicalPath, fingerprint)) return true;
    try {
      return resolveProviderAccountRoute(profile.canonical_route).canonicalPath === canonicalPath;
    } catch {
      // degradation-audit: optional-capability — a registered path that cannot be resolved claims
      // nothing here. The named loop reports its own failure as partial coverage.
      return false;
    }
  }

  private usageProfiles(): readonly StoredProviderAccount[] {
    if (!this.store) throw new ProviderAccountStoreError('unavailable-storage');
    return this.registeredNamedProfiles(SELECTED_ACCOUNT_LABEL).filter(profile => profile.provider !== 'claude');
  }

  private readableNamedRoute(profile: StoredProviderAccount): CanonicalProviderAccountRoute | undefined {
    try {
      return this.namedRoute(profile);
    } catch (error: unknown) {
      // degradation-audit: optional-capability — discovery omits changed directories. Direct resolution refuses them.
      if (error instanceof ProviderAccountStoreError && error.code === 'route-changed') return undefined;
      throw error;
    }
  }

  currentEpoch(routeFingerprint: string): number {
    return this.readRevision(routeFingerprint, SELECTED_ACCOUNT_LABEL);
  }

  /** Returns the provider to register after the first successful ambient account/read. */
  checkKind(home: CodexBoundHome, reportedKind: CodexCredentialKind): CodexAccountProvider {
    const reportedProvider = reportedKind === 'chatgpt' ? 'openai-codex' : 'codex-api';
    if (home.profileId === null && !home.registered) return reportedProvider;
    if (home.provider !== reportedProvider) {
      const expected = home.provider === 'openai-codex' ? 'ChatGPT' : 'Codex API key';
      throw new ProviderAccountStoreError('wrong-provider', `"${home.label}" requires a ${expected} account.`);
    }
    return reportedProvider;
  }

  private findNamed(provider: CodexAccountProvider, profileId: string): StoredProviderAccount {
    const store = this.store;
    if (!store) {
      throw new ProviderAccountStoreError('named-unavailable', `"${SELECTED_ACCOUNT_LABEL}" is unavailable in this host.`);
    }
    const profile = this.readStore(SELECTED_ACCOUNT_LABEL, () => store.find(profileId, provider));
    if (profile?.removed_at === null) return profile;
    if (!profile) {
      for (const otherProvider of PROVIDER_ACCOUNT_PROVIDERS) {
        if (otherProvider === provider) continue;
        const other = this.readStore(SELECTED_ACCOUNT_LABEL, () => store.find(profileId, otherProvider));
        if (other?.removed_at === null) {
          throw new ProviderAccountStoreError('wrong-provider', `"${other.label}" belongs to a different provider.`);
        }
      }
    }
    throw new ProviderAccountStoreError('missing-profile', `"${profile?.label ?? SELECTED_ACCOUNT_LABEL}" is no longer available.`);
  }

  private namedRoute(profile: StoredProviderAccount): CanonicalProviderAccountRoute {
    try {
      const route = resolveProviderAccountRoute(profile.canonical_route);
      revalidateProviderAccountRoute(route);
      if (lstatSync(profile.canonical_route).isSymbolicLink() ||
        route.canonicalPath !== profile.canonical_route ||
        route.fingerprint !== profile.route_fingerprint ||
        JSON.stringify(route.filesystemIdentity) !== profile.physical_identity) {
        throw new ProviderAccountStoreError('route-changed');
      }
      return route;
    } catch {
      throw new ProviderAccountStoreError('route-changed', `The home for "${profile.label}" has changed.`);
    }
  }

  private namedAlias(profile: StoredProviderAccount, route: CanonicalProviderAccountRoute,
    ambient: CanonicalProviderAccountRoute | undefined, profiles?: readonly StoredProviderAccount[]): string | null {
    if (ambient?.fingerprint === route.fingerprint) return ambient.fingerprint;
    const registration = this.readStore(profile.label, () => this.store?.getAmbientRoute(route.fingerprint));
    if (registration) return registration.route_fingerprint;
    const others = profiles ?? this.registeredNamedProfiles(profile.label);
    const duplicate = others.find(other =>
      (other.provider !== profile.provider || other.profile_id !== profile.profile_id) &&
      (other.route_fingerprint === route.fingerprint || other.canonical_route === route.canonicalPath));
    return duplicate?.route_fingerprint ?? null;
  }

  private registeredNamedProfiles(label: string): readonly StoredProviderAccount[] {
    const store = this.store;
    if (!store) return [];
    return this.readStore(label, () => PROVIDER_ACCOUNT_PROVIDERS.flatMap(provider => store.list(provider))
      .filter(profile => profile.removed_at === null));
  }

  private ambientRoute(label = CODEX_AMBIENT_DEFAULT_LABEL): CanonicalProviderAccountRoute | undefined {
    const path = this.ambientResolver.path;
    try {
      if (!statSync(path, { throwIfNoEntry: false })?.isDirectory()) return undefined;
      return resolveProviderAccountRoute(path);
    } catch (error: unknown) {
      // degradation-audit: optional-capability — an ambient path beneath a file cannot alias a named home
      if (providerAccountErrorCode(error) === 'ENOTDIR') return undefined;
      throw new ProviderAccountStoreError('unsupported-store', `The home for "${label}" could not be checked.`);
    }
  }

  private ambientMetadata(fingerprint: string): Pick<CodexBoundHome, 'provider' | 'profileId' | 'label' | 'registered'> {
    const registration = this.readStore(CODEX_AMBIENT_DEFAULT_LABEL, () => this.store?.getAmbientRoute(fingerprint));
    return {
      provider: registration?.registered_provider ?? 'openai-codex',
      profileId: null,
      label: registration?.label ?? CODEX_AMBIENT_DEFAULT_LABEL,
      registered: registration !== undefined,
    };
  }

  private bindNamed(route: CanonicalProviderAccountRoute, provider: CodexAccountProvider, profile: StoredProviderAccount): CodexBoundHome {
    return this.bind(route, { provider, profileId: profile.profile_id, label: profile.label, registered: true });
  }

  private bind(route: CanonicalProviderAccountRoute,
    metadata: Pick<CodexBoundHome, 'provider' | 'profileId' | 'label' | 'registered'>): CodexBoundHome {
    return {
      ...metadata, canonicalPath: route.canonicalPath,
      routeFingerprint: route.fingerprint, credentialRevision: this.readRevision(route.fingerprint, metadata.label),
    };
  }

  private readRevision(fingerprint: string, label: string): number {
    try {
      const revision = this.revisionReader?.currentEpoch(fingerprint);
      if (revision !== undefined && Number.isSafeInteger(revision) && revision >= 0) return revision;
    } catch {
      throw new ProviderAccountStoreError('unavailable-storage', `The credential revision for "${label}" is unavailable.`);
    }
    throw new ProviderAccountStoreError('unavailable-storage', `The credential revision for "${label}" is unavailable.`);
  }

  private readStore<T>(label: string, read: () => T): T {
    try {
      return read();
    } catch (error: unknown) {
      const code = error instanceof ProviderAccountStoreError ? error.code : 'unavailable-storage';
      throw new ProviderAccountStoreError(code, `The account record for "${label}" could not be read.`);
    }
  }
}
