import 'reflect-metadata';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CODEX_AMBIENT_DEFAULT_LABEL,
  type ProviderAccountProvider,
} from '@ptah-extension/shared';
import { ProviderAccountStoreError, resolveProviderAccountRoute } from '../../accounts/provider-account-route';
import type { StoredProviderAccount, StoredProviderAmbientRoute } from '../../accounts/provider-account.store';
import { CodexHomeRegistry, type CodexHomeRef } from './codex-home-registry';
import { CodexHomeResolver } from './codex-home-resolver';

const named: CodexHomeRef = { kind: 'named', provider: 'openai-codex', profileId: 'profile-one' };
const ambient: CodexHomeRef = { kind: 'ambient' };
const posixIt = process.platform === 'win32' ? it.skip : it;
const permissionIt = process.platform === 'win32' || process.getuid?.() === 0 ? it.skip : it;

function expectRefusal(resolve: () => unknown, code: ProviderAccountStoreError['code'], label: string, privatePath: string) {
  try {
    resolve();
  } catch (error: unknown) {
    expect(error).toBeInstanceOf(ProviderAccountStoreError);
    expect(error).toHaveProperty('code', code);
    expect(error).toHaveProperty('message', expect.stringContaining(label));
    expect(error).toHaveProperty('message', expect.not.stringContaining(privatePath));
    return;
  }
  throw new Error(`Expected Codex home resolution to refuse with ${code}.`);
}

