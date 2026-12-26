/**
 * PtahFileSettingsManager — File-based settings storage for the resolved Ptah settings directory.
 *
 * Manages settings that cannot live in VS Code's package.json contributes.configuration
 * because the marketplace scanner flags trademarked terms ("copilot", "codex", "claude", "gpt")
 * as "suspicious content".
 *
 * Internal storage uses FLAT dot-notation keys (e.g., "provider.kimi-code.baseUrl")
 * matching the existing getConfiguration('ptah', 'provider.kimi-code.baseUrl') call pattern.
 * The on-disk JSON format uses nested objects for human readability; flatten/unflatten
 * conversion happens only during file serialization/deserialization.
 *
 * Pattern: Modeled after ElectronWorkspaceProvider's loadConfigSync + persistConfig pattern.
 * Platform-agnostic: NO vscode imports. Usable from both VS Code and Electron contexts.
 *
 * Cross-process reactivity is provided via fs.watch on settings.json.
 */

import * as fs from 'fs';
import type { FSWatcher } from 'fs';
import * as fsPromises from 'fs/promises';
import * as path from 'path';
import { homedir } from 'os';
import { randomUUID } from 'crypto';
import { SettingsPersistError } from './file-settings-errors';
import {
  FILE_BASED_OBJECT_SETTINGS_KEYS,
  SKILL_SETTINGS_MIGRATIONS,
} from './file-settings-keys';

export interface FileSettingsDefaults {
  [key: string]: unknown;
}

/** Minimal disposable returned by watch(). */
export interface ISettingsWatchHandle {
  dispose(): void;
}

/** Maximum retry attempts when re-establishing a lost fs.watch watcher. */
const CROSS_PROCESS_WATCH_MAX_RETRIES = 3;
/** Debounce window in milliseconds — coalesces multiple change events from a single atomic rename. */
const CROSS_PROCESS_WATCH_DEBOUNCE_MS = 50;
/**
 * Age after which a persist() temp file of another process is treated as a
 * crash orphan. A live write lasts milliseconds, so ten minutes is far past
 * any in-flight write (including the bounded rename retries).
 */
const STALE_TEMP_FILE_AGE_MS = 10 * 60 * 1000;
const ROUTING_KEYS = new Set([
  'agentOrchestration.benchmarkSources',
  'agentOrchestration.hostRouting',
  'agentOrchestration.spawnRoutingPolicy',
  'agentOrchestration.decisionModel',
  'agentOrchestration.decisionModelPrefillTokensPerSecond',
  'agentOrchestration.laneRotation',
  'agentOrchestration.performanceRouting',
  'agentOrchestration.routingRules',
  'agentOrchestration.burnRatePenalty',
  'agentOrchestration.laneHealthBreaker',
  'agentOrchestration.routingGuidance',
]);

/**
 * Process-wide counter that keeps each persist()'s temp file name unique. It is
 * shared by every instance: two managers on one file in one process would
 * otherwise both write `<pid>.1.tmp`, and the second rename would fail.
 */
let persistTempSequence = 0;

/** Whether the active cross-process watcher is on the file or the directory. */
type CrossProcessWatchMode = 'file' | 'directory' | null;

let warnedRelativeSettingsDir = false;

export function resolvePtahSettingsDir(dirPathOverride?: string): string {
  if (dirPathOverride !== undefined) return dirPathOverride;
  const fromEnv = process.env['PTAH_SETTINGS_DIR'];
  if (fromEnv?.trim()) {
    if (path.isAbsolute(fromEnv)) return fromEnv;
    if (!warnedRelativeSettingsDir) {
      warnedRelativeSettingsDir = true;
      process.emitWarning('PTAH_SETTINGS_DIR must be absolute; using ~/.ptah');
    }
  }
  return path.join(homedir(), '.ptah');
}

/**
 * The Ptah home directory that holds the machine-wide skill store
 * (`plugins/`, `user/`, `templates/`). It follows the same rule as the
 * settings directory: the dev Electron instance sets `PTAH_SETTINGS_DIR` to
 * `~/.ptah-dev`, so its skill store is isolated from the release instance.
 * Unset (release Electron, VS Code, CLI) it is `~/.ptah`, as before.
 */
export function resolvePtahHomeDir(): string {
  return resolvePtahSettingsDir();
}

