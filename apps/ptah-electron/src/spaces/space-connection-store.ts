/**
 * Spaces (issue 2016): the app connections and their keys
 * (`implementation-plan.md` 4.1).
 *
 * Records, manifests and last paths go in the global state storage. The key
 * goes only in protected secret storage. No log line has a key, a URL or the
 * cause of a failed key write.
 */
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type {
  ISecretStorage,
  ISpaceHost,
  IStateStorage,
} from '@ptah-extension/platform-core';
import type {
  SpaceConnection,
  SpaceCreateConnectionParams,
  SpaceRemoveConnectionResult,
  SpaceSaveConnectionParams,
  SpaceSaveConnectionResult,
  SpaceUpdateConnectionParams,
} from '@ptah-extension/shared';
import {
  parseSpaceServerUrl,
  spaceHostDigestInput,
  spaceHostFromDigest,
} from '@ptah-extension/shared/mcp-apps-contracts';
import type { Logger } from '@ptah-extension/vscode-core';

const CONNECTIONS_KEY = 'spaces.connections';

/** `spaceId` is `<connectionId>:<launchToolName>`. */
export function spaceManifestKey(spaceId: string): string {
  return `spaces.manifest.${spaceId}`;
}

export function spaceLastPathKey(spaceId: string): string {
  return `spaces.lastPath.${spaceId}`;
}

export function spaceKeySlot(connectionId: string): string {
  return `ptah.spaces.appKey.${connectionId}`;
}

/** The `ptah-space:` host of a connection (`implementation-plan.md` 3.1). */
export function spaceConnectionHost(
  connectionId: string,
  serverUrl: string,
): string {
  const input = spaceHostDigestInput(connectionId, new URL(serverUrl).origin);
  return spaceHostFromDigest(createHash('sha256').update(input).digest());
}

const RecordSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  serverUrl: z.string().refine((url) => parseSpaceServerUrl(url) === url),
  createdAt: z.number(),
});
type ConnectionRecord = Readonly<z.infer<typeof RecordSchema>>;

type SaveFailure = Extract<SpaceSaveConnectionResult, { ok: false }>;

const SAVE_FAILURE_TEXT: Record<SaveFailure['reason'], string> = {
  'invalid-server-url':
    'The server URL must start with https:// and have no user name, password or fragment.',
  'not-found': 'This connection does not exist.',
  'no-secure-storage':
    'This computer has no secure storage. Ptah cannot save the key.',
  'key-not-saved': 'Ptah could not save the key.',
};

function saveFailure(reason: SaveFailure['reason']): SaveFailure {
  return { ok: false, reason, message: SAVE_FAILURE_TEXT[reason] };
}

export interface SpaceConnectionStoreDeps {
  readonly state: IStateStorage;
  readonly secrets: ISecretStorage;
  /** Deletes the stored data of one `ptah-space:` host. */
  readonly clearOriginData: (host: string) => Promise<void>;
  readonly logger: Pick<Logger, 'warn' | 'error'>;
}

