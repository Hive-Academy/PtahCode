/**
 * ElectronSecretStorage — ISecretStorage implementation using Electron safeStorage API.
 *
 * Stores encrypted secrets in a JSON file. Each value is encrypted with
 * Electron's safeStorage (DPAPI on Windows, Keychain on macOS, libsecret on Linux).
 *
 * IMPORTANT: safeStorage is only available after app.whenReady().
 * The registration function must ensure this precondition.
 *
 * Fallback: When encryption is unavailable (Linux without keyring), stores raw
 * values with a console warning. This allows the app to function in degraded mode.
 *
 * The safeStorage API is injected via constructor to avoid top-level 'electron' imports,
 * keeping the library testable without the Electron runtime.
 */

import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { createHash, randomUUID } from 'node:crypto';
import type { ISecretStorage } from '@ptah-extension/platform-core';
import type { IEvent, SecretChangeEvent } from '@ptah-extension/platform-core';
import { createEvent } from '@ptah-extension/platform-core';

/**
 * Plain-text fallback marker. Prepended to values stored when safeStorage
 * encryption is not available (e.g. Linux without a keyring). Distinguishes
 * raw strings from base64-encoded encrypted buffers on read.
 */
const PLAIN_MARKER = 'plain:';
const PROTECTED_MARKER = 'protected:';

/**
 * Chrome marks Linux values that it encrypted with its public, fixed key with
 * `v10`. Anyone can make such a value, and `decryptString` accepts it also
 * when a keyring is in use. Values with a keyring key start with `v11`.
 */
function usesPublicLinuxKey(encrypted: Buffer): boolean {
  return (
    process.platform === 'linux' &&
    encrypted.subarray(0, 3).toString('latin1') === 'v10'
  );
}

