import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import type { SessionUsageContribution, UsageReconciliationTrigger } from '@ptah-extension/platform-core';

export interface ReconciliationCursor {
  sourceId: string;
  sourcePath: string;
  fingerprint: string;
  mtimeMs: number;
  /** Byte offset for line-oriented files; a database collector may store a rowid high-water mark. */
  byteOffset: number;
  lastEventKey: string | null;
}

export interface CollectResult {
  events: readonly SessionUsageContribution[];
  next: ReconciliationCursor;
  more: boolean;
  /**
   * Work this chunk cost against the pass byte budget. Collectors whose cursor
   * is not a byte offset (e.g. a SQLite rowid) report it; JSONL collectors omit
   * it and are charged the cursor delta.
   */
  consumedBytes?: number;
  /** Records in this chunk that could not be parsed. */
  malformed?: number;
  /** Parsed records in this chunk that were deliberately not imported. */
  skipped?: number;
}

export interface ReconciliationCollector {
  readonly sourceId: string;
  collect(path: string, cursor: ReconciliationCursor | null, budgetBytes: number): Promise<CollectResult>;
}

/** A collector that discovers its own roots and files; appended after Claude and Codex. */
export interface ImportCollector extends ReconciliationCollector {
  listRoots(): Promise<readonly string[]>;
  listFiles(root: string, startAfter?: string): AsyncIterable<string>;
}

export type ReconciliationImportState = 'importing' | 'caught-up' | 'missing' | 'error';

/** Structural copy of the persisted `usage_import_status` row. */
export interface ReconciliationImportStatus {
  sourceId: string;
  state: ReconciliationImportState;
  windowStartMs: number | null;
  firstPassStartedAtMs: number | null;
  caughtUpAtMs: number | null;
  lastPassAtMs: number | null;
  lastError: string | null;
  malformedRecords: number;
  skippedRecords: number;
  updatedAtMs: number;
}

/**
 * An import status write: an omitted field keeps its stored value, `null`
 * clears it, counts are absolute and `windowStartMs` is only written while unset.
 */
export type ReconciliationImportStatusPatch = Partial<Omit<ReconciliationImportStatus, 'sourceId' | 'updatedAtMs'>> & {
  state: ReconciliationImportState;
};

export interface ReconciliationCursorStore {
  load(sourceId: string, sourcePath: string): Promise<ReconciliationCursor | null>;
  commit(cursor: ReconciliationCursor, events: readonly SessionUsageContribution[]): Promise<void>;
  loadDiscoveryKey?(): Promise<string | null>;
  saveDiscoveryKey?(key: string | null): Promise<void>;
  loadImportStatus?(sourceId: string): Promise<ReconciliationImportStatus | null>;
  saveImportStatus?(sourceId: string, patch: ReconciliationImportStatusPatch): Promise<void>;
}

export interface ReconciliationSources {
  listClaudeRoots(): Promise<readonly string[]>;
  listCodexRoots(): Promise<readonly string[]>;
  listClaudeFiles(root: string, startAfter?: string): AsyncIterable<string>;
  listCodexFiles(root: string, startAfter?: string): AsyncIterable<string>;
  realpath(path: string): Promise<string>;
}

/** Non-blocking request for a bounded reconciliation pass (bound to `USAGE_RECONCILIATION_TOKENS.REFRESH`). */
export interface UsageReconciliationRefresh {
  requestRefresh(): void;
}

export const USAGE_RECONCILIATION_TOKENS = {
  CLAUDE_COLLECTOR: Symbol.for('UsageReconciliationClaudeCollector'),
  CODEX_COLLECTOR: Symbol.for('UsageReconciliationCodexCollector'),
  SOURCES: Symbol.for('UsageReconciliationSources'),
  CURSOR_STORE: Symbol.for('UsageReconciliationCursorStore'),
  IMPORT_COLLECTORS: Symbol.for('UsageReconciliationImportCollectors'),
  REFRESH: Symbol.for('UsageReconciliationRefresh'),
} as const;

