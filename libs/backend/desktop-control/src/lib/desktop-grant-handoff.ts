import type {
  DesktopActiveWindow,
  DesktopAuditWriter,
  DesktopBackend,
  DesktopGrantResult,
  DesktopGrantSource,
  DesktopGrantState,
  DesktopHandoffOutcome,
  DesktopHandoffRefusalReason,
  DesktopHandoffStartResult,
  DesktopRevokeReason,
  DesktopWaitingApprovalKind,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import {
  type ActiveConsentRecord,
  type ActiveLeaseRecord,
} from './desktop-grant-gate';
import { executeHandoffTransition } from './desktop-grant-handoff-exec';
import {
  type HandoffWaiter,
  createHandoffWaiter,
  isNonEmptySession,
  isRecord,
  isTrustedDesktopSource,
  refuseGrant,
  refuseHandoff,
} from './desktop-grant-helpers';
import {
  type DesktopGrantTimersManager,
  outcomeForHandoffRefusal,
} from './desktop-grant-revocation';
import {
  type DesktopTimerControl,
  type PendingOpTracker,
  writeAuditWithTimeout,
} from './desktop-grant-runtime';
import { type DesktopGrantSessionStore } from './desktop-grant-session-store';
import { DESKTOP_HANDOFF_HINT_ID } from './operations';

export interface ActiveHandoffRecord {
  readonly handoffId: string;
  readonly generation: number;
  readonly grantId: string;
  readonly epoch: number;
  readonly session: SessionHandle;
  readonly deadline: number;
}

export interface HandoffPortContext {
  readonly backend: DesktopBackend;
  readonly auditLog: DesktopAuditWriter;
  readonly store: DesktopGrantSessionStore;
  readonly opTracker: PendingOpTracker;
  readonly timers: DesktopTimerControl;
  readonly timersMgr: DesktopGrantTimersManager;
  readonly handoffTimeoutMs: number;
  readonly settleTimeoutMs: number;
  readonly auditTimeoutMs: number;
  readonly getStatus: () => DesktopGrantState['status'];
  readonly getEpoch: () => number;
  readonly getCloseFailed: () => boolean;
  readonly getSettleTimedOut: () => boolean;
  readonly getActiveConsent: () => ActiveConsentRecord | undefined;
  readonly getActiveLease: () => ActiveLeaseRecord | undefined;
  readonly getActiveHandoff: () => ActiveHandoffRecord | undefined;
  readonly setActiveHandoff: (h: ActiveHandoffRecord | undefined) => void;
  readonly getHandoffReady: () => boolean;
  readonly setHandoffReady: (v: boolean) => void;
  readonly getHandoffTimedOut: () => boolean;
  readonly setHandoffTimedOut: (v: boolean) => void;
  readonly setHandoffExpiresAt: (v: number | undefined) => void;
  readonly setLocalHandoffTarget: (w: DesktopActiveWindow | undefined) => void;
  readonly setHandoffWaiter: (w: HandoffWaiter | undefined) => void;
  readonly takeMatchingHandoffWaiter: (
    handoffId: string,
    generation: number,
  ) => HandoffWaiter | undefined;
  readonly getWaitingApprovalName: () => DesktopWaitingApprovalKind | undefined;
  readonly getLiveProtectedSession: () => SessionHandle | undefined;
  readonly isApprovalGuardReady: () => boolean;
  readonly readValidNow: () => number | undefined;
  readonly expireIfNeeded: (nowMs: number) => void;
  readonly clearIdleExpiresAt: () => void;
  readonly setIdleExpiresAt: (v: number | undefined) => void;
  readonly prepareIdleTimer: (
    nowMs: number,
    expectedEpoch: number,
  ) =>
    | { readonly ok: true; readonly token: number; readonly expiresAt: number }
    | { readonly ok: false };
  /** False when no idle timer could be armed: the caller must revoke. */
  readonly resetIdleTimer: (nowMs: number) => boolean;
  readonly getIdleExpiresAt: () => number | undefined;
  readonly scheduleHandoffTimer: (
    handoffId: string,
    epoch: number,
    deadline: number,
  ) => boolean;
  readonly generateUniqueId: (prefix: string) => string | undefined;
  readonly commitState: (next: DesktopGrantState) => void;
  readonly runRevocation: (
    reason: DesktopRevokeReason,
    session: SessionHandle,
    generation: number,
  ) => Promise<unknown>;
  readonly safeNowOrZero: () => number;
}

export async function handleBeginHandoff(
  ctx: HandoffPortContext,
  session: SessionHandle,
  sessionGeneration: number,
  source: DesktopGrantSource,
): Promise<DesktopHandoffStartResult> {
  let sourceCopy: DesktopGrantSource;
  try {
    sourceCopy = isRecord(source)
      ? { kind: source['kind'] as DesktopGrantSource['kind'] }
      : ({ kind: 'internal' } as DesktopGrantSource);
  } catch {
    return refuseHandoff('not-user');
  }

  try {
    if (!ctx.auditLog || typeof ctx.auditLog.append !== 'function') {
      return refuseHandoff('backend-failure');
    }
  } catch {
    return refuseHandoff('backend-failure');
  }

  const refuseWithAudit = async (
    reason: DesktopHandoffRefusalReason,
    holderLabel?: string,
  ): Promise<DesktopHandoffStartResult> => {
    const labels = ctx.store.getEffectiveLabels(session);
    const ok = await writeAuditWithTimeout(
      ctx.auditLog,
      {
        sessionLabel: labels.sessionLabel,
        agentId: labels.agentId,
        operation: 'typeText',
        outcome: outcomeForHandoffRefusal(reason),
      },
      ctx.auditTimeoutMs,
      ctx.timers,
    );
    return ok
      ? refuseHandoff(reason, holderLabel)
      : refuseHandoff('backend-failure');
  };

  if (!isTrustedDesktopSource(sourceCopy)) return refuseWithAudit('not-user');
  if (!ctx.isApprovalGuardReady()) return refuseWithAudit('guard-missing');
  const nowMs = ctx.readValidNow();
  if (nowMs === undefined) return refuseWithAudit('backend-failure');
  ctx.expireIfNeeded(nowMs);

  if (ctx.getCloseFailed() || ctx.getSettleTimedOut()) {
    return refuseWithAudit('backend-failure');
  }
  const status = ctx.getStatus();
  if (status === 'revoking') return refuseWithAudit('revoked');
  if (status === 'handoff') return refuseWithAudit('paused-for-user');

  const consent = ctx.getActiveConsent();
  if (status !== 'granted' || !consent) {
    if (isNonEmptySession(session) && ctx.store.isSessionRevoked(session)) {
      return refuseWithAudit('revoked');
    }
    if (isNonEmptySession(session) && ctx.store.isSessionExpired(session)) {
      return refuseWithAudit('expired');
    }
    return refuseWithAudit('consent-required');
  }

  const activeLease = ctx.getActiveLease();
  if (session !== consent.session) {
    return refuseWithAudit(
      'lease-held',
      activeLease?.holder.label ?? consent.holderLabel,
    );
  }
  if (
    typeof sessionGeneration !== 'number' ||
    !Number.isSafeInteger(sessionGeneration) ||
    !ctx.store.matchesSessionGeneration(
      session,
      consent.sessionGeneration,
      sessionGeneration,
    )
  ) {
    return refuseWithAudit('challenge-invalid');
  }
  if (!activeLease || activeLease.session !== session) {
    return refuseWithAudit('consent-required');
  }
  if (!consent.classes.has('input')) {
    return refuseWithAudit('input-not-consented');
  }

  const startEpoch = ctx.getEpoch();
  const handoffId = ctx.generateUniqueId('dc-ho');
  if (!handoffId) {
    return ctx.getStatus() === 'revoking'
      ? refuseHandoff('revoked')
      : refuseWithAudit('backend-failure');
  }

  // Revalidate synchronously after ID generation before reserving handoff.
  if (!ctx.isApprovalGuardReady()) {
    return ctx.getStatus() === 'revoking'
      ? refuseHandoff('revoked')
      : refuseWithAudit('guard-missing');
  }
  const recheckNowMs = ctx.readValidNow();
  if (recheckNowMs === undefined) return refuseWithAudit('backend-failure');
  ctx.expireIfNeeded(recheckNowMs);
  if (ctx.getCloseFailed() || ctx.getSettleTimedOut()) {
    return refuseWithAudit('backend-failure');
  }
  const recheckStatus = ctx.getStatus();
  if (recheckStatus === 'revoking' || ctx.getEpoch() !== startEpoch) {
    return refuseHandoff('revoked');
  }
  if (recheckStatus === 'handoff') return refuseWithAudit('paused-for-user');
  const recheckConsent = ctx.getActiveConsent();
  const recheckLease = ctx.getActiveLease();
  if (
    recheckStatus !== 'granted' ||
    recheckConsent !== consent ||
    recheckLease !== activeLease
  ) {
    return refuseWithAudit('consent-required');
  }

  const lease = recheckLease;
  const deadline = recheckNowMs + ctx.handoffTimeoutMs;
  const oldOps = ctx.opTracker.snapshot();

  const oldIdleHandle = ctx.timersMgr.invalidateIdle();
  ctx.clearIdleExpiresAt();
  ctx.setHandoffTimedOut(false);
  ctx.setHandoffReady(false);
  ctx.setLocalHandoffTarget(undefined);
  ctx.setActiveHandoff({
    handoffId,
    generation: sessionGeneration,
    grantId: consent.grantId,
    epoch: startEpoch,
    session,
    deadline,
  });
  const waiter = createHandoffWaiter(handoffId, sessionGeneration);
  ctx.setHandoffWaiter(waiter);
  ctx.setHandoffExpiresAt(deadline);

  ctx.timersMgr.safeClearTimeout(oldIdleHandle);
  if (
    ctx.getEpoch() !== startEpoch ||
    ctx.getActiveHandoff()?.handoffId !== handoffId ||
    ctx.getActiveConsent() !== consent ||
    ctx.getActiveLease() !== lease
  ) {
    ctx
      .takeMatchingHandoffWaiter(handoffId, sessionGeneration)
      ?.resolve('refused');
    return refuseHandoff('revoked');
  }

  const timerScheduled = ctx.scheduleHandoffTimer(
    handoffId,
    startEpoch,
    deadline,
  );
  if (!timerScheduled) {
    // The idle timer is already gone, so the grant has no expiry left. The
    // barrier also settles the waiter and retires the handoff ID.
    void ctx.runRevocation('backend-failure', session, sessionGeneration);
    return refuseHandoff('backend-failure');
  }
  if (
    ctx.getEpoch() !== startEpoch ||
    ctx.getActiveHandoff()?.handoffId !== handoffId ||
    ctx.getActiveConsent() !== consent ||
    ctx.getActiveLease() !== lease
  ) {
    ctx.timersMgr.clearHandoff();
    ctx
      .takeMatchingHandoffWaiter(handoffId, sessionGeneration)
      ?.resolve('refused');
    return refuseHandoff('revoked');
  }

  const waitingApprovalName = ctx.getWaitingApprovalName();
  ctx.commitState({
    status: 'handoff',
    epoch: startEpoch,
    captureEpoch: ctx.store.getCaptureEpoch(session),
    classes: consent.classesList,
    since: recheckNowMs,
    holder: lease.holder,
    handoffExpiresAt: deadline,
    handoffHint: DESKTOP_HANDOFF_HINT_ID,
    ...(waitingApprovalName !== undefined ? { waitingApprovalName } : {}),
  });

  for (const op of oldOps) {
    op.controller.abort('paused-for-user');
  }

  const handoffOp = ctx.opTracker.create(session);

  return executeHandoffTransition({
    backend: ctx.backend,
    auditLog: ctx.auditLog,
    opTracker: ctx.opTracker,
    timers: ctx.timers,
    settleTimeoutMs: ctx.settleTimeoutMs,
    auditTimeoutMs: ctx.auditTimeoutMs,
    handoffOp,
    oldOps,
    startEpoch,
    handoffId,
    session,
    sessionGeneration,
    consent,
    lease,
    nowMs: recheckNowMs,
    deadline,
    waiter,
    isTransitionInvalidated: () => {
      const currentHandoff = ctx.getActiveHandoff();
      const currentConsent = ctx.getActiveConsent();
      const currentLease = ctx.getActiveLease();
      return (
        handoffOp.controller.signal.aborted ||
        ctx.getEpoch() !== startEpoch ||
        ctx.getStatus() !== 'handoff' ||
        currentHandoff?.handoffId !== handoffId ||
        currentHandoff?.grantId !== consent.grantId ||
        currentHandoff?.epoch !== startEpoch ||
        currentConsent?.grantId !== consent.grantId ||
        currentConsent?.session !== session ||
        currentConsent?.sessionGeneration !== sessionGeneration ||
        currentLease?.session !== session
      );
    },
    isDeadlineElapsed: () => {
      const current = ctx.readValidNow();
      return current === undefined || current >= deadline;
    },
    isApprovalGuardReady: () => ctx.isApprovalGuardReady(),
    runRevocation: ctx.runRevocation,
    restoreGranted: () => {
      // The restore revokes when it cannot arm the idle timer, and that barrier
      // must not wait for the ticket of this handoff.
      ctx.opTracker.release(handoffOp);
      restoreGrantedAfterHandoffFailure(
        ctx,
        startEpoch,
        handoffId,
        consent,
        lease,
      );
    },
    commitReady: (target: DesktopActiveWindow) => {
      const currentHandoff = ctx.getActiveHandoff();
      const currentConsent = ctx.getActiveConsent();
      const currentLease = ctx.getActiveLease();
      if (
        handoffOp.controller.signal.aborted ||
        ctx.getEpoch() !== startEpoch ||
        ctx.getStatus() !== 'handoff' ||
        currentHandoff?.handoffId !== handoffId ||
        currentHandoff?.grantId !== consent.grantId ||
        currentConsent?.grantId !== consent.grantId ||
        currentLease?.session !== session
      ) {
        return false;
      }
      ctx.setLocalHandoffTarget(target);
      ctx.setHandoffReady(true);
      const waitName = ctx.getWaitingApprovalName();
      ctx.commitState({
        status: 'handoff',
        epoch: ctx.getEpoch(),
        captureEpoch: ctx.store.getCaptureEpoch(session),
        classes: consent.classesList,
        since: recheckNowMs,
        holder: lease.holder,
        handoffId,
        handoffGeneration: sessionGeneration,
        handoffExpiresAt: deadline,
        handoffHint: DESKTOP_HANDOFF_HINT_ID,
        ...(waitName !== undefined ? { waitingApprovalName: waitName } : {}),
      });
      return true;
    },
  });
}

export function handleFinishHandoff(
  ctx: HandoffPortContext,
  handoffId: string,
  generation: number,
  source: DesktopGrantSource,
  outcome: DesktopHandoffOutcome,
): DesktopGrantResult<DesktopHandoffOutcome> {
  if (!isTrustedDesktopSource(source)) return refuseGrant('not-user');
  if (!ctx.isApprovalGuardReady()) return refuseGrant('guard-missing');
  const nowMs = ctx.readValidNow();
  if (nowMs === undefined || ctx.getCloseFailed() || ctx.getSettleTimedOut()) {
    return refuseGrant('backend-failure');
  }
  ctx.expireIfNeeded(nowMs);

  const status = ctx.getStatus();
  if (status === 'revoking') return refuseGrant('revoked');
  if (
    typeof handoffId !== 'string' ||
    handoffId.length === 0 ||
    typeof generation !== 'number' ||
    !Number.isSafeInteger(generation) ||
    generation < 0
  ) {
    return refuseGrant('challenge-invalid');
  }
  if (ctx.store.isHandoffUsed(handoffId)) {
    return refuseGrant('challenge-invalid');
  }
  if (ctx.store.isHandoffTimedOut(handoffId)) return refuseGrant('expired');

  const activeHandoff = ctx.getActiveHandoff();
  const activeConsent = ctx.getActiveConsent();
  const activeLease = ctx.getActiveLease();
  if (
    status !== 'handoff' ||
    !ctx.getHandoffReady() ||
    !activeHandoff ||
    !activeConsent ||
    !activeLease
  ) {
    return refuseGrant(
      ctx.getHandoffTimedOut() ? 'expired' : 'consent-required',
    );
  }
  if (
    handoffId !== activeHandoff.handoffId ||
    generation !== activeHandoff.generation ||
    generation !== activeConsent.sessionGeneration
  ) {
    return refuseGrant('challenge-invalid');
  }

  const startEpoch = ctx.getEpoch();

  // Detach waiter and invalidate timer tokens BEFORE any clearTimeout/setTimeout or notification.
  const waiter = ctx.takeMatchingHandoffWaiter(handoffId, generation);
  const oldHandoffHandle = ctx.timersMgr.invalidateHandoff();
  const oldIdleHandle = ctx.timersMgr.invalidateIdle();
  ctx.setHandoffReady(false);
  ctx.store.markHandoffUsed(handoffId);

  ctx.timersMgr.safeClearTimeout(oldHandoffHandle);
  ctx.timersMgr.safeClearTimeout(oldIdleHandle);

  if (
    ctx.getEpoch() !== startEpoch ||
    ctx.getStatus() !== 'handoff' ||
    ctx.getActiveHandoff()?.handoffId !== handoffId ||
    ctx.getActiveConsent()?.grantId !== activeConsent.grantId ||
    ctx.getActiveLease()?.session !== activeConsent.session
  ) {
    waiter?.resolve('refused');
    return refuseGrant('revoked');
  }

  const idlePrep = ctx.prepareIdleTimer(nowMs, startEpoch);
  if (
    ctx.getEpoch() !== startEpoch ||
    ctx.getStatus() !== 'handoff' ||
    ctx.getActiveHandoff()?.handoffId !== handoffId ||
    ctx.getActiveConsent()?.grantId !== activeConsent.grantId ||
    ctx.getActiveLease()?.session !== activeConsent.session
  ) {
    if (idlePrep.ok) ctx.timersMgr.invalidateIdleIfToken(idlePrep.token);
    waiter?.resolve('refused');
    return refuseGrant('revoked');
  }
  if (!idlePrep.ok) {
    waiter?.resolve('refused');
    void ctx.runRevocation(
      'backend-failure',
      activeConsent.session,
      activeConsent.sessionGeneration,
    );
    return refuseGrant('backend-failure');
  }

  ctx.setActiveHandoff(undefined);
  ctx.setLocalHandoffTarget(undefined);
  ctx.setHandoffExpiresAt(undefined);
  ctx.setHandoffTimedOut(false);

  const nextCaptureEpoch = ctx.store.bumpCaptureEpoch(
    activeConsent.session,
    ctx.getLiveProtectedSession(),
  );
  ctx.setIdleExpiresAt(idlePrep.expiresAt);
  waiter?.resolve(outcome);

  const waitingApprovalName = ctx.getWaitingApprovalName();
  ctx.commitState({
    status: 'granted',
    epoch: startEpoch,
    captureEpoch: nextCaptureEpoch,
    classes: activeConsent.classesList,
    since: activeConsent.grantedAt,
    idleExpiresAt: idlePrep.expiresAt,
    holder: activeLease.holder,
    ...(waitingApprovalName !== undefined ? { waitingApprovalName } : {}),
  });

  return { ok: true, value: outcome };
}

function restoreGrantedAfterHandoffFailure(
  ctx: HandoffPortContext,
  startEpoch: number,
  handoffId: string,
  consent: ActiveConsentRecord,
  lease: ActiveLeaseRecord,
): void {
  const active = ctx.getActiveHandoff();
  if (
    ctx.getEpoch() !== startEpoch ||
    ctx.getStatus() !== 'handoff' ||
    active?.handoffId !== handoffId ||
    active?.grantId !== consent.grantId ||
    active?.generation !== consent.sessionGeneration ||
    ctx.getActiveConsent()?.grantId !== consent.grantId
  ) {
    return;
  }
  const waiter = ctx.takeMatchingHandoffWaiter(
    handoffId,
    consent.sessionGeneration,
  );
  const oldHandoffHandle = ctx.timersMgr.invalidateHandoff();
  ctx.store.markHandoffUsed(handoffId);
  ctx.setActiveHandoff(undefined);
  ctx.setLocalHandoffTarget(undefined);
  ctx.setHandoffReady(false);
  ctx.setHandoffExpiresAt(undefined);

  ctx.timersMgr.safeClearTimeout(oldHandoffHandle);
  if (
    ctx.getEpoch() !== startEpoch ||
    ctx.getStatus() !== 'handoff' ||
    ctx.getActiveConsent()?.grantId !== consent.grantId
  ) {
    waiter?.resolve('refused');
    return;
  }

  waiter?.resolve('refused');
  if (!ctx.resetIdleTimer(ctx.safeNowOrZero())) {
    void ctx.runRevocation(
      'backend-failure',
      consent.session,
      consent.sessionGeneration,
    );
    return;
  }
  if (
    ctx.getEpoch() !== startEpoch ||
    ctx.getStatus() !== 'handoff' ||
    ctx.getActiveConsent()?.grantId !== consent.grantId
  ) {
    return;
  }
  const waitingApprovalName = ctx.getWaitingApprovalName();
  ctx.commitState({
    status: 'granted',
    epoch: startEpoch,
    captureEpoch: ctx.store.getCaptureEpoch(consent.session),
    classes: consent.classesList,
    since: consent.grantedAt,
    idleExpiresAt: ctx.getIdleExpiresAt(),
    holder: lease.holder,
    ...(waitingApprovalName !== undefined ? { waitingApprovalName } : {}),
  });
}