export class SpaceConnectionStore implements ISpaceHost {
  /** Changes run one after the other, because each one rewrites the list. */
  private changes: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: SpaceConnectionStoreDeps) {}

  async listConnections(): Promise<readonly SpaceConnection[]> {
    return this.readRecords().records.map(({ record }) =>
      this.toConnection(record),
    );
  }

  saveConnection(
    params: SpaceSaveConnectionParams,
  ): Promise<SpaceSaveConnectionResult> {
    return this.enqueue(() =>
      params.connectionId === undefined
        ? this.create(params)
        : this.update(params),
    );
  }

  removeConnection(connectionId: string): Promise<SpaceRemoveConnectionResult> {
    return this.enqueue(() => this.remove(connectionId));
  }

  /** For the app connection in this process only. It is not on `ISpaceHost`. */
  async readKey(connectionId: string): Promise<string | undefined> {
    return this.hasProtectedKey(connectionId)
      ? this.deps.secrets.get(spaceKeySlot(connectionId))
      : undefined;
  }

  private async create(
    params: SpaceCreateConnectionParams,
  ): Promise<SpaceSaveConnectionResult> {
    const serverUrl = parseSpaceServerUrl(params.serverUrl);
    if (serverUrl === null) return saveFailure('invalid-server-url');
    const record: ConnectionRecord = {
      id: randomUUID(),
      name: params.name,
      serverUrl,
      createdAt: Date.now(),
    };
    if (params.key !== undefined) {
      const failure = await this.storeKey(record.id, params.key);
      if (failure) return failure;
    }
    try {
      await this.writeRecords([...this.readRecords().entries, record]);
    } catch (error) {
      if (params.key !== undefined) await this.dropUnusedKey(record.id);
      throw error;
    }
    return { ok: true, connection: this.toConnection(record) };
  }

  private async update(
    params: SpaceUpdateConnectionParams,
  ): Promise<SpaceSaveConnectionResult> {
    const { entries, records } = this.readRecords();
    const match = records.find(
      ({ record }) => record.id === params.connectionId,
    );
    if (!match) return saveFailure('not-found');
    const { record: current, index } = match;
    const next = { ...current, name: params.name ?? current.name };
    // Commit the reversible metadata first. Never read back an old secret
    // just to compensate for a failed rename.
    const renamed = next.name !== current.name;
    if (renamed) {
      const updated = [...entries];
      updated[index] = { ...match.raw, name: next.name };
      await this.writeRecords(updated);
    }
    if (params.key !== undefined) {
      const failure = await this.storeKey(current.id, params.key);
      if (failure) {
        return renamed ? this.undoRename(entries, failure) : failure;
      }
    }
    return { ok: true, connection: this.toConnection(next) };
  }

  private async undoRename(
    entries: readonly unknown[],
    failure: SaveFailure,
  ): Promise<SaveFailure> {
    try {
      await this.writeRecords(entries);
      return failure;
    } catch {
      // degradation-audit: reported - tell the caller which change persisted.
      this.deps.logger.error('[Spaces] Could not undo a connection rename');
      return { ...failure, message: `The name changed. ${failure.message}` };
    }
  }

  private async remove(
    connectionId: string,
  ): Promise<SpaceRemoveConnectionResult> {
    const { state, secrets, clearOriginData, logger } = this.deps;
    const { entries, records } = this.readRecords();
    const match = records.find(({ record }) => record.id === connectionId);
    if (!match) return { ok: false, reason: 'not-found' };
    const { record, index } = match;

    // The record goes last, so the user can try again after a failed step.
    await secrets.delete(spaceKeySlot(connectionId));
    const prefixes = [
      spaceManifestKey(`${connectionId}:`),
      spaceLastPathKey(`${connectionId}:`),
    ];
    for (const key of [...state.keys()]) {
      if (prefixes.some((prefix) => key.startsWith(prefix))) {
        await state.update(key, undefined);
      }
    }
    await this.writeRecords(entries.filter((_, i) => i !== index));

    try {
      await clearOriginData(spaceConnectionHost(record.id, record.serverUrl));
      return { ok: true, warning: null };
    } catch (error) {
      logger.error(
        '[Spaces] Could not delete the stored data of a removed connection',
        error instanceof Error ? error : new Error(String(error)),
      );
      return {
        ok: true,
        warning: 'Ptah could not delete the stored data of this app.',
      };
    }
  }

  private async storeKey(
    connectionId: string,
    key: string,
  ): Promise<SaveFailure | null> {
    const { secrets, logger } = this.deps;
    try {
      if (
        !secrets.storeProtected ||
        secrets.getStorageBackend?.() !== 'protected'
      ) {
        return saveFailure('no-secure-storage');
      }
      await secrets.storeProtected(spaceKeySlot(connectionId), key);
      return null;
    } catch {
      // degradation-audit: reported - the user gets the reason; the log line
      // has no cause, because the call had the key.
      logger.error('[Spaces] Could not save the key of a connection');
      return saveFailure('key-not-saved');
    }
  }

  private async dropUnusedKey(connectionId: string): Promise<void> {
    try {
      await this.deps.secrets.delete(spaceKeySlot(connectionId));
    } catch (error) {
      this.deps.logger.error(
        '[Spaces] Could not delete an unused key',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }

  private hasProtectedKey(connectionId: string): boolean {
    return (
      this.deps.secrets.getValueProtection?.(spaceKeySlot(connectionId)) ===
      'protected'
    );
  }

  private toConnection(record: ConnectionRecord): SpaceConnection {
    return {
      ...record,
      keyState: this.hasProtectedKey(record.id) ? 'set' : 'missing',
    };
  }

  /** Only parsed records leave the host. Writes preserve all other raw data. */
  private readRecords() {
    const stored = this.deps.state.get<unknown>(CONNECTIONS_KEY);
    const entries: unknown[] =
      stored === undefined ? [] : Array.isArray(stored) ? stored : [stored];
    const records = entries.flatMap((entry, index) => {
      const parsed = RecordSchema.safeParse(entry);
      return parsed.success && typeof entry === 'object' && entry !== null
        ? [{ record: parsed.data, raw: entry, index }]
        : [];
    });
    if (records.length < entries.length) {
      this.deps.logger.warn('[Spaces] Ignored invalid connection records', {
        count: entries.length - records.length,
      });
    }
    return { entries, records };
  }

  private writeRecords(records: readonly unknown[]): Promise<void> {
    return this.deps.state.update(CONNECTIONS_KEY, records);
  }

  private enqueue<T>(change: () => Promise<T>): Promise<T> {
    const result = this.changes.then(change, change);
    // degradation-audit: reported - the caller gets the failure from `result`;
    // the queue only waits for the end.
    this.changes = result.catch(() => undefined);
    return result;
  }
}
