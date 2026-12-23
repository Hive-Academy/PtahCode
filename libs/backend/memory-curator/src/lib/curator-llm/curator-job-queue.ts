/**
 * One curation pass at a time, scheduled by class and in slices —
 * TASK_2026_376 F4, reworked in TASK_2026_2584.
 *
 * ## The first defect (TASK_2026_376)
 *
 * A transcript becomes up to eight windows, and each window is a SEPARATE
 * one-shot query on the `memory-curator` internal-query lane. The lane admits
 * one query at a time, and `CuratorWindowRunner` spends the windows
 * sequentially, so a pass releases the lane between window N and window N+1.
 * With a second pass waiting in the lane, window N+1 went to the back of a
 * whole competing query and the waiter was rejected by the lane's 60 s ceiling,
 * leaving observation rows marked processed with nothing extracted.
 *
 * So the curator serialises its OWN passes here, one level above the lane. The
 * lane has exactly one call site and a per-lane ceiling of one, so throughput is
 * unchanged; a pass now holds its position across all of its queries. This is
 * not a second semaphore over the internal-query gate: it admits nothing at the
 * provider level, and raising `maxConcurrentPerLane` stays the forbidden fix
 * (TASK_2026_352), because it would let the curator starve skill synthesis.
 *
 * ## The second defect (TASK_2026_2584)
 *
 * That queue was one promise chain with one 180 s ceiling for everybody. Over
 * eleven days of app logs it dropped 100 to 155 passes a day, and 77 % of the
 * drops repeated an earlier drop of the same session (every retry re-read and
 * rebuilt up to 500 observations and spent a slot of the hourly curate limit).
 * Passes arrive in bursts (up to 16 in 14 minutes, one burst of 10 session-end
 * passes in 162 s) against a service rate of about one pass per minute: a
 * multi-window pass of up to eight windows at 25 to 37 s each, plus a resolve
 * call, keeps the slot for minutes, so the fourth pass of any burst always
 * timed out. An explicit user action and the close-out step of a task waited
 * behind every background pass in front of them.
 *
 * ## The scheduler
 *
 * Still ONE slot and ONE pass at a time (the database has one writer and the
 * user wants a low bill), but the slot is now handed out by a cooperative
 * priority scheduler:
 *
 * - Three classes. `user` (an explicit action) before `close-out` (the memory
 *   step of a finishing task) before `background`. Inside a class the order is
 *   first in, first out.
 * - Slices. A pass receives a {@link CuratorTurn}. Between two windows it calls
 *   `turn.yieldIfDue()`: only when the slice (60 s, about two windows) is spent
 *   AND a waiting pass has the same or a higher class does it give the slot
 *   back and re-enter at the TAIL of its class (round robin). The pass function
 *   stays alive across the gap, so its extracted windows stay in memory, no
 *   window is spent twice, and a slice never cuts a window in half. With nobody
 *   to yield to, a pass keeps the slot, so a lone pass is as fast as before.
 * - Parking. `turn.parkWhile(gate)` gives the slot back while the pass waits for
 *   something outside the curator (the background-work governor). The entry
 *   stays registered, so it counts in {@link CuratorJobQueue.pending}, can be
 *   promoted and is reached by {@link CuratorJobQueue.cancelAll}.
 * - Ceilings per class for the FIRST turn only ({@link CURATOR_QUEUE_CEILING_MS}):
 *   180 s for `user` (a person watches a spinner and the RPC has no abort),
 *   10 minutes for `close-out`, 20 minutes for `background`. A pass that has
 *   started is never dropped, because a drop after paid windows would waste
 *   them; between slices it only waits behind `user` and `close-out` passes,
 *   which are human or task driven.
 * - Bounded depth. At most {@link CURATOR_BACKGROUND_QUEUE_LIMIT} background
 *   passes wait for a first turn. A further one is refused at once with
 *   {@link CuratorQueueFullError} (a wait-timeout subclass, so existing callers
 *   treat it as a deferral) instead of queueing a burst that cannot finish
 *   within its own ceiling.
 * - Promotion. {@link CuratorJobQueue.promote} raises a live entry (waiting,
 *   yielded, parked or running) when a user joins a pass that is already
 *   queued. It never lowers a class. A pass that has not started gets a fresh
 *   first-turn window of its new class, counted from the promotion: the user
 *   who joined waits at most the user ceiling, not what is left of the
 *   background one (the `memory:runNow` RPC has no abort signal).
 * - Shutdown. {@link CuratorJobQueue.cancelAll} settles everything that is not
 *   running and makes the running pass fail at its next checkpoint, then the
 *   queue accepts new work again (an epoch counter, not a closed flag): the
 *   service is stopped when memory is switched off and started again later.
 */

