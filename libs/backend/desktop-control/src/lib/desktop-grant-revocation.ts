import type {
  DesktopBackend,
  DesktopGrantResult,
  DesktopGrantState,
  DesktopRecoveryHint,
  DesktopRevokeReason,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import { isRecord, refuseGrant } from './desktop-grant-helpers';
import {
  type DesktopTimerControl,
  type LifecycleOpTracker,
  type PendingOpTracker,
} from './desktop-grant-runtime';
import { type DesktopGrantSessionStore } from './desktop-grant-session-store';

export async function runBoundedBackendLifecycle(
  invoke: () => Promise<unknown>,
  timeoutMs: number,
  timers: DesktopTimerControl,
  lifecycleTracker: LifecycleOpTracker,
  barrierToken: number,
  session: SessionHandle,
  onSuccess?: () => void,
): Promise<'ok' | 'failed' | 'timeout'> {
  let callPromise: Promise<'ok' | 'failed'>;
  try {
    callPromise = Promise.resolve(invoke()).then(
      (res) => {
        try {
          if (!isRecord(res) || res['ok'] !== true) return 'failed';
          onSuccess?.();
          return 'ok';
        } catch {
          // degradation-audit: optional-capability - a throwing success hook
          // reports the call as failed, so revocation marks the close as failed.
          return 'failed';
        }
      },
      () => 'failed',
    );
  } catch {
    // degradation-audit: optional-capability - a backend call that throws
    // synchronously reports failed, so revocation marks the close as failed.
    return 'failed';
  }
  lifecycleTracker.track(barrierToken, session, callPromise);

  let timerHandle: unknown;
  let resolveTimeout!: (v: 'timeout') => void;
  const timeoutPromise = new Promise<'timeout'>((resolve) => {
    resolveTimeout = resolve;
  });
  try {
    timerHandle = timers.setTimeout(() => {
      resolveTimeout('timeout');
    }, timeoutMs);
  } catch {
    // degradation-audit: optional-capability - without a timeout timer the call
    // reports failed; the call stays tracked and the close counts as failed.
    return 'failed';
  }
  try {
    return await Promise.race([callPromise, timeoutPromise]);
  } finally {
    if (timerHandle !== undefined) {
      try {
        timers.clearTimeout(timerHandle);
      } catch {
        // Best-effort cleanup; timer errors must not break revocation.
      }
    }
  }
}

export interface RevocationSettlementResult {
  readonly staleEpoch: boolean;
  readonly settleTimedOut: boolean;
  readonly closeFailed: boolean;
  readonly recoveryHint?: DesktopRecoveryHint;
}

export async function settleAndCloseBackend(params: {
  readonly barrierEpoch: number;
  readonly getEpoch: () => number;
  readonly opsToAwait: ReturnType<PendingOpTracker['snapshot']>;
  readonly opTracker: PendingOpTracker;
  readonly lifecycleTracker: LifecycleOpTracker;
  readonly settleTimeoutMs: number;
  readonly closeTimeoutMs: number;
  readonly timers: DesktopTimerControl;
  readonly revokingSession: SessionHandle | undefined;
  readonly backend: DesktopBackend;
}): Promise<RevocationSettlementResult> {
  const settled = await params.opTracker.awaitSettlement(
    params.opsToAwait,
    params.settleTimeoutMs,
    params.timers,
  );
  if (params.getEpoch() !== params.barrierEpoch) {
    return {
      staleEpoch: true,
      settleTimedOut: true,
      closeFailed: true,
    };
  }

  let settleTimedOut = !settled || params.opTracker.size > 0;
  let closeFailed = false;
  let closeTimedOut = false;
  let recoveryHint: DesktopRecoveryHint | undefined;

  if (!settleTimedOut && params.revokingSession !== undefined) {
    const target = params.revokingSession;
    const outcome = await runBoundedBackendLifecycle(
      () => params.backend.closeSession(target),
      params.closeTimeoutMs,
      params.timers,
      params.lifecycleTracker,
      params.barrierEpoch,
      target,
    );
    closeTimedOut = outcome === 'timeout';
    closeFailed = outcome !== 'ok';
  }

  if (params.getEpoch() !== params.barrierEpoch) {
    return {
      staleEpoch: true,
      settleTimedOut: true,
      closeFailed: true,
    };
  }

  if ((closeFailed || settleTimedOut) && params.revokingSession !== undefined) {
    const terminateFn = params.backend.terminate;
    if (typeof terminateFn !== 'function') {
      closeFailed = true;
      recoveryHint = 'restart-required';
    } else if (closeTimedOut || settleTimedOut) {
      const target = params.revokingSession;
      const termOutcome = await runBoundedBackendLifecycle(
        () => terminateFn.call(params.backend, target),
        params.closeTimeoutMs,
        params.timers,
        params.lifecycleTracker,
        params.barrierEpoch,
        target,
        () =>
          params.lifecycleTracker.markIsolatedUpTo(params.barrierEpoch, target),
      );
      if (params.getEpoch() !== params.barrierEpoch) {
        return {
          staleEpoch: true,
          settleTimedOut: true,
          closeFailed: true,
        };
      }
      if (termOutcome === 'ok' && params.opTracker.size === 0) {
        params.lifecycleTracker.markIsolatedUpTo(params.barrierEpoch, target);
        closeFailed = false;
        settleTimedOut = false;
        recoveryHint = undefined;
      } else {
        closeFailed = true;
        recoveryHint = 'restart-required';
      }
    }
  }

  if (
    !closeFailed &&
    !settleTimedOut &&
    params.lifecycleTracker.hasUnisolatedPending()
  ) {
    closeFailed = true;
    recoveryHint = 'restart-required';
  }

  return {
    staleEpoch: false,
    settleTimedOut,
    closeFailed,
    recoveryHint,
  };
}

export class DesktopGrantTimersManager {
  private challengeTimer?: unknown;
  private challengeTimerToken = 0;
  private idleTimer?: unknown;
  private idleTimerToken = 0;
  private handoffTimer?: unknown;
  private handoffTimerToken = 0;

  constructor(private readonly timers: DesktopTimerControl) {}

  safeClearTimeout(handle: unknown): void {
    if (handle === undefined) return;
    try {
      this.timers.clearTimeout(handle);
    } catch {
      // Best-effort timer cleanup.
    }
  }

  scheduleChallenge(ttlMs: number, onFire: () => void): boolean {
    const oldHandle = this.invalidateChallenge();
    this.safeClearTimeout(oldHandle);
    const token = (this.challengeTimerToken += 1);
    try {
      this.challengeTimer = this.timers.setTimeout(() => {
        if (token === this.challengeTimerToken) {
          onFire();
        }
      }, ttlMs);
      return true;
    } catch {
      // degradation-audit: optional-capability - a challenge without an expiry
      // timer is refused by the caller or closed at once.
      return false;
    }
  }

  invalidateChallenge(): unknown {
    this.challengeTimerToken += 1;
    const handle = this.challengeTimer;
    this.challengeTimer = undefined;
    return handle;
  }

  clearChallenge(): void {
    const handle = this.invalidateChallenge();
    this.safeClearTimeout(handle);
  }

  scheduleIdlePrepared(
    idleTimeoutMs: number,
    onFire: () => void,
  ): { readonly ok: true; readonly token: number } | { readonly ok: false } {
    const token = (this.idleTimerToken += 1);
    try {
      this.idleTimer = this.timers.setTimeout(() => {
        if (token === this.idleTimerToken) {
          onFire();
        }
      }, idleTimeoutMs);
      return { ok: true, token };
    } catch {
      return { ok: false };
    }
  }

  invalidateIdleIfToken(expectedToken: number): void {
    if (this.idleTimerToken === expectedToken) {
      const handle = this.invalidateIdle();
      this.safeClearTimeout(handle);
    }
  }

  scheduleIdle(idleTimeoutMs: number, onFire: () => void): boolean {
    const oldHandle = this.invalidateIdle();
    this.safeClearTimeout(oldHandle);
    return this.scheduleIdlePrepared(idleTimeoutMs, onFire).ok;
  }

  invalidateIdle(): unknown {
    this.idleTimerToken += 1;
    const handle = this.idleTimer;
    this.idleTimer = undefined;
    return handle;
  }

  clearIdle(): void {
    const handle = this.invalidateIdle();
    this.safeClearTimeout(handle);
  }

  scheduleHandoffPrepared(
    handoffTimeoutMs: number,
    onFire: () => void,
  ): boolean {
    const token = (this.handoffTimerToken += 1);
    try {
      this.handoffTimer = this.timers.setTimeout(() => {
        if (token === this.handoffTimerToken) {
          onFire();
        }
      }, handoffTimeoutMs);
      return true;
    } catch {
      // degradation-audit: optional-capability - without a handoff timer the
      // caller refuses the handoff with backend-failure.
      return false;
    }
  }

  scheduleHandoff(handoffTimeoutMs: number, onFire: () => void): boolean {
    const oldHandle = this.invalidateHandoff();
    this.safeClearTimeout(oldHandle);
    return this.scheduleHandoffPrepared(handoffTimeoutMs, onFire);
  }

  invalidateHandoff(): unknown {
    this.handoffTimerToken += 1;
    const handle = this.handoffTimer;
    this.handoffTimer = undefined;
    return handle;
  }

  clearHandoff(): void {
    const handle = this.invalidateHandoff();
    this.safeClearTimeout(handle);
  }

  clearAll(): void {
    const h1 = this.invalidateChallenge();
    const h2 = this.invalidateIdle();
    const h3 = this.invalidateHandoff();
    this.safeClearTimeout(h1);
    this.safeClearTimeout(h2);
    this.safeClearTimeout(h3);
  }
}

export function isValidTimerTokenMatch(
  statusMatches: boolean,
  epochMatches: boolean,
  extraMatches: boolean,
): boolean {
  return statusMatches && epochMatches && extraMatches;
}

export type RevokeBarrierResult = DesktopGrantResult<void>;
export function failedRevokeResult(): DesktopGrantResult<void> {
  return refuseGrant('backend-failure');
}
export interface RevocationBarrierContext {
  readonly backend: DesktopBackend;
  readonly store: DesktopGrantSessionStore;
  readonly opTracker: PendingOpTracker;
  readonly lifecycleTracker: LifecycleOpTracker;
  readonly timersMgr: DesktopGrantTimersManager;
  readonly timers: DesktopTimerControl;
  readonly settleTimeoutMs: number;
  readonly closeTimeoutMs: number;
  readonly getEpoch: () => number;
  readonly bumpEpoch: () => number;
  readonly getPendingChallengeSession: () =>
    | { readonly challengeId: string; readonly session: SessionHandle }
    | undefined;
  readonly getActiveSessionInfo: () => {
    readonly consentSession?: SessionHandle;
    readonly consentGeneration?: number;
    readonly leaseSession?: SessionHandle;
    readonly handoffId?: string;
  };
  readonly getRevokingInfo: () => {
    readonly session?: SessionHandle;
    readonly generation?: number;
  };
  readonly setRevokingInfo: (
    session: SessionHandle | undefined,
    generation: number | undefined,
  ) => void;
  readonly setRevokeReason: (reason: DesktopRevokeReason | undefined) => void;
  readonly clearActiveGrantFields: (timedOut: boolean) => void;
  readonly settleAnyHandoffWaiter: () => void;
  readonly getRecoveryHint: () => DesktopRecoveryHint | undefined;
  readonly setRecoveryHint: (hint: DesktopRecoveryHint | undefined) => void;
  readonly setFailureFlags: (
    closeFailed: boolean,
    settleTimedOut: boolean,
  ) => void;
  readonly retireBarrier: () => void;
  readonly commitState: (next: DesktopGrantState) => void;
  readonly safeNowOrZero: () => number;
}

export async function runRevocationBarrierExecution(
  ctx: RevocationBarrierContext,
  resolveBarrier: (res: DesktopGrantResult<void>) => void,
  reason: DesktopRevokeReason,
  targetSession?: SessionHandle,
  targetGeneration?: number,
): Promise<void> {
  let barrierEpoch = ctx.getEpoch();
  let sessionToClose: SessionHandle | undefined;
  let genToClose: number | undefined;
  try {
    barrierEpoch = ctx.bumpEpoch();
    ctx.setRevokeReason(reason);

    const active = ctx.getActiveSessionInfo();
    const revoking = ctx.getRevokingInfo();
    sessionToClose =
      revoking.session ??
      targetSession ??
      active.leaseSession ??
      active.consentSession;
    genToClose =
      revoking.generation ?? targetGeneration ?? active.consentGeneration;

    const pending = ctx.getPendingChallengeSession();
    if (pending) {
      ctx.store.markChallengeUsed(pending.challengeId);
      ctx.store.markSessionTombstone(
        pending.session,
        reason === 'idle-expired',
      );
    }
    for (const s of [
      active.consentSession,
      active.leaseSession,
      sessionToClose,
    ]) {
      if (s !== undefined) {
        ctx.store.markSessionTombstone(s, reason === 'idle-expired');
      }
    }
    if (reason === 'session-ended' && targetSession !== undefined) {
      ctx.store.retireEndedHandle(targetSession);
    }
    if (active.handoffId !== undefined) {
      if (reason === 'handoff-timeout') {
        ctx.store.markHandoffTimedOut(active.handoffId);
      } else {
        ctx.store.markHandoffUsed(active.handoffId);
      }
    }

    ctx.clearActiveGrantFields(reason === 'handoff-timeout');
    if (sessionToClose !== undefined) {
      ctx.setRevokingInfo(sessionToClose, genToClose);
    }

    ctx.settleAnyHandoffWaiter();
    const opsToAwait = ctx.opTracker.snapshot();
    const currentHint = ctx.getRecoveryHint();
    ctx.commitState({
      status: 'revoking',
      epoch: barrierEpoch,
      captureEpoch: 0,
      classes: [],
      since: ctx.safeNowOrZero(),
      ...(currentHint !== undefined ? { recoveryHint: currentHint } : {}),
    });

    ctx.timersMgr.clearAll();
    for (const op of opsToAwait) {
      op.controller.abort('revoked');
    }

    const result = await settleAndCloseBackend({
      barrierEpoch,
      getEpoch: ctx.getEpoch,
      opsToAwait,
      opTracker: ctx.opTracker,
      lifecycleTracker: ctx.lifecycleTracker,
      settleTimeoutMs: ctx.settleTimeoutMs,
      closeTimeoutMs: ctx.closeTimeoutMs,
      timers: ctx.timers,
      revokingSession: ctx.getRevokingInfo().session,
      backend: ctx.backend,
    });

    if (result.staleEpoch) {
      ctx.retireBarrier();
      resolveBarrier(refuseGrant('backend-failure'));
      return;
    }

    ctx.setFailureFlags(result.closeFailed, result.settleTimedOut);
    ctx.setRecoveryHint(result.recoveryHint);

    if (!result.closeFailed && !result.settleTimedOut) {
      ctx.setRevokingInfo(undefined, undefined);
      ctx.setRevokeReason(undefined);
      ctx.setRecoveryHint(undefined);
      ctx.retireBarrier();
      ctx.commitState({
        status: 'idle',
        epoch: barrierEpoch,
        captureEpoch: 0,
        classes: [],
      });
      resolveBarrier({ ok: true, value: undefined });
      return;
    }

    if (result.recoveryHint !== undefined) {
      ctx.commitState({
        status: 'revoking',
        epoch: barrierEpoch,
        captureEpoch: 0,
        classes: [],
        since: ctx.safeNowOrZero(),
        recoveryHint: result.recoveryHint,
      });
    }
    ctx.retireBarrier();
    resolveBarrier(refuseGrant('backend-failure'));
  } catch {
    if (
      sessionToClose !== undefined &&
      ctx.getRevokingInfo().session === undefined
    ) {
      ctx.setRevokingInfo(sessionToClose, genToClose);
    }
    ctx.setFailureFlags(true, true);
    ctx.setRecoveryHint('restart-required');
    ctx.commitState({
      status: 'revoking',
      epoch: barrierEpoch,
      captureEpoch: 0,
      classes: [],
      since: ctx.safeNowOrZero(),
      recoveryHint: 'restart-required',
    });
    ctx.retireBarrier();
    resolveBarrier(refuseGrant('backend-failure'));
  }
}

export function outcomeForHandoffRefusal(
  reason: DesktopRevokeReason | string,
): 'revoked' | 'failed' | 'refused' {
  if (reason === 'revoked') return 'revoked';
  if (reason === 'backend-failure' || reason === 'guard-missing') {
    return 'failed';
  }
  return 'refused';
}
