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
  buildLimitPrimary,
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
  ownerLimitHitBadge,
  pickPrimaryRow,
  planLimitReasonLabel,
  sourceBadge,
  type LimitPoolVm,
  type LocalTimeOptions,
  type OwnerLimitEvidence,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
} from '@ptah-extension/shared';
import type {
  PlanLimitCardVm,
  PlanLimitPrimaryVm,
  PlanLimitUsageOnlyVm,
} from '@ptah-extension/ui';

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

/** The notice line of each active owner-level limit hit, with its expiry. */
function evidenceNotice(
  evidence: readonly OwnerLimitEvidence[] | undefined,
  now: number,
  time: LocalTimeOptions,
): string | null {
  const lines = (evidence ?? []).filter(entry => isActiveLimitEvidence(entry, now)).map(entry => {
    const scope = entry.modelScope?.trim();
    const reset = formatResetAbsolute(entry.resetsAt, now, time);
    const resetText = reset ? `resets ${reset}` : 'reset unknown';
    return `Limit hit${scope ? ` · ${scope}` : ''} · window unknown · ${resetText}`;
  });
  return lines.length > 0 ? lines.join('. ') : null;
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

/** No figure for the metric slot (§2.2); U+2014. */
const PRIMARY_NO_VALUE = '—';

/**
 * Zone 2 from its caption parts, with the separators of `buildLimitPrimary`:
 * "·" for the eye, "," for the screen reader. The placeholder glyph is
 * decorative, so only the caption is spoken for it.
 */
function primaryOf(
  value: string,
  parts: readonly string[],
  muted: boolean,
): PlanLimitPrimaryVm {
  const caption = parts.join(' · ');
  const spoken = parts.join(', ');
  return {
    value,
    caption,
    muted,
    title: caption,
    ariaText: value === PRIMARY_NO_VALUE ? spoken : `${value} ${spoken}`,
  };
}

/**
 * The limit metric for the dense card: `buildLimitPrimary` names the pool in
 * its caption when the card shows more than one, and the dense card prints
 * the pool heading directly below the metric, so that one trailing segment is
 * dropped here (§2.2). The shared helper takes no density, and widening it
 * for one caller would push a layout decision into `scope:shared`.
 */
function densePrimary(pools: readonly LimitPoolVm[]): PlanLimitPrimaryVm | null {
  const primary = buildLimitPrimary(pools);
  if (primary === null || pools.length < 2) return primary;
  const row = pickPrimaryRow(pools);
  const pool = row === null ? undefined : pools.find(entry => entry.rows.includes(row));
  const poolName = pool?.shortLabel ?? pool?.heading ?? null;
  if (poolName === null) return primary;
  const captionSuffix = ` · ${poolName}`;
  if (!primary.caption.endsWith(captionSuffix)) return primary;
  const caption = primary.caption.slice(0, -captionSuffix.length);
  const spokenSuffix = `, ${poolName}`;
  return {
    ...primary,
    caption,
    title: caption,
    ariaText: primary.ariaText.endsWith(spokenSuffix)
      ? primary.ariaText.slice(0, -spokenSuffix.length)
      : primary.ariaText,
  };
}

/**
 * Zone 2 of a usage-only dense card (§2.2 case table): the lane cost the
 * caller already formatted, the token count when no cost is known, and the
 * placeholder when neither is. An unknown cost is never shown as `$0`.
 */
function usagePrimary(usage: ProviderLimitCardUsage | null | undefined): PlanLimitPrimaryVm {
  if (usage?.costValue) return primaryOf(usage.costValue, ['Cost'], false);
  if (usage?.tokensValue) return primaryOf(usage.tokensValue, ['Tokens'], false);
  return primaryOf(PRIMARY_NO_VALUE, ['No usage recorded'], true);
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
  // A usage-only card keeps its body but still shows an active hit (pools is empty).
  const hitNotice = evidenceNotice(input.evidence, now, time);
  const hit = ownerLimitHitBadge(input.evidence, { providerId, pools, now, time });
  const notice = [hitNotice, input.notice || reasonNotice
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
    status: hit && headline?.id !== 'at-limit' ? hit : headline,
    primary: usageOnly ? usagePrimary(input.usage) : densePrimary(pools),
    sourceBadge: source ? sourceBadge(source) : null,
    pools,
    usageOnly,
    notice,
    updatedText: formatUpdatedAgo(observedAt, now),
    updatedTitle: formatInstantTitle(observedAt ?? undefined, time),
    details: [],
    action: null,
  };
}
