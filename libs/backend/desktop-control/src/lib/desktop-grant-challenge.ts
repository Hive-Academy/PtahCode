import type {
  DesktopChallenge,
  DesktopChallengeAnswer,
  DesktopChallengeRequest,
  DesktopConsentRecord,
  DesktopGrantResult,
  DesktopGrantSource,
  DesktopGrantState,
  DesktopOperationClass,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import { type ActiveConsentRecord } from './desktop-grant-gate';
import {
  isNonEmptySession,
  isRecord,
  isTrustedDesktopSource,
  normalizeClasses,
  refuseGrant,
} from './desktop-grant-helpers';
import { type DesktopGrantTimersManager } from './desktop-grant-revocation';
import { type DesktopGrantSessionStore } from './desktop-grant-session-store';

export interface PendingChallengeRecord {
  readonly challengeId: string;
  readonly session: SessionHandle;
  readonly sessionLabel: string;
  readonly holderLabel: string;
  readonly agentId: string;
  readonly sessionGeneration: number;
  readonly requestedClasses: ReadonlySet<DesktopOperationClass>;
  readonly classesList: readonly DesktopOperationClass[];
  readonly epoch: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface ChallengeContext {
  readonly store: DesktopGrantSessionStore;
  readonly timersMgr: DesktopGrantTimersManager;
  readonly challengeTtlMs: number;
  readonly getEpoch: () => number;
  readonly getStatus: () => DesktopGrantState['status'];
  readonly getCloseFailed: () => boolean;
  readonly getSettleTimedOut: () => boolean;
  readonly getPendingChallenge: () => PendingChallengeRecord | undefined;
  readonly setPendingChallenge: (p: PendingChallengeRecord | undefined) => void;
  readonly getLiveProtectedSession: () => SessionHandle | undefined;
  readonly isApprovalGuardReady: () => boolean;
  readonly readValidNow: () => number | undefined;
  readonly expireIfNeeded: (nowMs: number) => void;
  readonly expirePendingChallenge: () => void;
  readonly scheduleChallengeTimer: (
    challengeId: string,
    epoch: number,
    ttlMs: number,
  ) => boolean;
  readonly prepareIdleTimer: (
    nowMs: number,
    expectedEpoch: number,
  ) =>
    | { readonly ok: true; readonly token: number; readonly expiresAt: number }
    | { readonly ok: false };
  readonly activateConsentCommitted: (
    consent: ActiveConsentRecord,
    nowMs: number,
    expiresAt: number,
  ) => void;
  readonly commitState: (next: DesktopGrantState) => void;
  readonly generateUniqueId: (prefix: string) => string | undefined;
  readonly generateShortHex: () => string | undefined;
}

export function handleRequestChallenge(
  ctx: ChallengeContext,
  request: DesktopChallengeRequest,
  source: DesktopGrantSource,
): DesktopGrantResult<DesktopChallenge> {
  let sourceCopy: DesktopGrantSource;
  let rawSession: unknown;
  let rawGen: unknown;
  let rawClasses: readonly DesktopOperationClass[] | undefined;
  try {
    sourceCopy = isRecord(source)
      ? { kind: source['kind'] as DesktopGrantSource['kind'] }
      : ({ kind: 'internal' } as DesktopGrantSource);
    if (!isRecord(request)) {
      rawSession = undefined;
      rawGen = undefined;
      rawClasses = undefined;
    } else {
      rawSession = request['session'];
      rawGen = request['sessionGeneration'];
      rawClasses = normalizeClasses(request['classes']);
    }
  } catch {
    return refuseGrant('challenge-invalid');
  }

  if (!isTrustedDesktopSource(sourceCopy)) return refuseGrant('not-user');
  if (!ctx.isApprovalGuardReady()) return refuseGrant('guard-missing');
  if (!isRecord(request)) return refuseGrant('challenge-invalid');

  const nowMs = ctx.readValidNow();
  if (nowMs === undefined) return refuseGrant('backend-failure');
  ctx.expireIfNeeded(nowMs);

  if (ctx.getCloseFailed() || ctx.getSettleTimedOut()) {
    return refuseGrant('backend-failure');
  }
  const status = ctx.getStatus();
  if (status === 'revoking') return refuseGrant('revoked');
  if (status !== 'idle') return refuseGrant('grant-active');

  if (
    !isNonEmptySession(rawSession) ||
    typeof rawGen !== 'number' ||
    !Number.isSafeInteger(rawGen) ||
    rawGen < 0 ||
    !rawClasses ||
    !ctx.store.canUseHandleForGeneration(rawSession, rawGen)
  ) {
    return refuseGrant('challenge-invalid');
  }

  const startEpoch = ctx.getEpoch();
  const challengeId = ctx.generateUniqueId('dc-chg');
  const hex1 = ctx.generateShortHex();
  const hex2 = ctx.generateShortHex();
  if (!challengeId || !hex1 || !hex2) {
    return refuseGrant(
      ctx.getStatus() === 'revoking' ? 'revoked' : 'backend-failure',
    );
  }

  if (!ctx.isApprovalGuardReady()) {
    return refuseGrant(
      ctx.getStatus() === 'revoking' ? 'revoked' : 'guard-missing',
    );
  }
  const commitNowMs = ctx.readValidNow();
  if (commitNowMs === undefined) return refuseGrant('backend-failure');
  ctx.expireIfNeeded(commitNowMs);
  if (ctx.getCloseFailed() || ctx.getSettleTimedOut()) {
    return refuseGrant('backend-failure');
  }
  const commitStatus = ctx.getStatus();
  if (commitStatus === 'revoking' || ctx.getEpoch() !== startEpoch) {
    return refuseGrant('revoked');
  }
  if (commitStatus !== 'idle') return refuseGrant('grant-active');
  if (!ctx.store.canUseHandleForGeneration(rawSession, rawGen)) {
    return refuseGrant('challenge-invalid');
  }

  if (
    !ctx.scheduleChallengeTimer(challengeId, startEpoch, ctx.challengeTtlMs)
  ) {
    return refuseGrant('backend-failure');
  }
  if (ctx.getEpoch() !== startEpoch || ctx.getStatus() !== 'idle') {
    ctx.timersMgr.clearChallenge();
    return refuseGrant('revoked');
  }

  const protectedSession = ctx.getLiveProtectedSession();
  ctx.store.bindSessionGeneration(rawSession, rawGen, protectedSession);
  const { sessionLabel, holderLabel, agentId } = ctx.store.assignHostLabels(
    rawSession,
    hex1,
    hex2,
    protectedSession,
  );
  const issuedAt = commitNowMs;
  const expiresAt = issuedAt + ctx.challengeTtlMs;

  ctx.setPendingChallenge({
    challengeId,
    session: rawSession,
    sessionLabel,
    holderLabel,
    agentId,
    sessionGeneration: rawGen,
    requestedClasses: new Set(rawClasses),
    classesList: rawClasses,
    epoch: startEpoch,
    issuedAt,
    expiresAt,
  });

  ctx.commitState({
    status: 'challenge',
    epoch: startEpoch,
    captureEpoch: ctx.store.getCaptureEpoch(rawSession),
    classes: rawClasses,
    since: issuedAt,
    challengeId,
    challengeExpiresAt: expiresAt,
    holder: { label: holderLabel, agentName: agentId },
  });

  return {
    ok: true,
    value: {
      challengeId,
      sessionLabel,
      classes: rawClasses,
      issuedAt,
      expiresAt,
      epoch: startEpoch,
      agentId,
      agentName: agentId,
    },
  };
}

/**
 * Re-arms the expiry timer of a challenge that survives a refused answer, with
 * its remaining time. Closes the challenge when no timer can be armed, so a
 * challenge never stays pending without a timer. Returns false when a timer
 * hook revoked the challenge.
 */
function restoreChallengeTimer(
  ctx: ChallengeContext,
  pending: PendingChallengeRecord,
  nowMs: number,
): boolean {
  if (ctx.getPendingChallenge() !== pending) return true;
  const remainingMs = pending.expiresAt - nowMs;
  const armed =
    remainingMs > 0 &&
    ctx.scheduleChallengeTimer(pending.challengeId, pending.epoch, remainingMs);
  if (ctx.getEpoch() !== pending.epoch) {
    ctx.timersMgr.clearChallenge();
    return false;
  }
  if (!armed && ctx.getPendingChallenge() === pending) {
    ctx.expirePendingChallenge();
  }
  return true;
}

export function handleAnswerChallenge(
  ctx: ChallengeContext,
  answer: DesktopChallengeAnswer,
  source: DesktopGrantSource,
): DesktopGrantResult<DesktopConsentRecord> {
  let sourceCopy: DesktopGrantSource;
  let challengeId: unknown;
  let session: unknown;
  let sessionGeneration: unknown;
  let epoch: unknown;
  let approvedClasses: readonly DesktopOperationClass[] | undefined;
  try {
    sourceCopy = isRecord(source)
      ? { kind: source['kind'] as DesktopGrantSource['kind'] }
      : ({ kind: 'internal' } as DesktopGrantSource);
    if (!isRecord(answer)) return refuseGrant('challenge-invalid');
    challengeId = answer['challengeId'];
    session = answer['session'];
    sessionGeneration = answer['sessionGeneration'];
    epoch = answer['epoch'];
    approvedClasses = normalizeClasses(answer['classes']);
  } catch {
    return refuseGrant('challenge-invalid');
  }

  if (!isTrustedDesktopSource(sourceCopy)) return refuseGrant('not-user');
  if (!ctx.isApprovalGuardReady()) return refuseGrant('guard-missing');
  if (typeof challengeId !== 'string') return refuseGrant('challenge-invalid');

  const nowMs = ctx.readValidNow();
  if (nowMs === undefined || ctx.getCloseFailed() || ctx.getSettleTimedOut()) {
    return refuseGrant('backend-failure');
  }
  ctx.expireIfNeeded(nowMs);

  const status = ctx.getStatus();
  if (status === 'revoking') return refuseGrant('revoked');
  if (ctx.store.isChallengeUsed(challengeId)) {
    return refuseGrant('challenge-invalid');
  }
  if (ctx.store.isChallengeExpired(challengeId)) {
    return refuseGrant('expired');
  }

  const pending = ctx.getPendingChallenge();
  if (!pending || status !== 'challenge') {
    return refuseGrant('challenge-invalid');
  }
  if (nowMs >= pending.expiresAt) {
    ctx.expirePendingChallenge();
    return refuseGrant('expired');
  }
  const currentEpoch = ctx.getEpoch();
  if (
    challengeId !== pending.challengeId ||
    session !== pending.session ||
    typeof sessionGeneration !== 'number' ||
    !Number.isSafeInteger(sessionGeneration) ||
    sessionGeneration !== pending.sessionGeneration ||
    typeof epoch !== 'number' ||
    !Number.isSafeInteger(epoch) ||
    epoch !== pending.epoch ||
    epoch !== currentEpoch ||
    !approvedClasses
  ) {
    return refuseGrant('challenge-invalid');
  }
  for (const cls of approvedClasses) {
    if (!pending.requestedClasses.has(cls)) {
      return refuseGrant('challenge-invalid');
    }
  }

  // External hooks (ID generation, timer clear, timer setup) BEFORE final validation and commit.
  const grantId = ctx.generateUniqueId('dc-grant');
  const oldChallengeHandle = ctx.timersMgr.invalidateChallenge();
  ctx.timersMgr.safeClearTimeout(oldChallengeHandle);
  const oldIdleHandle = ctx.timersMgr.invalidateIdle();
  ctx.timersMgr.safeClearTimeout(oldIdleHandle);
  const idlePrep = ctx.prepareIdleTimer(nowMs, currentEpoch);

  // Final validation after all external hooks; commit only synchronously if same challenge remains live.
  const guardOk = ctx.isApprovalGuardReady();
  const finalNowMs = ctx.readValidNow();
  const finalStatus = ctx.getStatus();
  const finalEpoch = ctx.getEpoch();
  const livePending = ctx.getPendingChallenge();

  const refuse = (
    reason: Parameters<typeof refuseGrant>[0],
  ): DesktopGrantResult<DesktopConsentRecord> => {
    if (idlePrep.ok) ctx.timersMgr.invalidateIdleIfToken(idlePrep.token);
    const restored = restoreChallengeTimer(
      ctx,
      pending,
      Math.max(nowMs, finalNowMs ?? nowMs),
    );
    return refuseGrant(restored ? reason : 'revoked');
  };

  if (finalStatus === 'revoking' || finalEpoch !== currentEpoch) {
    return refuse('revoked');
  }
  if (!guardOk) {
    return refuse('guard-missing');
  }
  if (
    finalNowMs === undefined ||
    ctx.getCloseFailed() ||
    ctx.getSettleTimedOut()
  ) {
    return refuse('backend-failure');
  }
  if (
    finalStatus !== 'challenge' ||
    livePending !== pending ||
    ctx.store.isChallengeUsed(pending.challengeId) ||
    ctx.store.isChallengeExpired(pending.challengeId)
  ) {
    return refuse('challenge-invalid');
  }
  if (finalNowMs >= pending.expiresAt) {
    return refuse('expired');
  }
  if (!grantId || !idlePrep.ok) {
    return refuse('backend-failure');
  }

  ctx.store.markChallengeUsed(pending.challengeId);
  ctx.setPendingChallenge(undefined);
  ctx.store.clearSessionTombstones(pending.session);

  ctx.activateConsentCommitted(
    {
      grantId,
      session: pending.session,
      sessionLabel: pending.sessionLabel,
      holderLabel: pending.holderLabel,
      agentId: pending.agentId,
      classes: new Set(approvedClasses),
      classesList: approvedClasses,
      grantedAt: finalNowMs,
      epoch: currentEpoch,
      sessionGeneration: pending.sessionGeneration,
    },
    finalNowMs,
    idlePrep.expiresAt,
  );

  return {
    ok: true,
    value: {
      sessionLabel: pending.sessionLabel,
      agentId: pending.agentId,
      classes: approvedClasses,
      grantedAt: finalNowMs,
      epoch: currentEpoch,
      sessionGeneration: pending.sessionGeneration,
      agentName: pending.agentId,
    },
  };
}
