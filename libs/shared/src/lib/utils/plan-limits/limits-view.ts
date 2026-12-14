/**
 * Plan-limit view model (TASK_2026_2402, design-spec §2, §4, §6, §8).
 *
 * One pure builder for every plan-limit surface: the Analytics card and the
 * chat-sidebar dense tile. It groups an owner's windows into model pools
 * (every pool of a pooled provider, never the worst one alone), orders rows,
 * classifies tone and badges from the window engine, and writes every
 * visible and accessible string. Pure: `now` and the time zone are
 * parameters; nothing reads the clock.
 */
import type {
  PlanLimitSource,
  PlanLimitWindow,
  PlanWindowKind,
} from '../../types/plan-limit.types';
import type { ProviderAccountUsageStatus } from '../../types/rpc/rpc-providers.types';
import { FRESHNESS_MS, NEAR_LIMIT_PERCENT } from './evidence-precedence';
import {
  MODEL_POOLS,
  modelPoolKeys,
  normalizeModelPoolWindow,
} from './model-pools';
import type { LocalTimeOptions } from './plan-limit-format';
import {
  dedupeWindows,
  isDisabledWindow,
  limitRowId,
} from './limit-row-identity';
export {
  isDisabledWindow,
  limitRowId,
  scopedLimitRowId,
} from './limit-row-identity';
import {
  atLimitBadge,
  IN_USE_BADGE,
  nearLimitBadge,
  NO_READING_BADGE,
  RESET_PASSED_BADGE,
  SOURCE_BADGES,
  staleBadge,
  type LimitBadgeVm,
} from './limit-badges';
export {
  atLimitBadge,
  healthyBadge,
  IN_USE_BADGE,
  nearLimitBadge,
  SELECTED_BADGE,
  staleBadge,
  sourceBadge,
  USAGE_ONLY_BADGE,
  type LimitBadgeIcon,
  type LimitBadgeId,
  type LimitBadgeVm,
} from './limit-badges';
import type { PaceVm } from './limits-format';
export type { PaceVm } from './limits-format';
import {
  computePace,
  formatInstantTitle,
  formatResetAbsolute,
  formatResetRelative,
  formatResetSpan,
  formatUpdatedAgo,
  isProviderInstant,
} from './limits-format';
import {
  activeWindowExhaustion,
  classifyWindow,
  resetPassage,
  usedPercent,
  windowObservedAt,
  type PlanWindowState,
} from './window-state';

export type LimitsDensity = 'comfortable' | 'dense';
export type LimitTone = 'ok' | 'warn' | 'err' | 'neutral';



/** Row state: the engine state, or a row with nothing to classify. */
export type LimitRowState = PlanWindowState | 'disabled' | 'placeholder';

export interface LimitRowVm {
  /** `${modelScope ?? ''}|${key}`, never the key alone. */
  readonly id: string;
  readonly label: string;
  readonly state: LimitRowState;
  /** Clamped 0..100 for the bar; `null` draws no fill. */
  readonly percent: number | null;
  /**
   * The window's own reading, clamped 0..100; `null` when nothing was read.
   * It is not {@link percent}: a window the provider reports as exhausted
   * carries a full bar whatever it last measured, so the two differ whenever
   * an exhaustion signal contradicts the percentage. Read this one to judge
   * what the window measured, never the bar.
   */
  readonly measuredPercent: number | null;
  /** Percent text ("62%", "<1%") or "No reading"/"Disabled" (§6.2). */
  readonly valueText: string;
  /**
   * Amount window only: "$12.40 / $50", "1,200 / 5,000 req". The percent is
   * in `valueText`, so the amount opens line 3 of the row (§6.2). `null` for
   * a percent window and for a window with no amount.
   */
  readonly amountText: string | null;
  readonly remainingText: string | null;
  readonly tone: LimitTone;
  readonly stripes: boolean;
  /** Aged reading: the bar is dimmed. */
  readonly dimmed: boolean;
  readonly resetRelative: string | null;
  /**
   * Compact reset for the row's one-line status column: "3h", "2d", "14m".
   * `null` for a passed or unknown reset. The full relative and absolute
   * instants stay in {@link resetRelative}, {@link resetAbsolute} and
   * {@link detail}.
   */
  readonly resetSpan: string | null;
  readonly resetAbsolute: string | null;
  readonly resetTitle: string | null;
  readonly updatedText: string | null;
  readonly updatedTitle: string | null;
  /**
   * Row badges, "At limit" only. Near limit reads from the bar tone, and the
   * other states read from {@link detail}; a row that carries three badges
   * competes with the number beside it.
   */
  readonly badges: readonly LimitBadgeVm[];
  readonly pace: PaceVm | null;
  readonly history: readonly number[] | null;
  /**
   * Everything the one-line row does not print: the amount, the share left,
   * the pace, the projected limit, the exact reset and the dropped badges.
   * The row shows it as a tooltip and in its Details disclosure, so no fact
   * is lost. Empty when the row has nothing more to say.
   */
  readonly detail: string;
  readonly ariaLabel: string;
  readonly ariaValueText: string;
  /**
   * Optional, additive (design-spec §0.1; user-authorized, decisions.md #8):
   * the reading is older than {@link FRESHNESS_MS}, independent of
   * {@link dimmed} (which reflects only `state === 'aged'`). Lets a
   * presentation layer show an explicit stale cue even on a row that is not
   * `dimmed`. `undefined` on `emptyRow`/`placeholderRow` (no reading to age).
   */
  readonly stale?: boolean;
}

