import type { ISecretStorage } from '@ptah-extension/platform-core';
import type { MachineSecuritySettings } from '@ptah-extension/shared';

type StoragePolicy = MachineSecuritySettings['tokenStorage'];
type StorageBackend = ReturnType<
  NonNullable<ISecretStorage['getStorageBackend']>
>;
type ValueProtection = ReturnType<
  NonNullable<ISecretStorage['getValueProtection']>
>;

const PREFERRED = 'keyring-preferred';

export class MachineCredentialProtectionError extends Error {
  constructor() {
    super('Machine credential protection could not be verified');
  }
}

export class MachineTokenStore {
  constructor(private readonly secrets: ISecretStorage) {}

  private key(machineId: string, slotId: string | null): string {
    if (slotId !== null) return this.pendingKey(machineId, slotId);
    this.validateMachineId(machineId);
    return `remote-machine:${machineId}:token`;
  }

  private validateMachineId(machineId: string): void {
    if (!machineId || machineId.length > 256) {
      throw new Error('Invalid machine ID');
    }
  }

  private pendingKey(machineId: string, slotId: string): string {
    this.validateMachineId(machineId);
    if (typeof slotId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(slotId)) {
      throw new Error('Invalid machine credential slot ID');
    }
    return `remote-machine-pending:${machineId}:${slotId}`;
  }

  private backend(): StorageBackend {
    try {
      return this.secrets.getStorageBackend?.() ?? 'unknown';
    } catch {
      // degradation-audit: reported - Preflight exposes the unknown backend and blocks required keyring use.
      return 'unknown';
    }
  }

  private protection(key: string): ValueProtection {
    try {
      return this.secrets.getValueProtection?.(key) ?? 'unknown';
    } catch {
      // degradation-audit: reported - Inspection exposes unknown protection and a strict read rejects the credential.
      return 'unknown';
    }
  }

  preflight(policy: StoragePolicy): {
    backend: StorageBackend;
    status: 'protected' | 'blocked' | 'acknowledgment-required';
  } {
    const backend = this.backend();
    if (backend === 'protected' && this.secrets.storeProtected) {
      return { backend, status: 'protected' };
    }
    return {
      backend,
      status: policy === PREFERRED ? 'acknowledgment-required' : 'blocked',
    };
  }

  inspect(
    machineId: string,
    slotId: string | null = null,
  ): {
    backend: StorageBackend;
    protection: ValueProtection;
  } {
    const key = this.key(machineId, slotId);
    return { backend: this.backend(), protection: this.protection(key) };
  }

  async get(
    machineId: string,
    policy: StoragePolicy = PREFERRED,
    slotId: string | null = null,
  ): Promise<string | undefined> {
    const key = this.key(machineId, slotId);
    if (policy !== PREFERRED) {
      if (this.backend() !== 'protected') {
        throw new Error('Protected machine credential storage is unavailable');
      }
      const protection = this.protection(key);
      if (protection === 'missing') return undefined;
      if (protection !== 'protected') {
        throw new MachineCredentialProtectionError();
      }
    }

    try {
      return await this.secrets.get(key);
    } catch {
      throw new Error('Machine credential read failed');
    }
  }

  set(
    machineId: string,
    token: string,
    policy: StoragePolicy = PREFERRED,
    acknowledgePlaintext = false,
  ): Promise<void> {
    return this.write(
      this.key(machineId, null),
      token,
      policy,
      acknowledgePlaintext,
    );
  }

  // The caller allocates a fresh slot ID and persists it with the machine commit.
  // Keeping the ID with the caller also permits cleanup if the write rejects.
  stage(
    machineId: string,
    slotId: string,
    token: string,
    policy: StoragePolicy,
    acknowledgePlaintext = false,
  ): Promise<void> {
    return this.write(
      this.pendingKey(machineId, slotId),
      token,
      policy,
      acknowledgePlaintext,
    );
  }

  private async write(
    key: string,
    token: string,
    policy: StoragePolicy,
    acknowledgePlaintext: boolean,
  ): Promise<void> {
    if (!token) throw new Error('Cannot store an empty machine token');

    const { status } = this.preflight(policy);
    if (status === 'blocked') {
      throw new Error('Protected machine credential storage is unavailable');
    }
    if (status === 'acknowledgment-required' && acknowledgePlaintext !== true) {
      throw new Error(
        'Plain text machine credential storage requires acknowledgment',
      );
    }

    try {
      if (status === 'protected') {
        if (!this.secrets.storeProtected) {
          throw new Error(
            'Protected machine credential storage is unavailable',
          );
        }
        await this.secrets.storeProtected(key, token);
      } else {
        await this.secrets.store(key, token);
      }
    } catch {
      throw new Error('Machine credential write failed');
    }
  }

  delete(machineId: string): Promise<void> {
    return this.secrets.delete(this.key(machineId, null));
  }

  deletePending(machineId: string, slotId: string): Promise<void> {
    return this.secrets.delete(this.pendingKey(machineId, slotId));
  }

  warning(): string | undefined {
    return this.preflight(PREFERRED).status === 'acknowledgment-required'
      ? 'Machine tokens may be stored in plain text on this device. Enable the platform keyring to protect them.'
      : undefined;
  }
}
