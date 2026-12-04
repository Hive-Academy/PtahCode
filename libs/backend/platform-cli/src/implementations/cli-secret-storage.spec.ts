/**
 * `cli-secret-storage.spec.ts` — runs `runSecretStorageContract` against
 * `CliSecretStorage`, plus CLI-specific checks for AES-GCM round-trip
 * persistence, corruption recovery, and restart behaviour.
 *
 * The impl derives its key from the host `os.hostname()`/`os.userInfo()` pair,
 * so specs do not stub the crypto; they just point the storage at a tmpdir so
 * writes never touch the user's real `~/.ptah/secrets.enc`.
 */

import 'reflect-metadata';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runSecretStorageContract } from '@ptah-extension/platform-core/testing';
import { CliSecretStorage } from './cli-secret-storage';

const tmpDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-cli-sec-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  jest.restoreAllMocks();
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (!dir) continue;
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {
      /* swallow */
    });
  }
});

runSecretStorageContract('CliSecretStorage', async () => {
  const storage = await makeTempDir();
  return new CliSecretStorage(storage);
});

describe('CliSecretStorage — CLI-specific behaviour', () => {
  let storage: string;

  beforeEach(async () => {
    storage = await makeTempDir();
  });

  it('persists secrets to an encrypted `secrets.enc` file on disk', async () => {
    const provider = new CliSecretStorage(storage);
    await provider.store('api-token', 'sk-1234');

    const raw = await fs.readFile(path.join(storage, 'secrets.enc'), 'utf-8');
    const parsed = JSON.parse(raw) as Record<string, string>;
    // Must have the four encryption-envelope fields — never the plaintext key.
    expect(parsed).toHaveProperty('salt');
    expect(parsed).toHaveProperty('iv');
    expect(parsed).toHaveProperty('tag');
    expect(parsed).toHaveProperty('data');
    expect(raw).not.toContain('sk-1234');
  });

  it('secrets survive a provider restart (encrypted file reload)', async () => {
    const writer = new CliSecretStorage(storage);
    await writer.store('persistent', 'hello');

    const reader = new CliSecretStorage(storage);
    expect(await reader.get('persistent')).toBe('hello');
  });

  it('delete removes the key from the on-disk file', async () => {
    const provider = new CliSecretStorage(storage);
    await provider.store('transient', 'v');
    await provider.delete('transient');

    // Reopen to force a full decrypt path.
    const reopened = new CliSecretStorage(storage);
    expect(await reopened.get('transient')).toBeUndefined();
  });

  it('delete on a missing key does not throw and does not fire onDidChange', async () => {
    const provider = new CliSecretStorage(storage);
    const seen: string[] = [];
    const sub = provider.onDidChange((e) => seen.push(e.key));
    await expect(provider.delete('never-stored')).resolves.not.toThrow();
    sub.dispose();
    expect(seen).not.toContain('never-stored');
  });

  it('corrupted on-disk payload is ignored — provider starts fresh', async () => {
    // Seed garbage where the encrypted envelope should be.
    await fs.writeFile(
      path.join(storage, 'secrets.enc'),
      'not-json-at-all',
      'utf-8',
    );
    const provider = new CliSecretStorage(storage);
    expect(await provider.get('anything')).toBeUndefined();

    // And the provider should still be usable — write a fresh secret.
    await provider.store('fresh', 'value');
    expect(await provider.get('fresh')).toBe('value');
  });

  it('tamper-detection: flipped ciphertext byte causes decrypt to fail gracefully', async () => {
    // Write a valid secret, then flip a byte of the stored ciphertext and
    // confirm the reopened provider starts empty instead of throwing.
    const writer = new CliSecretStorage(storage);
    await writer.store('canary', 'v');

    const raw = await fs.readFile(path.join(storage, 'secrets.enc'), 'utf-8');
    const parsed = JSON.parse(raw) as { data: string } & Record<string, string>;
    // Flip the first hex char of `data` — guaranteed to invalidate the tag.
    const first = parsed.data[0];
    const flipped = first === '0' ? '1' : '0';
    parsed.data = flipped + parsed.data.slice(1);
    await fs.writeFile(
      path.join(storage, 'secrets.enc'),
      JSON.stringify(parsed),
      'utf-8',
    );

    const reopened = new CliSecretStorage(storage);
    expect(await reopened.get('canary')).toBeUndefined();
    expect(await fs.readFile(path.join(storage, 'secrets.enc'), 'utf-8')).toBe(
      JSON.stringify(parsed),
    );
    await reopened.store('recovered', 'value');
    expect(await new CliSecretStorage(storage).get('recovered')).toBe('value');
  });

  it('uses atomic rename (no leftover .tmp after a successful store)', async () => {
    const provider = new CliSecretStorage(storage);
    await provider.store('atomic', 'yes');
    const entries = await fs.readdir(storage);
    expect(entries).toContain('secrets.enc');
    expect(entries.some((e) => e.endsWith('.tmp'))).toBe(false);
  });

  it('merges simultaneous writes from independent stores', async () => {
    const first = new CliSecretStorage(storage);
    const second = new CliSecretStorage(storage);

    await Promise.all([first.store('first', '1'), second.store('second', '2')]);

    const reopened = new CliSecretStorage(storage);
    expect(await reopened.get('first')).toBe('1');
    expect(await reopened.get('second')).toBe('2');
  });

  it('fails closed while a live holder blocks writes and resumes after the holder dies', async () => {
    const writer = new CliSecretStorage(storage);
    await writer.store('existing', 'keep');

    const script = `
      const { DatabaseSync } = require('node:sqlite');
      const lock = new DatabaseSync(process.argv[1]);
      lock.exec('BEGIN IMMEDIATE');
      process.stdout.write('locked');
      process.stdin.resume();
    `;
    const holder = spawn(process.execPath, [
      '-e',
      script,
      path.join(storage, 'secrets.enc.lock.sqlite'),
    ]);
    const exited = once(holder, 'exit');
    try {
      await Promise.race([
        once(holder.stdout, 'data'),
        exited.then(([code]) => {
          throw new Error(`Lock holder exited before acquiring the lock (${code})`);
        }),
      ]);
      await expect(writer.store('blocked', 'discard')).rejects.toThrow(
        'Timed out waiting for the CLI secrets lock',
      );
      const write = writer.store('waiting', 'done');
      await expect(
        Promise.race([write.then(() => 'written'), setTimeout(100, 'waiting')]),
      ).resolves.toBe('waiting');

      holder.kill('SIGKILL');
      await exited;
      await write;

      const reopened = new CliSecretStorage(storage);
      expect(await reopened.get('existing')).toBe('keep');
      expect(await reopened.get('blocked')).toBeUndefined();
      expect(await reopened.get('waiting')).toBe('done');
    } finally {
      if (holder.exitCode === null && holder.signalCode === null) {
        holder.kill('SIGKILL');
      }
      await exited;
    }
  }, 15_000);

  it('retries an extended SQLITE_BUSY result while opening the lock', async () => {
    const getBuiltinModule = process.getBuiltinModule;
    const { DatabaseSync } = getBuiltinModule('node:sqlite');
    const open = jest.fn(
      (file: string, options: { timeout: number }) =>
        new DatabaseSync(file, options),
    );
    open.mockImplementationOnce(() => {
      throw Object.assign(new Error('database is busy during recovery'), {
        errcode: 261,
      });
    });
    jest
      .spyOn(process, 'getBuiltinModule')
      .mockImplementation((id) =>
        id === 'node:sqlite' ? { DatabaseSync: open } : getBuiltinModule(id),
      );

    const writer = new CliSecretStorage(storage);
    await writer.store('retried', 'value');

    expect(open).toHaveBeenCalledTimes(2);
    expect(await new CliSecretStorage(storage).get('retried')).toBe('value');
  });

  it('keeps reads available without SQLite and rejects writes before loading an incompatible addon', async () => {
    const writer = new CliSecretStorage(storage);
    await writer.store('existing', 'value');
    const getBuiltinModule = process.getBuiltinModule;
    jest
      .spyOn(process, 'getBuiltinModule')
      .mockImplementation((id) =>
        id === 'node:sqlite' ? undefined : getBuiltinModule(id),
      );
    const napi = process.versions.napi;
    Object.defineProperty(process.versions, 'napi', { value: '9' });
    try {
      const reopened = new CliSecretStorage(storage);
      await expect(reopened.get('existing')).resolves.toBe('value');
      await expect(reopened.store('blocked', 'value')).rejects.toThrow(
        'Node-API 10',
      );
      await expect(reopened.get('blocked')).resolves.toBeUndefined();
    } finally {
      Object.defineProperty(process.versions, 'napi', { value: napi });
    }
  });

  it('deletes a key created after the deleting store was opened', async () => {
    const deleter = new CliSecretStorage(storage);
    const writer = new CliSecretStorage(storage);
    await writer.store('later', 'value');

    const seen: string[] = [];
    const sub = deleter.onDidChange(({ key }) => seen.push(key));
    await deleter.delete('later');
    sub.dispose();

    expect(await new CliSecretStorage(storage).get('later')).toBeUndefined();
    expect(seen).toEqual(['later']);
  });

  it('keeps the last committed snapshot when rename fails and allows another write', async () => {
    const writer = new CliSecretStorage(storage);
    await writer.store('keep', 'original');
    const seen: string[] = [];
    const sub = writer.onDidChange(({ key }) => seen.push(key));
    const failure = new Error('rename failed');
    jest.spyOn(fs, 'rename').mockRejectedValueOnce(failure);

    await expect(writer.store('failed', 'value')).rejects.toBe(failure);
    expect(await writer.get('failed')).toBeUndefined();
    expect((await fs.readdir(storage)).sort()).toEqual([
      'secrets.enc',
      'secrets.enc.lock.sqlite',
    ]);

    const other = new CliSecretStorage(storage);
    await other.store('other', 'value');
    await writer.store('retry', 'success');
    sub.dispose();

    const reopened = new CliSecretStorage(storage);
    expect(await reopened.get('keep')).toBe('original');
    expect(await reopened.get('failed')).toBeUndefined();
    expect(await reopened.get('other')).toBe('value');
    expect(await reopened.get('retry')).toBe('success');
    expect(seen).toEqual(['retry']);
  });

  (process.platform === 'win32' ? it.skip : it)(
    'creates private files and preserves an existing file mode during replacement',
    async () => {
      const writer = new CliSecretStorage(storage);
      const file = path.join(storage, 'secrets.enc');
      await writer.store('first', 'value');
      expect((await fs.stat(file)).mode & 0o077).toBe(0);

      await fs.chmod(file, 0o640);
      await writer.store('second', 'value');
      expect((await fs.stat(file)).mode & 0o777).toBe(0o640);
    },
  );

  (process.platform === 'win32' ? it.skip : it)(
    'replaces a symlink with a private file without modifying its target',
    async () => {
      const writer = new CliSecretStorage(storage);
      const file = path.join(storage, 'secrets.enc');
      const target = path.join(storage, 'prior.enc');
      await writer.store('first', 'value');
      await fs.rename(file, target);
      await fs.chmod(target, 0o644);
      const original = await fs.readFile(target);
      await fs.symlink(target, file);

      await writer.store('second', 'value');

      const replacement = await fs.lstat(file);
      expect(replacement.isFile()).toBe(true);
      expect(replacement.mode & 0o077).toBe(0);
      expect(await fs.readFile(target)).toEqual(original);
      expect(await new CliSecretStorage(storage).get('first')).toBe('value');
    },
  );
});