/**
 * The windows of a pool that have no bar to draw, folded into one muted line
 * (design-spec §5.3): "2 windows with no reading". {@link title} names each
 * one with its reason, so the pool keeps the facts without a row each.
 */
export interface LimitUnreadableVm {
  readonly count: number;
  readonly text: string;
  readonly title: string;
}

export interface LimitPoolVm {
  /** Pool key ('antigravity/gemini') or 'default'. */
  readonly key: string;
  /** "Gemini Models"; `null` for an unpooled provider. */
  readonly heading: string | null;
  /** Short pool name for scoped status text ("Claude and GPT"). */
  readonly shortLabel: string | null;
  readonly active: boolean;
  readonly badges: readonly LimitBadgeVm[];
  /** Every window of the pool, read or not. */
  readonly rows: readonly LimitRowVm[];
  /** The rows the pool draws a bar for: {@link rows} without the unread ones. */
  readonly readableRows: readonly LimitRowVm[];
  /** The rest of {@link rows} as one line, or `null` when every row reads. */
  readonly unreadable: LimitUnreadableVm | null;
  readonly missing: boolean;
}

export interface BuildLimitPoolsInput {
  readonly providerId: string;
  readonly windows: readonly PlanLimitWindow[];
  readonly status?: ProviderAccountUsageStatus;
  readonly now: number;
  readonly time: LocalTimeOptions;
  /** `modelPoolKeyForModel(laneModel)`; highlights that pool. */
  readonly activePoolKey?: string | null;
  /** Used% samples by row id, oldest first. */
  readonly history?: ReadonlyMap<string, readonly number[]>;
  readonly density: LimitsDensity;
  /** Card-level used source; a row shows a source badge only when it differs. */
  readonly cardSource?: PlanLimitSource | null;
}

const ROW_DEVIATION_MS = 5 * 60_000;
const HISTORY_MIN = 3;
const HISTORY_MAX = 24;
const DEFAULT_POOL = 'default';

/** A window the plan does not apply right now; the only word that row has. */
const DISABLED_DETAIL = 'Not applied right now';

const KIND_ORDER: Readonly<Record<PlanWindowKind, number>> = {
  five_hour: 0,
  weekly: 1,
  weekly_model: 2,
  monthly: 3,
  other: 4,
  overage: 5,
};

/** The most common `usedSource` among windows, for the card footer badge. */
export function dominantWindowSource(
  windows: readonly PlanLimitWindow[],
): PlanLimitSource | null {
  const counts = new Map<PlanLimitSource, number>();
  for (const window of windows) {
    if (window.usedSource !== undefined)
      counts.set(window.usedSource, (counts.get(window.usedSource) ?? 0) + 1);
  }
  let best: PlanLimitSource | null = null;
  let bestCount = 0;
  for (const [source, count] of counts) {
    if (count > bestCount) {
      best = source;
      bestCount = count;
    }
  }
  return best;
}

