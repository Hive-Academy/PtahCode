import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import {
  type LimitBadgeVm,
  type LimitRowVm,
  type LimitsDensity,
} from '@ptah-extension/shared';
import { PtahTooltipDirective } from '../button/tooltip.directive';
import type { PtahChartTone, PtahMeterTone } from '../charts/chart.types';
import { PtahMeterComponent } from '../charts/meter.component';
import { PtahSparklineComponent } from '../charts/sparkline.component';
import {
  PlanLimitBadgeComponent,
  statusBadgeFor,
} from './plan-limit-badge.component';

let nextRowId = 0;

/** Column 3 with no percent to show (design-spec §6.2); U+2014. */
const NO_VALUE_GLYPH = '—';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * One plan-limit window row (design-spec §5.1): a four-column grid of label,
 * bar, percent and status, identical in every row so the columns of sibling
 * cards line up. The row is ONE line.
 *
 * The status column carries the short reset ("resets in 3h"), or the "At
 * limit" badge. Everything else the window knows — the amount, the share
 * left, the pace, the projected limit and the exact reset instant — stays in
 * `row.detail`, which the status control shows as a tooltip and reveals in
 * the Details line below the row. The meter's accessible name keeps every
 * one of those facts for a screen reader. At the rail (`dense`) the row has
 * no tooltip and no disclosure: the sentence repeated the percent a third
 * time in a stacked card (F8), and the card's info tooltip carries the
 * provenance there.
 */
