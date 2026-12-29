import { planConnectionDisplayName } from '@ptah-extension/shared';
/**
 * Analytics adapter for the plan-limit card (TASK_2026_2402, design-spec §9).
 *
 * Maps one plan owner to the shared `PlanLimitCardVm`: identity and account
 * line, every pool and window from `buildLimitPools` (never capped, keyed by
 * scope and key), one headline badge, the card source and age, a notice,
 * the Details list and the action. Owners without plan windows become a
 * usage-only card or a compact one-line card; an API-key owner's usage-only
 * card shows the spend Ptah recorded for it (`apiKeyUsage`).
 */
import {
  activeWindowExhaustion,
  buildLimitPools,
  buildLimitPrimary,
  dominantWindowSource,
  formatElapsed,
  formatInstantTitle,
  formatRelative,
  formatResetAbsolute,
  formatResetRelative,
  formatUpdatedAgo,
  FRESHNESS_MS,
  isActiveLimitEvidence,
  isDisabledWindow,
  limitRowId,
  limitRowLabel,
  limitsHeadline,
  MISSING_API_KEY_LABEL,
  NEAR_LIMIT_PERCENT,
  newestObservedAt,
  normalizeModelPoolWindow,
  ownerKeySuffix,
  ownerLimitHitBadge,
  planLimitReasonLabel,
  sourceBadge,
  type ApiLaneSpend,
  type LaneModelRate,
  type LimitBadgeVm,
  type LocalTimeOptions,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
} from '@ptah-extension/shared';
import {
  API_SPEND_UNAVAILABLE,
  formatSpendUsd,
  readApiSpend,
  type ApiSpendPeriodRow,
} from '@ptah-extension/core';
import type {
  PlanLimitCardVm,
  PlanLimitPrimaryVm,
  PlanLimitSpendRow,
  PlanLimitUsageCell,
  PlanLimitUsageOnlyVm,
  PtahDescriptionItem,
} from '@ptah-extension/ui';
import { buildPlanTile } from '../provider-account-card/plan-tile-view.model';
import {
  accountId,
  apiAccountTile,
  apiConnection,
} from '../provider-account-card/provider-account-grouping.model';
import type {
  PlanTileActionView,
  PlanTileView,
} from '../provider-account-card/plan-tile.types';
import { windowFacts } from '../provider-account-card/plan-window.model';
import {
  evidenceNotice,
  isUnreadClaudeOwner,
  tileTitleLines,
  USAGE_SOURCE_LABELS,
} from '../provider-account-card/plan-owner.model';

/** Card order key after the selected card: most constrained first, usage-only last. */
export type ProviderLimitCardRank = 0 | 1 | 2 | 3 | 4 | 5;

export interface ProviderLimitCard {
  readonly vm: PlanLimitCardVm;
  readonly rank: ProviderLimitCardRank;
  /** Sort and accessible label ("Claude account · a6b0"). */
  readonly label: string;
}

/** One-line card for an owner with no reading and no usage. */
export interface ProviderLimitCompactVm {
  readonly key: string;
  readonly providerId: string;
  readonly label: string;
  readonly reason: string;
  readonly action: PlanTileActionView | null;
}

export interface ProviderLimitCardContext {
  readonly selected: boolean;
  readonly now: number;
  readonly time: LocalTimeOptions;
  /** Pool of the selected chat model, when the selected provider has pools. */
  readonly activePoolKey?: string | null;
}

const RANK_BY_BADGE: Readonly<
  Partial<Record<LimitBadgeVm['id'], ProviderLimitCardRank>>
> = {
  'at-limit': 0,
  'near-limit': 1,
  stale: 3,
};

/**
 * "Gemini Models · Weekly": the pool once, then the row label with the group
 * prefix the provider already put in it removed (never "Gemini Models ·
 * Gemini Models · Weekly").
 */
function windowTerm(window: PlanLimitWindow): string {
  const group = window.group?.trim();
  const label = limitRowLabel(window);
  return group ? `${group} · ${label}` : label;
}

