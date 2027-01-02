import type {
  DesktopCaptureProof,
  DesktopGateRefusalReason,
  DesktopOperation,
  DesktopOperationClass,
  SessionHandle,
} from '@ptah-extension/desktop-control-contracts';
import {
  MAX_BOUNDED_RETIRED_ENTRIES,
  boundedMapSet,
  boundedSetAdd,
  fnv1aHex,
  validateCaptureProof,
} from './desktop-grant-helpers';
import {
  RetiredHandleFilter,
  deriveFallbackLabels,
} from './desktop-grant-runtime';
import { MAX_MONITORS, isCoordinateOperation } from './operations';

export const MAX_CAPTURE_PROOFS_PER_SESSION = MAX_MONITORS;

export class DesktopGrantSessionStore {
  private readonly sessionLabels = new Map<SessionHandle, string>();
  private readonly holderLabels = new Map<SessionHandle, string>();
  private readonly sessionAgentIds = new Map<SessionHandle, string>();
  private readonly sessionGenerations = new Map<SessionHandle, number>();
  private readonly endedSessionHandles = new Set<SessionHandle>();
  private readonly retiredEvictedHandles = new RetiredHandleFilter();
  private readonly sessionCaptureEpochs = new Map<SessionHandle, number>();
  private readonly capturedMonitorsBySession = new Map<
    SessionHandle,
    Map<string, string>
  >();
  private readonly lastPointerMonitorBySession = new Map<
    SessionHandle,
    string
  >();
  private readonly staleCaptureSessions = new Set<SessionHandle>();
  private readonly usedChallengeIds = new Set<string>();
  private readonly expiredChallengeIds = new Set<string>();
  private readonly usedHandoffIds = new Set<string>();
  private readonly timedOutHandoffIds = new Set<string>();
  private readonly revokedSessionIds = new Set<SessionHandle>();
  private readonly expiredSessionIds = new Set<SessionHandle>();

  retireEndedHandle(session: SessionHandle): void {
    const evicted = boundedSetAdd(
      this.endedSessionHandles,
      session,
      MAX_BOUNDED_RETIRED_ENTRIES,
    );
    if (evicted !== undefined) {
      this.retiredEvictedHandles.add(evicted);
    }
  }

  isHandleRetired(session: SessionHandle): boolean {
    return (
      this.endedSessionHandles.has(session) ||
      this.retiredEvictedHandles.mightContain(session)
    );
  }

  matchesBoundGeneration(session: SessionHandle, generation: number): boolean {
    if (this.isHandleRetired(session)) {
      return false;
    }
    return this.sessionGenerations.get(session) === generation;
  }

  getSessionGeneration(session: SessionHandle): number | undefined {
    return this.isHandleRetired(session)
      ? undefined
      : this.sessionGenerations.get(session);
  }

  canUseHandleForGeneration(
    session: SessionHandle,
    generation: number,
  ): boolean {
    if (this.isHandleRetired(session)) {
      return false;
    }
    const prevGen = this.sessionGenerations.get(session);
    return prevGen === undefined || generation > prevGen;
  }

  matchesSessionGeneration(
    session: SessionHandle,
    expectedGeneration: number,
    providedGeneration?: number,
  ): boolean {
    if (this.isHandleRetired(session)) {
      return false;
    }
    const bound = this.sessionGenerations.get(session);
    if (bound === undefined || bound !== expectedGeneration) {
      return false;
    }
    if (
      providedGeneration !== undefined &&
      (!Number.isSafeInteger(providedGeneration) ||
        providedGeneration !== expectedGeneration)
    ) {
      return false;
    }
    return true;
  }

  bindSessionGeneration(
    session: SessionHandle,
    generation: number,
    protectedSession?: SessionHandle,
  ): void {
    const evicted = boundedMapSet(
      this.sessionGenerations,
      session,
      generation,
      MAX_BOUNDED_RETIRED_ENTRIES,
      protectedSession,
    );
    if (evicted !== undefined) {
      this.retiredEvictedHandles.add(evicted);
      this.sessionLabels.delete(evicted);
      this.holderLabels.delete(evicted);
      this.sessionAgentIds.delete(evicted);
      this.sessionCaptureEpochs.delete(evicted);
      this.clearCaptureState(evicted);
      this.revokedSessionIds.delete(evicted);
      this.expiredSessionIds.delete(evicted);
    }
  }

