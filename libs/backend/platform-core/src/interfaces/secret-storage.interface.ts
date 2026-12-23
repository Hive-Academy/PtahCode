/**
 * ISecretStorage — Platform-agnostic secure credential storage.
 *
 * Replaces: vscode.ExtensionContext.secrets (SecretStorage)
 */

import type { IEvent, SecretChangeEvent } from '../types/platform.types';

export interface ISecretStorage {
  storageMode?(): 'encrypted' | 'plaintext';

  /** Current backend capability. An absent method means the capability is unknown. */
  getStorageBackend?(): 'protected' | 'basic_text' | 'unavailable' | 'unknown';

  /** Stored representation, independent of current backend availability. */
  getValueProtection?(
    key: string,
  ): 'protected' | 'plaintext' | 'unknown' | 'missing';

  /** Durable opaque revision of the encrypted entry, when available without decrypting. */
  getValueRevision?(key: string): string | undefined;

  /** Recheck backend protection at write time and reject without plaintext fallback. */
  storeProtected?(key: string, value: string): Promise<void>;
  /**
   * Get a secret by key.
   * Replaces: vscode.SecretStorage.get(key)
   */
  get(key: string): Promise<string | undefined>;

  /**
   * Store a secret.
   * Replaces: vscode.SecretStorage.store(key, value)
   */
  store(key: string, value: string): Promise<void>;

  /**
   * Delete a secret.
   * Replaces: vscode.SecretStorage.delete(key)
   */
  delete(key: string): Promise<void>;

  /**
   * Delete every stored entry whose key starts with `prefix`, by key only:
   * no value is read or decrypted, so an entry the current keyring cannot
   * decrypt is removed too. Writes at most once and returns the number of
   * removed entries. An empty prefix removes nothing. Absent on stores that
   * cannot list their keys.
   */
  deleteKeysWithPrefix?(prefix: string): Promise<number>;

  /**
   * Event fired when a secret changes.
   * Replaces: vscode.SecretStorage.onDidChange
   */
  readonly onDidChange: IEvent<SecretChangeEvent>;
}
