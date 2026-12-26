/**
 * Session plan tiles of the stats grid (TASK_2026_596, Component 15; design
 * §3.2): the session owner's applicable windows, its status, owner-level
 * evidence and active cooldown, plus the collapsed indicator. The window,
 * evidence and cooldown formatters here are also used for a lane's full
 * detail. Every state comes from the shared engine.
 */
import { formatNumber } from '@angular/common';
import { readApiSpend } from '@ptah-extension/core';
import {
  activeWindowExhaustion,
  applicableLimits,
  classifyLaneState,
  classifyOwnerEvidence,
  formatLocalAbsolute,
  formatLocalWithRelative,
  formatRelative,
  formatSourceChips,
  formatUsed,
  isActiveLimitEvidence,
  MISSING_API_KEY_LABEL,
  normalizeModelPoolWindow,
  NO_OPEN_SESSION_LABEL,
  ownerDisplayLabel,
  ownerKeySuffix,
  PLAN_LIMIT_SOURCE_LABELS,
  planLimitReasonLabel,
  resetPassage,
  usedPercent,
  windowObservedAt,
  type ApplicableLimits,
  type ClassifiedWindow,
  type LaneStateResult,
  type OwnerLimitEvidence,
  type PlanLimitAllowance,
  type PlanLimitCooldown,
  type PlanLimitOwnerSnapshot,
  type PlanLimitWindow,
  type PlanWindowState,
  type QuotaOwnerRef,
} from '@ptah-extension/shared';
import type {
  PlanLimitTileModel,
  PlanWindowDetailModel,
  StatsChip,
  StatsLimitContext as Ctx,
  StatsLimitIndicator,
  StatsLimitViewModelInput,
  StatsTileTone,
} from './stats-limit-view-model.types';
import { partialPoolLimitText } from './pool-presentation';

export const PLAN_EMPTY = { usage: 'Plan usage unavailable', account: 'Account not resolved' } as const;

// ----------------------------------------------------------- session plan

export interface SessionPlan {
  readonly owner?: QuotaOwnerRef;
  readonly source?: PlanLimitOwnerSnapshot['source'];
  readonly tiles: readonly PlanLimitTileModel[];
  readonly indicator?: StatsLimitIndicator;
  /** Windows a plan tile renders (A2), keyed by tile ID. */
  readonly renderedWindows: ReadonlyMap<string, ClassifiedWindow>;
  readonly renderedEvidence: ReadonlySet<OwnerLimitEvidence>;
}

interface TileCaption {
  readonly caption: string;
  readonly captionLead: string;
  readonly captionTail?: string;
}

export function sessionPlan(
  input: StatsLimitViewModelInput,
  ctx: Ctx,
): SessionPlan {
  const empty = {
    renderedWindows: new Map<string, ClassifiedWindow>(),
    renderedEvidence: new Set<OwnerLimitEvidence>(),
  };
  if (input.sessionOwnerKey === null) {
    return {
      ...empty,
      tiles: [
        unavailableTile('plan-status:none', 'Usage', PLAN_EMPTY.account, [
          "This session's account is not resolved yet; no other account's limits are shown.",
        ]),
      ],
    };
  }
  const snapshot = input.owners.find(
    (entry) => entry.owner.key === input.sessionOwnerKey,
  );
  if (!snapshot) {
    return {
      ...empty,
      tiles: [
        unavailableTile(
          `plan-status:${input.sessionOwnerKey}`,
          'Usage',
          'no usage data',
          ["No usage data is available for this session's account."],
        ),
      ],
    };
  }
  const limits = applicableLimits(snapshot, input.sessionModelScope);
  const result = classifyLaneState(limits, ctx.lane);
  const windows = limits.poolAlternatives
    ? displayPoolWindows(snapshot, limits.poolAlternatives, ctx)
    : result.windows;
  // The suffixed owner label ("Claude account · a1b2") so two owners of one
  // provider are told apart in the tile captions.
  const suffix = ownerKeySuffix(snapshot.owner.key);
  const captionLead = snapshot.owner.label;
  const captionTail = suffix === null ? undefined : `· ${suffix}`;
  const caption: TileCaption = {
    caption: captionTail ? `${captionLead} ${captionTail}` : captionLead,
    captionLead,
    ...(captionTail && { captionTail }),
  };
  const tiles: PlanLimitTileModel[] = [
    ...(snapshot.localUsage ? [localUsageTile(snapshot.owner, snapshot.localUsage, caption, ctx)] : []),
    ...statusTiles(snapshot, windows.length, caption, ctx),
    ...windows.map((entry) => windowTile(snapshot, entry, caption, ctx)),
    ...allowanceTiles(snapshot, caption, ctx),
    ...limits.ownerEvidence.map((evidence) =>
      evidenceTile(snapshot.owner, evidence, caption, ctx),
    ),
  ];
  const cooldown = activeCooldown(limits, ctx.now);
  if (cooldown)
    tiles.push(cooldownTile(snapshot.owner, cooldown, caption, ctx));
  const indicator = indicatorFor(result, ctx);
  return {
    owner: snapshot.owner,
    ...(snapshot.source && { source: snapshot.source }),
    tiles,
    ...(indicator && { indicator }),
    renderedWindows: new Map(
      windows.map((entry) => [planWindowId(snapshot.owner, entry.window), entry]),
    ),
    renderedEvidence: new Set(limits.ownerEvidence),
  };
}