/** The newest observation instant among windows, or `null`. */
export function newestObservedAt(
  windows: readonly PlanLimitWindow[],
): number | null {
  let newest: number | null = null;
  for (const window of windows) {
    const at = windowObservedAt(window);
    if (isProviderInstant(at) && (newest === null || at > newest)) newest = at;
  }
  return newest;
}

// ---------------------------------------------------------------- rows

const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function isCurrencyUnit(unit: string): boolean {
  const normalized = unit.trim().toUpperCase();
  return normalized === 'USD' || normalized === '$';
}

function money(value: number): string {
  return Number.isInteger(value) ? `$${value}` : `$${value.toFixed(2)}`;
}

function percentText(percent: number): string {
  if (percent > 0 && percent < 0.5) return '<1%';
  return `${Math.round(percent)}%`;
}

function clamp(percent: number): number {
  return Math.min(100, Math.max(0, percent));
}

/** Normalised display label: "5 hours", "Weekly"; group prefix removed. */
export function limitRowLabel(window: PlanLimitWindow): string {
  let label = window.label.trim();
  if (typeof window.group === 'string' && window.group.trim() !== '') {
    const prefix = `${window.group.trim()} · `;
    if (label.startsWith(prefix)) label = label.slice(prefix.length);
  }
  if (window.kind === 'five_hour' && /^(5|five)[\s-]?hours?$/i.test(label))
    return '5 hours';
  if (window.kind === 'weekly' && /^weekly$/i.test(label)) return 'Weekly';
  if (window.kind === 'monthly' && /^monthly$/i.test(label)) return 'Monthly';
  return label || window.key;
}

function toneForPercent(percent: number | undefined): LimitTone {
  if (percent === undefined) return 'neutral';
  if (percent >= 100) return 'err';
  return percent >= NEAR_LIMIT_PERCENT ? 'warn' : 'ok';
}

interface RowContext {
  readonly providerId: string;
  readonly status: ProviderAccountUsageStatus;
  readonly now: number;
  readonly time: LocalTimeOptions;
  readonly density: LimitsDensity;
  readonly cardSource: PlanLimitSource | null;
  readonly cardObservedAt: number | null;
  readonly history: ReadonlyMap<string, readonly number[]> | undefined;
}


function history(
  ctx: RowContext,
  id: string,
): readonly number[] | null {
  if (ctx.density === 'dense') return null;
  const samples = ctx.history
    ?.get(id)
    ?.filter((value) => Number.isFinite(value));
  if (!samples || samples.length < HISTORY_MIN) return null;
  return samples.slice(-HISTORY_MAX);
}

function joinSentences(parts: readonly (string | null | undefined)[]): string {
  return `${parts
    .filter((part): part is string => !!part)
    .map((part) => part.replace(/\.$/, ''))
    .join('. ')}.`;
}

/** Tooltip for a passed reset: the passed instant, then the next reset. */
function passedTitle(
  passedAt: number | undefined,
  nextResetAt: number | undefined,
  time: LocalTimeOptions,
): string {
  const passed = formatInstantTitle(passedAt, time);
  const next = formatInstantTitle(nextResetAt, time);
  return joinSentences([
    passed === null ? 'Reset passed' : `Reset passed ${passed}`,
    next === null ? null : `Next reset ${next}`,
  ]);
}

