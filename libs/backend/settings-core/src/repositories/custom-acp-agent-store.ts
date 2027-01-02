/**
 * The one reader and writer of `provider.customAcp.entries`, and of the secret
 * environment values of the custom ACP agents.
 *
 * It follows `CustomProviderStore`: a read never throws, a malformed entry is
 * hidden but stays in the file, and each read or write publishes the agents to
 * the registry cache in `@ptah-extension/shared`.
 *
 * Secret values go only in protected secret storage. No log line, error or
 * returned entry has a value from the file or from that storage, except the
 * result of `getSecretEnv`, which is for the launch of the agent process.
 */

import type {
  IDisposable,
  ISecretStorage,
} from '@ptah-extension/platform-core';
import {
  CUSTOM_ACP_ENTRIES_SETTING_KEY,
  CUSTOM_PROVIDER_ID_PATTERN,
  CustomAcpAgentEntrySchema,
  customAcpProviderId,
  customAcpSecretKey,
  customAcpSecretKeyPrefix,
  isCustomProviderId,
  setCustomAcpAgentEntries,
  type CustomAcpAgentEntry,
  type CustomAcpAgentEntryInput,
} from '@ptah-extension/shared';

import type { ISettingsStore } from '../ports/settings-store.interface';
import { BaseSettingsRepository } from './base-repository';

export interface CustomAcpAgentStoreLogger {
  warn(message: string, ...args: unknown[]): void;
}

export type CustomAcpSecretState = 'set' | 'missing';

export type CustomAcpAgentStoreErrorReason =
  | 'invalid-entry'
  | 'id-in-use'
  | 'not-found'
  | 'invalid-secret'
  | 'no-secure-storage'
  | 'secret-storage-failed';

export class CustomAcpAgentStoreError extends Error {
  constructor(
    readonly reason: CustomAcpAgentStoreErrorReason,
    message: string,
  ) {
    super(message);
    this.name = 'CustomAcpAgentStoreError';
  }
}

type ChangeListener = (entries: readonly CustomAcpAgentEntry[]) => void;

interface ReadResult {
  readonly entries: readonly CustomAcpAgentEntry[];
  /** Raw hidden entries that every write must carry over. */
  readonly preserved: readonly unknown[];
}

export class CustomAcpAgentStore extends BaseSettingsRepository {
  /** Changes run one after the other, because each one rewrites the list. */
  private changes: Promise<unknown> = Promise.resolve();
  private readonly secretListeners = new Set<() => void>();
  private readonly revisions = new Map<string, number>();

  constructor(
    store: ISettingsStore,
    private readonly secrets: ISecretStorage,
    private readonly logger?: CustomAcpAgentStoreLogger,
  ) {
    super(store);
  }

  /** Never throws on malformed data. Call it once at app start. */
  load(): readonly CustomAcpAgentEntry[] {
    return this.read().entries;
  }

  list(): readonly CustomAcpAgentEntry[] {
    return this.load();
  }

  get(id: string): CustomAcpAgentEntry | undefined {
    return this.list().find((entry) => entry.id === id);
  }

  /**
   * Rises each time the secrets of the agent change, the agent is removed, or a
   * save changes what its process starts with. A process that started at a lower
   * revision is out of date. It starts at 0 in each run of the app, and a
   * removed id keeps its count, so a new agent with that id is never mistaken
   * for the old one. An edit of the settings file by hand does not change it.
   */
  revision(id: string): number {
    return this.revisions.get(id) ?? 0;
  }

  /**
   * Create the entry, or replace the entry with the same id. The store owns
   * `createdAt`. The stored value of a name that is no longer secret is deleted
   * first, so a failed step can be tried again.
   *
   * @throws {CustomAcpAgentStoreError}
   */
  save(input: CustomAcpAgentEntryInput): Promise<CustomAcpAgentEntry> {
    return this.enqueue(async () => {
      const parsed = CustomAcpAgentEntrySchema.safeParse(input);
      if (!parsed.success) {
        throw new CustomAcpAgentStoreError(
          'invalid-entry',
          formatIssues(parsed.error.issues),
        );
      }

      const { entries, preserved } = this.read();
      const current = entries.find((entry) => entry.id === parsed.data.id);
      if (!current && isCustomProviderId(customAcpProviderId(parsed.data.id))) {
        throw new CustomAcpAgentStoreError(
          'id-in-use',
          'A custom provider already uses this id. Pick a different id.',
        );
      }

      const entry: CustomAcpAgentEntry = {
        ...parsed.data,
        createdAt: current?.createdAt ?? new Date().toISOString(),
      };
      // Before the secrets and the list change: listeners run during the write.
      if (!current || processFields(current) !== processFields(entry))
        this.bumpRevision(entry.id);
      for (const name of current?.secretEnvNames ?? []) {
        if (!entry.secretEnvNames.includes(name)) {
          await this.deleteSecrets(() =>
            this.secrets.delete(customAcpSecretKey(entry.id, name)),
          );
        }
      }
      await this.persist(
        current
          ? entries.map((item) => (item.id === entry.id ? entry : item))
          : [...entries, entry],
        preserved,
      );
      return entry;
    });
  }