function displayPoolWindows(
  snapshot: PlanLimitOwnerSnapshot,
  pools: readonly ApplicableLimits[],
  ctx: Ctx,
): readonly ClassifiedWindow[] {
  // Lane classification returns the most restrictive pool. The account card
  // shows each applicable pool in the provider's original window order.
  const entries = new Map(pools.flatMap(pool => classifyLaneState(pool, ctx.lane).windows.map(
    entry => [planWindowId(snapshot.owner, entry.window), entry] as const,
  )));
  return snapshot.windows.flatMap(window => {
    const normalized = normalizeModelPoolWindow(snapshot.owner.providerId, window);
    const id = planWindowId(snapshot.owner, normalized);
    const entry = entries.get(id);
    entries.delete(id);
    return entry ? [entry] : [];
  });
}

/**
 * Plan tile id: owner, then the normalised scope (a pool, or a model family
 * such as Opus), then the window key, so two scopes' equal keys never
 * collide when plans merge or a lane is compared with the session.
 */
export function planWindowId(owner: QuotaOwnerRef, window: PlanLimitWindow): string {
  const scope = normalizeModelPoolWindow(owner.providerId, window).modelScope;
  return `plan:${owner.key}${scope ? `:${scope}` : ''}:${window.key}`;
}

function allowanceTiles(
  snapshot: PlanLimitOwnerSnapshot,
  caption: TileCaption,
  ctx: Ctx,
): PlanLimitTileModel[] {
  const allowances: readonly PlanLimitAllowance[] = snapshot.allowances ?? [
    {
      bucketId: 'default',
      label: 'Plan',
      ...(snapshot.credits && { credits: snapshot.credits }),
      ...(snapshot.individualAllowance && { individual: snapshot.individualAllowance }),
    },
  ];
  return allowances.flatMap((allowance) => {
    const tiles: PlanLimitTileModel[] = [];
    const prefix = `plan-allowance:${snapshot.owner.key}:${allowance.bucketId}`;
    if (allowance.credits) {
      const credits = allowance.credits;
      tiles.push({
        id: `${prefix}:credits`,
        kind: 'status',
        label: `${allowance.label} credits`,
        ...caption,
        value: credits.unlimited
          ? 'Unlimited'
          : credits.balance === undefined
            ? credits.hasCredits ? 'Available' : 'No credits'
            : `${credits.balance} remaining`,
        resetLine: 'credit balance',
        tone: 'neutral',
        sourceChips: [],
        detailLines: [],
      });
    }
    if (allowance.individual) {
      const individual = allowance.individual;
      tiles.push({
        id: `${prefix}:individual`,
        kind: 'status',
        label: `${allowance.label} allowance`,
        ...caption,
        value: `${formatNumber(Math.min(100, Math.max(0, individual.remainingPercent)), 'en-US', '1.0-2')}% remaining`,
        resetLine: individual.resetsAt === undefined
          ? 'reset unknown'
          : `resets ${formatLocalWithRelative(individual.resetsAt, ctx.now, ctx.time)}`,
        tone: 'neutral',
        sourceChips: [],
        detailLines: [`${individual.used} of ${individual.limit} used`],
      });
    }
    return tiles;
  });
}