function buildRow(
  window: PlanLimitWindow,
  heading: string | null,
  ctx: RowContext,
): LimitRowVm {
  const id = limitRowId(window);
  const label = limitRowLabel(window);
  const prefix = heading ? `${heading}, ` : '';
  const observedAt = windowObservedAt(window);
  const updatedTitle = formatInstantTitle(observedAt, ctx.time);

  if (isDisabledWindow(window)) {
    return {
      ...emptyRow(id, label, 'disabled', 'Disabled'),
      badges: [],
      detail: DISABLED_DETAIL,
      ariaLabel: `${prefix}${label}: disabled; this limit does not apply right now.`,
      ariaValueText: 'Disabled',
    };
  }

  const state = classifyWindow(window, {
    now: ctx.now,
    nearLimitPercent: NEAR_LIMIT_PERCENT,
    freshnessMs: FRESHNESS_MS,
    status: ctx.status,
  });
  const used = window.used;
  const percent = usedPercent(used);
  const exhaustion =
    state === 'limit-reached'
      ? activeWindowExhaustion(window, ctx.now, {
          now: ctx.now,
          nearLimitPercent: NEAR_LIMIT_PERCENT,
          freshnessMs: FRESHNESS_MS,
          status: ctx.status,
        })
      : undefined;
  const resetsAt = exhaustion?.resetsAt ?? window.resetsAt;
  // A reset that came after the last reading: the passed instant and the
  // next reset (when known) are reported separately (§2.1 rule 2).
  const passage =
    state === 'reset-usage-unknown' ? resetPassage(window, ctx.now) : undefined;
  const passedAt =
    passage?.passedAt ??
    (isProviderInstant(resetsAt) && resetsAt <= ctx.now ? resetsAt : undefined);
  const resetPassed = state === 'reset-usage-unknown' || passedAt !== undefined;
  const nextResetAt = passage?.nextResetAt;
  const resetRelative =
    resetsAt === undefined || resetPassed
      ? null
      : formatResetRelative(resetsAt, ctx.now);
  const resetSpan =
    resetsAt === undefined || resetPassed ? null : formatResetSpan(resetsAt, ctx.now);
  const nextResetText = isProviderInstant(nextResetAt)
    ? formatResetAbsolute(nextResetAt, ctx.now, ctx.time)
    : null;
  const resetAbsolute = resetPassed
    ? nextResetText === null
      ? null
      : `Next reset ${nextResetText}`
    : resetsAt === undefined
      ? null
      : formatResetAbsolute(resetsAt, ctx.now, ctx.time);
  const resetTitle = resetPassed
    ? passedTitle(passedAt, nextResetAt, ctx.time)
    : resetsAt === undefined
      ? null
      : formatInstantTitle(resetsAt, ctx.time);

  const unknownUsage =
    state === 'usage-unknown' || state === 'reset-usage-unknown' || percent === undefined;

  // Value text.
  let valueText: string;
  let remainingText: string | null = null;
  let amountText: string | null = null;
  if (used?.kind === 'amount' && Number.isFinite(used.amount) && Number.isFinite(used.limit)) {
    const currency = isCurrencyUnit(used.unit);
    const amountUnit = currency ? '$' : used.unit.trim();
    amountText = currency
      ? `${money(used.amount)} / ${money(used.limit)}`
      : `${NUMBER.format(used.amount)} / ${NUMBER.format(used.limit)}${amountUnit ? ` ${amountUnit}` : ''}`;
    // §6.2: the value column shows the percent; the amount moves to line 3.
    valueText =
      percent === undefined || state === 'reset-usage-unknown'
        ? 'No reading'
        : percentText(percent);
    if (used.limit > 0) {
      const left = Math.max(0, used.limit - used.amount);
      remainingText = currency
        ? `${money(left)} left`
        : `${NUMBER.format(left)}${amountUnit ? ` ${amountUnit}` : ''} left`;
    }
  } else if (percent !== undefined && state !== 'reset-usage-unknown') {
    valueText = percentText(percent);
    remainingText = `${Math.max(0, 100 - Math.round(percent))}% left`;
  } else {
    valueText = 'No reading';
  }
  // After a passed reset the old amount is not this window's usage: the
  // value reads "No reading" and the amount is named as the previous one.
  const previousText =
    state === 'reset-usage-unknown' && amountText !== null
      ? `Previous reading ${amountText}`
      : null;
  if (state === 'reset-usage-unknown') {
    valueText = 'No reading';
    remainingText = previousText;
  }
  // The spoken value keeps naming the amount of an amount window even though
  // the value column now shows its percent (§6.3: the sentences are unchanged).
  const spokenValue = amountText ?? valueText;

  const limitReached = state === 'limit-reached';
  // The reading itself, kept apart from the bar: `barPercent` fills a reached
  // window completely, which says nothing about what it measured.
  const measuredPercent =
    percent !== undefined && state !== 'reset-usage-unknown' ? clamp(percent) : null;
  const barPercent = unknownUsage
    ? limitReached
      ? 100
      : null
    : limitReached
      ? 100
      : clamp(percent ?? 0);
  const tone: LimitTone = limitReached
    ? 'err'
    : unknownUsage
      ? 'neutral'
      : state === 'near-limit'
        ? 'warn'
        : state === 'ok'
          ? 'ok'
          : toneForPercent(percent);
  const stripes = state === 'estimate-only' || window.usedSource === 'estimated';
  const dimmed = state === 'aged';

  // Row observation age, shown only when it deviates from the card.
  const deviates =
    ctx.cardObservedAt !== null &&
    isProviderInstant(observedAt) &&
    ctx.cardObservedAt - observedAt > ROW_DEVIATION_MS;
  const updatedText = deviates ? formatUpdatedAgo(observedAt, ctx.now) : null;

  // One row badge only: "At limit". Near limit reads from the bar tone, and
  // every other state keeps its word in `detail`, which the row prints as a
  // tooltip and in its Details disclosure. Three badges beside a number read
  // as noise, which is what this pass removes.
  // `limitReached` only follows an active, non-estimated exhaustion
  // (`classifyWindow`'s design §2.1 rule 1), so this hit is always confirmed
  // even when the window's own usage reading happens to be `stripes`
  // (PtahCode review: a confirmed quota hit described as estimated).
  const badges: readonly LimitBadgeVm[] = limitReached
    ? [atLimitBadge(resetRelative, resetAbsolute)]
    : [];
  const stale =
    state === 'aged' ||
    (isProviderInstant(observedAt) && ctx.now - observedAt > FRESHNESS_MS && !unknownUsage);
  const sourceDiffers =
    window.usedSource !== undefined &&
    ctx.cardSource !== null &&
    window.usedSource !== ctx.cardSource;
  const notes = [
    state === 'near-limit' && percent !== undefined ? nearLimitBadge(percent).text : null,
    state === 'reset-usage-unknown'
      ? RESET_PASSED_BADGE.text
      : state === 'usage-unknown'
        ? NO_READING_BADGE.text
        : null,
    stale ? staleBadge(updatedTitle).text : null,
    sourceDiffers && window.usedSource !== undefined
      ? SOURCE_BADGES[window.usedSource].text
      : null,
  ];

  // Pace (needs a percent and a live window).
  let pace =
    percent === undefined || unknownUsage
      ? null
      : computePace({
          usedPercent: percent,
          now: ctx.now,
          resetsAt: window.resetsAt,
          durationMins: window.durationMins,
          lastResetAt: window.lastResetAt,
          estimatedValue: stripes,
        });
  if (pace !== null && limitReached) pace = { ...pace, projectedLimitText: null };

  // Everything the one-line row drops. After a passed reset the stale amount
  // is already named by `remainingText` ("Previous reading $12.40 / $50");
  // the bare amount is left out, because beside a live figure it reads as
  // this window's current usage.
  const detail = [
    // The state word leads: the detail is also the only text a folded window
    // gets, and there the reason has to come first.
    ...notes,
    state === 'reset-usage-unknown' ? null : amountText,
    remainingText,
    pace?.text,
    pace?.projectedLimitText,
    resetRelative,
    // A measured window can report utilization and no reset instant at all;
    // Claude sends `resets_at: null` after an idle spell. The status column
    // stays empty by design, so the detail names the reason, as the row line
    // did before the window moved onto one line.
    resetRelative === null && !resetPassed && !unknownUsage ? 'Reset time unknown' : null,
    // The exact instant, not the short "Today 18:00" the row used to print:
    // the detail is where a reader goes for the precise date and time.
    resetTitle,
    updatedText,
  ]
    .filter((part): part is string => !!part)
    .join(' · ');

  // Accessible sentences.
  const usageSentence = unknownUsage
    ? previousText === null
      ? 'no reading'
      : `no reading; previous reading ${amountText}`
    : `${spokenValue} used${remainingText ? `, ${remainingText}` : ''}`;
  const ariaValueText = unknownUsage
    ? limitReached
      ? 'At limit'
      : 'No reading'
    : `${spokenValue} used${remainingText ? `, ${remainingText}` : ''}`;
  const resetSentence =
    resetRelative === null
      ? resetPassed
        ? nextResetText === null
          ? 'Reset passed'
          : `Reset passed, next reset ${nextResetText}`
        : null
      : `${resetRelative}${resetAbsolute ? `, ${resetAbsolute}` : ''}`;
  const ariaLabel = joinSentences([
    `${prefix}${label}: ${usageSentence}`,
    limitReached ? 'At limit' : state === 'near-limit' ? 'Near limit' : null,
    resetSentence,
    unknownUsage ? null : formatUpdatedAgo(observedAt, ctx.now),
    pace?.text,
    // The visible pace line is aria-hidden; keep "limit in ~…" spoken here.
    pace?.projectedLimitText,
  ]);

  return {
    id,
    label,
    state,
    percent: barPercent,
    measuredPercent,
    valueText,
    amountText,
    remainingText,
    tone,
    stripes,
    dimmed,
    resetRelative: resetPassed ? 'Reset passed' : resetRelative,
    resetSpan,
    resetAbsolute,
    resetTitle,
    updatedText,
    updatedTitle,
    badges,
    pace,
    history: unknownUsage ? null : history(ctx, id),
    detail,
    ariaLabel,
    ariaValueText,
    stale,
  };
}