  /**
   * Delete the agent and its secret values. The secrets go first, so the user
   * can try again after a failed step.
   *
   * @returns false when there is no agent with this id.
   */
  remove(id: string): Promise<boolean> {
    return this.enqueue(async () => {
      const { entries, preserved } = this.read();
      const current = entries.find((entry) => entry.id === id);
      if (!current) return false;
      await this.deleteAllSecrets(id, current.secretEnvNames);
      await this.persist(
        entries.filter((entry) => entry.id !== id),
        preserved,
      );
      return true;
    });
  }

  /**
   * Called after the list or a secret value changes, so the host can build the
   * agent runtimes again. The listener does not get secret values.
   */
  onChange(listener: ChangeListener): IDisposable {
    const notify = (): void => listener(this.list());
    const subscription = this.store.watchGlobal(
      CUSTOM_ACP_ENTRIES_SETTING_KEY,
      notify,
    );
    this.secretListeners.add(notify);
    return {
      dispose: () => {
        subscription.dispose();
        this.secretListeners.delete(notify);
      },
    };
  }

  /**
   * Store the value of a name that the saved entry lists in `secretEnvNames`.
   *
   * @throws {CustomAcpAgentStoreError} also when this computer has no protected
   *   storage. There is no fallback to plain text.
   */
  setSecretEnv(id: string, name: string, value: string): Promise<void> {
    return this.enqueue(async () => {
      const entry = this.get(id);
      if (!entry?.secretEnvNames.includes(name)) {
        throw new CustomAcpAgentStoreError(
          'not-found',
          'This agent has no secret variable with this name.',
        );
      }
      if (value.length === 0 || value.includes('\0')) {
        throw new CustomAcpAgentStoreError(
          'invalid-secret',
          'The secret value must not be empty or contain a null character.',
        );
      }
      if (
        !this.secrets.storeProtected ||
        this.secrets.getStorageBackend?.() !== 'protected'
      ) {
        throw new CustomAcpAgentStoreError(
          'no-secure-storage',
          'This computer has no secure storage. Ptah cannot save the secret value.',
        );
      }
      try {
        await this.secrets.storeProtected(customAcpSecretKey(id, name), value);
      } catch {
        // The error has no cause, because the call had the value.
        throw new CustomAcpAgentStoreError(
          'secret-storage-failed',
          'Ptah could not save the secret value.',
        );
      } finally {
        this.bumpRevision(id);
      }
      this.notifySecretChange();
    });
  }

  /**
   * The protected secret values, for the launch of the agent process only. A
   * missing value is left out; `secretEnvState` names it.
   */
  async getSecretEnv(id: string): Promise<Record<string, string>> {
    const values: Record<string, string> = {};
    for (const name of this.get(id)?.secretEnvNames ?? []) {
      if (!this.hasProtectedSecret(id, name)) continue;
      const value = await this.readSecret(customAcpSecretKey(id, name));
      if (value !== undefined) values[name] = value;
    }
    return values;
  }

  secretEnvState(id: string): Record<string, CustomAcpSecretState> {
    return Object.fromEntries(
      (this.get(id)?.secretEnvNames ?? []).map((name) => [
        name,
        this.hasProtectedSecret(id, name) ? 'set' : 'missing',
      ]),
    );
  }

  removeSecrets(id: string): Promise<void> {
    return this.enqueue(async () => {
      await this.deleteAllSecrets(id, this.get(id)?.secretEnvNames ?? []);
      this.notifySecretChange();
    });
  }

