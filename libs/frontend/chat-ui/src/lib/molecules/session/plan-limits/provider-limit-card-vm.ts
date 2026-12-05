/**
 * Chat-sidebar adapter for the dense plan-limit card (TASK_2026_2402,
 * design-spec §5.5). Pure: one owner snapshot plus the clock gives one
 * `PlanLimitCardVm`.
 *
 * - Every pool and window comes from `buildLimitPools`, never capped or
 *   collapsed to the worst pool; the pool of the lane or session model is the
 *   active pool, and an unknown model leaves every pool inactive.
 * - The header badge is `limitsHeadline(pools)` only, so a full pool the
 *   session does not use never reads "Limit reached" for the whole provider.
 * - An owner with no usage source (Grok) is a usage-only one-liner built from
 *   the lane usage values the caller already formatted.
 */
import {
  buildLimitPools,
  dominantWindowSource,
  formatInstantTitle,
  formatResetAbsolute,
  formatUpdatedAgo,
  isActiveLimitEvidence,
  limitsHeadline,
  modelPoolKeyForModel,
  modelPoolKeyForScope,
  modelPoolKeys,
  newestObservedAt,
  planLimitReasonLabel,
  sourceBadge,
  type LimitBadgeVm,
  type LocalTimeOptions,
  type OwnerLimitEvidence,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
} from '@ptah-extension/shared';
import type { PlanLimitCardVm, PlanLimitUsageOnlyVm } from '@ptah-extension/ui';

/** Known lane usage as already formatted for the lane tiles; `''` when unknown. */
export interface ProviderLimitCardUsage {
  readonly costValue: string;
  readonly tokensValue: string;
}

export interface ProviderLimitCardVmInput {
  readonly id: string;
  readonly title: string;
  /** The owner's snapshot; `null` when no single owner is known. */
  readonly snapshot: PlanLimitOwnerSnapshot | null;
  /** Pool of the lane or session model; `null` when the model is unknown. */
  readonly activePoolKey: string | null;
  readonly now: number;
  readonly time: LocalTimeOptions;
  readonly accountId?: string;
  readonly usage?: ProviderLimitCardUsage | null;
  /** A read failure, cooldown or "Limits not tracked" line that must stay visible. */
  readonly notice?: string | null;
  /**
   * Windows that apply to the session or lane (the union for a grouped
   * lane). An unpooled provider shows only these, so a Sonnet session never
   * takes an Opus limit; a pooled provider shows every configured pool.
   * Omitted: every snapshot window.
   */
  readonly applicableWindows?: readonly PlanLimitWindow[];
  /** Owner-level limit evidence that applies, with no measured window. */
  readonly evidence?: readonly OwnerLimitEvidence[];
}

/** The windows the card shows: every pool for a pooled provider, else the applicable set. */
function cardWindows(
  providerId: string,
  snapshot: PlanLimitOwnerSnapshot,
  applicable: readonly PlanLimitWindow[] | undefined,
): readonly PlanLimitWindow[] {
  if (applicable === undefined || modelPoolKeys(providerId).length > 0) return snapshot.windows;
  return applicable;
}

/** An active owner-level limit hit: the badge and the notice line with its expiry. */
function evidenceState(
  evidence: readonly OwnerLimitEvidence[] | undefined,
  now: number,
  time: LocalTimeOptions,
): { readonly badge: LimitBadgeVm; readonly notice: string } | null {
  const active = (evidence ?? []).filter(entry => isActiveLimitEvidence(entry, now));
  if (active.length === 0) return null;
  const lines = active.map(entry => {
    const scope = entry.modelScope?.trim();
    const reset = formatResetAbsolute(entry.resetsAt, now, time);
    const resetText = reset ? `resets ${reset}` : 'reset unknown';
    return `Limit hit${scope ? ` · ${scope}` : ''} · window unknown · ${resetText}`;
  });
  const until = formatInstantTitle(active[0].resetsAt, time);
  return {
    badge: {
      id: 'at-limit',
      text: 'At limit',
      tone: 'err',
      icon: 'octagon-alert',
      title: `Limit reached; the provider did not say which window. ${until ? `Resets ${until}.` : 'Reset time unknown.'}`,
    },
    notice: lines.join('. '),
  };
}

