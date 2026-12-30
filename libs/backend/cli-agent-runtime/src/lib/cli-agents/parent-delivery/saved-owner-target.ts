import { z } from 'zod';
import {
  hasStateStorageReadiness,
  isAsyncStateStorage,
  isWorkspaceScopedStateStorage,
  type IStateStorage,
} from '@ptah-extension/platform-core';
import {
  compareAckMatches,
  storageCandidates,
  storageForRoot,
} from '../../session-children/session-handoff-ack.storage-candidates';
import {
  HANDOFF_ACK_STORAGE_KEY,
  type HandoffAckRecord,
} from '../../session-children/session-handoff-ack.store';
import type { ParentSessionOwner } from './parent-envelope.schema';

const MAX_HOPS = 64;

function hasLoadFailed(
  storage: IStateStorage,
): storage is IStateStorage & { readonly loadFailed: boolean } {
  return (
    'loadFailed' in storage &&
    typeof (storage as { loadFailed?: unknown }).loadFailed === 'boolean'
  );
}

function unreadableStorageLabel(
  storage: IStateStorage,
  candidate: IStateStorage,
): string {
  if (isWorkspaceScopedStateStorage(storage)) {
    const root = storage
      .getAllWorkspacePaths()
      .find(
        (workspacePath) =>
          storage.getStorageForWorkspace(workspacePath) === candidate,
      );
    if (root) return root;
  }
  return 'default';
}

const HandoffAckRecordSchema = z
  .object({
    predecessorTabId: z.string().min(1),
    predecessorSdkId: z.string().min(1).nullable(),
    predecessorRuntime: z
      .enum(['claude-sdk', 'codex-app-server', 'provider-session'])
      .optional(),
    predecessorQueryToken: z.string().min(1).optional(),
    successorTabId: z.string().min(1),
    successorSdkId: z.string().min(1).nullable(),
    workspaceRoot: z.string().min(1),
    handoffPath: z.string().min(1),
    state: z.enum(['starting', 'recorded', 'closePending', 'closeCompleted']),
    keepPredecessor: z.boolean().optional(),
    runtimeClosePending: z
      .enum(['codex-app-server', 'provider-session'])
      .optional(),
    runtimeCloseSucceeded: z.literal(true).optional(),
    generation: z.number().int().nonnegative().optional(),
  })
  .strict();

const HandoffAckDocumentSchema = z
  .object({ schemaVersion: z.literal(1), records: z.array(z.unknown()) })
  .strict();

/**
 * Reads and validates handoff acknowledgement records across every workspace
 * shard and fallback storage. Throws if any required shard is unavailable,
 * unreadable, or contains invalid data so callers never mistake a missing edge
 * for a terminal owner.
 */
export async function readCompleteHandoffRecords(
  storage: IStateStorage,
): Promise<readonly HandoffAckRecord[]> {
  if (isWorkspaceScopedStateStorage(storage)) {
    for (const root of storage.getAllWorkspacePaths()) {
      if (!storage.getStorageForWorkspace(root)) {
        throw new Error(
          `Handoff acknowledgement workspace storage unavailable for ${root}`,
        );
      }
    }
  }
  const found = new Map<
    string,
    { record: HandoffAckRecord; pinned: boolean }
  >();
  for (const candidate of storageCandidates(storage)) {
    if (hasStateStorageReadiness(candidate)) await candidate.whenReady();
    if (hasLoadFailed(candidate) && candidate.loadFailed) {
      throw new Error(
        `Handoff acknowledgement storage unreadable: ${unreadableStorageLabel(storage, candidate)}`,
      );
    }
    const raw: unknown = isAsyncStateStorage(candidate)
      ? await candidate.getAsync(HANDOFF_ACK_STORAGE_KEY)
      : candidate.get(HANDOFF_ACK_STORAGE_KEY);
    if (raw === undefined) continue;
    const doc = HandoffAckDocumentSchema.safeParse(raw);
    if (!doc.success) {
      throw new Error('Invalid persisted handoff acknowledgement schema');
    }
    for (const entry of doc.data.records) {
      const parsed = HandoffAckRecordSchema.safeParse(entry);
      if (!parsed.success) {
        throw new Error('Invalid handoff acknowledgement record');
      }
      const record: HandoffAckRecord = parsed.data;
      const edgeKey = JSON.stringify([
        record.predecessorTabId,
        record.successorTabId,
      ]);
      const existing = found.get(edgeKey);
      const pinned =
        candidate === storageForRoot(storage, record.workspaceRoot);
      if (!existing || compareAckMatches({ record, pinned }, existing) > 0) {
        found.set(edgeKey, { record, pinned });
      }
    }
  }
  return [...found.values()].map(({ record }) => record);
}

/**
 * The session that may receive a child report whose child has no live record:
 * the saved owner, or the last successor its committed handoffs lead to.
 * `undefined` when that session is not proved; the report must then wait.
 *
 * An SDK session id names one conversation for ever. A tab id names one only
 * inside the process that accepted the report (`tabIsProof`): after a restart
 * another conversation can use the tab. So a successor is addressed by its SDK
 * id, and a handoff that only matches by tab id is no proof after a restart.
 */
export function savedOwnerTarget(
  records: readonly HandoffAckRecord[],
  owner: ParentSessionOwner,
  tabIsProof: boolean,
  lineageComplete = true,
): string | undefined {
  const committed = records.filter((record) => record.state !== 'starting');
  const visited = new Set<string>();
  let { tab, sdk } = owner;
  let tabProved = tabIsProof;
  for (let hop = 0; hop < MAX_HOPS; hop++) {
    const edges = committed.filter((record) =>
      sdk && record.predecessorSdkId
        ? record.predecessorSdkId === sdk
        : record.predecessorTabId === tab,
    );
    if (edges.length === 0) {
      return lineageComplete
        ? (sdk ?? (tabProved ? tab : undefined))
        : undefined;
    }
    const [edge] = edges;
    // Two successors of one session: the records do not tell which one is later.
    if (edges.some((other) => other.successorTabId !== edge.successorTabId))
      return undefined;
    const bySdk = !!sdk && edge.predecessorSdkId === sdk;
    if (!bySdk && !tabProved) return undefined;
    // Not bound yet: the handoff host writes the SDK id once the session has one.
    if (!edge.successorSdkId || visited.has(edge.successorSdkId))
      return undefined;
    visited.add(edge.successorSdkId);
    tab = edge.successorTabId;
    sdk = edge.successorSdkId;
    tabProved = false;
  }
  return undefined;
}
