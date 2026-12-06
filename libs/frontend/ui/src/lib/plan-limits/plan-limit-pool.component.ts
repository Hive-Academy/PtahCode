import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { LimitPoolVm, LimitsDensity } from '@ptah-extension/shared';
import { PlanLimitBadgeComponent } from './plan-limit-badge.component';
import { PlanLimitRowComponent } from './plan-limit-row.component';

let nextPoolId = 0;

/**
 * One model pool (design-spec §5.3): heading with its badges, then every
 * row. A pool without readings shows placeholder rows on an empty track.
 * The pool in use is highlighted, never moved.
 */
@Component({
  selector: 'ptah-plan-limit-pool',
  standalone: true,
  imports: [PlanLimitBadgeComponent, PlanLimitRowComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  styles: `
    .plan-limit-pool--active {
      border-left: 2px solid var(--plan-limit-accent, var(--ptah-gold));
      padding-left: 0.5rem;
    }
  `,
  template: `
    @let p = pool();
    <section
      class="flex min-w-0 flex-col"
      [class.gap-3]="!dense()"
      [class.gap-2]="dense()"
      [class.plan-limit-pool--active]="p.active"
      [attr.role]="p.heading ? 'group' : null"
      [attr.aria-labelledby]="p.heading ? headingId : null"
      data-testid="plan-limit-pool"
      [attr.data-pool]="p.key"
      [attr.data-missing]="p.missing ? '' : null"
      [attr.data-active]="p.active ? '' : null"
    >
      @if (p.heading) {
        <div class="flex min-w-0 items-center justify-between gap-1">
          <span
            [id]="headingId"
            role="heading"
            aria-level="4"
            class="min-w-0 truncate text-[11px] font-medium uppercase tracking-wide"
            [class.text-base-content]="p.active"
            [class.text-base-content-muted]="!p.active"
            data-testid="plan-limit-pool-heading"
          >{{ p.heading }}</span>
          @if (p.badges.length > 0) {
            <span class="flex shrink-0 gap-1">
              @for (badge of p.badges; track badge.id) {
                <ptah-plan-limit-badge [badge]="badge" />
              }
            </span>
          }
        </div>
      }
      @for (row of p.rows; track row.id) {
        <ptah-plan-limit-row [row]="row" [density]="density()" [emphasis]="p.active" />
      } @empty {
        <p class="text-[11px] text-base-content-muted">No windows reported</p>
      }
    </section>
  `,
})
export class PlanLimitPoolComponent {
  readonly pool = input.required<LimitPoolVm>();
  readonly density = input<LimitsDensity>('comfortable');
  protected readonly headingId = `ptah-plan-limit-pool-${++nextPoolId}`;
  protected readonly dense = computed(() => this.density() === 'dense');
}