/** The class of a pass; a higher class always takes the slot first. */
export type CuratorPriority = 'user' | 'close-out' | 'background';

const PRIORITY_RANK: Readonly<Record<CuratorPriority, number>> = {
  user: 2,
  'close-out': 1,
  background: 0,
};

/**
 * How long a `user` pass may wait for its first turn before it gives up —
 * TASK_2026_376 R1, logic finding 3.
 *
 * `curate()` is called by the `memory:runNow` RPC with no `AbortSignal`, so an
 * unbounded wait is a spinner the code cannot end. Three minutes was measured
 * against the cost of ONE pass ahead (24-37 s per window, TASK_2026_374). It is
 * kept as the ceiling of the `user` class, where a human is waiting; the
 * background classes have longer ceilings in {@link CURATOR_QUEUE_CEILING_MS}.
 */
export const CURATOR_QUEUE_WAIT_CEILING_MS = 180_000;

/**
 * First-turn ceiling per class, in milliseconds. A timed-out pass reports the
 * same `stalled` outcome the concurrency gate does, so its observations stay
 * untouched and the next drain curates them.
 */
export const CURATOR_QUEUE_CEILING_MS: Readonly<
  Record<CuratorPriority, number>
> = {
  user: CURATOR_QUEUE_WAIT_CEILING_MS,
  'close-out': 600_000,
  background: 1_200_000,
};

/** Length of one slice: about two windows of 25 to 37 s. */
export const CURATOR_SLICE_MS = 60_000;

/** Background passes that may wait for a first turn at the same time. */
export const CURATOR_BACKGROUND_QUEUE_LIMIT = 16;

/**
 * A pass gave up waiting for its turn in {@link CuratorJobQueue}.
 *
 * Its own class rather than a bare `Error` so `MemoryCuratorService.curate` can
 * tell it from a job that ran and threw. The two mean opposite things about the
 * caller's input: this one never dispatched.
 */
export class CuratorQueueWaitTimeoutError extends Error {
  constructor(readonly waitedMs: number) {
    super(
      `A curation pass waited longer than ${waitedMs}ms for its turn in the curator job queue.`,
    );
    this.name = 'CuratorQueueWaitTimeoutError';
  }
}

/**
 * A background pass was refused because too many background passes already
 * wait. It extends the timeout error on purpose: the caller's answer is the
 * same (deferred, nothing was sent to the provider), and `instanceof` checks
 * that exist today keep working.
 */
export class CuratorQueueFullError extends CuratorQueueWaitTimeoutError {
  constructor(readonly limit: number) {
    super(0);
    this.message = `The curator job queue already holds ${limit} waiting background passes.`;
    this.name = 'CuratorQueueFullError';
  }
}

/** The queue was cancelled (`cancelAll`) while a pass was waiting or at a checkpoint. */
export class CuratorQueueClosedError extends Error {
  constructor() {
    super('The curator job queue was cancelled.');
    this.name = 'CuratorQueueClosedError';
  }
}

/**
 * The caller of a pass withdrew (its `AbortSignal` fired) while the pass waited
 * for the slot: before its first turn, after a slice yield or while parked for
 * the governor. The pass leaves the line at once; it does not wait for a turn
 * it could not use.
 */
export class CuratorPassAbortedError extends Error {
  constructor() {
    super('The curator pass was aborted while it waited for the slot.');
    this.name = 'CuratorPassAbortedError';
  }
}

/** What a pass has used of the queue so far. */
export interface CuratorTurnStats {
  readonly priority: CuratorPriority;
  /** Wait for the FIRST turn. */
  readonly waitedMs: number;
  /** Time holding the slot over all slices, up to now. */
  readonly runMs: number;
  /** Turns granted so far. */
  readonly slices: number;
  /** Passes pending when this one was submitted, itself excluded. */
  readonly depthAtSubmit: number;
}

