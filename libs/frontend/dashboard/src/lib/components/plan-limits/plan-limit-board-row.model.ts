/**
 * View model of one Plan limits board row (TASK_2026_2547_9da2): the circle
 * shows the nearest limit, the lines show the other windows, so no figure
 * prints twice. Pure: it only rearranges a built `PlanLimitCardVm`.
 */
import { pickPrimaryRow, type LimitPoolVm, type LimitRowVm, type LimitTone } from '@ptah-extension/shared';
import type { PlanLimitCardVm, PlanLimitSpendRow, PtahDescriptionItem } from '@ptah-extension/ui';
import type { ProviderLimitCompactVm } from './provider-limit-card.view-model';

/** Segments of one bar. */
export const BOARD_SEGMENTS = 20;
const NO_VALUE = 'n/a';

export interface BoardRing {
  readonly text: string;
  /** Arc fill 0..100; `null` draws no arc. */
  readonly percent: number | null;
  readonly tone: LimitTone;
  /** Estimated or unofficial reading: dashed track. */
  readonly dashed: boolean;
  readonly dimmed: boolean;
  /** A money or count figure: a plain circle without a track. */
  readonly figure: boolean;
  readonly lowerBound: boolean;
  /** Pace, amount and exact reset of the window. */
  readonly title: string | null;
  /** Meter name and value for a screen reader; `null` when the text says it all. */
  readonly meter: { readonly label: string; readonly valueText: string } | null;
}

export interface BoardWindowLine {
  readonly id: string;
  readonly label: string;
  readonly inUse: boolean;
  readonly percent: number;
  readonly value: string;
  readonly segments: number;
  readonly tone: LimitTone;
  readonly dashed: boolean;
  readonly dimmed: boolean;
  readonly reset: string;
  readonly title: string;
  readonly meterLabel: string;
  readonly meterValue: string;
}

export interface BoardUsageLine {
  readonly key: string;
  readonly label: string;
  readonly cost: string | null;
  readonly lowerBound: boolean;
  readonly costTitle: string | null;
  readonly caption: string | null;
  readonly tokens: string | null;
  readonly tokensTitle: string | null;
}

export interface BoardRowVm {
  readonly name: string;
  /** "subscription · Max 20x", "API key"; `null` when the name says it all. */
  readonly plan: string | null;
  readonly ring: BoardRing;
  readonly heading: string;
  readonly captions: readonly string[];
  /** The nearest limit belongs to the pool that the chat model uses. */
  readonly nearestInUse: boolean;
  readonly windows: readonly BoardWindowLine[];
  readonly usage: readonly BoardUsageLine[];
  /** Muted or plain sentences below the lines. */
  readonly texts: readonly { readonly text: string; readonly title: string | null }[];
  readonly notice: string | null;
  readonly details: readonly PtahDescriptionItem[];
}

/** "Claude (subscription)" and "Codex · API key" give a name and a plan. */
export function splitBoardTitle(title: string): { name: string; plan: string | null } {
  const [head, ...rest] = title.split(' · ');
  const match = /^(.+?) \(([^()]+)\)$/.exec(head);
  const parts = [match?.[2], ...rest.filter((part) => part !== 'pay-as-you-go')].filter(
    (part): part is string => !!part,
  );
  return { name: match?.[1] ?? head, plan: parts.join(' · ') || null };
}

/** Any use lights one segment; a segment lights only when the use fills it. */
export function filledSegments(percent: number): number {
  if (percent <= 0) return 0;
  if (percent >= 100) return BOARD_SEGMENTS;
  return Math.max(1, Math.floor((percent / 100) * BOARD_SEGMENTS));
}

/**
 * The nearest limit. `pickPrimaryRow` skips a reading whose last reset is
 * unknown, but such a window still shows its percent, so the fullest one
 * fills the circle when the card has nothing better (Antigravity).
 */
function nearestRow(pools: readonly LimitPoolVm[]): LimitRowVm | null {
  const primary = pickPrimaryRow(pools);
  if (primary) return primary;
  const fullest = (from: readonly LimitPoolVm[]) =>
    from
      .flatMap((pool) => pool.readableRows)
      .filter((row) => row.measuredPercent !== null)
      .reduce<LimitRowVm | null>(
        (best, row) => (best === null || (row.percent ?? 0) > (best.percent ?? 0) ? row : best),
        null,
      );
  return fullest(pools.filter((pool) => pool.active)) ?? fullest(pools);
}

