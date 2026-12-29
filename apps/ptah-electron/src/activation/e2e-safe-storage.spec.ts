import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  ElectronSecretStorage,
  type SafeStorageApi,
} from '@ptah-extension/platform-electron';
import {
  createEphemeralE2eSafeStorage,
  resolveBootstrapSafeStorage,
} from './e2e-safe-storage';

function makeNativeSafeStorage(
  overrides: Partial<SafeStorageApi> = {},
): SafeStorageApi {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'basic_text',
    encryptString: (plainText: string) => Buffer.from(`native:${plainText}`),
    decryptString: (encrypted: Buffer) => encrypted.toString('utf8'),
    ...overrides,
  };
}

describe('e2e-safe-storage', () => {
  it('encrypts with AES-256-GCM under a v11 prefix without exposing plaintext on disk', async () => {
    const api = createEphemeralE2eSafeStorage();
    expect(api.isEncryptionAvailable()).toBe(true);
    expect(api.getSelectedStorageBackend?.()).toBe('gnome_libsecret');

    const secret = 'ptah-space-super-secret-app-key-987654';
    const ciphertextA = api.encryptString(secret);
    const ciphertextB = api.encryptString(secret);

    expect(ciphertextA.subarray(0, 3).toString('latin1')).toBe('v11');
    expect(ciphertextA.includes(Buffer.from(secret, 'utf8'))).toBe(false);
    // Distinct random IV per encryption
    expect(ciphertextA.equals(ciphertextB)).toBe(false);
    expect(api.decryptString(ciphertextA)).toBe(secret);
    expect(api.decryptString(ciphertextB)).toBe(secret);

    // Tampered prefix or ciphertext fails closed
    const badPrefix = Buffer.from(ciphertextA);
    badPrefix.write('v10', 0, 'latin1');
    expect(() => api.decryptString(badPrefix)).toThrow();

    const tamperedBody = Buffer.from(ciphertextA);
    tamperedBody[tamperedBody.length - 1] ^= 0xff;
    expect(() => api.decryptString(tamperedBody)).toThrow();

    // End-to-end compatibility with ElectronSecretStorage.storeProtected
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-e2e-sec-'));
    try {
      const storage = new ElectronSecretStorage(tmpDir, api);
      if (process.platform === 'linux') {
        expect(storage.getStorageBackend()).toBe('protected');
        await storage.storeProtected('ptah.spaces.appKey.conn-1', secret);
        expect(storage.getValueProtection('ptah.spaces.appKey.conn-1')).toBe(
          'protected',
        );
        expect(await storage.get('ptah.spaces.appKey.conn-1')).toBe(secret);
        const onDisk = fs.readFileSync(
          path.join(tmpDir, 'secrets.json'),
          'utf8',
        );
        expect(onDisk).not.toContain(secret);
        expect(onDisk).toContain('protected:');
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('activates only when unpackaged, both E2E env flags are 1, platform is linux, and native backend is unprotected', () => {
    const unprotectedLinux = makeNativeSafeStorage({
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'basic_text',
    });

    const active = resolveBootstrapSafeStorage({
      isPackaged: false,
      env: { PTAH_E2E: '1', PTAH_E2E_SPACE_TOOL_BRIDGE: '1' },
      platform: 'linux',
      nativeSafeStorage: unprotectedLinux,
    });
    expect(active).not.toBe(unprotectedLinux);
    expect(active.getSelectedStorageBackend?.()).toBe('gnome_libsecret');

    // Packaged or undefined isPackaged -> fail closed (native returned)
    expect(
      resolveBootstrapSafeStorage({
        isPackaged: true,
        env: { PTAH_E2E: '1', PTAH_E2E_SPACE_TOOL_BRIDGE: '1' },
        platform: 'linux',
        nativeSafeStorage: unprotectedLinux,
      }),
    ).toBe(unprotectedLinux);
    expect(
      resolveBootstrapSafeStorage({
        isPackaged: undefined,
        env: { PTAH_E2E: '1', PTAH_E2E_SPACE_TOOL_BRIDGE: '1' },
        platform: 'linux',
        nativeSafeStorage: unprotectedLinux,
      }),
    ).toBe(unprotectedLinux);

    // Missing either E2E env var -> native returned
    expect(
      resolveBootstrapSafeStorage({
        isPackaged: false,
        env: { PTAH_E2E: '1' },
        platform: 'linux',
        nativeSafeStorage: unprotectedLinux,
      }),
    ).toBe(unprotectedLinux);
    expect(
      resolveBootstrapSafeStorage({
        isPackaged: false,
        env: { PTAH_E2E_SPACE_TOOL_BRIDGE: '1' },
        platform: 'linux',
        nativeSafeStorage: unprotectedLinux,
      }),
    ).toBe(unprotectedLinux);

    // Non-Linux platforms -> native returned
    expect(
      resolveBootstrapSafeStorage({
        isPackaged: false,
        env: { PTAH_E2E: '1', PTAH_E2E_SPACE_TOOL_BRIDGE: '1' },
        platform: 'darwin',
        nativeSafeStorage: unprotectedLinux,
      }),
    ).toBe(unprotectedLinux);

    // Linux with real protected backend -> native returned
    const protectedLinux = makeNativeSafeStorage({
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
    });
    expect(
      resolveBootstrapSafeStorage({
        isPackaged: false,
        env: { PTAH_E2E: '1', PTAH_E2E_SPACE_TOOL_BRIDGE: '1' },
        platform: 'linux',
        nativeSafeStorage: protectedLinux,
      }),
    ).toBe(protectedLinux);
  });
});