function emptyRow(
  id: string,
  label: string,
  state: LimitRowState,
  valueText: string,
): LimitRowVm {
  return {
    id,
    label,
    state,
    percent: null,
    measuredPercent: null,
    valueText,
    amountText: null,
    remainingText: null,
    tone: 'neutral',
    stripes: false,
    dimmed: false,
    resetRelative: null,
    resetSpan: null,
    resetAbsolute: null,
    resetTitle: null,
    updatedText: null,
    updatedTitle: null,
    badges: [],
    pace: null,
    history: null,
    detail: '',
    ariaLabel: '',
    ariaValueText: valueText,
  };
}

/** The two windows every model pool is expected to report. */
const POOL_EXPECTED_KINDS: readonly (readonly [PlanWindowKind, string])[] = [
  ['five_hour', '5 hours'],
  ['weekly', 'Weekly'],
];

function placeholderRow(
  poolKey: string,
  heading: string,
  kind: string,
  label: string,
): LimitRowVm {
  return {
    ...emptyRow(`${poolKey}|${kind}`, label, 'placeholder', 'No reading'),
    ariaLabel: `${heading}, ${label}: no reading`,
  };
}

/**
 * A pool's rows: real rows in kind order, with a placeholder for each
 * expected kind (5 hours, Weekly) the pool did not report, independently.
 */
