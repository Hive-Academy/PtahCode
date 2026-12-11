/** Daily stacked bars with keyboard-focusable day columns and unpriced readouts. */
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { formatDayShort } from './usage-formatting';
import {
  PAD_L,
  PAD_T,
  PLOT_H,
  PLOT_W,
  VIEW_H,
  VIEW_W,
  barWidth,
  niceCeiling,
  notRecordedMarks,
  peakSummary,
  roundedTopPath,
  sanitizeSeriesValue,
  type DayColumn,
  type Gridline,
  type NotRecordedKind,
  type NotRecordedMark,
  type ReadoutItem,
  type XLabel,
} from './stacked-bar-chart.geometry';

export interface StackedBarSeries {
  readonly id: string;
  readonly label: string;
  /** Any CSS colour (hex or `oklch(var(--…))` token). */
  readonly color: string;
  /** One value per day, oldest first; same length as `days`. */
  readonly values: readonly number[];
}

interface BarRow {
  readonly series: StackedBarSeries;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly day: number;
  /** Rounded-top path when this is the day's last (top) segment, else null. */
  readonly topPath: string | null;
}

@Component({
  selector: 'ptah-stacked-bar-chart',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './stacked-bar-chart.component.html',
  // The chart grows to the height of its card: host and root are flex
  // columns and the plot wrapper takes the remaining space.
  host: { class: 'flex h-full min-h-0 flex-1 flex-col' },
  styles: [
    `
      .ptah-chart-marker {
        transition: opacity 120ms ease;
      }
      @media (prefers-reduced-motion: reduce) {
        .ptah-chart-marker {
          transition: none;
        }
      }
    `,
  ],
})
export class StackedBarChartComponent {
  private readonly elementRef = inject(ElementRef<HTMLElement>);

  readonly series = input.required<readonly StackedBarSeries[]>();
  readonly days = input.required<readonly string[]>();
  /** Compact format for the axis tick labels. */
  readonly valueFormat = input.required<(value: number) => string>();
  /**
   * Precise format for the focused-day readout and the per-day accessible
   * labels, so near values such as $1.24 and $1.20 stay distinct. Defaults
   * to `valueFormat`.
   */
  readonly detailFormat = input<((value: number) => string) | null>(null);
  private readonly detail = computed(
    () => this.detailFormat() ?? this.valueFormat(),
  );
  /**
   * Per day: true when the day's plotted value is a lower bound (cost mode
   * with unpriced facts) rather than an observed total. The chart draws a
   * hatched marker over such days and never presents them as zero usage.
   */
  readonly unknownDays = input<readonly boolean[]>([]);
  /**
   * Per series, per day: true when that provider's plotted value for the
   * day is a lower bound (cost mode with unpriced facts). The readout then
   * reads "at least …" or "unpriced" for that provider instead of a plain
   * formatted value.
   */
  readonly unknownSeries = input<readonly (readonly boolean[])[]>([]);
  /**
   * Per day: `full` when no recording source had started yet, `partial`
   * when some had not. Drawn as a hatch distinct from the unpriced marker,
   * so a day before recording never reads as a day without usage.
   */
  readonly notRecordedDays = input<readonly NotRecordedKind[]>([]);
  /** Per day: display names of the sources not yet recording. */
  readonly notRecordedProviders = input<readonly (readonly string[])[]>([]);
  /** Plotted metric named in the chart's accessible label, e.g. "cost". */
  readonly metricLabel = input<string>('');

  readonly viewW = VIEW_W;
  readonly viewH = VIEW_H;
  readonly padL = PAD_L;
  readonly padT = PAD_T;
  readonly plotW = PLOT_W;
  readonly plotH = PLOT_H;

  readonly focusedDay = signal<number | null>(null);

  /**
   * The only place plotted numbers enter the component: each value that is
   * not finite and non-negative becomes 0, and each value is capped so
   * cumulative sums stay finite. Every geometry, label and readout below
   * reads from this, never from the raw input.
   */
  private readonly clean = computed<readonly StackedBarSeries[]>(() =>
    this.series().map((s) => ({
      ...s,
      values: s.values.map(sanitizeSeriesValue),
    })),
  );

