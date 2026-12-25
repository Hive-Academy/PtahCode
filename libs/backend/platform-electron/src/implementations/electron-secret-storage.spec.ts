/**
 * `electron-secret-storage.spec.ts` — runs `runSecretStorageContract` against
 * `ElectronSecretStorage`, with two flavours of the injected `safeStorage`:
 *
 *   1. Encryption available → base64-encoded round-trip (production path on
 *      Windows/macOS and Linux-with-keyring).
 *   2. Encryption unavailable → `PLAIN_MARKER` fallback (Linux without
 *      keyring). We still expect round-trip correctness, just without
 *      on-disk ciphertext.
 *
 * Plus Electron-specific assertions that are outside the contract:
 *   - Values persist across provider restarts (file reload path).
 *   - Plain-marker values survive even when encryption later becomes
 *     available (mirrors the in-impl guard against re-encryption drift).
 */

import 'reflect-metadata';
import { promises as fsPromises } from 'node:fs';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import {
  createMockSecretStorage,
  runSecretStorageContract,
} from '@ptah-extension/platform-core/testing';
import {
  ElectronSecretStorage,
  type SafeStorageApi,
} from './electron-secret-storage';

// `safeStorage` doubles — plain typed fakes, no `as any`.
function createEncryptingSafeStorage(): SafeStorageApi {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    // Reversible but non-identity encoding so we can detect round-trip
    // failures without pulling a real crypto dep into unit tests.
    encryptString: (plain: string) => Buffer.from(plain, 'utf-8'),
    decryptString: (buf: Buffer) => buf.toString('utf-8'),
  };
}

function createPlainSafeStorage(): SafeStorageApi {
  return {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw new Error(
        'encryptString should not be called when encryption is unavailable',
      );
    },
    decryptString: () => {
      throw new Error(
        'decryptString should not be called when encryption is unavailable',
      );
    },
  };
}

const tmpDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-electron-sec-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (!dir) continue;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {
      // degradation-audit: cleanup — a temporary test directory may already have been removed.
    });
  }
});

it('reopens the same encrypted revision and changes it on replacement without decrypting', async () => {
  const dir = await makeTempDir();
  const api = createEncryptingSafeStorage();
  const decrypt = jest.spyOn(api, 'decryptString');
  const store = new ElectronSecretStorage(dir, api);
  await store.store('slot', 'fixture-one');
  const revision = store.getValueRevision('slot');
  expect(revision).toMatch(/^[0-9a-f]{64}$/);
  const reopened = new ElectronSecretStorage(dir, api);
  expect(reopened.getValueRevision('slot')).toBe(revision);
  await reopened.store('slot', 'fixture-two');
  expect(reopened.getValueRevision('slot')).not.toBe(revision);
  const plain = new ElectronSecretStorage(dir, createPlainSafeStorage());
  await plain.store('slot', 'fixture-three');
  const plainRevision = plain.getValueRevision('slot');
  expect(plainRevision).toMatch(/^[0-9a-f]{64}$/);
  const plainReopened = new ElectronSecretStorage(
    dir,
    createPlainSafeStorage(),
  );
  expect(plainReopened.getValueRevision('slot')).toBe(plainRevision);
  expect(plainReopened.getValueProtection('slot')).toBe('plaintext');
  await plainReopened.store('slot', 'fixture-four');
  expect(plainReopened.getValueRevision('slot')).not.toBe(plainRevision);
  expect(decrypt).not.toHaveBeenCalled();
});

runSecretStorageContract(
  'ElectronSecretStorage (encryption available)',
  async () => {
    const storage = await makeTempDir();
    return new ElectronSecretStorage(storage, createEncryptingSafeStorage());
  },
  undefined,
  'protected',
);

runSecretStorageContract(
  'ElectronSecretStorage (plain fallback)',
  async () => {
    const storage = await makeTempDir();
    return new ElectronSecretStorage(storage, createPlainSafeStorage());
  },
  undefined,
  'unavailable',
);

runSecretStorageContract('provider without optional capabilities', () =>
  createMockSecretStorage(),
);

