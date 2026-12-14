import 'reflect-metadata';
import { readdirSync, existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, type SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import {
  CODEX_AMBIENT_DEFAULT_LABEL, PROVIDER_ACCOUNT_DUPLICATE_ROUTE_SUMMARY, PROVIDER_ACCOUNT_PROVIDERS,
} from '@ptah-extension/shared';
import { CodexHomeRegistry } from '../providers/codex/codex-home-registry';
import { CodexHomeResolver } from '../providers/codex/codex-home-resolver';
import { ClaudeRouteCertifier } from './claude-route-certifier';
import { resolveProviderAccountRoute } from './provider-account-route';
import { ProviderAccountService } from './provider-account.service';
import { ProviderAccountStore } from './provider-account.store';

const Database = require('better-sqlite3') as new (path: string) => SqliteDatabase;
const schema = [58, 59, 60, 61, 62, 97].map(version => {
  const migration = MIGRATIONS.find(entry => entry.version === version);
  if (!migration?.sql) throw new Error('Provider account migration is missing');
  return migration.sql;
}).join('\n');

describe('ProviderAccountService', () => {
  let root: string;
  let dbPath: string;
  let db: SqliteDatabase;
  let store: ProviderAccountStore;
  let service: ProviderAccountService;
  const certifier = Object.create(ClaudeRouteCertifier.prototype) as ClaudeRouteCertifier;
  const fingerprint = 'a'.repeat(64);

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'ptah-account-service-')));
    dbPath = join(root, 'isolated.sqlite');
    db = new Database(dbPath);
    db.exec(schema);
    db.pragma('foreign_keys = ON');
    store = new ProviderAccountStore({ db });
    service = new ProviderAccountService(store, { db, dbPath }, certifier);
  });

  afterEach(() => {
    service.dispose();
    db.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('preserves the exact Claude directory layout for a legacy add', () => {
    const profile = service.add('Claude work', 'claude-add-request');
    const expected = join(root, 'provider-accounts', 'claude', profile.profileId);
    expect(profile.provider).toBe('claude');
    expect(store.get(profile.profileId).canonical_route).toBe(expected);
    expect(statSync(expected).isDirectory()).toBe(true);
  });

  it('uses Codex provider IDs as ordinary Claude labels', () => {
    const requestId = 'claude-provider-label-request';
    const first = service.add('openai-codex', requestId);
    const second = service.add('codex-api');
    expect(first).toMatchObject({ provider: 'claude', label: 'openai-codex' });
    expect(second).toMatchObject({ provider: 'claude', label: 'codex-api' });
    expect(service.add('openai-codex', requestId)).toEqual(first);
    for (const profile of [first, second]) {
      const home = join(root, 'provider-accounts', 'claude', profile.profileId);
      expect(store.get(profile.profileId).canonical_route).toBe(home);
      expect(statSync(home).isDirectory()).toBe(true);
    }
  });

  describe('legacy Claude dispatch', () => {
    const profileId = 'openai-codex';

    beforeEach(() => {
      store.add('claude', profileId, 'Original', join(root, 'claude-fixture'));
    });

    it('renames a Claude profile whose ID and new label match provider IDs', () => {
      expect(service.rename(profileId, 0, 'codex-api'))
        .toMatchObject({ profileId, provider: 'claude', label: 'codex-api' });
    });

    it('removes a Claude profile whose ID matches a provider ID', () => {
      service.remove(profileId, 0);
      expect(store.find(profileId)?.removed_at).toEqual(expect.any(Number));
    });

    it('reads the Claude selection when the workspace key matches a provider ID', () => {
      store.select(profileId, 'main', profileId, -1, 0);
      expect(service.selection(profileId, 'main')).toEqual({ profileId, revision: 0 });
      expect(service.selection(profileId, 'openai-codex', 'main')).toEqual({ profileId: null, revision: -1 });
    });

    it('selects a Claude profile whose ID matches a provider ID', () => {
      expect(service.select(root, 'main', profileId, -1, 0)).toEqual({ profileId, revision: 0 });
      expect(store.selection(root, 'main')).toEqual({ profileId, revision: 0 });
      expect(service.select(root, 'openai-codex', 'main', null, -1)).toEqual({ profileId: null, revision: 0 });
      expect(store.selection(root, 'main')).toEqual({ profileId, revision: 0 });
    });

    it('marks a default for a Claude profile whose ID matches a provider ID', () => {
      const selection = { profileId, revision: 0 };
      expect(service.setDefault(root, profileId, { main: -1, lane: -1 }, 0))
        .toEqual({ main: selection, lane: selection });
      expect(store.selection(root, 'main')).toEqual(selection);
      expect(store.selection(root, 'openai-codex', 'main')).toEqual({ profileId: null, revision: -1 });
    });
  });

  it.each(['openai-codex', 'codex-api'] as const)('creates a private home under %s', provider => {
    const profile = service.addCodexAccount(provider, 'Work');
    const parent = join(root, 'provider-accounts', provider);
    const home = join(parent, profile.profileId);
    expect(profile.provider).toBe(provider);
    expect(store.get(profile.profileId, provider).canonical_route).toBe(home);
    for (const directory of [join(root, 'provider-accounts'), parent, home]) {
      const stat = statSync(directory);
      expect(stat.isDirectory()).toBe(true);
      if (process.platform !== 'win32') expect(stat.mode & 0o777).toBe(0o700);
    }
  });

  it('anchors creation when the provider parent is swapped immediately before mkdir', () => {
    if (process.platform !== 'linux') return;
    const parent = join(root, 'provider-accounts', 'openai-codex');
    const outside = join(root, 'outside');
    mkdirSync(outside);
    const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
    const create = fs.mkdirSync;
    const spy = jest.spyOn(fs, 'mkdirSync').mockImplementation((directory, options) => {
      if (existsSync(parent)) {
        renameSync(parent, join(root, 'moved'));
        symlinkSync(outside, parent, 'dir');
      }
      return create(directory, options);
    });
    try {
      expect(() => service.addCodexAccount('openai-codex', 'Work')).toThrow();
      expect(readdirSync(outside)).toEqual([]);
      expect(readdirSync(join(root, 'moved'))).toEqual([]);
      expect(service.list('openai-codex')).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  it('refuses a symlink or non-directory as an owned parent', () => {
    const parent = join(root, 'provider-accounts');
    const target = join(root, 'elsewhere');
    mkdirSync(target);
    symlinkSync(target, parent, 'junction');
    expect(() => service.addCodexAccount('openai-codex', 'Work')).toThrow(expect.objectContaining({ code: 'unsupported-store' }));
    rmSync(parent);

    mkdirSync(parent);
    writeFileSync(join(parent, 'codex-api'), '');
    expect(() => service.addCodexAccount('codex-api', 'Work')).toThrow(expect.objectContaining({ code: 'unsupported-store' }));
    expect(service.list('openai-codex')).toEqual([]);
    expect(service.list('codex-api')).toEqual([]);
  });

  it('replays a request for the original provider and rejects changed labels, providers, and removed profiles', () => {
    const requestId = 'codex-add-request';
    const profile = service.addCodexAccount('openai-codex', 'Work', requestId);
    const restarted = new ProviderAccountService(new ProviderAccountStore({ db }), { db, dbPath }, certifier);
    const conflict = expect.objectContaining({ code: 'conflict' });
    try {
      expect(restarted.addCodexAccount('openai-codex', 'Work', requestId)).toEqual(profile);
      expect(() => restarted.addCodexAccount('openai-codex', 'Changed', requestId)).toThrow(conflict);
      expect(() => restarted.addCodexAccount('codex-api', 'Work', requestId)).toThrow(conflict);
      expect(() => restarted.add('Work', requestId)).toThrow(conflict);
      expect(restarted.list('openai-codex')).toEqual([profile]);
      expect(restarted.list('codex-api')).toEqual([]);
      expect(restarted.list()).toEqual([]);
      restarted.remove('openai-codex', profile.profileId, profile.revision);
      expect(() => restarted.addCodexAccount('openai-codex', 'Work', requestId)).toThrow(conflict);
    } finally {
      restarted.dispose();
    }
  });

  it('preserves the store alias refusal and never adopts an existing leaf', () => {
    const requestId = 'ambient-alias-request';
    const controlRoot = join(root, 'control');
    mkdirSync(controlRoot);
    const controlPath = join(controlRoot, 'isolated.sqlite');
    const controlDb = new Database(controlPath);
    const control = new ProviderAccountService(new ProviderAccountStore({ db: controlDb }),
      { db: controlDb, dbPath: controlPath }, certifier);
    let profileId: string;
    try {
      controlDb.exec(schema);
      profileId = control.addCodexAccount('openai-codex', 'Work', requestId).profileId;
    } finally {
      control.dispose();
      controlDb.close();
    }

    const home = join(root, 'provider-accounts', 'openai-codex', profileId);
    const duplicate = expect.objectContaining({ code: 'conflict', message: PROVIDER_ACCOUNT_DUPLICATE_ROUTE_SUMMARY });
    mkdirSync(home, { recursive: true });
    const route = resolveProviderAccountRoute(home);
    const ambient = service.registerAmbient(route.fingerprint, route.canonicalPath, 'codex-api');
    const movedHome = join(root, 'previous-ambient-home');
    renameSync(home, movedHome);
    expect(() => service.addCodexAccount('openai-codex', 'Work', requestId)).toThrow(duplicate);
    expect(existsSync(home)).toBe(false);
    expect(store.find(profileId, 'openai-codex')).toBeUndefined();

    renameSync(movedHome, home);
    expect(() => service.addCodexAccount('openai-codex', 'Work', requestId)).toThrow(duplicate);
    expect(statSync(home).isDirectory()).toBe(true);
    expect(store.getAmbientRoute(route.fingerprint)).toEqual(ambient);
  });

  it.each(PROVIDER_ACCOUNT_PROVIDERS)('rejects empty and whitespace-only labels for %s', provider => {
    function add(label: string) {
      return provider === 'claude' ? service.add(label) : service.addCodexAccount(provider, label);
    }
    const conflict = expect.objectContaining({ code: 'conflict' });
    for (const label of ['', ' \t ']) expect(() => add(label)).toThrow(conflict);
    const profile = add('Original');
    for (const label of ['', ' \t ']) {
      expect(() => service.rename(provider, profile.profileId, profile.revision, label)).toThrow(conflict);
    }
    expect(service.list(provider)).toEqual([profile]);
  });

  it('lists and mutates named accounts only within the selected provider', () => {
    const claude = service.add('Work');
    const codex = service.addCodexAccount('openai-codex', 'Work');
    const api = service.addCodexAccount('codex-api', 'Work');
    expect(service.list()).toEqual([claude]);
    expect(service.list('openai-codex')).toEqual([codex]);
    expect(service.list('codex-api')).toEqual([api]);
    expect(() => service.rename('codex-api', codex.profileId, codex.revision, 'Changed'))
      .toThrow(expect.objectContaining({ code: 'missing-profile' }));
    expect(() => service.remove('openai-codex', api.profileId, api.revision))
      .toThrow(expect.objectContaining({ code: 'missing-profile' }));
    const renamed = service.rename('openai-codex', codex.profileId, codex.revision, 'Changed');
    expect(service.list('openai-codex')).toEqual([renamed]);
    service.remove('openai-codex', renamed.profileId, renamed.revision);
    expect(service.list('openai-codex')).toEqual([]);
    expect(service.list('codex-api')).toEqual([api]);
  });

  it('keeps last picks and marked defaults separate in both directions', () => {
    const provider = 'openai-codex';
    const marked = service.addCodexAccount(provider, 'Default');
    const picked = service.addCodexAccount(provider, 'Last used');
    const absent = { profileId: null, revision: -1 };
    const selection = { profileId: marked.profileId, revision: 0 };

    service.rememberPick(root, provider, 'main', picked.profileId);
    expect(service.selection(root, provider, 'main')).toEqual(absent);
    expect(service.readLastPick(root, provider, 'lane')).toBeNull();

    expect(service.setDefault(root, provider, marked.profileId, { main: -1, lane: -1 }, marked.revision))
      .toEqual({ main: selection, lane: selection });
    expect(service.readLastPick(root, provider, 'main')).toBe(picked.profileId);
    expect(service.readLastPick(root, provider, 'lane')).toBeNull();
    expect(service.selection(root, 'main')).toEqual(absent);
    expect(service.selection(root, 'codex-api', 'main')).toEqual(absent);
    expect(() => service.setDefault(root, provider, null, { main: 0, lane: -1 }))
      .toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(service.selection(root, provider, 'main')).toEqual(selection);

    service.rememberPick(root, provider, 'main', null);
    expect(service.readLastPick(root, provider, 'main')).toBeNull();
    expect(service.selection(root, provider, 'main')).toEqual(selection);
    expect(service.select(root, provider, 'lane', picked.profileId, 0, picked.revision))
      .toEqual({ profileId: picked.profileId, revision: 1 });
    expect(service.readLastPick(root, provider, 'lane')).toBeNull();
  });

  it('ignores a last pick naming a removed profile or a profile belonging to another provider', () => {
    const removed = service.addCodexAccount('openai-codex', 'Temporary');
    const foreign = service.addCodexAccount('codex-api', 'API work');
    service.remove('openai-codex', removed.profileId, removed.revision);
    // Old UI state may still name an instance that the current picker cannot show.
    const insert = db.prepare(`INSERT INTO provider_account_last_picks
      (workspace_root, provider, scope, account_ref, updated_at) VALUES (?, ?, ?, ?, ?)`);
    insert.run(root, 'openai-codex', 'main', removed.profileId, 0);
    insert.run(root, 'openai-codex', 'lane', foreign.profileId, 0);
    expect(service.readLastPick(root, 'openai-codex', 'main')).toBeNull();
    expect(service.readLastPick(root, 'openai-codex', 'lane')).toBeNull();
  });

  it('matches registry visibility for the ambient last pick before and after registration', () => {
    const home = join(root, 'ambient-home');
    mkdirSync(home);
    const registry = new CodexHomeRegistry(new CodexHomeResolver(home), store, { currentEpoch: () => 0 });
    const { routeFingerprint, canonicalPath } = registry.resolve({ kind: 'ambient' });
    service.rememberPick(root, 'openai-codex', 'main', 'ambient');
    service.rememberPick(root, 'codex-api', 'main', 'ambient');
    expect(registry.list('openai-codex')).toMatchObject([{ profileId: null, registered: false }]);
    expect(service.readLastPick(root, 'openai-codex', 'main', routeFingerprint)).toBe('ambient');
    expect(registry.list('codex-api')).toEqual([]);
    expect(service.readLastPick(root, 'codex-api', 'main', routeFingerprint)).toBeNull();
    // Without the current fingerprint the caller cannot prove the ambient instance shows.
    expect(service.readLastPick(root, 'openai-codex', 'main')).toBeNull();
    service.registerAmbient(routeFingerprint, canonicalPath, 'openai-codex');
    expect(service.readLastPick(root, 'openai-codex', 'main', routeFingerprint)).toBe('ambient');
    store.updateAmbientRegisteredProvider(routeFingerprint, 'codex-api');
    expect(registry.list('openai-codex')).toEqual([]);
    expect(service.readLastPick(root, 'openai-codex', 'main', routeFingerprint)).toBeNull();
    expect(registry.list('codex-api')).toMatchObject([{ profileId: null, registered: true }]);
    expect(service.readLastPick(root, 'codex-api', 'main', routeFingerprint)).toBe('ambient');
  });

  it('ignores an ambient pick that matches only a stale ambient row', () => {
    const oldHome = join(root, 'old-ambient-home');
    const home = join(root, 'ambient-home');
    mkdirSync(oldHome);
    mkdirSync(home);
    const stale = resolveProviderAccountRoute(oldHome);
    const current = resolveProviderAccountRoute(home);
    service.registerAmbient(stale.fingerprint, stale.canonicalPath, 'codex-api');
    service.registerAmbient(current.fingerprint, current.canonicalPath, 'openai-codex');
    service.rememberPick(root, 'codex-api', 'main', 'ambient');
    expect(service.readLastPick(root, 'codex-api', 'main', current.fingerprint)).toBeNull();
  });

  it('keeps a Claude ambient last pick, because the Claude ambient instance always shows', () => {
    service.rememberPick(root, 'claude', 'main', 'ambient');
    expect(service.readLastPick(root, 'claude', 'main')).toBe('ambient');
  });

  it('refuses to register an ambient route with a relative or NUL path', () => {
    expect(() => service.registerAmbient(fingerprint, 'relative/home', 'openai-codex'))
      .toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(() => service.registerAmbient(fingerprint, `${join(root, 'home')}\0x`, 'openai-codex'))
      .toThrow(expect.objectContaining({ code: 'conflict' }));
  });

  it.each(['', 'invalid', 'A'.repeat(64)])('ignores a malformed ambient last-pick fingerprint %j', malformed => {
    service.rememberPick(root, 'openai-codex', 'main', 'ambient');
    expect(service.readLastPick(root, 'openai-codex', 'main', malformed)).toBeNull();
  });

  it('refuses to register an ambient path with the fingerprint of a different directory', () => {
    const first = join(root, 'first');
    const second = join(root, 'second');
    mkdirSync(first);
    mkdirSync(second);
    const route = resolveProviderAccountRoute(first);
    expect(() => service.registerAmbient(route.fingerprint, second, 'openai-codex'))
      .toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(store.getAmbientRoute(route.fingerprint)).toBeUndefined();
  });

  it('refuses to register a noncanonical path with the correct ambient fingerprint', () => {
    const home = join(root, 'ambient-home');
    mkdirSync(home);
    const route = resolveProviderAccountRoute(home);
    expect(() => service.registerAmbient(route.fingerprint, `${route.canonicalPath}/.`, 'openai-codex'))
      .toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(store.getAmbientRoute(route.fingerprint)).toBeUndefined();
  });

  it('registers an ambient label, renames it by revision, and refuses removal', () => {
    const home = join(root, 'ambient-home');
    mkdirSync(home);
    const { fingerprint, canonicalPath } = resolveProviderAccountRoute(home);
    const route = service.registerAmbient(fingerprint, canonicalPath, 'openai-codex');
    expect(route).toMatchObject({ label: CODEX_AMBIENT_DEFAULT_LABEL, label_revision: 0 });
    const renamed = service.renameAmbient(fingerprint, 0, 'Personal Codex');
    expect(renamed).toMatchObject({ label: 'Personal Codex', label_revision: 1 });
    expect(() => service.renameAmbient(fingerprint, 0, 'Stale'))
      .toThrow(expect.objectContaining({ code: 'stale-revision' }));
    for (const label of ['', '  ']) {
      expect(() => service.renameAmbient(fingerprint, 0, label)).toThrow(expect.objectContaining({ code: 'conflict' }));
    }
    expect(() => service.remove('openai-codex', 'ambient', 1)).toThrow(expect.objectContaining({ code: 'conflict' }));
    expect(store.getAmbientRoute(fingerprint)).toEqual(renamed);
  });
});
