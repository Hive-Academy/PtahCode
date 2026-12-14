import { setImmediate as yieldImmediate } from 'node:timers/promises';
import { isAbsolute, normalize, relative, sep } from 'node:path';
import { inject, injectable } from 'tsyringe';
import { z } from 'zod';
import { Logger, TOKENS } from '@ptah-extension/vscode-core';
import type { UsageReconciliationTrigger } from '@ptah-extension/platform-core';
import type { UsageImportStatusPatch } from '@ptah-extension/persistence-sqlite';
import type { CodexImportRoot } from '@ptah-extension/auth-providers-tokens';
import { normalizeCodexImportRoot, resolveCodexSessions } from './sources/codex.source';
import {
  USAGE_RECONCILIATION_TOKENS,
  type ImportCollector,
  type ReconciliationCollector,
  type ReconciliationCursor,
  type ReconciliationCursorStore,
  type ReconciliationSources,
  type UsageReconciliationRefresh,
} from './usage-reconciliation.types';

export { USAGE_RECONCILIATION_TOKENS } from './usage-reconciliation.types';
export type {
  CollectResult,
  ImportCollector,
  ReconciliationCollector,
  ReconciliationCursor,
  ReconciliationCursorStore,
  ReconciliationSources,
  UsageImportHealth,
  UsageImportHealthState,
  UsageReconciliationRefresh,
} from './usage-reconciliation.types';

/**
 * Bytes per collector chunk, and so per ledger commit. Each commit holds the
 * SQLite write lock that the host's own writers wait on, so it stays small
 * (measured by usage-import-commit.perf.spec.ts).
 */
const BYTE_BUDGET = 256 * 1024;
const PASS_FILE_BUDGET = 16;
const PASS_DISCOVERY_BUDGET = 64;
const PASS_BYTE_BUDGET = 4 * 1024 * 1024;
const MAX_PENDING_PASSES = 4;
const CONTINUATION_MS = 2_001;
const ACTIVE_IDLE_MS = 15 * 60_000;
const QUIET_IDLE_MS = 60 * 60_000;
const REFRESH_MIN_INTERVAL_MS = 60_000;
/**
 * A pass that found the ledger locked stops there and the next one starts after
 * this delay, so a held lock costs one `busy_timeout` wait per pass, not one per file.
 */
const BUSY_RETRY_MS = 60_000;
/**
 * Consecutive passes whose commit found the ledger locked before the provider is
 * stored as `error`. Three passes span about two minutes of `BUSY_RETRY_MS`, which a
 * short write by another connection does not reach.
 */
const LEDGER_BUSY_ERROR_PASSES = 3;
/** `cycleErrors` key of a ledger that stayed locked. */
const LEDGER_BUSY_KEY = 'ledger';
/** A completed import covers this far back from its first pass. */
const IMPORT_HORIZON_MS = 90 * 24 * 60 * 60_000;
const MAX_ERROR_LENGTH = 500;
const CLAUDE_INDEX = 0;
const CODEX_INDEX = 1;
/** Claude and Codex come first; import collectors start at this index. */
const FIRST_IMPORT_INDEX = 2;

/** Where discovery resumes. Persisted together with the cycle's start time. */
type DiscoveryKey = { source: number; root: string; file: string; pending?: boolean; pendingPasses?: number };
type CodexScanRoot = CodexImportRoot & { canonicalRoot: string; dropped?: boolean; epoch?: number };
type ScanRoot = { root: string; accountRef?: never; canonicalRoot?: never } | CodexScanRoot;

/**
 * The persisted discovery key. `cycleStartedAtMs` is required, so a key written
 * before it existed (or by a build with more collectors) fails to parse and the
 * service starts a fresh cycle instead of resuming with an unknown start.
 * `incomplete` lists the collectors that already left a file unread or failed
 * in this cycle, so a cycle resumed after a restart cannot report them caught up.
 */
function discoveryKeySchema(collectorCount: number) {
  return z.object({
    source: z.number().int().min(0).max(collectorCount - 1),
    root: z.string().min(1),
    file: z.string().min(1),
    pending: z.boolean().optional(),
    pendingPasses: z.number().int().min(0).optional(),
    incomplete: z.array(z.number().int().min(0).max(collectorCount - 1)).max(collectorCount).optional(),
    cycleStartedAtMs: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  }).strict();
}

