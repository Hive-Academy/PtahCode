/**
 * Host-side owner of the background usage import process.
 *
 * Electron-independent: the host supplies an `IUsageImportWorkerProcessFactory`.
 *
 * - `start(init)` forks the worker and sends `init`; `init` resolves the
 *   database path and the provider roots on main, again on every respawn.
 * - On `exit` or `init-failed` it respawns after a backoff of 5 s doubling to
 *   at most 10 min. A worker that stays ready for 10 min resets the backoff.
 *   After 5 failures inside one hour it stops respawning; health is `failed`.
 * - `requestRefresh()` posts `refresh` while the worker runs, at most once per
 *   60 s, and re-checks the roots at most every 10 min, sending `roots` when
 *   the roots or their coverage changed. A re-check that fails keeps the
 *   previous roots and marks both providers `'partial'` until one succeeds.
 * - `invalidateRoots()` re-checks the roots at once, outside that interval, for
 *   a host that has just changed which account owns a home.
 * - `onPassChanged` runs on main after 60 s without a data-changing pass, and
 *   at most once every 5 min, so a long import does not refresh the UI after
 *   every pass. `onPassDataChanged` runs at once for every such pass.
 * - `dispose()` posts `shutdown`, waits at most `exitWaitMs` for the exit,
 *   then kills the process. The host closes SQLite after it resolves.
 */
import type { UsageReconciliationTrigger } from '@ptah-extension/platform-core';
import type {
  UsageImportHealth,
  UsageImportHealthState,
  UsageReconciliationRefresh,
} from '../usage-reconciliation.types';
import type {
  IUsageImportWorkerProcess,
  IUsageImportWorkerProcessFactory,
  UsageImportWorkerLogger,
} from './usage-import-worker.port';
import {
  toCodexImportRoot,
  usageImportInitPayloadSchema,
  usageImportWorkerOutboundSchema,
  type ParsedUsageImportInitPayload,
  type ParsedUsageImportRoots,
  type UsageImportInitPayload,
  type UsageImportWorkerInbound,
  type UsageImportWorkerOutbound,
} from './usage-import-worker-protocol';

const LOG_PREFIX = '[usage-import-worker]';
export const USAGE_IMPORT_BASE_BACKOFF_MS = 5_000;
export const USAGE_IMPORT_MAX_BACKOFF_MS = 10 * 60_000;
export const USAGE_IMPORT_HEALTHY_RESET_MS = 10 * 60_000;
export const USAGE_IMPORT_MAX_FAILURES = 5;
export const USAGE_IMPORT_FAILURE_WINDOW_MS = 60 * 60_000;
export const USAGE_IMPORT_REFRESH_INTERVAL_MS = 60_000;
export const USAGE_IMPORT_ROOTS_CHECK_INTERVAL_MS = 10 * 60_000;
export const USAGE_IMPORT_PASS_QUIET_MS = 60_000;
export const USAGE_IMPORT_PASS_CALLBACK_MIN_INTERVAL_MS = 5 * 60_000;

/** How long `dispose()` waits for the worker to exit by default. */
export const USAGE_IMPORT_WORKER_EXIT_WAIT_MS = 2_000;

