/**
 * Zone 2 of a plan-limit card: the primary metric (design-spec
 * TASK_2026_2460_0bf2 §2.2). Pure, no clock read and no Angular, like its
 * sibling modules; it is re-exported through `limits-view.ts`, so every
 * consumer keeps one import path.
 */
import type { LimitPoolVm, LimitRowVm, LimitRowState } from './limits-view';

/**
 * Zone 2 of a plan-limit card (§2.2): one large number, the caption naming
 * the row it repeats, and the sentence a screen reader hears for the pair.
 * Limit cards build it with `buildLimitPrimary`; a usage-only card's host
 * adapter builds it from the cost or request figure it already computed.
 */
export interface PlanLimitPrimaryVm {
  /** "62%", "$0.0123", or `—` when there is no reading. */
  readonly value: string;
  /** "used · 5 hours · Claude and GPT"; truncates, `title` holds it in full. */
  readonly caption: string;
  /** Aged or absent reading: the number is `text-base-content-muted`. */
  readonly muted: boolean;
  /** Tooltip of the caption: the same text, untruncated. */
  readonly title: string;
  /** "62% used, 5 hours" — the caption's separators spoken as pauses. */
  readonly ariaText: string;
  /**
   * The figure is a lower bound: some usage in the period could not be
   * priced. Set this instead of writing "≥ " into {@link value}. The metric
   * renders the glyph `aria-hidden` beside an `sr-only` "at least", the same
   * treatment the spend rows use, so a screen reader that drops the symbol
   * still hears the qualifier.
   */
  readonly lowerBound?: boolean;
}

/** No reading to show (§2.2 case table); U+2014. */
const PRIMARY_NO_VALUE = '—';
const NO_READING_TEXT = 'No reading';

/** A row in one of these states has nothing a percent can be read from (§2.2). */
const PRIMARY_EXCLUDED_STATES: ReadonlySet<LimitRowState> = new Set<LimitRowState>([
  'placeholder',
  'disabled',
  'usage-unknown',
  'reset-usage-unknown',
  'not-confirmed',
]);

/** Tie-break among equal percents: the engine state, not a second threshold. */
const PRIMARY_STATE_RANK: Readonly<Partial<Record<LimitRowState, number>>> = {
  'limit-reached': 2,
  'near-limit': 1,
};

/**
 * The worst readable row of a card (§2.2): highest `percent`, ties broken by
 * state (`limit-reached`, then `near-limit`, then the rest) and then by pool
 * order and row order. `null` when no row carries a readable percent.
 *
 * With a pool in use the search covers that pool first, the same scope
 * `limitsHeadline` uses. The badge beside the metric has to describe the
 * number it stands next to; across every pool the card could otherwise read
 * "100%" beside "Near limit", with the 100% belonging to a pool the lane is
 * not using. The other pool keeps its own row and its own pool badge.
 *
 * A pool in use with nothing measured falls back to every pool, so the card
 * still states a figure it has. `limitsHeadline` returns no badge in that
 * case, so the fallback cannot bring the mismatch back; the caption names
 * the pool the figure comes from.
 *
 * The exhaustion fallback is the last resort of the whole card, never of one
 * pool: an exhausted window of the pool in use must not hide a measured
 * percentage that another pool reports.
 */
export function pickPrimaryRow(pools: readonly LimitPoolVm[]): LimitRowVm | null {
  const active = pools.filter((pool) => pool.active);
  const inUse =
    active.length > 0 && active.length < pools.length ? pickFromPools(active) : null;
  if (inUse?.measured) return inUse.measured;
  const everywhere = pickFromPools(pools);
  return everywhere.measured ?? inUse?.exhausted ?? everywhere.exhausted;
}

/**
 * The two candidates a scope can offer: the worst measured row, and the
 * exhausted row that stands in when nothing was measured.
 */
interface PrimaryCandidates {
  readonly measured: LimitRowVm | null;
  readonly exhausted: LimitRowVm | null;
}

