import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import type { LimitRowVm } from '@ptah-extension/shared';
import { PtahTooltipDirective } from '../button/tooltip.directive';
import { PtahRingComponent } from '../charts/ring.component';
import { PtahSparklineComponent } from '../charts/sparkline.component';
import { PlanLimitBadgeComponent, statusBadgeFor } from './plan-limit-badge.component';

let nextRingId = 0;

@Component({
  selector: 'ptah-plan-limit-ring-row',
  standalone: true,
  imports: [PlanLimitBadgeComponent, PtahRingComponent, PtahSparklineComponent, PtahTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'min-w-0 grow', '[class.grouped]': "size() === 'lg'" },
  styles: `
    :host { flex-basis: var(--ptah-ring-size-xl, 7rem); }
    :host(.grouped) { flex-basis: var(--ptah-ring-size-lg, 6rem); }
  `,
  template: `
    @let r = row();
    <div class="flex flex-col items-center gap-2 break-words text-center text-xs" data-testid="plan-limit-ring-row">
      <span class="max-w-full font-semibold text-base-content-muted">{{ r.label }}</span>
      <ptah-ring
        [size]="size()"
        [label]="r.label"
        [value]="value()"
        [max]="100"
        [tone]="r.tone"
        centerTextWeight="semibold"
        [centerText]="r.valueText"
        [valueText]="r.ariaValueText"
        [ariaLabel]="ringAriaLabel()"
        [centerOnly]="true"
        [showValue]="true"
      />
      <div class="flex flex-wrap items-center justify-center gap-1">
        @if (estimated()) { <span class="text-base-content-muted">Estimated usage</span> }
        @if (badge(); as status) {
          <ptah-plan-limit-badge [badge]="status" />
        }
        @if (r.detail) {
          <button
            type="button"
            class="text-base-content-muted focus-visible:outline focus-visible:outline-base-content"
            [attr.aria-expanded]="detailsOpen()"
            [attr.aria-controls]="detailsOpen() ? detailsId : null"
            [attr.aria-label]="resetText() + ', ' + r.label"
            [ptahTooltip]="r.detail"
            (click)="detailsOpen.set(!detailsOpen())"
          >{{ resetText() }}</button>
        } @else {
          <span class="text-base-content-muted" [attr.aria-label]="resetText() + ', ' + r.label">{{ resetText() }}</span>
        }
      </div>
      @if (detailsOpen() && r.detail) {
        <div [id]="detailsId" class="max-w-full text-base-content-muted tabular-nums">
          {{ r.detail }}
          @if (r.history; as history) {
            <ptah-sparkline size="xs" [area]="true" [values]="history" [tone]="r.tone"
              [label]="sparkLabel()" />
          }
        </div>
      }
    </div>
  `,
})
export class PlanLimitRingRowComponent {
  readonly row = input.required<LimitRowVm>();
  readonly size = input<'lg' | 'xl'>('xl');
  protected readonly detailsOpen = signal(false);
  protected readonly detailsId = `ptah-plan-limit-ring-detail-${++nextRingId}`;
  protected readonly badge = computed(() => statusBadgeFor(this.row()));
  /**
   * `stripes` alone is not enough: a confirmed exhaustion with no usage value
   * (`measuredPercent === null`, ring center reads "No reading") can still
   * carry a stale `usedSource: 'estimated'` on the window. Require an actual
   * reading so the cue never contradicts "No reading" (PtahCode review).
   */
  protected readonly estimated = computed(() => {
    const r = this.row();
    return r.stripes && r.measuredPercent !== null;
  });
  protected readonly ringAriaLabel = computed(() => {
    const r = this.row();
    return this.estimated() ? `${r.ariaLabel} Estimated reading.` : r.ariaLabel;
  });
  // Only readableRows reach this component. Their percent is always non-null.
  protected readonly value = computed(() => this.row().measuredPercent ?? this.row().percent ?? 0);
  protected readonly resetText = computed(() => {
    const r = this.row();
    return r.resetSpan ? `Resets in ${r.resetSpan}` : (r.resetRelative ?? 'Reset time unknown');
  });
  protected readonly sparkLabel = computed(() => {
    const r = this.row();
    const latest = r.history?.[r.history.length - 1];
    return `${r.label} usage trend, latest ${latest === undefined ? 'unknown' : Math.round(latest)}%`;
  });
}
