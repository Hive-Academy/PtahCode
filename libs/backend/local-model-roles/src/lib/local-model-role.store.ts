/**
 * LocalModelRoleStore — the ONE reader/writer of `provider.localModelRoles`.
 *
 * Mirrors `CustomProviderStore` (`@ptah-extension/settings-core`): a settings
 * repository over `ISettingsStore`, per-element validation so one malformed
 * entry does not discard its siblings, and no secret ever passes through it.
 * The provider's API key stays in `AuthSecretsService`; this store only
 * carries `providerId`, which names a row in `provider.custom.entries`.
 *
 * This phase (TASK_2026_2496_6e9f PR 1) is unwired: no RPC handler and no
 * composition-root registration reads or writes this key yet. It exists so
 * the shape is fixed and tested before the GPU lease and the adapter catalog
 * (later phases) depend on it.
 */

import { LocalModelRoleDescriptorSchema } from './local-model-role.schema';
import type { LocalModelRoleDescriptor } from './local-model-role.types';
import type { ISettingsStore } from '@ptah-extension/settings-core';
import { BaseSettingsRepository } from '@ptah-extension/settings-core';

/** The settings key holding the whole array. */
export const LOCAL_MODEL_ROLE_DESCRIPTORS_KEY = 'provider.localModelRoles';

export interface LocalModelRoleStoreLogger {
  warn(message: string, ...args: unknown[]): void;
}

/** One rejected candidate and why it was dropped. */
export interface RejectedLocalModelRoleDescriptor {
  readonly roleId: string;
  readonly reason: string;
}

export interface LocalModelRoleLoadResult {
  readonly descriptors: readonly LocalModelRoleDescriptor[];
  readonly dropped: readonly RejectedLocalModelRoleDescriptor[];
}

export class LocalModelRoleStoreError extends Error {}

/** Flatten Zod issues into one user-facing line. */
function formatIssues(issues: readonly { path: PropertyKey[]; message: string }[]): string {
  return issues.map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`).join('; ');
}

function readCandidateRoleId(candidate: unknown): string {
  if (candidate && typeof candidate === 'object' && 'roleId' in candidate) {
    const { roleId } = candidate as { roleId: unknown };
    if (typeof roleId === 'string') return roleId;
  }
  return '(unknown)';
}

export class LocalModelRoleStore extends BaseSettingsRepository {
  private readonly logger?: LocalModelRoleStoreLogger;

  constructor(store: ISettingsStore, logger?: LocalModelRoleStoreLogger) {
    super(store);
    this.logger = logger;
  }

  /**
   * Read `provider.localModelRoles`, validate every entry, and drop (with a
   * reason) any that fails. Hand-edited settings must not brick every other
   * role's descriptor because one entry has a typo.
   */
  load(): LocalModelRoleLoadResult {
    const raw = this.store.readGlobal<unknown>(LOCAL_MODEL_ROLE_DESCRIPTORS_KEY);
    const dropped: RejectedLocalModelRoleDescriptor[] = [];
    const candidates = Array.isArray(raw) ? raw : [];

    const descriptors: LocalModelRoleDescriptor[] = [];
    const seenRoleIds = new Set<string>();
    for (const candidate of candidates) {
      const result = LocalModelRoleDescriptorSchema.safeParse(candidate);
      if (!result.success) {
        dropped.push({ roleId: readCandidateRoleId(candidate), reason: formatIssues(result.error.issues) });
        continue;
      }
      if (seenRoleIds.has(result.data.roleId)) {
        dropped.push({ roleId: result.data.roleId, reason: 'Duplicate role id.' });
        continue;
      }
      seenRoleIds.add(result.data.roleId);
      descriptors.push(result.data);
    }

    for (const entry of dropped) {
      this.logger?.warn(
        `[LocalModelRoleStore] Dropped local model role descriptor '${entry.roleId}': ${entry.reason}`,
      );
    }

    return { descriptors, dropped };
  }

  /** The currently valid descriptors, re-read from disk. */
  list(): readonly LocalModelRoleDescriptor[] {
    return this.load().descriptors;
  }

  /** One descriptor by role id, or undefined. */
  get(roleId: string): LocalModelRoleDescriptor | undefined {
    return this.list().find((descriptor) => descriptor.roleId === roleId);
  }

  /**
   * Create or replace the descriptor for `descriptor.roleId`.
   *
   * @throws {LocalModelRoleStoreError} when `descriptor` fails validation.
   */
  async put(descriptor: LocalModelRoleDescriptor): Promise<LocalModelRoleDescriptor> {
    const parsed = LocalModelRoleDescriptorSchema.safeParse(descriptor);
    if (!parsed.success) {
      throw new LocalModelRoleStoreError(formatIssues(parsed.error.issues));
    }
    const existing = this.list().filter((entry) => entry.roleId !== parsed.data.roleId);
    await this.persist([...existing, parsed.data]);
    return parsed.data;
  }

  /** @returns true when a descriptor was removed, false when the role id was unknown. */
  async remove(roleId: string): Promise<boolean> {
    const existing = this.list();
    const next = existing.filter((entry) => entry.roleId !== roleId);
    if (next.length === existing.length) return false;
    await this.persist(next);
    return true;
  }

  private async persist(descriptors: readonly LocalModelRoleDescriptor[]): Promise<void> {
    await this.store.writeGlobal(LOCAL_MODEL_ROLE_DESCRIPTORS_KEY, descriptors);
  }
}
