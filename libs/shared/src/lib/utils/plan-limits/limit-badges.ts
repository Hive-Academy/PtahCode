/**
 * Plan-limit badge catalogue (TASK_2026_2402, design-spec §6): every badge
 * is an icon plus a word, with a full-sentence title for tooltip and
 * accessible description.
 */
import type { PlanLimitSource } from '../../types/plan-limit.types';
import { NEAR_LIMIT_PERCENT } from './evidence-precedence';

export type LimitBadgeId =
  | 'at-limit'
  | 'near-limit'
  | 'healthy'
  | 'stale'
  | 'reset-passed'
  | 'usage-unknown'
  | 'selected'
  | 'in-use'
  | 'official'
  | 'unofficial'
  | 'estimated'
  | 'live'
  | 'from-error'
  | 'usage-only'
  | 'disabled';

export type LimitBadgeIcon =
  | 'octagon-alert'
  | 'triangle-alert'
  | 'circle-check'
  | 'clock'
  | 'shield-check'
  | 'shield-question'
  | 'sigma'
  | 'radio'
  | 'info'
  | null;

export interface LimitBadgeVm {
  readonly id: LimitBadgeId;
  readonly text: string;
  readonly tone: 'neutral' | 'accent' | 'info' | 'ok' | 'warn' | 'err';
  readonly icon: LimitBadgeIcon;
  /** Tooltip and accessible description, a full sentence. */
  readonly title: string;
}

export const SOURCE_BADGES: Readonly<Record<PlanLimitSource, LimitBadgeVm>> = {
  'provider-api': {
    id: 'official',
    text: 'Official',
    tone: 'ok',
    icon: 'shield-check',
    title: "Reported by the provider's documented API.",
  },
  'provider-unofficial': {
    id: 'unofficial',
    text: 'Unofficial',
    tone: 'neutral',
    icon: 'shield-question',
    title: 'Read from an undocumented provider source; may change.',
  },
  estimated: {
    id: 'estimated',
    text: 'Estimated',
    tone: 'neutral',
    icon: 'sigma',
    title: 'Calculated locally from observed usage.',
  },
  'stream-event': {
    id: 'live',
    text: 'Live',
    tone: 'neutral',
    icon: 'radio',
    title: 'Observed on a live response.',
  },
  'error-derived': {
    id: 'from-error',
    text: 'From error',
    tone: 'neutral',
    icon: 'info',
    title: 'Parsed from a limit error message.',
  },
};

export const SELECTED_BADGE: LimitBadgeVm = {
  id: 'selected',
  text: 'Selected',
  tone: 'accent',
  icon: null,
  title: 'Selected for chat.',
};

export const IN_USE_BADGE: LimitBadgeVm = {
  id: 'in-use',
  text: 'In use',
  tone: 'accent',
  icon: null,
  title: 'The model in this session draws from this pool.',
};

export const USAGE_ONLY_BADGE: LimitBadgeVm = {
  id: 'usage-only',
  text: 'Usage only',
  tone: 'neutral',
  icon: 'info',
  title: 'This provider reports no plan limits; usage is local.',
};

export const NO_READING_BADGE: LimitBadgeVm = {
  id: 'usage-unknown',
  text: 'No reading',
  tone: 'neutral',
  icon: 'info',
  title: 'The provider did not report usage for this window.',
};

export const RESET_PASSED_BADGE: LimitBadgeVm = {
  id: 'reset-passed',
  text: 'Reset passed',
  tone: 'neutral',
  icon: 'clock',
  title:
    'The window reset after the last reading; usage is unknown until the next update.',
};

/** The badge for a plan-limit source. */
export function sourceBadge(source: PlanLimitSource): LimitBadgeVm {
  return SOURCE_BADGES[source];
}

/**
 * `estimated` keeps the short badge word unchanged (an estimate still means
 * "stop now"), but names the uncertainty in `title` — the badge's accessible
 * name and tooltip — so a full estimate never reads as a confirmed hit
 * (PtahCode review: a full estimate reported as a confirmed quota hit).
 */
export function atLimitBadge(
  relative: string | null,
  absolute: string | null,
  estimated = false,
): LimitBadgeVm {
  const when =
    relative === null
      ? 'Reset time unknown.'
      : `${relative}${absolute ? ` at ${absolute}` : ''}.`;
  return {
    id: 'at-limit',
    text: 'At limit',
    tone: 'err',
    icon: 'octagon-alert',
    title: `Limit reached${estimated ? ' (estimated)' : ''}. ${when}`,
  };
}

export function nearLimitBadge(percent: number): LimitBadgeVm {
  return {
    id: 'near-limit',
    text: 'Near limit',
    tone: 'warn',
    icon: 'triangle-alert',
    title: `${Math.round(percent)}% used; at or above ${NEAR_LIMIT_PERCENT}%.`,
  };
}

export function staleBadge(updatedTitle: string | null): LimitBadgeVm {
  return {
    id: 'stale',
    text: 'Stale',
    tone: 'neutral',
    icon: 'clock',
    title: `Last reading ${updatedTitle ?? 'time unknown'}; older than 15 minutes.`,
  };
}

/**
 * A current, non-stale reading below the near-limit threshold (design-spec
 * §1 "New, flagged"). Status is never color alone, so a healthy ring or row
 * needs its own icon+word, the same as `nearLimitBadge`/`atLimitBadge`.
 */
export function healthyBadge(): LimitBadgeVm {
  return {
    id: 'healthy',
    text: 'OK',
    tone: 'ok',
    icon: 'circle-check',
    title: 'Usage is below the near-limit threshold.',
  };
}