describe('ElectronSecretStorage — Electron-specific behaviour', () => {
  let storage: string;

  beforeEach(async () => {
    storage = await makeTempDir();
  });

  it('reports whether the current adapter can encrypt secrets', () => {
    expect(
      new ElectronSecretStorage(
        storage,
        createEncryptingSafeStorage(),
      ).storageMode(),
    ).toBe('encrypted');
    expect(
      new ElectronSecretStorage(
        storage,
        createPlainSafeStorage(),
      ).storageMode(),
    ).toBe('plaintext');
  });

  it('persists the review bot credential across adapter restarts and removes it durably', async () => {
    const key = 'ptah.review.githubToken';
    const first = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    await first.store(key, 'github-token-value');
    expect(
      await fs.readFile(path.join(storage, 'secrets.json'), 'utf8'),
    ).not.toContain('github-token-value');
    const restarted = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    expect(await restarted.get(key)).toBe('github-token-value');
    await restarted.delete(key);
    expect(
      await new ElectronSecretStorage(
        storage,
        createEncryptingSafeStorage(),
      ).get(key),
    ).toBeUndefined();
  });

  it('encrypts values via safeStorage.encryptString when encryption is available', async () => {
    const safeStorage = createEncryptingSafeStorage();
    const encryptSpy = jest.spyOn(safeStorage, 'encryptString');
    const provider = new ElectronSecretStorage(storage, safeStorage);

    await provider.store('api-token', 'sk-live-123');

    expect(encryptSpy).toHaveBeenCalledWith('sk-live-123');
    expect(await provider.get('api-token')).toBe('sk-live-123');
  });

  it('persists secrets to secrets.json on disk', async () => {
    const provider = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    await provider.store('key', 'value');

    const raw = await fs.readFile(path.join(storage, 'secrets.json'), 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, string>;
    expect(Object.keys(parsed)).toContain('key');
  });

  (process.platform === 'win32' ? it.skip : it)(
    'publishes secrets with owner-only permissions',
    async () => {
      const provider = new ElectronSecretStorage(
        storage,
        createEncryptingSafeStorage(),
      );
      await provider.store('key', 'value');
      const { mode } = await fs.stat(path.join(storage, 'secrets.json'));
      expect(mode & 0o777).toBe(0o600);
    },
  );

  it('secrets survive a provider restart (file reload path)', async () => {
    const first = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    await first.store('persistent', 'hello');

    const second = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    expect(await second.get('persistent')).toBe('hello');
  });

  it('plain-marker values decode regardless of current encryption state', async () => {
    // Store with encryption unavailable — writes `plain:<value>` marker.
    const writer = new ElectronSecretStorage(storage, createPlainSafeStorage());
    await writer.store('legacy', 'marked-value');

    // Reopen with encryption now available — marker path must still work
    // so existing users don't lose credentials when Linux keyring installs.
    const reader = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    expect(await reader.get('legacy')).toBe('marked-value');
    expect(reader.getStorageBackend()).toBe('protected');
    expect(reader.getValueProtection('legacy')).toBe('plaintext');
  });

  it('leaves legacy unmarked values readable with unknown protection', async () => {
    const provider = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    await provider.store('legacy', 'old-value');
    const restarted = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    expect(restarted.getValueProtection('legacy')).toBe('unknown');
    expect(await restarted.get('legacy')).toBe('old-value');
  });

  it('retains protected representation across restart and backend loss', async () => {
    const provider = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    await provider.storeProtected('credential', 'value');
    const restarted = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    expect(await restarted.get('credential')).toBe('value');
    const unavailable = new ElectronSecretStorage(
      storage,
      createPlainSafeStorage(),
    );
    expect(unavailable.getStorageBackend()).toBe('unavailable');
    expect(unavailable.getValueProtection('credential')).toBe('protected');
  });

  describe('Linux backend selection', () => {
    const platform = process.platform;

    beforeEach(() => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
    });

    afterEach(() => {
      Object.defineProperty(process, 'platform', { value: platform });
      jest.restoreAllMocks();
    });

    it.each([
      ['basic_text', 'basic_text'],
      ['unknown', 'unknown'],
      ['unrecognized', 'unknown'],
      [undefined, 'unknown'],
    ])(
      'rejects protected writes with backend %s',
      async (selected, expected) => {
        const safeStorage = createEncryptingSafeStorage();
        safeStorage.getSelectedStorageBackend =
          selected === undefined ? undefined : () => selected;
        const encrypt = jest.spyOn(safeStorage, 'encryptString');
        const provider = new ElectronSecretStorage(storage, safeStorage);
        expect(provider.storageMode()).toBe('encrypted');
        expect(provider.getStorageBackend()).toBe(expected);
        await expect(
          provider.storeProtected('credential', 'value'),
        ).rejects.toThrow();
        expect(encrypt).not.toHaveBeenCalled();
        expect(provider.getValueProtection('credential')).toBe('missing');
        await expect(fs.readdir(storage)).resolves.toEqual([]);
      },
    );

    it('does not trust or write a value with the public v10 key of Chrome', async () => {
      const forged = Buffer.from('v10forged policy').toString('base64');
      const genuine = Buffer.from('v11keyring value').toString('base64');
      await fs.writeFile(
        path.join(storage, 'secrets.json'),
        JSON.stringify({
          forged: `protected:${forged}`,
          genuine: `protected:${genuine}`,
        }),
      );
      const safeStorage = createEncryptingSafeStorage();
      safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
      const provider = new ElectronSecretStorage(storage, safeStorage);
      expect(provider.getValueProtection('forged')).toBe('unknown');
      expect(provider.getValueProtection('genuine')).toBe('protected');

      jest
        .spyOn(safeStorage, 'encryptString')
        .mockReturnValue(Buffer.from('v10no keyring key'));
      await expect(provider.storeProtected('new', 'value')).rejects.toThrow(
        'Protected secret storage is unavailable',
      );
      expect(provider.getValueProtection('new')).toBe('missing');
    });

    it('preserves the prior protected value when the backend changes after preflight', async () => {
      const safeStorage = createEncryptingSafeStorage();
      const provider = new ElectronSecretStorage(storage, safeStorage);
      await provider.storeProtected('credential', 'prior-value');
      const file = path.join(storage, 'secrets.json');
      const before = await fs.readFile(file, 'utf8');
      expect(provider.getStorageBackend()).toBe('protected');
      const changed = jest.fn();
      const sub = provider.onDidChange(changed);
      try {
        const write = provider.storeProtected(
          'credential',
          'replacement-value',
        );
        safeStorage.getSelectedStorageBackend = () => 'basic_text';
        await expect(write).rejects.toThrow();
        expect(changed).not.toHaveBeenCalled();
        expect(await provider.get('credential')).toBe('prior-value');
        expect(await fs.readFile(file, 'utf8')).toBe(before);
      } finally {
        sub.dispose();
      }
    });
  });

  it('delete removes the key from the on-disk file', async () => {
    const provider = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    await provider.store('transient', 'v');
    await provider.delete('transient');

    const raw = await fs.readFile(path.join(storage, 'secrets.json'), 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, string>;
    expect(parsed).not.toHaveProperty('transient');
  });

  it('delete persists across a provider restart (file reload path: delete -> get is undefined)', async () => {
    const first = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    await first.store('persistent-delete', 'secret-val');
    expect(await first.get('persistent-delete')).toBe('secret-val');

    await first.delete('persistent-delete');
    expect(await first.get('persistent-delete')).toBeUndefined();

    const second = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    expect(await second.get('persistent-delete')).toBeUndefined();
  });

  it('delete on a missing key does not throw and does not fire onDidChange', async () => {
    const provider = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    const seen: string[] = [];
    const sub = provider.onDidChange((e) => seen.push(e.key));
    await expect(provider.delete('never-stored')).resolves.not.toThrow();
    sub.dispose();
    expect(seen).not.toContain('never-stored');
  });

  it('get returns undefined when encryption is unavailable and value has no plain marker', async () => {
    // Seed an unmarked (looks-like-ciphertext) value on disk.
    await fs.writeFile(
      path.join(storage, 'secrets.json'),
      JSON.stringify({ legacy: 'ZmFrZS1jaXBoZXJ0ZXh0' }),
      'utf-8',
    );
    const warn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    const provider = new ElectronSecretStorage(
      storage,
      createPlainSafeStorage(),
    );
    expect(await provider.get('legacy')).toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('store recovers when a previous persist rejected (then-error branch)', async () => {
    // Force the first persist to fail by pointing the provider at a path
    // whose parent is a regular file — mkdir({ recursive }) then fails with
    // ENOTDIR. The second store() must still resolve via the .then() error
    // callback that schedules a fresh persist.
    const blocker = path.join(storage, 'blocker');
    await fs.writeFile(blocker, 'not-a-dir', 'utf-8');
    const unreachable = path.join(blocker, 'nested');
    const provider = new ElectronSecretStorage(
      unreachable,
      createEncryptingSafeStorage(),
    );
    await expect(provider.store('k1', 'v1')).rejects.toBeDefined();
    await expect(provider.get('k1')).resolves.toBeUndefined();
    // Now remove the blocker so the next persist can succeed via the error
    // branch — the chain must not be permanently broken.
    await fs.rm(blocker, { force: true });
    await provider.store('k1', 'v1');
    const restarted = new ElectronSecretStorage(
      unreachable,
      createEncryptingSafeStorage(),
    );
    await expect(restarted.get('k1')).resolves.toBe('v1');
    await expect(provider.store('k2', 'v2')).resolves.toBeUndefined();
  });

  it('reports failed temporary file cleanup and preserves the write rejection', async () => {
    const provider = new ElectronSecretStorage(
      storage,
      createEncryptingSafeStorage(),
    );
    const writeError = new Error('rename interrupted');
    const rename = jest
      .spyOn(fsPromises, 'rename')
      .mockRejectedValueOnce(writeError);
    const unlink = jest
      .spyOn(fsPromises, 'unlink')
      .mockRejectedValueOnce(new Error('private cleanup detail'));
    const log = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      await expect(provider.store('key', 'value')).rejects.toBe(writeError);
      await expect(provider.get('key')).resolves.toBeUndefined();
      expect(log.mock.calls).toEqual([
        ['[ElectronSecretStorage] Failed to remove a temporary secrets file'],
      ]);
    } finally {
      log.mockRestore();
      unlink.mockRestore();
      rename.mockRestore();
    }
  });

  it('delete recovers when a previous persist rejected (then-error branch)', async () => {
    const safeStorage = createEncryptingSafeStorage();
    const provider = new ElectronSecretStorage(storage, safeStorage);
    const file = path.join(storage, 'secrets.json');
    const saved = path.join(storage, 'saved.json');
    await provider.store('to-del', 'x');
    await fs.rename(file, saved);
    await fs.mkdir(file);
    await expect(provider.delete('to-del')).rejects.toBeDefined();
    await expect(provider.get('to-del')).resolves.toBe('x');
    await fs.rmdir(file);
    await fs.rename(saved, file);
    await expect(provider.delete('to-del')).resolves.toBeUndefined();
    await expect(
      new ElectronSecretStorage(storage, safeStorage).get('to-del'),
    ).resolves.toBeUndefined();
  });

  it('get on a corrupted (non-base64) encrypted value returns undefined', async () => {
    // Seed an invalid entry on disk, then open the provider and try to read.
    await fs.writeFile(
      path.join(storage, 'secrets.json'),
      JSON.stringify({ broken: 'not-valid-base64-@@@' }),
      'utf-8',
    );
    const decryptingSafeStorage: SafeStorageApi = {
      isEncryptionAvailable: () => true,
      encryptString: (s) => Buffer.from(s, 'utf-8'),
      decryptString: () => {
        throw new Error('decrypt failed');
      },
    };
    const provider = new ElectronSecretStorage(storage, decryptingSafeStorage);
    expect(await provider.get('broken')).toBeUndefined();
  });
});

describe('ElectronSecretStorage — deleteKeysWithPrefix', () => {
  it('removes matching entries by key without decrypting them', async () => {
    const dir = await makeTempDir();
    const writer = new ElectronSecretStorage(
      dir,
      createEncryptingSafeStorage(),
    );
    await writer.store('ptah.auth.provider.legacy.apiKey', 'k1');
    await writer.store('ptah.auth.provider.legacy.config.a', 'c1');
    await writer.store('ptah.auth.provider.other', 'keep');

    const decryptString = jest.fn(() => {
      throw new Error('keyring locked');
    });
    const locked = new ElectronSecretStorage(dir, {
      ...createEncryptingSafeStorage(),
      decryptString,
    });
    expect(
      await locked.deleteKeysWithPrefix('ptah.auth.provider.legacy.'),
    ).toBe(2);
    expect(decryptString).not.toHaveBeenCalled();

    const reader = new ElectronSecretStorage(
      dir,
      createEncryptingSafeStorage(),
    );
    expect(
      await reader.get('ptah.auth.provider.legacy.apiKey'),
    ).toBeUndefined();
    expect(
      await reader.get('ptah.auth.provider.legacy.config.a'),
    ).toBeUndefined();
    expect(await reader.get('ptah.auth.provider.other')).toBe('keep');
  });

  it('writes nothing for no match or an empty prefix', async () => {
    const dir = await makeTempDir();
    const provider = new ElectronSecretStorage(
      dir,
      createEncryptingSafeStorage(),
    );
    await provider.store('ptah.auth.provider.other', 'keep');
    expect(await provider.deleteKeysWithPrefix('ptah.auth.provider.x.')).toBe(
      0,
    );
    expect(await provider.deleteKeysWithPrefix('')).toBe(0);
    expect(await provider.get('ptah.auth.provider.other')).toBe('keep');
  });
});
