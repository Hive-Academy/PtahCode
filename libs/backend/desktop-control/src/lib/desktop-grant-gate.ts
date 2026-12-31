import type {
  DesktopCaptureProof,
  DesktopGateDecision,
  DesktopGateRefusalReason,
  DesktopGrantState,
  DesktopLeaseHolder,
  DesktopOperation,
  DesktopOperationClass,
  DesktopRevokeReason,
  DesktopWaitingApprovalKind,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import { isNonEmptySession } from './desktop-grant-helpers';
import {
  type PendingOperation,
  type PendingOpTracker,
} from './desktop-grant-runtime';
import { type DesktopGrantSessionStore } from './desktop-grant-session-store';
import { getRefusalMessage } from './messages';

export interface ActiveConsentRecord {
  readonly grantId: string;
  readonly session: SessionHandle;
  readonly sessionLabel: string;
  readonly holderLabel: string;
  readonly agentId: string;
  readonly classes: ReadonlySet<DesktopOperationClass>;
  readonly classesList: readonly DesktopOperationClass[];
  readonly grantedAt: number;
  readonly epoch: number;
  readonly sessionGeneration: number;
}

export interface ActiveLeaseRecord {
  readonly session: SessionHandle;
  readonly holder: DesktopLeaseHolder;
  readonly acquiredAt: number;
}

export interface GateContext {
  readonly store: DesktopGrantSessionStore;
  readonly opTracker: PendingOpTracker;
  readonly getStatus: () => DesktopGrantState['status'];
  readonly getEpoch: () => number;
  readonly getCloseFailed: () => boolean;
  readonly getSettleTimedOut: () => boolean;
  readonly getRevokeReason: () => DesktopRevokeReason | undefined;
  readonly getActiveConsent: () => ActiveConsentRecord | undefined;
  readonly getActiveLease: () => ActiveLeaseRecord | undefined;
  readonly setActiveLease: (lease: ActiveLeaseRecord) => void;
  readonly getIdleExpiresAt: () => number | undefined;
  readonly getWaitingApprovalName: () => DesktopWaitingApprovalKind | undefined;
  readonly getLiveProtectedSession: () => SessionHandle | undefined;
  readonly isApprovalGuardReady: () => boolean;
  readonly readValidNow: () => number | undefined;
  readonly expireIfNeeded: (nowMs: number) => void;
  /** False when no idle timer could be armed: the caller must revoke. */
  readonly resetIdleTimer: (nowMs: number) => boolean;
  /**
   * Compare-and-set: writes `next` only while the state is still `granted` with
   * the same epoch, consent and lease. Returns false without writing otherwise.
   */
  readonly commitGrantedState: (
    next: DesktopGrantState,
    grantId: string,
    notify: boolean,
  ) => boolean;
  readonly triggerRevocation: (
    reason: DesktopRevokeReason,
    session: SessionHandle,
    generation: number,
  ) => void;
  readonly generateUniqueId: (prefix: string) => string | undefined;
}

function deny(
  reason: DesktopGateRefusalReason,
  sessionLabel?: string,
  agentId?: string,
  holderLabel?: string,
): DesktopGateDecision {
  return {
    ok: false,
    reason,
    message: getRefusalMessage(reason),
    ...(sessionLabel !== undefined ? { sessionLabel } : {}),
    ...(agentId !== undefined ? { agentId } : {}),
    ...(holderLabel !== undefined ? { holderLabel } : {}),
  };
}

function readDenialLabels(
  store: DesktopGrantSessionStore,
  session: SessionHandle,
): { readonly sessionLabel?: string; readonly agentId?: string } {
  try {
    return store.getEffectiveLabels(session);
  } catch {
    // degradation-audit: optional-capability - labels only attribute the audit
    // entry; without them the denial still happens and the control service
    // derives fallback labels.
    return {};
  }
}

export function checkTicketValid(
  ctx: GateContext,
  pendingOp: PendingOperation,
  consent: ActiveConsentRecord,
  expectedEpoch: number,
): DesktopGateRefusalReason | undefined {
  if (!ctx.isApprovalGuardReady()) return 'guard-missing';
  if (ctx.getCloseFailed() || ctx.getSettleTimedOut()) return 'backend-failure';
  if (pendingOp.settled || pendingOp.controller.signal.aborted) {
    return pendingOp.controller.signal.reason === 'paused-for-user'
      ? 'paused-for-user'
      : 'revoked';
  }
  const nowMs = ctx.readValidNow();
  if (nowMs === undefined) return 'backend-failure';
  ctx.expireIfNeeded(nowMs);

  const status = ctx.getStatus();
  if (status === 'handoff') return 'paused-for-user';
  if (status === 'revoking') {
    return ctx.getRevokeReason() === 'idle-expired' ||
      ctx.store.isSessionExpired(consent.session)
      ? 'expired'
      : 'revoked';
  }
  const activeConsent = ctx.getActiveConsent();
  const activeLease = ctx.getActiveLease();
  if (
    status !== 'granted' ||
    ctx.getEpoch() !== expectedEpoch ||
    activeConsent?.grantId !== consent.grantId ||
    activeConsent?.session !== consent.session ||
    activeLease?.session !== consent.session ||
    !ctx.store.matchesSessionGeneration(
      consent.session,
      consent.sessionGeneration,
    )
  ) {
    return ctx.store.isSessionExpired(consent.session) ? 'expired' : 'revoked';
  }
  const idleExpiresAt = ctx.getIdleExpiresAt();
  if (idleExpiresAt !== undefined && nowMs >= idleExpiresAt) {
    ctx.triggerRevocation(
      'idle-expired',
      consent.session,
      consent.sessionGeneration,
    );
    return 'expired';
  }
  return undefined;
}

export async function authorizeGateOperation(
  ctx: GateContext,
  session: SessionHandle,
  operationClass: DesktopOperationClass,
  callerSignal?: AbortSignal,
  operation?: DesktopOperation,
  targetMonitorIds?: readonly string[],
  sessionGeneration?: number,
): Promise<DesktopGateDecision> {
  const labels = readDenialLabels(ctx.store, session);
  if (!ctx.isApprovalGuardReady()) {
    return deny('guard-missing', labels.sessionLabel, labels.agentId);
  }
  const nowMs = ctx.readValidNow();
  if (nowMs === undefined || ctx.getCloseFailed() || ctx.getSettleTimedOut()) {
    return deny('backend-failure', labels.sessionLabel, labels.agentId);
  }

  ctx.expireIfNeeded(nowMs);
  const entryEpoch = ctx.getEpoch();
  const status = ctx.getStatus();

  if (status === 'revoking') {
    const reason =
      ctx.getRevokeReason() === 'idle-expired' ||
      (isNonEmptySession(session) && ctx.store.isSessionExpired(session))
        ? 'expired'
        : 'revoked';
    return deny(reason, labels.sessionLabel, labels.agentId);
  }
  if (status === 'handoff') {
    return deny('paused-for-user', labels.sessionLabel, labels.agentId);
  }
  if (callerSignal?.aborted) {
    return deny(
      callerSignal.reason === 'paused-for-user' ? 'paused-for-user' : 'revoked',
      labels.sessionLabel,
      labels.agentId,
    );
  }

  const consent = ctx.getActiveConsent();
  if (status !== 'granted' || !consent) {
    if (isNonEmptySession(session) && ctx.store.isSessionRevoked(session)) {
      return deny('revoked', labels.sessionLabel, labels.agentId);
    }
    if (isNonEmptySession(session) && ctx.store.isSessionExpired(session)) {
      return deny('expired', labels.sessionLabel, labels.agentId);
    }
    return deny('consent-required', labels.sessionLabel, labels.agentId);
  }

  if (!isNonEmptySession(session)) {
    return deny('consent-required', labels.sessionLabel, labels.agentId);
  }
  if (session !== consent.session) {
    return deny(
      'lease-held',
      labels.sessionLabel,
      labels.agentId,
      ctx.getActiveLease()?.holder.label ?? consent.holderLabel,
    );
  }
  if (
    !ctx.store.matchesSessionGeneration(
      session,
      consent.sessionGeneration,
      sessionGeneration,
    )
  ) {
    return deny('revoked', consent.sessionLabel, consent.agentId);
  }
  if (!consent.classes.has(operationClass)) {
    return deny(
      operationClass === 'input' ? 'input-not-consented' : 'consent-required',
      consent.sessionLabel,
      consent.agentId,
    );
  }

  const staleReason = ctx.store.checkStaleCapture(
    session,
    operationClass,
    operation,
    targetMonitorIds,
  );
  if (staleReason) {
    return deny(staleReason, consent.sessionLabel, consent.agentId);
  }

  const existingLease = ctx.getActiveLease();
  const newlyAcquired = existingLease === undefined;
  const lease: ActiveLeaseRecord = existingLease ?? {
    session,
    holder: { label: consent.holderLabel, agentName: consent.agentId },
    acquiredAt: nowMs,
  };
  if (newlyAcquired) {
    ctx.setActiveLease(lease);
  }
  if (!ctx.resetIdleTimer(nowMs)) {
    // A grant without an expiry timer could outlive the user's absence.
    ctx.triggerRevocation(
      'backend-failure',
      consent.session,
      consent.sessionGeneration,
    );
    return deny('backend-failure', consent.sessionLabel, consent.agentId);
  }

  const pendingOp = ctx.opTracker.create(session);
  let onCallerAbort: (() => void) | undefined;
  const release = (): void => {
    if (callerSignal && onCallerAbort) {
      callerSignal.removeEventListener('abort', onCallerAbort);
      onCallerAbort = undefined;
    }
    ctx.opTracker.release(pendingOp);
  };

  try {
    if (callerSignal) {
      onCallerAbort = () => pendingOp.controller.abort(callerSignal.reason);
      callerSignal.addEventListener('abort', onCallerAbort, { once: true });
    }

    const sessionCaptureEpoch = ctx.store.getCaptureEpoch(session);
    const waitingApprovalName = ctx.getWaitingApprovalName();
    // The timer hooks above may have called Stop; a stale commit must not write.
    const committed = ctx.commitGrantedState(
      {
        status: 'granted',
        epoch: entryEpoch,
        captureEpoch: sessionCaptureEpoch,
        classes: consent.classesList,
        since: consent.grantedAt,
        idleExpiresAt: ctx.getIdleExpiresAt(),
        holder: lease.holder,
        ...(waitingApprovalName !== undefined ? { waitingApprovalName } : {}),
      },
      consent.grantId,
      newlyAcquired,
    );
    if (!committed) {
      release();
      return deny(
        ctx.store.isSessionExpired(session) ? 'expired' : 'revoked',
        consent.sessionLabel,
        consent.agentId,
      );
    }

    // Yield one microtask so committed state listeners run before acquisition returns.
    await Promise.resolve();

    const postListenerDenial = checkTicketValid(
      ctx,
      pendingOp,
      consent,
      entryEpoch,
    );
    if (postListenerDenial !== undefined) {
      release();
      return deny(postListenerDenial, consent.sessionLabel, consent.agentId);
    }

    const capturedEpoch = ctx.getEpoch();
    return {
      ok: true,
      epoch: capturedEpoch,
      captureEpoch: sessionCaptureEpoch,
      sessionGeneration: consent.sessionGeneration,
      grantId: consent.grantId,
      agentId: consent.agentId,
      idleExpiresAt: ctx.getIdleExpiresAt(),
      sessionLabel: consent.sessionLabel,
      holderLabel: consent.holderLabel,
      signal: pendingOp.controller.signal,
      release,
      trackWork: (work: Promise<unknown>) =>
        ctx.opTracker.trackWork(pendingOp, work),
      revalidate: () =>
        checkTicketValid(ctx, pendingOp, consent, capturedEpoch),
      ...(operation === 'captureScreen'
        ? {
            completeCapture: (
              proof: DesktopCaptureProof,
            ): string | undefined => {
              if (
                pendingOp.settled ||
                pendingOp.released ||
                pendingOp.controller.signal.aborted ||
                checkTicketValid(ctx, pendingOp, consent, capturedEpoch) !==
                  undefined ||
                ctx.store.getCaptureEpoch(session) !== sessionCaptureEpoch
              ) {
                return undefined;
              }
              const capId = ctx.generateUniqueId('cap');
              return capId
                ? ctx.store.recordValidatedCapture(
                    session,
                    proof,
                    capId,
                    ctx.getLiveProtectedSession(),
                  )
                : undefined;
            },
          }
        : {}),
      ...(operation === 'movePointer' ||
      operation === 'drag' ||
      operation === 'captureRegion'
        ? {
            verifyTargetMonitors: (monitorIds: readonly string[]) =>
              checkTicketValid(ctx, pendingOp, consent, capturedEpoch) ??
              ctx.store.checkStaleCapture(
                session,
                operationClass,
                operation,
                monitorIds,
              ),
          }
        : {}),
      ...(operation === 'movePointer' || operation === 'drag'
        ? {
            confirmPointerTarget: (monitorId: string) => {
              if (
                pendingOp.settled ||
                pendingOp.released ||
                pendingOp.controller.signal.aborted ||
                checkTicketValid(ctx, pendingOp, consent, capturedEpoch) !==
                  undefined ||
                ctx.store.getCaptureEpoch(session) !== sessionCaptureEpoch
              ) {
                return;
              }
              ctx.store.confirmPointerTarget(
                session,
                monitorId,
                ctx.getLiveProtectedSession(),
              );
            },
          }
        : {}),
    };
  } catch {
    release();
    return deny('backend-failure', consent.sessionLabel, consent.agentId);
  }
}
