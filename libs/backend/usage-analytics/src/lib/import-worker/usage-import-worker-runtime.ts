/**
 * Message handling for the usage import utility process. Transport-free, so a
 * test drives it without a utility process or the native module; the app entry
 * (`usage-import-worker.entry.ts`) wires it to Electron's `process.parentPort`
 * and supplies `compose`, which builds the database, repositories, collectors
 * and `UsageReconciliationService` inside the worker.
 *
 * - `init` composes, starts the service and posts `ready`; a failure posts
 *   `init-failed` and the host kills this process and backs off.
 * - `refresh` asks the service for a pass (it keeps its own 60 s throttle);
 *   `roots` swaps the provider roots, and their coverage, that the service
 *   lists on its next pass. A message without coverage means complete. Each
 *   swap raises the snapshot epoch, so the pass in flight cannot commit a Codex
 *   chunk under an account reference the host has just replaced.
 * - `shutdown` stops the service, waits up to `SHUTDOWN_DRAIN_MS` for the pass
 *   in flight to reach its chunk boundary, then closes the database and posts
 *   `stopped`. Closing first would let the pass write after `stopped`.
 * - After every pass it runs `PRAGMA wal_checkpoint(PASSIVE)` outside any
 *   transaction (the composition turns this connection's auto-checkpoint off,
 *   so no checkpoint runs inside a ledger commit), then posts `pass`.
 * - Every cursor commit is timed; one slower than 100 ms is logged at warn,
 *   because the host's own writers wait on the write lock for that long.
 *
 * `handle` never throws: every failure is posted as `log` or `init-failed`.
 */
import type {
  CodexImportCoverage,
  CodexImportRoot,
  CodexRootListing,
  ReconciliationCursorStore,
} from '../usage-reconciliation.types';
import type { UsageReconciliationPassOutcome } from '../usage-reconciliation.service';
import type { UsageImportWorkerLogger } from './usage-import-worker.port';
import {
  toCodexImportRoot,
  toTransferableLogContext,
  usageImportWorkerInboundSchema,
  type ParsedUsageImportInitPayload,
  type ParsedUsageImportRoots,
  type UsageImportLogLevel,
  type UsageImportRootCoverage,
  type UsageImportWorkerOutbound,
} from './usage-import-worker-protocol';

const LOG_PREFIX = '[usage-import-worker]';
/** A commit that holds the write lock longer than this is logged: the host's writers wait that long. */
export const SLOW_COMMIT_MS = 100;
/**
 * How long `shutdown` waits for the pass in flight before it closes anyway. The
 * host waits `USAGE_IMPORT_WORKER_EXIT_WAIT_MS` (2 s) for the exit,
 * and after the drain the worker still closes the database, whose WAL checkpoint
 * can take a few hundred milliseconds, then posts `stopped`. Drain plus close
 * plus post must fit in that 2 s; 1 s of drain leaves about half a second spare.
 */
export const SHUTDOWN_DRAIN_MS = 1_000;

/** The provider roots the worker holds, normalized, with the coverage of each list. */
export interface UsageImportRootsSnapshot {
  readonly claudeRoots: readonly string[];
  readonly codexRoots: readonly CodexImportRoot[];
  readonly coverage: Readonly<UsageImportRootCoverage>;
  /**
   * Rises with every `roots` message. A pass that listed its Codex descriptors
   * under an earlier epoch stops before it commits them: the host may have
   * removed the account that owned a home whose path and identity are
   * unchanged, which no check on the home itself can see.
   */
  readonly epoch: number;
}

/** The current provider roots; replaced whenever the host sends `roots`. */
export interface UsageImportRootsHolder {
  current(): UsageImportRootsSnapshot;
}

/** The Codex listing a reconciliation pass reads from a roots snapshot. */
export function codexRootListing(snapshot: UsageImportRootsSnapshot): CodexRootListing {
  return { roots: snapshot.codexRoots, coverage: snapshot.coverage.codex };
}

/** The epoch a reconciliation pass checks before it commits a Codex chunk. */
export function codexRootsEpoch(snapshot: UsageImportRootsSnapshot): number {
  return snapshot.epoch;
}

/** The Claude coverage a reconciliation pass reads from a roots snapshot. */
export function claudeRootCoverage(snapshot: UsageImportRootsSnapshot): CodexImportCoverage {
  return snapshot.coverage.claude;
}

/** The slice of `UsageReconciliationService` the worker drives. */
export interface UsageImportService {
  start(): void;
  stop(): void;
  /** Resolves once no pass is running; called after `stop()`. */
  whenIdle(): Promise<void>;
  requestRefresh(): void;
  setPassObserver(fn: (outcome: UsageReconciliationPassOutcome) => Promise<void> | void): void;
}

