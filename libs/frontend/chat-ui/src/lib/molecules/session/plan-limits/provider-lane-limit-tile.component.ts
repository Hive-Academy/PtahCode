import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PlanLimitCardComponent } from '@ptah-extension/ui';
import type { ProviderLaneLimitModel } from './stats-limit-view-model.types';

/**
 * One provider of the inspector's plan-limit rail: the shared dense card, and
 * below it the tiles that are not plan windows (credits, individual allowance,
 * local usage).
 *
 * TASK_2026_2460 (decision C2) retired the hand-written `.provider-card`
 * fallback this component used to render for a provider without a card view
 * model. `providerLimitCardVm` accepts a snapshot-less provider, so the view
 * model now builds a card for every provider and one rail shows one anatomy:
 * the reason, the "not tracked" line and the account are the card's own
 * notice, account chip and badges.
 */
@Component({
  selector: 'ptah-provider-lane-limit-tile',
  standalone: true,
  imports: [NgTemplateOutlet, PlanLimitCardComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let p = provider();
    <div class="plan-limit-block grid min-w-0 gap-1">
      <ptah-plan-limit-card class="block min-w-0" [vm]="p.card" density="dense" [attr.data-provider-id]="p.id" />
      <!-- Credits, individual allowance and local usage are not windows; keep them below the card. -->
      <ng-container [ngTemplateOutlet]="extraTiles" [ngTemplateOutletContext]="{ $implicit: cardExtraTiles() }" />
    </div>
    <ng-template #extraTiles let-tiles>
      @for (tile of tiles; track tile.id) {
        <div class="text-xs text-base-content-muted" [attr.data-tile-id]="tile.id" data-testid="plan-extra-tile">
          <div class="flex flex-wrap items-baseline justify-between gap-x-2">
            <span>{{ tile.label }}</span>
            <span class="font-semibold tabular-nums">{{ tile.value }}</span>
          </div>
          @if (tile.chip; as chip) {
            @if (chip.text !== tile.value) { <p>{{ chip.text }}</p> }
          }
          @if (tile.resetLine) { <p>{{ tile.resetLine }}</p> }
          @for (line of tile.detailLines; track $index) {
            @if (line !== tile.value) { <p class="break-words">{{ line }}</p> }
          }
        </div>
      }
    </ng-template>
  `,
  styles: `
    .plan-limit-block {
      border-radius: var(--ptah-card-radius-inset);
      padding: var(--ptah-space-2);
      background: var(--surface-block-fill);
      border: var(--ptah-border-width) solid var(--elev-block-ink);
      box-shadow: var(--elev-block-shadow-sm);
      transition: background-color var(--ptah-duration-fast) var(--ptah-ease-standard),
                  border-color var(--ptah-duration-fast) var(--ptah-ease-standard),
                  box-shadow var(--ptah-duration-fast) var(--ptah-ease-standard);
    }
    .plan-limit-block:hover {
      background: var(--surface-block-fill-hover);
    }
    .plan-limit-block:has(:focus-visible) {
      border-color: var(--elev-block-ink-strong);
      box-shadow: var(--elev-block-shadow-strong-sm);
    }
    @media (prefers-reduced-motion: reduce) {
      .plan-limit-block { transition: none; }
    }
    /* Last in the block, and it names :hover explicitly: a plain \`.plan-limit-block\` selector here
       has lower specificity than \`.plan-limit-block:hover\` above, so hover would otherwise restore
       the wash for exactly the user who asked for an opaque surface. Equal specificity + later
       source order wins instead. */
    @media (prefers-reduced-transparency: reduce), (prefers-contrast: more) {
      .plan-limit-block,
      .plan-limit-block:hover { background: var(--surface-2); }
    }
  `,
})
export class ProviderLaneLimitTileComponent {
  readonly provider = input.required<ProviderLaneLimitModel>();
  private readonly otherTiles = computed(() => this.provider().windows.filter(tile =>
    tile.kind !== 'window' && !tile.unavailableReason));
  /**
   * The dense card already shows windows, limit-hit evidence, cooldown and
   * status as its notice. Only allowance (credits, individual allowance) and
   * local-usage tiles have no place in it, so they stay below the card.
   */
  protected readonly cardExtraTiles = computed(() => this.otherTiles().filter(tile =>
    tile.kind === 'local-usage' || tile.id.startsWith('plan-allowance:')));
}