function poolRows(
  poolKey: string,
  heading: string,
  windows: readonly PlanLimitWindow[],
  ctx: RowContext,
): LimitRowVm[] {
  const real = dedupeWindows(windows).map((window) => ({
    order: KIND_ORDER[window.kind] ?? 9,
    row: buildRow(window, heading, ctx),
  }));
  const placeholders = POOL_EXPECTED_KINDS.filter(
    ([kind]) => !windows.some((window) => window.kind === kind),
  ).map(([kind, label]) => ({
    order: KIND_ORDER[kind],
    row: placeholderRow(poolKey, heading, kind, label),
  }));
  return [...real, ...placeholders]
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.row);
}

/**
 * The reason a row has no bar, for the folded line. The row's detail comes
 * with it: a window can have no reading and still know its next reset, and
 * the folded line is the only place that window is named.
 */
function unreadableReason(row: LimitRowVm): string {
  if (row.detail !== '') return row.detail;
  return row.state === 'reset-usage-unknown' ? RESET_PASSED_BADGE.text : NO_READING_BADGE.text;
}

/**
 * Split a pool's rows into the ones that draw a bar and one muted line for
 * the rest (design-spec §5.3). A row with no percent draws an empty track, a
 * dash and a sentence of its own; three of them bury the one window that
 * does read. The count stays visible and the title names each window.
 */