const BYTE_BUDGET = 1024 * 1024;
const PASS_FILE_BUDGET = 16;
const PASS_DISCOVERY_BUDGET = 64;
const PASS_BYTE_BUDGET = 4 * BYTE_BUDGET;
const MAX_PENDING_PASSES = 4;
const CONTINUATION_MS = 2_001;
const ACTIVE_IDLE_MS = 15 * 60_000;
const QUIET_IDLE_MS = 60 * 60_000;
const REFRESH_MIN_INTERVAL_MS = 60_000;
/** A completed import covers this far back from its first pass. */
const IMPORT_HORIZON_MS = 90 * 24 * 60 * 60_000;
const MAX_ERROR_LENGTH = 500;
/** Claude and Codex come first; import collectors start at this index. */
const FIRST_IMPORT_INDEX = 2;

type DiscoveryKey = { source: number; root: string; file: string; pending?: boolean; pendingPasses?: number };

function discoveryKeySchema(collectorCount: number) {
  return z.object({
    source: z.number().int().min(0).max(collectorCount - 1),
    root: z.string().min(1),
    file: z.string().min(1),
    pending: z.boolean().optional(),
    pendingPasses: z.number().int().min(0).optional(),
  });
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

function isFileChanged(error: unknown): boolean {
  return error instanceof Error && error.message === 'File changed';
}

/** A short, path-free reason for `usage_import_status.last_error`. */
function failureReason(stage: string, error: unknown): string {
  const code = typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : error instanceof Error ? error.name : 'unknown error';
  return `${stage} failed (${code})`.slice(0, MAX_ERROR_LENGTH);
}

interface FileScanResult {
  changed: boolean;
  bytes: number;
  complete: boolean;
  /** Path-free reason when the read failed other than by a concurrent change or deletion. */
  failure: string | null;
  malformed: number;
  skipped: number;
}

@injectable()
export class UsageReconciliationService implements UsageReconciliationTrigger, UsageReconciliationRefresh {
  private started = false;
  private discoveryKey: DiscoveryKey | null = null;
  private discoveryLoaded = false;
  private running = false;
  private followUp = false;
  private passIncomplete = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private firstTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private idleDelayMs = ACTIVE_IDLE_MS;
  private afterPass?: () => Promise<void>;
  private lastBackfillAt = 0;
  private lastPassEndedAt = 0;
  private readonly collectors: readonly ReconciliationCollector[];
  private readonly imports: readonly ImportCollector[];
  private readonly keySchema: ReturnType<typeof discoveryKeySchema>;
  // Import status bookkeeping for the current discovery cycle (indexes into `collectors`).
  /** Start of the current cycle when it began in this process; null for a cycle resumed after a restart. */
  private cycleStartedAtMs: number | null = null;
  private readonly cycleErrors = new Set<number>();
  private readonly cycleIncomplete = new Set<number>();
  private readonly cycleEnumerated = new Set<number>();
  private readonly cyclePresent = new Set<number>();
  private readonly observed = new Set<number>();
  private readonly pendingCounts = new Map<number, { malformed: number; skipped: number }>();

  constructor(
    @inject(USAGE_RECONCILIATION_TOKENS.CLAUDE_COLLECTOR) claude: ReconciliationCollector,
    @inject(USAGE_RECONCILIATION_TOKENS.CODEX_COLLECTOR) codex: ReconciliationCollector,
    @inject(USAGE_RECONCILIATION_TOKENS.SOURCES) private readonly sources: ReconciliationSources,
    @inject(USAGE_RECONCILIATION_TOKENS.CURSOR_STORE) private readonly cursors: ReconciliationCursorStore,
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'debug' | 'warn' | 'error'>,
    @inject(USAGE_RECONCILIATION_TOKENS.IMPORT_COLLECTORS, { isOptional: true }) imports?: readonly ImportCollector[],
  ) {
    this.imports = imports ?? [];
    this.collectors = [claude, codex, ...this.imports];
    this.keySchema = discoveryKeySchema(this.collectors.length);
  }

  setAfterPass(fn: () => Promise<void>): void {
    this.afterPass = fn;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.idleDelayMs = ACTIVE_IDLE_MS;
    this.lastBackfillAt = 0;
    this.firstTimer = setTimeout(() => {
      this.firstTimer = null;
      this.requestPass();
    }, 0);
    this.firstTimer.unref();
  }

  stop(): void {
    this.started = false;
    this.followUp = false;
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.idleTimer) clearTimeout(this.idleTimer);
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
    this.firstTimer = this.idleTimer = this.refreshTimer = null;
  }

  enqueue(_event: Parameters<UsageReconciliationTrigger['enqueue']>[0]): void {
    // Live Ptah usage is recorded by the reactive sink. Never scan transcripts
    // from completion notifications (TASK_2026_2254_b94b).
  }

  /**
   * Asks for one bounded pass soon. A no-op while a pass runs or is already
   * scheduled to start, and within `REFRESH_MIN_INTERVAL_MS` of the last pass.
   */
  requestRefresh(): void {
    if (!this.started || this.running || this.firstTimer || this.refreshTimer) return;
    if (this.lastPassEndedAt !== 0 && Date.now() - this.lastPassEndedAt < REFRESH_MIN_INTERVAL_MS) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = null;
      this.requestPass();
    }, 0);
    this.refreshTimer.unref();
  }

  private requestPass(): void {
    if (!this.started) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    if (this.running) {
      this.followUp = true;
      return;
    }
    void this.runPass();
  }

  private async runPass(): Promise<void> {
    this.running = true;
    this.passIncomplete = false;
    let changed = false;
    try {
      changed = await this.scan();
      await this.flushRecordCounts();
    } catch (error: unknown) {
      this.logger.error('Usage reconciliation pass failed', error instanceof Error ? error : new Error('Unknown reconciliation failure'));
    } finally {
      if (this.afterPass && (changed || this.lastBackfillAt === 0 || Date.now() - this.lastBackfillAt >= QUIET_IDLE_MS)) {
        try {
          await this.afterPass();
          this.lastBackfillAt = Date.now();
        } catch (error: unknown) {
          this.logger.error('Usage reconciliation after-pass hook failed', error instanceof Error ? error : new Error('Unknown after-pass failure'));
        }
      }
      this.running = false;
      this.lastPassEndedAt = Date.now();
      if (this.started) {
        if (this.followUp) {
          this.followUp = false;
          this.requestPass();
        } else {
          const delay = this.passIncomplete ? CONTINUATION_MS : changed ? ACTIVE_IDLE_MS : this.idleDelayMs;
          this.idleDelayMs = changed ? ACTIVE_IDLE_MS : QUIET_IDLE_MS;
          this.idleTimer = setTimeout(() => this.requestPass(), delay);
          this.idleTimer.unref();
        }
      }
    }
  }

  private async scan(): Promise<boolean> {
    if (!this.discoveryLoaded) {
      const saved = await this.cursors.loadDiscoveryKey?.();
      if (saved) {
        this.discoveryKey = this.keySchema.parse(JSON.parse(saved));
      }
      this.discoveryLoaded = true;
    }
    if (!this.discoveryKey) this.beginCycle();
    await this.observeImports();
    const roots = await Promise.all(this.collectors.map((_, index) => this.listRoots(index)));
    const seen = new Set<string>();
    let changed = false;
    if (this.discoveryKey?.pending) {
      const { source, root, file } = this.discoveryKey;
      try {
        const canonical = await this.sources.realpath(file);
        const result = await this.scanFile(this.collectors[source], canonical, PASS_BYTE_BUDGET);
        changed = result.changed;
        if (!result.complete && result.bytes >= PASS_BYTE_BUDGET) {
          const pendingPasses = (this.discoveryKey.pendingPasses ?? 0) + 1;
          const stillPending = pendingPasses < MAX_PENDING_PASSES;
          await this.noteFileResult(source, result, stillPending);
          this.discoveryKey = stillPending
            ? { source, root, file, pending: true, pendingPasses }
            : { source, root, file };
          await this.cursors.saveDiscoveryKey?.(JSON.stringify(this.discoveryKey));
          this.passIncomplete = true;
          return changed;
        }
        await this.noteFileResult(source, result, false);
      } catch (error: unknown) {
        if (!isMissing(error)) throw error;
      }
      this.discoveryKey = { source, root, file };
      await this.cursors.saveDiscoveryKey?.(JSON.stringify(this.discoveryKey));
      // Discovery resumes after this file, so continue without the idle wait.
      this.passIncomplete = true;
      return changed;
    }
    let visited = 0;
    let spentBytes = 0;
    let enumerated = 0;
    for (let index = 0; index < this.collectors.length; index++) {
      for (const root of [...roots[index]].sort().reverse()) {
        if (this.discoveryKey && (index < this.discoveryKey.source ||
          (index === this.discoveryKey.source && root > this.discoveryKey.root))) continue;
        this.cycleEnumerated.add(index);
        try {
          const startAfter = this.discoveryKey?.source === index && this.discoveryKey.root === root
            ? this.discoveryKey.file : undefined;
          for await (const file of this.listFiles(index, root, startAfter)) {
            this.cyclePresent.add(index);
            if (!this.started) return changed;
            if (visited >= PASS_FILE_BUDGET || spentBytes >= PASS_BYTE_BUDGET || enumerated >= PASS_DISCOVERY_BUDGET) {
              await this.cursors.saveDiscoveryKey?.(JSON.stringify(this.discoveryKey));
              this.passIncomplete = true;
              return changed;
            }
            enumerated++;
            let canonical: string;
            try {
              canonical = await this.sources.realpath(file);
            } catch (error: unknown) {
              if (isMissing(error)) {
                this.discoveryKey = { source: index, root, file };
                continue;
              }
              throw error;
            }
            this.discoveryKey = { source: index, root, file };
            if (seen.has(canonical)) continue;
            seen.add(canonical);
            visited++;
            const result = await this.scanFile(this.collectors[index], canonical, PASS_BYTE_BUDGET - spentBytes);
            spentBytes += result.bytes;
            changed = result.changed || changed;
            const pending = !result.complete && spentBytes >= PASS_BYTE_BUDGET;
            await this.noteFileResult(index, result, pending);
            if (pending) {
              this.discoveryKey = { source: index, root, file, pending: true, pendingPasses: 1 };
              await this.cursors.saveDiscoveryKey?.(JSON.stringify(this.discoveryKey));
              this.passIncomplete = true;
              return changed;
            }
            await yieldImmediate();
          }
          this.cyclePresent.add(index);
        } catch (error: unknown) {
          if (isMissing(error)) continue;
          this.logger.warn('Usage reconciliation root scan failed', error);
          await this.recordImportError(index, failureReason('Root scan', error));
        }
      }
    }
    this.discoveryKey = null;
    await this.cursors.saveDiscoveryKey?.(null);
    await this.completeCycle(roots);
    return changed;
  }

  private listFiles(index: number, root: string, startAfter: string | undefined): AsyncIterable<string> {
    if (index === 0) return this.sources.listClaudeFiles(root, startAfter);
    if (index === 1) return this.sources.listCodexFiles(root, startAfter);
    return this.imports[index - FIRST_IMPORT_INDEX].listFiles(root, startAfter);
  }

  private async listRoots(index: number): Promise<readonly string[]> {
    if (index === 0) return this.sources.listClaudeRoots();
    if (index === 1) return this.sources.listCodexRoots();
    try {
      return await this.imports[index - FIRST_IMPORT_INDEX].listRoots();
    } catch (error: unknown) {
      // degradation-audit: reported - a missing provider directory becomes the
      // `missing` import status when the cycle completes; any other failure is
      // logged and stored as that provider's `error` status.
      if (!isMissing(error)) {
        this.logger.warn('Usage reconciliation root listing failed', error);
        await this.recordImportError(index, failureReason('Root listing', error));
      }
      return [];
    }
  }

  private tracksImports(): boolean {
    return this.cursors.loadImportStatus !== undefined && this.cursors.saveImportStatus !== undefined;
  }

  private beginCycle(): void {
    this.cycleStartedAtMs = Date.now();
    this.cycleErrors.clear();
    this.cycleIncomplete.clear();
    this.cycleEnumerated.clear();
    this.cyclePresent.clear();
  }

  /** The first time this process sees an import collector without a status row, it is `importing`. */
  private async observeImports(): Promise<void> {
    if (!this.tracksImports()) return;
    for (let index = FIRST_IMPORT_INDEX; index < this.collectors.length; index++) {
      if (this.observed.has(index)) continue;
      const sourceId = this.collectors[index].sourceId;
      if (!(await this.cursors.loadImportStatus?.(sourceId))) {
        const now = Date.now();
        await this.cursors.saveImportStatus?.(sourceId, { state: 'importing', firstPassStartedAtMs: now, lastPassAtMs: now });
      }
      this.observed.add(index);
    }
  }

  private async noteFileResult(index: number, result: FileScanResult, pending: boolean): Promise<void> {
    if (index < FIRST_IMPORT_INDEX) return;
    if (result.malformed > 0 || result.skipped > 0) {
      const counts = this.pendingCounts.get(index) ?? { malformed: 0, skipped: 0 };
      counts.malformed += result.malformed;
      counts.skipped += result.skipped;
      this.pendingCounts.set(index, counts);
    }
    if (result.failure !== null) {
      await this.recordImportError(index, result.failure);
    } else if (!result.complete && !pending) {
      this.cycleIncomplete.add(index);
    }
  }

  private async recordImportError(index: number, reason: string): Promise<void> {
    if (index < FIRST_IMPORT_INDEX) return;
    this.cycleErrors.add(index);
    await this.cursors.saveImportStatus?.(this.collectors[index].sourceId, { state: 'error', lastError: reason, lastPassAtMs: Date.now() });
  }

  /**
   * Runs when discovery wraps (`discoveryKey = null`). A collector errored in
   * this cycle keeps `error`, as does a stored error this process cannot place
   * before the cycle start (the cycle resumed after a restart). A collector with
   * a file left unread stays as it is until a later cycle completes it.
   */
  private async completeCycle(roots: readonly (readonly string[])[]): Promise<void> {
    if (!this.tracksImports()) return;
    const now = Date.now();
    for (let index = FIRST_IMPORT_INDEX; index < this.collectors.length; index++) {
      if (this.cycleErrors.has(index) || this.cycleIncomplete.has(index)) continue;
      const sourceId = this.collectors[index].sourceId;
      const stored = await this.cursors.loadImportStatus?.(sourceId);
      if (stored?.state === 'error' && (this.cycleStartedAtMs === null || (stored.lastPassAtMs ?? now) >= this.cycleStartedAtMs)) continue;
      const missing = roots[index].length === 0 || (this.cycleEnumerated.has(index) && !this.cyclePresent.has(index));
      if (missing) {
        await this.cursors.saveImportStatus?.(sourceId, { state: 'missing', lastError: null, lastPassAtMs: now });
        continue;
      }
      const patch: ReconciliationImportStatusPatch = { state: 'caught-up', caughtUpAtMs: now, lastPassAtMs: now, lastError: null };
      if (stored?.windowStartMs == null) {
        patch.windowStartMs = (stored?.firstPassStartedAtMs ?? this.cycleStartedAtMs ?? now) - IMPORT_HORIZON_MS;
      }
      await this.cursors.saveImportStatus?.(sourceId, patch);
    }
  }

  /** Adds this pass's malformed/skipped records to the stored absolute counts. */
  private async flushRecordCounts(): Promise<void> {
    if (!this.tracksImports()) {
      this.pendingCounts.clear();
      return;
    }
    for (const [index, counts] of [...this.pendingCounts]) {
      const sourceId = this.collectors[index].sourceId;
      const stored = await this.cursors.loadImportStatus?.(sourceId);
      await this.cursors.saveImportStatus?.(sourceId, {
        state: stored?.state ?? 'importing',
        malformedRecords: (stored?.malformedRecords ?? 0) + counts.malformed,
        skippedRecords: (stored?.skippedRecords ?? 0) + counts.skipped,
      });
      this.pendingCounts.delete(index);
    }
  }

  private async scanFile(collector: ReconciliationCollector, file: string, remainingBytes: number): Promise<FileScanResult> {
    let cursor = await this.cursors.load(collector.sourceId, file);
    let changed = false;
    let bytes = 0;
    let complete = false;
    let failure: string | null = null;
    let malformed = 0;
    let skipped = 0;
    while (this.started && bytes < remainingBytes) {
      try {
        const chunk = await collector.collect(file, cursor, Math.min(BYTE_BUDGET, remainingBytes - bytes));
        await this.cursors.commit(chunk.next, chunk.events);
        changed = changed || chunk.events.length > 0;
        malformed += chunk.malformed ?? 0;
        skipped += chunk.skipped ?? 0;
        bytes += Math.max(0, chunk.consumedBytes ?? chunk.next.byteOffset - (cursor?.byteOffset ?? 0));
        if (!chunk.more || chunk.next.byteOffset === cursor?.byteOffset) {
          complete = true;
          break;
        }
        cursor = chunk.next;
        await yieldImmediate();
      } catch (error: unknown) {
        if (isFileChanged(error)) this.logger.debug('Usage source changed during read; retrying later');
        else if (isMissing(error)) this.logger.debug('Usage source disappeared during read');
        else {
          failure = failureReason('File read', error);
          this.logger.warn(`Usage reconciliation file scan failed at ${file}:${cursor?.byteOffset ?? 0}`, error);
        }
        break;
      }
    }
    return { changed, bytes, complete, failure, malformed, skipped };
  }
}
