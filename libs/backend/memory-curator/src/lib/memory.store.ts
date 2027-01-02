import { queueWorkspaceVectors } from './providers/workspace-vector-targets';
import { localSpace } from './scoped-vector-search';
import type {
  MemoryGraphParams,
  MemoryGraphResult,
} from '@ptah-extension/shared';
import { resolveMemoryGraphParams, buildMemoryGraph } from './memory-graph';
/**
 * MemoryStore — typed CRUD over the `memories` and `memory_chunks` tables
 * (plus the `memory_chunks_fts` and `memory_chunks_vec` virtual tables).
 *
 * Uses better-sqlite3's synchronous API exposed by SqliteConnectionService.
 * When `vecExtensionLoaded` is false, vec0 inserts are skipped and search
 * gracefully degrades to BM25-only.
 */
import { inject, injectable } from 'tsyringe';
import { MEMORY_TOKENS } from './di/tokens';
import { MEMORY_IMPORT_QUARANTINE_REASON } from './exchange/memory-import-quarantine';
import type { ISqliteSearchWorker } from './search-worker.port';
import { ulid } from 'ulid';
import { blankToNull } from '@ptah-extension/shared';
import { RpcUserError, TOKENS } from '@ptah-extension/vscode-core';
import type {
  CuratorLogger,
  SqliteDbProvider,
  VecAvailability,
} from './sqlite-reader-deps.types';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  type IMemoryLister,
  type IMemoryOwnerLiveness,
  type IMemoryUsageRecorder,
  type MemoryListPage,
  type MemoryPartition,
} from '@ptah-extension/memory-contracts';
import {
  UNOWNED_ALL_REVISION_KEY,
  partitionCacheScope,
  partitionPredicate,
  partitionRevisionKey,
  revisionKeyForChange,
  type PartitionChange,
  type PartitionRevisionKey,
  type RootMode,
} from './memory-partition';
import {
  PERSISTENCE_TOKENS,
  VectorIndexRegistry,
  VectorIndexReader,
  type Route,
  type IEmbedder,
} from '@ptah-extension/persistence-sqlite';
import {
  chunkId,
  memoryId,
  type ChunkInsert,
  type Memory,
  type MemoryChunk,
  type MemoryId,
  type MemoryInsert,
  type MemoryKind,
  type MemoryListResponse,
  type MemoryStatsResponse,
  type MemoryTier,
  type MemoryType,
  type QuarantinedMemoryPage,
} from './memory.types';
import {
  salienceRankExpression,
  salienceRankOrderBy,
} from './salience-ranking';

/** Most ids one `restoreQuarantined` call accepts; the rest are dropped. */
const RESTORE_ID_CAP = 500;

/** Today's ordinary scope for a root argument: unowned rows only. */
function unowned(root: string | null | undefined): MemoryPartition {
  return { kind: 'unowned', root };
}

/** Every unowned row; the default partition of the by-id reads and mutations. */
const UNOWNED_ANY_ROOT: MemoryPartition = unowned(undefined);

/**
 * A bot caller of a store mutation: the partition it may touch and the bot
 * whose liveness is checked inside the write transaction. `AdmittedBotAccess`
 * fits this shape structurally. Omitted = the ordinary (unowned) caller.
 */
export interface PartitionPrincipal {
  readonly partition: MemoryPartition;
  readonly principalBotId: string;
}

/** Input of {@link MemoryStore.upsertInPartitionTx}. */
export interface PreparedPartitionUpsert {
  readonly insert: MemoryInsert;
  readonly chunks: readonly Omit<ChunkInsert, 'memoryId'>[];
  /** Which same-subject, same-tier rows of the partition this write replaces. */
  isMatch(existing: Memory): boolean;
  /** True when the single match already holds this content: nothing is written. */
  isUnchanged(existing: Memory): boolean;
}

export interface PartitionUpsertResult {
  readonly status: 'unchanged' | 'replaced' | 'inserted';
  readonly id: MemoryId;
}

/** The owner and root a write to `p` lands in. */
function changeForPartition(p: MemoryPartition): PartitionChange {
  switch (p.kind) {
    case 'owned':
      return { ownerBotId: p.ownerBotId, root: p.root };
    case 'workspace':
      return { ownerBotId: null, root: p.root };
    case 'unowned':
      return { ownerBotId: null, root: p.root ?? null };
  }
}

/** A prepared memory row plus what its chunk inserts need. */
interface InsertRow {
  readonly id: MemoryId;
  readonly now: number;
  readonly params: Record<string, unknown>;
  readonly concepts: readonly string[];
  /** `memory_chunks.owned`: must equal the parent's ownership (0088 trigger). */
  readonly owned: 0 | 1;
}

interface MemoryRow {
  id: string;
  session_id: string | null;
  workspace_root: string | null;
  tier: MemoryTier;
  kind: Memory['kind'];
  subject: string | null;
  content: string;
  source_message_ids: string | null;
  salience: number;
  decay_rate: number;
  hits: number;
  pinned: number;
  created_at: number;
  updated_at: number;
  last_used_at: number;
  expires_at: number | null;
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  next_steps: string | null;
  type: MemoryType;
  concepts_json: string;
  files_json: string;
}

interface ChunkRow {
  id: string;
  memory_id: string;
  ord: number;
  text: string;
  token_count: number;
  created_at: number;
}

export interface MemoryRebuildCoordinator {
  ensure(kind: 'memory', reason: 'manual'): Promise<void>;
}

interface ChunkEmbeddings {
  route: Route | null;
  vectors: readonly Float32Array[];
}

function parseStringArrayJson(
  raw: string | null | undefined,
): readonly string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed))
      return parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    // degradation-audit: optional-capability - pure row parser; a malformed
    // JSON column reads as an empty list, the same as an absent one.
    return [];
  }
  return [];
}

/**
 * Union an existing row's `source_message_ids` JSON column with a merge
 * pass's drained ids, de-duplicated, existing ids first (TASK_2026_2561,
 * finding A on the merge path).
 */
function mergeSourceMessageIds(
  existingJson: string | null,
  additional: readonly string[],
): readonly string[] {
  let existing: readonly string[] = [];
  if (existingJson) {
    const parsed = JSON.parse(existingJson);
    if (Array.isArray(parsed))
      existing = parsed.filter((x) => typeof x === 'string');
  }
  if (additional.length === 0) return existing;
  const seen = new Set(existing);
  const merged = [...existing];
  for (const id of additional) {
    if (!seen.has(id)) {
      seen.add(id);
      merged.push(id);
    }
  }
  return merged;
}

function rowToMemory(row: MemoryRow): Memory {
  let sourceMessageIds: readonly string[] = [];
  if (row.source_message_ids) {
    const parsed = JSON.parse(row.source_message_ids);
    if (Array.isArray(parsed))
      sourceMessageIds = parsed.filter((x) => typeof x === 'string');
  }
  return {
    id: memoryId(row.id),
    sessionId: row.session_id,
    workspaceRoot: row.workspace_root,
    tier: row.tier,
    kind: row.kind,
    subject: row.subject,
    content: row.content,
    sourceMessageIds,
    salience: row.salience,
    decayRate: row.decay_rate,
    hits: row.hits,
    pinned: row.pinned !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    expiresAt: row.expires_at,
    request: row.request,
    investigated: row.investigated,
    learned: row.learned,
    completed: row.completed,
    nextSteps: row.next_steps,
    type: row.type ?? 'discovery',
    concepts: parseStringArrayJson(row.concepts_json),
    files: parseStringArrayJson(row.files_json),
  };
}

function rowToChunk(row: ChunkRow): MemoryChunk {
  return {
    id: chunkId(row.id),
    memoryId: memoryId(row.memory_id),
    ord: row.ord,
    text: row.text,
    tokenCount: row.token_count,
    createdAt: row.created_at,
  };
}

