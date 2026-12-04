/**
 * CliSecretStorage — ISecretStorage implementation using Node.js crypto module.
 *
 * Stores encrypted secrets in a JSON file at ~/.ptah/secrets.enc.
 * Uses AES-256-GCM encryption with a key derived from a machine-specific
 * identifier via PBKDF2.
 *
 * Security model:
 * - Key derivation: PBKDF2 with 100,000 iterations, SHA-512
 * - Machine ID: os.hostname() + ':' + os.userInfo().username
 *   (not cryptographically strong, but sufficient for local-only secret storage
 *   where the threat model is accidental exposure, not targeted attack)
 * - Each write generates a fresh random IV (12 bytes for GCM)
 * - Auth tag stored alongside ciphertext for tamper detection
 *
 * Corrupt snapshots are treated as empty and replaced on the next successful
 * write. Mutations read and replace the snapshot under a cross-process lock.
 */

import * as crypto from 'crypto';
import * as fs from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import * as os from 'os';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout } from 'node:timers/promises';
import { z } from 'zod';
import type { ISecretStorage } from '@ptah-extension/platform-core';
import type { IEvent, SecretChangeEvent } from '@ptah-extension/platform-core';
import { createEvent } from '@ptah-extension/platform-core';

/** On-disk encrypted store format */
const encryptedStoreSchema = z.object({
  salt: z.string().regex(/^[\da-f]{64}$/i),
  iv: z.string().regex(/^[\da-f]{24}$/i),
  tag: z.string().regex(/^[\da-f]{32}$/i),
  data: z.string().regex(/^[\da-f]+$/i).refine((data) => data.length % 2 === 0),
});
type EncryptedStore = z.infer<typeof encryptedStoreSchema>;

interface Snapshot {
  secrets: Record<string, string>;
  salt: Buffer;
}

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH = 32; // 256 bits
const IV_LENGTH = 12; // 96 bits (recommended for GCM)
const SALT_LENGTH = 32; // 256 bits
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_DIGEST = 'sha512';
const LOCK_WAIT_MS = 5_000;
const LOCK_RETRY_MS = 25;
const SQLITE_BUSY = 5;

function hasCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === code
  );
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function emptySnapshot(): Snapshot {
  return { secrets: Object.create(null), salt: crypto.randomBytes(SALT_LENGTH) };
}

export class CliSecretStorage implements ISecretStorage {
  public readonly onDidChange: IEvent<SecretChangeEvent>;
  private readonly fireChange: (data: SecretChangeEvent) => void;

  private secrets: Record<string, string> = {};
  private readonly filePath: string;
  private readonly machineId: string;
  private writePromise: Promise<void> = Promise.resolve();

  constructor(storageDirPath: string) {
    this.filePath = path.resolve(storageDirPath, 'secrets.enc');
    this.machineId = this.computeMachineId();

    const [event, fire] = createEvent<SecretChangeEvent>();
    this.onDidChange = event;
    this.fireChange = fire;
    try {
      this.secrets = this.readSnapshot().secrets;
    } catch {
      // Keep reads usable when the initial file is inaccessible. Mutations
      // surface the read error before attempting any replacement.
      console.warn('[CliSecretStorage] Could not read secrets file');
    }
  }

  async get(key: string): Promise<string | undefined> {
    return Object.hasOwn(this.secrets, key) ? this.secrets[key] : undefined;
  }

  async store(key: string, value: string): Promise<void> {
    await this.mutate((secrets) => {
      secrets[key] = value;
      return [key];
    });
  }

  async delete(key: string): Promise<void> {
    await this.mutate((secrets) => {
      if (!Object.hasOwn(secrets, key)) return [];
      delete secrets[key];
      return [key];
    });
  }

  async deleteKeysWithPrefix(prefix: string): Promise<number> {
    if (prefix === '') return 0;
    const matches = await this.mutate((secrets) => {
      const keys = Object.keys(secrets).filter((key) => key.startsWith(prefix));
      for (const key of keys) delete secrets[key];
      return keys;
    });
    return matches.length;
  }

  private async mutate(
    operation: (secrets: Record<string, string>) => string[],
  ): Promise<string[]> {
    const commit = async () => {
      await fsPromises.mkdir(path.dirname(this.filePath), { recursive: true });
      // Keep this sidecar inode stable across writes. It holds no secret data.
      // SQLite releases its OS locks when the connection or process exits.
      const lock = new DatabaseSync(this.filePath + '.lock.sqlite', {
        timeout: 0,
      });
      try {
        await this.acquireLock(lock);
        const snapshot = this.readSnapshot();
        const changedKeys = operation(snapshot.secrets);
        if (changedKeys.length > 0) await this.persist(snapshot);
        this.secrets = snapshot.secrets;
        return changedKeys;
      } finally {
        try {
          lock.close();
        } catch {
          // A successful rename is committed even if lock cleanup fails.
          console.warn('[CliSecretStorage] Could not release secrets file lock');
        }
      }
    };
    const write = this.writePromise.then(commit);
    this.writePromise = write.then(
      () => undefined,
      // The caller receives this write's failure. Keep the queue available.
      () => undefined,
    );
    const changedKeys = await write;
    for (const key of changedKeys) this.fireChange({ key });
    return changedKeys;
  }