/**
 * Budget cost of a chunk from a collector that does not report `consumedBytes`:
 * the bytes from where the chunk started to `next.byteOffset`. A reset (new
 * fingerprint or a shorter offset) re-read the file from offset 0.
 */
function chunkBytes(previous: ReconciliationCursor | null, next: ReconciliationCursor): number {
  const reset = previous === null || next.fingerprint !== previous.fingerprint || next.byteOffset < previous.byteOffset;
  return reset ? next.byteOffset : next.byteOffset - previous.byteOffset;
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR');
}

function isFileChanged(error: unknown): boolean {
  return error instanceof Error && error.message === 'File changed';
}

/**
 * Another connection held the SQLite write lock past `busy_timeout`. Transient:
 * the next pass retries the chunk from its committed cursor.
 */
function isDatabaseBusy(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' &&
    (error.code.startsWith('SQLITE_BUSY') || error.code.startsWith('SQLITE_LOCKED'));
}

function errorCode(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string'
    ? error.code
    : error instanceof Error ? error.name : 'unknown error';
}

/** A short, path-free reason for `usage_import_status.last_error`. */
function failureReason(stage: string, error: unknown): string {
  return `${stage} failed (${errorCode(error)})`.slice(0, MAX_ERROR_LENGTH);
}

interface FileScanResult {
  changed: boolean;
  /** True when at least one chunk committed to the ledger. */
  committed: boolean;
  /** Path-free reason when a commit found the ledger locked; the scan stopped there. */
  busy: string | null;
  bytes: number;
  complete: boolean;
  /** Path-free reason when the read failed other than by a concurrent change or deletion. */
  failure: string | null;
  malformed: number;
  skipped: number;
}

/** What one finished pass did; `changed` is true when it committed at least one event. */
export interface UsageReconciliationPassOutcome {
  readonly changed: boolean;
  readonly durationMs: number;
}

@injectable()
export class UsageReconciliationService implements UsageReconciliationTrigger, UsageReconciliationRefresh {
  private started = false;
  private discoveryKey: DiscoveryKey | null = null;
  private discoveryLoaded = false;
  private running = false;
  /** The pass in flight, so `whenIdle()` can wait for it. */
  private currentPass: Promise<void> | null = null;
  private followUp = false;
  private passIncomplete = false;
  /** The pass stopped because the ledger was locked. */
  private passBusy = false;
  private idleTimer: NodeJS.Timeout | null = null;
  private firstTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private idleDelayMs = ACTIVE_IDLE_MS;
  private afterPass?: () => Promise<void>;
  private passObserver?: (outcome: UsageReconciliationPassOutcome) => Promise<void> | void;
  private lastBackfillAt = 0;
  private lastPassEndedAt = 0;
  private readonly collectors: readonly ReconciliationCollector[];
  private readonly imports: readonly ImportCollector[];
  private readonly keySchema: ReturnType<typeof discoveryKeySchema>;
  private codexRootConflicts = new Set<string>();
  // Import status bookkeeping for the current discovery cycle (indexes into `collectors`).
  /** Start of the current cycle, persisted in the discovery key; null only before the first scan. */
  private cycleStartedAtMs: number | null = null;
  /** Failures still unresolved in this cycle, per collector: `roots`, `root:<root>` or `file:<path>`. */
  private readonly cycleErrors = new Map<number, Set<string>>();
  /** Incomplete root coverage or unread files. Only a new cycle clears these saved indexes. */
  private readonly cycleIncomplete = new Set<number>();
  private readonly cycleEnumerated = new Set<number>();
  private readonly cyclePresent = new Set<number>();
  private readonly cycleCounts = new Map<number, { malformed: number; skipped: number }>();
  /** Collectors whose stored status is `error` (from this process or loaded on resume). */
  private readonly erroredCollectors = new Set<number>();
  /** Collectors whose stored status is `missing`; the first file found moves them to `importing`. */
  private readonly missingCollectors = new Set<number>();
  private readonly observed = new Set<number>();
  /** Consecutive passes, per collector, whose ledger commit found the database locked. */
  private readonly busyPasses = new Map<number, number>();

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