/** The handle a job receives to cooperate with the scheduler. */
export interface CuratorTurn {
  /**
   * Resolves false at once unless the slice has been spent in the current turn
   * AND a waiting pass has the same or a higher class. Then it gives the slot
   * back, re-enters at the tail of its class and resolves true when granted
   * again. Rejects with {@link CuratorQueueClosedError} after `cancelAll`.
   */
  yieldIfDue(): Promise<boolean>;
  /**
   * Gives the slot back and awaits `gate` outside it. The entry stays
   * registered. When `gate` settles the pass re-enters at the tail of its
   * CURRENT class and resolves with the gate's value when granted. A rejecting
   * gate still re-enters and then rethrows its error once granted, so the job
   * never runs outside the slot. Rejects with {@link CuratorQueueClosedError}
   * after `cancelAll`.
   */
  parkWhile<T>(gate: Promise<T>): Promise<T>;
  /**
   * Throws {@link CuratorQueueClosedError} when `cancelAll` ran since this
   * pass was submitted, and returns otherwise. It never yields, parks or
   * waits, so a job can call it at any point to learn that the queue closed
   * during a call that has no checkpoint of its own (a model call).
   */
  ensureOpen(): void;
  stats(): CuratorTurnStats;
}

export interface CuratorRunOptions {
  /** Default `background`. */
  readonly priority?: CuratorPriority;
  /** Identity for {@link CuratorJobQueue.promote}. */
  readonly key?: string | null;
  /**
   * The caller's abort signal. While the pass waits for the slot (first turn,
   * yielded or parked) an abort removes it from the line and rejects with
   * {@link CuratorPassAbortedError}. A pass that holds the slot handles the
   * signal itself.
   */
  readonly signal?: AbortSignal;
}

export interface CuratorJobQueueOptions {
  /** Overrides EVERY class ceiling; for tests. */
  readonly waitCeilingMs?: number;
  readonly sliceMs?: number;
  readonly backgroundLimit?: number;
}

type EntryState = 'ready' | 'running' | 'parked' | 'cancelled' | 'done';

interface Entry {
  priority: CuratorPriority;
  readonly key: string | null;
  readonly epoch: number;
  readonly submittedAt: number;
  readonly depthAtSubmit: number;
  state: EntryState;
  /** Position in the queue; a re-entry takes a new, larger one. */
  seq: number;
  /** True once the first turn was granted. */
  started: boolean;
  slices: number;
  firstGrantAt: number;
  sliceStartedAt: number;
  runMs: number;
  /** First-turn deadline; meaningful only until `started`. */
  deadline: number;
  timer: ReturnType<typeof setTimeout> | null;
  /** Called when the entry is handed the slot. */
  onGrant: (() => void) | null;
  /** Called when the entry is dropped while it holds no slot. */
  onCancel: ((error: Error) => void) | null;
  /** Removes the abort listener; `null` without a signal. */
  detachSignal: (() => void) | null;
  /** The caller's signal; `null` without one. */
  readonly signal: AbortSignal | null;
}

type GateOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: unknown };

/**
 * Serialises curation passes with a single slot, three classes and cooperative
 * slices (see the file header).
 *
 * A rejected job must not break the queue — `MemoryTriggerService` drains
 * several sessions and one failure may never take the others down — so the slot
 * is released whether the job resolves, rejects or throws, while the caller
 * gets the real value or the real error.
 */
export class CuratorJobQueue {
  private readonly entries = new Set<Entry>();
  /** Entries that wait for the slot (first turn or re-grant). */
  private readonly ready = new Set<Entry>();
  private running: Entry | null = null;
  private seqCounter = 0;
  private epoch = 0;
  private readonly ceilingOverrideMs: number | undefined;
  private readonly sliceMs: number;
  private readonly backgroundLimit: number;

  constructor(options: CuratorJobQueueOptions = {}) {
    this.ceilingOverrideMs = options.waitCeilingMs;
    this.sliceMs = options.sliceMs ?? CURATOR_SLICE_MS;
    this.backgroundLimit =
      options.backgroundLimit ?? CURATOR_BACKGROUND_QUEUE_LIMIT;
  }

