import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
  signal,
} from '@angular/core';
import {
  pickPrimaryRow,
  SELECTED_BADGE,
  USAGE_ONLY_BADGE,
  type LimitsDensity,
} from '@ptah-extension/shared';
import { ChevronDown, Info, LucideAngularModule } from 'lucide-angular';
import { PtahButtonDirective } from '../button/button.directive';
import { PtahTooltipDirective } from '../button/tooltip.directive';
import { PtahStatePanelComponent } from '../foundation/state-panel.component';
import { NativePopoverComponent } from '../native/popover/native-popover.component';
import { ProviderMarkComponent } from '../native/provider-mark/provider-mark.component';
import { PtahDescriptionListComponent } from '../patterns/description-list/description-list.component';
import { PlanLimitBadgeComponent } from './plan-limit-badge.component';
import type { PlanLimitCardAction, PlanLimitCardVm } from './plan-limit-card.types';
import { PlanLimitMetricComponent } from './plan-limit-metric.component';
import { PlanLimitPoolComponent } from './plan-limit-pool.component';
import { PlanLimitRowComponent } from './plan-limit-row.component';
import { PlanLimitUsageRowsComponent } from './plan-limit-usage-rows.component';

let nextCardId = 0;
const DENSE_DETAIL_ITEMS = 8;

