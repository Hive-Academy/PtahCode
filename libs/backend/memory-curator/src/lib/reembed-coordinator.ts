import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { stat, statfs } from 'node:fs/promises';
import { inject, injectable } from 'tsyringe';
import {
  TOKENS,
  type BackgroundWorkAdmission,
  type Logger,
} from '@ptah-extension/vscode-core';
import {
  PERSISTENCE_TOKENS,
  VectorIndexRegistry,
  VectorIndexSchemaService,
  type IEmbedder,
  type IndexKind,
  type IndexLease,
  type IndexProgress,
  type SqliteConnectionService,
  type SqliteDatabase,
  type VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import type { ReembedProgressWire } from '@ptah-extension/shared';
import type { ReembedProgressSource } from './embedder/embedder-status.service';
import type { Disposable } from './embedder/embedder-worker-client';
import type { MemoryRebuildCoordinator } from './memory.store';
import type { CodeQueryResolver } from './code-symbol.store';
import { localSpace } from './scoped-vector-search';
import {
  countMemoryChunks,
  readMemoryPage,
  publishMemoryPage,
} from './memory-vector-backfill';
import {
  countCodeHashes,
  normalizeCodeHashes,
  readCodePage,
  publishCodePage,
} from './code-vector-backfill';

const LEASE_MS = 120_000;
const IDLE_MS = 30_000;
const MIB = 1024 * 1024;
type Reason = NonNullable<ReembedProgressWire['reasonCode']>;
type Stage = ReembedProgressWire['stage'];
type Listener = (progress: ReembedProgressWire) => void;
interface ActiveIndex {
  kind: IndexKind;
  registry: VectorIndexRegistry;
  lease: IndexLease;
}

function count(db: SqliteDatabase, kind: IndexKind): number {
  return kind === 'memory' ? countMemoryChunks(db) : countCodeHashes(db);
}

function initial(stage: string, total = 0): IndexProgress {
  return { stage, cursor: null, completed: 0, total };
}

function busy(error: unknown): boolean {
  return (
    error instanceof Error &&
    /SQLITE_BUSY|database is locked/.test(error.message)
  );
}

/** One continuation per writer. Only the registry may advance a persisted cursor. */
@injectable()
export class ReembedCoordinator
  implements ReembedProgressSource, MemoryRebuildCoordinator, CodeQueryResolver
{
  private readonly owner = randomUUID();
  private readonly listeners = new Set<Listener>();
  private readonly controller = new AbortController();
  private readonly counts = {
    memory: { done: 0, total: 0 },
    code: { done: 0, total: 0 },
  };
  private current?: ReembedProgressWire;
  private subscription?: Disposable;
  private active?: ActiveIndex;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private requested = false;
  private started = false;
  private warmed = false;
  private checkedAt = 0;
  private walBytes = 0;
  private backoff = 250;
  private manual?: {
    promise: Promise<void>;
    resolve: () => void;
    reject: (error: Error) => void;
    reset: boolean;
  };

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'warn'>,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: Pick<
      SqliteConnectionService,
      'db' | 'dbPath' | 'isOpen'
    >,
    @inject(PERSISTENCE_TOKENS.EMBEDDER)
    private readonly embedder: IEmbedder & { readonly available?: boolean },
    @inject(PERSISTENCE_TOKENS.VEC_STATUS)
    private readonly vec: Pick<VecStatusService, 'available'> &
      Partial<Pick<VecStatusService, 'on'>>,
    @inject(TOKENS.BACKGROUND_WORK_GOVERNOR, { isOptional: true })
    private readonly governor: BackgroundWorkAdmission | null = null,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace: Pick<
      IWorkspaceProvider,
      'getConfiguration'
    > | null = null,
  ) {}

  snapshot() {
    return this.current;
  }

  on(_event: 'change', listener: Listener): Disposable {
    this.listeners.add(listener);
    return {
      dispose: () => {
        this.listeners.delete(listener);
      },
    };
  }

  private emit(stage: Stage, reasonCode?: Reason) {
    if (this.controller.signal.aborted) return;
    const previous = this.current;
    if (previous?.stage === 'ready' && stage === 'ready') return;
    const fresh = !previous || previous.stage === 'ready';
    const snapshot: ReembedProgressWire = Object.freeze({
      jobId: fresh ? randomUUID() : previous.jobId,
      generation: (previous?.generation ?? 0) + (fresh ? 1 : 0),
      sequence: fresh ? 1 : previous.sequence + 1,
      stage,
      ...(reasonCode ? { reasonCode } : {}),
      memory: Object.freeze({ ...this.counts.memory }),
      code: Object.freeze({ ...this.counts.code }),
    });
    this.current = snapshot;
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {
        this.logger.warn('[reembed] Progress listener failed');
      }
    }
  }

  private writable() {
    if (
      this.controller.signal.aborted ||
      !this.connection.isOpen ||
      this.embedder.available === false
    )
      return false;
    const db = this.connection.db;
    return (
      !('readonly' in db && db.readonly) &&
      !db.pragma('query_only', { simple: true })
    );
  }

  start(): void {
    if (this.started || !this.writable()) return;
    this.started = true;
    this.subscription = this.vec.on?.('change', ({ available }) => {
      if (available) this.schedule(0);
    });
    this.schedule(0);
  }

  ensure(_kind: 'memory', _reason: 'manual'): Promise<void> {
    if (this.manual) return this.manual.promise;
    if (!this.writable() || !this.vec.available)
      return Promise.reject(new Error('Memory rebuild unavailable'));
    let resolve!: () => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<void>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    this.manual = {
      promise,
      resolve,
      reject,
      reset: this.active?.kind !== 'memory',
    };
    this.emit('preparing');
    this.schedule(0);
    return promise;
  }

  async retry(): Promise<void> {
    if (!this.writable()) throw new Error('Rebuild unavailable');
    this.emit('preparing');
    this.schedule(0);
  }

  async query(
    _scope: string | undefined,
    kind: 'code',
    text: string,
    deadlineMs?: number,
  ) {
    const db = this.connection.db;
    const schema = new VectorIndexSchemaService(db);
    const route = schema.lookup(localSpace(this.embedder), kind);
    if (!route || !schema.resolve(route)) throw new Error('Code index pending');
    const [vector] = await this.embedder.embed([text], {
      inputType: 'query',
      deadlineMs,
      signal: this.controller.signal,
    });
    if (vector?.length !== route.dim || !schema.resolve(route))
      throw new Error('Code index unavailable');
    return {
      route,
      vector,
      degraded:
        new VectorIndexRegistry(db).job(route.namespaceId)?.stage !== 'ready',
    };
  }

  dispose() {
    if (this.controller.signal.aborted) return;
    this.controller.abort();
    clearTimeout(this.timer);
    this.subscription?.dispose();
    this.listeners.clear();
    this.release();
    this.manual?.reject(new Error('Rebuild stopped'));
    this.manual = undefined;
  }

  private release() {
    const index = this.active;
    this.active = undefined;
    if (!index) return;
    try {
      index.registry.release(index.lease);
    } catch {
      this.logger.warn('[reembed] Lease release failed, awaiting expiry');
    }
  }

  private schedule(delay: number) {
    if (this.controller.signal.aborted) return;
    if (this.running) {
      this.requested = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), delay);
    if (!this.manual) this.timer.unref?.();
  }

  private async run() {
    this.running = true;
    let delay: number | undefined;
    try {
      delay = await this.step();
      if (delay === 0) this.backoff = 250;
    } catch (error) {
      // degradation-audit: optional-capability - shutdown aborted the run.
      if (this.controller.signal.aborted) return;
      if (busy(error)) delay = this.defer('busy');
      else this.fail('failed', error);
    } finally {
      this.running = false;
      if (this.requested) {
        this.requested = false;
        this.schedule(0);
      } else if (delay !== undefined) this.schedule(delay);
    }
  }

  private defer(reason: Reason) {
    this.release();
    this.emit('waiting', reason);
    this.backoff = Math.min(10_000, this.backoff * 2);
    return this.backoff;
  }

  private fail(reason: Reason, error?: unknown) {
    // The worker can include URLs or file names in its error. Retain only
    // known system codes and model failures, never arbitrary error text.
    const cause =
      error instanceof Error
        ? error.message.match(
            /\b(?:ENOSPC|ENETUNREACH|ETIMEDOUT|ECONNRESET|EAI_AGAIN|SQLITE_FULL|SQLITE_CORRUPT|embedder load (?:timeout|stalled)|Invalid ModernBERT embedding)\b/,
          )?.[0]
        : undefined;
    this.logger.warn('[reembed] Indexing stopped', {
      reason,
      cause,
      kind: this.active?.kind,
      stage: this.current?.stage,
    });
    this.release();
    this.manual?.reject(new Error('Memory rebuild failed'));
    this.manual = undefined;
    this.emit('failed', reason);
  }

  private paused(): boolean {
    const off = (key: string) =>
      this.workspace?.getConfiguration<boolean>('ptah', key, true) === false;
    return (
      !this.manual && off('memory.enabled') && off('skillSynthesis.enabled')
    );
  }

  private async step(): Promise<number | undefined> {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    if (!this.writable()) {
      this.fail('unavailable');
      return;
    }
    if (this.paused()) {
      this.release();
      if (this.current && this.current.stage !== 'ready')
        this.emit('waiting', 'busy');
      return IDLE_MS;
    }
    const db = this.connection.db;
    const schema = new VectorIndexSchemaService(db);
    const registry = new VectorIndexRegistry(db);
    const space = localSpace(this.embedder);
    if (!this.vec.available) {
      this.release();
      schema.register(space, 'memory');
      schema.register(space, 'code');
      this.fail('unavailable');
      return;
    }
    if (this.manual && this.active?.kind === 'code') this.release();
    if (!this.active) {
      const kinds: IndexKind[] =
        this.manual && !this.started ? ['memory'] : ['memory', 'code'];
      for (const kind of kinds) {
        const route = schema.register(space, kind);
        const job = registry.job(route.namespaceId);
        if (job) this.counts[kind] = { done: job.completed, total: job.total };
        if (
          job?.stage === 'ready' &&
          !(kind === 'memory' && this.manual) &&
          schema.resolve(route)
        )
          continue;
        const lease = registry.claim(route, this.owner, LEASE_MS);
        if (!lease) return this.defer('busy');
        this.active = { kind, registry, lease };
        this.emit('preparing');
        break;
      }
      if (!this.active) {
        this.emit('ready');
        return this.started ? IDLE_MS : undefined;
      }
    }
    const index = this.active;
    signal.throwIfAborted();
    if (this.governor && !this.governor.isClear()) {
      await this.governor.whenClear({
        lane: 'memory-reembed',
        signal,
        maxDeferMs: 5000,
      });
      signal.throwIfAborted();
      if (!this.governor.isClear()) return this.defer('busy');
    }
    if (this.checkedAt === 0 || Date.now() - this.checkedAt > 5000) {
      const reason = await this.preflight(db);
      signal.throwIfAborted();
      if (reason === 'checkpoint-pressure') return this.defer(reason);
      if (reason) {
        this.fail(reason);
        return;
      }
      this.checkedAt = Date.now();
    }
    return this.processIndex(index, db, schema);
  }

  private async processIndex(
    index: ActiveIndex,
    db: SqliteDatabase,
    schema: VectorIndexSchemaService,
  ) {
    const signal = this.controller.signal;
    const space = localSpace(this.embedder);
    const { kind, lease, registry } = index;
    if (!registry.renew(lease, LEASE_MS)) return this.defer('busy');
    const job = registry.job(lease.namespaceId);
    if (!job) return this.defer('busy');
    if (kind === 'memory' && this.manual?.reset) {
      this.manual.reset = false;
      if (job.stage === 'ready' || job.stage === 'dirty') {
        return this.advance(
          index,
          registry.checkpoint(
            lease,
            initial('embedding', count(db, kind)),
            () => true,
          ),
        );
      }
    }
    if (
      kind === 'code' &&
      (job.stage === 'pending' || job.stage === 'hashing')
    ) {
      this.emit('hashing');
      signal.throwIfAborted();
      const progress = { ...job, stage: 'hashing' };
      const next = normalizeCodeHashes(db, lease, progress);
      if (next?.sequence !== lease.sequence) return this.advance(index, next);
      return this.advance(
        index,
        registry.checkpoint(lease, initial('installing'), () => true),
      );
    }
    const installed = schema.resolve(lease);
    if (!this.warmed && (!installed || job.stage !== 'dirty')) {
      this.emit('downloading');
      signal.throwIfAborted();
      await this.embedder.warmup?.();
      signal.throwIfAborted();
      this.warmed = true;
      return 0;
    }
    if (!installed) {
      const handle = schema.ensure(space, kind, lease);
      if (!handle) return this.defer('busy');
      if (handle.generation !== lease.generation) this.release();
      return 0;
    }
    if (job.stage === 'pending' || job.stage === 'installing') {
      return this.advance(
        index,
        registry.checkpoint(
          lease,
          initial('embedding', count(db, kind)),
          () => true,
        ),
      );
    }
    this.emit('embedding');
    signal.throwIfAborted();
    const next = await this.page(db, index, job);
    signal.throwIfAborted();
    return this.advance(index, next);
  }

  private advance(index: ActiveIndex, next: IndexLease | null) {
    if (!next) return this.defer('busy');
    index.lease = next;
    const job = index.registry.job(next.namespaceId);
    if (!job) return this.defer('busy');
    this.counts[index.kind] = { done: job.completed, total: job.total };
    if (job.stage === 'ready') {
      this.release();
      if (index.kind === 'memory' && this.manual) {
        this.manual.resolve();
        this.manual = undefined;
        if (!this.started) {
          this.emit('ready');
          return;
        }
      }
    }
    return 0;
  }

  private async infer(texts: readonly string[]) {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    if (!texts.length) return [];
    const result = await this.embedder.embed(texts, {
      inputType: 'document',
      signal,
    });
    signal.throwIfAborted();
    if (!this.vec.available) throw new Error('Vector extension unavailable');
    if (
      result.length !== texts.length ||
      result.some(
        (v) => v.length !== this.embedder.dim || !v.every(Number.isFinite),
      )
    )
      throw new Error('Invalid ModernBERT embedding');
    return result;
  }

  private async page(
    db: SqliteDatabase,
    index: ActiveIndex,
    job: IndexProgress,
  ) {
    const { lease, registry, kind } = index;
    const dirty = registry.dirty(lease.namespaceId);
    const progress = (size: number, cursor: string): IndexProgress => {
      const completed = job.completed + size;
      return dirty.length
        ? job
        : {
            stage: 'embedding',
            cursor,
            completed,
            total: Math.max(completed, job.total),
          };
    };
    if (kind === 'memory') {
      const page = readMemoryPage(db, lease, job.cursor, dirty);
      if (!page) return null;
      const last = page.rows.at(-1);
      if (last || dirty.length) {
        const vectors = await this.infer(page.rows.map((row) => row.text));
        return publishMemoryPage(
          db,
          lease,
          progress(page.rows.length, String(last?.rowid)),
          page,
          vectors,
        );
      }
    } else {
      const page = readCodePage(db, lease, job.cursor, dirty);
      if (!page) return null;
      const last = page.hashes.at(-1);
      if (last !== undefined) {
        const vectors = await this.infer(page.sources.map((row) => row.text));
        return publishCodePage(
          db,
          lease,
          progress(page.hashes.length, last),
          page,
          vectors,
        );
      }
    }
    // Recheck physical coverage outside the publish lock. Concurrent source
    // changes enqueue dirty keys, which fence the final ready transaction.
    const gaps = new VectorIndexSchemaService(db).withResolved(
      lease,
      (handle) => {
        if (handle.kind === 'memory') {
          return db
            .prepare(
              `SELECT c.id AS sourceKey FROM memory_chunks c
          JOIN memories m ON m.id=c.memory_id
          LEFT JOIN memory_chunks_vec_rowids v ON v.rowid=c.rowid
          WHERE v.rowid IS NULL AND c.owned=(m.owner_bot_id IS NOT NULL) LIMIT 32`,
            )
            .all();
        }
        return db
          .prepare(
            `SELECT s.text_hash AS sourceKey
        FROM (SELECT DISTINCT text_hash FROM code_symbols) s
        LEFT JOIN code_vector_keys k ON k.namespace_id=? AND k.text_hash=s.text_hash
        LEFT JOIN code_symbols_vec_rowids v ON v.rowid=k.vector_id
        WHERE v.rowid IS NULL AND s.text_hash IS NOT NULL
        UNION ALL SELECT text_hash FROM code_vector_keys k WHERE namespace_id=?
        AND NOT EXISTS(SELECT 1 FROM code_symbols s WHERE s.text_hash=k.text_hash)
        LIMIT 32`,
          )
          .all(lease.namespaceId, lease.namespaceId);
      },
    ) as { sourceKey: string }[] | null;
    if (!gaps) return null;
    if (gaps.length) {
      for (const { sourceKey } of gaps) {
        registry.markDirty(lease.namespaceId, {
          sourceKey,
          sourceRevision: randomUUID(),
        });
      }
      return lease;
    }
    const total = count(db, kind);
    return registry.publish(
      lease,
      { stage: 'ready', cursor: job.cursor, completed: total, total },
      () => true,
    );
  }

  private async preflight(db: SqliteDatabase): Promise<Reason | undefined> {
    const path = this.connection.dbPath;
    if (!path || path === ':memory:') return;
    const disk = await statfs(path);
    const backup = (await stat(path)).size;
    const wal = statSync(path + '-wal', { throwIfNoEntry: false })?.size ?? 0;
    const growing =
      wal > 512 * MIB && wal > this.walBytes && this.walBytes > 512 * MIB;
    this.walBytes = wal;
    if (growing) return 'checkpoint-pressure';
    // Reserve a backup and WAL headroom, both q8 models, and destination pages.
    this.controller.signal.throwIfAborted();
    // Before normalization, NULL hashes have to be budgeted individually.
    const rows =
      this.checkedAt === 0
        ? countMemoryChunks(db) +
          (
            db
              .prepare(
                'SELECT count(DISTINCT text_hash)+count(*)-count(text_hash) AS n FROM code_symbols',
              )
              .get() as { n: number }
          ).n
        : 0;
    const required =
      backup +
      Math.max(wal, 256 * MIB) +
      320 * MIB +
      rows * (this.embedder.dim * 4 + 128);
    if (disk.bavail * disk.bsize < required) return 'low-disk';
    return undefined;
  }
}
