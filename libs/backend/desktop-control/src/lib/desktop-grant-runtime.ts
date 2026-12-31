import type {
  DesktopApprovalGuardProbe,
  DesktopAuditEntry,
  DesktopAuditWriter,
  DesktopBackend,
  DesktopGrantGate,
  DesktopGrantState,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import {
  cloneAndFreezeState,
  fnv1aHex,
  isPromiseLike,
} from './desktop-grant-helpers';

export const DEFAULT_CHALLENGE_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_HANDOFF_TIMEOUT_MS = 5 * 60 * 1000;
export const DEFAULT_SETTLE_TIMEOUT_MS = 5 * 1000;
export const DEFAULT_CLOSE_TIMEOUT_MS = 5 * 1000;
export const DEFAULT_AUDIT_TIMEOUT_MS = 5 * 1000;

export interface DesktopTimerControl {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface DesktopGrantServiceDeps {
  readonly backend: DesktopBackend;
  readonly approvalGuardProbe: DesktopApprovalGuardProbe;
  readonly auditLog: DesktopAuditWriter;
  readonly now?: () => number;
  readonly timers?: DesktopTimerControl;
  readonly challengeTtlMs?: number;
  readonly idleTimeoutMs?: number;
  readonly handoffTimeoutMs?: number;
  readonly settleTimeoutMs?: number;
  readonly closeTimeoutMs?: number;
  readonly auditTimeoutMs?: number;
  readonly idGenerator?: () => string;
}

export const DEFAULT_UNREF_TIMERS: DesktopTimerControl = {
  setTimeout: (callback, ms) => {
    const handle = globalThis.setTimeout(callback, ms);
    if (
      typeof handle === 'object' &&
      handle !== null &&
      typeof (handle as { unref?: () => void }).unref === 'function'
    ) {
      (handle as { unref: () => void }).unref();
    }
    return handle;
  },
  clearTimeout: (handle) => {
    globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

export interface PendingOperation {
  readonly controller: AbortController;
  readonly session: SessionHandle;
  readonly waiters: Set<() => void>;
  activeWorkCount: number;
  released: boolean;
  settled: boolean;
}

const REGISTERED_GATE_FACADES = new WeakSet<object>();

export function registerGateFacade(gate: DesktopGrantGate): DesktopGrantGate {
  const frozen = Object.freeze(gate);
  REGISTERED_GATE_FACADES.add(frozen);
  return frozen;
}

export function isRegisteredFrozenGate(
  gate: unknown,
): gate is DesktopGrantGate {
  if (typeof gate !== 'object' || gate === null) {
    return false;
  }
  return (
    REGISTERED_GATE_FACADES.has(gate) &&
    Object.isFrozen(gate) &&
    typeof (gate as DesktopGrantGate).authorize === 'function'
  );
}

/**
 * Fixed-size (8 KB) Bloom filter retaining retired/evicted session handles so
 * handle reuse remains rejected even after >256 other sessions have cycled.
 */
export class RetiredHandleFilter {
  private static readonly BYTE_LENGTH = 8192;
  private static readonly BIT_MASK = RetiredHandleFilter.BYTE_LENGTH * 8 - 1;
  private static readonly SEEDS = [
    0x811c9dc5, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35,
  ] as const;
  private readonly bits = new Uint8Array(RetiredHandleFilter.BYTE_LENGTH);

  add(handle: string): void {
    for (const seed of RetiredHandleFilter.SEEDS) {
      const bitIndex = this.hashIndex(handle, seed);
      this.bits[bitIndex >>> 3] |= 1 << (bitIndex & 7);
    }
  }

  mightContain(handle: string): boolean {
    for (const seed of RetiredHandleFilter.SEEDS) {
      const bitIndex = this.hashIndex(handle, seed);
      if ((this.bits[bitIndex >>> 3] & (1 << (bitIndex & 7))) === 0) {
        return false;
      }
    }
    return true;
  }

  private hashIndex(value: string, seed: number): number {
    let hash = seed >>> 0;
    for (let i = 0; i < value.length; i += 1) {
      hash ^= value.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) & RetiredHandleFilter.BIT_MASK;
  }
}

/**
 * Tracks in-flight operations and their sub-promises with explicit waiter
 * unsubscribe on timeout so retries never leak `Promise.all` observers.
 */
export class PendingOpTracker {
  private readonly ops = new Set<PendingOperation>();

  get size(): number {
    return this.ops.size;
  }

  snapshot(): PendingOperation[] {
    return Array.from(this.ops);
  }

  create(session: SessionHandle): PendingOperation {
    const op: PendingOperation = {
      controller: new AbortController(),
      session,
      waiters: new Set(),
      activeWorkCount: 0,
      released: false,
      settled: false,
    };
    this.ops.add(op);
    return op;
  }

  trackWork(op: PendingOperation, work: Promise<unknown>): void {
    const onDone = (): void => {
      if (op.activeWorkCount > 0) {
        op.activeWorkCount -= 1;
      }
      this.maybeFinalize(op);
    };
    // Observe immediately so synchronous aborts + later rejections never surface unhandled.
    if (!op.settled) {
      op.activeWorkCount += 1;
      void Promise.resolve(work).then(onDone, onDone);
    } else {
      void Promise.resolve(work).catch(() => {
        // degradation-audit: optional-capability - the operation already
        // settled; this work has no waiter left, so its rejection is observed.
        return undefined;
      });
    }
  }

  release(op: PendingOperation): void {
    if (op.released) {
      return;
    }
    op.released = true;
    this.maybeFinalize(op);
  }

  async awaitSettlement(
    targetOps: readonly PendingOperation[],
    timeoutMs: number,
    timers: DesktopTimerControl,
  ): Promise<boolean> {
    const pending = targetOps.filter((op) => !op.settled);
    if (pending.length === 0) {
      return true;
    }

    let timerHandle: unknown;
    const subscriptions: Array<readonly [PendingOperation, () => void]> = [];

    try {
      return await new Promise<boolean>((resolve) => {
        let remaining = pending.length;
        let finished = false;

        const finish = (result: boolean): void => {
          if (finished) return;
          finished = true;
          resolve(result);
        };

        for (const op of pending) {
          const onSettled = (): void => {
            remaining -= 1;
            if (remaining <= 0) {
              finish(true);
            }
          };
          op.waiters.add(onSettled);
          subscriptions.push([op, onSettled]);
        }

        try {
          timerHandle = timers.setTimeout(() => {
            finish(false);
          }, timeoutMs);
        } catch {
          finish(false);
        }
      });
    } finally {
      if (timerHandle !== undefined) {
        try {
          timers.clearTimeout(timerHandle);
        } catch {
          // Best-effort timer cleanup.
        }
      }
      for (const [op, cb] of subscriptions) {
        op.waiters.delete(cb);
      }
    }
  }

  private maybeFinalize(op: PendingOperation): void {
    if (op.settled || !op.released || op.activeWorkCount > 0) {
      return;
    }
    op.settled = true;
    this.ops.delete(op);
    for (const waiter of Array.from(op.waiters)) {
      waiter();
    }
    op.waiters.clear();
  }
}

/**
 * Serialized microtask state broadcaster. Listeners never run inside a state
 * transition, receive deep-frozen snapshots, skip obsolete intermediate events,
 * and have sync/async errors contained.
 */
export class DesktopGrantNotifier {
  private stateVersion = 0;
  private notificationScheduled = false;
  private readonly pending: Array<{
    readonly version: number;
    readonly snapshot: DesktopGrantState;
  }> = [];
  private readonly listeners = new Set<(state: DesktopGrantState) => void>();

  commit(next: DesktopGrantState): DesktopGrantState {
    const frozen = cloneAndFreezeState(next);
    this.stateVersion += 1;
    this.pending.push({
      version: this.stateVersion,
      snapshot: frozen,
    });
    if (!this.notificationScheduled) {
      this.notificationScheduled = true;
      queueMicrotask(() => this.flush());
    }
    return frozen;
  }

  subscribe(listener: (state: DesktopGrantState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private flush(): void {
    try {
      while (this.pending.length > 0) {
        const entry = this.pending.shift();
        if (!entry || entry.version !== this.stateVersion) {
          continue;
        }
        for (const listener of Array.from(this.listeners)) {
          if (entry.version !== this.stateVersion) {
            break;
          }
          if (!this.listeners.has(listener)) {
            continue;
          }
          try {
            const result: unknown = listener(
              cloneAndFreezeState(entry.snapshot),
            );
            if (isPromiseLike(result)) {
              void Promise.resolve(result).catch(() => {
                // degradation-audit: optional-capability - state listeners only
                // receive notifications; their failures do not change the state.
                return undefined;
              });
            }
          } catch {
            // Never allow listener failures to break the arbiter.
          }
        }
      }
    } finally {
      this.notificationScheduled = false;
      if (this.pending.length > 0) {
        this.notificationScheduled = true;
        queueMicrotask(() => this.flush());
      }
    }
  }
}

export interface TrackedLifecycleOp {
  readonly barrierToken: number;
  readonly session: SessionHandle;
  settled: boolean;
  isolated: boolean;
}

/**
 * Tracks outstanding backend lifecycle calls (`closeSession`, `terminate`)
 * across timeout retries so a later close cannot publish `idle` while an
 * earlier call is still live without confirmed isolation.
 */
export class LifecycleOpTracker {
  private readonly active = new Set<TrackedLifecycleOp>();

  track(
    barrierToken: number,
    session: SessionHandle,
    work: Promise<unknown>,
  ): TrackedLifecycleOp {
    const entry: TrackedLifecycleOp = {
      barrierToken,
      session,
      settled: false,
      isolated: false,
    };
    this.active.add(entry);
    const done = (): void => {
      entry.settled = true;
      this.active.delete(entry);
    };
    void Promise.resolve(work).then(done, done);
    return entry;
  }

  hasUnisolatedPending(): boolean {
    for (const entry of this.active) {
      if (!entry.settled && !entry.isolated) {
        return true;
      }
    }
    return false;
  }

  markIsolatedUpTo(barrierToken: number, session: SessionHandle): void {
    for (const entry of this.active) {
      if (entry.session === session && entry.barrierToken <= barrierToken) {
        entry.isolated = true;
        this.active.delete(entry);
      }
    }
  }
}

export async function writeAuditWithTimeout(
  auditLog: DesktopAuditWriter | undefined,
  entry: DesktopAuditEntry,
  timeoutMs: number,
  timers: DesktopTimerControl,
): Promise<boolean> {
  let rawResult: unknown;
  try {
    if (!auditLog || typeof auditLog.append !== 'function') {
      return false;
    }
    const appendFn = auditLog.append;
    rawResult = appendFn.call(auditLog, entry);
  } catch {
    // degradation-audit: optional-capability - an audit write that throws
    // reports false; callers then refuse the operation with backend-failure.
    return false;
  }
  if (!isPromiseLike(rawResult)) {
    return false;
  }

  const writePromise = Promise.resolve(rawResult).then(
    () => true,
    () => false,
  );
  let timerHandle: unknown;
  let resolveTimeout!: (val: boolean) => void;
  const timeoutPromise = new Promise<boolean>((resolve) => {
    resolveTimeout = resolve;
  });
  try {
    timerHandle = timers.setTimeout(() => {
      resolveTimeout(false);
    }, timeoutMs);
  } catch {
    // degradation-audit: optional-capability - without a timeout timer the audit
    // write reports false; callers then refuse the operation.
    return false;
  }

  try {
    return await Promise.race([writePromise, timeoutPromise]);
  } finally {
    if (timerHandle !== undefined) {
      try {
        timers.clearTimeout(timerHandle);
      } catch {
        // Best-effort timer cleanup.
      }
    }
  }
}

export function deriveFallbackLabels(session: unknown): {
  readonly sessionLabel: string;
  readonly agentId: string;
} {
  const raw = typeof session === 'string' ? session : '';
  const hash = fnv1aHex(raw);
  return {
    sessionLabel: `unconsented-${hash}`,
    agentId: `agent-${hash}`,
  };
}