/** Joins the plan parts once: "(subscription)" adds nothing to "subscription". */
function planText(parts: readonly (string | null)[]): string | null {
  const texts = parts
    .flatMap((part) => part?.split(' · ') ?? [])
    .map((part) => part.replace(/^\((.+)\)$/, '$1'));
  const kept = texts.filter((text, index) => {
    const same = (other: string) => other.toLowerCase() === text.toLowerCase();
    const wider = (other: string) => other.toLowerCase().startsWith(`${text.toLowerCase()} `);
    return !texts.slice(0, index).some(same) && !texts.some(wider);
  });
  return kept.join(' · ') || null;
}

/**
 * A reached window can have no reading, or one below 100%. Its bar is full
 * then, and the state is the only true figure, so no percent is invented.
 */
function figureOf(row: LimitRowVm): string {
  return row.state === 'limit-reached' && (row.measuredPercent ?? 0) < 100 ? 'Limit' : row.valueText;
}

/** The spoken value agrees with the figure. The meter name holds the reset. */
function spokenFigure(row: LimitRowVm): string {
  if (row.state !== 'limit-reached') return row.ariaValueText;
  const figure = figureOf(row);
  return figure === 'Limit' ? 'At limit' : `${figure}, at limit`;
}

function resetShort(row: LimitRowVm): string {
  const relative = row.resetRelative;
  if (relative?.startsWith('Resets in ')) return relative.slice('Resets in '.length);
  return row.resetSpan ?? '—';
}

function windowLine(pool: LimitPoolVm, row: LimitRowVm, named: boolean, unofficial: boolean): BoardWindowLine {
  const percent = row.percent ?? 0;
  const poolName = named ? (pool.shortLabel ?? pool.heading) : null;
  const label = poolName ? `${poolName} · ${row.label}` : row.label;
  return {
    id: `${pool.key}|${row.id}`,
    label,
    inUse: pool.active,
    percent,
    value: figureOf(row),
    segments: filledSegments(percent),
    tone: row.tone,
    dashed: unofficial || row.stripes,
    dimmed: row.dimmed,
    reset: resetShort(row),
    title: row.detail || label,
    meterLabel: poolName ? `${poolName}, ${row.ariaLabel}` : row.ariaLabel,
    meterValue: spokenFigure(row),
  };
}

function tokenText(row: PlanLimitSpendRow): { tokens: string; tokensTitle: string } {
  return {
    tokens: `In ${row.inputTokens} · Out ${row.outputTokens} · Cache ${row.cacheTokens ?? row.cacheReadTokens}`,
    tokensTitle: `Input ${row.inputTokens}, output ${row.outputTokens}, cache read ${row.cacheReadTokens}, cache write ${row.cacheWriteTokens} tokens`,
  };
}

const EMPTY_RING: BoardRing = {
  text: NO_VALUE,
  percent: null,
  tone: 'neutral',
  dashed: true,
  dimmed: false,
  figure: false,
  lowerBound: false,
  title: null,
  meter: null,
};

type BoardBody = Pick<BoardRowVm, 'ring' | 'heading' | 'captions' | 'nearestInUse' | 'windows' | 'usage' | 'texts'>;

function limitBody(card: PlanLimitCardVm): BoardBody {
  const unofficial = card.sourceBadge?.id === 'unofficial';
  const primary = nearestRow(card.pools);
  const named = card.pools.length > 1;
  const pool = primary ? card.pools.find((entry) => entry.rows.includes(primary)) : undefined;
  const windows = card.pools.flatMap((entry) =>
    entry.readableRows
      .filter((row) => row !== primary)
      .map((row) => windowLine(entry, row, named, unofficial)),
  );
  const texts = card.pools.flatMap((entry) => {
    const prefix = named ? (entry.shortLabel ?? entry.heading) : null;
    const line = entry.unreadable
      ? { text: entry.unreadable.text, title: entry.unreadable.title }
      : entry.readableRows.length === 0
        ? { text: 'No windows reported', title: null }
        : null;
    return line ? [{ ...line, text: prefix ? `${prefix} · ${line.text}` : line.text }] : [];
  });
  if (!primary) return { ring: EMPTY_RING, heading: 'No reading', captions: [], nearestInUse: false, windows, usage: [], texts };

  const percent = primary.percent ?? 0;
  const reached = primary.state === 'limit-reached';
  const value = figureOf(primary);
  const poolName = named ? (pool?.heading ?? pool?.shortLabel ?? null) : null;
  const captions = [
    poolName ? (pool?.active ? `${poolName} · in use` : poolName) : null,
    primary.resetRelative ?? 'Reset time unknown',
    !reached && primary.stripes ? 'Estimated usage' : null,
  ].filter((part): part is string => part !== null);
  if (windows.length === 0 && texts.length === 0) texts.push({ text: 'No other window', title: null });
  return {
    ring: {
      text: value,
      percent,
      tone: primary.tone,
      dashed: unofficial || primary.stripes,
      dimmed: primary.dimmed,
      figure: false,
      lowerBound: false,
      title: primary.detail || null,
      meter: {
        label: poolName ? `${poolName}, ${primary.ariaLabel}` : primary.ariaLabel,
        valueText: spokenFigure(primary),
      },
    },
    heading: primary.label,
    captions,
    nearestInUse: pool?.active ?? false,
    windows,
    usage: [],
    texts,
  };
}