  /**
   * Passes submitted and not yet settled, including the running one.
   *
   * A pass that gave up on its ceiling or was refused is settled — its caller
   * has its answer — and is not counted.
   */
  get pending(): number {
    return this.entries.size;
  }

  /**
   * Counts `cancelAll` calls; the service compares it to end waits that are
   * not in the queue.
   */
  get generation(): number {
    return this.epoch;
  }

  /**
   * Entries that do not hold the slot: a first turn or a re-grant is pending.
   * Parked entries are included.
   */
  get waiting(): number {
    let count = 0;
    for (const entry of this.entries) {
      if (entry !== this.running) count++;
    }
    return count;
  }

  /**
   * Run `job` when the slot is granted, or reject with
   * {@link CuratorQueueWaitTimeoutError} when the first turn does not arrive
   * within the ceiling of its class, with {@link CuratorQueueFullError} when a
   * background pass finds the waiting room full, or with
   * {@link CuratorQueueClosedError} when `cancelAll` ran first.
   *
   * The job is never invoked for a pass that was dropped: a pass nobody waits
   * for any more is not worth a provider call.
   */
  run<T>(
    job: (turn: CuratorTurn) => Promise<T>,
    options: CuratorRunOptions = {},
  ): Promise<T> {
    const priority = options.priority ?? 'background';
    if (
      priority === 'background' &&
      this.waitingBackground() >= this.backgroundLimit
    ) {
      return Promise.reject(new CuratorQueueFullError(this.backgroundLimit));
    }

    // A listener never fires for a signal that has already aborted.
    if (options.signal?.aborted) {
      return Promise.reject(new CuratorPassAbortedError());
    }

    const now = Date.now();
    const entry: Entry = {
      priority,
      key: options.key ?? null,
      epoch: this.epoch,
      submittedAt: now,
      depthAtSubmit: this.entries.size,
      state: 'ready',
      seq: this.seqCounter++,
      started: false,
      slices: 0,
      firstGrantAt: 0,
      sliceStartedAt: 0,
      runMs: 0,
      deadline: now + this.ceilingOf(priority),
      timer: null,
      onGrant: null,
      onCancel: null,
      detachSignal: null,
      signal: options.signal ?? null,
    };

    return new Promise<T>((resolve, reject) => {
      entry.onCancel = (error) => reject(error);
      const signal = options.signal;
      if (signal) {
        const onAbort = (): void => {
          if (entry.state === 'ready' || entry.state === 'parked') {
            this.dropWaiting(entry, new CuratorPassAbortedError());
            this.dispatch();
          }
        };
        signal.addEventListener('abort', onAbort, { once: true });
        entry.detachSignal = () => signal.removeEventListener('abort', onAbort);
      }
      entry.onGrant = () => this.invoke(entry, job, resolve, reject);
      this.entries.add(entry);
      this.ready.add(entry);
      this.armTimer(entry);
      this.dispatch();
    });
  }

  /**
   * Raise the class of every live entry with `key`. Never lowers. Returns true
   * when an entry with that key is live (waiting, running or parked).
   *
   * A waiting entry that has not started gets exactly one ceiling of the new
   * class from now, shorter or longer than its old deadline: the caller who
   * raised it must not wait out the deadline of the class it left. A promoted
   * pass that then times out is deferred like any other timed-out pass. A
   * started entry only changes the class of its next re-entry.
   */
  promote(key: string, priority: CuratorPriority): boolean {
    let found = false;
    for (const entry of this.entries) {
      if (entry.key !== key) continue;
      found = true;
      if (PRIORITY_RANK[priority] <= PRIORITY_RANK[entry.priority]) continue;
      entry.priority = priority;
      if (!entry.started) {
        entry.deadline = Date.now() + this.ceilingOf(priority);
        this.armTimer(entry);
      }
    }
    return found;
  }

  /**
   * Settle everything that does not hold the slot and make the running pass
   * fail at its next checkpoint. The queue stays usable: a later `run` works
   * normally.
   *
   * Passes that never started reject their caller and their job is never
   * called. Passes that started (yielded or parked) get their pending
   * `yieldIfDue` or `parkWhile` rejected. The running pass gets the same
   * rejection at its next `yieldIfDue` or `parkWhile` call. The job decides how
   * to end; it must not keep working after that rejection, because it no longer
   * has a turn.
   */
  cancelAll(): void {
    this.epoch++;
    for (const entry of [...this.entries]) {
      if (entry.state === 'running') continue;
      this.dropWaiting(entry, new CuratorQueueClosedError());
    }
  }

