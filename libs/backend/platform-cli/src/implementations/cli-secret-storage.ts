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
  key?: Buffer;
}

interface SqliteLock {
  exec(sql: string): void;
  close(): void;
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

function isSqliteBusy(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  if ('errcode' in error && typeof error.errcode === 'number') {
    return (error.errcode & 0xff) === SQLITE_BUSY;
  }
  return (
    'code' in error &&
    typeof error.code === 'string' &&
    (error.code === 'SQLITE_BUSY' || error.code.startsWith('SQLITE_BUSY_'))
  );
}

function resolveLockOpener(): (file: string) => SqliteLock {
  const sqlite = process.getBuiltinModule?.('node:sqlite');
  if (sqlite) return (file) => new sqlite.DatabaseSync(file, { timeout: 0 });

  // The packaged better-sqlite3 13 binding uses Node-API 10. Loading it
  // on earlier Node 22 releases can terminate the process.
  if (Number(process.versions['napi'] ?? 0) < 10) {
    throw new Error(
      'CLI secret writes require node:sqlite or a runtime with Node-API 10 for better-sqlite3',
    );
  }
  const Database = require('better-sqlite3') as new (
    file: string,
    options: { timeout: number },
  ) => SqliteLock;
  return (file) => new Database(file, { timeout: 0 });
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

  private secrets: Record<string, string> = Object.create(null);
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
      const lock = await this.acquireLock();
      try {
        const snapshot = this.readSnapshot();
        const changedKeys = operation(snapshot.secrets);
        if (changedKeys.length > 0) await this.persist(snapshot);
        this.secrets = snapshot.secrets;
        return changedKeys;
      } finally {
        this.closeLock(lock);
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

  private async acquireLock(): Promise<SqliteLock> {
    const open = resolveLockOpener();
    // Both bindings use the same sidecar. Its inode must outlive any holder
    // or contender. SQLite releases its OS locks when the process exits.
    const lockPath = this.filePath + '.lock.sqlite';
    const deadline = performance.now() + LOCK_WAIT_MS;
    let busyError: unknown;
    do {
      let lock: SqliteLock | undefined;
      try {
        lock = open(lockPath);
        lock.exec('BEGIN IMMEDIATE');
        return lock;
      } catch (error) {
        if (lock) this.closeLock(lock);
        if (!isSqliteBusy(error)) throw error;
        busyError = error;
      }
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      await setTimeout(Math.min(LOCK_RETRY_MS, remaining));
    } while (performance.now() < deadline);
    throw new Error(
      `Timed out waiting for the CLI secrets lock for ${this.filePath}`,
      { cause: busyError },
    );
  }

  private closeLock(lock: SqliteLock): void {
    try {
      lock.close();
    } catch {
      // A successful rename is committed even if lock cleanup fails.
      console.warn('[CliSecretStorage] Could not release secrets file lock');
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
  private encrypt(plaintext: string, salt: Buffer, key: Buffer): EncryptedStore {
    const iv = crypto.randomBytes(IV_LENGTH);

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
  private decrypt(store: EncryptedStore, key: Buffer): string | null {
    const iv = Buffer.from(store.iv, 'hex');
    const tag = Buffer.from(store.tag, 'hex');
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(tag);
    const decrypted = decipher.update(store.data, 'hex', 'utf-8');

    try {
      return decrypted + decipher.final('utf-8');
    } catch {
      // degradation-audit: reported — warns without exposing secret material.
      console.warn(
        '[CliSecretStorage] Failed to decrypt secrets file — starting fresh',
      );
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
    const key = this.deriveKey(salt);
    const plaintext = this.decrypt(store.data, key);
    if (plaintext === null) return emptySnapshot();

    const parsed = parseJson(plaintext);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return emptySnapshot();
    }
    const secrets: Record<string, string> = Object.create(null);
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== 'string') return emptySnapshot();
      secrets[key] = value;
    }
    return { secrets, salt, key };
  }

  /**
   * Persist secrets to disk as encrypted JSON.
   * Stage with private permissions and preserve an existing regular file's
   * POSIX permission bits.
   */
  private async persist({
    secrets,
    salt,
    key = this.deriveKey(salt),
  }: Snapshot): Promise<void> {
    let previousMode: number | undefined;
    if (process.platform !== 'win32') {
      try {
        const previous = await fsPromises.lstat(this.filePath);
        if (previous.isFile()) previousMode = previous.mode & 0o777;
      } catch (error) {
        if (!hasCode(error, 'ENOENT')) throw error;
      }
    }
    const store = this.encrypt(JSON.stringify(secrets), salt, key);
    const tmpPath = `${this.filePath}.${crypto.randomUUID()}.tmp`;
    const tmp = await fsPromises.open(tmpPath, 'wx', 0o600);
    try {
      try {
        await tmp.writeFile(JSON.stringify(store, null, 2), 'utf-8');
        if (previousMode !== undefined) await tmp.chmod(previousMode);
        await tmp.sync();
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