describe('CliSecretStorage — deleteKeysWithPrefix', () => {
  it('removes only matching entries and persists the result', async () => {
    const dir = await makeTempDir();
    const writer = new CliSecretStorage(dir);
    await writer.store('ptah.auth.provider.legacy.apiKey', 'k1');
    await writer.store('ptah.auth.provider.legacy.config.a', 'c1');
    await writer.store('ptah.auth.provider.other', 'keep');

    expect(
      await writer.deleteKeysWithPrefix('ptah.auth.provider.legacy.'),
    ).toBe(2);
    const reader = new CliSecretStorage(dir);
    expect(
      await reader.get('ptah.auth.provider.legacy.apiKey'),
    ).toBeUndefined();
    expect(
      await reader.get('ptah.auth.provider.legacy.config.a'),
    ).toBeUndefined();
    expect(await reader.get('ptah.auth.provider.other')).toBe('keep');
  });

  it('removes nothing for no match or an empty prefix', async () => {
    const dir = await makeTempDir();
    const provider = new CliSecretStorage(dir);
    await provider.store('ptah.auth.provider.other', 'keep');
    expect(await provider.deleteKeysWithPrefix('ptah.auth.provider.x.')).toBe(
      0,
    );
    expect(await provider.deleteKeysWithPrefix('')).toBe(0);
    expect(await provider.get('ptah.auth.provider.other')).toBe('keep');
  });

  it('deletes newer prefix matches during an unrelated write without resurrecting keys', async () => {
    const dir = await makeTempDir();
    const writer = new CliSecretStorage(dir);
    await writer.store('legacy.old', 'old');
    const deleter = new CliSecretStorage(dir);
    await writer.store('legacy.new', 'new');
    const seen: string[] = [];
    const sub = deleter.onDidChange(({ key }) => seen.push(key));

    const [removed] = await Promise.all([
      deleter.deleteKeysWithPrefix('legacy.'),
      writer.store('unrelated', 'keep'),
    ]);
    sub.dispose();

    const reopened = new CliSecretStorage(dir);
    expect(removed).toBe(2);
    expect(seen).toEqual(['legacy.old', 'legacy.new']);
    expect(await reopened.get('legacy.old')).toBeUndefined();
    expect(await reopened.get('legacy.new')).toBeUndefined();
    expect(await reopened.get('unrelated')).toBe('keep');
  });
});