describe('CodexHomeRegistry', () => {
  let root: string;
  let ambientPath: string;
  let namedPath: string;
  let profile: StoredProviderAccount;
  let profiles: StoredProviderAccount[];
  let registration: StoredProviderAmbientRoute | undefined;
  const store = {
    find: (id: string, provider: ProviderAccountProvider = 'claude') =>
      profiles.find(row => row.profile_id === id && row.provider === provider),
    list: (provider: ProviderAccountProvider = 'claude') =>
      profiles.filter(row => row.provider === provider && row.removed_at === null),
    getAmbientRoute: (fingerprint: string) =>
      registration?.route_fingerprint === fingerprint ? registration : undefined,
  };
  const revisionReader = { currentEpoch: jest.fn((_fingerprint: string) => 37) };

  function registry(path = ambientPath): CodexHomeRegistry {
    return new CodexHomeRegistry(new CodexHomeResolver(path), store, revisionReader);
  }

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'codex-home-registry-')));
    ambientPath = join(root, 'ambient');
    namedPath = join(root, 'named');
    mkdirSync(ambientPath);
    mkdirSync(namedPath);
    const route = resolveProviderAccountRoute(namedPath);
    profile = {
      profile_id: named.profileId, provider: named.provider, label: 'Work account',
      canonical_route: route.canonicalPath, physical_identity: JSON.stringify(route.filesystemIdentity),
      route_fingerprint: route.fingerprint, revision: 1, route_revision: 2, auth_epoch: 3,
      state: 'signed-out', removed_at: null, identity_ref: null,
    };
    profiles = [profile];
    registration = undefined;
    revisionReader.currentEpoch.mockReset().mockReturnValue(37);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('lists usage roots without opening the credential revision store', () => {
    revisionReader.currentEpoch.mockImplementation(() => { throw new Error('offline'); });
    const homes = registry();
    expect(homes.distinctUsageRoots()).toEqual({ coverage: 'complete', roots: [
      { canonicalPath: ambientPath, routeFingerprint: resolveProviderAccountRoute(ambientPath).fingerprint, profileId: null, registered: false },
      { canonicalPath: namedPath, routeFingerprint: profile.route_fingerprint, profileId: profile.profile_id, registered: true },
    ] });
    expect(revisionReader.currentEpoch).not.toHaveBeenCalled();
    expect(() => homes.distinctRoots()).toThrow();
  });

  it('uses named usage ownership when the default points to the registered home', () => {
    const homes = registry(namedPath);
    expect(homes.identifyHome(namedPath)).toEqual({
      kind: 'named', profileId: profile.profile_id, canonicalPath: namedPath, routeFingerprint: profile.route_fingerprint,
    });
    expect(homes.distinctUsageRoots()).toMatchObject({
      coverage: 'complete', roots: [{ profileId: profile.profile_id }],
    });
  });

  it('lists the ambient root even when its registration cannot be read', () => {
    const homes = new CodexHomeRegistry(new CodexHomeResolver(ambientPath), {
      ...store, getAmbientRoute: () => { throw new Error('offline'); },
    }, revisionReader);
    expect(homes.distinctUsageRoots().roots).toMatchObject([
      { profileId: null }, { profileId: profile.profile_id, registered: true },
    ]);
  });

  it('keeps the named roots and reports partial on every failed ambient read', () => {
    const homes = registry();
    jest.spyOn(homes as unknown as { ambientRoute(): unknown }, 'ambientRoute').mockImplementation(() => {
      throw new Error('unreadable');
    });
    for (let i = 0; i < 2; i++) {
      expect(homes.distinctUsageRoots()).toMatchObject({
        coverage: 'partial', roots: [{ profileId: profile.profile_id }],
      });
    }
  });

  it('retains healthy roots on every named metadata failure and recovers', () => {
    const homes = registry();
    profiles = [{ ...profile, physical_identity: 'invalid' }];
    for (let i = 0; i < 2; i++) {
      expect(homes.distinctUsageRoots()).toMatchObject({
        coverage: 'partial', roots: [{ canonicalPath: ambientPath, profileId: null }],
      });
    }
    profiles = [profile];
    expect(homes.distinctUsageRoots().coverage).toBe('complete');
  });

  it('refuses a fingerprint match even when the stored path can no longer be read', () => {
    profiles = [{ ...profile, canonical_route: join(root, 'missing') }];
    const homes = registry(namedPath);
    expect(homes.identifyHome(namedPath)).toEqual({ kind: 'degraded' });
    expect(homes.distinctUsageRoots()).toEqual({ coverage: 'partial', roots: [] });
  });

  it('refuses conflicting stored owners and keeps the unrelated default', () => {
    profiles.push({ ...profile, profile_id: 'profile-two' });
    const homes = registry();
    expect(homes.identifyHome(namedPath)).toEqual({ kind: 'degraded' });
    expect(homes.distinctUsageRoots()).toMatchObject({
      coverage: 'partial', roots: [{ canonicalPath: ambientPath }],
    });
  });

  posixIt('refuses a registered home that became a link to an unclaimed directory', () => {
    const unclaimed = join(root, 'unclaimed');
    mkdirSync(unclaimed);
    renameSync(namedPath, join(root, 'previous'));
    symlinkSync(unclaimed, namedPath, 'junction');
    // The profile registered at this path still owns it, so the verdict must fail closed.
    expect(registry().identifyHome(namedPath)).toEqual({ kind: 'degraded' });
    // Discovery applies the same ownership rule: the replacement directory is not an ambient root.
    expect(registry(namedPath).distinctUsageRoots()).toEqual({ coverage: 'partial', roots: [] });
  });

  posixIt('keeps that claim when the configured path reaches the home through a linked parent', () => {
    // The configured path is resolved lexically, so a link in a parent directory makes it differ
    // from the stored route. Ownership must follow where the registered path leads, not its text.
    const unclaimed = join(root, 'unclaimed');
    const parentLink = join(root, 'link-to-root');
    mkdirSync(unclaimed);
    renameSync(namedPath, join(root, 'previous'));
    symlinkSync(unclaimed, namedPath, 'junction');
    symlinkSync(root, parentLink, 'junction');
    expect(registry(join(parentLink, 'named')).distinctUsageRoots()).toEqual({ coverage: 'partial', roots: [] });
  });

  it('reports a candidate that does not exist as missing, not as degraded', () => {
    // A caller that remembered the home can drop it; only a degraded read may recover.
    expect(registry().identifyHome(join(root, 'missing'))).toEqual({ kind: 'missing' });
  });

  it('binds a live named profile and reads the current revision by physical fingerprint', () => {
    const homes = registry();
    expect(homes.resolve(named)).toEqual({
      provider: 'openai-codex', profileId: profile.profile_id, label: profile.label,
      registered: true,
      canonicalPath: namedPath, routeFingerprint: profile.route_fingerprint, credentialRevision: 37,
    });
    revisionReader.currentEpoch.mockReturnValue(38);
    expect(homes.currentEpoch(profile.route_fingerprint)).toBe(38);
    expect(homes.resolve(named).credentialRevision).toBe(38);
    expect(revisionReader.currentEpoch.mock.calls).toEqual(Array(3).fill([profile.route_fingerprint]));
  });

  it('refuses a removed or absent named profile', () => {
    profiles = [{ ...profile, removed_at: 1 }];
    expectRefusal(() => registry().resolve(named), 'missing-profile', profile.label, root);
    expect(registry().list().map(home => home.profileId)).toEqual([null]);
    profiles = [];
    expectRefusal(() => registry().resolve(named), 'missing-profile', 'Selected Codex account', root);
  });

  it.each(['codex-api', 'claude'] as const)('refuses a profile registered under %s', provider => {
    profiles = [{ ...profile, provider }];
    expectRefusal(() => registry().resolve(named), 'wrong-provider', profile.label, root);
  });

  it('refuses a replacement directory at the same named path', () => {
    renameSync(namedPath, join(root, 'previous'));
    mkdirSync(namedPath);
    expect(registry().identifyHome(namedPath)).toEqual({ kind: 'degraded' });
    expect(registry(namedPath).distinctUsageRoots()).toEqual({ coverage: 'partial', roots: [] });
    expectRefusal(() => registry().resolve(named), 'route-changed', profile.label, root);
    expect(registry().list().map(home => home.profileId)).toEqual([null]);
  });

  posixIt('refuses a named path replaced by a symlink to its original directory', () => {
    const previous = join(root, 'previous');
    renameSync(namedPath, previous);
    symlinkSync(previous, namedPath, 'dir');
    expectRefusal(() => registry().resolve(named), 'route-changed', profile.label, root);
  });

  it('refuses a named home that aliases another registered profile', () => {
    profiles.push({ ...profile, profile_id: 'profile-two', provider: 'codex-api' });
    const homes = registry();
    expectRefusal(() => homes.resolve(named), 'conflict', profile.label, root);
    expect(homes.list('codex-api')).toMatchObject([{ profileId: 'profile-two', aliasOf: profile.route_fingerprint }]);
  });

  it('refuses named resolution when the ambient override selects the same physical home', () => {
    const homes = registry(namedPath);
    expectRefusal(() => homes.resolve(named), 'conflict', profile.label, root);
    expect(homes.resolve(ambient).profileId).toBeNull();
  });

  posixIt('accepts a truthy ambient symlink override and follows changes in its target', () => {
    const link = join(root, 'override');
    symlinkSync(ambientPath, link, 'dir');
    const homes = registry(link);
    const first = homes.resolve(ambient);
    expect(first.canonicalPath).toBe(ambientPath);
    rmSync(link);
    symlinkSync(namedPath, link, 'dir');
    const second = homes.resolve(ambient);
    expect(second.canonicalPath).toBe(namedPath);
    expect(second.routeFingerprint).toBe(profile.route_fingerprint);
    expect(second.routeFingerprint).not.toBe(first.routeFingerprint);
    expect(revisionReader.currentEpoch.mock.calls).toEqual([[first.routeFingerprint], [second.routeFingerprint]]);
  });

  it('enumerates one root per physical fingerprint and prefers the ambient reference for its alias', () => {
    const homes = registry(namedPath);
    expect(homes.list()).toMatchObject([
      { profileId: null, aliasOf: null },
      { profileId: profile.profile_id, aliasOf: profile.route_fingerprint },
    ]);
    expect(homes.distinctRoots()).toMatchObject([homes.resolve(ambient)]);
    expect(registry().list().map(home => home.aliasOf)).toEqual([null, null]);
    expect(registry().distinctRoots().map(home => home.profileId)).toEqual([null, profile.profile_id]);
  });

  it('uses the default ambient label until the home has a registration and filters by provider', () => {
    const homes = registry();
    const first = homes.resolve(ambient);
    expect(first).toMatchObject({
      provider: 'openai-codex', profileId: null, label: CODEX_AMBIENT_DEFAULT_LABEL, registered: false,
    });
    registration = {
      route_fingerprint: first.routeFingerprint, canonical_path: ambientPath, registered_provider: 'codex-api',
      label: 'Personal account', label_revision: 1, updated_at: 1,
    };
    expect(homes.list('openai-codex').map(home => home.profileId)).toEqual([profile.profile_id]);
    expect(homes.list('codex-api')).toEqual([
      { ...first, provider: 'codex-api', label: registration.label, registered: true, aliasOf: null },
    ]);
  });

  it('lists named homes when the ambient directory does not exist', () => {
    const homes = registry(join(root, 'missing'));
    expect(homes.list().map(home => home.profileId)).toEqual([profile.profile_id]);
    expect(homes.resolve(named).profileId).toBe(profile.profile_id);
  });

  it('lists and resolves named homes when the ambient path is a file or beneath a file', () => {
    const file = join(root, 'ambient-file');
    writeFileSync(file, '');
    for (const path of [file, join(file, 'child')]) {
      const homes = registry(path);
      expect(homes.list()).toMatchObject([{ profileId: profile.profile_id, aliasOf: null }]);
      expect(homes.resolve(named).profileId).toBe(profile.profile_id);
    }
  });

  permissionIt('refuses discovery and named resolution when access to the ambient path is denied', () => {
    const parent = join(root, 'inaccessible');
    const path = join(parent, 'ambient');
    mkdirSync(path, { recursive: true });
    const homes = registry(path);
    chmodSync(parent, 0o000);
    try {
      expectRefusal(() => homes.list(), 'unsupported-store', CODEX_AMBIENT_DEFAULT_LABEL, root);
      expectRefusal(() => homes.resolve(named), 'unsupported-store', profile.label, root);
    } finally {
      chmodSync(parent, 0o700);
    }
  });

  it('binds ambient without an account store and refuses named selections in that host', () => {
    const homes = new CodexHomeRegistry(new CodexHomeResolver(ambientPath), undefined, revisionReader);
    expect(homes.resolve(ambient).label).toBe(CODEX_AMBIENT_DEFAULT_LABEL);
    expectRefusal(() => homes.resolve(named), 'named-unavailable', 'Selected Codex account', root);
  });

  it('refuses to bind a home or supply an epoch without a revision reader', () => {
    const homes = new CodexHomeRegistry(new CodexHomeResolver(ambientPath), store);
    expectRefusal(() => homes.resolve(named), 'unavailable-storage', profile.label, root);
    expectRefusal(() => homes.currentEpoch(profile.route_fingerprint), 'unavailable-storage', 'Selected Codex account', root);
  });

  it('redacts revision-reader failures', () => {
    revisionReader.currentEpoch.mockImplementation(() => { throw new Error(root); });
    expectRefusal(() => registry().resolve(named), 'unavailable-storage', profile.label, root);
  });

  it('checks the reported credential kind against the bound provider', () => {
    const homes = registry();
    const home = homes.resolve(named);
    expect(() => homes.checkKind(home, 'chatgpt')).not.toThrow();
    expectRefusal(() => homes.checkKind(home, 'apiKey'), 'wrong-provider', profile.label, root);
    const apiHome = { ...home, provider: 'codex-api' } as const;
    expect(() => homes.checkKind(apiHome, 'apiKey')).not.toThrow();
    expectRefusal(() => homes.checkKind(apiHome, 'chatgpt'), 'wrong-provider', profile.label, root);
  });

  it('uses the reported kind to choose a provider for an unregistered ambient home', () => {
    const homes = registry();
    const home = homes.resolve(ambient);
    expect(home.registered).toBe(false);
    expect(homes.checkKind(home, 'apiKey')).toBe('codex-api');
    expect(homes.checkKind(home, 'chatgpt')).toBe('openai-codex');

    registration = {
      route_fingerprint: home.routeFingerprint, canonical_path: ambientPath, registered_provider: 'openai-codex',
      label: 'Personal account', label_revision: 1, updated_at: 1,
    };
    const registeredHome = homes.resolve(ambient);
    expect(registeredHome.registered).toBe(true);
    expectRefusal(() => homes.checkKind(registeredHome, 'apiKey'), 'wrong-provider', registration.label, root);
  });
});