/** One reset value in the card's own format: "in 2d 19h · Tue 15:28". */
function resetValue(
  resetsAt: number,
  now: number,
  time: LocalTimeOptions,
): string {
  const relative =
    formatResetRelative(resetsAt, now)?.replace(/^Resets /, '') ?? null;
  const absolute = formatResetAbsolute(resetsAt, now, time);
  return (
    [relative, absolute].filter((part): part is string => !!part).join(' · ') ||
    'Unknown'
  );
}

function titleParts(owner: PlanLimitOwnerSnapshot): {
  titleText: string;
  accountLine: string | null;
} {
  const { name, qualifier } = tileTitleLines(owner.owner.label);
  const parts = [
    qualifier,
    ownerKeySuffix(owner.owner.key),
    owner.account?.planType ?? null,
  ].filter((part): part is string => !!part);
  return {
    titleText: planConnectionDisplayName(owner.owner) ?? name,
    accountLine: parts.length ? parts.join(' · ') : null,
  };
}

function exhaustionReset(
  window: PlanLimitWindow,
  owner: PlanLimitOwnerSnapshot,
  now: number,
): number | undefined {
  return activeWindowExhaustion(window, now, {
    now,
    nearLimitPercent: NEAR_LIMIT_PERCENT,
    freshnessMs: FRESHNESS_MS,
    status: owner.status,
  })?.resetsAt;
}

function detailItems(
  owner: PlanLimitOwnerSnapshot,
  tile: PlanTileView,
  now: number,
  time: LocalTimeOptions,
): PtahDescriptionItem[] {
  const items: PtahDescriptionItem[] = [
    { key: 'account', term: 'Account', value: tile.label },
    {
      key: 'source',
      term: 'Source',
      value:
        owner.source === undefined
          ? 'Unknown'
          : USAGE_SOURCE_LABELS[owner.source],
    },
    {
      key: 'observed',
      term: 'Observed',
      value:
        owner.readAt === undefined
          ? 'Unknown'
          : (formatInstantTitle(owner.readAt, time) ?? 'Unknown'),
    },
  ];
  if (owner.account?.planType) {
    items.push({ key: 'plan', term: 'Plan', value: owner.account.planType });
  }
  for (const raw of owner.windows) {
    // Pool scope comes from the group, so two pools never share a key.
    const window = normalizeModelPoolWindow(owner.owner.providerId, raw);
    const prefix = `window:${limitRowId(window)}`;
    // The same disabled classification as the row: no usage, state or reset
    // facts are derived from a window that does not apply right now.
    if (isDisabledWindow(raw)) {
      items.push(
        { key: prefix, term: windowTerm(window), value: 'Disabled' },
        {
          key: `${prefix}:state`,
          term: `${windowTerm(window)} status`,
          value: 'disabled: does not apply right now',
        },
      );
      continue;
    }
    const facts = windowFacts(raw, owner, now, time);
    items.push({
      key: prefix,
      term: windowTerm(window),
      value: facts.valueText,
    });
    items.push({
      key: `${prefix}:state`,
      term: `${windowTerm(window)} status`,
      value: facts.state,
    });
    if (window.modelScope)
      items.push({
        key: `${prefix}:scope`,
        term: 'Model scope',
        value: window.modelScope,
      });
    items.push({
      key: `${prefix}:sources`,
      term: 'Reading sources',
      value: facts.sources.join(' | ') || 'Unknown',
    });
    if (facts.limitLine !== null)
      items.push({
        key: `${prefix}:limit`,
        term: 'Allowance',
        value: facts.limitLine,
      });
    // One reset row in the card's format. A reset that passed after the last
    // reading keeps its explanation as a note; its "next reset" is the row.
    if (facts.state === 'reset-usage-unknown' && facts.resetLines.length > 0)
      items.push({
        key: `${prefix}:reset-info:0`,
        term: 'Note',
        value: facts.resetLines[0],
      });
    const reset = exhaustionReset(window, owner, now) ?? window.resetsAt;
    if (reset !== undefined)
      items.push({
        key: `${prefix}:reset`,
        term: 'Resets',
        value: resetValue(reset, now, time),
      });
    for (const [index, note] of [facts.estimateNote, facts.note].entries()) {
      if (note !== null)
        items.push({
          key: `${prefix}:note:${index}`,
          term: 'Note',
          value: note,
        });
    }
  }
  for (const item of tile.accounting) {
    items.push({
      key: `accounting:${item.key}`,
      term: item.label,
      value: [item.valueText, ...item.provenance].join(' | '),
    });
  }
  for (const [index, model] of tile.modelUsage.entries()) {
    items.push({
      key: `model:${index}`,
      term: model.model,
      value: `${model.requests} requests`,
    });
  }
  for (const [index, evidence] of owner.ownerEvidence.entries()) {
    const notice = evidenceNotice(evidence, now, time, index);
    items.push({
      key: `evidence:${notice.key}`,
      term: 'Owner evidence',
      value: notice.title,
    });
  }
  if (tile.cooldown)
    items.push({ key: 'cooldown', term: 'Retry delay', value: tile.cooldown });
  if (tile.statusNotice)
    items.push({
      key: 'notice',
      term: 'Account notice',
      value: tile.statusNotice,
    });
  items.push({ key: 'status', term: 'Account status', value: owner.status });
  return items;
}

