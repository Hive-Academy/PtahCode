/**
 * Presentation of the inspector's compact plan-limit section (TASK_2026_2492,
 * concept "C closed + D opened").
 *
 * The closed state is a strip of chips, one chip per limit window; the open
 * state is a ledger of rows, one row per window. Both read the same cells, so
 * the two states can never disagree about a number or a state.
 *
 * Every rule the prototype review established lives here, not in a template:
 *
 * - The state comes from the window's own `state` field, never from the
 *   percent. A window at 4% that the provider refused is at the limit.
 * - An absent percent is unknown, never 0 (`PlanLimitUsed` says so).
 * - The accessible name carries the status in words, because `aria-label`
 *   replaces the inner text and would otherwise hide every number.
 */
import type { PlanLimitUsageOnlyVm } from '@ptah-extension/ui';
import { MISSING_API_KEY_LABEL, type PlanWindowKey, type PlanWindowState } from '@ptah-extension/shared';
import { plainWindowLabel, SPEND_TILE_PREFIX } from './plan-limit-tiles';
import type {
  PlanLimitTileModel,
  PlanWindowDetailModel,
  ProviderLaneLimitModel,
} from './stats-limit-view-model.types';

/** Visual state of a cell. Five classes, each with its own ink and border. */
export type InspectorLimitState =
  'healthy' | 'warning' | 'at-limit' | 'unconfirmed' | 'muted';

/** Number of segments in a ledger bar; one segment is ten percent. */
export const LEDGER_SEGMENTS = 10;

/** One limit window, as both the strip and the ledger read it. */
export interface InspectorLimitCell {
  /** The tile id, stable across renders; the `track` key. */
  readonly id: string;
  /** Window key for tests and for the visual harness; `null` without a window. */
  readonly windowKey: PlanWindowKey | null;
  readonly state: InspectorLimitState;
  /** Short window name for the strip ("5h", "7d", "30d"). */
  readonly shortLabel: string;
  /** Full window name for the ledger ("5 Hour", "Weekly"). */
  readonly label: string;
  readonly usedText: string;
  readonly resetShort: string;
  readonly sourceShort: string;
  readonly groupLabel: string;
  readonly plainLabel: string;
  /** The percent as a bare number ("18"); `''` when it is unknown. */
  readonly percentText: string;
  /** `null` when the percent is unknown. Never 0 for an unknown value. */
  readonly percent: number | null;
  /** Lit segments of the ledger bar, 0 to `LEDGER_SEGMENTS`. */
  readonly filledSegments: number;
  /** Decorative state glyph; `''` for a healthy window. */
  readonly flagGlyph: string;
  /** Shown instead of a number when nothing is known ("n/a", ""). */
  readonly placeholder: string;
  /** Full description, for the tooltip. */
  readonly tooltip: string;
  /** The accessible name; it states provider, window, number and state. */
  readonly ariaLabel: string;
}

/** Windows of one model family, or the provider's own windows. */
export interface InspectorLimitFamily {
  /** Family name ("Gemini Models"); `null` for the provider's own windows. */
  readonly group: string | null;
  /** Family explanation, for the tooltip; `''` when there is none. */
  readonly tooltip: string;
  readonly cells: readonly InspectorLimitCell[];
}

/** One provider of the section, in either state. */
export interface InspectorLimitProvider {
  readonly id: string;
  readonly label: string;
  /** Provider id of the brand mark, as the shared card resolves it. */
  readonly providerId: string;
  /** Short account mark ("#c91f"); `null` when the provider has no account. */
  readonly account: string | null;
  /**
   * Why this provider reports what it reports: a sign-in prompt, a retry
   * cooldown, a reader failure or "no usage source". It stays visible in both
   * states, because a provider with no window would otherwise say nothing at
   * all about why.
   */
  readonly reason: string | null;
  /** True when at least one window carries a family name. */
  readonly hasFamilies: boolean;
  readonly families: readonly InspectorLimitFamily[];
  /** Every cell in order, for counting and for the ledger. */
  readonly cells: readonly InspectorLimitCell[];
  /** Credits, individual allowance and local usage: not windows. */
  readonly extraTiles: readonly PlanLimitTileModel[];
  /**
   * The reading of a provider that reports no plan window at all: recorded
   * spend and tokens. The closed cell shows its one-line digest and the
   * detail panel shows every row, because this IS the provider's only
   * reading. Dropping it would leave "OpenCode does not report plan limits"
   * with nothing after it. `null` when the provider reports windows.
   */
  readonly usage: PlanLimitUsageOnlyVm | null;
  readonly ownerDetails: ProviderLaneLimitModel['ownerDetails'];
}

