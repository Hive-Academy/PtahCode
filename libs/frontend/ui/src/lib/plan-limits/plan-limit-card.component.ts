import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import {
  SELECTED_BADGE,
  USAGE_ONLY_BADGE,
  type LimitsDensity,
} from '@ptah-extension/shared';
import { Info, LucideAngularModule } from 'lucide-angular';
import { PtahButtonDirective } from '../button/button.directive';
import { PtahTooltipDirective } from '../button/tooltip.directive';
import { NativePopoverComponent } from '../native/popover/native-popover.component';
import { ProviderMarkComponent } from '../native/provider-mark/provider-mark.component';
import { PtahDescriptionListComponent } from '../patterns/description-list/description-list.component';
import { PlanLimitBadgeComponent } from './plan-limit-badge.component';
import type { PlanLimitCardAction, PlanLimitCardVm } from './plan-limit-card.types';
import { PlanLimitMetricComponent } from './plan-limit-metric.component';
import { PlanLimitPoolComponent } from './plan-limit-pool.component';
import { PlanLimitUsageRowsComponent } from './plan-limit-usage-rows.component';

let nextCardId = 0;
const DENSE_DETAIL_ITEMS = 8;

/**
 * Plan-limit card (design-spec §1): one anatomy for every provider class and
 * both densities, in four zones that are never reordered and are omitted
 * only by the empty rail card described below.
 *
 * 1. Header: provider mark, name, account line or chip, `Selected`.
 * 2. Metric: the worst window's percent as the card's one large number, with
 *    the worst-state badge beside it (§1.1, §2.2).
 * 3. Body: every pool and window, or the usage-only rows; the notice last.
 * 4. Footer: card source, observation age, and the Details popover.
 *
 * `density="dense"` is the chat-sidebar form: the same four zones, smaller
 * gaps and fewer meta lines (§8), with no reserved zone heights. A dense
 * card with nothing to show is the one exception to the four zones: it is
 * its header and its notice line (F8). It carries no surface chrome of its own
 * because the rail wraps it in the block-shadow container of TASK_2026_2451.
 */