  /** Called at the end of every pass, changed or not, after the after-pass hook. */
  setPassObserver(fn: (outcome: UsageReconciliationPassOutcome) => Promise<void> | void): void {
    this.passObserver = fn;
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

  /**
   * Resolves once no pass is running. After `stop()` the pass in flight ends at
   * its next chunk boundary without starting another, so a host can wait for it
   * before closing the database the pass writes to.
   */
  async whenIdle(): Promise<void> {
    while (this.currentPass) await this.currentPass;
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
    const pass = this.runPass();
    this.currentPass = pass;
    // runPass catches every failure itself, so this chain never rejects.
    void pass.finally(() => {
      if (this.currentPass === pass) this.currentPass = null;
    });
  }

  private async runPass(): Promise<void> {
    this.running = true;
    this.passIncomplete = false;
    this.passBusy = false;
    const passStartedAt = Date.now();
    let changed = false;
    try {
      changed = await this.scan();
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
      if (this.passObserver) {
        try {
          await this.passObserver({ changed, durationMs: Math.max(0, Date.now() - passStartedAt) });
        } catch (error: unknown) {
          // degradation-audit: reported - logged at error; the observer only
          // reports the pass, so the import schedule continues unchanged.
          this.logger.error('Usage reconciliation pass observer failed', error instanceof Error ? error : new Error('Unknown pass observer failure'));
        }
      }
      this.running = false;
      this.lastPassEndedAt = Date.now();
      if (this.started) {
        if (this.followUp) {
          this.followUp = false;
          this.requestPass();
        } else {
          const delay = this.passBusy ? BUSY_RETRY_MS : this.passIncomplete ? CONTINUATION_MS : changed ? ACTIVE_IDLE_MS : this.idleDelayMs;
          this.idleDelayMs = changed ? ACTIVE_IDLE_MS : QUIET_IDLE_MS;
          this.idleTimer = setTimeout(() => this.requestPass(), delay);
          this.idleTimer.unref();
        }
      }
    }
  }

  private async scan(): Promise<boolean> {
    if (!this.discoveryLoaded) {
      await this.loadDiscoveryKey();
      this.discoveryLoaded = true;
    }
    if (!this.discoveryKey) this.beginCycle();
    await this.observeImports();
    const roots = await Promise.all(this.collectors.map((_, index) => this.listRoots(index)));
    const seen = new Set<string>();
    let changed = false;
    if (this.discoveryKey?.pending) {
      const { source, root, file } = this.discoveryKey;
      const entry = roots[source].find((candidate) => candidate.root === root);
      // A saved Codex path can outlive the configured root that owned it.
      if (source !== CODEX_INDEX || (entry && await this.validateRoot(entry))) {
        try {
          const canonical = await this.resolveScanFile(file, entry?.canonicalRoot);
          if (canonical !== undefined) {
            await this.notePresent(source);
            const result = await this.scanFile(this.collectors[source], canonical, PASS_BYTE_BUDGET, entry);
            changed = result.changed;
            // Stopped mid-file: keep the saved key, so the next start re-reads from the cursor.
            if (!this.started) return changed;
            await this.noteLedgerWrites(source, result);
            if (result.busy !== null) {
              await this.noteFileResult(source, canonical, result, true);
              await this.stopOnBusy();
              return changed;
            }
            if (!result.complete && result.bytes >= PASS_BYTE_BUDGET) {
              const pendingPasses = (this.discoveryKey.pendingPasses ?? 0) + 1;
              const stillPending = pendingPasses < MAX_PENDING_PASSES;
              await this.noteFileResult(source, canonical, result, stillPending);
              this.discoveryKey = stillPending
                ? { source, root, file, pending: true, pendingPasses }
                : { source, root, file };
              await this.saveDiscoveryKey();
              this.passIncomplete = true;
              return changed;
            }
            await this.noteFileResult(source, canonical, result, false);
          }
        } catch (error: unknown) {
          if (!isMissing(error)) throw error;
        }
      }
      this.discoveryKey = { source, root, file };
      await this.saveDiscoveryKey();
      // Discovery resumes after this file, so continue without the idle wait.
      this.passIncomplete = true;
      return changed;
    }
    let visited = 0;
    let spentBytes = 0;
    let enumerated = 0;
    for (let index = 0; index < this.collectors.length; index++) {
      for (const entry of [...roots[index]].sort((a, b) => a.root > b.root ? -1 : a.root < b.root ? 1 : 0)) {
        const { root } = entry;
        if (this.discoveryKey && (index < this.discoveryKey.source ||
          (index === this.discoveryKey.source && root > this.discoveryKey.root))) continue;
        this.cycleEnumerated.add(index);
        try {
          if (!await this.validateRoot(entry)) continue;
          const startAfter = this.discoveryKey?.source === index && this.discoveryKey.root === root
            ? this.discoveryKey.file : undefined;
          for await (const file of this.listFiles(index, entry, startAfter)) {
            if (!await this.validateRoot(entry)) break;
            this.cyclePresent.add(index);
            if (!this.started) return changed;
            await this.notePresent(index);
            if (visited >= PASS_FILE_BUDGET || spentBytes >= PASS_BYTE_BUDGET || enumerated >= PASS_DISCOVERY_BUDGET) {
              await this.saveDiscoveryKey();
              this.passIncomplete = true;
              return changed;
            }
            enumerated++;
            let canonical: string | undefined;
            try {
              canonical = await this.resolveScanFile(file, entry.canonicalRoot);
            } catch (error: unknown) {
              if (isMissing(error)) {
                this.discoveryKey = { source: index, root, file };
                continue;
              }
              throw error;
            }
            this.discoveryKey = { source: index, root, file };
            if (canonical === undefined || seen.has(canonical)) continue;
            seen.add(canonical);
            visited++;
            const result = await this.scanFile(this.collectors[index], canonical, PASS_BYTE_BUDGET - spentBytes, entry);
            // Stopped mid-file: the unsaved position is dropped, so the next start revisits this file.
            if (!this.started) return changed;
            spentBytes += result.bytes;
            changed = result.changed || changed;
            await this.noteLedgerWrites(index, result);
            if (result.busy !== null) {
              // Revisit this file first: its uncommitted chunk is the next one to import.
              await this.noteFileResult(index, canonical, result, true);
              this.discoveryKey = { source: index, root, file, pending: true, pendingPasses: 0 };
              await this.stopOnBusy();
              return changed;
            }
            const pending = !result.complete && spentBytes >= PASS_BYTE_BUDGET;
            await this.noteFileResult(index, canonical, result, pending);
            if (entry.canonicalRoot && entry.dropped) break;
            if (pending) {
              this.discoveryKey = { source: index, root, file, pending: true, pendingPasses: 1 };
              await this.saveDiscoveryKey();
              this.passIncomplete = true;
              return changed;
            }
            await yieldImmediate();
          }
          this.cyclePresent.add(index);
          await this.clearImportError(index, `root:${root}`);
        } catch (error: unknown) {
          if (isMissing(error)) continue;
          if (index < FIRST_IMPORT_INDEX) this.cycleIncomplete.add(index);
          this.logger.warn('Usage reconciliation root scan failed', error);
          await this.recordImportError(index, `root:${root}`, failureReason('Root scan', error));
        }
      }
    }
    this.discoveryKey = null;
    await this.cursors.saveDiscoveryKey?.(null);
    // A status change (importing -> caught-up) is data the views show: report it as a change.
    const statusChanged = await this.completeCycle(roots);
    return changed || statusChanged;
  }

  /**
   * Loads the persisted discovery position and its cycle start. A key that does
   * not parse (corrupt, written before `cycleStartedAtMs`, or a `source` past the
   * current collector list) is cleared, and the pass starts a new cycle.
   */
  private async loadDiscoveryKey(): Promise<void> {
    const saved = await this.cursors.loadDiscoveryKey?.();
    if (!saved) return;
    try {
      const { cycleStartedAtMs, incomplete, ...position } = this.keySchema.parse(JSON.parse(saved));
      this.discoveryKey = position;
      this.cycleStartedAtMs = cycleStartedAtMs;
      for (const index of incomplete ?? []) this.cycleIncomplete.add(index);
    } catch (error: unknown) {
      // degradation-audit: reported - an unreadable key is logged and dropped;
      // the new cycle revisits every file from its committed cursor, so no
      // usage is lost, only the resume position.
      this.logger.warn('Usage reconciliation discarded an unreadable discovery key; starting a new cycle', error);
      this.discoveryKey = null;
      await this.cursors.saveDiscoveryKey?.(null);
    }
  }

  private async saveDiscoveryKey(): Promise<void> {
    if (!this.discoveryKey) {
      await this.cursors.saveDiscoveryKey?.(null);
      return;
    }
    const incomplete = this.unresolvedCollectors();
    await this.cursors.saveDiscoveryKey?.(JSON.stringify({
      ...this.discoveryKey,
      ...(incomplete.length > 0 ? { incomplete } : {}),
      cycleStartedAtMs: this.cycleStartedAtMs,
    }));
  }

  /**
   * Collectors that cannot be caught up when this cycle completes: a file was
   * left unread, or a file or root read failed. A `roots` listing failure is
   * left out, because the next pass lists the roots again before it reaches
   * that collector.
   */
  private unresolvedCollectors(): number[] {
    const unresolved = new Set(this.cycleIncomplete);
    for (const [index, keys] of this.cycleErrors) {
      if ([...keys].some((key) => key !== 'roots')) unresolved.add(index);
    }
    return [...unresolved].sort((a, b) => a - b);
  }

  private listFiles(index: number, { root }: ScanRoot, startAfter?: string) {
    return index === CODEX_INDEX ? this.sources.listCodexFiles(root, startAfter)
      : index === 0 ? this.sources.listClaudeFiles(root, startAfter)
      : this.imports[index - FIRST_IMPORT_INDEX].listFiles(root, startAfter);
  }

  private async listRoots(index: number): Promise<readonly ScanRoot[]> {
    if (index === CODEX_INDEX) return this.listCodexRoots();
    if (index === CLAUDE_INDEX) {
      const roots = await this.sources.listClaudeRoots();
      if (await this.sources.claudeRootCoverage?.() === 'partial') this.cycleIncomplete.add(CLAUDE_INDEX);
      return roots.map((root) => ({ root }));
    }
    try {
      const roots = await this.imports[index - FIRST_IMPORT_INDEX].listRoots();
      this.cycleErrors.get(index)?.delete('roots');
      return roots.map((root) => ({ root }));
    } catch (error: unknown) {
      // degradation-audit: reported - a missing provider directory becomes the
      // `missing` import status when the cycle completes; any other failure is
      // logged and stored as that provider's `error` status.
      if (isMissing(error)) this.cycleErrors.get(index)?.delete('roots');
      else {
        this.logger.warn('Usage reconciliation root listing failed', error);
        await this.recordImportError(index, 'roots', failureReason('Root listing', error));
      }
      return [];
    }
  }

  private async currentSessions(entry: CodexImportRoot, homePath: string): Promise<string> {
    // The fingerprint is the identity check itself, so a descriptor without one cannot be trusted.
    if (!entry.routeFingerprint) throw new Error('Codex home identity changed');
    return (await resolveCodexSessions(homePath, entry.root, entry.routeFingerprint)).root;
  }

  /**
   * The host replaced the roots after this descriptor was listed. The account that owned it may be
   * gone, while its home and its sessions path are unchanged, so no check of the home itself can
   * see that. The next pass lists the home again under its current owner.
   */
  private staleEpoch(entry: CodexScanRoot): boolean {
    return entry.epoch !== undefined && entry.epoch !== this.sources.codexRootsEpoch?.();
  }

  /** Once a descriptor fails, never retry it within the same pass. */
  private async validateRoot(entry?: ScanRoot): Promise<boolean> {
    if (!entry?.canonicalRoot) return true;
    if (entry.dropped) return false;
    // The epoch does not read the home, so it also covers a legacy descriptor, which carries no
    // home at all. Only the identity check below needs one, so that exemption stays there.
    if (!this.staleEpoch(entry)) {
      if (!entry.homePath) return true;
      try {
        // Check the epoch again after the read: the roots can be replaced while it awaits I/O, and
        // the caller commits as soon as this returns true.
        if (await this.currentSessions(entry, entry.homePath) === entry.canonicalRoot
          && !this.staleEpoch(entry)) return true;
      } catch {
        // An unreadable home or sessions entry also invalidates this descriptor.
      }
    }
    entry.dropped = true;
    this.cycleIncomplete.add(CODEX_INDEX);
    return false;
  }

  private async listCodexRoots(): Promise<CodexScanRoot[]> {
    const roots = new Map<string, CodexScanRoot>();
    const conflicts = new Set<string>();
    // Read the epoch before the listing: a later change raises it, so every entry of this listing
    // is checked again before it commits. Reading it after could stamp a new epoch on old roots.
    const epoch = this.sources.codexRootsEpoch?.();
    const listing = await this.sources.listCodexRoots();
    if (listing.coverage === 'partial') this.cycleIncomplete.add(CODEX_INDEX);
    for (const value of listing.roots) {
      const entry = normalizeCodexImportRoot(value);
      if (!entry) {
        this.cycleIncomplete.add(CODEX_INDEX);
        this.logger.warn('Usage reconciliation skipped an invalid Codex import root');
        continue;
      }
      let canonical: string;
      try {
        canonical = entry.homePath
          ? await this.currentSessions(entry, entry.homePath)
          : await this.sources.realpath(entry.root);
      } catch (error: unknown) {
        if (entry.homePath || !isMissing(error)) {
          this.cycleIncomplete.add(CODEX_INDEX);
          this.logger.warn('Usage reconciliation could not resolve a Codex import root');
          continue;
        }
        canonical = normalize(entry.root);
      }
      const previous = roots.get(canonical);
      if (!previous) {
        roots.set(canonical, { ...entry, canonicalRoot: canonical, epoch });
      } else if (previous.accountRef !== entry.accountRef) {
        if (!conflicts.has(canonical) && !this.codexRootConflicts.has(canonical)) {
          this.logger.warn('Usage reconciliation found a Codex import root assigned to multiple accounts; keeping the first');
        }
        this.cycleIncomplete.add(CODEX_INDEX);
        conflicts.add(canonical);
      }
    }
    this.codexRootConflicts = conflicts;
    return [...roots.values()];
  }

  private async resolveScanFile(file: string, canonicalRoot?: string): Promise<string | undefined> {
    const canonical = await this.sources.realpath(file);
    if (canonicalRoot === undefined) return canonical;
    const withinRoot = relative(canonicalRoot, canonical);
    if (withinRoot && withinRoot !== '..' && !withinRoot.startsWith(`..${sep}`) && !isAbsolute(withinRoot)) {
      return canonical;
    }
    this.cycleIncomplete.add(CODEX_INDEX);
    this.logger.warn('Usage reconciliation skipped a Codex rollout outside its import root');
    return undefined;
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
    this.cycleCounts.clear();
  }

  /**
   * The first time this process sees an import collector: a collector without a
   * status row is `importing`, and a stored `error` is remembered so the first
   * successful read of that collector can clear it.
   */
  private async observeImports(): Promise<void> {
    if (!this.tracksImports()) return;
    for (let index = FIRST_IMPORT_INDEX; index < this.collectors.length; index++) {
      if (this.observed.has(index)) continue;
      const sourceId = this.collectors[index].sourceId;
      const stored = await this.cursors.loadImportStatus?.(sourceId);
      if (!stored) {
        await this.cursors.saveImportStatus?.(sourceId, { state: 'importing', firstPassStartedAtMs: Date.now() });
      } else if (stored.state === 'error') {
        this.erroredCollectors.add(index);
      } else if (stored.state === 'missing') {
        this.missingCollectors.add(index);
      }
      this.observed.add(index);
    }
  }

  /**
   * A collector stored as `missing` has files again: it is `importing` from now
   * on, not `missing` until its first cycle completes.
   */
  private async notePresent(index: number): Promise<void> {
    if (!this.missingCollectors.delete(index) || !this.tracksImports()) return;
    await this.cursors.saveImportStatus?.(this.collectors[index].sourceId, { state: 'importing', lastError: null });
  }

  private async noteFileResult(index: number, file: string, result: FileScanResult, pending: boolean): Promise<void> {
    if (result.malformed > 0 || result.skipped > 0) {
      const counts = this.cycleCounts.get(index) ?? { malformed: 0, skipped: 0 };
      counts.malformed += result.malformed;
      counts.skipped += result.skipped;
      this.cycleCounts.set(index, counts);
    }
    if (index < FIRST_IMPORT_INDEX) {
      if (!result.complete && !pending) this.cycleIncomplete.add(index);
      return;
    }
    if (result.failure !== null) {
      await this.recordImportError(index, `file:${file}`, result.failure);
      return;
    }
    await this.clearImportError(index, `file:${file}`);
    if (!result.complete && !pending) this.cycleIncomplete.add(index);
  }

  /**
   * Counts consecutive passes whose commit found the ledger locked. A provider
   * still locked out after `LEDGER_BUSY_ERROR_PASSES` passes is logged and
   * stored as `error`, so a stuck writer shows instead of an endless `importing`.
   * A successful commit clears the count and that error.
   */
  private async noteLedgerWrites(index: number, result: FileScanResult): Promise<void> {
    if (result.committed) {
      this.busyPasses.delete(index);
      await this.clearImportError(index, LEDGER_BUSY_KEY);
    }
    if (result.busy === null) return;
    const passes = (this.busyPasses.get(index) ?? 0) + 1;
    this.busyPasses.set(index, passes);
    if (passes < LEDGER_BUSY_ERROR_PASSES) return;
    if (passes === LEDGER_BUSY_ERROR_PASSES) {
      this.logger.warn(`Usage ledger stayed locked for ${passes} passes of ${this.collectors[index].sourceId}; ` +
        'another connection is holding the write lock');
    }
    try {
      await this.recordImportError(index, LEDGER_BUSY_KEY, result.busy);
    } catch (error: unknown) {
      if (!isDatabaseBusy(error)) throw error;
      // A locked status write is retried by every later locked pass; the
      // warning above is already logged.
      this.logger.debug('Usage import status write found the ledger locked');
    }
  }

  /**
   * Ends a pass whose commit found the ledger locked. The discovery key keeps
   * the locked file, and the next pass starts after `BUSY_RETRY_MS`.
   */
  private async stopOnBusy(): Promise<void> {
    this.passBusy = true;
    try {
      await this.saveDiscoveryKey();
    } catch (error: unknown) {
      if (!isDatabaseBusy(error)) throw error;
      // The in-memory key still names the locked file, so this process
      // resumes there; after a restart the last saved key is used.
      this.logger.debug('Usage reconciliation could not save its discovery key while the ledger was locked');
    }
  }

  /** Stores `error` and keeps `caughtUpAtMs` and `lastPassAtMs` (the patch omits them). */
  private async recordImportError(index: number, key: string, reason: string): Promise<void> {
    if (index < FIRST_IMPORT_INDEX) return;
    const keys = this.cycleErrors.get(index) ?? new Set<string>();
    keys.add(key);
    this.cycleErrors.set(index, keys);
    this.erroredCollectors.add(index);
    this.missingCollectors.delete(index);
    await this.cursors.saveImportStatus?.(this.collectors[index].sourceId, { state: 'error', lastError: reason });
  }

  /**
   * A read of `key` succeeded. Once no failure of this collector is left in the
   * cycle, a stored `error` (from this cycle or resumed) goes back to `importing`.
   */
  private async clearImportError(index: number, key: string): Promise<void> {
    if (index < FIRST_IMPORT_INDEX || !this.tracksImports()) return;
    const keys = this.cycleErrors.get(index);
    keys?.delete(key);
    if ((keys?.size ?? 0) > 0 || !this.erroredCollectors.has(index)) return;
    this.erroredCollectors.delete(index);
    await this.cursors.saveImportStatus?.(this.collectors[index].sourceId, { state: 'importing', lastError: null });
  }

  /** Omit timestamps to retain the previous complete watermark and caught-up time. */
  private async finishPartialRootCycle(index: number): Promise<void> {
    this.missingCollectors.delete(index);
    await this.cursors.saveImportStatus?.(this.collectors[index].sourceId, { state: 'importing', cycleIncomplete: true });
  }

  /**
   * Runs when discovery wraps (`discoveryKey = null`).
   * - A collector with an unresolved failure, a file left unread, or a stored
   *   error that no read in this cycle cleared keeps its state.
   * - The others become `missing` or `caught-up`, with
   *   `lastPassAtMs = cycleStartedAtMs`: every file was visited after the cycle
   *   started. Without a known cycle start, `lastPassAtMs` is left as it is.
   * - Every import collector's malformed and skipped counts become this cycle's.
   */
  private async completeCycle(roots: readonly (readonly ScanRoot[])[]): Promise<boolean> {
    if (!this.tracksImports()) return false;
    let transitioned = false;
    const now = Date.now();
    const watermark: Pick<UsageImportStatusPatch, 'lastPassAtMs'> =
      this.cycleStartedAtMs === null ? {} : { lastPassAtMs: this.cycleStartedAtMs };
    for (let index = 0; index < this.collectors.length; index++) {
      const sourceId = this.collectors[index].sourceId;
      const counts = this.cycleCounts.get(index) ?? { malformed: 0, skipped: 0 };
      const recordCounts = { malformedRecords: counts.malformed, skippedRecords: counts.skipped };
      const stored = await this.cursors.loadImportStatus?.(sourceId);
      if (index < FIRST_IMPORT_INDEX && this.cycleIncomplete.has(index)) {
        await this.finishPartialRootCycle(index);
        if (stored?.state !== 'importing' || !stored.cycleIncomplete) transitioned = true;
        continue;
      }
      const unresolved = (this.cycleErrors.get(index)?.size ?? 0) > 0 || this.cycleIncomplete.has(index) ||
        (this.erroredCollectors.has(index) && roots[index].length > 0);
      if (unresolved) {
        await this.cursors.saveImportStatus?.(sourceId, { state: stored?.state ?? 'importing', ...recordCounts });
        if (stored === undefined || stored === null) transitioned = true;
        continue;
      }
      this.erroredCollectors.delete(index);
      const missing = roots[index].length === 0 || (this.cycleEnumerated.has(index) && !this.cyclePresent.has(index));
      if (missing) {
        await this.cursors.saveImportStatus?.(sourceId, {
          state: 'missing', cycleIncomplete: false, lastError: null, ...watermark, ...recordCounts,
        });
        if (stored?.state !== 'missing') transitioned = true;
        this.missingCollectors.add(index);
        continue;
      }
      this.missingCollectors.delete(index);
      const patch: UsageImportStatusPatch = {
        state: 'caught-up', cycleIncomplete: false, caughtUpAtMs: now, lastError: null, ...watermark, ...recordCounts,
      };
      if (stored?.windowStartMs == null) {
        patch.windowStartMs = (stored?.firstPassStartedAtMs ?? this.cycleStartedAtMs ?? now) - IMPORT_HORIZON_MS;
      }
      await this.cursors.saveImportStatus?.(sourceId, patch);
      if (stored?.state !== 'caught-up') transitioned = true;
    }
    return transitioned;
  }

  private async scanFile(collector: ReconciliationCollector, file: string, remainingBytes: number, entry?: ScanRoot): Promise<FileScanResult> {
    const accountRef = entry?.accountRef;
    let cursor = await this.cursors.load(collector.sourceId, file);
    let changed = false;
    let committed = false;
    let busy: string | null = null;
    let bytes = 0;
    let complete = false;
    let failure: string | null = null;
    let malformed = 0;
    let skipped = 0;
    while (this.started && bytes < remainingBytes) {
      try {
        const budget = Math.min(BYTE_BUDGET, remainingBytes - bytes);
        if (!await this.validateRoot(entry)) break;
        const chunk = accountRef === undefined
          ? await collector.collect(file, cursor, budget)
          : await collector.collect(file, cursor, budget, { accountRef });
        if (!await this.validateRoot(entry)) break;
        await this.cursors.commit(chunk.next, chunk.events);
        committed = true;
        changed = changed || chunk.events.length > 0;
        malformed += chunk.malformed ?? 0;
        skipped += chunk.skipped ?? 0;
        bytes += Math.max(0, chunk.consumedBytes ?? chunkBytes(cursor, chunk.next));
        // The collector could not read past a point yet: the file stays unread this cycle.
        if (chunk.incomplete) break;
        if (!chunk.more || chunk.next.byteOffset === cursor?.byteOffset) {
          complete = true;
          break;
        }
        cursor = chunk.next;
        await yieldImmediate();
      } catch (error: unknown) {
        // A read cut short by stop() is a clean abort: the cursor keeps the last commit.
        if (!this.started) break;
        if (isFileChanged(error)) this.logger.debug('Usage source changed during read; retrying later');
        else if (isMissing(error)) this.logger.debug('Usage source disappeared during read');
        else if (isDatabaseBusy(error)) {
          busy = `Usage ledger is locked by another connection (${errorCode(error)})`;
          this.logger.debug('Usage ledger was busy; retrying the chunk on a later pass');
        }
        else {
          failure = failureReason('File read', error);
          this.logger.warn(`Usage reconciliation file scan failed at ${file}:${cursor?.byteOffset ?? 0}`, error);
        }
        break;
      }
    }
    return { changed, committed, busy, bytes, complete, failure, malformed, skipped };
  }
}