  /** One stacked bar slot per day; zero segments generate no SVG shape. */
  readonly bars = computed<readonly BarRow[]>(() => {
    const days = this.days();
    const series = this.clean();
    if (days.length === 0 || series.length === 0) return [];
    const totals = this.dayTotals();
    const yMax = niceCeiling(Math.max(...totals, 0) / 4) * 4;
    const toY = (value: number): number =>
      PAD_T + PLOT_H - (value / yMax) * PLOT_H;
    const bars: BarRow[] = [];
    const slot = PLOT_W / days.length;
    const width = barWidth(days.length);
    for (let i = 0; i < days.length; i++) {
      let level = 0;
      const dayStart = bars.length;
      for (const s of series) {
        const value = s.values[i] ?? 0;
        if (value <= 0) continue;
        const bottom = level;
        level += value;
        bars.push({ series: s, day: i,
          x: PAD_L + slot * (i + 0.5) - width / 2,
          y: toY(level), width, height: toY(bottom) - toY(level), topPath: null });
      }
      // Only the top segment of a stack gets the rounded data end.
      const top = bars.length > dayStart ? bars[bars.length - 1] : undefined;
      if (top) {
        bars[bars.length - 1] = {
          ...top,
          topPath: roundedTopPath(top.x, top.y, top.width, top.height),
        };
      }
    }
    return bars;
  });