  assignHostLabels(
    session: SessionHandle,
    hex1: string,
    hex2: string,
    protectedSession?: SessionHandle,
  ): {
    readonly sessionLabel: string;
    readonly holderLabel: string;
    readonly agentId: string;
  } {
    let sessionLabel = this.sessionLabels.get(session);
    let holderLabel = this.holderLabels.get(session);
    if (!sessionLabel || !holderLabel) {
      sessionLabel = `sess-${hex1}`;
      holderLabel = `holder-${hex1}`;
      boundedMapSet(
        this.sessionLabels,
        session,
        sessionLabel,
        MAX_BOUNDED_RETIRED_ENTRIES,
        protectedSession,
      );
      boundedMapSet(
        this.holderLabels,
        session,
        holderLabel,
        MAX_BOUNDED_RETIRED_ENTRIES,
        protectedSession,
      );
    }

    let agentId = this.sessionAgentIds.get(session);
    if (!agentId) {
      agentId = `agent-${hex2}`;
      boundedMapSet(
        this.sessionAgentIds,
        session,
        agentId,
        MAX_BOUNDED_RETIRED_ENTRIES,
        protectedSession,
      );
    }

    return { sessionLabel, holderLabel, agentId };
  }

  generateShortHex(idGenerator: () => string): string | undefined {
    try {
      const raw = idGenerator();
      return typeof raw === 'string' && raw.trim().length > 0
        ? this.formatShortHex(raw)
        : undefined;
    } catch {
      // degradation-audit: optional-capability - an ID generator that throws
      // gives no hex label; the challenge is then refused.
      return undefined;
    }
  }

  getEffectiveLabels(session: unknown): {
    readonly sessionLabel: string;
    readonly agentId: string;
  } {
    if (typeof session === 'string' && session.trim().length > 0) {
      const typed = session as SessionHandle;
      const fallback = deriveFallbackLabels(session);
      return {
        sessionLabel: this.sessionLabels.get(typed) ?? fallback.sessionLabel,
        agentId: this.sessionAgentIds.get(typed) ?? fallback.agentId,
      };
    }
    return deriveFallbackLabels('');
  }

  markChallengeUsed(challengeId: string): void {
    boundedSetAdd(this.usedChallengeIds, challengeId);
  }

  isChallengeUsed(challengeId: string): boolean {
    return this.usedChallengeIds.has(challengeId);
  }

  markChallengeExpired(challengeId: string): void {
    boundedSetAdd(this.expiredChallengeIds, challengeId);
  }

  isChallengeExpired(challengeId: string): boolean {
    return this.expiredChallengeIds.has(challengeId);
  }

  markHandoffUsed(handoffId: string): void {
    boundedSetAdd(this.usedHandoffIds, handoffId);
  }

  isHandoffUsed(handoffId: string): boolean {
    return this.usedHandoffIds.has(handoffId);
  }

  markHandoffTimedOut(handoffId: string): void {
    boundedSetAdd(this.timedOutHandoffIds, handoffId);
  }

  isHandoffTimedOut(handoffId: string): boolean {
    return this.timedOutHandoffIds.has(handoffId);
  }

  markSessionTombstone(session: SessionHandle, expired: boolean): void {
    if (expired) {
      boundedSetAdd(this.expiredSessionIds, session);
      this.revokedSessionIds.delete(session);
    } else {
      boundedSetAdd(this.revokedSessionIds, session);
      this.expiredSessionIds.delete(session);
    }
    this.clearCaptureState(session);
  }

  clearSessionTombstones(session: SessionHandle): void {
    this.revokedSessionIds.delete(session);
    this.expiredSessionIds.delete(session);
    this.clearCaptureState(session);
  }