const STATE_CLASS: Readonly<Record<PlanWindowState, InspectorLimitState>> = {
  'limit-reached': 'at-limit',
  'near-limit': 'warning',
  'not-confirmed': 'unconfirmed',
  'estimate-only': 'unconfirmed',
  aged: 'unconfirmed',
  'usage-unknown': 'muted',
  'reset-usage-unknown': 'muted',
  ok: 'healthy',
};

/** The status in words. `aria-label` replaces the text, so it must say this. */
const STATE_WORDS: Readonly<Record<PlanWindowState, string>> = {
  'limit-reached': 'limit reached',
  'near-limit': 'near the limit',
  'not-confirmed': 'not confirmed',
  'estimate-only': 'estimate only',
  aged: 'reading is old',
  'usage-unknown': 'usage unknown',
  'reset-usage-unknown': 'usage and reset unknown',
  ok: 'healthy',
};

/** Decorative only: the accessible name and the ink carry the same meaning. */
const STATE_GLYPH: Readonly<Partial<Record<PlanWindowState, string>>> = {
  'limit-reached': '■',
  'near-limit': '▲',
};

export function inspectorLimitStateClass(
  state: PlanWindowState,
): InspectorLimitState {
  return STATE_CLASS[state];
}

export function inspectorLimitStateWords(state: PlanWindowState): string {
  return STATE_WORDS[state];
}

/*
 * A strip chip and a ledger row once carried a built class, `chip-${state}`
 * and `seg-${state}`. `ui-class-audit` cannot prove a built class expression
 * safe, so the state now rides the `data-state` attribute that both elements
 * already carried, and the component styles select on it.
 */

/**
 * Short name of a window for the strip. A provider-specific key
 * (`other:cli-gemini-models-weekly`) ends with the period it measures, so the
 * suffix decides; anything else falls back to the window's own label.
 */
export function shortWindowLabel(
  windowKey: PlanWindowKey,
  label: string,
): string {
  if (windowKey === 'overage') return 'over';
  // `other:` aliases name the same periods in several spellings (`other:5h`,
  // `other:limit7d`, `other:monthtotal`), so match the period, not the key.
  const key = windowKey.toLowerCase();
  if (/(5h|five_?hour)([^a-z0-9]|$)/.test(key)) return '5h';
  if (/(7d([^a-z0-9]|$)|week)/.test(key)) return '7d';
  if (/month/.test(key)) return '30d';
  const word = label.trim().split(/\s+/)[0] ?? '';
  return word.length > 0 ? word.slice(0, 4) : 'win';
}

/** Joins non-empty sentence parts; each part keeps its own punctuation. */
function sentences(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => part?.trim() ?? '')
    .filter((part) => part.length > 0)
    .map((part) => (/[.!?]$/.test(part) ? part : `${part}.`))
    .join(' ');
}

function listOf(parts: readonly string[]): string {
  return parts.filter((part) => part.trim().length > 0).join(' · ');
}

/**
 * The percent, rounded for display. An absent percent stays absent: the view
 * model only omits it when the value cannot be compared, and a 0 there would
 * read as "nothing used".
 */
function roundedPercent(detail: PlanWindowDetailModel): number | null {
  if (typeof detail.percent !== 'number' || !Number.isFinite(detail.percent)) {
    return null;
  }
  const rounded = Math.round(detail.percent);
  if (detail.state === 'limit-reached') return Math.min(100, rounded);
  // Paid overage: use goes on past the limit, so the real value is shown
  // (100, 130) and the card does not cap it at 99.
  if (detail.overageAllowed === true) return Math.max(0, rounded);
  // Only a reached limit may read 100: rounding 99.6 up would promise the
  // window is spent while its own state still says it is not.
  return Math.max(0, Math.min(99, rounded));
}

