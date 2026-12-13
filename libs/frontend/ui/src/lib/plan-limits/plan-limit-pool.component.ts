import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { LimitPoolVm, LimitsDensity } from '@ptah-extension/shared';
import { PtahTooltipDirective } from '../button/tooltip.directive';
import { PlanLimitBadgeComponent } from './plan-limit-badge.component';
import { PlanLimitRowComponent } from './plan-limit-row.component';

let nextPoolId = 0;

/**
 * One model pool (design-spec §5.3): heading with its badges, then the rows
 * that have a reading. The windows with no reading, a passed reset or no
 * application right now are folded into one muted line at the end, which
 * names them in its tooltip. The pool in use is highlighted, never moved.
 */
@Component({
  selector: 'ptah-plan-limit-pool',
  standalone: true,
  imports: [PlanLimitBadgeComponent, PlanLimitRowComponent, PtahTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  styles: `
    .plan-limit-pool--active {
      border-left: 2px solid var(--plan-limit-accent, var(--ptah-gold));
      padding-left: 0.5rem;
    }
    /* One gap token for heading-to-row and row-to-row, so every row of every
       pool sits on the same pitch (design-spec §5.1). */
    .plan-limit-pool {
      gap: var(--ptah-space-3, 0.75rem);
    }
    .plan-limit-pool--dense {
      gap: var(--ptah-space-2, 0.5rem);
    }
  `,
  template: `
    @let p = pool();
    <section
      class="plan-limit-pool flex min-w-0 flex-col"
      [class.plan-limit-pool--dense]="dense()"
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
            class="min-w-0 truncate text-xs font-semibold"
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
      @for (row of p.readableRows; track row.id) {
        <ptah-plan-limit-row [row]="row" [density]="density()" [emphasis]="p.active" />
      }
      @if (p.unreadable; as unread) {
        <p
          class="min-w-0 truncate text-xs font-normal text-base-content-muted focus-visible:outline focus-visible:outline-base-content"
          tabindex="0"
          [attr.aria-label]="unread.text + '. ' + unread.title"
          [ptahTooltip]="unread.title"
          data-testid="plan-limit-unreadable"
        >{{ unread.text }}</p>
      }
      @if (p.readableRows.length === 0 && !p.unreadable) {
        <p class="text-xs font-normal text-base-content-muted">No windows reported</p>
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