/**
 * A card with no windows and no other notice must still say why its body is
 * empty: the typed read failure ("Usage read did not respond in time") or a
 * neutral "not read yet" line.
 */
function emptyCardNotice(owner: PlanLimitOwnerSnapshot): string {
  return (
    planLimitReasonLabel(owner.statusReason, owner.owner.providerId) ??
    planLimitReasonLabel(owner.unavailableReason, owner.owner.providerId) ??
    'No usage reading yet'
  );
}

function cardNotice(
  owner: PlanLimitOwnerSnapshot,
  tile: PlanTileView,
  now: number,
): string | null {
  const notices: string[] = [];
  if (owner.cooldown !== undefined && owner.cooldown.until > now) {
    notices.push(
      `Retrying ${formatRelative(owner.cooldown.until, now)} - a retry delay, not a plan reset`,
    );
  }
  if (owner.status === 'stale') {
    notices.push(
      `Showing cached account data; refresh failed${owner.staleSince === undefined ? '' : ` ${formatElapsed(owner.staleSince, now)}`}.`,
    );
  } else if (tile.statusNotice) notices.push(tile.statusNotice);
  notices.push(...hitNotices(owner, now));
  return notices.length ? notices.join(' | ') : null;
}

/** One line per active owner-level limit hit ("limit reached", window unknown). */
function hitNotices(owner: PlanLimitOwnerSnapshot, now: number): string[] {
  return owner.ownerEvidence
    .filter((evidence) => isActiveLimitEvidence(evidence, now))
    .map(
      (evidence) =>
        `Limit hit${evidence.modelScope ? ` (${evidence.modelScope})` : ''} - window unknown`,
    );
}

/** Accounting-only owners (no limit windows) show their first amount. */

const COMPACT = new Intl.NumberFormat('en-US', {
  notation: 'compact',
  maximumFractionDigits: 1,
});

const API_KEY_TITLE = 'API key · pay-as-you-go';

/** No figure to show in the metric slot (design-spec §2.2); U+2014. */
const PRIMARY_NO_VALUE = '—';
const NO_USAGE_CAPTION = 'No usage recorded';
const COST_UNAVAILABLE_CAPTION = 'Cost unavailable';

/**
 * One usage-only body with the figure its card shows in Zone 2 (§2.2). The
 * promoted figure is removed from the body, so no card prints it twice.
 */
interface UsageOnlyBody {
  readonly usageOnly: PlanLimitUsageOnlyVm;
  readonly primary: PlanLimitPrimaryVm | null;
  /** What the promoted row took out of the body, for the Details popover. */
  readonly details?: readonly PtahDescriptionItem[];
}