@injectable()
export class MemoryStore implements IMemoryLister, IMemoryUsageRecorder {
  /**
   * Write generations of the unowned rows, keyed by root (see
   * `revisionKeyForChange`), plus the aggregate `UNOWNED_ALL_REVISION_KEY`
   * that every unowned change advances once per call.
   */
  private readonly unownedCounts = new Map<string, number>();
  /** Write generations of owned rows, keyed by `JSON.stringify([botId, root])`. */
  private readonly ownedCounts = new Map<string, number>();
  /** Suppresses repeated per-chunk WARN logs once the embedder is known-dead. */
  private embedderWarnedOnce = false;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: CuratorLogger,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: SqliteDbProvider,
    @inject(PERSISTENCE_TOKENS.EMBEDDER) private readonly embedder: IEmbedder,
    @inject(PERSISTENCE_TOKENS.VEC_STATUS)
    private readonly vecStatus: VecAvailability,
    @inject(MEMORY_TOKENS.SQLITE_SEARCH_WORKER, { isOptional: true })
    private readonly searchWorker: ISqliteSearchWorker | null = null,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS, { isOptional: true })
    private readonly liveness: IMemoryOwnerLiveness | null = null,
    @inject('memory.reembedCoordinator', { isOptional: true })
    private readonly coordinator: MemoryRebuildCoordinator | null = null,
  ) {}

  /** `partition` absent = the ordinary unowned graph of the params' root. */
  async graphSnapshot(
    params: MemoryGraphParams,
    deadlineMs?: number,
    partition?: MemoryPartition,
  ): Promise<MemoryGraphResult> {
    const resolved = resolveMemoryGraphParams(params);
    if (this.searchWorker) {
      const result = await this.searchWorker.graphMemories(
        resolved,
        deadlineMs,
        partition,
      );
      if (result !== null) return result;
      // A worker that used the whole deadline timed out. The fallback is
      // synchronous database work on this thread, so it must not start after
      // the deadline: the caller gets a recoverable error.
      if (deadlineMs !== undefined && performance.now() >= deadlineMs) {
        this.logger.warn('[memory-graph] worker timed out; no graph fallback');
        throw new RpcUserError(
          'The memory graph took too long to load.',
          'PERSISTENCE_UNAVAILABLE',
        );
      }
      this.logger.warn(
        '[memory-graph] worker unavailable; using graph fallback',
      );
    }
    // The fallback reads no vectors (`semantic: false`): one bounded SELECT of
    // at most MEMORY_GRAPH_LIMITS.maxNodes rows plus linear chain edges. It
    // runs only when no worker exists or the worker refused the request
    // before the deadline.
    return buildMemoryGraph(this.connection.db, {
      params: resolved,
      semantic: false,
      partition,
    });
  }

  listSnapshot(
    workspaceRoot: string,
    limit: number,
    partition?: MemoryPartition,
  ): Promise<MemoryListPage> {
    return this.searchWorker
      ? this.searchWorker.listMemories(workspaceRoot, limit, partition)
      : Promise.resolve(
          this.listAll(workspaceRoot, undefined, limit, 0, partition),
        );
  }

  getChunksAsync(
    id: MemoryId,
    partition?: MemoryPartition,
  ): Promise<readonly MemoryChunk[]> {
    return this.searchWorker
      ? this.searchWorker.getChunks(id, partition)
      : Promise.resolve(this.getChunks(id, partition));
  }

  /**
   * Returns the current write generation of the unowned rows of a workspace
   * root. The empty string returns the unowned aggregate, which advances on
   * every unowned write. Owned writes never move these counters (F7).
   * Used by MemorySearchService to build cache keys.
   */
  getWriteCounter(workspaceRoot: string): number {
    const key = workspaceRoot === '' ? UNOWNED_ALL_REVISION_KEY : workspaceRoot;
    return this.unownedCounts.get(key) ?? 0;
  }

  /**
   * The write generation of the rows `p` reads under `mode`. A `workspace`
   * partition shares the counter of the unowned rows of its root; an `owned`
   * partition has its own counter, which unowned writes never move.
   */
  getPartitionRevision(p: MemoryPartition, mode: RootMode): number {
    return this.readCounter(partitionRevisionKey(partitionCacheScope(p, mode)));
  }

  /**
   * Invalidate search-cache generations after committed writes. Each change
   * advances its own key; the unowned aggregate advances exactly once per call
   * when any change is unowned, because all-workspace searches key on it.
   */
  markPartitionsChanged(changes: Iterable<PartitionChange>): void {
    let unownedChanged = false;
    for (const change of changes) {
      this.incrementCounter(revisionKeyForChange(change));
      if (change.ownerBotId === null) unownedChanged = true;
    }
    if (unownedChanged) {
      this.incrementCounter({ map: 'unowned', key: UNOWNED_ALL_REVISION_KEY });
    }
  }

  /** Unowned form of {@link markPartitionsChanged}: one change per root. */
  markWorkspacesChanged(roots: Iterable<string | null>): void {
    const changes: PartitionChange[] = [];
    for (const root of roots) changes.push({ ownerBotId: null, root });
    this.markPartitionsChanged(changes);
  }

  private readCounter(k: PartitionRevisionKey): number {
    const map = k.map === 'owned' ? this.ownedCounts : this.unownedCounts;
    return map.get(k.key) ?? 0;
  }

  private incrementCounter(k: PartitionRevisionKey): void {
    const map = k.map === 'owned' ? this.ownedCounts : this.unownedCounts;
    map.set(k.key, (map.get(k.key) ?? 0) + 1);
  }

  /**
   * Fails closed unless the principal (and, for an owned partition, its owner)
   * is a live bot. Call it as the first statement inside the write
   * transaction, so a tombstone committed before it is always seen. A missing
   * liveness binding refuses every bot write. No-op for the ordinary caller.
   */
  private assertPrincipalLive(access: PartitionPrincipal | undefined): void {
    if (access === undefined) return;
    if (this.liveness === null) {
      throw new MemoryOwnershipError(
        'MEMORY_UNAVAILABLE',
        'Bot memory is unavailable: no owner liveness check is bound',
      );
    }
    const bots = [access.principalBotId];
    if (
      access.partition.kind === 'owned' &&
      access.partition.ownerBotId !== access.principalBotId
    ) {
      bots.push(access.partition.ownerBotId);
    }
    for (const botId of bots) {
      if (!this.liveness.isLive(botId)) {
        throw new MemoryOwnershipError(
          'OWNER_NOT_LIVE',
          'The bot that owns this memory operation is no longer live',
        );
      }
    }
  }

  /**
   * Fails closed when an ordinary (access-less) write names a session that
   * has bot provenance (any `bot_session_provenance` row: active, aliased or
   * refused). A session can become a bot session (a re-key commit) while an
   * ordinary pass waits or runs; its content must never land as unowned
   * memory. Call it inside the write transaction, beside
   * {@link assertPrincipalLive}, so a provenance row committed before it is
   * always seen. One primary-key lookup; no-op for a bot caller (its
   * partition already fixes the owner) and for a write with no session.
   */
  private assertOrdinarySession(
    access: PartitionPrincipal | undefined,
    sessionId: string | null | undefined,
  ): void {
    if (access !== undefined) return;
    const id = blankToNull(sessionId);
    if (id === null) return;
    const row = this.connection.db
      .prepare(
        `SELECT 1 AS hit FROM bot_session_provenance WHERE session_id = ?`,
      )
      .get(id) as { hit?: number } | undefined;
    if (row?.hit === 1) {
      throw new MemoryOwnershipError(
        'OWNER_CONTEXT_MISSING',
        'An ordinary memory write names a session with bot provenance',
      );
    }
  }

  /**
   * Runs `work` for a mutation. The ordinary caller runs it as today; a bot
   * caller runs it in one transaction that checks liveness first.
   */
  private inPrincipalTx<T>(
    access: PartitionPrincipal | undefined,
    work: () => T,
  ): T {
    if (access === undefined) return work();
    const txn = this.connection.db.transaction((() => {
      this.assertPrincipalLive(access);
      return work();
    }) as (...args: unknown[]) => unknown) as unknown as () => T;
    return txn();
  }

  /**
   * The partition a new row lands in. A bot caller's partition fixes the
   * owner and the root; an `insert.workspaceRoot` that names another root is
   * refused (`ROOT_RULE_VIOLATION`) instead of silently moved.
   */
  private resolveInsertTarget(
    insert: MemoryInsert,
    access: PartitionPrincipal | undefined,
  ): PartitionChange {
    if (access === undefined) {
      return { ownerBotId: null, root: insert.workspaceRoot ?? null };
    }
    const p = access.partition;
    // Validates a blank bot id or root before anything is computed.
    partitionPredicate(p, 'id', '');
    if (p.kind === 'unowned') {
      const root = insert.workspaceRoot ?? null;
      if (p.root !== undefined && p.root !== root) {
        throw new MemoryOwnershipError(
          'ROOT_RULE_VIOLATION',
          'The memory root does not match the partition root',
        );
      }
      return { ownerBotId: null, root };
    }
    if (insert.workspaceRoot !== undefined && insert.workspaceRoot !== p.root) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'The memory root does not match the partition root',
      );
    }
    return changeForPartition(p);
  }

  /**
   * Insert a Memory + its chunks atomically. Embeddings are computed if vec is
   * available. A bot caller (`access`) writes into its partition: the owner
   * and root come from the partition, and liveness is checked inside the
   * transaction, after the embedding await.
   */
  async insertMemoryWithChunks(
    insert: MemoryInsert,
    chunks: readonly Omit<ChunkInsert, 'memoryId'>[],
    access?: PartitionPrincipal,
  ): Promise<MemoryId> {
    const target = this.resolveInsertTarget(insert, access);
    const row = this.buildInsertRow(insert, target);
    const embeddings = await this.embedChunks(chunks);
    const txn = this.connection.db.transaction((() => {
      this.assertPrincipalLive(access);
      this.assertOrdinarySession(access, insert.sessionId);
      this.writeInsertRow(row, chunks, embeddings);
      return row.id;
    }) as (...args: unknown[]) => unknown) as unknown as () => MemoryId;
    try {
      const result = txn();
      this.markPartitionsChanged([target]);
      return result;
    } catch (err: unknown) {
      this.connection.handleFatalWriteError(err);
      throw err;
    }
  }

  /**
   * Replace-or-insert one memory inside `partition` (bot curation). Chunk
   * embeddings are computed first; then one transaction checks liveness, reads
   * the same-subject, same-tier rows of the partition, keeps those
   * `prepared.isMatch` accepts, and either returns `'unchanged'` (exactly one
   * match that `isUnchanged` accepts), or deletes every match and inserts the
   * new row (`'replaced'` / `'inserted'`). A tombstone committed during the
   * embedding await makes the call throw `OWNER_NOT_LIVE` with nothing written.
   */
  async upsertInPartitionTx(
    partition: MemoryPartition,
    principalBotId: string,
    prepared: PreparedPartitionUpsert,
  ): Promise<PartitionUpsertResult> {
    const access: PartitionPrincipal = { partition, principalBotId };
    const target = this.resolveInsertTarget(prepared.insert, access);
    const row = this.buildInsertRow(prepared.insert, target);
    const embeddings = await this.embedChunks(prepared.chunks);
    const subject = blankToNull(prepared.insert.subject);
    const pred = partitionPredicate(partition, 'id', '');
    const db = this.connection.db;
    const txn = db.transaction(((): PartitionUpsertResult => {
      this.assertPrincipalLive(access);
      const matches =
        subject === null
          ? []
          : this.findBySubjectAndTier(
              subject,
              prepared.insert.tier,
              partition,
            ).filter((m) => prepared.isMatch(m));
      if (matches.length === 1 && prepared.isUnchanged(matches[0])) {
        return { status: 'unchanged', id: matches[0].id };
      }
      const deleteStmt = db.prepare(
        `DELETE FROM memories WHERE id = ? AND (${pred.sql})`,
      );
      for (const m of matches) deleteStmt.run(m.id, ...pred.params);
      if (matches.length) this.markDeletion();
      this.writeInsertRow(row, prepared.chunks, embeddings);
      return {
        status: matches.length > 0 ? 'replaced' : 'inserted',
        id: row.id,
      };
    }) as (
      ...args: unknown[]
    ) => unknown) as unknown as () => PartitionUpsertResult;
    let result: PartitionUpsertResult;
    try {
      result = txn();
    } catch (err: unknown) {
      this.connection.handleFatalWriteError(err);
      throw err;
    }
    if (result.status !== 'unchanged') this.markPartitionsChanged([target]);
    return result;
  }

  /** The bound parameters of one new `memories` row in `target`. */
  private buildInsertRow(
    insert: MemoryInsert,
    target: PartitionChange,
  ): InsertRow {
    const now = Date.now();
    const id = memoryId(ulid());
    const sourceJson = JSON.stringify(insert.sourceMessageIds ?? []);
    const conceptsArr = insert.concepts ?? [];
    const filesArr = insert.files ?? [];
    const params: Record<string, unknown> = {
      id,
      owner_bot_id: target.ownerBotId,
      // `''` is not a session id — the branded `SessionId` is a UUID — so a
      // blank string arriving here is an upstream defect, not a scope. Stored
      // verbatim it becomes a third state: a row attributed to "the empty
      // session", which reads back as legitimately scoped and collides with
      // every other row that shared the same defect. `NULL` is the value this
      // column already has for "this memory has no session", and it is the
      // honest one — and better-sqlite3 cannot bind `undefined` at all, which
      // is why this bind takes the `null` form of the shared primitive.
      session_id: blankToNull(insert.sessionId),
      workspace_root: target.root,
      tier: insert.tier,
      kind: insert.kind,
      // Subject equality is the curator's merge identity. Normalize it at the
      // write boundary so future rows cannot become unreachable solely because
      // an extractor returned surrounding whitespace.
      subject: blankToNull(insert.subject),
      content: insert.content,
      source_message_ids: sourceJson,
      salience: insert.salience ?? 0,
      decay_rate: insert.decayRate ?? 0.01,
      hits: 0,
      pinned: insert.pinned ? 1 : 0,
      created_at: now,
      updated_at: now,
      last_used_at: now,
      archived_at: insert.tier === 'archival' ? now : null,
      expires_at: insert.expiresAt ?? null,
      request: insert.request ?? null,
      investigated: insert.investigated ?? null,
      learned: insert.learned ?? null,
      completed: insert.completed ?? null,
      next_steps: insert.nextSteps ?? null,
      type: insert.type ?? 'discovery',
      concepts_json: JSON.stringify(conceptsArr),
      files_json: JSON.stringify(filesArr),
    };
    if (insert.quarantine) {
      params['quarantined_at'] = now;
      params['quarantine_reason'] = insert.quarantine.reason;
    }
    return {
      id,
      now,
      params,
      concepts: conceptsArr,
      owned: target.ownerBotId === null ? 0 : 1,
    };
  }

  private memoryRoute(): Route | null {
    if (!this.embedder.modelId) return null;
    return new VectorIndexReader(this.connection.db).lookup(
      localSpace(this.embedder),
      'memory',
    );
  }

  // A resolved local table includes the cascading delete trigger.
  private markDeletion(): void {
    const route = this.memoryRoute();
    if (
      route &&
      !(
        this.vecStatus.available &&
        new VectorIndexReader(this.connection.db).resolve(route)
      )
    )
      new VectorIndexRegistry(this.connection.db).markDirty(route.namespaceId, {
        sourceKey: 'deleted',
        sourceRevision: ulid(),
      });
  }

  private async embedChunks(
    chunks: readonly Omit<ChunkInsert, 'memoryId'>[],
  ): Promise<ChunkEmbeddings> {
    const route = this.memoryRoute();
    const vectors: Float32Array[] = [];
    if (this.vecStatus.available) {
      for (let i = 0; i < chunks.length; i += 32) {
        const texts = chunks.slice(i, i + 32).map((c) => c.text);
        const batch = await this.embedderEmbed(texts);
        if (batch.length !== texts.length) break;
        vectors.push(...batch);
      }
    }
    return { route, vectors };
  }

  /** Writes one prepared row, its concepts, chunks and vectors. Call inside a transaction. */
  private writeInsertRow(
    row: InsertRow,
    chunks: readonly Omit<ChunkInsert, 'memoryId'>[],
    embeddings: ChunkEmbeddings,
  ): void {
    const db = this.connection.db;
    // One statement, so a quarantined row is never active, not even briefly.
    const quarantined = 'quarantined_at' in row.params;
    db.prepare(
      `INSERT INTO memories (id, owner_bot_id, session_id, workspace_root, tier, kind, subject, content,
         source_message_ids, salience, decay_rate, hits, pinned,
         created_at, updated_at, last_used_at, archived_at, expires_at,
         request, investigated, learned, completed, next_steps,
         type, concepts_json, files_json${quarantined ? ', quarantined_at, quarantine_reason' : ''})
       VALUES (@id, @owner_bot_id, @session_id, @workspace_root, @tier, @kind, @subject, @content,
         @source_message_ids, @salience, @decay_rate, @hits, @pinned,
         @created_at, @updated_at, @last_used_at, @archived_at, @expires_at,
         @request, @investigated, @learned, @completed, @next_steps,
         @type, @concepts_json, @files_json${quarantined ? ', @quarantined_at, @quarantine_reason' : ''})`,
    ).run(row.params);
    const insertConceptStmt = db.prepare(
      `INSERT INTO memory_concepts_fts(memory_id, concept) VALUES (?, ?)`,
    );
    for (const concept of row.concepts) {
      if (typeof concept === 'string' && concept.length > 0) {
        insertConceptStmt.run(row.id, concept);
      }
    }
    this.writeChunks(
      row.id,
      chunks.map((c, i) => ({ ...c, index: i })),
      embeddings,
      row.now,
      row.owned,
    );
  }

  /**
   * Inserts chunks (with their vectors when one of the right size exists).
   * `owned` must equal the parent's ownership: the 0088 trigger refuses any
   * other value. Call inside a transaction.
   */
  private writeChunks(
    memory: MemoryId,
    chunks: ReadonlyArray<{
      readonly ord: number;
      readonly text: string;
      readonly tokenCount: number;
      readonly index: number;
    }>,
    embeddings: ChunkEmbeddings,
    now: number,
    owned: 0 | 1,
  ): void {
    const db = this.connection.db;
    const insertChunkStmt = db.prepare(
      `INSERT INTO memory_chunks (id, memory_id, ord, text, token_count, created_at, owned)
       VALUES (@id, @memory_id, @ord, @text, @token_count, @created_at, @owned)`,
    );
    const route = this.memoryRoute();
    const handle =
      this.vecStatus.available &&
      embeddings.route &&
      new VectorIndexReader(db).resolve(embeddings.route);
    const insertVecStmt =
      handle && handle.kind === 'memory'
        ? db.prepare(
            `INSERT INTO ${handle.table}(rowid,embedding) VALUES (?,?)`,
          )
        : null;
    const registry = new VectorIndexRegistry(db);
    const fetchRowidStmt = db.prepare(
      `SELECT rowid AS rowid FROM memory_chunks WHERE id = ?`,
    );
    const inserted: string[] = [];
    for (const c of chunks) {
      const cid = chunkId(ulid());
      inserted.push(cid);
      insertChunkStmt.run({
        id: cid,
        memory_id: memory,
        ord: c.ord,
        text: c.text,
        token_count: c.tokenCount,
        created_at: now,
        owned,
      });
      if (insertVecStmt) {
        const vec = embeddings.vectors[c.index];
        if (
          vec &&
          vec.length === this.embedder.dim &&
          vec.byteLength === this.embedder.dim * 4 &&
          vec.every(Number.isFinite)
        ) {
          const found = fetchRowidStmt.get(cid) as
            { rowid: number } | undefined;
          if (found) {
            insertVecStmt.run(
              BigInt(found.rowid),
              Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength),
            );
            continue;
          }
        }
      }
      if (route)
        registry.markDirty(route.namespaceId, {
          sourceKey: cid,
          sourceRevision: ulid(),
        });
    }
    queueWorkspaceVectors(db, 'memory', inserted, memory);
  }

  private async embedderEmbed(
    texts: readonly string[],
  ): Promise<Float32Array[]> {
    try {
      return await this.embedder.embed(texts, { inputType: 'document' });
    } catch (err) {
      // degradation-audit: reported - logged at warn once per process
      // (embedderWarnedOnce); chunks are stored without vectors.
      if (!this.embedderWarnedOnce) {
        this.embedderWarnedOnce = true;
        this.logger.warn(
          '[memory-curator] embedder unavailable; chunks will be stored without vectors pending repair',
          {
            error: err instanceof Error ? err.message : String(err),
          },
        );
      }
      return [];
    }
  }

  /**
   * Raw identity lookup inside `partition` (default: any unowned row). An id
   * of another partition reads as missing.
   */
  getById(
    id: MemoryId,
    partition: MemoryPartition = UNOWNED_ANY_ROOT,
  ): Memory | null {
    const pred = partitionPredicate(partition, 'id', '');
    const row = this.connection.db
      .prepare(`SELECT * FROM memories WHERE id = ? AND (${pred.sql})`)
      .get(id, ...pred.params) as MemoryRow | undefined;
    return row ? rowToMemory(row) : null;
  }

  /**
   * Content-facing lookup by id: a quarantined row reads as missing. `getById`
   * stays the raw identity lookup for callers that already filtered in SQL.
   */
  getActiveById(
    id: MemoryId,
    partition: MemoryPartition = UNOWNED_ANY_ROOT,
  ): Memory | null {
    const pred = partitionPredicate(partition, 'id', '');
    const row = this.connection.db
      .prepare(
        `SELECT * FROM memories WHERE id = ? AND quarantined_at IS NULL AND (${pred.sql})`,
      )
      .get(id, ...pred.params) as MemoryRow | undefined;
    return row ? rowToMemory(row) : null;
  }

  /**
   * The id when `id` names an active (not quarantined) row in exactly
   * `workspaceRoot` (`null` = the unscoped rows), else `null`. The curator
   * checks a resolver-chosen merge target through this before appending to it.
   * `partition` (default: unowned) also has to hold the row.
   */
  getMergeTarget(
    id: MemoryId,
    workspaceRoot: string | null,
    partition: MemoryPartition = UNOWNED_ANY_ROOT,
  ): MemoryId | null {
    const pred = partitionPredicate(partition, 'id', '');
    const row = this.connection.db
      .prepare(
        `SELECT id FROM memories WHERE id = ? AND workspace_root IS ? AND quarantined_at IS NULL AND (${pred.sql})`,
      )
      .get(id, workspaceRoot, ...pred.params) as { id: string } | undefined;
    return row ? memoryId(row.id) : null;
  }

  /** Same-subject, same-tier rows of `partition` (default: every unowned root). */
  findBySubjectAndTier(
    subject: string,
    tier: MemoryTier,
    partition: MemoryPartition = UNOWNED_ANY_ROOT,
  ): readonly Memory[] {
    const pred = partitionPredicate(partition, 'exact', '');
    const rows = this.connection.db
      .prepare(
        `SELECT * FROM memories WHERE subject = ? AND tier = ? AND (${pred.sql}) ORDER BY created_at ASC`,
      )
      .all(subject, tier, ...pred.params) as MemoryRow[];
    return rows.map(rowToMemory);
  }

  /**
   * The unowned rows of one scope, tier and kind that an import may duplicate,
   * active or quarantined. `workspaceRoot: null` is the unscoped rows. A `null`
   * subject matches rows without one; text matches trimmed and without ASCII
   * case.
   */
  listForDuplicateCheck(filter: {
    readonly workspaceRoot: string | null;
    readonly tier: MemoryTier;
    readonly kind: MemoryKind;
    readonly subjects: readonly (string | null)[];
  }): ReadonlyArray<{ id: string; subject: string | null; content: string }> {
    const pred = partitionPredicate(unowned(filter.workspaceRoot), 'exact', '');
    const named = filter.subjects.filter((s) => s !== null);
    return this.connection.db
      .prepare(
        `SELECT id, subject, content FROM memories
          WHERE tier = ? AND kind = ? AND (${pred.sql})
            AND ((? AND subject IS NULL)
              OR TRIM(LOWER(subject)) IN
                 (SELECT TRIM(LOWER(value)) FROM json_each(?)))`,
      )
      .all(
        filter.tier,
        filter.kind,
        ...pred.params,
        named.length < filter.subjects.length ? 1 : 0,
        JSON.stringify(named),
      ) as Array<{ id: string; subject: string | null; content: string }>;
  }

  /**
   * Merge candidates for a set of draft subjects, matched on lowercased
   * subject across the WHOLE workspace.
   *
   * The curator used to read the 200 highest-ranked rows and filter them by
   * exact, case-sensitive subject equality. In a 36k-row workspace that horizon
   * holds only the last few days, so a subject older than that produced no
   * candidate and the draft was stored as a new singleton: 98.3 percent of rows
   * were singletons when measured (TASK_2026_471 forensics). The ranking still
   * decides WHICH rows come back, it no longer decides which rows are eligible.
   */
  findMergeCandidates(
    subjects: readonly string[],
    workspaceRoot: string | null,
    perSubjectLimit = 5,
    totalLimit = 50,
    partition: MemoryPartition = UNOWNED_ANY_ROOT,
  ): ReadonlyArray<{ id: string; subject: string | null; content: string }> {
    const pred = partitionPredicate(partition, 'id', 'm');
    const keys = [
      ...new Set(
        subjects.map((s) => s.trim().toLowerCase()).filter((s) => s.length > 0),
      ),
    ];
    if (keys.length === 0 || perSubjectLimit <= 0 || totalLimit <= 0) return [];
    const placeholders = keys.map(() => '?').join(',');
    return this.connection.db
      .prepare(
        `WITH candidates AS (
           SELECT m.id AS id,
                  m.subject AS subject,
                  m.content AS content,
                   TRIM(LOWER(m.subject)) AS subject_key,
                  ${salienceRankExpression('?')} AS rank_score
           FROM memories m
           WHERE m.workspace_root IS ?
             AND m.subject IS NOT NULL
              AND TRIM(LOWER(m.subject)) IN (${placeholders})
             AND m.quarantined_at IS NULL
             AND (${pred.sql})
         ), ranked AS (
           SELECT id,
                  subject,
                  content,
                  rank_score,
                  ROW_NUMBER() OVER (
                    PARTITION BY subject_key
                    ORDER BY rank_score DESC, id DESC
                  ) AS subject_rank
           FROM candidates
         )
         SELECT id, subject, content
         FROM ranked
         WHERE subject_rank <= ?
         ORDER BY rank_score DESC, id DESC
         LIMIT ?`,
      )
      .all(
        Date.now(),
        workspaceRoot,
        ...keys,
        ...pred.params,
        perSubjectLimit,
        totalLimit,
      ) as Array<{
      id: string;
      subject: string | null;
      content: string;
    }>;
  }

  list(
    filter: {
      workspaceRoot?: string | null;
      tier?: MemoryTier;
      limit?: number;
      offset?: number;
    } = {},
    partition: MemoryPartition = unowned(filter.workspaceRoot),
  ): MemoryListResponse {
    const pred = partitionPredicate(partition, 'exact', '');
    const where: string[] = ['quarantined_at IS NULL', `(${pred.sql})`];
    const params: unknown[] = [...pred.params];
    if (filter.tier) {
      where.push('tier = ?');
      params.push(filter.tier);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    const limit = Math.max(1, Math.min(500, filter.limit ?? 100));
    const offset = Math.max(0, filter.offset ?? 0);
    const totalRow = this.connection.db
      .prepare(`SELECT COUNT(*) AS n FROM memories ${whereSql}`)
      .get(...params) as { n: number } | undefined;
    const rows = this.connection.db
      .prepare(
        `SELECT m.* FROM memories m ${whereSql} ${salienceRankOrderBy('?')} LIMIT ? OFFSET ?`,
      )
      .all(...params, Date.now(), limit, offset) as MemoryRow[];
    return {
      memories: rows.map(rowToMemory),
      total: totalRow?.n ?? rows.length,
    };
  }

  /**
   * Prompt-cache revision: the unowned aggregate write generation, which
   * advances on every committed unowned memory write in this process.
   */
  getRevision(): number {
    return this.getWriteCounter('');
  }

  /**
   * IMemoryLister implementation — read-only list for cross-layer consumers.
   * Returns a page of memories with a total count for pagination, sorted by ranking salience.
   */
  listAll(
    workspaceRoot?: string,
    tier?: string,
    limit = 50,
    offset = 0,
    // A blank root lists every root, as before.
    partition: MemoryPartition = unowned(workspaceRoot || undefined),
  ): MemoryListPage {
    const pred = partitionPredicate(partition, 'exact', '');
    const conditions: string[] = ['quarantined_at IS NULL', `(${pred.sql})`];
    const params: unknown[] = [...pred.params];
    if (tier) {
      conditions.push('tier = ?');
      params.push(tier);
    }
    const where = `WHERE ${conditions.join(' AND ')}`;
    const clampedLimit = Math.max(1, Math.min(500, limit));
    const clampedOffset = Math.max(0, offset);
    const rows = this.connection.db
      .prepare(
        `SELECT m.id, m.subject, m.content, m.tier, m.kind, m.salience, m.created_at FROM memories m ${where} ${salienceRankOrderBy('?')} LIMIT ? OFFSET ?`,
      )
      .all(...params, Date.now(), clampedLimit, clampedOffset) as Array<{
      id: string;
      subject: string | null;
      content: string;
      tier: string;
      kind: string;
      salience: number;
      created_at: number;
    }>;
    const countRow = this.connection.db
      .prepare(`SELECT COUNT(*) as n FROM memories ${where}`)
      .get(...params) as { n: number } | undefined;
    return {
      memories: rows.map((r) => ({
        id: r.id,
        subject: r.subject,
        content: r.content,
        tier: r.tier,
        kind: r.kind,
        salience: r.salience,
        createdAt: r.created_at,
      })),
      total: countRow?.n ?? rows.length,
    };
  }

  /** Chunks of a memory of `partition` (default: any unowned row). */
  getChunks(
    id: MemoryId,
    partition: MemoryPartition = UNOWNED_ANY_ROOT,
  ): readonly MemoryChunk[] {
    const pred = partitionPredicate(partition, 'id', 'm');
    const rows = this.connection.db
      .prepare(
        `SELECT c.id, c.memory_id, c.ord, c.text, c.token_count, c.created_at
           FROM memory_chunks c JOIN memories m ON m.id = c.memory_id
          WHERE c.memory_id = ? AND (${pred.sql})
          ORDER BY c.ord ASC`,
      )
      .all(id, ...pred.params) as ChunkRow[];
    return rows.map(rowToChunk);
  }

  /**
   * Set the pinned flag of an active row. Returns `true` when an active row
   * matched (SQLite counts a matched row even when `pinned` already held the
   * value), `false` for a missing or quarantined id, whose state stays frozen.
   * Callers must report `false` as a failed mutation, never as success.
   * Only a row of the caller's partition (`access`, default unowned) matches.
   */
  setPinned(
    id: MemoryId,
    pinned: boolean,
    access?: PartitionPrincipal,
  ): boolean {
    const partition = access?.partition ?? UNOWNED_ANY_ROOT;
    const pred = partitionPredicate(partition, 'id', '');
    const { change, matched } = this.inPrincipalTx(access, () => {
      const found = this.lookupPartition(id, partition);
      const result = this.connection.db
        .prepare(
          `UPDATE memories SET pinned = ?, updated_at = ? WHERE id = ? AND quarantined_at IS NULL AND (${pred.sql})`,
        )
        .run(pinned ? 1 : 0, Date.now(), id, ...pred.params);
      return { change: found, matched: Number(result.changes) > 0 };
    });
    if (matched && change) this.markPartitionsChanged([change]);
    return matched;
  }

  /** Deletes a row of the caller's partition (`access`, default unowned). */
  forget(id: MemoryId, access?: PartitionPrincipal): void {
    const partition = access?.partition ?? UNOWNED_ANY_ROOT;
    const pred = partitionPredicate(partition, 'id', '');
    const change = this.connection.db.transaction(() => {
      if (access) this.assertPrincipalLive(access);
      const found = this.lookupPartition(id, partition);
      this.connection.db
        .prepare(`DELETE FROM memories WHERE id = ? AND (${pred.sql})`)
        .run(id, ...pred.params);
      if (found) this.markDeletion();
      return found;
    })();
    // The in-memory cache generation advances only after a successful commit.
    if (change) this.markPartitionsChanged([change]);
  }

  /**
   * Delete all memory rows whose subject starts with `prefix` and matches workspaceRoot.
   * Used by CodeSymbolIndexer to clear stale file symbols before re-indexing.
   * Returns count of deleted rows.
   *
   * Uses ESCAPE clause to prevent LIKE metacharacters (`%`, `_`, `\`) in file paths
   * from silently over-matching and deleting symbols from the wrong files.
   */
  deleteBySubjectPrefix(prefix: string, workspaceRoot: string): number {
    const escaped = prefix
      .replace(/\\/g, '\\\\')
      .replace(/%/g, '\\%')
      .replace(/_/g, '\\_');
    const result = this.connection.db.transaction(() => {
      const removed = this.connection.db
        .prepare(
          `DELETE FROM memories WHERE subject LIKE ? ESCAPE '\\' AND workspace_root IS ? AND kind = 'entity' AND owner_bot_id IS NULL`,
        )
        .run(escaped + '%', workspaceRoot);
      if (removed.changes) this.markDeletion();
      return removed;
    })();
    if (result.changes > 0) {
      this.markWorkspacesChanged([workspaceRoot]);
    }
    return result.changes;
  }

  /**
   * Delete all memory rows whose subject matches `pattern` under the given mode.
   *
   * `mode: 'substring'` — treats `pattern` as a plain substring; LIKE metacharacters
   * (`%`, `_`, `\`) are escaped so the match is literal, then the pattern is wrapped in
   * `%pattern%`.
   *
   * `mode: 'like'` — treats `pattern` as a raw SQL LIKE expression (e.g.
   * `code:function:%`). The caller is responsible for escaping. This mode is intentional
   * for trusted callers (the RPC handler validates input with Zod before reaching here).
   * ⚠️  SQL injection note: only `mode: 'like'` receives an unescaped value — it is
   * passed via parameterised SQL, so no string interpolation occurs; the SQL engine
   * applies it as a LIKE pattern, not as SQL code.
   *
   * NULL-subject rows: `subject LIKE ?` evaluates to NULL for NULL-subject rows, so they
   * are safely excluded from deletion without an extra WHERE clause.
   *
   * Returns count of deleted rows. Returns 0 immediately when `pattern.trim() === ''`.
   * Owned (bot-private) rows are never touched: the purge is an ordinary-scope tool.
   */
  purgeBySubjectPattern(
    pattern: string,
    mode: 'substring' | 'like',
    workspaceRoot?: string | null,
  ): number {
    if (pattern.trim() === '') {
      return 0;
    }

    let likePattern: string;
    if (mode === 'substring') {
      const escaped = pattern
        .replace(/\\/g, '\\\\')
        .replace(/%/g, '\\%')
        .replace(/_/g, '\\_');
      likePattern = `%${escaped}%`;
    } else {
      likePattern = pattern;
    }

    const sql =
      workspaceRoot !== undefined && workspaceRoot !== null
        ? `DELETE FROM memories WHERE subject LIKE ? ESCAPE '\\' AND workspace_root IS ? AND owner_bot_id IS NULL`
        : `DELETE FROM memories WHERE subject LIKE ? ESCAPE '\\' AND owner_bot_id IS NULL`;

    const result = this.connection.db.transaction(() => {
      const removed =
        workspaceRoot !== undefined && workspaceRoot !== null
          ? this.connection.db.prepare(sql).run(likePattern, workspaceRoot)
          : this.connection.db.prepare(sql).run(likePattern);
      if (removed.changes) this.markDeletion();
      return removed;
    })();

    if (result.changes > 0) {
      this.markWorkspacesChanged([workspaceRoot ?? null]);
    }
    return result.changes;
  }

  /**
   * Counts an explicit use of each id and restores archival rows to recall.
   * Only rows of the caller's partition (`access`, default unowned) change, so
   * a foreign id is a silent no-op. Database failures are logged and dropped
   * (best-effort telemetry); an ownership refusal is rethrown.
   */
  recordUse(memoryIds: readonly string[], access?: PartitionPrincipal): void {
    const uniqueIds = [...new Set(memoryIds)];
    if (uniqueIds.length > 200) {
      this.logger.debug('[memory-curator] recordUse truncated memory ids', {
        received: uniqueIds.length,
        recorded: 200,
      });
    }
    const ids = uniqueIds.slice(0, 200);
    if (ids.length === 0) return;
    const idsJson = JSON.stringify(ids);
    const now = Date.now();
    try {
      const pred = partitionPredicate(
        access?.partition ?? UNOWNED_ANY_ROOT,
        'id',
        '',
      );
      const db = this.connection.db;
      const restored = db.transaction(((): Array<{
        owner_bot_id: string | null;
        workspace_root: string | null;
      }> => {
        this.assertPrincipalLive(access);
        const rows = db
          .prepare(
            `SELECT DISTINCT owner_bot_id, workspace_root
               FROM memories
              WHERE id IN (SELECT value FROM json_each(?))
                AND tier = 'archival'
                AND quarantined_at IS NULL
                AND (${pred.sql})`,
          )
          .all(idsJson, ...pred.params) as Array<{
          owner_bot_id: string | null;
          workspace_root: string | null;
        }>;
        db.prepare(
          `UPDATE memories
              SET hits = hits + 1,
                  last_used_at = ?,
                  tier = CASE WHEN tier = 'archival' THEN 'recall' ELSE tier END,
                  archived_at = NULL
            WHERE id IN (SELECT value FROM json_each(?))
              AND quarantined_at IS NULL
              AND (${pred.sql})`,
        ).run(now, idsJson, ...pred.params);
        return rows;
      }) as (...args: unknown[]) => unknown) as unknown as () => Array<{
        owner_bot_id: string | null;
        workspace_root: string | null;
      }>;
      const restoredRows = restored();
      if (restoredRows.length > 0) {
        this.markPartitionsChanged(
          restoredRows.map((row) => ({
            ownerBotId: row.owner_bot_id ?? null,
            root: row.workspace_root ?? null,
          })),
        );
      }
    } catch (error: unknown) {
      // degradation-audit: reported - use counting is best-effort telemetry;
      // the failure is logged at warn and the caller's read still succeeds.
      if (error instanceof MemoryOwnershipError) throw error;
      this.logger.warn('[memory-curator] failed to record memory use', {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /**
   * Append source content to an existing memory's chunk list (used on merge).
   *
   * Eligibility is checked inside the write transaction, after embeddings are
   * computed: the target must still exist in exactly `opts.workspaceRoot`
   * (`null` = the unscoped rows) and must not be quarantined. Otherwise nothing
   * is written and the result is `'ineligible'`, so the caller can insert the
   * draft as a new memory instead. A merge counts only on `'appended'`.
   * The row must also belong to the caller's partition (`access`, default
   * unowned); a bot caller's liveness is checked inside the transaction. An
   * ordinary append that names `opts.sessionId` throws `OWNER_CONTEXT_MISSING`
   * with nothing written once that session has bot provenance.
   */
  async appendChunks(
    id: MemoryId,
    additional: readonly Omit<ChunkInsert, 'memoryId'>[],
    opts: {
      readonly workspaceRoot: string | null;
      readonly sessionId?: string | null;
      readonly sourceMessageIds?: readonly string[];
    },
    access?: PartitionPrincipal,
  ): Promise<'appended' | 'ineligible'> {
    const ws = opts.workspaceRoot;
    const partition = access?.partition ?? UNOWNED_ANY_ROOT;
    const pred = partitionPredicate(partition, 'id', '');
    const owner = partition.kind === 'owned' ? partition.ownerBotId : null;
    const db = this.connection.db;
    const eligibleStmt = db.prepare(
      `SELECT 1 AS ok FROM memories WHERE id = ? AND workspace_root IS ? AND quarantined_at IS NULL AND (${pred.sql})`,
    );
    const isEligible = (): boolean =>
      eligibleStmt.get(id, ws, ...pred.params) !== undefined;
    if (additional.length === 0) {
      if (access !== undefined) {
        return this.inPrincipalTx(access, () =>
          isEligible() ? 'appended' : 'ineligible',
        );
      }
      return isEligible() ? 'appended' : 'ineligible';
    }
    const now = Date.now();
    const embeddings = await this.embedChunks(additional);
    const baseOrdStmt = db.prepare(
      `SELECT COALESCE(MAX(ord), -1) AS m FROM memory_chunks WHERE memory_id = ?`,
    );
    // Read-then-write inside the same transaction as the append (TASK_2026_2561,
    // finding A): a merge is real provenance too, not just an insert, so the
    // drained ids this pass is based on must join the target's existing ones
    // rather than the merge leaving them behind.
    const readSourceIdsStmt = db.prepare(
      `SELECT source_message_ids FROM memories WHERE id = ?`,
    );
    const updateMemoryStmt = db.prepare(
      `UPDATE memories SET updated_at = ?, last_used_at = ?, tier = CASE WHEN tier = 'archival' THEN 'recall' ELSE tier END, archived_at = NULL, source_message_ids = ? WHERE id = ? AND quarantined_at IS NULL`,
    );
    const txn = db.transaction(((): 'appended' | 'ineligible' => {
      this.assertPrincipalLive(access);
      this.assertOrdinarySession(access, opts.sessionId);
      // Re-checked here, after the embedding await: another writer may have
      // quarantined the row or moved it to another workspace meanwhile.
      if (!isEligible()) return 'ineligible';
      const baseOrdRow = baseOrdStmt.get(id) as { m: number } | undefined;
      const baseOrd = (baseOrdRow?.m ?? -1) + 1;
      this.writeChunks(
        id,
        additional.map((c, i) => ({ ...c, ord: baseOrd + i, index: i })),
        embeddings,
        now,
        owner === null ? 0 : 1,
      );
      const existingRow = readSourceIdsStmt.get(id) as
        { source_message_ids: string | null } | undefined;
      const mergedSourceIds = mergeSourceMessageIds(
        existingRow?.source_message_ids ?? null,
        opts.sourceMessageIds ?? [],
      );
      updateMemoryStmt.run(now, now, JSON.stringify(mergedSourceIds), id);
      return 'appended';
    }) as (...args: unknown[]) => unknown) as unknown as () =>
      'appended' | 'ineligible';
    let outcome: 'appended' | 'ineligible';
    try {
      outcome = txn();
    } catch (err: unknown) {
      this.connection.handleFatalWriteError(err);
      throw err;
    }
    if (outcome === 'appended') {
      this.markPartitionsChanged([{ ownerBotId: owner, root: ws }]);
    }
    return outcome;
  }

  /**
   * Per-tier memory counts.
   *
   * The `workspaceRoot` argument is a deliberate TRI-STATE and the three states
   * are genuinely different queries — do not collapse them:
   *
   *   - `string`    → that workspace only (`workspace_root IS 'X'`)
   *   - `null`      → global / unscoped memories only (`workspace_root IS NULL`)
   *   - `undefined` → NO predicate: every workspace in `~/.ptah/state`
   *
   * `undefined` is a raw store capability with exactly one legitimate use — a
   * whole-database sweep (see the wizard-seed integration specs). It is NOT
   * reachable from an RPC call: `MemoryRpcHandlers` resolves the tri-state at
   * the boundary, because `memory:stats` landing in this branch is what made a
   * no-workspace call answer with a cross-workspace union (TASK_2026_315 A4).
   *
   * Quarantined rows are excluded in every state, so the counts equal what
   * search can return. Owned rows count only under their own `partition`,
   * which replaces the root argument when given.
   */
  stats(
    workspaceRoot?: string | null,
    partition: MemoryPartition = unowned(workspaceRoot),
  ): MemoryStatsResponse {
    const db = this.connection.db;
    const pred = partitionPredicate(partition, 'exact', '');
    const whereSql = `WHERE ${pred.sql} AND quarantined_at IS NULL`;
    const args = pred.params;

    const tiers = db
      .prepare(
        `SELECT tier, COUNT(*) AS n FROM memories ${whereSql} GROUP BY tier`,
      )
      .all(...args) as Array<{ tier: MemoryTier; n: number }>;
    const counts: Record<MemoryTier, number> = {
      core: 0,
      recall: 0,
      archival: 0,
    };
    for (const t of tiers) counts[t.tier] = t.n;

    const last = db
      .prepare(`SELECT MAX(updated_at) AS m FROM memories ${whereSql}`)
      .get(...args) as { m: number | null } | undefined;

    return {
      core: counts.core,
      recall: counts.recall,
      archival: counts.archival,
      lastCuratedAt: last?.m ?? null,
    };
  }

  /**
   * Quarantined memories, newest quarantine first. `workspaceRoot` is the same
   * tri-state as {@link stats}: a string is that workspace, `null` the unscoped
   * rows, `undefined` every workspace (each row carries its own root).
   * `partition` (default: unowned at that root) replaces the root when given.
   */
  listQuarantined(
    filter: {
      workspaceRoot: string | null | undefined;
      reason?: string;
      limit?: number;
      offset?: number;
    },
    partition: MemoryPartition = unowned(filter.workspaceRoot),
  ): QuarantinedMemoryPage {
    const pred = partitionPredicate(partition, 'exact', '');
    const where: string[] = ['quarantined_at IS NOT NULL', `(${pred.sql})`];
    const params: unknown[] = [...pred.params];
    if (filter.reason !== undefined) {
      where.push('quarantine_reason = ?');
      params.push(filter.reason);
    }
    const whereSql = `WHERE ${where.join(' AND ')}`;
    const limit = Math.max(1, Math.min(500, filter.limit ?? 100));
    const offset = Math.max(0, filter.offset ?? 0);
    const db = this.connection.db;
    const totalRow = db
      .prepare(`SELECT COUNT(*) AS n FROM memories ${whereSql}`)
      .get(...params) as { n: number } | undefined;
    const rows = db
      .prepare(
        `SELECT id, workspace_root, subject, kind, tier, quarantine_reason,
                quarantined_at, SUBSTR(content, 1, 200) AS excerpt
           FROM memories ${whereSql}
          ORDER BY quarantined_at DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, limit, offset) as Array<{
      id: string;
      workspace_root: string | null;
      subject: string | null;
      kind: MemoryKind;
      tier: MemoryTier;
      quarantine_reason: string | null;
      quarantined_at: number;
      excerpt: string;
    }>;
    return {
      rows: rows.map((r) => ({
        id: memoryId(r.id),
        workspaceRoot: r.workspace_root,
        subject: r.subject,
        kind: r.kind,
        tier: r.tier,
        reason: r.quarantine_reason,
        quarantinedAt: r.quarantined_at,
        excerpt: r.excerpt,
      })),
      total: totalRow?.n ?? rows.length,
    };
  }

  /**
   * Lift the quarantine on the selected rows of exactly one scope
   * (`workspaceRoot: null` = `workspace_root IS NULL`; there is no
   * all-workspaces form). Only the two quarantine columns are cleared, so every
   * other field, the chunks, FTS and vectors come back exactly as they were.
   * Restoring an active row matches nothing, so the call is idempotent.
   *
   * An imported memory is another person's text, so only `ids` accepts it: the
   * `reason` and `all` selectors leave it quarantined.
   */
  restoreQuarantined(
    selector:
      | { readonly ids: readonly string[] }
      | { readonly reason: string }
      | { readonly all: true },
    workspaceRoot: string | null,
    access?: PartitionPrincipal,
  ): { restored: number } {
    // The ordinary caller restores only unowned rows of exactly that root, so
    // a bot's quarantined rows stay quarantined.
    const partition = access?.partition ?? unowned(workspaceRoot);
    const target = changeForPartition(partition);
    if (target.root !== workspaceRoot) {
      throw new MemoryOwnershipError(
        'ROOT_RULE_VIOLATION',
        'The restore root does not match the partition root',
      );
    }
    const pred = partitionPredicate(partition, 'exact', '');
    const params: unknown[] = [...pred.params];
    let selectorSql: string;
    if ('ids' in selector) {
      const uniqueIds = [...new Set(selector.ids)];
      if (uniqueIds.length > RESTORE_ID_CAP) {
        this.logger.debug(
          '[memory-curator] restoreQuarantined truncated memory ids',
          { received: uniqueIds.length, restored: RESTORE_ID_CAP },
        );
      }
      const ids = uniqueIds.slice(0, RESTORE_ID_CAP);
      if (ids.length === 0) return { restored: 0 };
      selectorSql = 'AND id IN (SELECT value FROM json_each(?))';
      params.push(JSON.stringify(ids));
    } else if ('reason' in selector) {
      selectorSql = 'AND quarantine_reason = ? AND quarantine_reason <> ?';
      params.push(selector.reason, MEMORY_IMPORT_QUARANTINE_REASON);
    } else {
      // `IS NOT` also matches a row without a reason.
      selectorSql = 'AND quarantine_reason IS NOT ?';
      params.push(MEMORY_IMPORT_QUARANTINE_REASON);
    }
    const db = this.connection.db;
    const statement = db.prepare(
      `UPDATE memories
          SET quarantined_at = NULL, quarantine_reason = NULL
        WHERE quarantined_at IS NOT NULL
          AND (${pred.sql})
          ${selectorSql} RETURNING id`,
    );
    const txn = db.transaction((() => {
      this.assertPrincipalLive(access);
      const restored = statement.all(...params) as { id: string }[];
      const chunks = db.prepare(
        'SELECT id FROM memory_chunks WHERE memory_id=?',
      );
      for (const { id } of restored) {
        const rows = chunks.all(id) as { id: string }[];
        queueWorkspaceVectors(
          db,
          'memory',
          rows.map((row) => row.id),
          id,
        );
      }
      return restored.length;
    }) as (...args: unknown[]) => unknown) as unknown as () => number;
    let restored: number;
    try {
      restored = txn();
    } catch (err: unknown) {
      this.connection.handleFatalWriteError(err);
      throw err;
    }
    if (restored > 0) {
      this.markPartitionsChanged([target]);
      this.logger.info('[memory-curator] restored quarantined memories', {
        restored,
        scope: workspaceRoot === null ? 'unscoped' : 'workspace',
      });
    }
    return { restored };
  }

  /**
   * Delete the memories of `ids` that are still imports held for review in
   * exactly one scope (`null` = the unscoped rows). The conditions are part of
   * the `DELETE`, so a memory accepted since it was listed stays. At most
   * {@link RESTORE_ID_CAP} ids are used. Returns how many rows were deleted.
   */
  discardQuarantinedImports(
    ids: readonly string[],
    workspaceRoot: string | null,
  ): { discarded: number } {
    const selected = [...new Set(ids)].slice(0, RESTORE_ID_CAP);
    if (selected.length === 0) return { discarded: 0 };
    const pred = partitionPredicate(unowned(workspaceRoot), 'exact', '');
    const db = this.connection.db;
    let discarded: number;
    try {
      discarded = db.transaction(() => {
        const removed = db
          .prepare(
            `DELETE FROM memories
              WHERE id IN (SELECT value FROM json_each(?))
                AND (${pred.sql})
                AND quarantined_at IS NOT NULL
                AND quarantine_reason = ?`,
          )
          .run(
            JSON.stringify(selected),
            ...pred.params,
            MEMORY_IMPORT_QUARANTINE_REASON,
          );
        if (removed.changes) this.markDeletion();
        return removed.changes;
      })();
    } catch (err: unknown) {
      this.connection.handleFatalWriteError(err);
      throw err;
    }
    if (discarded > 0) this.markWorkspacesChanged([workspaceRoot]);
    return { discarded };
  }

  /** Iterate all memory rows (for the decay job sweep). */
  all(): readonly Memory[] {
    const rows = this.connection.db
      .prepare(`SELECT * FROM memories`)
      .all() as MemoryRow[];
    return rows.map(rowToMemory);
  }

  /**
   * Rebuild the `memory_concepts_fts` index from the canonical
   * `memories.concepts_json` column. The table is a regular (non-contentless)
   * FTS5 so a plain `DELETE FROM` clears the inverted index — the
   * `('delete-all')` shadow command only applies to contentless / external-
   * content tables. `INSERT FROM SELECT` then repopulates from JSON. Never
   * uses `('rebuild')` per `[[project_fts5_external_content_column_mismatch]]`.
   */
  rebuildConceptsIndex(): { rebuilt: boolean } {
    const db = this.connection.db;
    db.exec(
      `DELETE FROM memory_concepts_fts;
       INSERT INTO memory_concepts_fts(memory_id, concept)
         SELECT memories.id, json_each.value FROM memories, json_each(memories.concepts_json);`,
    );
    return { rebuilt: true };
  }

  /**
   * Drop and rebuild FTS + vec indexes from the canonical chunk table. The
   * two lexical indexes are rebuilt in one transaction and split by
   * `memory_chunks.owned`: unowned chunks go to the external-content
   * `memory_chunks_fts` (`'delete-all'`), owned chunks to the regular
   * `memory_chunks_owned_fts` (plain DELETE). Never uses `('rebuild')`, which
   * would index every chunk, owned ones included, into the unowned table.
   */
  async rebuildIndex(): Promise<{ rebuiltFts: boolean; rebuiltVec: boolean }> {
    const db = this.connection.db;
    const rebuildFts = db.transaction((() => {
      db.exec(
        `INSERT INTO memory_chunks_fts(memory_chunks_fts) VALUES('delete-all');
         INSERT INTO memory_chunks_fts(rowid, chunk_id, text)
           SELECT rowid, id, text FROM memory_chunks WHERE owned = 0;
         DELETE FROM memory_chunks_owned_fts;
         INSERT INTO memory_chunks_owned_fts(rowid, text)
           SELECT rowid, text FROM memory_chunks WHERE owned = 1;`,
      );
    }) as (...args: unknown[]) => unknown) as unknown as () => void;
    rebuildFts();
    if (!this.vecStatus.available)
      return { rebuiltFts: true, rebuiltVec: false };
    if (!this.coordinator)
      throw new Error('Memory rebuild coordinator unavailable');
    await this.coordinator.ensure('memory', 'manual');
    return { rebuiltFts: true, rebuiltVec: true };
  }

  /**
   * The owner and root of a row of `partition`, or `null` when the id names
   * no row there. Write methods use it to scope the revision bump.
   */
  private lookupPartition(
    id: MemoryId,
    partition: MemoryPartition,
  ): PartitionChange | null {
    const pred = partitionPredicate(partition, 'id', '');
    const row = this.connection.db
      .prepare(
        `SELECT owner_bot_id, workspace_root FROM memories WHERE id = ? AND (${pred.sql})`,
      )
      .get(id, ...pred.params) as
      | { owner_bot_id?: string | null; workspace_root?: string | null }
      | undefined;
    if (!row) return null;
    return {
      ownerBotId: row.owner_bot_id ?? null,
      root: row.workspace_root ?? null,
    };
  }
}
