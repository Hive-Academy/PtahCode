/** Pure geometry and scale helpers for the daily stacked bar chart. */
interface Gridline { readonly y: number; readonly label: string; }
interface XLabel { readonly x: number; readonly label: string; }
interface DayColumn {
  readonly index: number;
  readonly x: number;
  readonly width: number;
  readonly day: string;
  readonly aria: string;
  /** "Not yet recorded: Grok, Kimi" for a marked day, else null; the column tooltip. */
  readonly notRecorded: string | null;
}
interface ReadoutItem { readonly id: string; readonly label: string; readonly color: string; readonly valueLabel: string; }
export const VIEW_W = 640;
export const VIEW_H = 240;
export const PAD_L = 48;
const PAD_R = 8;
export const PAD_T = 10;
const PAD_B = 26;
export const PLOT_W = VIEW_W - PAD_L - PAD_R;
export const PLOT_H = VIEW_H - PAD_T - PAD_B;
export const SINGLE_DAY_BAR_W = 48;
const MAX_SERIES_VALUE = 1e15;
export function niceCeiling(value: number): number {
  if (value <= 0) return 1;
  const base = Math.pow(10, Math.floor(Math.log10(value)));
  for (const multiple of [1, 2, 5, 10]) {
    if (value <= multiple * base) return multiple * base;
  }
  return 10 * base;
}
export function sanitizeSeriesValue(value: number): number {
  return Number.isFinite(value) && value >= 0 ? Math.min(value, MAX_SERIES_VALUE) : 0;
}
/** Thin marks: a bar takes about 64% of its day slot, between 2 and 28 view units. */
export function barWidth(dayCount: number): number {
  if (!Number.isFinite(dayCount) || dayCount <= 1) return SINGLE_DAY_BAR_W;
  return Math.max(2, Math.min(28, (PLOT_W / dayCount) * 0.64));
}
const TOP_RADIUS = 3;
/**
 * SVG path of a bar segment whose two top corners are rounded and whose
 * bottom stays square, so a stack reads as one bar anchored to the baseline.
 * The radius never exceeds half the width or the full height.
 */
export function roundedTopPath(x: number, y: number, width: number, height: number): string {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  const r = Math.min(TOP_RADIUS, w / 2, h);
  const right = x + w;
  const bottom = y + h;
  return (
    `M${x},${bottom}V${y + r}Q${x},${y} ${x + r},${y}` +
    `H${right - r}Q${right},${y} ${right},${y + r}V${bottom}Z`
  );
}
/** Index of the day with the largest total, or null when every day is zero. */
export function peakDayIndex(totals: readonly number[]): number | null {
  let peak: number | null = null;
  totals.forEach((total, i) => {
    if (total > 0 && (peak === null || total > (totals[peak] ?? 0))) peak = i;
  });
  return peak;
}
/**
 * The peak clause of the chart's accessible label, e.g. "; peak Oct 18: $10".
 * When any day in the range has unpriced usage the true peak cannot be
 * established, so it names the highest known cost instead.
 */
export function peakSummary(
  totals: readonly number[],
  unknownDays: readonly boolean[],
  dayLabel: (index: number) => string,
  format: (value: number) => string,
): string {
  const peak = peakDayIndex(totals);
  if (peak === null) return '';
  const anyUnknown = unknownDays.some((flag) => flag === true);
  const lead = anyUnknown ? 'highest known cost' : 'peak';
  const lowerBound = unknownDays[peak] === true ? 'at least ' : '';
  return `; ${lead} ${dayLabel(peak)}: ${lowerBound}${format(totals[peak] ?? 0)}`;
}
/** Per day: whether no, some or every recording source had not started yet. */
type NotRecordedKind = 'none' | 'partial' | 'full';
/** Hatched marker over a day on which some or all sources were not yet recording. */
interface NotRecordedMark {
  readonly index: number;
  readonly kind: 'partial' | 'full';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** "Not yet recorded: Grok, Kimi" — the column tooltip and readout line. */
  readonly label: string;
}
/**
 * Height of the partial marker band, drawn just under the baseline so it never
 * hides a bar; small enough to leave a gap above the x-axis labels at the
 * minimum plot height.
 */
export const PARTIAL_MARKER_H = 4;
/** "Not yet recorded: Grok, Kimi"; "Not yet recorded" when no source is named. */
export function notRecordedLabel(providers: readonly string[] | undefined): string {
  const names = (providers ?? []).filter((name) => name.length > 0);
  return names.length > 0 ? `Not yet recorded: ${names.join(', ')}` : 'Not yet recorded';
}
/**
 * One marker per day whose sources had not all started recording: a full
 * plot-height column when none had, a thin band under the baseline when
 * some had. Days past `dayCount` and days marked `none` draw nothing.
 */
export function notRecordedMarks(
  markers: readonly NotRecordedKind[],
  providers: readonly (readonly string[])[],
  dayCount: number,
): NotRecordedMark[] {
  if (!Number.isFinite(dayCount) || dayCount < 1) return [];
  const slot = PLOT_W / dayCount;
  const marks: NotRecordedMark[] = [];
  markers.forEach((kind, index) => {
    if (index >= dayCount || (kind !== 'full' && kind !== 'partial')) return;
    const full = kind === 'full';
    marks.push({
      index,
      kind,
      x: PAD_L + index * slot,
      y: full ? PAD_T : PAD_T + PLOT_H + 1,
      width: slot,
      height: full ? PLOT_H : PARTIAL_MARKER_H,
      label: notRecordedLabel(providers[index]),
    });
  });
  return marks;
}
export type { DayColumn, Gridline, NotRecordedKind, NotRecordedMark, ReadoutItem, XLabel };