function localUsageTile(
  owner: QuotaOwnerRef,
  usage: NonNullable<PlanLimitOwnerSnapshot['localUsage']>,
  caption: TileCaption,
  ctx: Ctx,
): PlanLimitTileModel {
  // A provider API (Ollama Cloud) counts the whole account, and a
  // request-metered source has no token or cost figure.
  const fromProvider = usage.source === 'provider-api';
  const requests = usage.requests;
  return {
    id: `local-usage:${owner.key}`,
    kind: 'local-usage',
    label: usage.label,
    ...caption,
    value:
      requests !== undefined
        ? `${requests.toLocaleString()} ${requests === 1 ? 'request' : 'requests'}`
        : `${usage.tokens.toLocaleString()} tokens · $${usage.estimatedCostUsd.toFixed(2)}`,
    resetLine: usage.range
      ? `Range: ${usage.range}`
      : fromProvider
        ? 'Provider account usage'
        : 'Local CLI accounting',
    tone: 'neutral',
    sourceChips: [fromProvider ? 'Provider API' : 'Local CLI'],
    detailLines: [
      `Observed ${formatLocalAbsolute(usage.observedAt, ctx.now, ctx.time)}. This is not a plan percentage or reset.`,
    ],
  };
}

// Status tiles reach both session and lane rows. Keep spend distinct from
// a quota window so it never produces a percentage or an exhaustion state.
export const SPEND_TILE_PREFIX = 'plan-status:spend:';

function spendTiles(
  snapshot: PlanLimitOwnerSnapshot,
  caption: TileCaption,
  ctx: Ctx,
): PlanLimitTileModel[] {
  const { apiKeyUsage, owner, windows } = snapshot;
  if (!apiKeyUsage || windows.length || owner.providerId === 'antigravity' || owner.providerId === 'antigravity-cli') return [];
  const usage = readApiSpend(apiKeyUsage, ctx.now, ctx.time, true);
  if (usage.state !== 'spend') return [];
  const rows = usage.rows.map(row => ({
    ...row, value: row.lowerBound ? `≥ ${row.cost}` : row.cost,
  }));
  const today = rows[0];
  return [{
    id: SPEND_TILE_PREFIX + owner.key,
    kind: 'status',
    label: 'Spend',
    ...caption,
    caption: `${caption.caption} · Today · ${today.costTitle}`,
    value: today.value,
    resetLine: 'API key spend today',
    tone: 'neutral',
    sourceChips: [],
    detailLines: rows.map(row => `${row.label}: ${row.value} · ${row.requests}`),
  }];
}

