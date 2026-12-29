import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { SafeStorageApi } from '@ptah-extension/platform-electron';

const PROTECTED_LINUX_BACKENDS = new Set([
  'gnome_libsecret',
  'kwallet',
  'kwallet5',
  'kwallet6',
]);
const E2E_CIPHERTEXT_PREFIX = Buffer.from('v11', 'latin1');
const AES_GCM_IV_BYTES = 12;
const AES_GCM_TAG_BYTES = 16;

function isProtectedLinuxSafeStorage(api: SafeStorageApi): boolean {
  try {
    if (!api.isEncryptionAvailable()) return false;
    const backend = api.getSelectedStorageBackend?.() ?? 'unknown';
    return PROTECTED_LINUX_BACKENDS.has(backend);
  } catch {
    // degradation-audit: reported — fail closed by treating a throwing safeStorage probe as unprotected.
    return false;
  }
}

/**
 * Ephemeral per-process AES-256-GCM SafeStorageApi used strictly in unpackaged
 * headless Linux E2E runs (`PTAH_E2E=1` + `PTAH_E2E_SPACE_TOOL_BRIDGE=1`) when
 * no protected OS keyring is available.
 *
 * Ciphertext is prefixed with `v11` (never `v10`) and encrypted with a random
 * 32-byte in-memory key + 12-byte IV + 16-byte GCM auth tag, so production
 * `ElectronSecretStorage` and `SpaceConnectionStore` remain strictly protected
 * and `secrets.json` on disk never stores plaintext keys.
 */
export function createEphemeralE2eSafeStorage(): SafeStorageApi {
  const key = randomBytes(32);
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (plainText: string): Buffer => {
      const iv = randomBytes(AES_GCM_IV_BYTES);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([
        cipher.update(plainText, 'utf8'),
        cipher.final(),
      ]);
      const tag = cipher.getAuthTag();
      return Buffer.concat([E2E_CIPHERTEXT_PREFIX, iv, tag, encrypted]);
    },
    decryptString: (encrypted: Buffer): string => {
      const minLength =
        E2E_CIPHERTEXT_PREFIX.length + AES_GCM_IV_BYTES + AES_GCM_TAG_BYTES;
      if (
        encrypted.length < minLength ||
        !encrypted
          .subarray(0, E2E_CIPHERTEXT_PREFIX.length)
          .equals(E2E_CIPHERTEXT_PREFIX)
      ) {
        throw new Error('Invalid E2E safeStorage ciphertext');
      }
      const ivStart = E2E_CIPHERTEXT_PREFIX.length;
      const tagStart = ivStart + AES_GCM_IV_BYTES;
      const bodyStart = tagStart + AES_GCM_TAG_BYTES;
      const iv = encrypted.subarray(ivStart, tagStart);
      const tag = encrypted.subarray(tagStart, bodyStart);
      const ciphertext = encrypted.subarray(bodyStart);
      const decipher = createDecipheriv('aes-256-gcm', key, iv);
      decipher.setAuthTag(tag);
      return Buffer.concat([
        decipher.update(ciphertext),
        decipher.final(),
      ]).toString('utf8');
    },
  };
}

export function resolveBootstrapSafeStorage(options: {
  readonly isPackaged: boolean | undefined;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly nativeSafeStorage: SafeStorageApi;
}): SafeStorageApi {
  const { isPackaged, env, platform, nativeSafeStorage } = options;
  if (
    isPackaged === false &&
    env['PTAH_E2E'] === '1' &&
    env['PTAH_E2E_SPACE_TOOL_BRIDGE'] === '1' &&
    platform === 'linux' &&
    !isProtectedLinuxSafeStorage(nativeSafeStorage)
  ) {
    return createEphemeralE2eSafeStorage();
  }
  return nativeSafeStorage;
}
