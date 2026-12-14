import 'reflect-metadata';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers-tokens';
import { CodexUsageScopeRepository } from '@ptah-extension/persistence-sqlite';
import { container } from 'tsyringe';
import * as routes from '../../accounts/provider-account-route';
import type { StoredProviderAccount } from '../../accounts/provider-account.store';
import { registerProviders } from '../register-providers';
import { CodexAccountRefService } from './codex-account-ref.service';
import { CodexHomeRegistry } from './codex-home-registry';
import { CodexHomeResolver } from './codex-home-resolver';
import { CodexUsageRefResolver } from './codex-usage-ref.resolver';

const unavailable = { name: 'ProviderAccountStoreError', code: 'unavailable-storage' };

describe('CodexAccountRefService', () => {
  let fixture: string;
  let ambient: string;
  let named: string;
  let profile: StoredProviderAccount;
  const claimLegacyScope = jest.fn();

  beforeEach(() => {
    fixture = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-ref-')));
    ambient = join(fixture, 'default');
    named = join(fixture, 'named');
    for (const home of [ambient, named]) mkdirSync(join(home, 'sessions'), { recursive: true });
    const route = routes.resolveProviderAccountRoute(named);
    profile = {
      profile_id: 'profile-one', provider: 'openai-codex', label: 'Fixture',
      canonical_route: route.canonicalPath, physical_identity: JSON.stringify(route.filesystemIdentity),
      route_fingerprint: route.fingerprint, revision: 1, route_revision: 1, auth_epoch: 1,
      state: 'signed-out', removed_at: null, identity_ref: null,
    };
    claimLegacyScope.mockReset().mockResolvedValue({ legacyOwner: true, ownerExists: true });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    rmSync(fixture, { recursive: true, force: true });
  });

  function host(defaultPath = ambient, storeless = false) {
    const c = container.createChildContainer();
    c.registerInstance<Pick<CodexUsageScopeRepository, 'claimLegacyScope'>>(CodexUsageScopeRepository, { claimLegacyScope });
    c.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_COORDINATOR, { currentEpoch: () => 0 });
    registerProviders(c);
    c.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_RESOLVER, new CodexHomeResolver(defaultPath));
    const store = {
      list: jest.fn((provider?: string) => provider === profile.provider ? [profile] : []),
      find: () => undefined,
      getAmbientRoute: () => undefined,
    };
    if (!storeless) {
      c.registerInstance(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY,
        new CodexHomeRegistry(new CodexHomeResolver(defaultPath), store));
    }
    const registry = c.resolve<CodexHomeRegistry>(AUTH_PROVIDERS_TOKENS.SDK_CODEX_HOME_REGISTRY);
    const service = c.resolve(CodexAccountRefService);
    expect(c.resolve(CodexAccountRefService)).toBe(service);
    return { registry, service, store, refs: c.resolve(CodexUsageRefResolver) };
  }

  it('never claims ambient for a named default during a transient revalidation failure', async () => {
    const { registry, service } = host(named);
    await expect(service.refForHome(named)).resolves.toBe(profile.profile_id);
    const revalidate = jest.spyOn(routes, 'revalidateProviderAccountRoute').mockImplementation(() => {
      throw new Error('temporary stat failure');
    });
    expect(registry.identifyHome(named)).toEqual({ kind: 'degraded' });
    await expect(service.refForHome(named)).rejects.toMatchObject(unavailable);
    await expect(service.usageRoots()).resolves.toEqual({ coverage: 'partial', roots: [] });
    revalidate.mockRestore();
    await expect(service.refForHome(named)).resolves.toBe(profile.profile_id);
    await expect(service.usageRoots()).resolves.toMatchObject({
      coverage: 'complete', roots: [{ accountRef: profile.profile_id }],
    });
    expect(claimLegacyScope).not.toHaveBeenCalled();
  });

  it('resolves the selected home with its own fingerprint when the OS default is missing', async () => {
    const { registry, service } = host(join(fixture, 'missing'));
    expect(registry.distinctUsageRoots().roots.map(root => root.canonicalPath)).toEqual([named]);
    const { fingerprint } = routes.resolveProviderAccountRoute(ambient);
    expect(registry.identifyHome(ambient)).toEqual({
      kind: 'ambient', canonicalPath: ambient, routeFingerprint: fingerprint,
    });
    await expect(service.refForHome(ambient)).resolves.toBe('ambient');
    expect(claimLegacyScope).toHaveBeenCalledWith(fingerprint, { eligible: true });
  });

  it.each(['absent', 'unreadable'])('refuses ownership on every call when the store is %s', async state => {
    const { registry, service, store } = host(ambient, state === 'absent');
    store.list.mockImplementation(() => { throw new Error('offline'); });
    expect(registry.identifyHome(ambient)).toEqual({ kind: 'degraded' });
    await expect(service.refForHome(ambient)).rejects.toMatchObject(unavailable);
    for (let i = 0; i < 2; i++) {
      await expect(service.usageRoots()).resolves.toEqual({ coverage: 'partial', roots: [] });
    }
    expect(claimLegacyScope).not.toHaveBeenCalled();
  });

  it('uses the same named and scoped ambient references for launch and import', async () => {
    claimLegacyScope.mockResolvedValue({ legacyOwner: false, ownerExists: true });
    const { service, refs } = host();
    const resolve = jest.spyOn(refs, 'resolve');
    const { fingerprint } = routes.resolveProviderAccountRoute(ambient);
    const ambientRef = await service.refForHome(ambient);
    const namedRef = await service.refForHome(named);
    expect(ambientRef).toBe(`ambient:${fingerprint}`);
    expect(namedRef).toBe(profile.profile_id);
    await expect(service.usageRoots()).resolves.toEqual({
      coverage: 'complete',
      roots: [
        { root: join(ambient, 'sessions'), homePath: ambient, routeFingerprint: fingerprint, accountRef: ambientRef },
        { root: join(named, 'sessions'), homePath: named, routeFingerprint: profile.route_fingerprint, accountRef: namedRef },
      ],
    });
    expect(resolve).toHaveBeenCalledWith({
      routeFingerprint: profile.route_fingerprint, profileId: profile.profile_id, legacyEligible: false,
    });
  });

  it('reports the account that claims a home together with the reference of that claim', async () => {
    const { service } = host();
    const { fingerprint } = routes.resolveProviderAccountRoute(ambient);
    await expect(service.claimForHome(named)).resolves.toEqual({
      ref: profile.profile_id, profileId: profile.profile_id,
      canonicalPath: named, routeFingerprint: profile.route_fingerprint,
    });
    await expect(service.claimForHome(ambient)).resolves.toEqual({
      ref: 'ambient', profileId: null, canonicalPath: ambient, routeFingerprint: fingerprint,
    });
    // One path: the reference of a claim is the reference the launch resolves.
    await expect(service.refForHome(named)).resolves.toBe(profile.profile_id);
  });

  it('keeps complete coverage when the named home has no sessions yet', async () => {
    rmSync(join(named, 'sessions'), { recursive: true });
    const { service } = host();
    await expect(service.usageRoots()).resolves.toMatchObject({
      coverage: 'complete', roots: [{ root: join(ambient, 'sessions'), homePath: ambient }],
    });
  });

  it('keeps the named root on ledger failure and refuses the ambient launch', async () => {
    claimLegacyScope.mockRejectedValue(new Error('offline'));
    const { service } = host();
    await expect(service.refForHome(ambient)).rejects.toMatchObject(unavailable);
    await expect(service.usageRoots()).resolves.toMatchObject({
      coverage: 'partial', roots: [{ accountRef: profile.profile_id }],
    });
  });

  it('skips an escaped sessions root before claiming a reference', async () => {
    const sessions = join(ambient, 'sessions');
    rmSync(sessions, { recursive: true });
    symlinkSync(join(named, 'sessions'), sessions, 'junction');
    const { service } = host();
    await expect(service.usageRoots()).resolves.toMatchObject({
      coverage: 'partial', roots: [{ accountRef: profile.profile_id }],
    });
    expect(claimLegacyScope).not.toHaveBeenCalled();
  });
});