function statusTiles(
  snapshot: PlanLimitOwnerSnapshot,
  windowCount: number,
  caption: TileCaption,
  ctx: Ctx,
): PlanLimitTileModel[] {
  const id = `plan-status:${snapshot.owner.key}`;
  if (snapshot.unknownReason === 'missing-api-key') {
    return [{ ...unavailableTile(id, 'Usage', MISSING_API_KEY_LABEL, []), ...caption }];
  }
  if (snapshot.status === 'available') return spendTiles(snapshot, caption, ctx);
  if (snapshot.status === 'no-usage-source') {
    const label = planLimitReasonLabel(snapshot.statusReason, snapshot.owner.providerId) ?? 'No usage source';
    return [
      {
        id,
        kind: 'status',
        label: 'Usage',
        ...caption,
        value: label,
        unavailableReason: label,
        resetLine: 'plan usage is not reported',
        tone: 'neutral',
        sourceChips: [],
        detailLines: [
          `${ownerDisplayLabel(snapshot.owner)} does not report plan usage, so no percentage is shown.`,
        ],
      },
    ];
  }
  const reason = planLimitReasonLabel(
    snapshot.statusReason ?? snapshot.unavailableReason, snapshot.owner.providerId,
  );
  if (snapshot.status === 'stale') {
    const since =
      snapshot.staleSince === undefined
        ? undefined
        : formatLocalAbsolute(snapshot.staleSince, ctx.now, ctx.time);
    return [
      {
        id,
        kind: 'status',
        label: 'Usage',
        ...caption,
        // No unavailableReason: it would move this tile into the card notice
        // and drop the "Stale" value and the refresh-failure time with it.
        value: 'Stale',
        resetLine: since
          ? `cached data · refresh failed ${since}`
          : 'cached data · refresh failed',
        chip: { tone: 'neutral', glyph: '◷', text: 'Stale' },
        tone: 'neutral',
        sourceChips: [],
        detailLines: [
          `Showing cached account data; refresh failed${since ? ` at ${since}` : ''}.`,
          ...(reason ? [`Cause: ${reason}.`] : []),
          'Each window keeps its own Aged state; an active live limit is still shown.',
        ],
      },
    ];
  }
  if (windowCount > 0 && !reason) return [];
  if (!snapshot.statusReason && snapshot.unavailableReason === 'no-open-session') {
    if (windowCount > 0) return [];
    return [
      {
        ...unavailableTile(id, 'Usage', 'no open session', [
          'Plan usage could not be read (no open session).',
        ]),
        unavailableReason: NO_OPEN_SESSION_LABEL,
        ...caption,
      },
    ];
  }
  const cause = reason ?? planStatusSentence(snapshot.status);
  return [
    {
      ...unavailableTile(id, 'Usage', cause, [
        `Plan usage could not be read: ${cause}${cause.endsWith('.') ? '' : '.'}`,
      ]),
      ...caption,
    },
  ];
}

/** A sentence for a window-less owner status, never the raw status value. */
export function planStatusSentence(status: string): string {
  const sentences = new Map([
    ['unsupported-config', 'This configuration does not support plan usage'],
    ['provider-unsupported', 'This provider does not report plan usage'],
    ['cli-unavailable', 'The CLI is unavailable'],
    ['cli-version-unsupported', 'This CLI version does not support plan usage'],
    ['service-unavailable', 'The usage service is unavailable'],
  ]);
  return sentences.get(status) ?? 'The latest usage could not be retrieved';
}

/**
 * Why an owner has no plan windows: its typed `statusReason` in the
 * dashboard's words ("Antigravity CLI (agy) not found"), else the sentence
 * for its status.
 */
export function planUnavailableCause(snapshot: PlanLimitOwnerSnapshot): string {
  return (
    planLimitReasonLabel(snapshot.statusReason, snapshot.owner.providerId) ??
    planStatusSentence(snapshot.status)
  );
}

function unavailableTile(
  id: string,
  label: string,
  reason: string,
  detailLines: readonly string[],
): PlanLimitTileModel {
  return {
    id,
    kind: 'status',
    label,
    captionLead: '',
    caption: '',
    value: 'Unavailable',
    unavailableReason: reason,
    resetLine: '',
    tone: 'neutral',
    sourceChips: [],
    detailLines: [reason, ...detailLines],
  };
}

function windowTile(
  snapshot: PlanLimitOwnerSnapshot,
  entry: ClassifiedWindow,
  caption: TileCaption,
  ctx: Ctx,
): PlanLimitTileModel {
  const detail = windowDetail(entry, snapshot, ctx);
  const chip = detail.chip;
  const resetInstant = activeWindowExhaustion(entry.window, ctx.now)?.resetsAt ?? entry.window.resetsAt;
  const resetsAt = entry.state !== 'reset-usage-unknown' && entry.state !== 'aged' &&
    resetInstant !== undefined && resetInstant > ctx.now ? resetInstant : undefined;
  return {
    id: planWindowId(snapshot.owner, entry.window),
    kind: 'window',
    label: entry.window.label,
    ...caption,
    value: detail.usedText,
    resetLine: windowResetLine(entry, ctx, resetsAt !== undefined),
    ...(resetsAt !== undefined && { resetsAt }),
    ...(chip && { chip }),
    tone: windowTone(entry.state),
    sourceChips: detail.sourceChips,
    window: detail,
    detailLines: [],
  };
}

