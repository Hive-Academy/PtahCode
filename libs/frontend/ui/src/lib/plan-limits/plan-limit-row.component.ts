import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { LimitRowVm, LimitsDensity } from '@ptah-extension/shared';
import { PtahTooltipDirective } from '../button/tooltip.directive';
import type { PtahChartTone, PtahMeterTone } from '../charts/chart.types';
import { PtahMeterComponent } from '../charts/meter.component';
import { PtahSparklineComponent } from '../charts/sparkline.component';
import { PlanLimitBadgeComponent } from './plan-limit-badge.component';

let nextRowId = 0;

function prefersReducedMotion(): boolean {
  return (
    typeof matchMedia === 'function' &&
    matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * One plan-limit window row (design-spec §5.1): a three-column grid of
 * label, bar and value, identical in every row so bars align. Line 2 holds
 * the reset text and badges; line 3 (comfortable only) the remaining share,
 * pace and an optional sparkline. Dense merges lines 2 and 3.
 *
 * Lines 2 and 3 wrap at their " · " separators instead of truncating, so a
 * narrow card (the 3-column Analytics grid, the sidebar) keeps the absolute
 * reset time and the whole pace text; only column 2 grows, so bars stay
 * aligned across rows and pools.
 */
@Component({
  selector: 'ptah-plan-limit-row',
  standalone: true,
  imports: [
    PlanLimitBadgeComponent,
    PtahMeterComponent,
    PtahSparklineComponent,
    PtahTooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  styles: `
    .plan-limit-row {
      display: grid;
      grid-template-columns: 6rem minmax(0, 1fr) minmax(3.5rem, auto);
      column-gap: var(--ptah-gap-inline, 0.5rem);
      row-gap: 0.25rem;
      align-items: center;
    }
    .plan-limit-row--dense {
      grid-template-columns: 4.75rem minmax(0, 1fr) minmax(2.75rem, auto);
      column-gap: var(--ptah-gap-label, 0.375rem);
    }
    .plan-limit-line {
      grid-column: 2 / -1;
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 0.375rem;
      min-width: 0;
      min-height: 1rem;
    }
    .plan-limit-text {
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .plan-limit-part {
      white-space: nowrap;
    }
  `,
  template: `
    @let r = row();
    <div
      class="plan-limit-row"
      [class.plan-limit-row--dense]="dense()"
      data-testid="plan-limit-row"
      [attr.data-row-id]="r.id"
      [attr.data-state]="r.state"
    >
      <span
        class="truncate text-xs"
        [class.text-base-content]="emphasis()"
        [class.text-base-content-muted]="!emphasis()"
        [attr.title]="r.label"
        aria-hidden="true"
        data-testid="plan-limit-row-label"
      >{{ r.label }}</span>

      @if (r.percent !== null) {
        <ptah-meter
          class="block min-w-0"
          [class.opacity-60]="r.dimmed"
          size="sm"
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
          class="h-1.5 min-w-0 rounded-full bg-[var(--ptah-meter-track,var(--surface-border-strong))]"
          role="img"
          [attr.aria-label]="r.ariaLabel"
          data-testid="plan-limit-empty-track"
        ></div>
      }

      <span
        class="whitespace-nowrap text-right text-xs font-semibold tabular-nums"
        [class.text-base-content-muted]="r.percent === null"
        aria-hidden="true"
        data-testid="plan-limit-row-value"
      >{{ r.valueText }}@if (dense() && paceGlyph()) {<span class="ml-0.5 font-normal text-base-content-muted">{{ paceGlyph() }}</span>}</span>

      @if (dense()) {
        @if (denseMeta() || r.badges.length > 0) {
          <div class="plan-limit-line text-[11px] leading-4 text-base-content-muted">
            @if (denseTitle()) {
              <button
                type="button"
                class="plan-limit-text text-left tabular-nums focus-visible:outline focus-visible:outline-base-content"
                [attr.aria-label]="r.label + ': ' + denseMeta()"
                [attr.aria-expanded]="detailsOpen()"
                [attr.aria-controls]="detailsOpen() ? detailsId : null"
                [ptahTooltip]="denseTitle()"
                (click)="toggleDetails()"
                data-testid="plan-limit-reset"
              >@for (part of denseParts(); track $index) {@if (!$first) {<span> · </span>}<span class="plan-limit-part">{{ part }}</span>}</button>
            } @else {
              <span class="plan-limit-text tabular-nums" aria-hidden="true" data-testid="plan-limit-reset">@for (part of denseParts(); track $index) {@if (!$first) {<span> · </span>}<span class="plan-limit-part">{{ part }}</span>}</span>
            }
            <span class="flex shrink-0 gap-1">
              @for (badge of r.badges; track badge.id) {
                <ptah-plan-limit-badge [badge]="badge" />
              }
            </span>
          </div>
        }
      } @else {
        <div class="plan-limit-line text-[11px] leading-4 text-base-content-muted">
          @if (r.resetRelative || r.resetAbsolute) {
            @if (r.resetTitle) {
              <button
                type="button"
                class="plan-limit-text text-left tabular-nums focus-visible:outline focus-visible:outline-base-content"
                [attr.aria-label]="resetName()"
                [attr.aria-expanded]="detailsOpen()"
                [attr.aria-controls]="detailsOpen() ? detailsId : null"
                [ptahTooltip]="r.resetTitle"
                (click)="toggleDetails()"
                data-testid="plan-limit-reset"
              >@for (part of resetParts(); track $index) {@if (!$first) {<span> · </span>}<span class="plan-limit-part">{{ part }}</span>}</button>
            } @else {
              <span class="plan-limit-text tabular-nums" aria-hidden="true" data-testid="plan-limit-reset">@for (part of resetParts(); track $index) {@if (!$first) {<span> · </span>}<span class="plan-limit-part">{{ part }}</span>}</span>
            }
          } @else {
            <span class="plan-limit-text" aria-hidden="true">{{ resetFallback() }}</span>
          }
          <span class="flex shrink-0 gap-1">
            @for (badge of r.badges; track badge.id) {
              <ptah-plan-limit-badge [badge]="badge" />
            }
          </span>
        </div>
        <div class="plan-limit-line plan-limit-line--pace text-[11px] leading-4 text-base-content-muted">
          <span
            class="plan-limit-text tabular-nums"
            [class.text-warning]="paceWarn()"
            aria-hidden="true"
            data-testid="plan-limit-pace"
          >@for (part of paceParts(); track $index) {@if (!$first) {<span> · </span>}<span class="plan-limit-part">{{ part }}</span>}</span>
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
        </div>
      }
      @if (detailsOpen() && detailsText()) {
        <p
          [id]="detailsId"
          class="plan-limit-line text-[11px] leading-4 text-base-content-muted"
          data-testid="plan-limit-reset-details"
        ><span class="plan-limit-text tabular-nums">{{ detailsText() }}</span></p>
      }
    </div>
  `,
})
export class PlanLimitRowComponent {
  readonly row = input.required<LimitRowVm>();
  readonly density = input<LimitsDensity>('comfortable');
  /** The row belongs to the pool in use: label in full contrast. */
  readonly emphasis = input(false);

  protected readonly animate = !prefersReducedMotion();
  protected readonly detailsId = `ptah-plan-limit-reset-${++nextRowId}`;
  /**
   * Reset details revealed by activating the reset control. The tooltip
   * covers hover and keyboard focus; a tap (no hover) needs this disclosure.
   */
  protected readonly detailsOpen = signal(false);
  /** The disclosed text: the absolute reset, plus the pace when dense. */
  protected readonly detailsText = computed(() =>
    this.dense() ? this.denseTitle() : (this.row().resetTitle ?? ''),
  );

  protected toggleDetails(): void {
    this.detailsOpen.update((open) => !open);
  }
  protected readonly dense = computed(() => this.density() === 'dense');

  protected readonly meterTone = computed<PtahMeterTone>(() => this.row().tone);
  protected readonly chartTone = computed<PtahChartTone>(() => this.row().tone);

  protected readonly sparkLabel = computed(() => {
    const r = this.row();
    const latest = r.history?.[r.history.length - 1];
    return `${r.label} usage trend, latest ${latest === undefined ? 'unknown' : Math.round(latest)}%`;
  });

  protected readonly paceGlyph = computed(() => {
    const state = this.row().pace?.state;
    return state === 'ahead' ? '▲' : state === 'under' ? '▼' : '';
  });

  /** Dense line parts: "38% left", "resets in 2h 14m". */
  protected readonly denseParts = computed(() => {
    const r = this.row();
    const reset = r.resetRelative
      ? r.resetRelative.charAt(0).toLowerCase() + r.resetRelative.slice(1)
      : null;
    return [r.remainingText, reset, r.updatedText].filter((part): part is string => !!part);
  });

  /** Dense line: "38% left · resets in 2h 14m". */
  protected readonly denseMeta = computed(() => this.denseParts().join(' · '));

  /** Reset line parts: "Resets in 2h 14m", "Today 21:45"; each stays on one line. */
  protected readonly resetParts = computed(() => {
    const r = this.row();
    return [r.resetRelative, r.resetAbsolute].filter((part): part is string => !!part);
  });

  /** Accessible name of the reset trigger: the row label and the visible reset text. */
  protected readonly resetName = computed(() => {
    const r = this.row();
    const reset = [r.resetRelative, r.resetAbsolute].filter(Boolean).join(', ');
    return `${r.label}: ${reset}`;
  });

  /** Dense tooltip: the absolute reset and the pace text. */
  protected readonly denseTitle = computed(() => {
    const r = this.row();
    return [r.resetTitle, r.pace?.text].filter(Boolean).join(' · ');
  });

  /** Pace line parts; the line wraps between them, never cutting one. */
  protected readonly paceParts = computed(() => {
    const r = this.row();
    return [r.remainingText, r.pace?.text, r.pace?.projectedLimitText, r.updatedText]
      .filter((part): part is string => !!part);
  });

  /** Ahead of pace is warning text only when the window is also near its limit. */
  protected readonly paceWarn = computed(
    () => this.row().pace?.state === 'ahead' && this.row().state === 'near-limit',
  );

  protected readonly resetFallback = computed(() => {
    const state = this.row().state;
    if (state === 'disabled') return 'Not applied right now';
    if (state === 'placeholder' || state === 'usage-unknown') return '';
    return 'Reset time unknown';
  });
}