function foldUnreadable(rows: readonly LimitRowVm[]): {
  readonly readableRows: readonly LimitRowVm[];
  readonly unreadable: LimitUnreadableVm | null;
} {
  const readableRows = rows.filter((row) => row.percent !== null);
  const unread = rows.filter((row) => row.percent === null);
  if (unread.length === 0) return { readableRows, unreadable: null };
  const notApplied = unread.filter((row) => row.state === 'disabled');
  const noReading = unread.length - notApplied.length;
  const clauses = [
    noReading > 0 ? `${noReading} ${noReading === 1 ? 'window' : 'windows'} with no reading` : null,
    notApplied.length > 0
      ? `${notApplied.length} not applied right now`
      : null,
  ].filter((clause): clause is string => clause !== null);
  return {
    readableRows,
    unreadable: {
      count: unread.length,
      text: clauses.join(' · '),
      // " | " between windows, because each window's own text already uses
      // " · " between its parts.
      title: unread.map((row) => `${row.label}: ${unreadableReason(row)}`).join(' | '),
    },
  };
}

function compareWindows(a: PlanLimitWindow, b: PlanLimitWindow): number {
  return (
    (KIND_ORDER[a.kind] ?? 9) - (KIND_ORDER[b.kind] ?? 9) ||
    limitRowLabel(a).localeCompare(limitRowLabel(b))
  );
}

const SEVERITY: Readonly<Partial<Record<LimitRowState, number>>> = {
  'limit-reached': 3,
  'near-limit': 2,
  aged: 1,
};

function poolWorst(rows: readonly LimitRowVm[]): LimitRowState | null {
  let worst: LimitRowState | null = null;
  for (const row of rows) {
    const severity = SEVERITY[row.state] ?? 0;
    if (severity > 0 && severity > (worst === null ? 0 : (SEVERITY[worst] ?? 0)))
      worst = row.state;
  }
  return worst;
}

function stateBadge(
  state: LimitRowState | null,
  text?: string,
  othersUnread = false,
): LimitBadgeVm | null {
  const others = othersUnread
    ? 'other pools have no reading'
    : 'other pools are still available';
  switch (state) {
    case 'limit-reached':
      return {
        id: 'at-limit',
        text: text ? `${text} at limit` : 'At limit',
        tone: 'err',
        icon: 'octagon-alert',
        title: text
          ? `The ${text} pool reached its limit; ${others}.`
          : 'A limit in this group is reached.',
      };
    case 'near-limit':
      return {
        id: 'near-limit',
        text: text ? `${text} near limit` : 'Near limit',
        tone: 'warn',
        icon: 'triangle-alert',
        title: text
          ? `The ${text} pool is at or above ${NEAR_LIMIT_PERCENT}% used.`
          : `A limit in this group is at or above ${NEAR_LIMIT_PERCENT}% used.`,
      };
    case 'aged':
      return {
        id: 'stale',
        text: 'Stale',
        tone: 'neutral',
        icon: 'clock',
        title: 'Readings are older than 15 minutes.',
      };
    default:
      return null;
  }
}

/**
 * Group an owner's windows into pools (§2). A provider listed in
 * `MODEL_POOLS` always returns every pool in `order`, even a pool with no
 * window (`missing`, with two placeholder rows). Rows are never capped.
 */