function evidenceTile(
  owner: QuotaOwnerRef,
  evidence: OwnerLimitEvidence,
  caption: TileCaption,
  ctx: Ctx,
): PlanLimitTileModel {
  const scope = evidence.modelScope?.trim().toLowerCase();
  const active = isActiveLimitEvidence(evidence, ctx.now);
  const expired = classifyOwnerEvidence(evidence, ctx.now) === 'expired';
  const chip: StatsChip = active
    ? { tone: 'error', glyph: '■', text: 'At limit' }
    : expired
      ? { tone: 'neutral', glyph: '↻', text: 'Expired' }
      : { tone: 'neutral', glyph: '~', text: 'Estimate only' };
  const resetLine = `window unknown · ${evidenceReset(evidence, expired, ctx)}`;
  return {
    id: `plan-evidence:${owner.key}${scope ? `:${scope}` : ''}`,
    kind: 'evidence',
    label: scope ? `Limit hit · ${scope}` : 'Limit hit',
    ...caption,
    value: active
      ? 'At limit'
      : expired
        ? 'Limit hit · expired'
        : 'Limit hit · estimate',
    resetLine,
    chip,
    tone: active ? 'error' : 'neutral',
    sourceChips: evidenceSources(evidence),
    detailLines: [evidenceLine(evidence, ctx)],
  };
}

function cooldownTile(
  owner: QuotaOwnerRef,
  cooldown: PlanLimitCooldown,
  caption: TileCaption,
  ctx: Ctx,
): PlanLimitTileModel {
  return {
    id: `plan-cooldown:${owner.key}`,
    kind: 'cooldown',
    label: 'Cooldown',
    ...caption,
    value: `until ${formatLocalAbsolute(cooldown.until, ctx.now, ctx.time)}`,
    resetLine: 'retry delay, not a plan reset',
    chip: { tone: 'info', text: 'Cooldown' },
    tone: 'info',
    // A5: cooldown writers are provider errors or retry-after paths.
    sourceChips: [PLAN_LIMIT_SOURCE_LABELS['error-derived']],
    detailLines: [cooldownLine(cooldown, ctx)],
  };
}

function indicatorFor(
  result: LaneStateResult,
  ctx: Ctx,
): StatsLimitIndicator | undefined {
  // Unresolved model with only some pools exhausted: a scoped warning, never
  // a blocking at-limit for the session.
  const partial = partialPoolLimitText(result);
  if (partial) return { state: 'near-limit', tone: 'warning', text: partial };
  if (result.state !== 'at-limit' && result.state !== 'near-limit') {
    return undefined;
  }
  const reason = result.reasons[0];
  const at = (instant: number | undefined) =>
    instant === undefined
      ? 'reset unknown'
      : `resets ${formatLocalAbsolute(instant, ctx.now, ctx.time)}`;
  let text: string;
  if (reason?.kind === 'owner-limit') {
    text = `At limit · window unknown · ${at(reason.evidence.resetsAt)}`;
  } else if (reason?.kind === 'window-limit') {
    text = `At limit · ${reason.window.label} · ${at(reason.evidence.resetsAt)}`;
  } else if (reason?.kind === 'window-near-limit') {
    const used = formatUsed(reason.window.used);
    text = `Near · ${reason.window.label} ${used} · ${at(reason.window.resetsAt)}`;
  } else {
    text = result.state === 'at-limit' ? 'At limit' : 'Near limit';
  }
  return result.state === 'at-limit'
    ? { state: 'at-limit', tone: 'error', text }
    : { state: 'near-limit', tone: 'warning', text };
}

// ---------------------------------------------------------------- windows

export function windowChip(state: PlanWindowState): StatsChip | undefined {
  switch (state) {
    case 'limit-reached':
      return { tone: 'error', glyph: '■', text: 'Limit reached' };
    case 'near-limit':
      return { tone: 'warning', glyph: '▲', text: 'Near limit' };
    case 'aged':
      return { tone: 'neutral', glyph: '◷', text: 'Aged' };
    case 'usage-unknown':
      return { tone: 'neutral', glyph: '?', text: 'Usage unknown' };
    case 'reset-usage-unknown':
      return { tone: 'neutral', glyph: '↻', text: 'Reset · usage unknown' };
    case 'estimate-only':
      return { tone: 'neutral', glyph: '~', text: 'Estimate only' };
    case 'not-confirmed':
      return { tone: 'neutral', glyph: '?', text: 'Not confirmed' };
    case 'ok':
      return undefined;
  }
}