@Component({
  selector: 'ptah-plan-limit-row',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PlanLimitBadgeComponent,
    PtahMeterComponent,
    PtahSparklineComponent,
    PtahTooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  styles: `
    /* Columns 1, 3 and 4 are FIXED widths, never \`auto\` (design-spec §5.2,
       D10): an auto column lets one long value shift that row's bar relative
       to the same row of a sibling card. Only column 2 grows. */
    .plan-limit-row {
      display: grid;
      grid-template-columns: 6rem minmax(0, 1fr) 3rem 5.25rem;
      column-gap: var(--ptah-gap-inline, 0.5rem);
      row-gap: var(--ptah-space-1, 0.25rem);
      align-items: center;
      min-height: 1.5rem;
    }
    /* The rail gives the bar every pixel the four columns do not need: the
       status column holds "3h" or an icon-only badge, so it is 2.75rem. */
    .plan-limit-row--dense {
      grid-template-columns: 3.5rem minmax(0, 1fr) 2.5rem 2.75rem;
      min-height: 1.25rem;
    }
    /* Four fixed columns need a card wide enough for them. In the 3-column
       Analytics grid a card holds about 270 px of content, where the wide
       set leaves the bar 10 px of track. The card is the inline-size
       container, so the row takes the compact columns from the card's own
       content width (its padding is outside that measure), and the word
       "resets" drops with them; the span, the tooltip and the accessible
       name all stay.

       The rail is narrower than this breakpoint, so the dense rule is
       excluded by name: both selectors weigh the same, and this one comes
       later, which would otherwise hand the rail the wider card columns. */
    @container (max-width: 20rem) {
      .plan-limit-row:not(.plan-limit-row--dense) {
        grid-template-columns: 4.5rem minmax(0, 1fr) 2.75rem 4rem;
      }
      .plan-limit-reset-word {
        display: none;
      }
    }
    .plan-limit-status {
      min-width: 0;
      display: flex;
      justify-content: flex-end;
      align-items: center;
    }
    /* Allow reset and status to stack within the narrow rail. */
    .plan-limit-row--dense.plan-limit-row--adjacent {
      grid-template-columns: 3.5rem minmax(0, 1fr) 2.5rem min-content;
    }
    .plan-limit-row--adjacent .plan-limit-status {
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: var(--ptah-space-1, 0.25rem);
    }
    .plan-limit-row--adjacent ptah-plan-limit-badge {
      width: max-content;
      max-width: 6rem;
    }
    /* Exhaustion is independent of the active pool accent. An inset
       box-shadow draws the edge without consuming layout space, so the
       label, bar and status columns stay aligned with sibling rows
       (code-logic-review.md finding 9). */
    .plan-limit-row--dense[data-state='limit-reached'] {
      box-shadow: inset var(--ptah-border-width, 1px) 0 0 0
        var(--ptah-state-err);
    }
    .plan-limit-detail {
      grid-column: 1 / -1;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.375rem;
      min-width: 0;
    }
    .plan-limit-detail-text {
      min-width: 0;
      overflow-wrap: anywhere;
    }
  `,
  template: `
    @let r = row();
    <div
      class="plan-limit-row"
      [class.plan-limit-row--dense]="dense()"
      [class.plan-limit-row--adjacent]="adjacentStatus()"
      data-testid="plan-limit-row"
      [attr.data-row-id]="r.id"
      [attr.data-state]="r.state"
    >
      <span
        class="min-w-0 text-xs font-normal"
        [class.truncate]="!dense()"
        [class.break-words]="dense()"
        [class.text-base-content]="emphasis()"
        [class.text-base-content-muted]="!emphasis()"
        [attr.title]="displayLabel()"
        aria-hidden="true"
        data-testid="plan-limit-row-label"
        >{{ displayLabel() }}</span
      >

      @if (r.percent !== null) {
        <ptah-meter
          class="block min-w-0"
          [class.opacity-60]="r.dimmed"
          [size]="barSize()"
          [value]="r.percent"
          [max]="100"
          [label]="r.ariaLabel"
          [valueText]="r.ariaValueText"
          [hideLabel]="true"
          [showValue]="false"
          [tone]="meterTone()"
          [stripes]="r.stripes"
          [marker]="r.pace?.elapsedPercent"
          [animate]="animate"
        />
      } @else {
        <div
          class="h-2 min-w-0 rounded-full bg-[var(--ptah-meter-track,var(--surface-border-strong))]"
          role="img"
          [attr.aria-label]="r.ariaLabel"
          data-testid="plan-limit-empty-track"
        ></div>
      }

      <!-- The percent is also the row's one disclosure trigger, in the same
           column for every row. The status column beside it holds a badge on
           an at-limit row, and a badge is focusable, so it cannot carry the
           control; putting the control here keeps the detail one tap away
           whatever the row's state.
           The rail has no disclosure (F8): its detail sentence restated the
           percent that the card's metric and this column already print. The
           meter's accessible name keeps every fact for a screen reader. -->
      @if (r.detail && !dense()) {
        <button
          type="button"
          class="w-full whitespace-nowrap text-right text-xs font-semibold tabular-nums focus-visible:outline focus-visible:outline-base-content"
          [class.text-base-content-muted]="r.percent === null"
          [attr.aria-label]="detailName()"
          [attr.aria-expanded]="detailsOpen()"
          [attr.aria-controls]="detailsOpen() ? detailsId : null"
          [ptahTooltip]="r.detail"
          (click)="toggleDetails()"
          data-testid="plan-limit-row-value"
        >
          {{ columnValue() }}
        </button>
      } @else {
        <span
          class="min-w-0 text-right text-xs font-semibold tabular-nums"
          [class.whitespace-nowrap]="!dense()"
          [class.break-words]="dense()"
          [class.text-base-content-muted]="r.percent === null"
          aria-hidden="true"
          data-testid="plan-limit-row-value"
          >{{ columnValue() }}</span
        >
      }

      <!-- The status text: "resets in 3h" on a card, "3h" at the rail. The
           compact column set hides the word in CSS, so a narrow card reads
           "3h" too. A row with no reset instant leaves the column empty and
           states the reason in its detail. -->
      <ng-template #statusText>
        @if (r.resetSpan) {
          @if (!dense()) {
            <span class="plan-limit-reset-word">resets in </span>
          }
          {{ r.resetSpan }}
        }
      </ng-template>

      <span class="plan-limit-status">
        @if (status(); as badge) {
          <ptah-plan-limit-badge
            [badge]="badge"
            [compact]="dense() && !adjacentStatus()"
            [attr.data-testid]="statusOverride() ? 'plan-limit-status' : null"
          />
        } @else if (dense() && adjacentStatus() && r.tone === 'ok' && r.stripes && !r.dimmed && r.percent !== null) {
          <span class="text-base-content-muted">Estimated usage</span>
        }
        @if (!status() || (adjacentStatus() && r.resetSpan)) {
          <span
            [class.truncate]="!dense()"
            [class.break-words]="dense()"
            class="text-right text-xs font-normal leading-4 text-base-content-muted tabular-nums"
            aria-hidden="true"
            data-testid="plan-limit-reset"
            ><ng-container [ngTemplateOutlet]="statusText"
          /></span>
        }
      </span>

      @if (detailsOpen() && r.detail && !dense()) {
        <p
          [id]="detailsId"
          class="plan-limit-detail text-xs font-normal leading-4 text-base-content-muted"
          data-testid="plan-limit-reset-details"
        >
          <span class="plan-limit-detail-text tabular-nums">{{
            r.detail
          }}</span>
          @if (r.history; as history) {
            <ptah-sparkline
              class="w-[4.5rem] shrink-0"
              size="xs"
              [area]="true"
              [values]="history"
              [tone]="chartTone()"
              [label]="sparkLabel()"
            />
          }
        </p>
      }
    </div>
  `,
})
export class PlanLimitRowComponent {
  readonly row = input.required<LimitRowVm>();
  readonly density = input<LimitsDensity>('comfortable');
  /** The row belongs to the pool in use: label in full contrast. */
  readonly emphasis = input(false);
  readonly statusOverride = input<LimitBadgeVm | null>(null);
  readonly valueOverride = input<string | null>(null);
  /** Disambiguates a row shown apart from its pool heading (a card headline). */
  readonly labelOverride = input<string | null>(null);
  readonly adjacentStatus = input(false);