export interface UsageImportWorkerClientOptions {
  /** Runs on main after data-changing passes settle (repository identity backfill). */
  readonly onPassChanged?: () => void;
  /**
   * Runs on main for every data-changing pass, without the quiet period or
   * the 5 min cap of `onPassChanged`. The host applies its own light debounce.
   */
  readonly onPassDataChanged?: () => void;
  /** How long `dispose()` waits for the process to exit. Default 2 000 ms. */
  readonly exitWaitMs?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Coverage joins the key, so a coverage change is sent even when the roots did not change. */
function rootsKey(roots: ParsedUsageImportRoots): string {
  return JSON.stringify([
    roots.claudeRoots,
    roots.codexRoots.map(toCodexImportRoot),
    [roots.coverage.claude, roots.coverage.codex],
  ]);
}

function toRootsMessage({ claudeRoots, codexRoots, coverage }: ParsedUsageImportRoots): UsageImportWorkerInbound {
  return { type: 'roots', claudeRoots, codexRoots, coverage };
}

/** Log a worker `log` message at its own level on the host logger. */
function forwardWorkerLog(
  logger: UsageImportWorkerLogger,
  message: Extract<UsageImportWorkerOutbound, { type: 'log' }>,
): void {
  const text = `${LOG_PREFIX} ${message.message}`;
  if (message.error) {
    const error = new Error(message.error.message);
    error.name = message.error.name;
    if (message.error.stack !== undefined) error.stack = message.error.stack;
    if (message.level === 'error') logger.error(text, error);
    else logger[message.level](text, error);
    return;
  }
  const args: unknown[] = message.context === undefined ? [] : [message.context];
  if (message.level === 'error') logger.error(text, message.context);
  else logger[message.level](text, ...args);
}

export class UsageImportWorkerClient
  implements UsageReconciliationTrigger, UsageReconciliationRefresh, UsageImportHealth
{
  private health: UsageImportHealthState = 'stopped';
  private init: (() => Promise<UsageImportInitPayload>) | null = null;
  private process: IUsageImportWorkerProcess | null = null;
  private processExited: Promise<void> = Promise.resolve();
  private disposed = false;
  private consecutiveFailures = 0;
  private failureTimes: number[] = [];
  private respawnTimer: ReturnType<typeof setTimeout> | null = null;
  private healthyTimer: ReturnType<typeof setTimeout> | null = null;
  private passTimer: ReturnType<typeof setTimeout> | null = null;
  private lastPassCallbackAt = 0;
  private lastRefreshAt = 0;
  private lastRootsCheckAt = 0;
  private rootsCheckInFlight = false;
  /** One more roots check, for a change that arrived while a check was in flight. */
  private rootsRecheckQueued = false;
  /** An ownership change whose roots this host has not confirmed yet. */
  private rootsOwnerChanged = false;
  /**
   * Raised by every ownership change. A check that started under an older
   * generation read the account store before that change, so its result is
   * superseded and is discarded instead of sent.
   */
  private rootsGeneration = 0;
  private sentRootsKey = '';
  /** The roots the running worker holds; a failed re-check resends them as partial. */
  private sentRoots: ParsedUsageImportRoots | null = null;
  private readonly exitWaitMs: number;

  constructor(
    private readonly factory: IUsageImportWorkerProcessFactory,
    private readonly logger: UsageImportWorkerLogger,
    private readonly options: UsageImportWorkerClientOptions = {},
  ) {
    this.exitWaitMs = options.exitWaitMs ?? USAGE_IMPORT_WORKER_EXIT_WAIT_MS;
  }

  /** Fork the worker. No-op once started or disposed. */
  start(init: () => Promise<UsageImportInitPayload>): void {
    if (this.disposed || this.init) return;
    this.init = init;
    void this.spawn();
  }

  getImportHealth(): UsageImportHealthState {
    return this.health;
  }

  enqueue(_event: Parameters<UsageReconciliationTrigger['enqueue']>[0]): void {
    // Live Ptah usage is recorded by the reactive sink; the worker schedules
    // its own passes, so completion notifications start nothing.
  }

  requestRefresh(): void {
    const child = this.process;
    if (this.health !== 'running' || !child) return;
    const now = Date.now();
    if (this.lastRefreshAt !== 0 && now - this.lastRefreshAt < USAGE_IMPORT_REFRESH_INTERVAL_MS) return;
    this.lastRefreshAt = now;
    this.post(child, { type: 'refresh' });
    if (now - this.lastRootsCheckAt >= USAGE_IMPORT_ROOTS_CHECK_INTERVAL_MS) {
      this.lastRootsCheckAt = now;
      void this.checkRoots(child);
    }
  }

  /**
   * Re-resolve the provider roots now, outside the 10 min re-check interval.
   *
   * The host calls it after it changed which account owns a home, above all
   * after a removal: the worker holds the roots of the previous owner, and the
   * home path and its identity are unchanged, so no check inside the worker can
   * see that change.
   *
   * The Codex roots are revoked first, before the replacement roots are
   * resolved. Resolving them reads the account store and the filesystem, and a
   * pass that runs meanwhile would commit rows and advance a cursor under the
   * previous owner. The forced send raises the worker's roots epoch at once, so
   * a chunk already in flight is discarded and no new Codex root is scanned
   * until this host confirms one.
   *
   * A check already in flight started before this call, so a second one is
   * queued after it and the first one's result is discarded.
   *
   * A worker that is still starting is revoked as well. It received `init`
   * before this call, it applies a `roots` message in every state, and it
   * starts its first pass before it reports `ready`, so it already holds the
   * roots of the previous owner. Only the lookup of the replacement waits: the
   * `ready` handler runs it, which keeps one lookup per change.
   */
  invalidateRoots(): void {
    this.rootsOwnerChanged = true;
    this.rootsGeneration++;
    const child = this.process;
    if (this.disposed || !child) return;
    this.revokeCodexRoots(child);
    if (this.health !== 'running') return;
    this.lastRootsCheckAt = Date.now();
    void this.checkRoots(child);
  }

  /**
   * Drops every Codex root the worker holds, keeping the Claude roots, which no
   * Codex ownership change touches. Forced, so the epoch rises even when the
   * worker already holds no Codex root.
   */
  private revokeCodexRoots(child: IUsageImportWorkerProcess): void {
    const previous = this.sentRoots;
    if (!previous) return;
    this.sendRoots(
      child,
      { ...previous, codexRoots: [], coverage: { ...previous.coverage, codex: 'partial' } },
      true,
    );
  }

  /** Shut the worker down and stop respawning. Bounded by `exitWaitMs`. Idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.health = 'stopped';
    this.clearTimer('respawnTimer');
    this.clearTimer('healthyTimer');
    this.clearTimer('passTimer');
    const child = this.process;
    if (!child) return;
    const exited = this.processExited;
    this.post(child, { type: 'shutdown' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), this.exitWaitMs);
      timer.unref?.();
    });
    try {
      const clean = await Promise.race([exited.then(() => true), deadline]);
      if (!clean) {
        this.logger.warn(`${LOG_PREFIX} process did not exit after shutdown; killing it`, {
          waitedMs: this.exitWaitMs,
        });
      }
    } finally {
      clearTimeout(timer);
      this.process = null;
      this.kill(child);
    }
  }

  private async spawn(): Promise<void> {
    const init = this.init;
    if (this.disposed || !init) return;
    this.health = 'starting';
    let payload: ParsedUsageImportInitPayload;
    try {
      payload = usageImportInitPayloadSchema.parse(await init());
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn and counted as a failure,
      // so the next attempt waits for the backoff.
      this.logger.warn(`${LOG_PREFIX} could not resolve the init payload`, { error: errorMessage(error) });
      this.onFailure();
      return;
    }
    if (this.disposed) return;
    // The worker starts its first pass before it reports `ready`, so an
    // ownership change this host has not confirmed yet must not reach it as a
    // Codex root: this payload may have been read before that change
    // committed. The worker starts with no Codex root, and the check on
    // `ready` restores the set this host can confirm.
    if (this.rootsOwnerChanged) {
      payload = {
        ...payload,
        codexRoots: [],
        coverage: { ...payload.coverage, codex: 'partial' },
      };
    }
    let child: IUsageImportWorkerProcess;
    try {
      child = this.factory.spawn();
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn and counted as a failure.
      this.logger.warn(`${LOG_PREFIX} spawn failed`, { error: errorMessage(error) });
      this.onFailure();
      return;
    }
    this.process = child;
    let markExited: () => void = () => undefined;
    this.processExited = new Promise<void>((resolve) => {
      markExited = resolve;
    });
    child.on('message', (message: unknown) => this.handleMessage(child, message));
    child.on('exit', (code: number | null) => {
      markExited();
      if (child !== this.process || this.disposed) return;
      this.logger.warn(`${LOG_PREFIX} process exited`, { code });
      this.process = null;
      this.onFailure();
    });
    this.sentRootsKey = rootsKey(payload);
    this.sentRoots = payload;
    this.lastRootsCheckAt = Date.now();
    this.logger.info(`${LOG_PREFIX} forked`, { attempt: this.consecutiveFailures + 1 });
    const initMessage: UsageImportWorkerInbound = { type: 'init', ...payload };
    if (!this.post(child, initMessage)) {
      this.process = null;
      this.kill(child);
      this.onFailure();
    }
  }

  private handleMessage(child: IUsageImportWorkerProcess, raw: unknown): void {
    // A message from a worker this client already replaced changes nothing.
    if (child !== this.process || this.disposed) return;
    const parsed = usageImportWorkerOutboundSchema.safeParse(raw);
    if (!parsed.success) {
      this.logger.warn(`${LOG_PREFIX} rejected an invalid worker message`, {
        issue: parsed.error.issues[0]?.message,
      });
      return;
    }
    const message = parsed.data;
    switch (message.type) {
      case 'ready':
        this.health = 'running';
        this.logger.info(`${LOG_PREFIX} ready`);
        // An ownership change that arrived while this worker was starting could
        // not reach it, and its init payload may predate that change. A check
        // queued by the worker this one replaced also runs here.
        if (this.rootsOwnerChanged || this.rootsRecheckQueued) {
          this.rootsRecheckQueued = false;
          this.lastRootsCheckAt = Date.now();
          void this.checkRoots(child);
        }
        this.clearTimer('healthyTimer');
        this.healthyTimer = setTimeout(() => {
          this.healthyTimer = null;
          // Keep `failureTimes`: crashes spread over a window still count toward the stop.
          this.consecutiveFailures = 0;
        }, USAGE_IMPORT_HEALTHY_RESET_MS);
        this.healthyTimer.unref?.();
        return;
      case 'init-failed':
        this.logger.warn(`${LOG_PREFIX} init failed`, { error: message.message });
        this.process = null;
        this.kill(child);
        this.onFailure();
        return;
      case 'pass':
        this.logger.debug(`${LOG_PREFIX} pass finished`, {
          changed: message.changed,
          durationMs: message.durationMs,
        });
        if (message.changed) {
          this.notifyPassDataChanged();
          this.schedulePassChanged();
        }
        // `changed` also covers an import status change (caught-up), see the reconciler.
        return;
      case 'log':
        forwardWorkerLog(this.logger, message);
        return;
      case 'stopped':
        this.logger.debug(`${LOG_PREFIX} stopped`);
        return;
    }
  }

  private onFailure(): void {
    if (this.disposed) return;
    this.clearTimer('healthyTimer');
    const now = Date.now();
    this.consecutiveFailures++;
    this.failureTimes = [...this.failureTimes, now].filter(
      (at) => now - at < USAGE_IMPORT_FAILURE_WINDOW_MS,
    );
    if (this.failureTimes.length >= USAGE_IMPORT_MAX_FAILURES) {
      this.health = 'failed';
      this.logger.warn(`${LOG_PREFIX} stopped respawning after repeated failures`, {
        failures: this.failureTimes.length,
      });
      return;
    }
    this.health = 'backing-off';
    const delayMs = Math.min(
      USAGE_IMPORT_BASE_BACKOFF_MS * 2 ** (this.consecutiveFailures - 1),
      USAGE_IMPORT_MAX_BACKOFF_MS,
    );
    this.clearTimer('respawnTimer');
    this.respawnTimer = setTimeout(() => {
      this.respawnTimer = null;
      void this.spawn();
    }, delayMs);
    this.respawnTimer.unref?.();
  }

  private async checkRoots(child: IUsageImportWorkerProcess): Promise<void> {
    const init = this.init;
    if (!init) return;
    if (this.rootsCheckInFlight) {
      // The check in flight read the account store before this call, so it can miss the change
      // that caused it. One more check runs after it, with no second check queued behind that.
      this.rootsRecheckQueued = true;
      return;
    }
    this.rootsCheckInFlight = true;
    // Read before the await: this check answers the change known now, and a
    // change that arrives while it runs queues a check of its own.
    const ownerChanged = this.rootsOwnerChanged;
    const generation = this.rootsGeneration;
    try {
      const payload = usageImportInitPayloadSchema.parse(await init());
      // An ownership change arrived while this lookup ran, so the lookup read
      // the account store before it. Its roots can still name the previous
      // owner, and the queued check resolves the confirmed set.
      if (generation !== this.rootsGeneration) return;
      // A lookup whose worker has gone confirms nothing: `sendRoots` discards
      // its result, so the change stays unconfirmed for the replacement and the
      // `finally` hands the check to the live worker.
      if (ownerChanged && child === this.process && !this.disposed) this.rootsOwnerChanged = false;
      this.sendRoots(child, payload);
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the worker keeps its
      // previous roots, both providers are marked partial so no cycle built
      // on those roots reports complete coverage, and the next check retries.
      this.logger.warn(`${LOG_PREFIX} could not re-resolve usage roots`, { error: errorMessage(error) });
      const previous = this.sentRoots;
      const partial = { claude: 'partial', codex: 'partial' } as const;
      // After an ownership change the previous Codex roots name an owner this host can no longer
      // confirm, so they are dropped rather than kept: a root this host cannot attribute must not
      // keep acquiring rows. The send is forced, so the worker raises its roots epoch even when the
      // message repeats, which stops a chunk that is already in flight. `rootsOwnerChanged` stays
      // set, so the next check restores the roots it can confirm.
      if (previous && ownerChanged) this.sendRoots(child, { ...previous, codexRoots: [], coverage: partial }, true);
      else if (previous) this.sendRoots(child, { ...previous, coverage: partial });
    } finally {
      this.rootsCheckInFlight = false;
      const current = this.disposed ? null : this.process;
      // The worker of this check has gone, so its result reached no one. The
      // check runs again on the replacement instead of being dropped with the
      // worker it belonged to.
      if (!this.disposed && child !== current) this.rootsRecheckQueued = true;
      if (this.rootsRecheckQueued && current && this.health === 'running') {
        this.rootsRecheckQueued = false;
        void this.checkRoots(current);
      }
      // No live worker: the queued check stays queued, and the `ready` handler
      // of the next worker runs it.
    }
  }

  /**
   * Posts `roots` when the roots or their coverage differ from what the worker
   * holds. `force` posts a repeated message as well, which raises the worker's
   * roots epoch and so stops a Codex chunk that is already in flight.
   */
  private sendRoots(child: IUsageImportWorkerProcess, roots: ParsedUsageImportRoots, force = false): void {
    const key = rootsKey(roots);
    if (child !== this.process || this.disposed || (key === this.sentRootsKey && !force)) return;
    if (this.post(child, toRootsMessage(roots))) {
      this.sentRootsKey = key;
      this.sentRoots = { claudeRoots: roots.claudeRoots, codexRoots: roots.codexRoots, coverage: roots.coverage };
    }
  }

  private notifyPassDataChanged(): void {
    const callback = this.options.onPassDataChanged;
    if (!callback || this.disposed) return;
    try {
      callback();
    } catch (error: unknown) {
      this.logger.error(`${LOG_PREFIX} pass data callback failed`, error instanceof Error ? error : new Error(String(error)));
    }
  }

  /** Trailing 60 s quiet period, then at most one call per 5 min. */
  private schedulePassChanged(): void {
    const callback = this.options.onPassChanged;
    if (!callback || this.disposed) return;
    this.clearTimer('passTimer');
    this.armPassTimer(USAGE_IMPORT_PASS_QUIET_MS, callback);
  }

  private armPassTimer(delayMs: number, callback: () => void): void {
    this.passTimer = setTimeout(() => {
      this.passTimer = null;
      const wait = this.lastPassCallbackAt === 0
        ? 0
        : this.lastPassCallbackAt + USAGE_IMPORT_PASS_CALLBACK_MIN_INTERVAL_MS - Date.now();
      if (wait > 0) {
        this.armPassTimer(wait, callback);
        return;
      }
      this.lastPassCallbackAt = Date.now();
      try {
        callback();
      } catch (error: unknown) {
        this.logger.error(`${LOG_PREFIX} pass callback failed`, error instanceof Error ? error : new Error(String(error)));
      }
    }, delayMs);
    this.passTimer.unref?.();
  }

  private post(child: IUsageImportWorkerProcess, message: UsageImportWorkerInbound): boolean {
    try {
      child.postMessage(message);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; a failed `init` counts as
      // a failure, and a dead channel is followed by the process exit.
      this.logger.warn(`${LOG_PREFIX} send failed`, { type: message.type, error: errorMessage(error) });
      return false;
    }
  }

  private kill(child: IUsageImportWorkerProcess): void {
    try {
      child.kill();
    } catch (error: unknown) {
      // degradation-audit: reported - logged at warn; the process is already
      // detached from this client.
      this.logger.warn(`${LOG_PREFIX} kill failed`, { error: errorMessage(error) });
    }
  }

  private clearTimer(name: 'respawnTimer' | 'healthyTimer' | 'passTimer'): void {
    const timer = this[name];
    if (timer) clearTimeout(timer);
    this[name] = null;
  }
}