/**
 * Zone 2 from its caption parts, with the same separators `buildLimitPrimary`
 * uses: "·" for the eye, "," for the screen reader. The placeholder glyph is
 * decorative, so only the caption is spoken for it.
 */
function primaryOf(
  value: string,
  parts: readonly string[],
  muted: boolean,
  lowerBound = false,
): PlanLimitPrimaryVm {
  const present = parts.filter((part) => part !== '');
  const caption = present.join(' · ');
  const spoken = present.join(', ');
  // The `≥` marker stays out of `value`: the metric renders the glyph
  // `aria-hidden` next to an `sr-only` "at least", so a reader that drops
  // the symbol still hears the qualifier. The spoken text says the words.
  const figure = lowerBound ? `at least ${value}` : value;
  return {
    value,
    caption,
    muted,
    title: caption,
    ariaText: value === PRIMARY_NO_VALUE ? spoken : `${figure} ${spoken}`,
    ...(lowerBound ? { lowerBound: true } : {}),
  };
}

/**
 * §2.2: the first usage cell is the card's primary metric, so it leaves the
 * body. A muted cell carries a reason ("Cost unavailable"), never a figure:
 * its text becomes the caption and the number stays the placeholder, so an
 * unknown cost is never shown as `$0`.
 */
function promoteUsageCell(usage: PlanLimitUsageOnlyVm): UsageOnlyBody {
  const [cell, ...rest] = usage.cells;
  if (cell === undefined)
    return {
      usageOnly: usage,
      primary: primaryOf(PRIMARY_NO_VALUE, [NO_USAGE_CAPTION], true),
    };
  const usageOnly: PlanLimitUsageOnlyVm = { ...usage, cells: rest };
  if (cell.muted)
    return {
      usageOnly,
      primary: primaryOf(PRIMARY_NO_VALUE, [cell.value], true),
    };
  // The cost cell's caption already names the figure ("est. API rates"); any
  // other cell (Ollama requests) needs its label to say what the number is.
  const parts =
    cell.key === 'cost'
      ? [cell.caption ?? cell.label]
      : [cell.label, cell.caption ?? ''];
  return { usageOnly, primary: primaryOf(cell.value, parts, false) };
}

function spendRow(row: ApiSpendPeriodRow): PlanLimitSpendRow {
  const { key, label, cost, lowerBound, costMuted, costTitle, period } = row;
  return {
    key,
    label,
    cost,
    lowerBound,
    costMuted,
    costTitle,
    inputTokens: COMPACT.format(period.inputTokens),
    outputTokens: COMPACT.format(period.outputTokens),
    cacheReadTokens: COMPACT.format(period.cacheReadTokens),
    cacheTokens: COMPACT.format(
      period.cacheReadTokens + period.cacheCreationTokens,
    ),
    cacheWriteTokens: COMPACT.format(period.cacheCreationTokens),
  };
}

/**
 * Usage-only body of an API-key owner from Ptah's spend record, with its Zone
 * 2 figure: the first period's cost (§2.2). The request cells are not
 * promoted — they are counts, not that cost — so they stay in the body.
 */