function windowTone(state: PlanWindowState): StatsTileTone {
  if (state === 'limit-reached') return 'error';
  return state === 'near-limit' ? 'warning' : 'neutral';
}

/** The window with its used value dropped when a reset invalidated it. */
function shownWindow(entry: ClassifiedWindow): ClassifiedWindow['window'] {
  return entry.state === 'reset-usage-unknown'
    ? { ...entry.window, used: undefined }
    : entry.window;
}

export function windowDetail(
  entry: ClassifiedWindow,
  snapshot: PlanLimitOwnerSnapshot,
  ctx: Ctx,
): PlanWindowDetailModel {
  const shown = shownWindow(entry);
  const formatted = formatUsed(shown.used);
  const percent = usedPercent(shown.used);
  const chip = windowChip(entry.state);
  const note = windowNote(entry, snapshot, ctx);
  return {
    windowKey: entry.window.key,
    label: entry.window.label,
    state: entry.state,
    ...(chip && { chip }),
    usedText:
      formatted === 'unknown' || shown.used?.kind !== 'percent'
        ? formatted
        : `${formatted} used`,
    ...(percent !== undefined && { percent }),
    ...(shown.overageAllowed === true && { overageAllowed: true }),
    ...(shown.used?.kind === 'amount' && { amount: { value: shown.used.amount, max: shown.used.limit } }),
    resetFacts: windowResetFacts(entry, snapshot, ctx),
    ...(note && { note }),
    sourceChips: formatSourceChips(shown),
  };
}

/** A meter uses the underlying scale of the reported value. */
export function windowMeter(
  window: PlanWindowDetailModel | undefined,
): { readonly value: number; readonly max: number } | null {
  if (window?.amount) {
    const { value, max } = window.amount;
    return Number.isFinite(value) && value >= 0 && Number.isFinite(max) && max > 0
      ? window.amount : null;
  }
  const percent = window?.percent;
  return percent !== undefined && Number.isFinite(percent) && percent >= 0
    ? { value: percent, max: 100 } : null;
}

function windowNote(
  entry: ClassifiedWindow,
  snapshot: PlanLimitOwnerSnapshot,
  ctx: Ctx,
): string | undefined {
  if (entry.state === 'aged') {
    const observed = formatRelative(windowObservedAt(entry.window), ctx.now);
    return `${snapshot.status === 'stale' ? 'cached, ' : ''}observed ${observed}`;
  }
  return entry.state === 'not-confirmed'
    ? 'last reset unknown: freshness cannot be confirmed'
    : undefined;
}

function withRelative(instant: number, ctx: Ctx): string {
  return formatLocalWithRelative(instant, ctx.now, ctx.time);
}

function plainReset(resetsAt: number | undefined, ctx: Ctx, countdown = false): string {
  if (resetsAt === undefined) return 'reset unknown';
  return resetsAt > ctx.now
    ? `resets ${countdown ? formatLocalAbsolute(resetsAt, ctx.now, ctx.time) : withRelative(resetsAt, ctx)}`
    : `reset ${withRelative(resetsAt, ctx)} passed`;
}

function windowResetLine(entry: ClassifiedWindow, ctx: Ctx, countdown = false): string {
  const { window, state } = entry;
  if (state === 'limit-reached') {
    const resetsAt = activeWindowExhaustion(window, ctx.now)?.resetsAt ?? window.resetsAt;
    return resetsAt === undefined
      ? 'Limit reached · reset unknown'
      : `Limit reached · resets ${countdown ? formatLocalAbsolute(resetsAt, ctx.now, ctx.time) : withRelative(resetsAt, ctx)}`;
  }
  const passage = resetPassage(window, ctx.now);
  if (state === 'reset-usage-unknown' && passage) {
    const passed = formatLocalAbsolute(passage.passedAt, ctx.now, ctx.time);
    const next =
      passage.nextResetAt === undefined
        ? 'unknown'
        : withRelative(passage.nextResetAt, ctx);
    return `reset ${passed} passed · next ${next}`;
  }
  const base = plainReset(window.resetsAt, ctx, countdown);
  if (state === 'aged') {
    return `${base} · observed ${formatRelative(windowObservedAt(window), ctx.now)}`;
  }
  return state === 'not-confirmed' ? `${base} · last reset unknown` : base;
}

