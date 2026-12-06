/**
 * Owner-level limit hits on a plan-limit card header (TASK_2026_2402).
 *
 * A provider can report "limit reached" without naming the window. Such
 * evidence never appears as a row, so `limitsHeadline(pools)` cannot see it;
 * every card adapter (Analytics and the chat sidebar) promotes it to the one
 * "at limit" header badge through this helper, so both surfaces agree.
 */
import type { OwnerLimitEvidence } from '../../types/plan-limit.types';
import type { LimitBadgeVm, LimitPoolVm } from './limits-view';
import { formatInstantTitle } from './limits-format';
import { modelPoolKeyForScope } from './model-pools';
import type { LocalTimeOptions } from './plan-limit-format';
import { isActiveLimitEvidence } from './window-state';

export interface OwnerLimitHitInput {
  readonly providerId: string;
  /** The card's pools; an active pool decides whether a scoped hit applies. */
  readonly pools: readonly LimitPoolVm[];
  readonly now: number;
  readonly time: LocalTimeOptions;
}

/** Display name of a scoped hit: the pool's short label, else the raw scope. */
function scopeLabel(
  scope: string,
  providerId: string,
  pools: readonly LimitPoolVm[],
): string {
  const key = modelPoolKeyForScope(providerId, scope);
  const pool = key === undefined ? undefined : pools.find((entry) => entry.key === key);
  const label = pool?.shortLabel ?? pool?.heading ?? scope;
  return label.charAt(0).toUpperCase() + label.slice(1);
}

/** True when the hit covers the pool in use (or the whole owner). */
function coversActivePool(
  evidence: OwnerLimitEvidence,
  providerId: string,
  activeKeys: readonly string[],
): boolean {
  const scope = evidence.modelScope?.trim();
  if (!scope) return true;
  if (activeKeys.length === 0) return false;
  const key = modelPoolKeyForScope(providerId, scope);
  return key !== undefined && activeKeys.includes(key);
}

/**
 * The "at limit" header badge for active owner-level evidence, or `null`.
 * An owner-wide hit, or one on the pool in use, reads "At limit". A hit
 * scoped to another pool (or to a model while no pool is in use) names it,
 * "Opus at limit", so the whole provider is never claimed to be blocked.
 */
export function ownerLimitHitBadge(
  evidence: readonly OwnerLimitEvidence[] | undefined,
  input: OwnerLimitHitInput,
): LimitBadgeVm | null {
  const active = (evidence ?? []).filter((entry) => isActiveLimitEvidence(entry, input.now));
  if (active.length === 0) return null;
  const activeKeys = input.pools.filter((pool) => pool.active).map((pool) => pool.key);
  const covering = active.find((entry) =>
    coversActivePool(entry, input.providerId, activeKeys),
  );
  const chosen = covering ?? active[0];
  const until = formatInstantTitle(chosen.resetsAt, input.time);
  const reset = until ? `Resets ${until}.` : 'Reset time unknown.';
  if (covering) {
    return {
      id: 'at-limit',
      text: 'At limit',
      tone: 'err',
      icon: 'octagon-alert',
      title: `Limit reached; the provider did not say which window. ${reset}`,
    };
  }
  const label = scopeLabel(chosen.modelScope?.trim() ?? '', input.providerId, input.pools);
  return {
    id: 'at-limit',
    text: `${label} at limit`,
    tone: 'err',
    icon: 'octagon-alert',
    title: `The ${label} limit was reached; the provider did not say which window. ${reset}`,
  };
}