function apiKeyUsageOnly(
  spend: ApiLaneSpend | undefined,
  now: number,
  time: LocalTimeOptions,
  connection: ReturnType<typeof apiConnection>,
): UsageOnlyBody {
  const title = connection
    ? 'No plan limits for API keys. Showing usage only.'
    : `${API_KEY_TITLE}.`;
  const usage = readApiSpend(spend, now, time, connection !== null);
  if (usage.state === 'unavailable')
    return {
      usageOnly: {
        reason: `${title} ${API_SPEND_UNAVAILABLE}`,
        cells: [],
        summary: 'API key · usage unavailable',
      },
      primary: primaryOf(PRIMARY_NO_VALUE, [COST_UNAVAILABLE_CAPTION], true),
    };
  if (usage.state === 'no-spend') {
    const reason = `${title} No spend recorded${usage.since}.`;
    return {
      usageOnly: {
        reason: connection
          ? reason
          : `${reason} Ptah records the requests of chats that use this API key.`,
        cells: [],
        emptyState: 'no-usage',
        summary: 'API key · no spend recorded',
      },
      primary: primaryOf(PRIMARY_NO_VALUE, [NO_USAGE_CAPTION], true),
    };
  }
  const rows = usage.rows.map(spendRow);
  const costText = (row: PlanLimitSpendRow) =>
    `${row.lowerBound ? '≥ ' : ''}${row.cost}`;
  const [today, ...longerPeriods] = rows;
  return {
    usageOnly: {
      reason: connection
        ? title
        : `${title} Spend Ptah recorded for this key, not your provider balance.`,
      cells: connection
        ? usage.rows.map(({ key, label, requests }) => ({
            key,
            label,
            value: requests,
            caption: null,
            muted: false,
          }))
        : [],
      summary: `API key · Today ${costText(today)} · 30 days ${costText(rows[2])}`,
      // Today's spend is the card's primary metric (§2.2), so the body lists
      // only the longer periods. Without this the card states the same figure
      // twice, once as the headline and once as its first row.
      spendRows: longerPeriods,
      promotedSpendRow: today,
      // Today counts here even though its row moved to the metric: the metric
      // shows the same `≥` marker, so the sentence that explains it belongs
      // on the card whenever any period carries one.
      spendNote: rows.some((row) => row.lowerBound)
        ? '≥ marks a lower bound: some usage in that period could not be priced.'
        : null,
    },
    primary: primaryOf(
      today.cost,
      [today.label, 'API key spend'],
      today.costMuted,
      today.lowerBound,
    ),
    // Promoting today's cost must not drop today's token figures or the
    // sentence that explains its price with it: the body renders both only
    // for the rows it keeps, so they move to the Details popover rather than
    // disappear. The longer periods still carry their own explanation in the
    // `title` of their cost.
    details: [
      ...(today.costTitle === null
        ? []
        : [
            {
              key: 'today-cost',
              term: `${today.label} spend`,
              value: today.costTitle,
            },
          ]),
      {
        key: 'today-tokens',
        term: `${today.label} tokens`,
        value: `In ${today.inputTokens} · Out ${today.outputTokens} · Cache read ${today.cacheReadTokens} · Cache write ${today.cacheWriteTokens}`,
      },
    ],
  };
}

/** Usage-only body (§5.4) from the owner's local accounting, if any. */
function usageOnly(
  owner: PlanLimitOwnerSnapshot,
  title: string,
): PlanLimitUsageOnlyVm {
  // A signed-out CLI is a no-usage-source owner, but the card must still say how to fix it.
  const signedOut =
    owner.status === 'no-usage-source' &&
    owner.statusReason === 'cli-not-signed-in'
      ? planLimitReasonLabel(owner.statusReason, owner.owner.providerId)
      : undefined;
  const reason =
    signedOut ??
    (owner.status === 'no-usage-source'
      ? `${title} does not report plan limits.${owner.localUsage ? ' Showing local usage.' : ' Its use appears in the cost and token panels.'}`
      : (planLimitReasonLabel(
          owner.statusReason ?? owner.unavailableReason,
          owner.owner.providerId,
        ) ?? `${title} reports no plan limits for this account.`));
  const usage = owner.localUsage;
  const cells: PlanLimitUsageCell[] = [];
  if (usage?.requests !== undefined) {
    cells.push({
      key: 'requests',
      label: 'Requests',
      value: COMPACT.format(usage.requests),
      caption: usage.range ?? null,
      muted: false,
    });
  } else if (usage) {
    const cost = Number.isFinite(usage.estimatedCostUsd)
      ? formatSpendUsd(usage.estimatedCostUsd)
      : null;
    cells.push({
      key: 'cost',
      label: 'Cost',
      value: cost ?? 'Cost unavailable',
      caption: cost === null ? null : 'est. API rates',
      muted: cost === null,
    });
    if (Number.isFinite(usage.tokens))
      cells.push({
        key: 'tokens',
        label: 'Tokens',
        value: COMPACT.format(usage.tokens),
        caption: usage.range ?? null,
        muted: false,
      });
  }
  const summary = ['Usage only', ...cells.map((cell) => cell.value)].join(
    ' · ',
  );
  return { reason, cells, summary };
}