  private ceilingOf(priority: CuratorPriority): number {
    return this.ceilingOverrideMs ?? CURATOR_QUEUE_CEILING_MS[priority];
  }

  private waitingBackground(): number {
    let count = 0;
    for (const entry of this.ready) {
      if (!entry.started && entry.priority === 'background') count++;
    }
    return count;
  }

  /** (Re)arm the first-turn timer for the entry's current deadline. */
  private armTimer(entry: Entry): void {
    this.clearTimer(entry);
    const timer = setTimeout(
      () => {
        entry.timer = null;
        if (entry.started || entry.state !== 'ready') return;
        this.dropWaiting(
          entry,
          new CuratorQueueWaitTimeoutError(entry.deadline - entry.submittedAt),
        );
      },
      Math.max(0, entry.deadline - Date.now()),
    );
    // Never hold a host open on a queue that is only waiting.
    (timer as { unref?: () => void }).unref?.();
    entry.timer = timer;
  }

  private detach(entry: Entry): void {
    entry.detachSignal?.();
    entry.detachSignal = null;
  }

  private clearTimer(entry: Entry): void {
    if (entry.timer !== null) {
      clearTimeout(entry.timer);
      entry.timer = null;
    }
  }

  /**
   * Remove an entry that does not hold the slot and tell its waiter why. A
   * pass that never started is gone for good; a started one stays registered
   * until its job settles, because the job is still alive and will see the
   * rejection.
   */
  private dropWaiting(entry: Entry, error: Error): void {
    this.clearTimer(entry);
    this.detach(entry);
    this.ready.delete(entry);
    const onCancel = entry.onCancel;
    entry.onGrant = null;
    entry.onCancel = null;
    entry.state = 'cancelled';
    if (!entry.started) this.entries.delete(entry);
    onCancel?.(error);
  }

  /** Hand the slot to the best ready entry, when it is free. */
  private dispatch(): void {
    if (this.running !== null) return;
    // A first-turn deadline is a promise to the caller. Its timer can lag the
    // clock (it fires after the task that frees the slot), so the grant itself
    // re-checks and never hands a turn to a pass that is already past it.
    // Started entries have no deadline between slices.
    const now = Date.now();
    for (const candidate of [...this.ready]) {
      if (candidate.started || candidate.deadline > now) continue;
      this.dropWaiting(
        candidate,
        new CuratorQueueWaitTimeoutError(
          candidate.deadline - candidate.submittedAt,
        ),
      );
    }
    let next: Entry | null = null;
    for (const candidate of this.ready) {
      if (
        next === null ||
        PRIORITY_RANK[candidate.priority] > PRIORITY_RANK[next.priority] ||
        (candidate.priority === next.priority && candidate.seq < next.seq)
      ) {
        next = candidate;
      }
    }
    if (next === null) return;

    this.ready.delete(next);
    this.running = next;
    next.state = 'running';
    next.slices++;
    next.sliceStartedAt = Date.now();
    if (!next.started) {
      next.started = true;
      next.firstGrantAt = next.sliceStartedAt;
      this.clearTimer(next);
    }
    const grant = next.onGrant;
    next.onGrant = null;
    next.onCancel = null;
    // Last statement: the grant may run a job that calls back into the queue,
    // and every field above is already consistent by then.
    grant?.();
  }

  private invoke<T>(
    entry: Entry,
    job: (turn: CuratorTurn) => Promise<T>,
    resolve: (value: T) => void,
    reject: (error: unknown) => void,
  ): void {
    let running: Promise<T>;
    try {
      running = Promise.resolve(job(this.turnFor(entry)));
    } catch (error: unknown) {
      // degradation-audit: reported - a job that throws synchronously is
      // forwarded to the caller's promise below; the slot is released so the
      // next job still runs.
      running = Promise.reject(error);
    }
    running.then(
      (value) => {
        this.finish(entry);
        resolve(value);
      },
      (error: unknown) => {
        this.finish(entry);
        reject(error);
      },
    );
  }