/** Seed an isolated settings file once, leaving other Ptah data in place. */
export function seedPtahSettingsFile(
  sourceDir: string,
  targetDir: string,
): void {
  const source = path.join(sourceDir, 'settings.json');
  const target = path.join(targetDir, 'settings.json');
  if (!fs.existsSync(source) || fs.existsSync(target)) return;
  const parsed: unknown = JSON.parse(fs.readFileSync(source, 'utf8'));
  if (!isJsonObject(parsed))
    throw new Error('Ptah settings seed must be a JSON object');
  // A development launch must not start a second bot poller or cron scheduler.
  const gateway = isJsonObject(parsed['gateway']) ? parsed['gateway'] : {};
  const cron = isJsonObject(parsed['cron']) ? parsed['cron'] : {};
  parsed['gateway'] = { ...gateway, enabled: false };
  parsed['cron'] = { ...cron, enabled: false };
  if ('gateway.enabled' in parsed) parsed['gateway.enabled'] = false;
  if ('cron.enabled' in parsed) parsed['cron.enabled'] = false;
  fs.mkdirSync(targetDir, { recursive: true });
  const temp = path.join(
    targetDir,
    `settings.json.seed-${process.pid}-${randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(temp, JSON.stringify(parsed, null, 2), { flag: 'wx' });
    // A hard link publishes atomically without replacing another dev's file.
    try {
      fs.linkSync(temp, target);
    } catch (error: unknown) {
      const code = fsErrorCode(error);
      if (code === 'EPERM' || code === 'EXDEV' || code === 'ENOTSUP') {
        process.emitWarning(
          error instanceof Error ? error : new Error(String(error)),
        );
        fs.copyFileSync(temp, target, fs.constants.COPYFILE_EXCL);
      } else {
        throw error;
      }
    }
  } catch (error: unknown) {
    if (fsErrorCode(error) !== 'EEXIST') throw error;
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class PtahFileSettingsManager {
  /** In-memory cache using flat dot-notation keys */
  private settings: Record<string, unknown> = {};
  /** Last persisted or reloaded image, without pending optimistic writes. */
  private committedSettings: Readonly<Record<string, unknown>> = {};
  private readonly filePath: string;
  private readonly dirPath: string;
  private readonly defaults: FileSettingsDefaults;
  /** Write serialization — prevents concurrent writes from corrupting the file */
  private writePromise: Promise<void> = Promise.resolve();
  /** The latest unresolved set() owns the optimistic value for its key. */
  private readonly pendingWrites = new Map<
    string,
    { readonly epoch: number }
  >();
  /** Counts every effective in-memory routing write, including rollback. */
  private routingConfigurationGeneration = 0;
  /** Bumped whenever a cross-process reload replaces the in-memory map. */
  private reloadEpoch = 0;
  /**
   * In-process listeners for individual setting keys.
   * Cross-process fs.watch() layers on top of these.
   */
  private readonly listeners = new Map<string, Set<(value: unknown) => void>>();
  /** Listeners of every key, see {@link watchAll}. */
  private readonly allKeysListeners = new Set<
    (changedKeys: readonly string[]) => void
  >();
  /** Active FSWatcher, set by enableCrossProcessWatch(). */
  private crossProcessWatcher: FSWatcher | null = null;
  /** Which path surface the active watcher is on. */
  private crossProcessWatchMode: CrossProcessWatchMode = null;
  /** The last file image that {@link readStored} parsed. */
  private stored: {
    readonly version: string;
    readonly values: Record<string, unknown>;
  } | null = null;
  /** Debounce timer handle for coalescing rapid change events. */
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  /** Whether enableCrossProcessWatch() has been called (guards against double-init). */
  private crossProcessWatchEnabled = false;
  /** Retry counter for re-establishing the watcher after a rename-induced loss. */
  private watcherRetries = 0;
  /** Whether a rename-triggered re-establish is already pending (prevents stacking). */
  private fileRenameReestablishPending = false;

  constructor(defaults: FileSettingsDefaults, dirPathOverride?: string) {
    this.dirPath = resolvePtahSettingsDir(dirPathOverride);
    this.filePath = path.join(this.dirPath, 'settings.json');
    this.defaults = defaults;
    this.loadSync();
  }

  /**
   * Get a setting value.
   *
   * Lookup order:
   * 1. In-memory cache (user-set values)
   * 2. Caller-provided defaultValue
   * 3. Constructor-provided defaults (from FILE_BASED_SETTINGS_DEFAULTS)
   */
  get<T>(key: string, defaultValue?: T): T | undefined {
    const value = this.settings[key];
    if (value !== undefined) return value as T;
    if (defaultValue !== undefined) return defaultValue;
    const registeredDefault = this.defaults[key];
    return registeredDefault !== undefined
      ? (registeredDefault as T)
      : undefined;
  }

  /**
   * Read multiple settings synchronously in a single turn using the same
   * lookup order as {@link get} (in-memory cache, then registered default).
   */
  getMany(keys: readonly string[]): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const key of keys) {
      result[key] = this.get(key);
    }
    return result;
  }

  /**
   * Whether `key` has a stored (user-set) value. Unlike {@link get}, the
   * registered default does not count, so a caller can tell an explicit
   * choice from the fallback.
   */
  has(key: string): boolean {
    return this.settings[key] !== undefined;
  }

  getRoutingConfigurationGeneration(): number {
    return this.routingConfigurationGeneration;
  }

  /**
   * Set a setting value. Updates in-memory cache, persists to disk atomically,
   * then fires in-process listeners registered via watch().
   *
   * When the write fails, the key rolls back to its last committed value.
   * No listener fires, and the call rejects with {@link SettingsPersistError}.
   * The write queue keeps accepting writes.
   */
  async set(key: string, value: unknown): Promise<void> {
    const pending = { epoch: this.reloadEpoch };
    this.pendingWrites.set(key, pending);
    this.settings[key] = value;
    if (ROUTING_KEYS.has(key)) this.routingConfigurationGeneration += 1;
    const runWrite = () =>
      this.persistImage({ ...this.committedSettings, [key]: value });
    const write = this.writePromise.then(runWrite, runWrite);
    this.writePromise = write;
    try {
      await write;
    } catch (error: unknown) {
      // Restore only while this call still owns the key: a later set() on the
      // same key (even with an identical value) or a cross-process reload of
      // the map owns it otherwise.
      if (this.pendingWrites.get(key) === pending) {
        this.pendingWrites.delete(key);
        if (this.reloadEpoch === pending.epoch) {
          if (
            Object.prototype.hasOwnProperty.call(this.committedSettings, key)
          ) {
            this.settings[key] = this.committedSettings[key];
          } else {
            delete this.settings[key];
          }
          if (ROUTING_KEYS.has(key)) this.routingConfigurationGeneration += 1;
        }
      }
      throw error;
    }
    if (this.pendingWrites.get(key) === pending) {
      this.pendingWrites.delete(key);
      // A cross-process reload may have replaced the optimistic value.
      if (!Object.is(this.settings[key], value)) {
        this.settings[key] = value;
        if (ROUTING_KEYS.has(key)) this.routingConfigurationGeneration += 1;
      }
    }
    this.listeners.get(key)?.forEach((cb) => {
      cb(value);
    });
    this.notifyAllKeysListeners([key]);
  }

  /**
   * Atomically persist multiple settings in a single serialized disk write.
   *
   * Unlike {@link set}, in-memory state is never mutated before the atomic
   * temp-file rename succeeds: the queued step builds an immutable `nextImage`
   * from the committed settings merged with `entries`. After rename succeeds,
   * it publishes the batch values for keys without a newer optimistic write,
   * advances the routing generation when a routing key is present, fires
   * watchers in one turn, and returns the frozen `committedSlice` captured
   * inside this transaction.
   *
   * On failure, removes the temp file, leaves `this.settings` and disk
   * unchanged for those keys, fires no watchers, and throws
   * {@link SettingsPersistError}. The write queue keeps accepting writes.
   */
  async setMany(
    entries: Readonly<Record<string, unknown>>,
  ): Promise<Readonly<Record<string, unknown>>> {
    const pendingEntries: ReadonlyArray<readonly [string, unknown]> =
      Object.entries(entries);
    let committedSlice: Readonly<Record<string, unknown>> = Object.freeze({});

    const runBatch = async (): Promise<void> => {
      const nextImage: Record<string, unknown> = { ...this.committedSettings };
      for (const [key, value] of pendingEntries) {
        nextImage[key] = value;
      }
      const frozenSlice = Object.freeze(
        Object.fromEntries(
          pendingEntries.map(([key]) => [key, nextImage[key]]),
        ),
      );

      await this.persistImage(nextImage);

      let touchedRoutingKey = false;
      for (const [key, value] of pendingEntries) {
        if (this.pendingWrites.get(key)?.epoch !== this.reloadEpoch) {
          this.settings[key] = value;
        }
        if (ROUTING_KEYS.has(key)) {
          touchedRoutingKey = true;
        }
      }
      if (touchedRoutingKey) {
        this.routingConfigurationGeneration += 1;
      }
      committedSlice = frozenSlice;
      for (const [key, value] of pendingEntries) {
        this.listeners.get(key)?.forEach((cb) => {
          try {
            cb(value);
          } catch {
            console.warn(
              `[PtahFileSettingsManager] Watcher failed after committing batch key ${key}.`,
            );
          }
        });
      }
      this.notifyAllKeysListeners(pendingEntries.map(([key]) => key));
    };

    const write = this.writePromise.then(runBatch, runBatch);
    this.writePromise = write;
    await write;
    return committedSlice;
  }

  /**
   * Get the file path for external access (e.g., migration logic).
   */
  /**
   * The value of `key` in the file on disk now. Unlike {@link get}, this sees
   * neither an unfinished write nor a cached value whose change event was
   * missed. A missing or unreadable file has no value.
   */
  readStored(key: string): unknown {
    // An editor can empty or replace the file for a moment while it saves.
    for (let attempt = 0; attempt < 4; attempt++) {
      if (attempt)
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);
      try {
        const { mtimeNs, ctimeNs, size, ino } = fs.statSync(this.filePath, {
          bigint: true,
        });
        const version = [mtimeNs, ctimeNs, size, ino].join('/');
        if (this.stored?.version !== version) {
          const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
          this.stored = { version, values: flattenObject(parsed) };
        }
        return this.stored.values[key];
      } catch {
        this.stored = null;
      }
    }
    return undefined;
  }

  getFilePath(): string {
    return this.filePath;
  }

  /**
   * Subscribe to in-process changes on a single settings key.
   *
   * The callback fires whenever `set(key, value)` resolves successfully.
   * This covers in-process writes only — cross-process reactivity is handled
   * by `enableCrossProcessWatch()` via fs.watch on settings.json.
   *
   * Returns a disposable handle to unsubscribe.
   */
  watch(key: string, cb: (value: unknown) => void): ISettingsWatchHandle {
    if (!this.listeners.has(key)) {
      this.listeners.set(key, new Set());
    }
    this.listeners.get(key)!.add(cb);
    return {
      dispose: () => {
        this.listeners.get(key)?.delete(cb);
      },
    };
  }

  /**
   * The settings that are in the file NOW, as flat keys. It does not use the
   * cache, so it is right also when the file watcher missed an event. A
   * missing file has no settings.
   *
   * @throws when the file cannot be read or is not a JSON object.
   */
  readFileImage(): Readonly<Record<string, unknown>> {
    let raw: string;
    try {
      raw = fs.readFileSync(this.filePath, 'utf-8');
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    const parsed: unknown = JSON.parse(raw);
    if (!isJsonObject(parsed)) {
      throw new Error('The settings file is not a JSON object.');
    }
    return flattenObject(parsed);
  }

  /**
   * Subscribe to changes of every key, for callers whose keys are not known
   * beforehand. Covers `set`, `setMany` and, with `enableCrossProcessWatch()`,
   * an edit of the file by another process. One call per write or reload. An
   * empty list means that the file was deleted or is not valid: the cache then
   * keeps the previous values, and {@link readFileImage} tells the difference.
   */
  watchAll(cb: (changedKeys: readonly string[]) => void): ISettingsWatchHandle {
    this.allKeysListeners.add(cb);
    return { dispose: () => this.allKeysListeners.delete(cb) };
  }

  /** The write or reload is already done, so a failing listener is only logged. */
  private notifyAllKeysListeners(changedKeys: readonly string[]): void {
    for (const cb of this.allKeysListeners) {
      try {
        cb(changedKeys);
      } catch (error: unknown) {
        console.warn(
          `[PtahFileSettingsManager] A settings listener failed (${fsErrorCode(error)})`,
        );
      }
    }
  }

  /**
   * Enable cross-process change detection by watching the settings file with
   * Node's built-in `fs.watch`.
   *
   * When another process writes to ~/.ptah/settings.json (via the atomic
   * tmp+rename pattern), this watcher detects the change, diffs the new file
   * contents against the in-memory cache, and fires listeners only for keys
   * whose values actually changed.
   *
   * Self-write echoes match the committed image, even when the visible cache
   * contains optimistic values for queued writes.
   *
   * Atomic-rename handling: Node emits one `change` event whose `eventType`
   * is `rename` when the inode is replaced. There is no `rename` event.
   * On that `eventType`, the watcher is re-established on this.filePath so
   * it follows the new inode.
   *
   * Error recovery: on watcher error, exponential backoff is used (up to
   * CROSS_PROCESS_WATCH_MAX_RETRIES). After that, the watcher gives up
   * gracefully — in-process changes continue to work.
   *
   * @returns A disposable that closes the watcher when called.
   */
  enableCrossProcessWatch(): ISettingsWatchHandle {
    if (this.crossProcessWatchEnabled) {
      return { dispose: () => this.disposeCrossProcessWatch() };
    }
    this.crossProcessWatchEnabled = true;
    this.watcherRetries = 0;
    this.startWatcher();
    return { dispose: () => this.disposeCrossProcessWatch() };
  }

  /**
   * Dispose the cross-process watcher and cancel any pending debounce timers.
   * Safe to call multiple times (idempotent). Handles both 'file' and 'directory' modes.
   */
  disposeCrossProcessWatch(): void {
    this.crossProcessWatchEnabled = false;
    this.fileRenameReestablishPending = false;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    if (this.crossProcessWatcher !== null) {
      this.crossProcessWatcher.close();
      this.crossProcessWatcher = null;
    }
    this.crossProcessWatchMode = null;
  }

  /**
   * Synchronously flush the current in-memory settings to disk using the same
   * atomic tmp-rename pattern as the queued writes. Safe to call from process-exit
   * handlers (will-quit, before-quit) — errors are caught and logged, never thrown.
   */
  flushSync(): void {
    try {
      fs.mkdirSync(this.dirPath, { recursive: true });

      const nested = unflattenObject(this.settings);
      const output = {
        $schema: 'https://ptah.live/schemas/settings.json',
        version: 1,
        ...nested,
      };

      const json = JSON.stringify(output, null, 2);
      const tmpPath = this.filePath + '.flush.tmp';

      fs.writeFileSync(tmpPath, json, 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
      this.committedSettings = { ...this.settings };
    } catch (error: unknown) {
      console.error(
        `[PtahFileSettingsManager] flushSync failed for ${this.filePath}:`,
        error instanceof Error ? error.message : String(error),
      );
    }
  }

  /**
   * Entry point for watcher establishment. Prefers a file-level watcher for
   * precision (no sibling-file noise). Falls back to a directory-level watcher
   * only when the file does not yet exist (first-run case). The directory watcher
   * transitions automatically to a file watcher once settings.json appears.
   */
  private startWatcher(): void {
    this.closeCurrentWatcher();

    fs.mkdirSync(this.dirPath, { recursive: true });
    if (this.tryStartFileWatch()) {
      return;
    }
    this.startDirectoryWatchForFile();
  }

  /**
   * Attempt to establish fs.watch on this.filePath.
   * Returns true on success, false when the file is absent (ENOENT).
   * Other errors are logged and also return false (watcher not established).
   */
  private tryStartFileWatch(): boolean {
    try {
      const watcher = fs.watch(this.filePath, { persistent: false });

      // FSWatcher emits `change` for both content writes and atomic
      // replacements. The first argument is `rename` or `change`; a separate
      // `rename` event is never emitted. `rename` leaves this watcher on the
      // old inode, so it has to be closed and opened again. A content
      // `change` keeps the same watcher.
      watcher.on('change', (eventType: string) => {
        if (eventType === 'rename') {
          this.handleFileRename();
        } else {
          this.scheduleDebouncedFlush();
        }
      });

      watcher.on('error', (err: Error) => {
        console.warn(
          `[PtahFileSettingsManager] fs.watch error on ${this.filePath}: ${err.message}`,
        );
        this.handleWatcherError(err);
      });

      this.crossProcessWatcher = watcher;
      this.crossProcessWatchMode = 'file';
      this.watcherRetries = 0;
      return true;
    } catch (err: unknown) {
      // degradation-audit: optional-capability - false means "no file watch";
      // every caller then watches the directory instead. A missing file is the
      // normal first-run case; other failures are logged at warn below.
      if (isNodeError(err) && err.code === 'ENOENT') {
        return false;
      }
      console.warn(
        `[PtahFileSettingsManager] fs.watch(file) failed unexpectedly on ${this.filePath}:`,
        err instanceof Error ? err.message : String(err),
      );
      return false;
    }
  }

  /**
   * Establish fs.watch on the ~/.ptah/ directory.
   * This is the fallback for first-run when settings.json does not exist yet.
   * Its sole purpose is to detect the moment settings.json appears, then
   * transition to a file-level watcher and close this directory watcher.
   *
   * It also fires the diff pipeline for changes while in this mode, so no
   * events are lost during the brief window before the file-watch takes over.
   */
  private startDirectoryWatchForFile(): void {
    try {
      const settingsFileName = path.basename(this.filePath); // 'settings.json'
      const watcher = fs.watch(
        this.dirPath,
        { persistent: false },
        (eventType: string, filename: string | Buffer | null) => {
          const name =
            filename instanceof Buffer ? filename.toString() : filename;
          if (name !== settingsFileName) return;
          this.closeCurrentWatcher();
          if (!this.tryStartFileWatch()) {
            this.startDirectoryWatchForFile();
          }
          this.scheduleDebouncedFlush();
        },
      );

      watcher.on('error', (err: Error) => {
        console.warn(
          `[PtahFileSettingsManager] fs.watch error on ${this.dirPath}: ${err.message}`,
        );
        this.handleWatcherError(err);
      });

      this.crossProcessWatcher = watcher;
      this.crossProcessWatchMode = 'directory';
      this.watcherRetries = 0;
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[PtahFileSettingsManager] Unable to start fs.watch on ${this.dirPath}: ${msg}. ` +
          `Cross-process change notifications will not be available.`,
      );
      this.crossProcessWatcher = null;
      this.crossProcessWatchMode = null;
    }
  }

  /**
   * Called when the file watcher reports eventType `rename`.
   *
   * An atomic write (tmp→rename) replaces the inode. The current FSWatcher is
   * now stale and will not see further changes on the new inode. We must:
   *   1. Fire the diff pipeline (the rename means new content landed).
   *   2. After the debounce window settles (file stable), close the stale
   *      watcher and re-establish a fresh file-watch on the same path.
   *
   * We do NOT re-establish synchronously here — doing so inside the rename
   * callback races with the rename completing on some platforms.
   */
  private handleFileRename(): void {
    if (this.fileRenameReestablishPending) return;
    this.fileRenameReestablishPending = true;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }

    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.fileRenameReestablishPending = false;
      this.processCrossProcessChange();
      if (this.crossProcessWatchEnabled) {
        this.closeCurrentWatcher();
        if (!this.tryStartFileWatch()) {
          this.startDirectoryWatchForFile();
        }
      }
    }, CROSS_PROCESS_WATCH_DEBOUNCE_MS);
  }

  /**
   * Close the currently active watcher (file or directory) without modifying
   * crossProcessWatchEnabled. Safe to call when no watcher is active.
   */
  private closeCurrentWatcher(): void {
    if (this.crossProcessWatcher !== null) {
      this.crossProcessWatcher.close();
      this.crossProcessWatcher = null;
    }
    this.crossProcessWatchMode = null;
  }

  /**
   * Schedule a debounced read-diff-notify cycle.
   * Multiple rapid content-change events are coalesced into a single cycle
   * by resetting the timer on each event. An atomic replacement is handled
   * by `handleFileRename`, which replaces this timer.
   *
   * While a rename re-establish is pending this is a no-op: the rename timer
   * already runs `processCrossProcessChange`, and cancelling it here would
   * leave `fileRenameReestablishPending` latched, so every later rename would
   * be ignored and the watcher would never follow the new inode again.
   */
  private scheduleDebouncedFlush(): void {
    if (this.fileRenameReestablishPending) return;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
    }
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      this.processCrossProcessChange();
    }, CROSS_PROCESS_WATCH_DEBOUNCE_MS);
  }

  /**
   * Handle a watcher error by attempting exponential-backoff retry.
   * After CROSS_PROCESS_WATCH_MAX_RETRIES failures, gives up gracefully.
   */
  private handleWatcherError(_err?: Error): void {
    this.closeCurrentWatcher();
    if (!this.crossProcessWatchEnabled) return;

    this.watcherRetries += 1;
    if (this.watcherRetries > CROSS_PROCESS_WATCH_MAX_RETRIES) {
      console.warn(
        `[PtahFileSettingsManager] fs.watch failed after ${CROSS_PROCESS_WATCH_MAX_RETRIES} retries on ` +
          `${this.filePath}. Cross-process reactivity disabled; in-process watch() still works.`,
      );
      return;
    }

    const backoffMs = Math.pow(2, this.watcherRetries - 1) * 100; // 100ms, 200ms, 400ms
    setTimeout(() => {
      if (this.crossProcessWatchEnabled) {
        this.startWatcher();
      }
    }, backoffMs);
  }

  /**
   * Read the settings file from disk, diff against the in-memory cache, and
   * fire listeners for any keys that changed.
   *
   * Ignore self-write echoes using the committed image so pending optimistic
   * values do not create false changes.
   */
  private processCrossProcessChange(): void {
    let freshSettings: Record<string, unknown>;

    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      freshSettings = flattenObject(parsed);
    } catch (err: unknown) {
      // degradation-audit: reported - logged at warn here; this change is
      // skipped and the cache keeps the previous settings.
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        `[PtahFileSettingsManager] Cross-process read failed for ${this.filePath}: ${msg}`,
      );
      this.notifyAllKeysListeners([]);
      return;
    }
    const committedKeys = new Set([
      ...Object.keys(this.committedSettings),
      ...Object.keys(freshSettings),
    ]);
    if (
      [...committedKeys].every((key) =>
        deepEqual(this.committedSettings[key], freshSettings[key]),
      )
    ) {
      return;
    }
    this.committedSettings = { ...freshSettings };
    const previousSettings = this.settings;
    const allKeys = new Set([
      ...Object.keys(previousSettings),
      ...Object.keys(freshSettings),
    ]);

    const changedKeys: string[] = [];
    for (const key of allKeys) {
      const oldVal = previousSettings[key];
      const newVal = freshSettings[key];
      if (!deepEqual(oldVal, newVal)) {
        changedKeys.push(key);
      }
    }

    if (changedKeys.length === 0) {
      return;
    }
    this.settings = freshSettings;
    this.reloadEpoch += 1;
    if (changedKeys.some((key) => ROUTING_KEYS.has(key))) {
      this.routingConfigurationGeneration += 1;
    }
    for (const key of changedKeys) {
      const newVal = freshSettings[key];
      this.listeners.get(key)?.forEach((cb) => {
        cb(newVal);
      });
    }
    this.notifyAllKeysListeners(changedKeys);
  }

  /**
   * Synchronously load settings from disk on construction.
   * Handles first-run gracefully (file/directory don't exist).
   * Handles corrupted JSON gracefully (logs warning, starts with empty settings).
   */
  private loadSync(): void {
    this.sweepStaleTempFiles();
    try {
      const raw = fs.readFileSync(this.filePath, 'utf-8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      this.settings = flattenObject(parsed);
      this.committedSettings = { ...this.settings };

      let migrated = false;
      for (const [oldKey, newKey] of SKILL_SETTINGS_MIGRATIONS) {
        if (
          Object.prototype.hasOwnProperty.call(this.settings, oldKey) &&
          !Object.prototype.hasOwnProperty.call(this.settings, newKey)
        ) {
          this.settings[newKey] = this.settings[oldKey];
          migrated = true;
        }
      }

      if (migrated) {
        const image = { ...this.settings };
        this.writePromise = this.writePromise
          .then(() => this.persistImage(image))
          .catch((error: unknown) => {
            console.warn(
              `[PtahFileSettingsManager] Could not migrate settings in ${this.filePath} (${fsErrorCode(error)})`,
            );
          });
      }
    } catch (error: unknown) {
      // degradation-audit: optional-capability - a missing settings file is
      // the first run and starts with empty settings; other load failures
      // are logged at warn below and also start empty.
      if (isNodeError(error) && error.code === 'ENOENT') {
        this.settings = {};
        return;
      }
      console.warn(
        `[PtahFileSettingsManager] Failed to load settings from ${this.filePath} (${fsErrorCode(error)})`,
      );
      this.settings = {};
    }
  }

  /**
   * Remove `settings.json.<pid>.<n>.tmp` files that a crashed writer left
   * behind (process death between writeFile and rename). Only files older
   * than STALE_TEMP_FILE_AGE_MS are removed, so another process's in-flight
   * write is never touched, and files of this process are always skipped.
   * Best-effort: any fs error is logged and ignored.
   */
  private sweepStaleTempFiles(): void {
    const tempName = new RegExp(
      `^${escapeRegExp(path.basename(this.filePath))}\\.(\\d+)\\.\\d+\\.tmp$`,
    );
    let entries: string[];
    try {
      entries = fs.readdirSync(this.dirPath);
    } catch {
      // degradation-audit: optional-capability - the stale temp-file sweep is
      // best-effort cleanup; an absent (first run) or unreadable directory
      // leaves nothing to sweep, and the next read or write reports its own error.
      return;
    }
    const cutoff = Date.now() - STALE_TEMP_FILE_AGE_MS;
    for (const name of entries) {
      const match = tempName.exec(name);
      if (!match || Number(match[1]) === process.pid) continue;
      const fullPath = path.join(this.dirPath, name);
      try {
        if (fs.statSync(fullPath).mtimeMs < cutoff) {
          fs.unlinkSync(fullPath);
        }
      } catch (err: unknown) {
        console.warn(
          `[PtahFileSettingsManager] Could not remove stale temp file ${fullPath}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  }

  /**
   * Persist settings to disk using atomic write (temp file + rename).
   * Creates ~/.ptah/ directory if it doesn't exist.
   * Unflattens dot-notation keys to nested JSON for human readability.
   *
   * The temp file name is unique per write (pid + counter): several processes
   * (VS Code, Electron, CLI) share settings.json, and a shared temp name lets
   * one process rename another's temp file away mid-write.
   *
   * @throws SettingsPersistError when any step of the write fails. The error
   *   carries only the filesystem code, never a settings value.
   */
  private async persistImage(
    image: Readonly<Record<string, unknown>>,
  ): Promise<void> {
    const tmpPath = `${this.filePath}.${process.pid}.${++persistTempSequence}.tmp`;
    try {
      await fsPromises.mkdir(this.dirPath, { recursive: true });
      const nested = unflattenObject(image);
      const output = {
        $schema: 'https://ptah.live/schemas/settings.json',
        version: 1,
        ...nested,
      };

      const json = JSON.stringify(output, null, 2);
      await fsPromises.writeFile(tmpPath, json, 'utf-8');
      await renameWithRetry(tmpPath, this.filePath);
      this.committedSettings = image;
    } catch (error: unknown) {
      console.warn(
        `[PtahFileSettingsManager] Failed to persist settings to ${this.filePath}:`,
        error instanceof Error ? error.message : String(error),
      );
      // Best-effort: a unique temp name would otherwise stay behind as an orphan.
      // degradation-audit: reported - the write failure itself is logged above
      // and rethrown as SettingsPersistError below; only the temp cleanup is optional.
      await fsPromises.rm(tmpPath, { force: true }).catch(() => undefined);
      throw new SettingsPersistError(fsErrorCode(error));
    }
  }
}

/** Escape a literal string for use inside a RegExp. */
function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** fs codes a Windows rename returns while another process or a scanner holds the target. */
const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
/** Backoff before each rename retry; bounded so a real lock still fails fast. */
const RENAME_RETRY_DELAYS_MS = [20, 60, 150];

/**
 * Rename the temp file over the target. On Windows a concurrent rename onto
 * the same file (another Ptah process) or an antivirus/OneDrive handle makes
 * the rename fail transiently; the rename is idempotent, so it is retried
 * with backoff before the failure is reported.
 */
async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await fsPromises.rename(from, to);
      return;
    } catch (error: unknown) {
      const delay = RENAME_RETRY_DELAYS_MS[attempt];
      if (
        delay === undefined ||
        !TRANSIENT_RENAME_CODES.has(fsErrorCode(error))
      ) {
        throw error;
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}

/**
 * Read the fs error code structurally: errors raised by Node core can come
 * from another realm (e.g. a test VM), where `instanceof Error` is false.
 */
function fsErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return 'UNKNOWN';
}

/**
 * Flatten a nested object into dot-notation keys.
 *
 * Example:
 *   { provider: { "kimi-code": { baseUrl: "abc" } } }
 *   => { "provider.kimi-code.baseUrl": "abc" }
 *
 * Skips metadata keys ($schema, version) that are not settings.
 * Leaf values (primitives, arrays, null) are kept as-is; only plain objects are recursed,
 * except the value of a key in FILE_BASED_OBJECT_SETTINGS_KEYS, which is kept whole.
 */
function flattenObject(
  obj: Record<string, unknown>,
  prefix = '',
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(obj)) {
    if (prefix === '' && (key === '$schema' || key === 'version')) {
      continue;
    }

    const flatKey = prefix ? `${prefix}.${key}` : key;

    if (isPlainObject(value) && !FILE_BASED_OBJECT_SETTINGS_KEYS.has(flatKey)) {
      Object.assign(
        result,
        flattenObject(value as Record<string, unknown>, flatKey),
      );
    } else {
      result[flatKey] = value;
    }
  }

  return result;
}

/**
 * Unflatten dot-notation keys back into a nested object.
 *
 * Example:
 *   { "provider.kimi-code.baseUrl": "abc" }
 *   => { provider: { "kimi-code": { baseUrl: "abc" } } }
 */
function unflattenObject(
  flat: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};

  for (const [flatKey, value] of Object.entries(flat)) {
    const parts = splitDotKey(flatKey);
    let current: Record<string, unknown> = result;

    for (let i = 0; i < parts.length - 1; i++) {
      const part = parts[i];
      if (!(part in current) || !isPlainObject(current[part])) {
        current[part] = {};
      }
      current = current[part] as Record<string, unknown>;
    }

    current[parts[parts.length - 1]] = value;
  }

  return result;
}

/**
 * Split a dot-notation key into path segments.
 *
 * This is straightforward: split on '.' characters. Keys like
 * "provider.kimi-code.modelTier.opus" split into
 * ["provider", "kimi-code", "modelTier", "opus"].
 *
 * Hyphens within segments (like "kimi-code") are NOT split points.
 */
function splitDotKey(key: string): string[] {
  return key.split('.');
}

/**
 * Check if a value is a plain object (not array, not null, not Date, etc.).
 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Type guard for Node.js error with code property.
 */
function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && 'code' in error;
}

/**
 * Structural equality check for setting values.
 *
 * Used by the cross-process watcher diff to detect which keys changed.
 * Handles primitives, null, arrays (by JSON serialization), and plain objects
 * (by JSON serialization). JSON round-trip is sufficient here because setting
 * values originate from JSON.parse and contain only JSON-serializable types.
 */
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a === 'object') {
    try {
      return JSON.stringify(a) === JSON.stringify(b);
    } catch {
      // degradation-audit: optional-capability - a value that cannot be
      // serialized compares as unequal, so the watcher reports the key as
      // changed instead of missing a change.
      return false;
    }
  }
  return false;
}
