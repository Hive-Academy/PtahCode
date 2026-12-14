import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import type {
  LimitBadgeVm,
  LimitsDensity,
  PlanLimitPrimaryVm,
} from '@ptah-extension/shared';
import { PlanLimitBadgeComponent } from './plan-limit-badge.component';

/**
 * Zone 2 of a plan-limit card (design-spec §2.2): the worst window's percent —
 * or a usage-only card's headline figure — as the one large number of the
 * family, the caption naming the row it repeats, and the card's status badge.
 *
 * The number repeats a row, it never sums or averages (§2.2); when there is
 * nothing to read the caption says so instead of inventing a figure. The zone
 * keeps its 2rem height with no figure and no badge, so sibling cards of one
 * Analytics grid row keep their first bar on the same line (§5.3).
 *
 * Both densities render the same zone (§8); `density` is published on the
 * element so the card's captures and styles can tell them apart.
 */
@Component({
  selector: 'ptah-plan-limit-metric',
  standalone: true,
  imports: [PlanLimitBadgeComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  styles: `
    .plan-limit-metric {
      min-height: 2rem;
    }
  `,
  template: `
    <div
      class="plan-limit-metric flex min-w-0 items-baseline justify-between gap-ptah-inline"
      [attr.data-density]="density()"
      data-testid="plan-limit-primary"
    >
      @if (primary(); as p) {
        <span
          class="shrink-0 text-2xl font-semibold leading-8 tabular-nums"
          [class.text-base-content]="!p.muted"
          [class.text-base-content-muted]="p.muted"
          data-testid="plan-limit-primary-value"
          >@if (p.lowerBound) {<span aria-hidden="true">≥ </span><span class="sr-only">at least </span>}{{ p.value }}</span
        >
        <span
          class="min-w-0 flex-1 break-words text-xs font-normal tabular-nums text-base-content-muted"
          [attr.title]="p.title"
          data-testid="plan-limit-primary-caption"
          >{{ p.caption }}</span
        >
      }
      @if (status(); as badge) {
        <ptah-plan-limit-badge
          class="shrink-0"
          [badge]="badge"
          data-testid="plan-limit-status"
        />
      }
    </div>
  `,
})
export class PlanLimitMetricComponent {
  /** The card's headline figure; `null` leaves the zone empty but sized. */
  readonly primary = input<PlanLimitPrimaryVm | null>(null);
  /** The card's one worst-state badge, moved here from the header (§1.1). */
  readonly status = input<LimitBadgeVm | null>(null);
  readonly density = input<LimitsDensity>('comfortable');
}
