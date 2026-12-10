/**
 * Lane facts (TASK_2026_2430, issue #1734): one pure fact object per lane that
 * ranking, hard constraints, the decision payload, the brief and the lane list
 * all read, so they cannot disagree about a lane's billing, burn and health.
 */
import type { LaneLimitState } from '../utils/plan-limits';
import type { PlanWindowKind } from './plan-limit.types';

/** How a lane is paid for. `unknown` when no quota evidence exists. */
export type LaneBillingMode = 'subscription' | 'api-key' | 'unknown';

export type LaneHealthState = 'healthy' | 'unhealthy';
export type LaneHealthCause = 'crash' | 'auth' | 'fast-failure';
/** How fast a subscription window is being consumed against elapsed time. */
export type BurnPressure = 'none' | 'elevated' | 'high';

export interface LaneHealth {
  readonly state: LaneHealthState;
  readonly cause?: LaneHealthCause;
  /** Consecutive counted failures in the lookback window. */
  readonly failures: number;
  /** Unix ms of the first failure of the streak. */
  readonly since?: number;
  /** Unix ms the lane is excluded until (cooldown end). */
  readonly until?: number;
}

export interface LaneBurn {
  readonly usedPct: number;
  readonly elapsedFraction: number;
  readonly ratio: number;
  readonly pressure: BurnPressure;
  readonly windowKind?: PlanWindowKind;
}

export interface LaneFactsWindow {
  readonly name: string;
  readonly usedPct: number | null;
  readonly resetsAt: number | null;
}

export interface LaneFacts {
  readonly limitState: LaneLimitState;
  readonly billing: LaneBillingMode;
  readonly health: LaneHealth;
  readonly burn?: LaneBurn;
  readonly window?: LaneFactsWindow;
  readonly recentSpendUsd?: number;
}
