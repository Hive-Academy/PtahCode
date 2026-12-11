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
import { PlanLimitPoolComponent } from './plan-limit-pool.component';

let nextCardId = 0;
const DENSE_DETAIL_ITEMS = 8;

/**
 * Plan-limit card (design-spec §5): identity header with one worst-state
 * badge, every pool and window (never capped), or a usage-only body, then a
 * footer with the card source, observation age and a Details popover.
 * `density="dense"` is the flat chat-sidebar form: footer folded into the
 * header, details in a tooltip.
 */
@Component({
  selector: 'ptah-plan-limit-card',
  standalone: true,
  imports: [
    LucideAngularModule,
    NativePopoverComponent,
    PlanLimitBadgeComponent,
    PlanLimitPoolComponent,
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
    }
    .plan-limit-card--dense {
      border-left: 0;
    }
    .plan-limit-pools {
      display: grid;
      gap: var(--ptah-gap-group, 1rem);
      grid-template-columns: minmax(0, 1fr);
    }
    .plan-limit-pools > * + * {
      border-top: 1px solid var(--surface-border);
      padding-top: var(--ptah-gap-field, 0.75rem);
    }
    @container (min-width: 40rem) {
      .plan-limit-pools--wide { grid-template-columns: 1fr 1fr; }
      .plan-limit-pools--wide > * + * { border-top: 0; padding-top: 0; }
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
      font-size: 10px;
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
      [class.gap-3]="!dense()"
      [class.gap-2]="dense()"
      [style.--plan-limit-accent]="accent()"
      [attr.aria-labelledby]="titleId"
      data-testid="plan-limit-card"
      [attr.data-provider]="c.providerId"
    >
      <header class="flex min-w-0 items-start gap-2">
        @if (dense()) {
          <span class="plan-limit-accent-dot mt-1.5 shrink-0" aria-hidden="true"></span>
        }
        <ptah-provider-mark [providerId]="c.providerId" size="sm" aria-hidden="true" class="mt-px" />
        <div class="flex min-w-0 flex-1 flex-col">
          <div class="flex min-w-0 items-center gap-1.5">
            <span
              [id]="titleId"
              class="min-w-0 truncate text-sm font-semibold"
              [class.text-xs]="dense()"
              [attr.title]="c.title"
              data-testid="plan-limit-title"
            >{{ c.title }}</span>
            @if (dense() && c.accountChip) {
              <span class="account-chip shrink-0 font-mono text-base-content-muted">{{ c.accountChip }}</span>
            }
          </div>
          @if (!dense() && c.accountLine) {
            <span class="truncate text-xs text-base-content-muted" [attr.title]="c.accountLine" data-testid="plan-limit-account">{{ c.accountLine }}</span>
          }
        </div>
        <div class="flex shrink-0 flex-wrap items-center justify-end gap-1" data-testid="plan-limit-header-badges">
          @if (c.selected && !dense()) {
            <ptah-plan-limit-badge [badge]="selectedBadge" />
          }
          @if (c.usageOnly && !c.status) {
            <ptah-plan-limit-badge [badge]="usageOnlyBadge" />
          }
          @if (c.status; as status) {
            <ptah-plan-limit-badge [badge]="status" data-testid="plan-limit-status" />
          }
          @if (dense()) {
            @if (c.sourceBadge; as source) {
              <ptah-plan-limit-badge [badge]="source" />
            }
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
          }
        </div>
      </header>

      @if (c.notice) {
        <p class="flex items-start gap-1 text-xs" data-testid="plan-limit-notice">
          <lucide-angular [img]="InfoIcon" class="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span class="min-w-0 break-words">{{ c.notice }}</span>
        </p>
      }

      @if (c.usageOnly; as usage) {
        @if (dense()) {
          <p class="truncate text-[11px] text-base-content-muted tabular-nums" [attr.title]="usage.reason" data-testid="plan-limit-usage-only">{{ usage.summary }}</p>
        } @else {
          <div class="flex flex-col gap-2" data-testid="plan-limit-usage-only">
            <p class="flex items-start gap-1 text-xs text-base-content-muted">
              <lucide-angular [img]="InfoIcon" class="mt-0.5 size-3 shrink-0" aria-hidden="true" />
              <span class="min-w-0">{{ usage.reason }}</span>
            </p>
            @if (usage.cells.length > 0) {
              <dl class="grid grid-cols-[repeat(auto-fit,minmax(5.5rem,1fr))] gap-2">
                @for (cell of usage.cells; track cell.key) {
                  <div class="flex min-w-0 flex-col">
                    <dt class="text-[11px] text-base-content-muted">{{ cell.label }}</dt>
                    <dd class="text-sm font-semibold tabular-nums" [class.text-base-content-muted]="cell.muted" [class.font-normal]="cell.muted">{{ cell.value }}</dd>
                    @if (cell.caption) {
                      <dd class="text-[11px] text-base-content-muted">{{ cell.caption }}</dd>
                    }
                  </div>
                }
              </dl>
            }
            @if (usage.spendRows; as rows) {
              @if (rows.length > 0) {
                <table class="w-full text-[11px] tabular-nums" data-testid="plan-limit-spend">
                  <caption class="sr-only">{{ c.title }} API-key spend by period</caption>
                  <thead class="text-base-content-muted">
                    <tr>
                      <th scope="col" class="pb-1 text-left font-normal">Period</th>
                      <th scope="col" class="pb-1 text-right font-normal">Cost</th>
                      <th scope="col" class="pb-1 text-right font-normal">Input</th>
                      <th scope="col" class="pb-1 text-right font-normal">Output</th>
                      <th scope="col" class="pb-1 text-right font-normal">Cache read</th>
                      <th scope="col" class="pb-1 text-right font-normal">Cache write</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (row of rows; track row.key) {
                      <tr [attr.data-period]="row.key">
                        <th scope="row" class="text-left font-normal text-base-content-muted">{{ row.label }}</th>
                        <td
                          class="text-right text-sm font-semibold"
                          [class.text-base-content-muted]="row.costMuted"
                          [class.font-normal]="row.costMuted"
                          [attr.title]="row.costTitle"
                          data-testid="plan-limit-spend-cost"
                        >@if (row.lowerBound) {<span aria-hidden="true">≥ </span><span class="sr-only">at least </span>}{{ row.cost }}</td>
                        <td class="text-right">{{ row.inputTokens }}</td>
                        <td class="text-right">{{ row.outputTokens }}</td>
                        <td class="text-right">{{ row.cacheReadTokens }}</td>
                        <td class="text-right">{{ row.cacheWriteTokens }}</td>
                      </tr>
                    }
                  </tbody>
                </table>
              }
            }
            @if (usage.spendNote) {
              <p class="text-[11px] text-base-content-muted" data-testid="plan-limit-spend-note">{{ usage.spendNote }}</p>
            }
          </div>
        }
      } @else if (c.pools.length > 0) {
        <div class="plan-limit-pools" [class.plan-limit-pools--wide]="c.wide && !dense()" [class.gap-2]="dense()">
          @for (pool of c.pools; track pool.key) {
            <ptah-plan-limit-pool [pool]="pool" [density]="density()" />
          }
        </div>
      }

      @if (dense()) {
        @if (c.updatedText) {
          <span class="text-[11px] text-base-content-muted" [attr.title]="c.updatedTitle" data-testid="plan-limit-updated">{{ c.updatedText }}</span>
        }
      } @else {
        <footer class="mt-auto flex min-w-0 items-center gap-2 border-t border-[var(--surface-border)] pt-2">
          @if (c.sourceBadge; as source) {
            <ptah-plan-limit-badge [badge]="source" data-testid="plan-limit-source" />
          }
          @if (c.updatedText) {
            <span class="min-w-0 truncate text-xs text-base-content-muted" [attr.title]="c.updatedTitle" data-testid="plan-limit-updated">{{ c.updatedText }}</span>
          }
          <span class="ml-auto flex shrink-0 items-center gap-1">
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

  protected readonly selectedBadge = SELECTED_BADGE;
  protected readonly usageOnlyBadge = USAGE_ONLY_BADGE;

  /** Dense tooltip text: owner details folded into one string. */
  protected readonly denseDetails = computed(() =>
    this.vm()
      .details.slice(0, DENSE_DETAIL_ITEMS)
      .map((item) => `${item.term}: ${item.value}`)
      .join(' · '),
  );
}