@Component({
  selector: 'ptah-plan-limit-card',
  standalone: true,
  imports: [
    LucideAngularModule,
    NativePopoverComponent,
    PlanLimitBadgeComponent,
    PlanLimitMetricComponent,
    PlanLimitPoolComponent,
    PlanLimitUsageRowsComponent,
    ProviderMarkComponent,
    PtahButtonDirective,
    PtahDescriptionListComponent,
    PtahTooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  styles: `
    .plan-limit-card {
      container-type: inline-size;
      border-left: 3px solid var(--plan-limit-accent, var(--surface-border));
      gap: var(--ptah-space-3, 0.75rem);
    }
    .plan-limit-card--dense {
      border-left: 0;
      gap: var(--ptah-space-2, 0.5rem);
    }
    /* Fixed zone heights keep sibling cards of one Analytics grid row on the
       same baseline down to their first bar (§5.3): a missing account line or
       a missing badge must not lift the rows of that card. The rail stacks
       its cards in one column, so there is no row to line up: dense zones
       size to their content and reserve no height (F8). */
    .plan-limit-card:not(.plan-limit-card--dense) .plan-limit-header {
      min-height: 2.25rem;
    }
    .plan-limit-body {
      display: flex;
      min-width: 0;
      flex-direction: column;
      gap: var(--ptah-space-3, 0.75rem);
    }
    .plan-limit-card--dense .plan-limit-body {
      gap: var(--ptah-space-2, 0.5rem);
    }
    /* One column at every width (§P6): a pooled provider is as wide as every
       other card, so bars stay on one scan column across the grid. */
    .plan-limit-pools {
      display: grid;
      gap: var(--ptah-space-3, 0.75rem);
      grid-template-columns: minmax(0, 1fr);
    }
    .plan-limit-pools > * + * {
      border-top: 1px solid var(--surface-border);
      padding-top: var(--ptah-space-3, 0.75rem);
    }
    .plan-limit-card--dense .plan-limit-pools {
      gap: var(--ptah-space-2, 0.5rem);
    }
    .plan-limit-card--dense .plan-limit-pools > * + * {
      padding-top: var(--ptah-space-2, 0.5rem);
    }
    .plan-limit-footer {
      padding-top: var(--ptah-space-2, 0.5rem);
      border-top: 1px solid var(--surface-border);
    }
    .plan-limit-card:not(.plan-limit-card--dense) .plan-limit-footer {
      min-height: 1.75rem;
    }
    .plan-limit-accent-dot {
      width: 6px;
      height: 6px;
      border-radius: 9999px;
      background: var(--plan-limit-accent, var(--surface-border-strong));
    }
    .account-chip {
      border-radius: 9999px;
      padding: 0 0.3rem;
      line-height: 1rem;
      background: color-mix(in srgb, currentColor 7%, transparent);
    }
  `,
  template: `
    @let c = vm();
    <article
      class="plan-limit-card flex h-full min-w-0 flex-col"
      [class.plan-limit-card--dense]="dense()"
      [class.surface-1]="!dense()"
      [class.rounded-ptah-surface]="!dense()"
      [class.p-ptah-surface]="!dense()"
      [style.--plan-limit-accent]="accent()"
      [attr.aria-labelledby]="titleId"
      data-testid="plan-limit-card"
      [attr.data-provider]="c.providerId"
    >
      <header class="plan-limit-header flex min-w-0 items-start gap-2">
        @if (dense()) {
          <span class="plan-limit-accent-dot mt-1.5 shrink-0" aria-hidden="true"></span>
        }
        <ptah-provider-mark [providerId]="c.providerId" size="sm" aria-hidden="true" class="mt-px" />
        <div class="flex min-w-0 flex-1 flex-col">
          <div class="flex min-w-0 items-center gap-1.5">
            <span
              [id]="titleId"
              class="min-w-0 truncate text-sm font-semibold"
              [attr.title]="c.title"
              data-testid="plan-limit-title"
            >{{ c.title }}</span>
            @if (dense() && c.accountChip) {
              <span class="account-chip shrink-0 text-xs font-normal text-base-content-muted">{{ c.accountChip }}</span>
            }
          </div>
          @if (!dense() && c.accountLine) {
            <span class="truncate text-xs font-normal text-base-content-muted" [attr.title]="c.accountLine" data-testid="plan-limit-account">{{ c.accountLine }}</span>
          }
        </div>
        <div class="flex shrink-0 flex-wrap items-center justify-end gap-1" data-testid="plan-limit-header-badges">
          @if (c.selected && !dense()) {
            <ptah-plan-limit-badge [badge]="selectedBadge" />
          }
        </div>
      </header>

      <!-- A rail card with nothing to show (F8) is the header and one notice
           line. It keeps Zone 2 only for a real figure or badge, such as an
           owner-level limit hit, and has no footer. -->
      @if (!railEmpty() || c.primary || statusBadge()) {
        <ptah-plan-limit-metric
          [primary]="c.primary"
          [status]="statusBadge()"
          [density]="density()"
        />
      }

      @if (c.usageOnly || c.pools.length > 0 || c.notice) {
        <div class="plan-limit-body">
          @if (c.usageOnly; as usage) {
            <ptah-plan-limit-usage-rows
              [usage]="usage"
              [cardTitle]="c.title"
              [density]="density()"
            />
          } @else if (c.pools.length > 0) {
            <div class="plan-limit-pools">
              @for (pool of c.pools; track pool.key) {
                <ptah-plan-limit-pool [pool]="pool" [density]="density()" />
              }
            </div>
          }
          @if (c.notice) {
            <p class="flex items-start gap-1 text-xs font-normal" data-testid="plan-limit-notice">
              <lucide-angular [img]="InfoIcon" class="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span class="min-w-0 break-words">{{ c.notice }}</span>
            </p>
          }
        </div>
      }

      @if (!railEmpty()) {
        <footer class="plan-limit-footer mt-auto flex min-w-0 items-center gap-2">
          @if (c.sourceBadge; as source) {
            <ptah-plan-limit-badge [badge]="source" data-testid="plan-limit-source" />
          }
          @if (c.updatedText) {
            <span class="min-w-0 truncate text-xs font-normal text-base-content-muted" [attr.title]="c.updatedTitle" data-testid="plan-limit-updated">{{ c.updatedText }}</span>
          }
          <span class="ml-auto flex shrink-0 items-center gap-1">
            @if (dense()) {
              @if (denseDetails()) {
                <span
                  class="inline-flex size-4 items-center justify-center rounded text-base-content-muted focus-visible:outline focus-visible:outline-base-content"
                  tabindex="0"
                  role="img"
                  [attr.aria-label]="denseDetails()"
                  [ptahTooltip]="denseDetails()"
                  data-testid="plan-limit-info"
                ><lucide-angular [img]="InfoIcon" class="size-3" aria-hidden="true" /></span>
              }
            } @else {
              @if (c.action; as act) {
                <button type="button" ptahButton variant="ghost" size="xs" data-testid="plan-limit-action" (click)="action.emit(act)">
                  {{ act.label }}
                </button>
              }
              @if (c.details.length > 0) {
                <ptah-native-popover
                  [isOpen]="detailsOpen()"
                  placement="bottom"
                  [hasBackdrop]="true"
                  backdropClass="transparent"
                  (closed)="detailsOpen.set(false)"
                  (backdropClicked)="detailsOpen.set(false)"
                >
                  <button
                    trigger
                    type="button"
                    ptahButton
                    variant="ghost"
                    size="xs"
                    [attr.aria-expanded]="detailsOpen()"
                    data-testid="plan-limit-details"
                    (click)="detailsOpen.set(!detailsOpen())"
                  >Details</button>
                  <div content class="w-[26rem] max-w-[calc(100vw-2rem)] p-1 text-xs" data-testid="plan-limit-details-panel">
                    <ptah-description-list
                      [items]="c.details"
                      density="compact"
                      [ariaLabel]="c.title + ' limit details'"
                    />
                  </div>
                </ptah-native-popover>
              }
            }
          </span>
        </footer>
      }
    </article>
  `,
})
export class PlanLimitCardComponent {
  readonly vm = input.required<PlanLimitCardVm>();
  readonly density = input<LimitsDensity>('comfortable');
  /** Provider accent colour (CSS value); decorative only. */
  readonly accent = input<string | null>(null);
  readonly action = output<PlanLimitCardAction>();

  protected readonly InfoIcon = Info;
  protected readonly titleId = `ptah-plan-limit-card-${++nextCardId}`;
  protected readonly detailsOpen = signal(false);
  protected readonly dense = computed(() => this.density() === 'dense');

  /**
   * A rail card with no window, no usage body, and nothing for the footer
   * either (F8). The rail stacks its cards, so an empty body band and a
   * footer that holds one icon are dead space there: the card collapses to
   * its header and its notice line. A card that still carries a source badge
   * or an observation age keeps its footer, even with no pools and no usage
   * body. The Analytics grid keeps the four zones, so sibling cards stay
   * aligned.
   */
  protected readonly railEmpty = computed(() => {
    const card = this.vm();
    return this.dense() && card.pools.length === 0 && !card.usageOnly
      && !card.sourceBadge && !card.updatedText;
  });

  protected readonly selectedBadge = SELECTED_BADGE;

  /**
   * The one badge of Zone 2 (§1.1). A usage-only card has no window state, so
   * it shows `Usage only` in the same slot: every card class puts the same
   * kind of thing in the same place.
   */
  protected readonly statusBadge = computed(() => {
    const card = this.vm();
    return card.status ?? (card.usageOnly ? USAGE_ONLY_BADGE : null);
  });

  /**
   * Dense tooltip: the headline reading first, then the owner details. Dense
   * has no Details popover, so this is where the card's full provenance
   * lives.
   */
  protected readonly denseDetails = computed(() => {
    const card = this.vm();
    const details = card.details
      .slice(0, DENSE_DETAIL_ITEMS)
      .map((item) => `${item.term}: ${item.value}`);
    // A usage-only card's one-line digest ("Usage only · $0.0123 · 14.2k
    // tok") is the headline a usage card has instead of a percent, so it
    // leads the tooltip the way `ariaText` leads a limit card's.
    const headline = card.usageOnly?.summary || card.primary?.ariaText;
    return (headline ? [headline, ...details] : details).join(' · ');
  });
}