function ownerSourceBadge(
  owner: PlanLimitOwnerSnapshot,
  windows: readonly PlanLimitWindow[],
): LimitBadgeVm | null {
  const source = dominantWindowSource(windows);
  if (source !== null) return sourceBadge(source);
  if (hasLegacyApiSpend(owner)) {
    return {
      id: 'estimated',
      text: 'Recorded by Ptah',
      tone: 'neutral',
      icon: 'info',
      title:
        "Spend Ptah recorded from this API key's chats on this machine, not the provider's balance.",
    };
  }
  if (owner.localUsage) {
    return owner.localUsage.source === 'local-cli'
      ? {
          id: 'estimated',
          text: 'Local',
          tone: 'neutral',
          icon: 'info',
          title: "The CLI's own accounting on this machine.",
        }
      : {
          id: 'official',
          text: 'Provider API',
          tone: 'neutral',
          icon: 'shield-check',
          title: "The provider's account usage endpoint.",
        };
  }
  return null;
}

// Native API owners take their own path. A CLI snapshot cannot borrow spend.
function hasLegacyApiSpend(owner: PlanLimitOwnerSnapshot): boolean {
  const id = owner.owner.providerId;
  return (
    id !== 'antigravity' &&
    id !== 'antigravity-cli' &&
    owner.apiKeyUsage !== undefined
  );
}

/** True when the owner has at least one plan window to show as bars. */
export function hasLimitReading(owner: PlanLimitOwnerSnapshot): boolean {
  return !apiConnection(owner) && owner.windows.length > 0;
}

/**
 * True when a window-less owner still deserves a usage-only card. An API-key
 * owner (`apiKeyUsage` set) always does: its spend, or the reason it has
 * none, is the card body.
 */
export function isUsageOnlyOwner(owner: PlanLimitOwnerSnapshot): boolean {
  if (apiConnection(owner)) return true;
  return (
    owner.windows.length === 0 &&
    (owner.status === 'no-usage-source' ||
      owner.localUsage !== undefined ||
      hasLegacyApiSpend(owner))
  );
}

function addKeyAction(providerId: string): PlanTileActionView {
  return { kind: 'add-key', label: 'Settings', providerId };
}

const missingKeyBody: UsageOnlyBody = {
  usageOnly: {
    reason: MISSING_API_KEY_LABEL,
    summary: MISSING_API_KEY_LABEL,
    cells: [],
  },
  primary: null,
};

function apiSpendCard(
  owner: PlanLimitOwnerSnapshot,
  providerId: 'gemini-api' | 'codex-api',
  { selected, now, time }: ProviderLimitCardContext,
): ProviderLimitCard {
  const tile = apiAccountTile(owner, providerId);
  const spend = owner.apiKeyUsage;
  const missingKey = owner.unknownReason === 'missing-api-key';
  const body = missingKey
    ? missingKeyBody
    : apiKeyUsageOnly(spend, now, time, providerId);
  const retry =
    !missingKey && (!spend?.periods || spend.availability === 'unavailable');
  const inactive =
    !selected && (owner.status === 'stale' || owner.staleSince !== undefined);
  const notice =
    providerId === 'codex-api'
      ? 'Codex home total, all keys. Not split by key.'
      : null;
  const rateDetails = (spend?.modelRates ?? []).map(modelRateDetail);
  const vm: PlanLimitCardVm = {
    id: tile.key,
    providerId,
    title:
      providerId === 'codex-api'
        ? `${tile.titleName} · API key · pay-as-you-go`
        : tile.titleName,
    accountLine: inactive ? 'Not active' : null,
    accountChip: null,
    selected,
    status: null,
    primary: body.primary,
    sourceBadge: {
      id: 'estimated',
      text: 'Recorded by Ptah',
      tone: 'neutral',
      icon: 'info',
      title: 'API usage recorded by Ptah on this machine.',
    },
    pools: [],
    usageOnly: body.usageOnly,
    notice,
    updatedText: formatUpdatedAgo(spend?.asOf ?? null, now),
    updatedTitle: formatInstantTitle(spend?.asOf, time) ?? null,
    details: [
      { key: 'source', term: 'Source', value: 'Recorded by Ptah' },
      // D-52: the ledger now keeps the applied rate per model. Rows recorded
      // before it did carry no rate, so the generic line stays as their answer.
      ...(rateDetails.length > 0
        ? rateDetails
        : [
            {
              key: 'rates',
              term: 'Pricing',
              value:
                'USD, from model rates per million tokens when each turn completed.',
            },
          ]),
      ...(body.details ?? []),
    ],
    action: retry ? { kind: 'retry', label: 'Retry', providerId } : tile.action,
  };
  return { vm, rank: 5, label: tile.label };
}