function cellOfWindow(
  providerLabel: string,
  account: string | null,
  tile: PlanLimitTileModel,
  detail: PlanWindowDetailModel,
): InspectorLimitCell {
  const state = STATE_CLASS[detail.state];
  const words = STATE_WORDS[detail.state];
  const glyph = STATE_GLYPH[detail.state] ?? '';
  const percent = roundedPercent(detail);
  const family = detail.group ? `${detail.group}, ` : '';
  // A reached limit means the window is spent, which the state asserts on its
  // own; any other state with no percent lights nothing, because an unknown
  // value must not draw as a full or an empty reading.
  // Floored, so only a reached limit or an exact 100 lights every segment: a
  // full bar must not mean "95 percent". A reading of 1 to 9 percent lights
  // one segment, so an active window never draws as empty; 0 stays empty.
  const filledSegments =
    detail.state === 'limit-reached'
      ? LEDGER_SEGMENTS
      : percent === null
        ? 0
        : percent > 0 && percent < 100 / LEDGER_SEGMENTS
          ? 1
          : Math.min(
              LEDGER_SEGMENTS,
              Math.max(0, Math.floor((percent / 100) * LEDGER_SEGMENTS)),
            );
  return {
    id: tile.id,
    windowKey: detail.windowKey,
    state,
    shortLabel: shortWindowLabel(detail.windowKey, detail.label),
    label: detail.label,
    usedText: detail.usedText,
    resetShort: detail.reset?.short ?? '',
    sourceShort: detail.sourceChips[0] ?? '',
    groupLabel: detail.group ?? '',
    plainLabel: plainWindowLabel(detail.label, detail.group),
    percent,
    percentText: percent === null ? '' : String(percent),
    filledSegments,
    flagGlyph: glyph,
    // A glyph already reports the state, so the chip needs no "n/a" beside it.
    placeholder: percent === null && glyph === '' ? 'n/a' : '',
    tooltip: sentences([
      account
        ? `${providerLabel} (${account}) · ${detail.label}`
        : `${providerLabel} · ${detail.label}`,
      detail.state === 'ok' ? detail.usedText : `${detail.usedText}, ${words}`,
      tile.unavailableReason,
      detail.note,
      listOf([...detail.resetFacts]),
      listOf([...detail.sourceChips]),
    ]),
    ariaLabel:
      `${providerLabel}, ${family}${detail.label}, ` +
      `${percent === null ? 'usage unknown' : `${percent} percent used`}, ${words}`,
  };
}

/**
 * The reason a provider reports what it reports. `card.notice` comes first
 * because it is the superset: it carries the failure *and* the retry cooldown,
 * the estimate-only evidence and the owner's limit-hit line, where a tile's
 * `unavailableReason` carries the bare failure alone. `null` when the provider
 * explains nothing.
 */
function reasonOf(provider: ProviderLaneLimitModel): string | null {
  const fromTile = provider.windows
    .filter((tile) => tile.kind !== 'window')
    .map((tile) => tile.unavailableReason?.trim() ?? '')
    .find((text) => text.length > 0);
  // A route failure can be appended to the card's more specific key reason.
  if (fromTile === MISSING_API_KEY_LABEL) return fromTile;
  const candidates = [
    provider.card.notice?.trim(),
    provider.card.usageOnly?.reason?.trim(),
    provider.message.trim(),
    fromTile,
  ];
  return candidates.find((text) => text && text.length > 0) ?? null;
}

/**
 * The source that every reading of the provider shares, so a panel can name
 * it once. `null` when the sources differ or a reading names none: each row
 * then keeps its own.
 */
export function sharedSource(provider: InspectorLimitProvider): string | null {
  const sources = [
    ...provider.cells
      .filter((cell) => cell.windowKey !== null)
      .map((cell) => cell.sourceShort),
    ...provider.ownerDetails
      .filter((row) => !row.note)
      .map((row) => row.source),
  ];
  return sources.every((source) => source === sources[0])
    ? sources[0] || null
    : null;
}

const SUBSCRIPTION_SUFFIX = ' (subscription)';

/**
 * The name for a narrow card: "Antigravity", not "Antigravity (subscription)".
 * The suffix stays when another provider would then carry the same name.
 */
export function shortProviderLabel(
  label: string,
  providers: readonly Pick<InspectorLimitProvider, 'label'>[],
): string {
  if (!label.endsWith(SUBSCRIPTION_SUFFIX)) return label;
  const short = label.slice(0, -SUBSCRIPTION_SUFFIX.length);
  return providers.some((other) => other.label === short) ? label : short;
}

/**
 * True when the usage block holds rows the open state can list. The chat
 * builder leaves `cells` empty and puts everything in `summary`, so the open
 * state falls back to that digest instead of printing an empty list.
 */
export function usageHasRows(usage: PlanLimitUsageOnlyVm): boolean {
  return usage.cells.length > 0 || (usage.spendRows?.length ?? 0) > 0;
}

/**
 * Recorded usage is a reading only when it carries a value. A provider that
 * is signed out also gets a usage block, with the bare label "Usage only"
 * and nothing after it. That block states no reading at all, so the provider
 * is sourceless and the section must keep saying so.
 */
