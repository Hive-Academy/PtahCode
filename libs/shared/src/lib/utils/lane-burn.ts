import type { LaneBurn, BurnPressure } from '../types/lane-facts.types';
import type { PlanWindowKind } from '../types/plan-limit.types';

export const BURN_MIN_ELAPSED_FRACTION = 0.05;
export const BURN_HIGH_RATIO = 1.5;
export const BURN_HIGH_MIN_USED_PCT = 50;
export const BURN_ELEVATED_RATIO = 1.15;
export const BURN_ELEVATED_MIN_USED_PCT = 30;

const DEFAULT_DURATION_MINS: Partial<Record<PlanWindowKind, number>> = {
  five_hour: 300,
  weekly: 10080,
  weekly_model: 10080,
};

export interface LaneBurnWindow {
  readonly usedPct: number | null;
  readonly resetsAt: number | null;
  readonly durationMins?: number;
  readonly kind?: PlanWindowKind;
}

function burnPressure(ratio: number, usedPct: number): BurnPressure {
  if (ratio >= BURN_HIGH_RATIO && usedPct >= BURN_HIGH_MIN_USED_PCT)
    return 'high';
  if (ratio >= BURN_ELEVATED_RATIO && usedPct >= BURN_ELEVATED_MIN_USED_PCT) {
    return 'elevated';
  }
  return 'none';
}

/**
 * Burn of one window: used share divided by elapsed share of the window.
 * Undefined when usage, reset or the window length is unknown (never
 * estimated) or the reset already passed.
 */
export function deriveLaneBurn(
  window: LaneBurnWindow,
  now: number,
): LaneBurn | undefined {
  const { usedPct, resetsAt } = window;
  if (usedPct === null || resetsAt === null) return undefined;
  if (!Number.isFinite(usedPct) || !Number.isFinite(resetsAt)) return undefined;
  const mins =
    window.durationMins !== undefined && window.durationMins > 0
      ? window.durationMins
      : window.kind !== undefined
        ? DEFAULT_DURATION_MINS[window.kind]
        : undefined;
  if (mins === undefined) return undefined;
  if (resetsAt <= now) return undefined;
  const raw = 1 - (resetsAt - now) / (mins * 60_000);
  const elapsedFraction = Math.min(1, Math.max(BURN_MIN_ELAPSED_FRACTION, raw));
  const ratio = usedPct / 100 / elapsedFraction;
  return {
    usedPct,
    elapsedFraction,
    ratio,
    pressure: burnPressure(ratio, usedPct),
    ...(window.kind !== undefined ? { windowKind: window.kind } : {}),
  };
}