export function buildLimitPools(input: BuildLimitPoolsInput): readonly LimitPoolVm[] {
  const { providerId, now, time, density } = input;
  const pools = MODEL_POOLS[providerId] ?? {};
  const poolKeys = [...modelPoolKeys(providerId)].sort(
    (a, b) => (pools[a]?.order ?? 0) - (pools[b]?.order ?? 0),
  );
  const ctx: RowContext = {
    providerId,
    status: input.status ?? 'available',
    now,
    time,
    density,
    cardSource:
      input.cardSource === undefined
        ? dominantWindowSource(input.windows)
        : input.cardSource,
    cardObservedAt: newestObservedAt(input.windows),
    history: input.history,
  };

  const byPool = new Map<string, PlanLimitWindow[]>();
  for (const raw of input.windows) {
    const window = normalizeModelPoolWindow(providerId, raw);
    const key =
      window.modelScope !== undefined && poolKeys.includes(window.modelScope)
        ? window.modelScope
        : DEFAULT_POOL;
    const list = byPool.get(key) ?? [];
    list.push(window);
    byPool.set(key, list);
  }

  const result: LimitPoolVm[] = [];
  for (const key of poolKeys) {
    const pool = pools[key];
    const windows = (byPool.get(key) ?? []).sort(compareWindows);
    const heading =
      windows
        .map((window) => (typeof window.group === 'string' ? window.group.trim() : ''))
        .find((group) => group !== '') ??
      pool?.groups[0] ??
      pool?.label ??
      key;
    const active = input.activePoolKey === key;
    const missing = windows.length === 0;
    const rows = poolRows(key, heading, windows, ctx);
    const badges: LimitBadgeVm[] = [];
    if (active) badges.push(IN_USE_BADGE);
    const worst = stateBadge(poolWorst(rows));
    if (missing) badges.push(NO_READING_BADGE);
    else if (worst !== null && worst.id !== 'stale') badges.push(worst);
    result.push({
      key,
      heading,
      shortLabel: pool?.label ?? heading,
      active,
      badges,
      rows,
      ...foldUnreadable(rows),
      missing,
    });
  }

  const loose = (byPool.get(DEFAULT_POOL) ?? []).sort(compareWindows);
  if (loose.length > 0 || poolKeys.length === 0) {
    const rows = dedupeWindows(loose).map((window) => buildRow(window, null, ctx));
    result.push({
      key: DEFAULT_POOL,
      heading: null,
      shortLabel: null,
      active: false,
      badges: [],
      rows,
      ...foldUnreadable(rows),
      missing: false,
    });
  }
  return result;
}

/**
 * The provider's headline state badge (one only). With an active pool it
 * reflects that pool alone; without one, a pooled provider names the pool
 * that is at (or near) its limit instead of claiming the whole provider is.
 */
export function limitsHeadline(pools: readonly LimitPoolVm[]): LimitBadgeVm | null {
  const active = pools.filter((pool) => pool.active);
  if (active.length > 0) {
    const worst = poolWorst(active.flatMap((pool) => pool.rows));
    // The badge reports the pool in use, and the metric beside it can come
    // from another pool: a card can read "36% used · Weekly · Gemini" while
    // the pool in use is out of quota. A bare "At limit" then names no pool
    // at all, so the badge takes the name of the pool it describes. The name
    // is dropped when every other pool holds the same state, because the
    // provider as a whole is in it then; that is the rule the pooled branch
    // below follows.
    const others = pools.filter((pool) => !pool.active && pool.heading !== null);
    const name = active.length === 1 ? (active[0].shortLabel ?? undefined) : undefined;
    if (others.length === 0 || name === undefined || worst === 'aged') {
      return stateBadge(worst);
    }
    const othersUnread = others.some((pool) => pool.missing);
    const allSame =
      !othersUnread && others.every((pool) => poolWorst(pool.rows) === worst);
    return allSame ? stateBadge(worst) : stateBadge(worst, name, othersUnread);
  }
  // Every configured pool counts, read or not: an unread pool is never
  // assumed to share (or escape) another pool's limit.
  const headed = pools.filter((pool) => pool.heading !== null);
  if (headed.length > 1) {
    const worstByPool = headed.map((pool) => ({
      pool,
      worst: pool.missing ? null : poolWorst(pool.rows),
    }));
    const top = worstByPool.reduce((best, entry) =>
      (SEVERITY[entry.worst ?? 'ok'] ?? 0) > (SEVERITY[best.worst ?? 'ok'] ?? 0) ? entry : best,
    );
    if (top.worst === null) return null;
    const othersUnread = headed.some((pool) => pool.missing);
    const allSame =
      !othersUnread && worstByPool.every((entry) => entry.worst === top.worst);
    return allSame
      ? stateBadge(top.worst)
      : stateBadge(
          top.worst,
          top.worst === 'aged' ? undefined : (top.pool.shortLabel ?? undefined),
          othersUnread,
        );
  }
  return stateBadge(poolWorst(pools.flatMap((pool) => pool.rows)));
}

// The primary metric lives in its own module; re-exported so consumers keep one path.
export {
  buildLimitPrimary,
  pickPrimaryRow,
  type PlanLimitPrimaryVm,
} from './limit-primary';
