import { MEMORY_TOKENS } from './di/tokens';
import type { EmbeddingProviderRouter } from './providers/embedding-provider-router';
import {
  pendingWorkspacePage,
  queueWorkspaceVectors,
} from './providers/workspace-vector-targets';
import { scanCoverage } from './vector-coverage';
import { randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { inject, injectable } from 'tsyringe';
import {
  TOKENS,
  type BackgroundWorkAdmission,
  type BackgroundWorkSignal,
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
import { textHash } from './code-vector-keys';
import { localSpace } from './scoped-vector-search';
import { readMemoryPage, publishMemoryPage } from './memory-vector-backfill';
import {
  normalizeCodeHashes,
  readCodePage,
  publishCodePage,
} from './code-vector-backfill';

const LEASE_MS = 120_000;
const PACED_INFERENCE_PAUSE_MS = 5_000;
const PACED_SCAN_PAUSE_MS = 250;
type Admission = 'clear' | 'paced' | 'stopped';
type Turn = 'dirty' | 'cursor' | 'drain';
const IDLE_MS = 30_000;
const MIB = 1024 * 1024;
/**
 * Kinds this coordinator reembeds. Knowledge is deliberately excluded.
 *
 * Knowledge chunks are embedded by the knowledge ingestion pipeline, not by
 * this workspace coordinator, and `embedding_retired_tables` cannot tell a
 * knowledge namespace from a memory one (see
 * `vector-index-schema.service.ts`). The hardcoded kind lists below are safe
 * precisely because `'knowledge'` can never enter them: do NOT "helpfully"
 * replace them with every `IndexKind`.
 */
type ReembedKind = Exclude<IndexKind, 'knowledge'>;
type Reason = NonNullable<ReembedProgressWire['reasonCode']>;
type Stage = ReembedProgressWire['stage'];
type Listener = (progress: ReembedProgressWire) => void;
interface ActiveIndex {
  kind: ReembedKind;
  registry: VectorIndexRegistry;
  lease: IndexLease;
  inferred?: 'warmup' | 'page';
  turn: Turn;
  count?: ReturnType<typeof scanCoverage>;
  coverage?: ReturnType<typeof scanCoverage>;
}

function initial(stage: string, total = 0): IndexProgress {
  return { stage, cursor: null, completed: 0, total };
}

function errorText(error: unknown): string {
  if (!error || typeof error !== 'object') return String(error);
  return [
    'code' in error && error.code,
    'message' in error && error.message,
  ].join(' ');
}

function busy(error: unknown): boolean {
  return /SQLITE_(BUSY|LOCKED)|database (?:table )?is locked/i.test(
    errorText(error),
  );
}

/** One continuation per writer. Only the registry may advance a persisted cursor. */
@injectable()
export class ReembedCoordinator
  implements ReembedProgressSource, MemoryRebuildCoordinator, CodeQueryResolver
{
  private readonly owner = randomUUID();
  private readonly listeners = new Set<Listener>();
  private controller = new AbortController();
  private readonly counts = {
    memory: { done: 0, total: 0 },
    code: { done: 0, total: 0 },
  };
  private current?: ReembedProgressWire;
  private subscription?: Disposable;
  private unsubscribeGovernor?: () => void;
  private episode = 0;
  private nextEligibleAt?: number;
  private readonly turns = new Map<
    ReembedKind,
    Pick<ActiveIndex, 'lease' | 'turn'>
  >();
  private active?: ActiveIndex;
  private timer?: ReturnType<typeof setTimeout>;
  private running = false;
  private requested = false;
  private started = false;
  private warmed = false;
  private checkedAt = 0;
  private walBytes = 0;
  private pressure = false;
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
    private readonly governor:
      (BackgroundWorkAdmission & Partial<BackgroundWorkSignal>) | null = null,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace: Pick<
      IWorkspaceProvider,
      'getConfiguration'
    > | null = null,
    @inject(MEMORY_TOKENS.EMBEDDING_ROUTER, { isOptional: true })
    private readonly router?: EmbeddingProviderRouter,
  ) {}
  refreshWorkspace(root: string) {
    this.router?.invalidate(root);
    if (!this.started || !this.writable() || this.paused()) return false;
    this.schedule(0);
    return true;
  }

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

  private emit(stage: Stage, reasonCode?: Reason, invalidate = false) {
    if (this.controller.signal.aborted) return;
    const previous = this.current;
    if (!invalidate && previous?.stage === 'ready' && stage === 'ready') return;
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

  start(delayMs = 0): void {
    if (this.controller.signal.aborted) this.controller = new AbortController();
    if (this.started || !this.writable()) return;
    this.started = true;
    this.subscription = this.vec.on?.('change', ({ available }) => {
      if (available) this.schedule(0);
    });
    this.schedule(delayMs);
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
      reset: true,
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
    this.router?.invalidate();
    clearTimeout(this.timer);
    this.subscription?.dispose();
    this.unsubscribeGovernor?.();
    this.unsubscribeGovernor = undefined;
    this.nextEligibleAt = undefined;
    this.turns.clear();
    this.started = false;
    this.warmed = false;
    this.running = false;
    this.requested = false;
    this.checkedAt = 0;
    this.walBytes = 0;
    this.pressure = false;
    this.backoff = 250;
    // Status subscribes once per singleton. Workspace listeners own their
    // subscription and detach independently of the background loop.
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

  private observeGovernor() {
    this.unsubscribeGovernor ??= this.governor?.onChange?.((state) => {
      if (state === 'disposed') this.dispose();
      if (state === 'clear') {
        this.episode++;
        const paused = (this.nextEligibleAt ?? 0) > Date.now();
        this.nextEligibleAt = undefined;
        if (paused && !this.running) this.schedule(0);
      }
    });
  }

  private async admit(signal: AbortSignal): Promise<Admission> {
    const governor = this.governor;
    if (!governor || governor.isClear()) {
      this.nextEligibleAt = undefined;
      return 'clear';
    }
    while (this.nextEligibleAt === undefined) {
      const episode = this.episode;
      try {
        const outcome = await governor.whenClear({
          lane: 'memory-reembed',
          signal,
          maxDeferMs: 5000,
        });
        if (signal.aborted) return 'stopped';
        if (governor.isClear()) return 'clear';
        if (outcome === 'timeout' && episode === this.episode)
          this.nextEligibleAt = 0;
      } catch (error) {
        // degradation-audit: optional-capability - host shutdown cancels admission.
        if (signal.aborted) return 'stopped';
        if (!(error instanceof Error && error.name === 'AbortError'))
          throw error;
        this.dispose();
        return 'stopped';
      }
    }
    return 'paced';
  }

  private schedule(delay: number) {
    if (this.controller.signal.aborted) return;
    this.observeGovernor();
    if (this.running) {
      this.requested = true;
      return;
    }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), delay);
    if (!this.manual) this.timer.unref?.();
  }

  private async run() {
    const { signal } = this.controller;
    this.running = true;
    let delay: number | undefined;
    try {
      delay = await this.step();
      if (signal.aborted) return;
      if (delay === 0) this.backoff = 250;
    } catch (error) {
      // degradation-audit: optional-capability - shutdown aborted the run.
      if (signal.aborted) return;
      if (busy(error)) delay = this.defer('busy');
      else if (
        /ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|ENOTFOUND|ECONNRESET|ETIMEDOUT|fetch failed/i.test(
          errorText(error),
        )
      )
        this.fail('offline', error);
      else this.fail('failed', error);
    } finally {
      if (!signal.aborted) {
        this.running = false;
        if (this.requested) {
          this.requested = false;
          this.schedule(0);
        } else if (delay !== undefined) this.schedule(delay);
      }
    }
  }

  private defer(reason: Reason, retainLease = false) {
    if (reason !== 'checkpoint-pressure' && !retainLease) this.release();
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
    if (!schema.available()) {
      this.fail('unavailable');
      return;
    }
    const workspacePage =
      this.started && this.router && !this.active && !this.manual
        ? pendingWorkspacePage(db, this.router, this.owner)
        : undefined;
    // Idle polling must not classify an already complete index as low-disk
    // or contend for the background lane.
    const indexesReady =
      !this.active &&
      !this.manual &&
      !workspacePage &&
      // Knowledge is excluded by construction; see ReembedKind.
      (['memory', 'code'] as const).every((kind) => {
        const route = schema.lookup(space, kind);
        const job = route && registry.job(route.namespaceId);
        if (!route || job?.stage !== 'ready' || !schema.resolve(route))
          return false;
        this.counts[kind] = { done: job.completed, total: job.total };
        return true;
      });
    if (indexesReady && !schema.hasRetiredTables()) {
      this.emit('ready');
      return this.started ? IDLE_MS : undefined;
    }
    this.observeGovernor();
    const episode = this.episode;
    const admission = await this.admit(signal);
    if (admission === 'stopped' || signal.aborted) return;
    const remaining = (this.nextEligibleAt ?? 0) - Date.now();
    if (remaining > 0) return remaining;
    // Every index is already ready and only retired tables remain: dropping
    // them frees disk and WAL headroom rather than consuming it, so the
    // reservation that protects an active re-embed must not block it.
    // `indexesReady` was captured before the governor await above, which can
    // suspend this call; re-check `active`/`manual` freshly here so a job
    // that started while suspended is never treated as retirement-only.
    const onlyRetirement =
      indexesReady && !this.active && !this.manual && schema.hasRetiredTables();
    // No reservation, claim, renewal or release during WAL pressure.
    if (
      !onlyRetirement &&
      (!this.checkedAt || Date.now() - this.checkedAt >= 5000 || this.pressure)
    ) {
      const reason = await this.preflight(db, signal);
      signal.throwIfAborted();
      this.checkedAt = Date.now();
      this.pressure = reason === 'checkpoint-pressure';
      if (reason === 'checkpoint-pressure') return this.defer(reason);
      if (reason) {
        this.checkedAt = 0;
        this.fail(reason);
        return;
      }
    }
    // A new busy episode can start while the disk probe is pending.
    if (
      episode !== this.episode &&
      this.nextEligibleAt === undefined &&
      !this.governor?.isClear()
    )
      return 0;
    if (this.manual && this.active?.kind === 'code') this.release();
    if (!this.active) {
      // Knowledge is excluded by construction; see ReembedKind.
      const kinds: ReembedKind[] =
        this.manual && !this.started ? ['memory'] : ['memory', 'code'];
      for (const kind of kinds) {
        const route = schema.register(space, kind);
        const job = registry.job(route.namespaceId);
        if (
          job?.stage === 'ready' &&
          !(kind === 'memory' && this.manual) &&
          schema.resolve(route)
        ) {
          this.counts[kind] = { done: job.completed, total: job.total };
          continue;
        }
        const lease = registry.claim(route, this.owner, LEASE_MS);
        if (!lease) return this.defer('busy');
        const saved = this.turns.get(kind);
        const sameJob =
          saved?.lease.namespaceId === lease.namespaceId &&
          saved.lease.generation === lease.generation &&
          saved.lease.selectionRevision === lease.selectionRevision;
        const turn = sameJob ? saved.turn : 'dirty';
        this.turns.delete(kind);
        this.active = { kind, registry, lease, turn };
        // Only the claim consumed a sequence unless a peer intervened.
        if (!sameJob || lease.sequence !== saved.lease.sequence + 1) {
          const claimed = registry.job(lease.namespaceId);
          if (claimed)
            this.counts[kind] = {
              done: claimed.completed,
              total: claimed.total,
            };
        }
        // A reclaimed job goes straight on to its next page; no stage flicker.
        if (!sameJob) this.emit('preparing');
        break;
      }
      if (!this.active) {
        if (schema.hasRetiredTables()) {
          this.emit('retiring');
          if (schema.retireBatch()) return 0;
        }
        this.emit('ready');
        if (workspacePage) {
          try {
            await workspacePage();
          } catch {
            // degradation-audit: optional-capability - leave the scoped job pending, independent of local readiness.
            if (signal.aborted) return;
            this.logger.warn('[reembed] Workspace indexing deferred');
            this.emit('ready', undefined, true);
            return IDLE_MS;
          }
          if (signal.aborted) return;
          this.emit('ready', undefined, true);
          return 50;
        }
        return this.started ? IDLE_MS : undefined;
      }
    }
    const index = this.active;
    signal.throwIfAborted();
    index.inferred = undefined;
    const delay = await this.processIndex(index, db, schema);
    if (
      signal.aborted ||
      delay !== 0 ||
      admission !== 'paced' ||
      this.nextEligibleAt === undefined
    )
      return delay;

    this.backoff = 250;
    const pause = index.inferred
      ? PACED_INFERENCE_PAUSE_MS
      : PACED_SCAN_PAUSE_MS;
    this.nextEligibleAt = Date.now() + pause;
    if (index.inferred === 'page' && this.active === index && !index.coverage) {
      this.turns.set(index.kind, { lease: index.lease, turn: index.turn });
      this.release();
    }
    return pause;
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
      if (this.embedder.warmup) {
        index.inferred = 'warmup';
        await this.withHeartbeat(index, () => this.embedder.warmup?.());
      }
      signal.throwIfAborted();
      this.warmed = true;
      return 0;
    }
    if (!installed) {
      const handle = schema.ensure(space, kind, lease);
      signal.throwIfAborted();
      if (!handle && !schema.available()) {
        this.fail('unavailable');
        return;
      }
      if (!handle) return this.defer('busy');
      if (handle.generation !== lease.generation) this.release();
      return 0;
    }
    if (schema.hasRetiredTables()) {
      this.emit('retiring');
      if (schema.retireBatch()) return 0;
    }
    // A persisted full rebuild already covers earlier pages, even across a restart.
    if (kind === 'memory' && this.manual && job.stage === 'rebuilding')
      this.manual.reset = false;
    const manual = kind === 'memory' && this.manual?.reset;
    if (manual || job.stage === 'pending' || job.stage === 'installing') {
      const scan = (index.count ??= scanCoverage(db, kind));
      const count = db.transaction(() => scan.next())();
      if (!count.done) return 0;
      const progress = initial(
        manual ? 'rebuilding' : 'embedding',
        count.value,
      );
      const next = registry.checkpoint(lease, progress, () => true);
      if (next && manual && this.manual) this.manual.reset = false;
      index.turn = 'dirty';
      index.count = undefined;
      index.coverage = undefined;
      return this.advance(index, next);
    }
    this.emit('embedding');
    signal.throwIfAborted();
    const next = await this.page(db, index, job);
    signal.throwIfAborted();
    return this.advance(index, next);
  }

  private advance(index: ActiveIndex, next: IndexLease | null) {
    if (!next) {
      // An edit racing a repair can invalidate its acknowledgment alone.
      const retained =
        !!index.coverage && index.registry.renew(index.lease, LEASE_MS);
      return this.defer('busy', retained);
    }
    const published = next.sequence !== index.lease.sequence;
    index.lease = next;
    const job = index.registry.job(next.namespaceId);
    if (!job) return this.defer('busy');
    this.counts[index.kind] = { done: job.completed, total: job.total };
    if (published) this.emit(this.current?.stage ?? 'preparing');
    if (job.stage === 'ready') {
      this.release();
      if (index.kind === 'memory' && this.manual && !this.manual.reset) {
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

  private async withHeartbeat<T>(index: ActiveIndex, work: () => T) {
    const { signal } = this.controller;
    const { registry, lease } = index;
    const heartbeat = setInterval(() => {
      try {
        if (!registry.renew(lease, LEASE_MS)) clearInterval(heartbeat);
      } catch (error) {
        this.logger.warn('[reembed] Inference lease renewal failed', {
          busy: busy(error),
        });
      }
    }, LEASE_MS / 3);
    heartbeat.unref?.();
    const stop = () => clearInterval(heartbeat);
    signal.addEventListener('abort', stop, { once: true });
    try {
      return await work();
    } finally {
      stop();
      signal.removeEventListener('abort', stop);
    }
  }

  private async infer(index: ActiveIndex, texts: readonly string[]) {
    const signal = this.controller.signal;
    signal.throwIfAborted();
    if (!texts.length) return [];
    index.inferred = 'page';
    const result = await this.withHeartbeat(index, () =>
      this.embedder.embed(texts, { inputType: 'document', signal }),
    );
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
    const { signal } = this.controller;
    const { lease, registry, kind } = index;
    const queued = registry.dirty(lease.namespaceId);
    const live = job.stage === 'embedding' || job.stage === 'rebuilding';
    if ((!live || index.turn === 'drain') && !queued.length)
      return this.reconcile(db, index, job);
    const dirty = live && index.turn === 'cursor' ? [] : queued;
    const progress = (size: number, cursor: string): IndexProgress => {
      const completed = job.completed + size;
      return dirty.length
        ? job
        : {
            stage: job.stage === 'rebuilding' ? 'rebuilding' : 'embedding',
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
        // Inline inserts and dirty repairs may already have covered part
        // of this page. A manual rebuild still overwrites every vector.
        const missing = !dirty.length && job.stage === 'embedding';
        const handle = new VectorIndexSchemaService(db).resolve(lease);
        if (!handle) return null;
        const existing = missing
          ? db.prepare(`SELECT 1 FROM ${handle.table}_rowids WHERE rowid=?`)
          : null;
        const rows = existing
          ? page.rows.filter((row) => !existing.get(row.rowid))
          : page.rows;
        const vectors = await this.infer(
          index,
          rows.map((row) => row.text),
        );
        signal.throwIfAborted();
        const next = publishMemoryPage(
          db,
          lease,
          progress(page.rows.length, String(last?.rowid)),
          { ...page, rows },
          vectors,
        );
        if (next && live && index.turn !== 'drain')
          index.turn = dirty.length ? 'cursor' : 'dirty';
        return next;
      }
    } else {
      const page = readCodePage(db, lease, job.cursor, dirty);
      if (!page) return null;
      const last = page.hashes.at(-1);
      if (last !== undefined) {
        // A legacy peer may have written a model-salted hash after normalization.
        const mismatches = page.sources.filter(
          (row) => textHash(row.text) !== row.text_hash,
        );
        if (mismatches.length)
          return registry.publish(lease, job, () => {
            const update = db.prepare(
              'UPDATE code_symbols SET text_hash=? WHERE id=? AND workspace_root=? AND text=? AND text_hash=?',
            );
            for (const row of mismatches) {
              const hash = textHash(row.text);
              if (
                update.run(
                  hash,
                  row.id,
                  row.workspace_root,
                  row.text,
                  row.text_hash,
                ).changes
              ) {
                registry.markDirty(lease.namespaceId, {
                  sourceKey: hash,
                  sourceRevision: randomUUID(),
                });
                queueWorkspaceVectors(db, 'code', [hash], row.workspace_root);
              }
            }
            return true;
          });
        const vectors = await this.infer(
          index,
          page.sources.map((row) => row.text),
        );
        signal.throwIfAborted();
        const next = publishCodePage(
          db,
          lease,
          progress(page.hashes.length, last),
          page,
          vectors,
        );
        if (next && live && index.turn !== 'drain')
          index.turn = dirty.length ? 'cursor' : 'dirty';
        return next;
      }
    }
    signal.throwIfAborted();
    index.turn = 'drain';
    return queued.length ? lease : this.reconcile(db, index, job);
  }

  private reconcile(
    db: SqliteDatabase,
    index: ActiveIndex,
    job: IndexProgress,
  ) {
    const { lease, registry, kind } = index;
    const handle = new VectorIndexSchemaService(db).resolve(lease);
    if (!handle) return null;
    const scan = (index.coverage ??= scanCoverage(db, kind, handle));
    const page = db.transaction(() => scan.next())();
    if (!page.done) {
      if (!page.value.length) return lease;
      return registry.publish(lease, job, (current) => {
        for (const gap of page.value) {
          if (typeof gap === 'number') {
            // Recheck rowid reuse after the maintenance snapshot.
            if (
              !db.prepare('SELECT 1 FROM memory_chunks WHERE rowid=?').get(gap)
            )
              db.prepare(`DELETE FROM ${current.table} WHERE rowid=?`).run(
                BigInt(gap),
              );
          } else
            registry.markDirty(lease.namespaceId, {
              sourceKey: gap,
              sourceRevision: randomUUID(),
            });
        }
        return true;
      });
    }
    // A cascade can remove the last occurrence without leaving a dirty key.
    // Share the source snapshot with publication so a concurrent writer
    // forces a retry instead of committing an obsolete count.
    return db.transaction(() => {
      const sql =
        kind === 'memory'
          ? 'SELECT count(*) n FROM memory_chunks c JOIN memories m ON c.memory_id=m.id WHERE c.owned=(m.owner_bot_id IS NOT NULL)'
          : 'SELECT count(DISTINCT text_hash) n FROM code_symbols';
      const total = (db.prepare(sql).get() as { n: number }).n;
      return registry.publish(
        lease,
        { stage: 'ready', cursor: job.cursor, completed: total, total },
        () => true,
      );
    })();
  }

  private async preflight(
    db: SqliteDatabase,
    signal: AbortSignal,
  ): Promise<Reason | undefined> {
    const path = this.connection.dbPath;
    if (!path || path === ':memory:') return;
    const disk = await statfs(path);
    signal.throwIfAborted();
    const wal = statSync(path + '-wal', { throwIfNoEntry: false })?.size ?? 0;
    const growing =
      this.walBytes > 512 * MIB && wal - this.walBytes >= 32 * MIB;
    this.walBytes = wal;
    if (growing) return 'checkpoint-pressure';
    // Backup and current WAL are already allocated. Reserve incremental WAL,
    // weights and the next window of destination writes. Recheck every 5 s.
    const highWater = (table: string) =>
      (
        db.prepare(`SELECT max(rowid) n FROM ${table}`).get() as {
          n: number | null;
        }
      ).n ?? 0;
    const rows = Math.min(
      65536,
      highWater('memory_chunks') + highWater('code_symbols'),
    );
    const required =
      256 * MIB + 320 * MIB + rows * (this.embedder.dim * 4 + 128);
    if (disk.bavail * disk.bsize < required) return 'low-disk';
    return undefined;
  }
}