function usageReading(
  usage: PlanLimitUsageOnlyVm | null,
): PlanLimitUsageOnlyVm | null {
  if (usage === null) return null;
  const values = usage.summary
    .split('·')
    .slice(1)
    .map((part) => part.trim())
    .filter((part) => part !== '');
  return usageHasRows(usage) || values.length > 0 ? usage : null;
}

/**
 * The cell of a provider that reports no window at all. The count is unknown,
 * not zero, and the accessible name says exactly that.
 */
function cellWithoutWindow(
  provider: ProviderLaneLimitModel,
  reason: string | null,
): InspectorLimitCell {
  return {
    id: `${provider.id}:no-window`,
    windowKey: null,
    state: 'muted',
    shortLabel: 'No source',
    label: 'No source',
    usedText: '',
    resetShort: '',
    sourceShort: '',
    groupLabel: '',
    plainLabel: 'No source',
    percent: null,
    percentText: '',
    filledSegments: 0,
    flagGlyph: '',
    placeholder: 'n/a',
    tooltip: sentences([
      `${provider.label} reports no plan window`,
      reason ?? '',
      'The count is unknown, not zero',
    ]),
    ariaLabel: `${provider.label}, no usage source, the count is unknown, not zero`,
  };
}

/** Groups the cells by model family, keeping the view model's order. */
function familiesOf(
  provider: ProviderLaneLimitModel,
  windows: readonly {
    tile: PlanLimitTileModel;
    detail: PlanWindowDetailModel;
  }[],
  cells: readonly InspectorLimitCell[],
): readonly InspectorLimitFamily[] {
  const order: (string | null)[] = [];
  const byGroup = new Map<string | null, InspectorLimitCell[]>();
  windows.forEach(({ detail }, index) => {
    const group = detail.group?.trim() ? detail.group.trim() : null;
    if (!byGroup.has(group)) {
      byGroup.set(group, []);
      order.push(group);
    }
    const cell = cells[index];
    if (cell) byGroup.get(group)?.push(cell);
  });
  if (windows.length === 0) {
    return [{ group: null, tooltip: '', cells }];
  }
  return order.map((group) => ({
    group,
    tooltip: group
      ? `${group}: this model family has its own limit windows on ${provider.label}.`
      : '',
    cells: byGroup.get(group) ?? [],
  }));
}

/**
 * Builds one provider's cells. The order of `windows` is the view model's, so
 * the strip and the ledger list the windows exactly as the section does today.
 */
export function inspectorLimitProvider(
  provider: ProviderLaneLimitModel,
): InspectorLimitProvider {
  const reason = reasonOf(provider);
  // Two accounts of one provider carry the same name, so the account is what
  // tells their clusters apart. It rides in the tooltip and in the open state.
  const account =
    provider.card.accountChip?.trim() || provider.accountId?.trim() || null;
  const windows = provider.windows
    .filter((tile) => tile.kind === 'window' && tile.window)
    .map((tile) => ({
      tile,
      detail: tile.window as PlanWindowDetailModel,
    }));
  const extraTiles = provider.windows.filter(
    (tile) =>
      tile.kind !== 'window' &&
      !tile.unavailableReason &&
      (tile.kind === 'local-usage' || tile.id.startsWith('plan-allowance:') ||
        tile.id.startsWith(SPEND_TILE_PREFIX)),
  );
  // A provider that reports usage instead of windows is not sourceless: that
  // usage IS its reading. Claiming "no source" there contradicts the value
  // shown right below it. Recorded usage counts the same as a request meter.
  const usage = usageReading(provider.card.usageOnly ?? null);
  const cells =
    windows.length > 0
      ? windows.map(({ tile, detail }) =>
          cellOfWindow(provider.label, account, tile, detail),
        )
      : extraTiles.length > 0 || usage !== null
        ? []
        : [cellWithoutWindow(provider, reason)];
  const families = familiesOf(provider, windows, cells);
  return {
    id: provider.id,
    label: provider.label,
    providerId: provider.card.providerId,
    account,
    reason,
    hasFamilies: families.some((family) => family.group !== null),
    families,
    cells,
    extraTiles,
    usage,
    ownerDetails: provider.ownerDetails,
  };
}

export function inspectorLimitProviders(
  providers: readonly ProviderLaneLimitModel[],
): readonly InspectorLimitProvider[] {
  return providers.map(inspectorLimitProvider);
}

/** Windows counted across every provider; the section's closed-state count. */
export function inspectorWindowCount(
  providers: readonly InspectorLimitProvider[],
): number {
  return providers.reduce(
    (total, provider) =>
      total + provider.cells.filter((cell) => cell.windowKey !== null).length,
    0,
  );
}