  protected readonly status = computed(
    () =>
      this.statusOverride() ??
      (this.adjacentStatus()
        ? statusBadgeFor(this.row())
        : this.row().badges[0]),
  );

  protected readonly displayLabel = computed(
    () => this.labelOverride() ?? this.row().label,
  );

  protected readonly animate = !prefersReducedMotion();
  protected readonly detailsId = `ptah-plan-limit-reset-${++nextRowId}`;
  /**
   * The row's detail, revealed by the status control. The tooltip covers
   * hover and keyboard focus; a tap (no hover) needs this disclosure. The
   * usage history, which no longer fits on a one-line row, shows here too.
   */
  protected readonly detailsOpen = signal(false);

  protected toggleDetails(): void {
    this.detailsOpen.update((open) => !open);
  }
  protected readonly dense = computed(() => this.density() === 'dense');

  /** 8 px comfortable, 6 px at the rail: the same bar, scaled down (§8). */
  protected readonly barSize = computed(() => (this.dense() ? 'sm' : 'md'));

  protected readonly meterTone = computed<PtahMeterTone>(() => this.row().tone);
  protected readonly chartTone = computed<PtahChartTone>(() => this.row().tone);

  protected readonly sparkLabel = computed(() => {
    const r = this.row();
    const latest = r.history?.[r.history.length - 1];
    return `${r.label} usage trend, latest ${latest === undefined ? 'unknown' : Math.round(latest)}%`;
  });

  /**
   * Accessible name of the disclosure control: the figure it prints, then the
   * window that figure belongs to. The printed text leads the name, so a
   * voice-control user can name the control by what the row shows (SC 2.5.3)
   * and a focused button announces its own value. The detail is not part of
   * the name: `ptahTooltip` attaches it as the description of the control.
   * A row with no percent prints a dash, which is not speech, so the name
   * falls back to the row's own value text.
   */
  protected readonly detailName = computed(() => {
    const r = this.row();
    const spoken = r.percent === null ? r.valueText : this.columnValue();
    return spoken === '' ? r.label : `${spoken}, ${r.label}`;
  });

  /**
   * Column 3 carries the percent, or `—` when there is none (§6.2). A row
   * with no percent is normally folded into the pool's one muted line, so
   * the glyph shows only where a surface renders such a row on its own.
   */
  protected readonly columnValue = computed(() => {
    const r = this.row();
    return (
      this.valueOverride() ??
      (r.percent === null ? NO_VALUE_GLYPH : r.valueText)
    );
  });
}
