import type {
  DesktopActiveWindow,
  DesktopAuditWriter,
  DesktopBackend,
  DesktopHandoffOutcome,
  DesktopHandoffRefusalReason,
  DesktopHandoffStartResult,
  DesktopOperationClass,
  DesktopRevokeReason,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import { type ActiveLeaseRecord } from './desktop-grant-gate';
import {
  type HandoffWaiter,
  isRecord,
  refuseHandoff,
  validateWindowInfo,
} from './desktop-grant-helpers';
import {
  type DesktopTimerControl,
  type PendingOperation,
  type PendingOpTracker,
  writeAuditWithTimeout,
} from './desktop-grant-runtime';

export interface HandoffConsentSnapshot {
  readonly grantId: string;
  readonly session: SessionHandle;
  readonly sessionLabel: string;
  readonly agentId: string;
  readonly classesList: readonly DesktopOperationClass[];
  readonly grantedAt: number;
  readonly sessionGeneration: number;
}

export interface HandoffExecutionContext {
  readonly backend: DesktopBackend;
  readonly auditLog: DesktopAuditWriter;
  readonly opTracker: PendingOpTracker;
  readonly timers: DesktopTimerControl;
  readonly settleTimeoutMs: number;
  readonly auditTimeoutMs: number;
  readonly handoffOp: PendingOperation;
  readonly oldOps: readonly PendingOperation[];
  readonly startEpoch: number;
  readonly handoffId: string;
  readonly session: SessionHandle;
  readonly sessionGeneration: number;
  readonly consent: HandoffConsentSnapshot;
  readonly lease: ActiveLeaseRecord;
  readonly nowMs: number;
  readonly deadline: number;
  readonly waiter: HandoffWaiter;
  readonly isTransitionInvalidated: () => boolean;
  readonly isDeadlineElapsed: () => boolean;
  readonly isApprovalGuardReady: () => boolean;
  readonly runRevocation: (
    reason: DesktopRevokeReason,
    session: SessionHandle,
    generation: number,
  ) => Promise<unknown>;
  readonly restoreGranted: () => void;
  readonly commitReady: (target: DesktopActiveWindow) => boolean;
}

async function raceHandoffBackendCall<T>(
  invoke: () => Promise<T>,
  handoffOp: PendingOperation,
  opTracker: PendingOpTracker,
): Promise<{ readonly ok: true; readonly value: T } | { readonly ok: false }> {
  try {
    const workPromise = Promise.resolve(invoke());
    workPromise.catch(() => {
      // degradation-audit: optional-capability - marks the rejection as
      // observed; the race below turns a rejection into { ok: false }.
      return undefined;
    });
    opTracker.trackWork(handoffOp, workPromise);
    const sig = handoffOp.controller.signal;
    if (sig.aborted) {
      return { ok: false };
    }
    const raw: unknown = await new Promise((resolve, reject) => {
      let done = false;
      const onAbort = (): void => {
        if (done) return;
        done = true;
        resolve(undefined);
      };
      sig.addEventListener('abort', onAbort, { once: true });
      workPromise.then(
        (val) => {
          sig.removeEventListener('abort', onAbort);
          if (done) return;
          done = true;
          resolve(val);
        },
        (err: unknown) => {
          sig.removeEventListener('abort', onAbort);
          if (done) return;
          done = true;
          if (sig.aborted) {
            resolve(undefined);
          } else {
            reject(err);
          }
        },
      );
    });
    if (sig.aborted) {
      return { ok: false };
    }
    return { ok: true, value: raw as T };
  } catch {
    return { ok: false };
  }
}

async function raceCapabilities(
  backend: DesktopBackend,
  handoffOp: PendingOperation,
  opTracker: PendingOpTracker,
): Promise<boolean | 'failure'> {
  const raced = await raceHandoffBackendCall(
    () => backend.getCapabilities(handoffOp.controller.signal),
    handoffOp,
    opTracker,
  );
  if (!raced.ok) return 'failure';
  const capsRaw: unknown = raced.value;
  if (!isRecord(capsRaw) || capsRaw['typeText'] === undefined) {
    return 'failure';
  }
  return capsRaw['typeText'] === true;
}

export async function executeHandoffTransition(
  ctx: HandoffExecutionContext,
): Promise<DesktopHandoffStartResult> {
  const checkSync = (): 'ok' | 'revoked' | 'guard-missing' | 'expired' => {
    const guardOk = ctx.isApprovalGuardReady();
    if (ctx.isTransitionInvalidated()) {
      return 'revoked';
    }
    if (!guardOk) {
      return 'guard-missing';
    }
    if (ctx.isDeadlineElapsed()) {
      return 'expired';
    }
    return 'ok';
  };

  const handleCheckFailure = async (
    status: 'revoked' | 'guard-missing' | 'expired',
  ): Promise<DesktopHandoffStartResult> => {
    if (status === 'revoked') {
      return refuseHandoff('revoked');
    }
    if (status === 'guard-missing') {
      ctx.restoreGranted();
      return refuseHandoff('guard-missing');
    }
    ctx.opTracker.release(ctx.handoffOp);
    await ctx.runRevocation(
      'handoff-timeout',
      ctx.session,
      ctx.sessionGeneration,
    );
    return refuseHandoff('expired');
  };

  try {
    const settled = await ctx.opTracker.awaitSettlement(
      ctx.oldOps,
      ctx.settleTimeoutMs,
      ctx.timers,
    );
    const checkAfterSettle = checkSync();
    if (checkAfterSettle !== 'ok') {
      return await handleCheckFailure(checkAfterSettle);
    }
    if (!settled) {
      ctx.opTracker.release(ctx.handoffOp);
      await ctx.runRevocation(
        'backend-failure',
        ctx.session,
        ctx.sessionGeneration,
      );
      return refuseHandoff('backend-failure');
    }

    // Durable audit admission BEFORE any backend call (getCapabilities/drainInput/readActiveWindow).
    const auditOk = await writeAuditWithTimeout(
      ctx.auditLog,
      {
        sessionLabel: ctx.consent.sessionLabel,
        agentId: ctx.consent.agentId,
        operation: 'typeText',
        outcome: 'allowed',
      },
      ctx.auditTimeoutMs,
      ctx.timers,
    );
    const checkAfterAudit = checkSync();
    if (checkAfterAudit !== 'ok') {
      return await handleCheckFailure(checkAfterAudit);
    }
    if (!auditOk) {
      ctx.restoreGranted();
      return refuseHandoff('backend-failure');
    }

    const typeTextSupported = await raceCapabilities(
      ctx.backend,
      ctx.handoffOp,
      ctx.opTracker,
    );
    const checkAfterCaps = checkSync();
    if (checkAfterCaps !== 'ok') {
      return await handleCheckFailure(checkAfterCaps);
    }
    if (typeTextSupported !== true) {
      ctx.restoreGranted();
      return refuseHandoff(
        typeTextSupported === 'failure' ? 'backend-failure' : 'unsupported',
      );
    }

    // Defer drainInput lookup until after reservation and admission, read once.
    let drainOk = false;
    let drainFn: DesktopBackend['drainInput'] | undefined;
    try {
      drainFn = ctx.backend.drainInput;
    } catch {
      drainFn = undefined;
    }
    const checkBeforeDrain = checkSync();
    if (checkBeforeDrain !== 'ok') {
      return await handleCheckFailure(checkBeforeDrain);
    }
    if (typeof drainFn !== 'function') {
      ctx.restoreGranted();
      return refuseHandoff('backend-failure');
    }

    const drainRaced = await raceHandoffBackendCall(
      () =>
        drainFn.call(ctx.backend, ctx.session, ctx.handoffOp.controller.signal),
      ctx.handoffOp,
      ctx.opTracker,
    );
    if (drainRaced.ok) {
      try {
        drainOk = isRecord(drainRaced.value) && drainRaced.value['ok'] === true;
      } catch {
        drainOk = false;
      }
    }
    const checkAfterDrain = checkSync();
    if (checkAfterDrain !== 'ok') {
      return await handleCheckFailure(checkAfterDrain);
    }
    if (!drainOk) {
      ctx.restoreGranted();
      return refuseHandoff('backend-failure');
    }

    // Read active window and inspect/copy safely inside try/catch.
    let readWindowFn: DesktopBackend['readActiveWindow'] | undefined;
    try {
      readWindowFn = ctx.backend.readActiveWindow;
    } catch {
      readWindowFn = undefined;
    }
    const checkBeforeWindow = checkSync();
    if (checkBeforeWindow !== 'ok') {
      return await handleCheckFailure(checkBeforeWindow);
    }
    if (typeof readWindowFn !== 'function') {
      ctx.restoreGranted();
      return refuseHandoff('backend-failure');
    }

    let target: DesktopActiveWindow | undefined;
    let windowFailureReason: DesktopHandoffRefusalReason = 'backend-failure';
    const windowRaced = await raceHandoffBackendCall(
      () => readWindowFn.call(ctx.backend, ctx.handoffOp.controller.signal),
      ctx.handoffOp,
      ctx.opTracker,
    );
    if (windowRaced.ok) {
      try {
        const windowRaw: unknown = windowRaced.value;
        if (isRecord(windowRaw)) {
          const okFlag = windowRaw['ok'];
          if (okFlag === true) {
            target = validateWindowInfo(windowRaw['value']);
          } else if (okFlag === false && windowRaw['code'] === 'unsupported') {
            windowFailureReason = 'unsupported';
          }
        }
      } catch {
        target = undefined;
      }
    }
    const checkAfterWindow = checkSync();
    if (checkAfterWindow !== 'ok') {
      return await handleCheckFailure(checkAfterWindow);
    }
    if (!target) {
      ctx.restoreGranted();
      return refuseHandoff(windowFailureReason);
    }

    if (!ctx.commitReady(target)) {
      return refuseHandoff('revoked');
    }
    return {
      ok: true,
      value: {
        handoffId: ctx.handoffId,
        generation: ctx.sessionGeneration,
        since: ctx.nowMs,
        waitForOutcome: (): Promise<DesktopHandoffOutcome> =>
          ctx.waiter.promise,
      },
    };
  } catch {
    if (ctx.isTransitionInvalidated()) {
      return refuseHandoff('revoked');
    }
    ctx.restoreGranted();
    return refuseHandoff('backend-failure');
  } finally {
    ctx.opTracker.release(ctx.handoffOp);
  }
}