  private read(): ReadResult {
    const raw = this.store.readGlobal<unknown>(CUSTOM_ACP_ENTRIES_SETTING_KEY);
    const candidates = this.coerceToArray(raw);
    const entries: CustomAcpAgentEntry[] = [];
    const preserved: unknown[] = [];
    for (const candidate of candidates) {
      const result = CustomAcpAgentEntrySchema.safeParse(candidate);
      if (!result.success) {
        preserved.push(candidate);
        this.warnDropped(candidate, formatIssues(result.error.issues));
      } else if (entries.some((entry) => entry.id === result.data.id)) {
        this.warnDropped(candidate, 'id: The first entry with this id is used');
      } else {
        entries.push(result.data);
      }
    }
    setCustomAcpAgentEntries(entries);
    return { entries, preserved };
  }

  private coerceToArray(raw: unknown): unknown[] {
    if (raw === undefined || raw === null) return [];
    if (Array.isArray(raw)) return raw;
    this.logger?.warn(
      `[CustomAcpAgentStore] '${CUSTOM_ACP_ENTRIES_SETTING_KEY}' must be an array; found ${typeof raw}. Ignoring it.`,
    );
    return [];
  }

  private async persist(
    entries: readonly CustomAcpAgentEntry[],
    preserved: readonly unknown[],
  ): Promise<void> {
    await this.store.writeGlobal(CUSTOM_ACP_ENTRIES_SETTING_KEY, [
      ...entries,
      ...preserved,
    ]);
    setCustomAcpAgentEntries(entries);
  }

  private warnDropped(candidate: unknown, reason: string): void {
    this.logger?.warn(
      `[CustomAcpAgentStore] Ignored custom agent entry '${readCandidateId(candidate)}': ${reason}`,
    );
  }

  private hasProtectedSecret(id: string, name: string): boolean {
    return (
      this.secrets.getValueProtection?.(customAcpSecretKey(id, name)) ===
      'protected'
    );
  }

  private async readSecret(key: string): Promise<string | undefined> {
    try {
      return await this.secrets.get(key);
    } catch {
      throw new CustomAcpAgentStoreError(
        'secret-storage-failed',
        'Ptah could not read a secret value of this agent.',
      );
    }
  }

  private async deleteAllSecrets(
    id: string,
    names: readonly string[],
  ): Promise<void> {
    if (!CUSTOM_PROVIDER_ID_PATTERN.test(id)) return;
    try {
      await this.deleteSecrets(async () => {
        if (this.secrets.deleteKeysWithPrefix) {
          await this.secrets.deleteKeysWithPrefix(customAcpSecretKeyPrefix(id));
          return;
        }
        for (const name of names) {
          await this.secrets.delete(customAcpSecretKey(id, name));
        }
      });
    } finally {
      // Also after a failure, which can leave some of the values deleted.
      this.bumpRevision(id);
    }
  }

  private async deleteSecrets(deletion: () => Promise<void>): Promise<void> {
    try {
      await deletion();
    } catch {
      throw new CustomAcpAgentStoreError(
        'secret-storage-failed',
        'Ptah could not delete the secret values of this agent.',
      );
    }
  }

  private bumpRevision(id: string): void {
    this.revisions.set(id, this.revision(id) + 1);
  }

  private notifySecretChange(): void {
    for (const notify of [...this.secretListeners]) notify();
  }

  private enqueue<T>(change: () => Promise<T>): Promise<T> {
    const result = this.changes.then(change, change);
    // degradation-audit: reported - the caller gets the failure from `result`;
    // the queue only waits for the end.
    this.changes = result.catch(() => undefined);
    return result;
  }
}

/** The entry without the fields that its process never sees. */
function processFields(entry: CustomAcpAgentEntry): string {
  return JSON.stringify({
    ...entry,
    icon: undefined,
    backgroundUse: undefined,
    createdAt: undefined,
  });
}

/** The id of a hidden entry, only when it has the shape of an id. */
function readCandidateId(candidate: unknown): string {
  if (candidate && typeof candidate === 'object' && 'id' in candidate) {
    const { id } = candidate;
    if (typeof id === 'string' && CUSTOM_PROVIDER_ID_PATTERN.test(id)) {
      return id;
    }
  }
  return '<unknown>';
}

/**
 * Field and message only. A deeper path can have a variable name that the user
 * typed, which must not reach a log line.
 */
function formatIssues(
  issues: readonly { path: PropertyKey[]; message: string }[],
): string {
  return issues
    .map((issue) => `${String(issue.path[0] ?? 'entry')}: ${issue.message}`)
    .join('; ');
}