function pickFromPools(pools: readonly LimitPoolVm[]): PrimaryCandidates {
  let best: LimitRowVm | null = null;
  let bestPercent = -1;
  let bestRank = -1;
  let exhausted: LimitRowVm | null = null;
  for (const pool of pools) {
    for (const row of pool.rows) {
      // The bar fill, not `measuredPercent`: a window the provider reports as
      // exhausted is the worst state a card can report, so it heads the card
      // ahead of every measured percentage (§2.2). `buildLimitPrimary` then
      // prints "At limit" instead of a reading that stops short of the limit,
      // so the rank never turns into a figure lower than the card's worst.
      const percent = row.percent;
      if (percent === null || PRIMARY_EXCLUDED_STATES.has(row.state)) continue;
      // An exhausted window with no usage reading carries a synthetic 100%
      // fill, only so the bar can show exhaustion. Ranking it beside measured
      // percentages would win every time and then turn the card's headline
      // into a dash, hiding a real measurement from another window. Keep it
      // only as the fallback for a card that has nothing measured at all.
      if (row.valueText === NO_READING_TEXT) {
        exhausted ??= row;
        continue;
      }
      const rank = PRIMARY_STATE_RANK[row.state] ?? 0;
      if (percent > bestPercent || (percent === bestPercent && rank > bestRank)) {
        best = row;
        bestPercent = percent;
        bestRank = rank;
      }
    }
  }
  return { measured: best, exhausted };
}

/** The pool a row belongs to, or `null` when the row is not in these pools. */
function poolOfRow(
  pools: readonly LimitPoolVm[],
  row: LimitRowVm,
): LimitPoolVm | null {
  return pools.find((pool) => pool.rows.includes(row)) ?? null;
}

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
    // The placeholder glyph is a visual stand-in; it is not spoken.
    ariaText: value === PRIMARY_NO_VALUE ? spoken : `${value} ${spoken}`,
  };
}

/**
 * The primary metric of a limit card (§2.2), pure and clock-free. `null` when
 * the card has no window row at all: that is a usage-only card, whose host
 * adapter supplies the metric. A card whose rows exist but carry no readable
 * percent keeps the zone with `—` / "No reading".
 */
export function buildLimitPrimary(
  pools: readonly LimitPoolVm[],
): PlanLimitPrimaryVm | null {
  if (!pools.some((pool) => pool.rows.length > 0)) return null;

  const row = pickPrimaryRow(pools);
  if (row === null) return primaryOf(PRIMARY_NO_VALUE, [NO_READING_TEXT], true);

  // A reached limit whose usage cannot be read: the state is the only figure.
  if (row.valueText === NO_READING_TEXT) {
    return primaryOf(
      PRIMARY_NO_VALUE,
      row.state === 'limit-reached'
        ? withPoolName(pools, row, ['At limit', row.label])
        : [NO_READING_TEXT],
      true,
    );
  }

  // A reached limit whose own reading stops short of it: the provider's
  // exhaustion signal contradicts the percentage, and the row outranks every
  // measured window by state (§2.2), so printing its figure would head the
  // card with a number lower than a reading it holds elsewhere. The state is
  // the figure here, the same answer §2.2 gives a reached window with no
  // reading at all. The row keeps its own percent in its value column.
  if (row.state === 'limit-reached' && (row.measuredPercent ?? 0) < 100) {
    return primaryOf(PRIMARY_NO_VALUE, withPoolName(pools, row, ['At limit', row.label]), true);
  }

  return primaryOf(
    row.valueText,
    withPoolName(pools, row, ['used', row.label]),
    row.dimmed,
  );
}

/**
 * The pool name disambiguates the row only when the card shows more pools.
 * Two pools can both hold a "Weekly" window, so a caption without the pool
 * name would not say which window the figure belongs to.
 */
function withPoolName(
  pools: readonly LimitPoolVm[],
  row: LimitRowVm,
  parts: readonly string[],
): readonly string[] {
  if (pools.length <= 1) return parts;
  const pool = poolOfRow(pools, row);
  const poolName = pool?.shortLabel ?? pool?.heading ?? null;
  return poolName === null ? parts : [...parts, poolName];
}