  isSessionRevoked(session: SessionHandle): boolean {
    return this.revokedSessionIds.has(session);
  }

  isSessionExpired(session: SessionHandle): boolean {
    return this.expiredSessionIds.has(session);
  }

  getCaptureEpoch(session: SessionHandle): number {
    return this.sessionCaptureEpochs.get(session) ?? 0;
  }

  bumpCaptureEpoch(
    session: SessionHandle,
    protectedSession?: SessionHandle,
  ): number {
    const next = this.getCaptureEpoch(session) + 1;
    boundedMapSet(
      this.sessionCaptureEpochs,
      session,
      next,
      MAX_BOUNDED_RETIRED_ENTRIES,
      protectedSession,
    );
    boundedSetAdd(this.staleCaptureSessions, session);
    this.capturedMonitorsBySession.delete(session);
    this.lastPointerMonitorBySession.delete(session);
    return next;
  }

  recordValidatedCapture(
    session: SessionHandle,
    rawProof: DesktopCaptureProof,
    captureId: string,
    protectedSession?: SessionHandle,
  ): string | undefined {
    const proof = validateCaptureProof(rawProof);
    if (!proof) {
      return undefined;
    }
    let map = this.capturedMonitorsBySession.get(session);
    if (!map) {
      map = new Map<string, string>();
      boundedMapSet(
        this.capturedMonitorsBySession,
        session,
        map,
        MAX_BOUNDED_RETIRED_ENTRIES,
        protectedSession,
      );
    }
    boundedMapSet(
      map,
      proof.monitorId,
      captureId,
      MAX_CAPTURE_PROOFS_PER_SESSION,
    );
    return captureId;
  }

  confirmPointerTarget(
    session: SessionHandle,
    monitorId: string,
    protectedSession?: SessionHandle,
  ): void {
    if (this.staleCaptureSessions.has(session)) {
      const captured = this.capturedMonitorsBySession.get(session);
      if (!captured || !captured.has(monitorId)) {
        return;
      }
    }
    boundedMapSet(
      this.lastPointerMonitorBySession,
      session,
      monitorId,
      MAX_BOUNDED_RETIRED_ENTRIES,
      protectedSession,
    );
  }

  checkStaleCapture(
    session: SessionHandle,
    operationClass: DesktopOperationClass,
    operation?: DesktopOperation,
    targetMonitorIds?: readonly string[],
  ): DesktopGateRefusalReason | undefined {
    if (!this.staleCaptureSessions.has(session)) {
      return undefined;
    }
    const requiresFreshCapture =
      operation === undefined
        ? operationClass === 'input'
        : isCoordinateOperation(operation);
    if (!requiresFreshCapture) {
      return undefined;
    }
    const capturedMonitors = this.capturedMonitorsBySession.get(session);
    if (!capturedMonitors || capturedMonitors.size === 0) {
      return 'stale-capture';
    }
    if (operation === 'click' || operation === 'scroll') {
      const lastMonitor = this.lastPointerMonitorBySession.get(session);
      if (lastMonitor === undefined || !capturedMonitors.has(lastMonitor)) {
        return 'stale-capture';
      }
      return undefined;
    }
    if (targetMonitorIds !== undefined) {
      if (targetMonitorIds.length === 0) {
        return 'stale-capture';
      }
      for (const monitorId of targetMonitorIds) {
        if (!capturedMonitors.has(monitorId)) {
          return 'stale-capture';
        }
      }
      return undefined;
    }
    return undefined;
  }

  formatShortHex(rawUuid: string): string {
    const hex = rawUuid.replace(/[^a-fA-F0-9]/g, '').toLowerCase();
    return hex.length >= 12
      ? hex.slice(0, 12)
      : `${fnv1aHex(rawUuid)}${fnv1aHex(`${rawUuid}:x`).slice(0, 4)}`;
  }

  private clearCaptureState(session: SessionHandle): void {
    this.staleCaptureSessions.delete(session);
    this.capturedMonitorsBySession.delete(session);
    this.lastPointerMonitorBySession.delete(session);
  }
}
