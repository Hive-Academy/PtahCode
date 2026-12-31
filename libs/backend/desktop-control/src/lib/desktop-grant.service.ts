import type {
  DesktopActiveWindow,
  DesktopApprovalGuardProbe,
  DesktopAuditWriter,
  DesktopBackend,
  DesktopChallenge,
  DesktopChallengeAnswer,
  DesktopChallengeRequest,
  DesktopConsentRecord,
  DesktopGrantGate,
  DesktopGrantPort,
  DesktopGrantResult,
  DesktopGrantSource,
  DesktopGrantState,
  DesktopHandoffOutcome,
  DesktopHandoffStartResult,
  DesktopOperation,
  DesktopOperationClass,
  DesktopRecoveryHint,
  DesktopRevokeReason,
  DesktopWaitingApprovalKind,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import {
  type ChallengeContext,
  type PendingChallengeRecord,
  handleAnswerChallenge,
  handleRequestChallenge,
} from './desktop-grant-challenge';
import {
  type ActiveConsentRecord,
  type ActiveLeaseRecord,
  type GateContext,
  authorizeGateOperation,
} from './desktop-grant-gate';
import {
  type ActiveHandoffRecord,
  type HandoffPortContext,
  handleBeginHandoff,
  handleFinishHandoff,
} from './desktop-grant-handoff';
import {
  type HandoffWaiter,
  cloneAndFreezeState,
  generatePrefixedId,
  isNonEmptySession,
  isProbeReady,
  isRecord,
  isTrustedDesktopSource,
  readValidClockMs,
  refuseGrant,
  validatePositiveTimeout,
  validateWaitingApprovalKind,
} from './desktop-grant-helpers';
import {
  DesktopGrantTimersManager,
  runRevocationBarrierExecution,
} from './desktop-grant-revocation';
import {
  DEFAULT_AUDIT_TIMEOUT_MS,
  DEFAULT_CHALLENGE_TTL_MS,
  DEFAULT_CLOSE_TIMEOUT_MS,
  DEFAULT_HANDOFF_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_SETTLE_TIMEOUT_MS,
  DEFAULT_UNREF_TIMERS,
  DesktopGrantNotifier,
  type DesktopGrantServiceDeps,
  type DesktopTimerControl,
  LifecycleOpTracker,
  PendingOpTracker,
  registerGateFacade,
} from './desktop-grant-runtime';
import { DesktopGrantSessionStore } from './desktop-grant-session-store';

export {
  DEFAULT_AUDIT_TIMEOUT_MS,
  DEFAULT_CHALLENGE_TTL_MS,
  DEFAULT_CLOSE_TIMEOUT_MS,
  DEFAULT_HANDOFF_TIMEOUT_MS,
  DEFAULT_IDLE_TIMEOUT_MS,
  DEFAULT_SETTLE_TIMEOUT_MS,
  type DesktopGrantServiceDeps,
};

export type DesktopGrantTimers = DesktopTimerControl;

/**
 * Single host-wide arbiter for desktop-control consent challenges, exclusive
 * session leases, user-handoff pauses, idle expiry, and immediate revocation.
 *
 * All state transitions are synchronous and atomic; listener notifications run
 * asynchronously via `queueMicrotask` after commit. Implements `DesktopGrantPort`
 * only; operation code must receive `asGate()` (a sealed, registered facade).
 */
export class DesktopGrantService implements DesktopGrantPort {
  private readonly backend: DesktopBackend;
  private readonly approvalGuardProbe: DesktopApprovalGuardProbe;
  private readonly auditLog: DesktopAuditWriter;
  private readonly now: () => number;
  private readonly timers: DesktopGrantTimers;
  private readonly timersMgr: DesktopGrantTimersManager;
  private readonly challengeTtlMs: number;
  private readonly idleTimeoutMs: number;
  private readonly handoffTimeoutMs: number;
  private readonly settleTimeoutMs: number;
  private readonly closeTimeoutMs: number;
  private readonly auditTimeoutMs: number;
  private readonly idGenerator: () => string;

  private readonly store = new DesktopGrantSessionStore();
  private readonly notifier = new DesktopGrantNotifier();
  private readonly opTracker = new PendingOpTracker();
  private readonly lifecycleTracker = new LifecycleOpTracker();

  private epoch = 0;
  private closeFailed = false;
  private settleTimedOut = false;
  private recoveryHint?: DesktopRecoveryHint;
  private activeRevokePromise?: Promise<DesktopGrantResult<void>>;
  private revokeReason?: DesktopRevokeReason;
  private revokingSession?: SessionHandle;
  private revokingSessionGeneration?: number;

  private state: DesktopGrantState = cloneAndFreezeState({
    status: 'idle',
    epoch: 0,
    captureEpoch: 0,
    classes: [],
  });

  private pendingChallenge?: PendingChallengeRecord;
  private activeConsent?: ActiveConsentRecord;
  private activeLease?: ActiveLeaseRecord;
  private idleExpiresAt?: number;
  private activeHandoff?: ActiveHandoffRecord;
  private localHandoffTarget?: DesktopActiveWindow;
  private handoffReady = false;
  private handoffTimedOut = false;
  private handoffExpiresAt?: number;
  private handoffWaiter?: HandoffWaiter;
  private waitingApprovalName?: DesktopWaitingApprovalKind;

  constructor(deps: DesktopGrantServiceDeps) {
    if (!isRecord(deps) || !deps.backend) {
      throw new Error('DesktopBackend is required.');
    }
    this.backend = deps.backend;
    this.approvalGuardProbe = deps.approvalGuardProbe;
    this.auditLog = deps.auditLog;
    this.now = deps.now ?? ((): number => Date.now());
    this.timers = deps.timers ?? DEFAULT_UNREF_TIMERS;
    this.timersMgr = new DesktopGrantTimersManager(this.timers);
    this.challengeTtlMs = validatePositiveTimeout(
      'challengeTtlMs',
      deps.challengeTtlMs ?? DEFAULT_CHALLENGE_TTL_MS,
    );
    this.idleTimeoutMs = validatePositiveTimeout(
      'idleTimeoutMs',
      deps.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS,
    );
    this.handoffTimeoutMs = validatePositiveTimeout(
      'handoffTimeoutMs',
      deps.handoffTimeoutMs ?? DEFAULT_HANDOFF_TIMEOUT_MS,
    );
    this.settleTimeoutMs = validatePositiveTimeout(
      'settleTimeoutMs',
      deps.settleTimeoutMs ?? DEFAULT_SETTLE_TIMEOUT_MS,
    );
    this.closeTimeoutMs = validatePositiveTimeout(
      'closeTimeoutMs',
      deps.closeTimeoutMs ?? DEFAULT_CLOSE_TIMEOUT_MS,
    );
    this.auditTimeoutMs = validatePositiveTimeout(
      'auditTimeoutMs',
      deps.auditTimeoutMs ?? DEFAULT_AUDIT_TIMEOUT_MS,
    );
    this.idGenerator =
      deps.idGenerator ??
      ((): string => {
        if (typeof globalThis.crypto?.randomUUID !== 'function') {
          throw new Error('crypto.randomUUID is unavailable.');
        }
        return globalThis.crypto.randomUUID();
      });
  }

  requestChallenge(
    request: DesktopChallengeRequest,
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopChallenge> {
    return handleRequestChallenge(
      this.buildChallengeContext(),
      request,
      source,
    );
  }

  answerChallenge(
    answer: DesktopChallengeAnswer,
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopConsentRecord> {
    return handleAnswerChallenge(this.buildChallengeContext(), answer, source);
  }

  /** Returns a sealed, registered operation-facing gate exposing `authorize` only. */
  asGate(): DesktopGrantGate {
    const gateCtx = this.buildGateContext();
    const facade = {
      authorize: (
        session: SessionHandle,
        operationClass: DesktopOperationClass,
        signal?: AbortSignal,
        operation?: DesktopOperation,
        targetMonitorIds?: readonly string[],
        sessionGeneration?: number,
      ) =>
        authorizeGateOperation(
          gateCtx,
          session,
          operationClass,
          signal,
          operation,
          targetMonitorIds,
          sessionGeneration,
        ),
    };
    return registerGateFacade(facade as DesktopGrantGate);
  }

  revoke(reason: DesktopRevokeReason): Promise<DesktopGrantResult<void>> {
    return this.runRevocationBarrier(reason);
  }

  beginHandoff(
    session: SessionHandle,
    sessionGeneration: number,
    source: DesktopGrantSource,
  ): Promise<DesktopHandoffStartResult> {
    return handleBeginHandoff(
      this.buildHandoffContext(),
      session,
      sessionGeneration,
      source,
    );
  }

  getLocalHandoffTarget(
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopActiveWindow> {
    if (!isTrustedDesktopSource(source)) return refuseGrant('not-user');
    if (!this.isApprovalGuardReady()) return refuseGrant('guard-missing');
    const nowMs = this.readValidNow();
    if (nowMs === undefined) return refuseGrant('backend-failure');
    this.expireIfNeeded(nowMs);
    if (
      this.state.status !== 'handoff' ||
      !this.handoffReady ||
      !this.localHandoffTarget
    ) {
      return refuseGrant(this.handoffTimedOut ? 'expired' : 'consent-required');
    }
    return {
      ok: true,
      value: {
        title: this.localHandoffTarget.title,
        application: this.localHandoffTarget.application,
      },
    };
  }

  resumeFromHandoff(
    handoffId: string,
    generation: number,
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopHandoffOutcome> {
    return handleFinishHandoff(
      this.buildHandoffContext(),
      handoffId,
      generation,
      source,
      'entered',
    );
  }

  cancelHandoff(
    handoffId: string,
    generation: number,
    source: DesktopGrantSource,
  ): DesktopGrantResult<DesktopHandoffOutcome> {
    return handleFinishHandoff(
      this.buildHandoffContext(),
      handoffId,
      generation,
      source,
      'refused',
    );
  }

  async endSession(
    session: SessionHandle,
    sessionGeneration: number,
  ): Promise<void> {
    if (
      !isNonEmptySession(session) ||
      typeof sessionGeneration !== 'number' ||
      !Number.isSafeInteger(sessionGeneration) ||
      sessionGeneration < 0
    ) {
      return;
    }

    const matchesActive =
      (this.state.status === 'revoking' &&
        this.revokingSession === session &&
        this.revokingSessionGeneration === sessionGeneration) ||
      (this.pendingChallenge?.session === session &&
        this.pendingChallenge.sessionGeneration === sessionGeneration) ||
      (this.activeConsent?.session === session &&
        this.activeConsent.sessionGeneration === sessionGeneration) ||
      (this.activeLease?.session === session &&
        this.activeConsent?.sessionGeneration === sessionGeneration);

    if (matchesActive) {
      this.store.retireEndedHandle(session);
      await this.runRevocationBarrier(
        'session-ended',
        session,
        sessionGeneration,
      );
      return;
    }

    if (this.store.matchesBoundGeneration(session, sessionGeneration)) {
      this.store.retireEndedHandle(session);
    }
  }

  /**
   * Generation of the last consent request of `session`, read for each
   * operation. Undefined for a session that is unknown or has ended.
   */
  getSessionGeneration(session: SessionHandle): number | undefined {
    return this.store.getSessionGeneration(session);
  }

  noteWaitingApproval(
    approvalName: DesktopWaitingApprovalKind | undefined,
  ): void {
    if (this.state.status === 'idle' || this.state.status === 'revoking') {
      return;
    }
    const nextName =
      approvalName === undefined
        ? undefined
        : validateWaitingApprovalKind(approvalName);
    if (approvalName !== undefined && nextName === undefined) return;
    if (this.waitingApprovalName === nextName) return;
    this.waitingApprovalName = nextName;
    this.commitState({ ...this.state, waitingApprovalName: nextName });
  }

  getState(): DesktopGrantState {
    const nowMs = this.readValidNow();
    if (nowMs !== undefined) {
      this.expireIfNeeded(nowMs);
    }
    return cloneAndFreezeState(this.state);
  }

  onStateChange(listener: (state: DesktopGrantState) => void): () => void {
    return this.notifier.subscribe(listener);
  }

  private buildChallengeContext(): ChallengeContext {
    return {
      store: this.store,
      timersMgr: this.timersMgr,
      challengeTtlMs: this.challengeTtlMs,
      getEpoch: () => this.epoch,
      getStatus: () => this.state.status,
      getCloseFailed: () => this.closeFailed,
      getSettleTimedOut: () => this.settleTimedOut,
      getPendingChallenge: () => this.pendingChallenge,
      setPendingChallenge: (p) => {
        this.pendingChallenge = p;
      },
      getLiveProtectedSession: () => this.getLiveProtectedSession(),
      isApprovalGuardReady: () => this.isApprovalGuardReady(),
      readValidNow: () => this.readValidNow(),
      expireIfNeeded: (n) => this.expireIfNeeded(n),
      expirePendingChallenge: () => this.expirePendingChallenge(),
      scheduleChallengeTimer: (challengeId, expectedEpoch, ttlMs) =>
        this.timersMgr.scheduleChallenge(ttlMs, () => {
          if (
            this.state.status === 'challenge' &&
            this.epoch === expectedEpoch &&
            this.pendingChallenge?.challengeId === challengeId
          ) {
            this.expirePendingChallenge();
          }
        }),
      prepareIdleTimer: (nowMs, expectedEpoch) =>
        this.prepareIdleTimer(nowMs, expectedEpoch),
      activateConsentCommitted: (consent, nowMs, expiresAt) => {
        this.activeConsent = consent;
        this.activeLease = undefined;
        this.waitingApprovalName = undefined;
        this.handoffTimedOut = false;
        this.handoffReady = false;
        this.activeHandoff = undefined;
        this.localHandoffTarget = undefined;
        this.idleExpiresAt = expiresAt;
        this.commitState({
          status: 'granted',
          epoch: consent.epoch,
          captureEpoch: this.store.getCaptureEpoch(consent.session),
          classes: consent.classesList,
          since: nowMs,
          idleExpiresAt: this.idleExpiresAt,
        });
      },
      commitState: (next) => this.commitState(next),
      generateUniqueId: (prefix) => this.generateUniqueId(prefix),
      generateShortHex: () => this.store.generateShortHex(this.idGenerator),
    };
  }

  private buildGateContext(): GateContext {
    return {
      store: this.store,
      opTracker: this.opTracker,
      getStatus: () => this.state.status,
      getEpoch: () => this.epoch,
      getCloseFailed: () => this.closeFailed,
      getSettleTimedOut: () => this.settleTimedOut,
      getRevokeReason: () => this.revokeReason,
      getActiveConsent: () => this.activeConsent,
      getActiveLease: () => this.activeLease,
      setActiveLease: (lease) => {
        this.activeLease = lease;
      },
      getIdleExpiresAt: () => this.idleExpiresAt,
      getWaitingApprovalName: () => this.waitingApprovalName,
      getLiveProtectedSession: () => this.getLiveProtectedSession(),
      isApprovalGuardReady: () => this.isApprovalGuardReady(),
      readValidNow: () => this.readValidNow(),
      expireIfNeeded: (n) => this.expireIfNeeded(n),
      resetIdleTimer: (n) => this.resetIdleTimer(n),
      commitGrantedState: (next, grantId, notify) => {
        if (
          this.state.status !== 'granted' ||
          this.epoch !== next.epoch ||
          this.activeConsent?.grantId !== grantId ||
          this.activeLease?.session !== this.activeConsent.session
        ) {
          return false;
        }
        if (notify) {
          this.commitState(next);
        } else {
          this.state = cloneAndFreezeState(next);
        }
        return true;
      },
      triggerRevocation: (reason, session, generation) => {
        void this.runRevocationBarrier(reason, session, generation);
      },
      generateUniqueId: (prefix) => this.generateUniqueId(prefix),
    };
  }

  private buildHandoffContext(): HandoffPortContext {
    return {
      backend: this.backend,
      auditLog: this.auditLog,
      store: this.store,
      opTracker: this.opTracker,
      timers: this.timers,
      timersMgr: this.timersMgr,
      handoffTimeoutMs: this.handoffTimeoutMs,
      settleTimeoutMs: this.settleTimeoutMs,
      auditTimeoutMs: this.auditTimeoutMs,
      getStatus: () => this.state.status,
      getEpoch: () => this.epoch,
      getCloseFailed: () => this.closeFailed,
      getSettleTimedOut: () => this.settleTimedOut,
      getActiveConsent: () => this.activeConsent,
      getActiveLease: () => this.activeLease,
      getActiveHandoff: () => this.activeHandoff,
      setActiveHandoff: (h) => {
        this.activeHandoff = h;
      },
      getHandoffReady: () => this.handoffReady,
      setHandoffReady: (v) => {
        this.handoffReady = v;
      },
      getHandoffTimedOut: () => this.handoffTimedOut,
      setHandoffTimedOut: (v) => {
        this.handoffTimedOut = v;
      },
      setHandoffExpiresAt: (v) => {
        this.handoffExpiresAt = v;
      },
      setLocalHandoffTarget: (w) => {
        this.localHandoffTarget = w;
      },
      setHandoffWaiter: (w) => {
        this.handoffWaiter = w;
      },
      takeMatchingHandoffWaiter: (id, gen) =>
        this.takeMatchingHandoffWaiter(id, gen),
      getWaitingApprovalName: () => this.waitingApprovalName,
      getLiveProtectedSession: () => this.getLiveProtectedSession(),
      isApprovalGuardReady: () => this.isApprovalGuardReady(),
      readValidNow: () => this.readValidNow(),
      expireIfNeeded: (n) => this.expireIfNeeded(n),
      clearIdleExpiresAt: () => {
        this.idleExpiresAt = undefined;
      },
      setIdleExpiresAt: (v) => {
        this.idleExpiresAt = v;
      },
      prepareIdleTimer: (nowMs, expectedEpoch) =>
        this.prepareIdleTimer(nowMs, expectedEpoch),
      resetIdleTimer: (n) => this.resetIdleTimer(n),
      getIdleExpiresAt: () => this.idleExpiresAt,
      scheduleHandoffTimer: (handoffId, startEpoch, deadline) =>
        this.timersMgr.scheduleHandoffPrepared(this.handoffTimeoutMs, () => {
          if (
            this.state.status === 'handoff' &&
            this.epoch === startEpoch &&
            this.activeHandoff?.handoffId === handoffId &&
            this.handoffExpiresAt === deadline
          ) {
            this.expireHandoff();
          }
        }),
      generateUniqueId: (prefix) => this.generateUniqueId(prefix),
      commitState: (next) => this.commitState(next),
      runRevocation: (reason, s, gen) =>
        this.runRevocationBarrier(reason, s, gen),
      safeNowOrZero: () => this.safeNowOrZero(),
    };
  }

  private runRevocationBarrier(
    reason: DesktopRevokeReason,
    targetSession?: SessionHandle,
    targetGeneration?: number,
  ): Promise<DesktopGrantResult<void>> {
    if (this.activeRevokePromise) return this.activeRevokePromise;

    let resolveBarrier!: (res: DesktopGrantResult<void>) => void;
    const barrierPromise = new Promise<DesktopGrantResult<void>>((resolve) => {
      resolveBarrier = resolve;
    });
    this.activeRevokePromise = barrierPromise;

    void runRevocationBarrierExecution(
      {
        backend: this.backend,
        store: this.store,
        opTracker: this.opTracker,
        lifecycleTracker: this.lifecycleTracker,
        timersMgr: this.timersMgr,
        timers: this.timers,
        settleTimeoutMs: this.settleTimeoutMs,
        closeTimeoutMs: this.closeTimeoutMs,
        getEpoch: () => this.epoch,
        bumpEpoch: () => (this.epoch += 1),
        getPendingChallengeSession: () => this.pendingChallenge,
        getActiveSessionInfo: () => ({
          consentSession: this.activeConsent?.session,
          consentGeneration: this.activeConsent?.sessionGeneration,
          leaseSession: this.activeLease?.session,
          handoffId: this.activeHandoff?.handoffId,
        }),
        getRevokingInfo: () => ({
          session: this.revokingSession,
          generation: this.revokingSessionGeneration,
        }),
        setRevokingInfo: (s, g) => {
          this.revokingSession = s;
          this.revokingSessionGeneration = g;
        },
        setRevokeReason: (r) => {
          this.revokeReason = r;
        },
        clearActiveGrantFields: (timedOut) => {
          this.pendingChallenge = undefined;
          this.activeConsent = undefined;
          this.activeLease = undefined;
          this.idleExpiresAt = undefined;
          this.activeHandoff = undefined;
          this.localHandoffTarget = undefined;
          this.handoffReady = false;
          this.handoffExpiresAt = undefined;
          this.handoffTimedOut = timedOut;
          this.waitingApprovalName = undefined;
        },
        settleAnyHandoffWaiter: () => this.settleAnyHandoffWaiter('refused'),
        getRecoveryHint: () => this.recoveryHint,
        setRecoveryHint: (h) => {
          this.recoveryHint = h;
        },
        setFailureFlags: (cf, sto) => {
          this.closeFailed = cf;
          this.settleTimedOut = sto;
        },
        retireBarrier: () => {
          if (this.activeRevokePromise === barrierPromise) {
            this.activeRevokePromise = undefined;
          }
        },
        commitState: (next) => this.commitState(next),
        safeNowOrZero: () => this.safeNowOrZero(),
      },
      resolveBarrier,
      reason,
      targetSession,
      targetGeneration,
    );
    return barrierPromise;
  }

  private isApprovalGuardReady(): boolean {
    return isProbeReady(this.approvalGuardProbe);
  }

  private readValidNow(): number | undefined {
    return readValidClockMs(this.now);
  }

  private safeNowOrZero(): number {
    return this.readValidNow() ?? 0;
  }

  private generateUniqueId(prefix: string): string | undefined {
    return generatePrefixedId(this.idGenerator, prefix);
  }

  private getLiveProtectedSession(): SessionHandle | undefined {
    return (
      this.activeConsent?.session ??
      this.pendingChallenge?.session ??
      this.revokingSession
    );
  }

  private expireIfNeeded(current: number): void {
    if (
      this.state.status === 'challenge' &&
      this.pendingChallenge &&
      current >= this.pendingChallenge.expiresAt
    ) {
      this.expirePendingChallenge();
    } else if (
      this.state.status === 'handoff' &&
      this.handoffExpiresAt !== undefined &&
      current >= this.handoffExpiresAt
    ) {
      this.expireHandoff();
    } else if (
      this.state.status === 'granted' &&
      this.idleExpiresAt !== undefined &&
      current >= this.idleExpiresAt
    ) {
      this.expireActiveGrant();
    }
  }

  private expirePendingChallenge(): void {
    const pending = this.pendingChallenge;
    const expectedEpoch = this.epoch;
    const oldHandle = this.timersMgr.invalidateChallenge();
    if (!pending) {
      this.timersMgr.safeClearTimeout(oldHandle);
      return;
    }
    this.pendingChallenge = undefined;
    this.store.markChallengeExpired(pending.challengeId);
    this.timersMgr.safeClearTimeout(oldHandle);
    if (this.epoch !== expectedEpoch || this.state.status !== 'challenge') {
      return;
    }
    this.commitState({
      status: 'idle',
      epoch: expectedEpoch,
      captureEpoch: 0,
      classes: [],
    });
  }

  private expireActiveGrant(): void {
    const consent = this.activeConsent;
    if (!consent) return;
    const oldHandle = this.timersMgr.invalidateIdle();
    this.timersMgr.safeClearTimeout(oldHandle);
    void this.runRevocationBarrier(
      'idle-expired',
      consent.session,
      consent.sessionGeneration,
    );
  }

  private expireHandoff(): void {
    const active = this.activeHandoff;
    if (this.state.status !== 'handoff' || !active) return;
    const waiter = this.takeMatchingHandoffWaiter(
      active.handoffId,
      active.generation,
    );
    const oldHandle = this.timersMgr.invalidateHandoff();
    this.timersMgr.safeClearTimeout(oldHandle);
    waiter?.resolve('refused');
    void this.runRevocationBarrier(
      'handoff-timeout',
      active.session,
      active.generation,
    );
  }

  private createIdleCallback(
    expectedEpoch: number,
    expiresAt: number,
  ): () => void {
    return () => {
      if (
        this.state.status === 'granted' &&
        this.epoch === expectedEpoch &&
        this.idleExpiresAt === expiresAt &&
        this.activeConsent !== undefined
      ) {
        this.expireActiveGrant();
      }
    };
  }

  private prepareIdleTimer(
    fromMs: number,
    expectedEpoch: number,
  ):
    | { readonly ok: true; readonly token: number; readonly expiresAt: number }
    | { readonly ok: false } {
    const expiresAt = fromMs + this.idleTimeoutMs;
    const prep = this.timersMgr.scheduleIdlePrepared(
      this.idleTimeoutMs,
      this.createIdleCallback(expectedEpoch, expiresAt),
    );
    return prep.ok ? { ...prep, expiresAt } : prep;
  }

  private resetIdleTimer(fromMs: number): boolean {
    const startEpoch = this.epoch;
    const expiresAt = fromMs + this.idleTimeoutMs;
    this.idleExpiresAt = expiresAt;
    const scheduled = this.timersMgr.scheduleIdle(
      this.idleTimeoutMs,
      this.createIdleCallback(startEpoch, expiresAt),
    );
    // A timer hook called Stop: drop the timer that was armed after its cleanup.
    if (this.epoch !== startEpoch) this.timersMgr.clearIdle();
    return scheduled;
  }

  private takeMatchingHandoffWaiter(
    handoffId: string,
    generation: number,
  ): HandoffWaiter | undefined {
    const waiter = this.handoffWaiter;
    if (
      waiter &&
      waiter.handoffId === handoffId &&
      waiter.generation === generation
    ) {
      this.handoffWaiter = undefined;
      return waiter;
    }
    return undefined;
  }

  private settleAnyHandoffWaiter(outcome: DesktopHandoffOutcome): void {
    const waiter = this.handoffWaiter;
    this.handoffWaiter = undefined;
    waiter?.resolve(outcome);
  }

  private commitState(next: DesktopGrantState): void {
    this.state = this.notifier.commit(next);
  }
}