  /** The job settled: free the slot and hand it on. */
  private finish(entry: Entry): void {
    this.clearTimer(entry);
    this.detach(entry);
    this.ready.delete(entry);
    this.entries.delete(entry);
    if (this.running === entry) {
      entry.runMs += Date.now() - entry.sliceStartedAt;
      this.running = null;
    }
    entry.state = 'done';
    entry.onGrant = null;
    entry.onCancel = null;
    this.dispatch();
  }

  /** Give the slot back; the entry now waits outside it. */
  private releaseSlot(entry: Entry): void {
    entry.runMs += Date.now() - entry.sliceStartedAt;
    this.running = null;
  }

  /** Put a started entry back in the line, at the tail of its class. */
  private reenter(entry: Entry): void {
    entry.state = 'ready';
    entry.seq = this.seqCounter++;
    this.ready.add(entry);
  }

  private turnFor(entry: Entry): CuratorTurn {
    return {
      yieldIfDue: () => this.yieldIfDue(entry),
      parkWhile: <T>(gate: Promise<T>) => this.parkWhile(entry, gate),
      ensureOpen: () => {
        if (entry.epoch !== this.epoch) throw new CuratorQueueClosedError();
      },
      stats: () => this.statsOf(entry),
    };
  }

  private yieldIfDue(entry: Entry): Promise<boolean> {
    if (entry.epoch !== this.epoch) {
      return Promise.reject(new CuratorQueueClosedError());
    }
    // The abort listener acts only on a waiting entry. A caller that withdrew
    // while the pass held the slot must not queue for another turn.
    if (entry.signal?.aborted) {
      return Promise.reject(new CuratorPassAbortedError());
    }
    // Not holding the slot (called twice at once, or after the job ended):
    // there is nothing to give back.
    if (this.running !== entry) return Promise.resolve(false);
    if (Date.now() - entry.sliceStartedAt < this.sliceMs) {
      return Promise.resolve(false);
    }
    if (!this.hasWaiterAtLeast(entry.priority)) return Promise.resolve(false);

    return new Promise<boolean>((resolve, reject) => {
      entry.onGrant = () => resolve(true);
      entry.onCancel = (error) => reject(error);
      this.releaseSlot(entry);
      this.reenter(entry);
      this.dispatch();
    });
  }

  private parkWhile<T>(entry: Entry, gate: Promise<T>): Promise<T> {
    if (entry.epoch !== this.epoch) {
      // The caller is told the queue closed; the gate is no longer anyone's
      // concern, and an unobserved rejection would crash the process.
      gate.then(
        () => undefined,
        () => undefined,
      );
      return Promise.reject(new CuratorQueueClosedError());
    }
    if (entry.signal?.aborted) {
      gate.then(
        () => undefined,
        () => undefined,
      );
      return Promise.reject(new CuratorPassAbortedError());
    }
    if (this.running !== entry) {
      // Without the slot there is no turn to park.
      return gate;
    }

    return new Promise<T>((resolve, reject) => {
      let outcome: GateOutcome<T> | null = null;
      entry.onCancel = (error) => reject(error);
      entry.onGrant = () => {
        if (outcome === null) return;
        if (outcome.ok) resolve(outcome.value);
        else reject(outcome.error);
      };
      const settled = (result: GateOutcome<T>): void => {
        // A cancelAll while parked already rejected this wait.
        if (entry.state !== 'parked') return;
        outcome = result;
        this.reenter(entry);
        this.dispatch();
      };
      this.releaseSlot(entry);
      entry.state = 'parked';
      gate.then(
        (value) => settled({ ok: true, value }),
        (error: unknown) => settled({ ok: false, error }),
      );
      this.dispatch();
    });
  }

  private hasWaiterAtLeast(priority: CuratorPriority): boolean {
    for (const candidate of this.ready) {
      if (PRIORITY_RANK[candidate.priority] >= PRIORITY_RANK[priority]) {
        return true;
      }
    }
    return false;
  }

  private statsOf(entry: Entry): CuratorTurnStats {
    const now = Date.now();
    return {
      priority: entry.priority,
      waitedMs: (entry.started ? entry.firstGrantAt : now) - entry.submittedAt,
      runMs:
        entry.runMs + (this.running === entry ? now - entry.sliceStartedAt : 0),
      slices: entry.slices,
      depthAtSubmit: entry.depthAtSubmit,
    };
  }
}
