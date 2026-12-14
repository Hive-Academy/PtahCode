import {
  AUTH_PROVIDERS_TOKENS,
  CodexAccountRefService,
  codexSessionsRootFor,
  type CodexHomeIdentity,
} from '@ptah-extension/auth-providers';
import type { CodexImportRoot, CodexRootListing } from '@ptah-extension/usage-analytics';
import type { Logger } from '@ptah-extension/vscode-core';
import type { DependencyContainer } from 'tsyringe';

/**
 * Thin Electron adapter over `CodexAccountRefService`, the one account-reference path.
 *
 * The service owns resolution and coverage. This file adds one host rule only (design note 2.3,
 * Discoverability): a home that a launch resolved is the ambient candidate for discovery too, so a
 * selected home that `usageRoots()` does not list is added to this host's own listing. Live turns
 * and imports of one home then share one ledger scope.
 *
 * The rule holds only while the account that launched a home still claims it. Each entry therefore
 * carries the claim its launch observed, and discovery drops an entry whose claim changed.
 */
export const ELECTRON_CODEX_LAUNCHED_HOMES = Symbol.for('ptah.electron.codexLaunchedHomes');

interface CodexHomeIdentifier {
  identifyHome(canonicalHome: string): CodexHomeIdentity;
}

/** The account that claimed a launched home: a profile ID, or null for an unclaimed home. */
type LaunchedClaim = readonly [home: string, profileId: string | null];

/**
 * Homes that a launch resolved in this process, with the claim each launch observed. Held in
 * memory; a restart forgets them.
 */
export class ElectronCodexLaunchedHomes {
  private readonly homes = new Map<string, string | null>();

  /** Records the claim of the launch. Returns true only the first time this process sees the home. */
  add(home: string, profileId: string | null): boolean {
    const first = !this.homes.has(home);
    this.homes.set(home, profileId);
    return first;
  }

  /**
   * Drops a stale entry, so one home cannot reach the listing under a second account reference.
   * Only while the entry still holds the claim the caller observed: a launch during the listing
   * can store a new claim for the same home, and that entry is current, not stale.
   */
  forget(home: string, profileId: string | null): void {
    if (this.homes.get(home) === profileId && this.homes.has(home)) this.homes.delete(home);
  }

  list(): readonly LaunchedClaim[] {
    return [...this.homes];
  }
}

function launchedHomes(container: DependencyContainer): ElectronCodexLaunchedHomes {
  if (!container.isRegistered(ELECTRON_CODEX_LAUNCHED_HOMES, true)) {
    container.registerInstance(ELECTRON_CODEX_LAUNCHED_HOMES, new ElectronCodexLaunchedHomes());
  }
  return container.resolve<ElectronCodexLaunchedHomes>(ELECTRON_CODEX_LAUNCHED_HOMES);
}

/** Register the launched-home set on the host container, so child scopes share one set. */
export function registerElectronCodexLaunchedHomes(container: DependencyContainer): void {
  launchedHomes(container);
}

/**
 * Launch side: the reference of a selected home. A degraded registry read or a ledger error
 * rejects (fail closed). A home that no profile claims resolves as ambient and is remembered for
 * discovery, so a signed-in default lane that discovery did not list still launches.
 */
export async function electronCodexUsageRef(
  container: DependencyContainer,
  logger: Pick<Logger, 'warn'>,
  home: string,
): Promise<string> {
  const claim = await container.resolve(CodexAccountRefService).claimForHome(home);
  if (launchedHomes(container).add(home, claim.profileId)) {
    // Once per home and without its path: discovery missed a home that a launch uses.
    logger.warn('[Codex usage] A launched Codex home joined the usage root listing.');
  }
  return claim.ref;
}

/**
 * Import side: the service listing plus each launched home it did not list. Coverage is data:
 * a launched home that cannot be identified, resolved or contained marks the listing partial.
 *
 * A home whose claim changed since its launch, and a home that is gone, are dropped instead, with
 * complete coverage: the user removed that account on purpose, so its folder is out of scope.
 */
export async function electronCodexUsageRoots(container: DependencyContainer): Promise<CodexRootListing> {
  const service = container.resolve(CodexAccountRefService);
  let listing: CodexRootListing;
  try {
    listing = await service.usageRoots();
  } catch {
    // degradation-audit: reported - an unreadable registry lists no roots and reports partial coverage.
    listing = { roots: [], coverage: 'partial' };
  }
  const roots: CodexImportRoot[] = [...listing.roots];
  let coverage = listing.coverage;
  const launched = launchedHomes(container);
  const homes = launched.list();
  if (homes.length === 0) return { roots, coverage };

  const registry = container.resolve<CodexHomeIdentifier>(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY);
  const knownHomes = new Set(roots.map(root => root.homePath).filter((path): path is string => !!path));
  const knownRoutes = new Set(roots.map(root => root.routeFingerprint));
  for (const [home, launchedBy] of homes) {
    const identity = registry.identifyHome(home);
    if (identity.kind === 'degraded') {
      // A transient identity failure keeps the entry: the next cycle can still identify the home.
      coverage = 'partial';
      continue;
    }
    if (identity.kind === 'missing') {
      // A home that is gone has nothing to import, and it cannot come back as the same home, so
      // keeping the entry would report incomplete history for the rest of the process.
      launched.forget(home, launchedBy);
      continue;
    }
    const { canonicalPath, routeFingerprint } = identity;
    if ((identity.kind === 'named' ? identity.profileId : null) !== launchedBy) {
      // The account of the launch no longer claims this home. A removed named account keeps its
      // folder, and `identifyHome` reports every unclaimed home as ambient, so importing it again
      // would read the same threads under a second account reference. The next launch adds it back.
      launched.forget(home, launchedBy);
      continue;
    }
    if (knownHomes.has(canonicalPath) || knownRoutes.has(routeFingerprint)) continue;
    try {
      const root = codexSessionsRootFor(canonicalPath);
      if (root === undefined) continue;
      // One resolution for the reference and the claim, so the claim that admits this root is the
      // claim of the reference it carries, even if the account store changed since the check above.
      const claim = await service.claimForHome(canonicalPath);
      if (claim.profileId !== launchedBy || claim.routeFingerprint !== routeFingerprint) {
        launched.forget(home, launchedBy);
        continue;
      }
      roots.push({ root, accountRef: claim.ref, routeFingerprint, homePath: canonicalPath });
      knownHomes.add(canonicalPath);
      knownRoutes.add(routeFingerprint);
    } catch {
      // degradation-audit: reported - the omitted home turns the listing partial.
      coverage = 'partial';
    }
  }
  return { roots, coverage };
}