  /** Stacked total per day, oldest first, from the sanitized series. */
  private readonly dayTotals = computed<readonly number[]>(() => {
    const series = this.clean();
    return this.days().map((_, i) =>
      series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0),
    );
  });

  /** Day columns whose plotted value is a lower bound, for the hatch marker. */
  readonly unknownColumns = computed<readonly DayColumn[]>(() =>
    this.columns().filter(
      (column) => this.unknownDays()[column.index] === true,
    ),
  );

  readonly hasUnknownDays = computed(() =>
    this.unknownDays().some((flag) => flag === true),
  );

  /** Hatched markers for days before some or all sources started recording. */
  readonly notRecordedMarks = computed<readonly NotRecordedMark[]>(() =>
    notRecordedMarks(
      this.notRecordedDays(),
      this.notRecordedProviders(),
      this.days().length,
    ),
  );

  /** Not-recorded label per marked day index, for column labels and the readout. */
  private readonly notRecordedByDay = computed<ReadonlyMap<number, string>>(
    () => new Map(this.notRecordedMarks().map((mark) => [mark.index, mark.label])),
  );

  readonly gridlines = computed<readonly Gridline[]>(() => {
    if (this.days().length === 0 || this.clean().length === 0) return [];
    const step = niceCeiling(Math.max(...this.dayTotals(), 0) / 4);
    const format = this.valueFormat();
    return [0, 1, 2, 3, 4].map((k) => ({
      y: PAD_T + PLOT_H - (k / 4) * PLOT_H,
      label: format(step * k),
    }));
  });

  readonly xLabels = computed<readonly XLabel[]>(() => {
    const days = this.days();
    if (days.length === 0) return [];
    const step = Math.max(1, Math.ceil(days.length / 6));
    const labels: XLabel[] = [];
    for (let i = 0; i < days.length; i += step) {
      labels.push({
        x: PAD_L + (i + 0.5) * PLOT_W / days.length,
        label: formatDayShort(days[i]!),
      });
    }
    return labels;
  });

  readonly columns = computed<readonly DayColumn[]>(() => {
    const days = this.days();
    const series = this.clean();
    const n = days.length;
    if (n === 0) return [];
    const format = this.detail();
    const notRecorded = this.notRecordedByDay();
    const spacing = PLOT_W / n;
    const columns: DayColumn[] = [];
    for (let i = 0; i < n; i++) {
      const left = PAD_L + i * spacing;
      const right = left + spacing;
      let total = 0;
      const parts: string[] = [];
      for (const s of series) {
        const value = s.values[i] ?? 0;
        total += value;
        parts.push(`${s.label}: ${format(value)}`);
      }
      const day = days[i]!;
      const unknown = this.unknownDays()[i] === true;
      // An unknown day never reads as its known part or as zero usage: it is
      // a lower bound ("at least …") or explicitly unpriced.
      const valueText = unknown
        ? total > 0
          ? `${formatDayShort(day)}: at least ${format(total)}; some usage unpriced`
          : `${formatDayShort(day)}: unpriced usage, cost unknown`
        : total > 0
          ? `${formatDayShort(day)}: total ${format(total)}; ${parts.join('; ')}`
          : `${formatDayShort(day)}: no usage`;
      // A day before a source started recording names that source, so "no
      // usage" is never read as an observed zero for it.
      const notRecordedText = notRecorded.get(i) ?? null;
      columns.push({
        index: i,
        x: left,
        width: right - left,
        day,
        aria: notRecordedText === null ? valueText : `${valueText}; ${notRecordedText}`,
        notRecorded: notRecordedText,
      });
    }
    return columns;
  });

  readonly markerX = computed<number | null>(() => {
    const i = this.focusedDay();
    if (i === null) return null;
    const days = this.days();
    if (i < 0 || i >= days.length || days.length < 1) return null;
    // A one-day range centers its marker on the single bar.
    return PAD_L + (i + 0.5) * PLOT_W / days.length;
  });

  readonly readout = computed<{
    readonly day: string;
    readonly totalLabel: string;
    readonly items: readonly ReadoutItem[];
    readonly notRecorded: string | null;
  } | null>(() => {
    const i = this.focusedDay();
    if (i === null) return null;
    const days = this.days();
    if (i < 0 || i >= days.length) return null;
    const format = this.detail();
    const series = this.clean();
    const total = series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0);
    const unknown = this.unknownDays()[i] === true;
    const unknownSeries = this.unknownSeries();
    const items: ReadoutItem[] = series.map((s, seriesIndex) => {
      const value = s.values[i] ?? 0;
      // A flagged provider never reads as a plain zero: its plotted value
      // is a lower bound, or its cost is unpriced when nothing is priced.
      const valueUnknown = unknownSeries[seriesIndex]?.[i] === true;
      return {
        id: s.id,
        label: s.label,
        color: s.color,
        valueLabel: valueUnknown
          ? value > 0
            ? `at least ${format(value)}`
            : 'unpriced'
          : format(value),
      };
    });
    return {
      day: formatDayShort(days[i]!),
      totalLabel: unknown
        ? total > 0
          ? `at least ${format(total)} (some usage unpriced)`
          : 'cost unpriced'
        : format(total),
      items,
      notRecorded: this.notRecordedByDay().get(i) ?? null,
    };
  });

  readonly chartAriaLabel = computed(() => {
    const days = this.days();
    const metric = this.metricLabel() ? `${this.metricLabel()}, ` : '';
    const range =
      days.length === 1
        ? `Daily usage stacked bar chart, ${metric}1 day: ${days[0]}`
        : `Daily usage stacked bar chart, ${metric}${days.length} days from ${
            days[0] ?? ''
          } to ${days.at(-1) ?? ''}`;
    const totals = this.dayTotals();
    const peakText = peakSummary(
      totals,
      this.unknownDays(),
      (index) => formatDayShort(days[index] ?? ''),
      this.detail(),
    );
    return `${range}${peakText}. Per-day values are in the Breakdown Day tab.`;
  });

  setFocusedDay(index: number | null): void {
    this.focusedDay.set(index);
  }

  onColumnKeydown(event: KeyboardEvent, index: number): void {
    const days = this.days();
    if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      this.focusColumn(index - 1);
    } else if (event.key === 'ArrowRight' && index < days.length - 1) {
      event.preventDefault();
      this.focusColumn(index + 1);
    }
  }

  private focusColumn(index: number): void {
    const el = this.elementRef.nativeElement.querySelector(
      `#usage-chart-col-${index}`,
    );
    (el as HTMLElement | null)?.focus();
  }
}