/** The pool a model id or a persisted model scope belongs to, or `null`. */
export function activePoolKeyFor(
  providerId: string,
  model: string | null | undefined,
  scope: string | null | undefined,
): string | null {
  return modelPoolKeyForModel(providerId, model) ?? modelPoolKeyForScope(providerId, scope) ?? null;
}

/** Lanes on one owner: their shared pool, or `null` when unknown or mixed. */
export function sharedActivePoolKey(
  providerId: string,
  runs: readonly { readonly model?: string | null; readonly modelScope?: string | null }[],
): string | null {
  const keys = new Set(runs.map(run => activePoolKeyFor(providerId, run.model, run.modelScope)));
  if (keys.size !== 1) return null;
  return [...keys][0];
}

function usageSummary(usage: ProviderLimitCardUsage | null | undefined): string {
  return [
    'Usage only',
    usage?.costValue ?? '',
    usage?.tokensValue ? `${usage.tokensValue} tok` : '',
  ].filter(part => part !== '').join(' · ');
}

function usageOnlyVm(input: ProviderLimitCardVmInput): PlanLimitUsageOnlyVm | null {
  const { snapshot, usage } = input;
  const hasUsage = !!usage && (usage.costValue !== '' || usage.tokensValue !== '');
  const noSource = snapshot?.status === 'no-usage-source';
  if (!noSource && !(hasUsage && (snapshot?.windows.length ?? 0) === 0)) return null;
  const reason = (noSource && snapshot
    ? planLimitReasonLabel(snapshot.statusReason, snapshot.owner.providerId)
    : null) ?? `${input.title} does not report plan limits. Showing usage from this machine.`;
  return { reason, cells: [], summary: usageSummary(usage) };
}

export function providerLimitCardVm(input: ProviderLimitCardVmInput): PlanLimitCardVm {
  const { snapshot, now, time } = input;
  const providerId = snapshot?.owner.providerId ?? input.id;
  const windows = snapshot ? cardWindows(providerId, snapshot, input.applicableWindows) : [];
  const usageOnly = usageOnlyVm(input);
  const source = usageOnly ? null : dominantWindowSource(windows);
  const pools = usageOnly || !snapshot ? [] : buildLimitPools({
    providerId,
    windows,
    status: snapshot.status,
    now,
    time,
    activePoolKey: input.activePoolKey,
    density: 'dense',
    cardSource: source,
  });
  const observedAt = usageOnly ? null : newestObservedAt(windows);
  // A specific reason (e.g. "Sign in to the Grok CLI") must stay visible, not only on hover.
  const reasonNotice = usageOnly && snapshot?.statusReason ? usageOnly.reason : null;
  const hit = usageOnly ? null : evidenceState(input.evidence, now, time);
  const notice = [hit?.notice, input.notice || reasonNotice
    || (!usageOnly && !hit && windows.length === 0 ? 'Limits not tracked' : null)]
    .filter((line): line is string => !!line).join('. ') || null;
  const headline = limitsHeadline(pools);
  return {
    id: input.id,
    providerId,
    title: input.title,
    accountLine: null,
    accountChip: input.accountId ? `#${input.accountId}` : null,
    selected: false,
    // An owner-level hit outranks any window state: it blocks the session.
    status: hit && headline?.id !== 'at-limit' ? hit.badge : headline,
    sourceBadge: source ? sourceBadge(source) : null,
    pools,
    usageOnly,
    notice,
    updatedText: formatUpdatedAgo(observedAt, now),
    updatedTitle: formatInstantTitle(observedAt ?? undefined, time),
    details: [],
    action: null,
    wide: false,
  };
}