function usageBody(card: PlanLimitCardVm): BoardBody {
  const usage = card.usageOnly;
  const primary = card.primary;
  const [heading = 'No data', ...captions] = primary?.caption.split(' · ') ?? [];
  const ring: BoardRing =
    primary && !primary.muted
      ? { ...EMPTY_RING, text: primary.value, dashed: false, figure: true, lowerBound: primary.lowerBound ?? false }
      : EMPTY_RING;
  const spend = usage?.spendRows ?? [];
  const requests = new Map((usage?.cells ?? []).map((cell) => [cell.key, cell.value]));
  const today = usage?.promotedSpendRow;
  if (spend.length === 0 || !today) {
    const lines = (usage?.cells ?? []).map((cell): BoardUsageLine => ({
      key: cell.key,
      label: cell.label,
      cost: cell.value,
      lowerBound: false,
      costTitle: null,
      caption: cell.caption,
      tokens: null,
      tokensTitle: null,
    }));
    const reason = usage?.reason;
    return { ring, heading, captions, nearestInUse: false, windows: [], usage: lines, texts: reason ? [{ text: reason, title: null }] : [] };
  }
  const line = (row: PlanLimitSpendRow, promoted: boolean): BoardUsageLine => ({
    key: row.key,
    label: row.label,
    // The circle already shows this cost and the caption shows its requests.
    cost: promoted ? null : row.cost,
    lowerBound: !promoted && row.lowerBound,
    costTitle: row.costTitle,
    caption: promoted ? null : (requests.get(row.key) ?? null),
    ...tokenText(row),
  });
  return {
    ring,
    heading: today.label,
    captions: [requests.get(today.key) ?? 'API key spend', ...(today.costMuted && today.cost !== '—' ? [today.cost] : [])],
    nearestInUse: false,
    windows: [],
    usage: [line(today, true), ...spend.map((row) => line(row, false))],
    texts: [],
  };
}

export function buildBoardRow(card: PlanLimitCardVm): BoardRowVm {
  const { name, plan } = splitBoardTitle(card.title);
  const usage = card.usageOnly;
  const body = usage || card.pools.length === 0 ? usageBody(card) : limitBody(card);
  // Spend rows leave no space for the standing sentences, so Details keeps
  // them. The codex-api total also shows as "All keys" below the requests.
  const spend = !!usage?.promotedSpendRow;
  const allKeys = spend && card.providerId === 'codex-api' && card.notice !== null;
  const notes = spend
    ? [usage?.reason, allKeys ? card.notice : null].filter((text): text is string => !!text)
    : [];
  return {
    name,
    plan: planText([plan, card.accountLine]),
    ...body,
    captions: allKeys ? [...body.captions, 'All keys'] : body.captions,
    notice: [allKeys ? null : card.notice, spend ? usage?.spendNote : null].filter(Boolean).join(' ') || null,
    details: [
      ...card.details,
      ...notes.map((value, index) => ({ key: `board-note:${index}`, term: 'Note', value })),
    ],
  };
}

/** A provider without a reading uses the same row: its reason, then its action. */
export function compactBoardCard(compact: ProviderLimitCompactVm): PlanLimitCardVm {
  return {
    id: compact.key,
    providerId: compact.providerId,
    title: compact.label,
    accountLine: null,
    accountChip: null,
    selected: false,
    status: null,
    primary: null,
    sourceBadge: null,
    pools: [],
    usageOnly: { reason: compact.reason, cells: [], summary: compact.reason },
    notice: null,
    updatedText: null,
    updatedTitle: null,
    details: [],
    action: compact.action ?? { kind: 'open-settings', label: 'Settings', providerId: compact.providerId },
  };
}