/** Minimal safeStorage interface — matches Electron's safeStorage module */
export interface SafeStorageApi {
  isEncryptionAvailable(): boolean;
  getSelectedStorageBackend?(): string;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export class ElectronSecretStorage implements ISecretStorage {
  storageMode(): 'encrypted' | 'plaintext' {
    return this.safeStorage.isEncryptionAvailable() ? 'encrypted' : 'plaintext';
  }

  getStorageBackend(): ReturnType<
    NonNullable<ISecretStorage['getStorageBackend']>
  > {
    try {
      if (!this.safeStorage.isEncryptionAvailable()) return 'unavailable';
      if (process.platform === 'darwin' || process.platform === 'win32') {
        return 'protected';
      }
      if (process.platform !== 'linux') return 'unknown';
      switch (this.safeStorage.getSelectedStorageBackend?.()) {
        case 'basic_text':
          return 'basic_text';
        case 'gnome_libsecret':
        case 'kwallet':
        case 'kwallet5':
        case 'kwallet6':
          return 'protected';
        default:
          return 'unknown';
      }
    } catch {
      // degradation-audit: reported — The typed unknown backend blocks protected writes and strict credential use.
      return 'unknown';
    }
  }

  getValueRevision(key: string): string | undefined {
    if (!Object.hasOwn(this.secrets, key)) return undefined;
    const stored = this.secrets[key];
    if (!stored || typeof stored !== 'string') return undefined;
    // A revision tracks replacement, not storage protection. Include the marker
    // so a protection-mode change also requires renewed consent.
    return createHash('sha256').update(stored).digest('hex');
  }

  getValueProtection(
    key: string,
  ): ReturnType<NonNullable<ISecretStorage['getValueProtection']>> {
    if (!Object.hasOwn(this.secrets, key)) return 'missing';
    const stored = this.secrets[key];
    if (typeof stored !== 'string') return 'unknown';
    if (stored.startsWith(PLAIN_MARKER)) return 'plaintext';
    if (stored.startsWith(PROTECTED_MARKER)) {
      const encoded = stored.slice(PROTECTED_MARKER.length);
      return usesPublicLinuxKey(Buffer.from(encoded, 'base64'))
        ? 'unknown'
        : 'protected';
    }
    return 'unknown';
  }

  public readonly onDidChange: IEvent<SecretChangeEvent>;
  private readonly fireChange: (data: SecretChangeEvent) => void;
  private secrets: Record<string, string> = {};
  private readonly filePath: string;
  private writePromise: Promise<void> = Promise.resolve();

  constructor(
    storageDirPath: string,
    private readonly safeStorage: SafeStorageApi,
  ) {
    this.filePath = path.join(storageDirPath, 'secrets.json');
    const [event, fire] = createEvent<SecretChangeEvent>();
    this.onDidChange = event;
    this.fireChange = fire;
    this.loadSync();
  }

  async get(key: string): Promise<string | undefined> {
    if (!Object.hasOwn(this.secrets, key)) return undefined;
    const stored = this.secrets[key];
    if (typeof stored !== 'string') return undefined;
    if (stored.startsWith(PLAIN_MARKER)) {
      return stored.slice(PLAIN_MARKER.length);
    }
    if (stored === '') {
      return '';
    }

    if (!this.safeStorage.isEncryptionAvailable()) {
      console.warn(
        '[ElectronSecretStorage] Encryption not available and stored value has no plain marker; cannot decrypt',
      );
      return undefined;
    }

    try {
      const encoded = stored.startsWith(PROTECTED_MARKER)
        ? stored.slice(PROTECTED_MARKER.length)
        : stored;
      const buffer = Buffer.from(encoded, 'base64');
      return this.safeStorage.decryptString(buffer);
    } catch {
      // degradation-audit: reported — log decryption failure and expose the secret as unavailable.
      console.error('[ElectronSecretStorage] Failed to decrypt secret');
      return undefined;
    }
  }

  async store(key: string, value: string): Promise<void> {
    await this.enqueueWrite(async () => {
      let stored: string;
      if (this.safeStorage.isEncryptionAvailable()) {
        stored = this.safeStorage.encryptString(value).toString('base64');
      } else {
        console.warn(
          '[ElectronSecretStorage] Encryption not available, storing with plain: marker',
        );
        stored = PLAIN_MARKER + value;
      }
      const next = { ...this.secrets, [key]: stored };
      await this.persist(next);
      this.secrets = next;
    });
    this.fireChange({ key });
  }

  async storeProtected(key: string, value: string): Promise<void> {
    await this.enqueueWrite(async () => {
      if (this.getStorageBackend() !== 'protected') {
        throw new Error('Protected secret storage is unavailable');
      }
      let encrypted: Buffer;
      try {
        encrypted = this.safeStorage.encryptString(value);
      } catch {
        throw new Error('Protected secret encryption failed');
      }
      if (
        this.getStorageBackend() !== 'protected' ||
        usesPublicLinuxKey(encrypted)
      ) {
        throw new Error('Protected secret storage is unavailable');
      }
      const next = {
        ...this.secrets,
        [key]: PROTECTED_MARKER + encrypted.toString('base64'),
      };
      await this.persist(next);
      this.secrets = next;
    });
    this.fireChange({ key });
  }

  async delete(key: string): Promise<void> {
    await this.enqueueWrite(async () => {
      if (!Object.hasOwn(this.secrets, key)) return;
      const next = { ...this.secrets };
      delete next[key];
      await this.persist(next);
      this.secrets = next;
      this.fireChange({ key });
    });
  }

  async deleteKeysWithPrefix(prefix: string): Promise<number> {
    if (prefix === '') return 0;
    let removed: readonly string[] = [];
    await this.enqueueWrite(async () => {
      const matches = Object.keys(this.secrets).filter((key) =>
        key.startsWith(prefix),
      );
      if (matches.length === 0) return;
      const next = { ...this.secrets };
      for (const key of matches) delete next[key];
      await this.persist(next);
      this.secrets = next;
      removed = matches;
    });
    for (const key of removed) this.fireChange({ key });
    return removed.length;
  }

  private enqueueWrite(write: () => Promise<void>): Promise<void> {
    this.writePromise = this.writePromise.then(write, write);
    return this.writePromise;
  }

  private loadSync(): void {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      this.secrets = JSON.parse(raw);
    } catch {
      // degradation-audit: optional-capability — a missing or unreadable store starts empty; secret reads remain unavailable.
      this.secrets = {};
    }
  }

  private async persist(secrets: Record<string, string>): Promise<void> {
    const dir = path.dirname(this.filePath);
    await fsPromises.mkdir(dir, { recursive: true });
    const tmpPath = path.join(dir, `.secrets-${randomUUID()}.tmp`);
    const handle = await fsPromises.open(tmpPath, 'wx', 0o600);
    try {
      try {
        await handle.writeFile(JSON.stringify(secrets, null, 2), 'utf8');
        await handle.sync();
      } finally {
        await handle.close();
      }
      await fsPromises.rename(tmpPath, this.filePath);
    } catch (error) {
      await fsPromises
        .unlink(tmpPath)
        .catch((cleanupError: NodeJS.ErrnoException) => {
          // degradation-audit: reported — preserve the write error; log temporary-file cleanup failures.
          if (cleanupError.code !== 'ENOENT') {
            console.error(
              '[ElectronSecretStorage] Failed to remove a temporary secrets file',
            );
          }
        });
      throw error;
    }
  }
}
