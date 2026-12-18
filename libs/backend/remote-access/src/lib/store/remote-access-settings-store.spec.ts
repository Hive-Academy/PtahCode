import { mkdtemp, writeFile, rm, chmod, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicWrite } from '../atomic-file';
import { RemoteAccessSettingsStore } from './remote-access-settings-store';
const empty = { health: 'ok', liveRecordCount: () => 0 } as const;
const live = { health: 'ok', liveRecordCount: () => 1 } as const;
const marker = { reason: 'manual', since: 10 } as const;
let dir: string, store: RemoteAccessSettingsStore;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ptah-settings-'));
  store = new RemoteAccessSettingsStore(dir);
  expect(await store.load()).toBe('missing');
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});
it('classifies missing settings, lost history and unreadable devices', async () => {
  expect(store.current.enabled).toBe(false);
  expect(store.classify(empty)).toBe('new-profile');
  expect(store.classify(live)).toBe('trust-metadata-lost');
  await store.update({ enabled: true });
  expect(store.classify(empty)).toBe('normal');
  expect(store.classify(live)).toBe('trust-metadata-lost');
  expect(store.classify({ ...live, health: 'unreadable' })).toBe('blocked');
});
it('serializes patches and preserves withdrawal, marker and history across removal and restart', async () => {
  const target = 'http://127.0.0.1:47811';
  const ownership = {
    target,
    dnsName: 'node.ts.net',
    path: '/',
    cliPath: '/cli',
    tailnetPort: 47812,
    addArgv: ['serve', '--bg', '--https=47812', target],
    state: 'applied',
    generation: 1,
    updatedAt: 10,
  } as const;
  const patch = {
    pendingSignOut: marker,
    manualOrigin: {
      canonical: 'https://node.ts.net',
      exclusiveConfirmedAt: null,
    },
    manualWithdrawal: { at: 20, reason: 'foreign-handler' },
    lastVerifiedAuthority: {
      authority: 'node.ts.net:47812',
      mode: 'managed',
      verifiedAt: 10,
    },
    hostObservation: {
      result: 'rewritten',
      at: 30,
      tailscaleVersion: '1',
      appVersion: '2',
    },
  } as const;
  await Promise.all([store.update({ ownership }), store.update(patch)]);
  expect(await store.load()).toBe('ok');
  expect(store.current.ownership).toEqual(ownership);
  await store.update({ ownership: null });
  const restart = new RemoteAccessSettingsStore(dir);
  expect(await restart.load()).toBe('ok');
  expect(restart.current).toMatchObject(patch);
  expect(restart.classify(live)).toBe('normal');
});
it.each(['before-rename', 'after-rename'] as const)(
  'reports failed marker clear %s',
  async (stage) => {
    await store.update({ pendingSignOut: marker });
    const next = new RemoteAccessSettingsStore(dir, async (path, data) => {
      if (stage === 'after-rename') await atomicWrite(path, data);
      return { ok: false, stage };
    });
    await next.load();
    await expect(next.update({ pendingSignOut: null })).rejects.toThrow(stage);
    expect(next.current.pendingSignOut).toEqual(marker);
  },
);
it('blocks implicit overwrite after an invalid or insecure file', async () => {
  await store.update({ enabled: true });
  if (process.platform !== 'win32') {
    await chmod(store.path, 0o644);
    expect(await store.load()).toBe('unreadable');
    await chmod(store.path, 0o600);
  }
  for (const raw of ['{', '{}']) {
    await writeFile(store.path, raw);
    expect(await store.load()).toBe('unreadable');
    expect(store.classify(empty)).toBe('settings-unreadable');
    expect(store.classify(live)).toBe('trust-metadata-lost');
    expect(store.current.enabled).toBe(false);
    await expect(store.update({ enabled: true })).rejects.toThrow();
  }
  await store.update({ enabled: true }, { replaceUnreadable: true });
  expect(await store.load()).toBe('ok');
  await rm(store.path);
  await mkdir(store.path);
  expect(await store.load()).toBe('unreadable');
});