function windowResetFacts(entry: ClassifiedWindow, snapshot: PlanLimitOwnerSnapshot, ctx: Ctx): string[] {
  const { window, state } = entry;
  if (state === 'limit-reached') {
    const resetsAt = activeWindowExhaustion(window, ctx.now, { ...ctx.lane, status: snapshot.status })?.resetsAt;
    return [
      resetsAt === undefined
        ? 'Limit reached — reset unknown'
        : `Limit reached — resets ${withRelative(resetsAt, ctx)}`,
    ];
  }
  const passage = resetPassage(window, ctx.now);
  if (state === 'reset-usage-unknown' && passage) {
    const observed = formatLocalAbsolute(
      passage.lastObservedAt,
      ctx.now,
      ctx.time,
    );
    return [
      `Reset ${withRelative(passage.passedAt, ctx)} came after the last observation (${observed}): current usage unknown`,
      passage.nextResetAt === undefined
        ? 'Next reset unknown'
        : `Next reset ${withRelative(passage.nextResetAt, ctx)}`,
    ];
  }
  const reset = plainReset(window.resetsAt, ctx);
  return [reset.charAt(0).toUpperCase() + reset.slice(1)];
}

// --------------------------------------------------- evidence and cooldown

function evidenceReset(
  evidence: OwnerLimitEvidence,
  expired: boolean,
  ctx: Ctx,
): string {
  if (evidence.resetsAt === undefined) return 'reset unknown';
  return expired
    ? `reset ${formatLocalAbsolute(evidence.resetsAt, ctx.now, ctx.time)} passed`
    : `resets ${withRelative(evidence.resetsAt, ctx)}`;
}

export function evidenceSources(evidence: OwnerLimitEvidence): string[] {
  const limit = PLAN_LIMIT_SOURCE_LABELS[evidence.source];
  if (
    evidence.resetsAt === undefined ||
    evidence.resetSource === undefined ||
    evidence.resetSource === evidence.source
  ) {
    return [limit];
  }
  return [
    `limit ${limit}`,
    `reset ${PLAN_LIMIT_SOURCE_LABELS[evidence.resetSource]}`,
  ];
}

export function evidenceLine(evidence: OwnerLimitEvidence, ctx: Ctx): string {
  const expired = classifyOwnerEvidence(evidence, ctx.now) === 'expired';
  const hit = formatLocalAbsolute(evidence.observedAt, ctx.now, ctx.time);
  const scope = evidence.modelScope ? ` (${evidence.modelScope} only)` : '';
  const state = isActiveLimitEvidence(evidence, ctx.now)
    ? ''
    : expired
      ? ' · expired'
      : ' · estimate, not confirmed';
  return (
    `Limit hit ${hit}${scope} · window unknown · ` +
    `${evidenceReset(evidence, expired, ctx)}${state} · ` +
    evidenceSources(evidence).join(', ')
  );
}

export function activeCooldown(
  limits: ApplicableLimits,
  now: number,
): PlanLimitCooldown | undefined {
  return limits.cooldown && limits.cooldown.until > now
    ? limits.cooldown
    : undefined;
}

export function cooldownLine(cooldown: PlanLimitCooldown, ctx: Ctx): string {
  return `Cooldown · retrying after ${withRelative(cooldown.until, ctx)} · a retry delay, not a plan reset`;
}

/** Some providers already include the model family in the window label. */
export function plainWindowLabel(label: string, group?: string | null): string {
  if (!group || !label.startsWith(group)) return label;
  const suffix = label.slice(group.length).trimStart();
  return suffix.startsWith('·') ? suffix.slice(1).trimStart() : label;
}
