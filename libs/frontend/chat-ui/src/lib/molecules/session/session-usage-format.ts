import { formatNumber } from '@angular/common';
import { type UsageAmount, type UsageMetric, type UsageState, type UsageTotal, usageState } from './session-usage-totals';

type UsageFigure = UsageAmount | Pick<UsageTotal, 'value' | 'state' | 'causes'>;

const MARKERS: Record<UsageState, string> = {
  exact: '',
  estimate: '~',
  'lower-bound': '≥',
  both: '≥ ~',
  unknown: '',
};

const SPOKEN_MARKERS: Record<UsageState, string> = {
  exact: '',
  estimate: 'about ',
  'lower-bound': 'at least ',
  both: 'at least about ',
  unknown: '',
};

function stateOf(figure: UsageFigure): UsageState {
  return 'state' in figure ? figure.state : usageState(figure);
}

function visibleMarker(figure: UsageFigure): string {
  const state = stateOf(figure);
  return state === 'both' && 'preferLowerBoundMarker' in figure && figure.preferLowerBoundMarker === true
    ? MARKERS['lower-bound']
    : MARKERS[state];
}

/** Truncate the reported decimal digits without a binary floating-point multiplication. */
export function floorDecimal(value: number, decimals: number, scale = 0): string {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [integer, fraction = ''] = mantissa.split('.');
  const digits = integer + fraction;
  const end = integer.length + Number(exponent) - scale + decimals;
  const units = end <= 0 ? '0' : digits.slice(0, end).padEnd(end, '0');
  const padded = units.padStart(decimals + 1, '0');
  const whole = padded.slice(0, padded.length - decimals).replace(/^0+(?=\d)/, '');
  return decimals === 0 ? whole : `${whole}.${padded.slice(-decimals)}`;
}

export function formatUsageTokens(figure: UsageFigure): string {
  const { value } = figure;
  if (value === null) return '—';

  const mark = visibleMarker(figure);
  if (value >= 1e9) return `${mark}${floorDecimal(value, 1, 9)}B`;
  if (value >= 1e6) return `${mark}${floorDecimal(value, 1, 6)}M`;
  if (value >= 1e3) return `${mark}${floorDecimal(value, 1, 3)}k`;
  return `${mark}${floorDecimal(value, 0)}`;
}

/** Round half up to whole cents, shifting the decimal point in the string form. */
function roundToCents(value: number): number {
  const text = String(value);
  const cents = text.includes('e') ? Math.round(value * 100) : Math.round(Number(`${text}e2`));
  return cents / 100;
}

/**
 * A lower bound whose known part is under half a cent: the known cost is
 * below one cent and more cost was not counted. One label and one spoken
 * form, never `≥$0.00` or the contradictory `≥<$0.01`.
 */
export const LOWER_BOUND_UNDER_CENT = {
  text: '<$0.01+',
  spoken: 'less than $0.01 known, plus cost not counted',
} as const;

/**
 * The one cents amount shared by the cost label and its tooltip. A positive value below
 * half a cent is `<$0.01` (`lessThanCent`); for a lower bound the caller shows
 * {@link LOWER_BOUND_UNDER_CENT}.
 */
export function usdCents(value: number): { text: string; lessThanCent: boolean } {
  if (value > 0 && value < 0.005) return { text: '$0.01', lessThanCent: true };
  return { text: `$${formatNumber(roundToCents(value), 'en-US', '1.2-2')}`, lessThanCent: false };
}

/** A plain USD amount in cents, the same format as `formatUsageCost`. */
export function formatUsdCents(value: number, lowerBound = false): string {
  const { text, lessThanCent } = usdCents(value);
  if (lessThanCent) return lowerBound ? LOWER_BOUND_UNDER_CENT.text : `<${text}`;
  return lowerBound ? `≥${text}` : text;
}

function isLowerBound(state: UsageState): boolean {
  return state === 'lower-bound' || state === 'both';
}

export function formatUsageCost(figure: UsageFigure): string {
  const { value } = figure;
  if (value === null) return '—';

  const { text, lessThanCent } = usdCents(value);
  if (lessThanCent) return isLowerBound(stateOf(figure)) ? LOWER_BOUND_UNDER_CENT.text : `<${text}`;
  return `${visibleMarker(figure)}${text}`;
}

/** Shared text for the usage tooltip and accessible name. */
export function usageDetailsText(figure: UsageFigure, metric: UsageMetric, scope: string): string {
  let spoken = `${metric === 'cost' ? 'Cost' : 'Tokens'} unavailable`;
  if (figure.value !== null) {
    const state = stateOf(figure);
    const lowerBound = isLowerBound(state);
    const value = figure.value;
    if (metric === 'cost') {
      // The same cents amount as the visible label (`formatUsageCost`).
      const { text, lessThanCent } = usdCents(value);
      spoken = !lessThanCent ? `${SPOKEN_MARKERS[state]}${text}`
        : lowerBound ? LOWER_BOUND_UNDER_CENT.spoken : `less than ${text}`;
    } else {
      // A token lower bound must never round above the known subtotal, so it truncates.
      const shown = lowerBound ? Number(floorDecimal(value, 0)) : value;
      spoken = `${SPOKEN_MARKERS[state]}${formatNumber(shown, 'en-US', '1.0-0')} tokens`;
    }
  }
  return [`${scope}: ${spoken}`, ...figure.causes].join('. ');
}
