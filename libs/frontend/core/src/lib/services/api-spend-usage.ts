/**
 * The one reading of an API-key owner's spend record. Settings ("API key
 * usage") and the dashboard plan-limit card both call it, so they cannot
 * disagree about "unavailable", "no spend recorded" and a lower-bound cost.
 */
import {
  formatLocalAbsolute,
  type ApiLaneSpend,
  type LaneSpendPeriod,
  type LocalTimeOptions,
} from '@ptah-extension/shared';

export const API_SPEND_UNAVAILABLE =
  'Usage data unavailable. Ptah could not read its spend record.';

const SPEND_PERIODS = [
  ['today', 'Today'],
  ['7d', '7 days'],
  ['30d', '30 days'],
] as const;

export interface ApiSpendPeriodRow {
  readonly key: (typeof SPEND_PERIODS)[number][0];
  readonly label: string;
  /** The record behind the row, for each surface's own token figures. */
  readonly period: LaneSpendPeriod;
  /** "1 request", "4 requests". */
  readonly requests: string;
  /** "$1.23", "Not priced" or "—" (no activity). Never carries the "≥". */
  readonly cost: string;
  readonly lowerBound: boolean;
  readonly costMuted: boolean;
  readonly costTitle: string;
}

export type ApiSpendUsage =
  | { readonly state: 'unavailable' }
  /** `since` completes "No spend recorded…": " since <instant>" or " yet". */
  | { readonly state: 'no-spend'; readonly since: string }
  | { readonly state: 'spend'; readonly rows: readonly ApiSpendPeriodRow[] };

export function formatSpendUsd(value: number): string {
  if (value > 0 && value < 0.005) return '<$0.01';
  return `$${(Math.round(value * 100) / 100).toFixed(2)}`;
}

function requestCount(count: number): string {
  return `${count} request${count === 1 ? '' : 's'}`;
}

/**
 * One spend period. A cost is a lower bound when some request in the period
 * had no price, or when the owner's coverage is partial and the period has
 * cache writes (their exact rate may be unknown). A period with no requests
 * has no cost; one whose requests are all unpriced says so instead of $0.00.
 */
function periodRow(
  key: ApiSpendPeriodRow['key'],
  label: string,
  period: LaneSpendPeriod,
  partial: boolean,
): ApiSpendPeriodRow {
  const total = period.pricedEvents + period.unpricedEvents;
  const base = { key, label, period, requests: requestCount(total) };
  if (total === 0)
    return {
      ...base,
      cost: '—',
      lowerBound: false,
      costMuted: true,
      costTitle: 'No API-key usage recorded in this period.',
    };
  if (period.pricedEvents === 0)
    return {
      ...base,
      cost: 'Not priced',
      lowerBound: false,
      costMuted: true,
      costTitle: `${requestCount(period.unpricedEvents)} had no known price.`,
    };
  const lowerBound =
    period.unpricedEvents > 0 || (partial && period.cacheCreationTokens > 0);
  const costTitle =
    period.unpricedEvents > 0
      ? `At least this much: ${requestCount(period.unpricedEvents)} of ${total} had no known price.`
      : lowerBound
        ? 'At least this much: some cache writes could not be priced exactly.'
        : `Priced from ${requestCount(period.pricedEvents)} at model rates.`;
  return {
    ...base,
    cost: formatSpendUsd(period.knownCostMicroUsd / 1_000_000),
    lowerBound,
    costMuted: false,
    costTitle,
  };
}

/**
 * Never infers an empty record from the snapshot status or windows: an
 * unavailable record says so, a record with no requests says nothing was
 * recorded. `requirePeriods` is set for an API connection, where missing
 * periods mean the record could not be read.
 */
export function readApiSpend(
  spend: ApiLaneSpend | undefined,
  now: number,
  time: LocalTimeOptions,
  requirePeriods: boolean,
): ApiSpendUsage {
  if (
    !spend ||
    spend.availability === 'unavailable' ||
    (requirePeriods && !spend.periods)
  )
    return { state: 'unavailable' };
  const { cumulative, periods } = spend;
  const hasRequests = (period: LaneSpendPeriod) =>
    period.pricedEvents + period.unpricedEvents > 0;
  const recorded =
    (!!cumulative && hasRequests(cumulative)) ||
    (!!periods && Object.values(periods).some(hasRequests));
  if (!periods || !recorded) {
    // The ledger has no "recording started" instant; a reset start is the
    // only honest anchor, otherwise "yet".
    const since =
      cumulative && cumulative.startAt > 0
        ? ` since ${formatLocalAbsolute(cumulative.startAt, now, time)}`
        : ' yet';
    return { state: 'no-spend', since };
  }
  const partial = spend.coverage !== 'complete';
  return {
    state: 'spend',
    rows: SPEND_PERIODS.map(([key, label]) =>
      periodRow(key, label, periods[key], partial),
    ),
  };
}
