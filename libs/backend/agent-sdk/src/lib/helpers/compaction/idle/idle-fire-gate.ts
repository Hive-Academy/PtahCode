import {
  CompactionState,
  type CompactionState as CoordinatorState,
} from '../compaction-state.types';
import {
  IDLE_FIRE_LATENESS_MS,
  IDLE_POST_BOUNDARY_GROWTH_TOKENS,
  type IdleAttempt,
  type IdleSessionState,
  type IdleSkipReason,
} from './idle-compaction.types';

export interface FireGateLookups {
  readonly now: number;
  readonly settings: {
    readonly idleCompactionEnabled: boolean;
    readonly autoCompactEnabled: boolean;
    readonly minTokens: number;
    readonly effectiveSdkWindow: number | null;
  };
  readonly isBotSession?: boolean;
  coordinatorState(sessionId: string): CoordinatorState | undefined;
  coordinatorClaim(sessionId: string): unknown;
  turnPhase(sessionId: string): string | undefined;
}

/**
 * Turn phases in which the idle `/compact` may be sent. `awaiting-background`
 * counts: the parent turn has ended and the input is open while a background
 * subagent runs, and that subagent can outlive the parent's prompt cache.
 */
export function isIdleFirePhase(phase: string | undefined): boolean {
  return phase === 'idle' || phase === 'awaiting-background';
}

/** Caller handles lookup failures and maps them to lookup-failed. */
export function evaluateFireGate(
  state: IdleSessionState,
  attempt: Extract<IdleAttempt, { readonly kind: 'pending' }>,
  lookups: FireGateLookups,
): IdleSkipReason | null {
  if (lookups.isBotSession) return 'not-actable';
  if (!lookups.settings.idleCompactionEnabled) return 'disabled';
  if (!lookups.settings.autoCompactEnabled) return 'auto-compact-off';
  if (state.lastTurn?.request?.ttl !== '1h') return 'not-1h';
  if (
    lookups.now - attempt.fireAt > IDLE_FIRE_LATENESS_MS ||
    lookups.now >= attempt.expiresAt
  )
    return 'lapsed';
  if (state.reading?.turnId !== attempt.turnId) return 'no-reading';
  if (
    lookups.settings.effectiveSdkWindow !== null &&
    lookups.settings.minTokens >= lookups.settings.effectiveSdkWindow
  )
    return 'min-at-sdk-window';
  if (state.reading.totalTokens < lookups.settings.minTokens)
    return 'below-min-tokens';
  const postBoundaryBaseline = state.postBoundaryBaseline;
  if (state.compactBoundaryObserved && postBoundaryBaseline == null)
    return 'post-boundary-baseline-unknown';
  if (
    lookups.settings.effectiveSdkWindow !== null &&
    state.reading.totalTokens >= lookups.settings.effectiveSdkWindow
  )
    return 'at-sdk-window';
  if (state.compactBoundaryObserved && postBoundaryBaseline != null) {
    if (
      state.reading.totalTokens <
      postBoundaryBaseline + IDLE_POST_BOUNDARY_GROWTH_TOKENS
    )
      return 'below-post-boundary-growth';
  }
  if (state.activitySinceTurnEnd) return 'activity-since-arm';
  if (state.prefixChangedSinceTurnEnd) return 'prompt-prefix-changed';
  const coordinator = lookups.coordinatorState(state.sessionId);
  if (
    coordinator === CompactionState.TRIGGERED ||
    coordinator === CompactionState.COMPACTING ||
    coordinator === CompactionState.COOLDOWN ||
    coordinator === CompactionState.BACKOFF ||
    lookups.coordinatorClaim(state.sessionId) != null ||
    state.compactionOpen
  )
    return 'compaction-state';
  if (state.rateLimit === 'allowed_warning' || state.rateLimit === 'rejected')
    return 'rate-limited';
  if (!isIdleFirePhase(lookups.turnPhase(state.sessionId))) return 'not-idle';
  return null;
}
