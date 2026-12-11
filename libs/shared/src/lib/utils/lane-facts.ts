import type {
  LaneBillingMode,
  LaneFacts,
  LaneFactsWindow,
} from '../types/lane-facts.types';
import type { PlanWindowKind } from '../types/plan-limit.types';
import { deriveLaneBurn } from './lane-burn';
import { deriveLaneHealth, type LaneHealthOutcome } from './lane-health';
import type { LaneLimitState } from './plan-limits';

export interface BuildLaneFactsInput {
  readonly limitState: LaneLimitState;
  readonly window?: LaneFactsWindow & {
    readonly durationMins?: number;
    readonly kind?: PlanWindowKind;
  };
  readonly billing: LaneBillingMode;
  readonly outcomes: readonly LaneHealthOutcome[];
  readonly now: number;
  readonly recentSpendUsd?: number;
}

/** The one place burn and health are derived for a lane. */
export function buildLaneFacts(input: BuildLaneFactsInput): LaneFacts {
  const { window } = input;
  const burn = window
    ? deriveLaneBurn(
        {
          usedPct: window.usedPct,
          resetsAt: window.resetsAt,
          ...(window.durationMins !== undefined
            ? { durationMins: window.durationMins }
            : {}),
          ...(window.kind !== undefined ? { kind: window.kind } : {}),
        },
        input.now,
      )
    : undefined;
  return {
    limitState: input.limitState,
    billing: input.billing,
    health: deriveLaneHealth({ outcomes: input.outcomes, now: input.now }),
    ...(burn ? { burn } : {}),
    ...(window
      ? {
          window: {
            name: window.name,
            usedPct: window.usedPct,
            resetsAt: window.resetsAt,
          },
        }
      : {}),
    ...(input.recentSpendUsd !== undefined
      ? { recentSpendUsd: input.recentSpendUsd }
      : {}),
  };
}

function formatRemaining(ms: number): string {
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 60) return `${mins}m`;
  const hours = Math.round(mins / 60);
  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/**
 * Compact one-line text, e.g.
 * `weekly 82% resets 3h burn high | api-key | health unhealthy(crash x3)`.
 * Default segments (healthy, no burn, unknown billing) are omitted.
 */
export function formatLaneFactsCompact(facts: LaneFacts, now?: number): string {
  const segments: string[] = [];
  const w = facts.window;
  if (w) {
    const parts = [w.name];
    if (w.usedPct !== null) parts.push(`${Math.round(w.usedPct)}%`);
    if (w.resetsAt !== null && now !== undefined && w.resetsAt > now) {
      parts.push(`resets ${formatRemaining(w.resetsAt - now)}`);
    }
    if (facts.burn && facts.burn.pressure !== 'none') {
      parts.push(`burn ${facts.burn.pressure}`);
    }
    segments.push(parts.join(' '));
  } else if (facts.burn && facts.burn.pressure !== 'none') {
    segments.push(`burn ${facts.burn.pressure}`);
  }
  if (facts.billing !== 'unknown') segments.push(facts.billing);
  if (facts.health.state === 'unhealthy') {
    const cause = facts.health.cause ?? 'failures';
    segments.push(`health unhealthy(${cause} x${facts.health.failures})`);
  }
  return segments.join(' | ');
}
