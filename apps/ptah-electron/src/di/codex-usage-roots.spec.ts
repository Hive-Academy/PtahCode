import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container as rootContainer, type DependencyContainer } from 'tsyringe';
import {
  AUTH_PROVIDERS_TOKENS,
  CodexUsageRefResolver,
  type CodexHomeIdentity,
  type CodexUsageRoot,
} from '@ptah-extension/auth-providers';
import {
  electronCodexUsageRef,
  electronCodexUsageRoots,
  registerElectronCodexLaunchedHomes,
} from './codex-usage-roots';

const posixIt = process.platform === 'win32' ? it.skip : it;

/** A stand-in for the route fingerprint; the real one hashes the physical identity. */
const fingerprint = (path: string) => createHash('sha256').update(path).digest('hex');

interface Fixture {
  scope: DependencyContainer;
  resolve: jest.Mock;
  registry: {
    identifyHome: jest.Mock<CodexHomeIdentity, [string]>;
    distinctUsageRoots: jest.Mock<{ roots: readonly CodexUsageRoot[]; coverage: 'complete' | 'partial' }, []>;
  };
  named: Map<string, string>;
  routes: Map<string, string>;
}

describe('Electron Codex usage roots', () => {
  let base: string;

  function home(name: string, sessions = true): string {
    const path = join(base, name);
    mkdirSync(path);
    if (sessions) mkdirSync(join(path, 'sessions'));
    return path;
  }

  function usageRoot(path: string, profileId: string | null = null): CodexUsageRoot {
    return { canonicalPath: path, routeFingerprint: fingerprint(path), profileId, registered: profileId !== null };
  }

  function fixture(listed: CodexUsageRoot[] = [], coverage: 'complete' | 'partial' = 'complete'): Fixture {
    const scope = rootContainer.createChildContainer();
    const named = new Map<string, string>();
    // The real fingerprint comes from the directory itself, so a replacement at the same path has
    // its own. The stand-in hashes the path, and this map gives one path another route identity.
    const routes = new Map<string, string>();
    // Mirrors the registry verdict: a home that is gone is missing, a home that cannot be read is
    // degraded, and neither is ever ambient.
    const identifyHome = jest.fn((candidate: string): CodexHomeIdentity => {
      try {
        const canonicalPath = realpathSync.native(candidate);
        if (!statSync(canonicalPath).isDirectory()) return { kind: 'degraded' };
        const routeFingerprint = routes.get(canonicalPath) ?? fingerprint(canonicalPath);
        const profileId = named.get(canonicalPath);
        return profileId
          ? { kind: 'named', profileId, canonicalPath, routeFingerprint }
          : { kind: 'ambient', canonicalPath, routeFingerprint };
      } catch {
        return lstatSync(candidate, { throwIfNoEntry: false }) === undefined
          ? { kind: 'missing' }
          : { kind: 'degraded' };
      }
    });
    const registry = {
      identifyHome,
      distinctUsageRoots: jest.fn(() => ({ roots: listed, coverage })),
    };
    const resolve = jest.fn(async ({ routeFingerprint, profileId }: { routeFingerprint: string; profileId: string | null }) =>
      profileId ?? `ambient:${routeFingerprint}`);
    scope.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY, registry);
    scope.registerInstance<Pick<CodexUsageRefResolver, 'resolve'>>(CodexUsageRefResolver, { resolve });
    registerElectronCodexLaunchedHomes(scope);
    return { scope, resolve, registry, named, routes };
  }

  const logger = { warn: jest.fn() };

  beforeEach(() => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-usage-roots-')));
    logger.warn.mockClear();
  });

  afterEach(() => {
    rmSync(base, { recursive: true, force: true });
  });

  it('returns the service listing with import descriptors and complete coverage', async () => {
    const ambient = home('codex-home-a');
    const named = home('codex-home-b');
    const { scope } = fixture([usageRoot(ambient), usageRoot(named, 'profile-b')]);
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({
      coverage: 'complete',
      roots: [
        { root: join(ambient, 'sessions'), accountRef: `ambient:${fingerprint(ambient)}`, routeFingerprint: fingerprint(ambient), homePath: ambient },
        { root: join(named, 'sessions'), accountRef: 'profile-b', routeFingerprint: fingerprint(named), homePath: named },
      ],
    });
  });

  it('keeps the healthy roots and reports partial on every named-home metadata failure', async () => {
    const ambient = home('codex-home-a');
    // The registry omits the named home whose metadata failed and reports partial coverage.
    const { scope, registry } = fixture([usageRoot(ambient)], 'partial');
    for (let call = 0; call < 3; call++) {
      await expect(electronCodexUsageRoots(scope)).resolves.toMatchObject({
        coverage: 'partial', roots: [{ homePath: ambient }],
      });
    }
    expect(registry.distinctUsageRoots).toHaveBeenCalledTimes(3);
  });

  posixIt('does not list a sessions entry that links out of its home, and reports partial', async () => {
    const healthy = home('codex-home-a');
    const escaped = home('codex-home-b', false);
    const outside = home('outside');
    symlinkSync(outside, join(escaped, 'sessions'));
    const { scope } = fixture([usageRoot(healthy), usageRoot(escaped, 'profile-b')]);
    const listing = await electronCodexUsageRoots(scope);
    expect(listing.coverage).toBe('partial');
    expect(listing.roots.map(root => root.homePath)).toEqual([healthy]);
    expect(JSON.stringify(listing)).not.toContain(outside);
  });

  it('drops and reports a root whose account lookup fails', async () => {
    const healthy = home('codex-home-a');
    const failing = home('codex-home-b');
    const { scope, resolve } = fixture([usageRoot(healthy), usageRoot(failing, 'profile-b')]);
    resolve.mockImplementation(async ({ routeFingerprint, profileId }) => {
      if (profileId === 'profile-b') throw new Error('ledger unavailable');
      return `ambient:${routeFingerprint}`;
    });
    await expect(electronCodexUsageRoots(scope)).resolves.toMatchObject({
      coverage: 'partial', roots: [{ homePath: healthy }],
    });
  });

  it('lists no roots and reports partial when the registry read throws', async () => {
    const { scope, registry } = fixture();
    registry.distinctUsageRoots.mockImplementation(() => {
      throw new Error('store offline');
    });
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'partial' });
  });

  it('resolves a launched home that discovery did not list and then lists it for import', async () => {
    const selected = home('codex-home-a');
    const { scope } = fixture([]);
    await expect(electronCodexUsageRef(scope, logger, selected)).resolves.toBe(`ambient:${fingerprint(selected)}`);
    for (let call = 0; call < 2; call++) {
      await expect(electronCodexUsageRoots(scope)).resolves.toEqual({
        coverage: 'complete',
        roots: [{ root: join(selected, 'sessions'), accountRef: `ambient:${fingerprint(selected)}`, routeFingerprint: fingerprint(selected), homePath: selected }],
      });
    }
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it('skips a launched home with complete coverage until its first sessions entry', async () => {
    const selected = home('codex-home-a', false);
    const { scope, resolve } = fixture();
    await electronCodexUsageRef(scope, logger, selected);
    resolve.mockClear();
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ coverage: 'complete', roots: [] });
    expect(resolve).not.toHaveBeenCalled();
    mkdirSync(join(selected, 'sessions'));
    await expect(electronCodexUsageRoots(scope)).resolves.toMatchObject({
      coverage: 'complete', roots: [{ homePath: selected }],
    });
  });

  it('shares the launched-home set with a child scope of the host container', async () => {
    const selected = home('codex-home-a');
    const { scope } = fixture([]);
    await electronCodexUsageRef(scope.createChildContainer(), logger, selected);
    await expect(electronCodexUsageRoots(scope)).resolves.toMatchObject({ roots: [{ homePath: selected }] });
  });

  it('does not duplicate a launched home that discovery already lists', async () => {
    const ambient = home('codex-home-a');
    const named = home('codex-home-b');
    const { scope, named: owners } = fixture([usageRoot(ambient), usageRoot(named, 'profile-b')]);
    owners.set(named, 'profile-b');
    await expect(electronCodexUsageRef(scope, logger, named)).resolves.toBe('profile-b');
    await electronCodexUsageRef(scope, logger, ambient);
    const listing = await electronCodexUsageRoots(scope);
    expect(listing.roots.map(root => root.homePath)).toEqual([ambient, named]);
    expect(listing.coverage).toBe('complete');
  });

  it('drops a launched home whose account was removed, and keeps complete coverage', async () => {
    const selected = home('codex-home-a');
    const { scope, registry, resolve, named: owners } = fixture([]);
    owners.set(selected, 'profile-a');
    await expect(electronCodexUsageRef(scope, logger, selected)).resolves.toBe('profile-a');
    // Removal keeps the account folder (U-5), so the home still resolves, now as unclaimed.
    owners.delete(selected);
    registry.identifyHome.mockClear();
    resolve.mockClear();
    for (let call = 0; call < 2; call++) {
      await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
    }
    // The stale entry is evicted, so the second cycle no longer identifies the home at all.
    expect(registry.identifyHome).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('drops an unclaimed launched home that another directory replaced, with complete coverage', async () => {
    const selected = home('codex-home-a');
    const { scope, registry, resolve, routes } = fixture([]);
    await expect(electronCodexUsageRef(scope, logger, selected)).resolves.toBe(`ambient:${fingerprint(selected)}`);
    // Another directory now holds the path. Both are unclaimed, so they share a null profile ID,
    // and only the route fingerprint of the launch tells the replacement from the home that ran.
    routes.set(selected, fingerprint('replacement'));
    registry.identifyHome.mockClear();
    resolve.mockClear();
    for (let call = 0; call < 2; call++) {
      await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
    }
    // No launch selected the replacement, so the entry is evicted and nothing resolves a reference.
    expect(registry.identifyHome).toHaveBeenCalledTimes(1);
    expect(resolve).not.toHaveBeenCalled();
  });

  it('does not list an unclaimed launched home that is replaced during the listing', async () => {
    const selected = home('codex-home-a');
    const { scope, registry, resolve, routes } = fixture([]);
    await electronCodexUsageRef(scope, logger, selected);
    resolve.mockClear();
    // The identity holds at the check and the directory is replaced before the reference resolves.
    registry.identifyHome.mockImplementationOnce((candidate: string) => {
      routes.set(candidate, fingerprint('replacement'));
      return { kind: 'ambient', canonicalPath: candidate, routeFingerprint: fingerprint(candidate) };
    });
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('lists a retained folder again only after a new launch claims it as the default home', async () => {
    const selected = home('codex-home-a');
    const { scope, named: owners } = fixture([]);
    owners.set(selected, 'profile-a');
    await electronCodexUsageRef(scope, logger, selected);
    owners.delete(selected);
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
    await expect(electronCodexUsageRef(scope, logger, selected)).resolves.toBe(`ambient:${fingerprint(selected)}`);
    await expect(electronCodexUsageRoots(scope)).resolves.toMatchObject({
      coverage: 'complete', roots: [{ homePath: selected, accountRef: `ambient:${fingerprint(selected)}` }],
    });
  });

  it('does not list a launched home whose account is removed during the listing', async () => {
    const selected = home('codex-home-a');
    const { scope, registry, resolve, named: owners } = fixture([]);
    owners.set(selected, 'profile-a');
    await electronCodexUsageRef(scope, logger, selected);
    resolve.mockClear();
    // The claim holds at the check and the account is removed before the reference resolves.
    registry.identifyHome.mockImplementationOnce((candidate: string) => {
      owners.delete(candidate);
      return { kind: 'named', profileId: 'profile-a', canonicalPath: candidate, routeFingerprint: fingerprint(candidate) };
    });
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
    expect(resolve).toHaveBeenCalledTimes(1);
  });

  it('keeps a launched home that a new launch re-claims while the listing runs', async () => {
    const first = home('codex-home-a');
    const second = home('codex-home-b');
    const { scope, resolve, named: owners } = fixture([]);
    owners.set(second, 'profile-b');
    await electronCodexUsageRef(scope, logger, first);
    await electronCodexUsageRef(scope, logger, second);
    let relaunched = false;
    resolve.mockImplementation(async ({ routeFingerprint, profileId }: { routeFingerprint: string; profileId: string | null }) => {
      if (!relaunched) {
        relaunched = true;
        // The account is removed and a default lane launches the same home, mid-listing.
        owners.delete(second);
        await electronCodexUsageRef(scope, logger, second);
      }
      return profileId ?? `ambient:${routeFingerprint}`;
    });
    const listing = await electronCodexUsageRoots(scope);
    expect(listing).toMatchObject({ coverage: 'complete', roots: [{ homePath: first }] });
    // The entry of the new launch survived the stale snapshot, so the next cycle lists it.
    await expect(electronCodexUsageRoots(scope)).resolves.toMatchObject({
      coverage: 'complete',
      roots: [{ homePath: first }, { homePath: second, accountRef: `ambient:${fingerprint(second)}` }],
    });
  });

  it('reports partial when a launched home can no longer be identified', async () => {
    const selected = home('codex-home-a');
    const { scope } = fixture([]);
    await electronCodexUsageRef(scope, logger, selected);
    rmSync(selected, { recursive: true, force: true });
    // The path still exists and is not a home, so the verdict may change again: keep reporting it.
    writeFileSync(selected, '');
    for (let call = 0; call < 2; call++) {
      await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'partial' });
    }
  });

  it('drops a launched home that is gone, and does not report incomplete history', async () => {
    const selected = home('codex-home-a');
    const { scope, registry } = fixture([]);
    await electronCodexUsageRef(scope, logger, selected);
    rmSync(selected, { recursive: true, force: true });
    registry.identifyHome.mockClear();
    for (let call = 0; call < 2; call++) {
      await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
    }
    expect(registry.identifyHome).toHaveBeenCalledTimes(1);
  });

  it('reports partial for a launched home with a dangling sessions link', async () => {
    const selected = home('codex-home-a', false);
    symlinkSync(join(selected, 'missing'), join(selected, 'sessions'), 'junction');
    const { scope } = fixture([]);
    await expect(electronCodexUsageRef(scope, logger, selected)).resolves.toBe(`ambient:${fingerprint(selected)}`);
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'partial' });
  });

  it('refuses a pre-login home that does not exist, without a path in the error, and does not list it', async () => {
    const missing = join(base, 'codex-home-missing');
    const { scope, resolve } = fixture([]);
    const error = await electronCodexUsageRef(scope, logger, missing).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'unavailable-storage' });
    expect(String((error as Error).message)).not.toContain(base);
    expect(resolve).not.toHaveBeenCalled();
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
  });

  it('refuses a launch when the ledger lookup fails, and does not list the home', async () => {
    const selected = home('codex-home-a');
    const { scope, resolve } = fixture([]);
    resolve.mockRejectedValue(new Error('ledger unavailable'));
    await expect(electronCodexUsageRef(scope, logger, selected)).rejects.toMatchObject({ code: 'unavailable-storage' });
    resolve.mockImplementation(async ({ routeFingerprint }) => `ambient:${routeFingerprint}`);
    await expect(electronCodexUsageRoots(scope)).resolves.toEqual({ roots: [], coverage: 'complete' });
  });
});