/** Per-million-token USD of an integer micro-USD rate ("$15", "$0.075"). */
function formatRateUsd(microUsdPerMtok: number): string {
  const usd = microUsdPerMtok / 1_000_000;
  if (usd === 0) return '$0';
  if (usd >= 1) return `$${usd.toFixed(2).replace(/\.?0+$/, '')}`;
  return `$${Number(usd.toPrecision(3))}`;
}

/**
 * One Details line for a model's latest applied rate. Unknown buckets are
 * left out (never shown as $0), and the supplier and its catalog version
 * follow when known.
 */
function modelRateDetail({
  modelId,
  rate,
}: LaneModelRate): PtahDescriptionItem {
  const parts = [
    rate.inputMicroUsdPerMtok === null
      ? null
      : `In ${formatRateUsd(rate.inputMicroUsdPerMtok)}/M`,
    rate.outputMicroUsdPerMtok === null
      ? null
      : `Out ${formatRateUsd(rate.outputMicroUsdPerMtok)}/M`,
    rate.cacheReadMicroUsdPerMtok === null
      ? null
      : `Cache read ${formatRateUsd(rate.cacheReadMicroUsdPerMtok)}/M`,
    rate.cacheCreationMicroUsdPerMtok === null
      ? null
      : `Cache write ${formatRateUsd(rate.cacheCreationMicroUsdPerMtok)}/M`,
  ].filter((part): part is string => part !== null);
  const provenance = [
    rate.source === 'unavailable' ? null : rate.source,
    rate.version,
  ]
    .filter((part): part is string => Boolean(part))
    .join(' ');
  return {
    key: `rates:${modelId}`,
    term: `Pricing · ${modelId}`,
    value: [...parts, provenance].filter(Boolean).join(' · ') || 'Rate unknown',
  };
}

