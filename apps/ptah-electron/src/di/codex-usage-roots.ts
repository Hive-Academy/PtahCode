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
 */
export const ELECTRON_CODEX_LAUNCHED_HOMES = Symbol.for('ptah.electron.codexLaunchedHomes');

interface CodexHomeIdentifier {
  identifyHome(canonicalHome: string): CodexHomeIdentity;
}

/** Homes that a launch resolved in this process. Held in memory; a restart forgets them. */
export class ElectronCodexLaunchedHomes {
  private readonly homes = new Set<string>();

  add(home: string): boolean {
    if (this.homes.has(home)) return false;
    this.homes.add(home);
    return true;
  }

  list(): readonly string[] {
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
  const ref = await container.resolve(CodexAccountRefService).refForHome(home);
  if (launchedHomes(container).add(home)) {
    // Once per home and without its path: discovery missed a home that a launch uses.
    logger.warn('[Codex usage] A launched Codex home joined the usage root listing.');
  }
  return ref;
}

/**
 * Import side: the service listing plus each launched home it did not list. Coverage is data:
 * a launched home that cannot be identified, resolved or contained marks the listing partial.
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
  const homes = launchedHomes(container).list();
  if (homes.length === 0) return { roots, coverage };

  const registry = container.resolve<CodexHomeIdentifier>(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY);
  const knownHomes = new Set(roots.map(root => root.homePath).filter((path): path is string => !!path));
  const knownRoutes = new Set(roots.map(root => root.routeFingerprint));
  for (const home of homes) {
    const identity = registry.identifyHome(home);
    if (identity.kind === 'degraded') {
      coverage = 'partial';
      continue;
    }
    const { canonicalPath, routeFingerprint } = identity;
    if (knownHomes.has(canonicalPath) || knownRoutes.has(routeFingerprint)) continue;
    try {
      const root = codexSessionsRootFor(canonicalPath);
      if (root === undefined) continue;
      const accountRef = await service.refForHome(canonicalPath);
      roots.push({ root, accountRef, routeFingerprint, homePath: canonicalPath });
      knownHomes.add(canonicalPath);
      knownRoutes.add(routeFingerprint);
    } catch {
      // degradation-audit: reported - the omitted home turns the listing partial.
      coverage = 'partial';
    }
  }
  return { roots, coverage };
}