/** Analytics presents readable windows as rings. The rail leads with the worst window. */
@Component({
  selector: 'ptah-plan-limit-card',
  standalone: true,
  imports: [
    LucideAngularModule,
    NativePopoverComponent,
    PlanLimitBadgeComponent,
    PlanLimitMetricComponent,
    PlanLimitPoolComponent,
    PlanLimitRowComponent,
    PlanLimitUsageRowsComponent,
    ProviderMarkComponent,
    PtahButtonDirective,
    PtahDescriptionListComponent,
    PtahStatePanelComponent,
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
    /* Bars share a scan column. Ring groups can share a row. */
    .plan-limit-pools {
      display: grid;
      gap: var(--ptah-space-3, 0.75rem);
      grid-template-columns: minmax(0, 1fr);
    }
    .plan-limit-pools[hidden] {
      display: none;
    }
    .plan-limit-pools--rings {
      grid-template-columns: repeat(auto-fit, minmax(min(100%, calc(var(--ptah-ring-size-lg, 6rem) + var(--ptah-space-3, 0.75rem))), 1fr));
    }
    .plan-limit-card--quiet {
      border: var(--ptah-border-width) dashed var(--ptah-border-color-strong);
      background: transparent;
    }
    .plan-limit-pools:not(.plan-limit-pools--rings) > * + * {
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
      [class.surface-1]="!dense() && !quiet()"
      [class.plan-limit-card--quiet]="quiet()"
      [class.rounded-ptah-surface]="!dense()"
      [class.p-ptah-surface]="!dense()"
      [style.--plan-limit-accent]="accent()"
      [attr.aria-labelledby]="titleId"
      data-testid="plan-limit-card"
      [attr.data-provider]="c.providerId"
    >
      <header class="plan-limit-header flex min-w-0 flex-wrap items-start gap-2">
        @if (dense()) {
          <span class="plan-limit-accent-dot mt-1.5 shrink-0" aria-hidden="true"></span>
        }
        <ptah-provider-mark [providerId]="c.providerId" size="sm" aria-hidden="true" class="mt-px" />
        <div class="flex min-w-0 flex-1 basis-24 flex-col">
          <div class="flex min-w-0 items-center gap-1.5">
            <span
              [id]="titleId"
              class="min-w-0 break-words text-sm font-semibold"
              [attr.title]="c.title"
              data-testid="plan-limit-title"
            >{{ c.title }}</span>
            @if (dense() && c.accountChip) {
              <span class="account-chip shrink-0 text-xs font-normal text-base-content-muted">{{ c.accountChip }}</span>
            }
          </div>
          @if (!dense() && c.accountLine) {
            <span class="min-w-0 break-words text-xs font-normal text-base-content-muted" [attr.title]="c.accountLine" data-testid="plan-limit-account">{{ c.accountLine }}</span>
          }
        </div>
        <div class="flex min-w-0 flex-wrap items-center justify-end gap-1" data-testid="plan-limit-header-badges">
          @if (c.selected && !dense()) {
            <ptah-plan-limit-badge [badge]="selectedBadge" />
          }
          @if (headerStatus(); as badge) {
            <span data-testid="plan-limit-primary">
              <ptah-plan-limit-badge [badge]="badge" data-testid="plan-limit-status" />
            </span>
          }
        </div>
      </header>

      @if (showMetric()) {
        <ptah-plan-limit-metric
          [primary]="c.primary"
          [status]="statusBadge()"
          [density]="density()"
        />
      }

      @if (c.usageOnly || c.pools.length > 0 || c.notice) {
        <div class="plan-limit-body">
          @if (c.usageOnly; as usage) {
            @if (emptyApiUsage()) {
              <ptah-state-panel
                data-testid="plan-limit-usage-empty"
                state="empty"
                density="compact"
                body="No usage recorded yet"
              />
            }
            <ptah-plan-limit-usage-rows
              [usage]="usage"
              [cardTitle]="c.title"
              [density]="density()"
              [reasonClamped]="c.notice !== usage.reason"
            />
          } @else if (c.pools.length > 0) {
            @if (dense()) {
              @if (primaryRow(); as row) {
                <ptah-plan-limit-row
                  data-testid="plan-limit-headline-row"
                  [row]="row"
                  density="dense"
                  [adjacentStatus]="true"
                  [statusOverride]="c.status"
                  [valueOverride]="c.primary?.value ?? null"
                  [labelOverride]="primaryRowLabel()"
                />
              } @else {
                <div class="flex min-w-0 flex-wrap items-center gap-2 text-xs" data-testid="plan-limit-headline-row">
                  <div class="h-2 min-w-0 flex-1 rounded-full bg-[var(--ptah-border-color-strong)]"
                    role="img" [attr.aria-label]="c.primary?.ariaText ?? 'No reading'"></div>
                  <span class="font-semibold">{{ c.primary?.value ?? '—' }}</span>
                  <span>{{ c.primary?.caption ?? 'No reading' }}</span>
                  @if (c.status; as badge) {
                    <ptah-plan-limit-badge [badge]="badge" data-testid="plan-limit-status" />
                  }
                </div>
              }
              @if (windowCount() > 0) {
                <button type="button"
                  class="flex items-center gap-1 self-start text-xs font-semibold focus-visible:outline focus-visible:outline-base-content"
                  [attr.aria-controls]="bodyId"
                  [attr.aria-expanded]="expanded()"
                  (click)="expanded.set(!expanded())"
                >
                  All windows ({{ windowCount() }})
                  <lucide-angular [img]="chevron" class="size-3 motion-safe:transition-transform"
                    [class.rotate-180]="expanded()" aria-hidden="true" />
                </button>
              }
            }
            @if (!dense() || windowCount() > 0) {
              <div class="plan-limit-pools" [id]="bodyId" [hidden]="dense() && !expanded()"
                [class.plan-limit-pools--rings]="rings()">
                @for (pool of c.pools; track pool.key) {
                  <ptah-plan-limit-pool [pool]="pool" [density]="density()" [layout]="rings() ? 'rings' : 'bars'" />
                }
              </div>
            }
          }
          @if (c.notice && c.notice !== c.usageOnly?.reason) {
            <p class="flex items-start gap-1 text-xs font-normal" data-testid="plan-limit-notice">
              <lucide-angular [img]="InfoIcon" class="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span class="min-w-0 break-words">{{ c.notice }}</span>
            </p>
          }
        </div>
      }

      @if (!railEmpty()) {
        <footer class="plan-limit-footer mt-auto flex min-w-0 items-center gap-2">
          @if (dense()) {
            <span class="min-w-0 break-words text-xs text-base-content-muted">
              @if (c.sourceBadge; as source) {
                <span data-testid="plan-limit-source" [attr.title]="source.title">{{ source.text }}</span>
              }
              @if (c.sourceBadge && c.updatedText) { · }
              @if (c.updatedText) {
                <span data-testid="plan-limit-updated" [attr.title]="c.updatedTitle">{{ c.updatedText }}</span>
              }
            </span>
          } @else {
            @if (c.sourceBadge; as source) {
              <ptah-plan-limit-badge [badge]="source" data-testid="plan-limit-source" />
            }
            @if (c.updatedText) {
              <span class="min-w-0 truncate text-xs font-normal text-base-content-muted" [attr.title]="c.updatedTitle" data-testid="plan-limit-updated">{{ c.updatedText }}</span>
            }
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
  readonly layout = input<'bars' | 'rings'>('bars');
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

  protected readonly chevron = ChevronDown;
  protected readonly bodyId = this.titleId + '-windows';
  protected readonly expanded = signal(false);
  protected readonly rings = computed(() => !this.dense() && this.layout() === 'rings');
  protected readonly primaryRow = computed(() => pickPrimaryRow(this.vm().pools));
  /**
   * A multi-pool card's headline row names its own pool (finding 1,
   * code-logic-review.md): without it, a figure from the fallback pool reads
   * next to a status badge that names a different, exhausted pool.
   */
  protected readonly primaryRowLabel = computed(() => {
    const row = this.primaryRow();
    const pools = this.vm().pools;
    if (!row || pools.length <= 1) return null;
    const pool = pools.find((candidate) => candidate.rows.includes(row));
    const poolName = pool?.shortLabel ?? pool?.heading ?? null;
    return poolName ? `${row.label} · ${poolName}` : null;
  });
  protected readonly windowCount = computed(() => this.vm().pools.reduce((total, pool) => {
    const real = pool.rows.filter(row => row.state !== 'placeholder').length;
    // A wholly unreadable group folds to a single summary. Missing pools count for nothing.
    if (!real || pool.missing) return total;
    return total + (pool.readableRows.length ? real : Number(!!pool.unreadable));
  }, 0));

  protected readonly emptyApiUsage = computed(() => {
    const { primary, usageOnly, pools } = this.vm();
    // apiKeyUsageOnly preserves this summary prefix for both API connections
    // and legacy spend, including unavailable and zero-spend snapshots.
    return !pools.length && !!usageOnly?.summary.startsWith('API key · ') &&
      !usageOnly.cells.length && !usageOnly.spendRows?.length && (!primary || primary.muted);
  });
  private readonly hasRealUsageEvidence = computed(() => {
    const primary = this.vm().primary;
    const usage = this.vm().usageOnly;
    // A muted 'Not priced' can still be today's promoted spend alongside older periods.
    return this.emptyApiUsage() ||
      (primary !== null && (!primary.muted || !!usage?.spendRows?.length || !!usage?.cells.length));
  });
  protected readonly quiet = computed(() => this.rings() && !!this.vm().usageOnly &&
    !this.vm().pools.length && this.hasRealUsageEvidence());
  protected readonly showMetric = computed(() => {
    const card = this.vm();
    if (this.emptyApiUsage()) return false;
    if (this.railEmpty()) return !!card.primary || !!card.status;
    if (card.pools.length) {
      return !this.dense() && !(this.rings() && card.pools.some(pool => pool.readableRows.length));
    }
    return (!this.rings() && !this.dense()) || this.hasRealUsageEvidence();
  });
  protected readonly headerStatus = computed(() => {
    // The metric zone shows its own status badge (`statusBadge()` below) once
    // it renders, so the header must not repeat it. Empty API tiles keep
    // the badge here instead. Repeating the badge duplicated both
    // `plan-limit-primary` and `plan-limit-status` test ids
    // (code-logic-review.md finding 11).
    if (this.showMetric() || (this.dense() && this.vm().pools.length)) return null;
    return this.statusBadge();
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
    const row = this.primaryRow();
    if (row?.detail && !details.some(item => item.includes(row.detail))) {
      details.unshift(row.stripes ? `Estimated · ${row.detail}` : row.detail);
    }
    return (headline ? [headline, ...details] : details).join(' · ');
  });
}