export function buildProviderLimitCard(
  owner: PlanLimitOwnerSnapshot,
  ctx: ProviderLimitCardContext,
): ProviderLimitCard {
  const { now, time, selected } = ctx;
  const api = apiConnection(owner);
  if (api) return apiSpendCard(owner, api, ctx);
  const tile = buildPlanTile(owner, now, time);
  const { titleText, accountLine } = titleParts(owner);
  const providerId = owner.owner.providerId;
  const windows = owner.windows;
  const missingKey = owner.unknownReason === 'missing-api-key';
  const pools =
    missingKey || windows.length === 0
      ? []
      : buildLimitPools({
          providerId,
          windows,
          status: owner.status,
          now,
          time,
          activePoolKey: selected ? (ctx.activePoolKey ?? null) : null,
          density: 'comfortable',
        });
  // An API-key spend record is more specific than generic local usage.
  const body: UsageOnlyBody | null = missingKey
    ? missingKeyBody
    : !isUsageOnlyOwner(owner)
      ? null
      : hasLegacyApiSpend(owner)
        ? apiKeyUsageOnly(owner.apiKeyUsage, now, time, null)
        : promoteUsageCell(usageOnly(owner, titleText));
  const usage = body?.usageOnly ?? null;
  // No current reading (not available, no source, no read time): the windows
  // are recorded evidence, so the headline says "Last known" and is neutral.
  const lastKnown =
    owner.status !== 'available' &&
    owner.source === undefined &&
    owner.readAt === undefined;
  const headline = usage === null ? limitsHeadline(pools) : null;
  // An active owner-level hit ("limit reached", window unknown) never shows
  // as a row, so the pool headline cannot see it. It outranks any window
  // state, as on the chat card, and is current evidence, never "Last known".
  // A usage-only card keeps its body but still shows the hit (pools is empty).
  const hit = ownerLimitHitBadge(owner.ownerEvidence, {
    providerId,
    pools,
    now,
    time,
  });
  const status: LimitBadgeVm | null =
    hit !== null && headline?.id !== 'at-limit'
      ? hit
      : headline !== null && lastKnown
        ? {
            ...headline,
            id: 'stale',
            tone: 'neutral',
            text: `Last known: ${headline.text.toLowerCase()}`,
            title: `No current reading. ${headline.title}`,
          }
        : headline;
  const observedAt =
    newestObservedAt(windows) ??
    owner.readAt ??
    owner.localUsage?.observedAt ??
    (hasLegacyApiSpend(owner) ? owner.apiKeyUsage?.asOf : undefined) ??
    null;
  const unreadClaude = isUnreadClaudeOwner(owner);
  const rank: ProviderLimitCardRank =
    usage !== null && status === null
      ? 5
      : status !== null
        ? (RANK_BY_BADGE[status.id] ?? 2)
        : owner.status === 'stale'
          ? 3
          : owner.status === 'available' && windows.length > 0
            ? 2
            : 4;
  const vm: PlanLimitCardVm = {
    id: accountId(owner),
    providerId,
    title: titleText,
    accountLine:
      !selected &&
      owner.status === 'stale' &&
      (providerId === 'antigravity' || providerId === 'openai-codex')
        ? [accountLine, 'Not active'].filter(Boolean).join(' · ')
        : accountLine,
    accountChip: ownerKeySuffix(owner.owner.key)
      ? `#${ownerKeySuffix(owner.owner.key)}`
      : null,
    selected,
    status,
    // A limit card repeats its worst window; a usage-only card shows the
    // figure its own body no longer carries (§2.2).
    primary: body === null ? buildLimitPrimary(pools) : body.primary,
    sourceBadge: unreadClaude ? null : ownerSourceBadge(owner, windows),
    pools,
    usageOnly: usage,
    notice:
      usage === null
        ? (cardNotice(owner, tile, now) ??
          (pools.length === 0 ? emptyCardNotice(owner) : null))
        : hitNotices(owner, now).join(' | ') || null,
    updatedText: unreadClaude
      ? 'No recent reading'
      : formatUpdatedAgo(observedAt, now),
    updatedTitle:
      observedAt === null
        ? null
        : `${owner.source === undefined ? 'Source unknown' : USAGE_SOURCE_LABELS[owner.source]} · ${formatInstantTitle(observedAt, time) ?? ''}`,
    // The promoted row's own figures ride along, so a body that gave up its
    // first row still states what that row held.
    details: [...detailItems(owner, tile, now, time), ...(body?.details ?? [])],
    action: missingKey ? addKeyAction(providerId) : tile.action,
  };
  return { vm, rank, label: tile.label };
}

export function buildProviderLimitCompact(
  owner: PlanLimitOwnerSnapshot,
  now: number,
  time: LocalTimeOptions,
): ProviderLimitCompactVm {
  const tile = buildPlanTile(owner, now, time);
  const missingKey = owner.unknownReason === 'missing-api-key';
  return {
    key: accountId(owner),
    providerId: tile.providerId,
    label: tile.label,
    reason: missingKey
      ? MISSING_API_KEY_LABEL
      : (tile.statusPill?.text ?? tile.statusNotice ?? 'No usage reading'),
    action: missingKey ? addKeyAction(tile.providerId) : tile.action,
  };
}