  private async acquireLock(lock: DatabaseSync): Promise<void> {
    const deadline = performance.now() + LOCK_WAIT_MS;
    for (;;) {
      try {
        lock.exec('BEGIN IMMEDIATE');
        return;
      } catch (error) {
        if (
          typeof error !== 'object' ||
          error === null ||
          !('errcode' in error) ||
          error.errcode !== SQLITE_BUSY
        ) {
          throw error;
        }
        if (performance.now() >= deadline) {
          throw new Error(
            `Timed out waiting for the CLI secrets lock for ${this.filePath}`,
            { cause: error },
          );
        }
        await setTimeout(LOCK_RETRY_MS);
      }
    }
  }

  /**
   * Derive a machine-specific identifier for key derivation.
   * Not cryptographically strong, but provides local-only secret binding.
   */
  private computeMachineId(): string {
    try {
      return `${os.hostname()}:${os.userInfo().username}`;
    } catch {
      return `${os.hostname()}:unknown`;
    }
  }

  /**
   * Derive an encryption key from the machine ID and salt using PBKDF2.
   */
  private deriveKey(salt: Buffer): Buffer {
    return crypto.pbkdf2Sync(
      this.machineId,
      salt,
      PBKDF2_ITERATIONS,
      KEY_LENGTH,
      PBKDF2_DIGEST,
    );
  }

  /**
   * Encrypt the in-memory secrets map to an EncryptedStore.
   */
  private encrypt(plaintext: string, salt: Buffer): EncryptedStore {
    const iv = crypto.randomBytes(IV_LENGTH);
    const key = this.deriveKey(salt);

    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    let encrypted = cipher.update(plaintext, 'utf-8', 'hex');
    encrypted += cipher.final('hex');
    const tag = cipher.getAuthTag();

    return {
      salt: salt.toString('hex'),
      iv: iv.toString('hex'),
      tag: tag.toString('hex'),
      data: encrypted,
    };
  }

  /**
   * Decrypt an EncryptedStore back to plaintext.
   * Returns null if decryption fails (wrong key, tampered data, etc.).
   */
  private decrypt(store: EncryptedStore, salt: Buffer): string | null {
    const iv = Buffer.from(store.iv, 'hex');
    const tag = Buffer.from(store.tag, 'hex');
    const key = this.deriveKey(salt);
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const decrypted = decipher.update(store.data, 'hex', 'utf-8');

    try {
      return decrypted + decipher.final('utf-8');
    } catch {
      // Authentication failures are reported by readSnapshot without payloads.
      return null;
    }
  }

  /**
   * Load secrets from the encrypted file on disk.
   * Leave recovery to a successful atomic write, since a constructor may read
   * an old snapshot while another process is preparing its replacement.
   */
  private readSnapshot(): Snapshot {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf-8');
    } catch (error) {
      if (hasCode(error, 'ENOENT')) return emptySnapshot();
      throw error;
    }

    const store = encryptedStoreSchema.safeParse(parseJson(raw));
    if (!store.success) return emptySnapshot();

    const salt = Buffer.from(store.data.salt, 'hex');
    const plaintext = this.decrypt(store.data, salt);
    if (plaintext === null) {
      console.warn(
        '[CliSecretStorage] Failed to decrypt secrets file — starting fresh',
      );
      return emptySnapshot();
    }

    const parsed = parseJson(plaintext);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return emptySnapshot();
    }
    const secrets: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== 'string') return emptySnapshot();
      secrets[key] = value;
    }
    return { secrets, salt };
  }

  /**
   * Persist secrets to disk as encrypted JSON.
   * Stage with private permissions and retain the prior file's mode.
   */
  private async persist({ secrets, salt }: Snapshot): Promise<void> {
    let previousMode: number | undefined;
    try {
      previousMode = (await fsPromises.stat(this.filePath)).mode & 0o777;
    } catch (error) {
      if (!hasCode(error, 'ENOENT')) throw error;
    }
    const store = this.encrypt(JSON.stringify(secrets), salt);
    const tmpPath = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    const tmp = await fsPromises.open(tmpPath, 'wx', 0o600);
    try {
      try {
        await tmp.writeFile(JSON.stringify(store, null, 2), 'utf-8');
        if (previousMode !== undefined) await tmp.chmod(previousMode);
      } finally {
        await tmp.close();
      }
      await fsPromises.rename(tmpPath, this.filePath);
    } catch (error) {
      await fsPromises.rm(tmpPath, { force: true }).catch(() => {
        console.warn('[CliSecretStorage] Could not remove temporary secrets file');
      });
      throw error;
    }
  }
}