/** The slice of the worker's own better-sqlite3 connection the runtime needs. */
export interface UsageImportPragmaDatabase {
  pragma(source: string): unknown;
}

export interface UsageImportComposition {
  readonly service: UsageImportService;
  readonly database: UsageImportPragmaDatabase;
  /** Closes the worker's database connection. */
  close(): void;
}

export interface UsageImportComposeHooks {
  /** Wrap the cursor store before the service is built, so its commits are timed. */
  instrumentCursorStore(store: ReconciliationCursorStore): ReconciliationCursorStore;
}

export type UsageImportCompose = (
  dbPath: string,
  roots: UsageImportRootsHolder,
  logger: UsageImportWorkerLogger,
  hooks: UsageImportComposeHooks,
) => Promise<UsageImportComposition>;

export interface UsageImportWorkerRuntimeOptions {
  readonly post: (message: UsageImportWorkerOutbound) => void;
  readonly compose: UsageImportCompose;
  readonly now?: () => number;
}

type RuntimeState = 'idle' | 'composing' | 'running' | 'stopping' | 'stopped';

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export class UsageImportWorkerRuntime {
  readonly logger: UsageImportWorkerLogger;
  private state: RuntimeState = 'idle';
  private composition: UsageImportComposition | null = null;
  private roots: UsageImportRootsSnapshot = {
    claudeRoots: [],
    codexRoots: [],
    coverage: { claude: 'complete', codex: 'complete' },
    epoch: 0,
  };
  private readonly rootsHolder: UsageImportRootsHolder = { current: () => this.roots };
  private readonly now: () => number;

  constructor(private readonly options: UsageImportWorkerRuntimeOptions) {
    this.now = options.now ?? Date.now;
    this.logger = {
      debug: (message, ...args) => this.log('debug', message, args[0]),
      info: (message, ...args) => this.log('info', message, args[0]),
      warn: (message, ...args) => this.log('warn', message, args[0]),
      error: (message, errorOrContext) =>
        this.log(
          'error',
          message instanceof Error ? message.message : message,
          errorOrContext ?? (message instanceof Error ? message : undefined),
        ),
    };
  }

  /** Entry point for every message the host posts. Never throws. */
  handle(raw: unknown): void {
    const parsed = usageImportWorkerInboundSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn(`${LOG_PREFIX} rejected an invalid host message`, {
        issues: parsed.error.issues.slice(0, 3).map((issue) => issue.message),
      });
      return;
    }
    const message = parsed.data;
    switch (message.type) {
      case 'init':
        void this.init(message);
        return;
      case 'roots':
        this.setRoots(message);
        return;
      case 'refresh':
        this.refresh();
        return;
      case 'shutdown':
        this.shutdown();
        return;
    }
  }

  /** Swaps roots and coverage together, so a pass never sees one without the other. */
  private setRoots({ claudeRoots, codexRoots, coverage }: ParsedUsageImportRoots): void {
    this.roots = {
      claudeRoots,
      codexRoots: codexRoots.map(toCodexImportRoot),
      coverage: { claude: coverage.claude, codex: coverage.codex },
      epoch: this.roots.epoch + 1,
    };
  }

  private async init(payload: ParsedUsageImportInitPayload): Promise<void> {
    if (this.state !== 'idle') {
      this.logger.warn(`${LOG_PREFIX} ignoring a second init`, { state: this.state });
      return;
    }
    this.state = 'composing';
    this.setRoots(payload);
    let composition: UsageImportComposition;
    try {
      composition = await this.options.compose(payload.dbPath, this.rootsHolder, this.logger, {
        instrumentCursorStore: (store) => this.instrumentCursorStore(store),
      });
    } catch (error: unknown) {
      // degradation-audit: reported - posted to the host as `init-failed`,
      // which logs it at warn, kills this process and backs off.
      this.state = 'stopped';
      this.send({ type: 'init-failed', message: describe(error) });
      return;
    }
    this.composition = composition;
    if (this.currentState() === 'stopping') {
      // `shutdown` arrived while composing: never start the service.
      this.finishStop();
      return;
    }
    try {
      composition.service.setPassObserver((outcome) => this.onPass(outcome));
      composition.service.start();
    } catch (error: unknown) {
      // degradation-audit: reported - posted to the host as `init-failed`.
      this.closeComposition();
      this.state = 'stopped';
      this.send({ type: 'init-failed', message: describe(error) });
      return;
    }
    this.state = 'running';
    this.send({ type: 'ready' });
  }

  /** Read the state afresh after an await; `shutdown` may have changed it meanwhile. */
  private currentState(): RuntimeState {
    return this.state;
  }

  private refresh(): void {
    if (this.state !== 'running' || !this.composition) return;
    try {
      this.composition.service.requestRefresh();
    } catch (error: unknown) {
      this.logger.error(`${LOG_PREFIX} refresh request failed`, toError(error));
    }
  }

  private shutdown(): void {
    switch (this.state) {
      case 'composing':
        this.state = 'stopping';
        return;
      case 'running':
        this.state = 'stopping';
        void this.drainAndStop();
        return;
      case 'stopping':
        return;
      case 'idle':
      case 'stopped':
        this.state = 'stopped';
        this.send({ type: 'stopped' });
        return;
    }
  }

  /**
   * Stops the service and waits for its pass in flight before closing, so no
   * ledger write runs on a closed connection. A pass that outlives
   * `SHUTDOWN_DRAIN_MS` is cut off: the store then refuses to reopen, and the
   * write it attempts fails instead of landing after `stopped`.
   */
  private async drainAndStop(): Promise<void> {
    const service = this.composition?.service;
    try {
      service?.stop();
    } catch (error: unknown) {
      this.logger.error(`${LOG_PREFIX} service stop failed`, toError(error));
    }
    if (service) {
      let timer: NodeJS.Timeout | undefined;
      const timedOut = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), SHUTDOWN_DRAIN_MS);
        timer.unref();
      });
      try {
        const outcome = await Promise.race([service.whenIdle().then(() => 'idle' as const), timedOut]);
        if (outcome === 'timeout') {
          this.logger.warn(`${LOG_PREFIX} closing with a pass still running`, { waitedMs: SHUTDOWN_DRAIN_MS });
        }
      } catch (error: unknown) {
        this.logger.error(`${LOG_PREFIX} waiting for the pass failed`, toError(error));
      } finally {
        clearTimeout(timer);
      }
    }
    this.finishStop();
  }

  private finishStop(): void {
    this.closeComposition();
    this.state = 'stopped';
    this.send({ type: 'stopped' });
  }

  private closeComposition(): void {
    const composition = this.composition;
    this.composition = null;
    if (!composition) return;
    try {
      composition.close();
    } catch (error: unknown) {
      this.logger.error(`${LOG_PREFIX} database close failed`, toError(error));
    }
  }

  /** Runs between passes, so no transaction is open on this connection. */
  private onPass(outcome: UsageReconciliationPassOutcome): void {
    const composition = this.composition;
    if (this.state !== 'running' || !composition) return;
    try {
      composition.database.pragma('wal_checkpoint(PASSIVE)');
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the main connection's
      // own auto-checkpoint and the close checkpoint still bound the WAL.
      this.logger.warn(`${LOG_PREFIX} passive WAL checkpoint failed`, { error: describe(error) });
    }
    this.send({ type: 'pass', changed: outcome.changed, durationMs: outcome.durationMs });
  }

  /**
   * The store with a timed `commit`. The wrapper inherits every other member
   * from the store through its prototype, so an optional method added to
   * `ReconciliationCursorStore` later is kept. A plain object spread would drop
   * the methods of a class instance such as the cursor repository, because
   * they live on its prototype.
   */
  private instrumentCursorStore(store: ReconciliationCursorStore): ReconciliationCursorStore {
    const commit: ReconciliationCursorStore['commit'] = async (cursor, events) => {
      const startedAt = this.now();
      try {
        await store.commit(cursor, events);
      } finally {
        const durationMs = this.now() - startedAt;
        if (durationMs > SLOW_COMMIT_MS) {
          this.logger.warn(`${LOG_PREFIX} slow ledger commit`, {
            durationMs,
            sourceId: cursor.sourceId,
            events: events.length,
          });
        }
      }
    };
    const wrapped: ReconciliationCursorStore = Object.create(store);
    return Object.assign(wrapped, { commit });
  }

  private log(level: UsageImportLogLevel, message: string, detail: unknown): void {
    if (detail instanceof Error) {
      this.send({
        type: 'log',
        level,
        message,
        error: { name: detail.name, message: detail.message, stack: detail.stack },
      });
      return;
    }
    this.send({ type: 'log', level, message, context: toTransferableLogContext(detail) });
  }

  private send(message: UsageImportWorkerOutbound): void {
    try {
      this.options.post(message);
    } catch {
      // degradation-audit: optional-capability - the parent port is the only
      // channel to the host; a failed post has nowhere else to be reported,
      // and the host's exit handling covers a dead channel.
    }
  }
}
