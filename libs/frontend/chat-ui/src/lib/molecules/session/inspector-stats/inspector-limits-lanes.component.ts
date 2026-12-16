import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PtahTooltipDirective } from '@ptah-extension/ui';
import { inspectorLimitProviders } from '../plan-limits/inspector-limit-presentation';
import { InspectorLimitsDialsComponent } from '../plan-limits/inspector-limits-dials.component';
import type { ProviderLaneLimitModel, StatsLimitViewModel } from '../plan-limits/stats-limit-view-model.types';
/**
 * The inspector's PLAN LIMITS section (TASK_2026_2492, concept B "Dials",
 * chosen by the user on 2026-12-16 in place of concepts C and D).
 *
 * The section is a grid of provider cells. Each cell draws one ring per limit
 * window and names the provider at its foot, and its own disclosure opens the
 * detail of that provider alone, so the section has no second whole-section
 * state to switch to.
 */
@Component({
  selector: 'ptah-inspector-limits-lanes',
  standalone: true,
  imports: [InspectorLimitsDialsComponent, PtahTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let vm = limits();
    @if (providers().length || vm.refreshNotice) {
      <section class="border-t border-surface-border px-3 py-3" data-inspector-section="limits" aria-labelledby="inspector-plan-limits-heading">
        <div class="mb-1.5 flex items-center justify-between gap-2">
          <h3 id="inspector-plan-limits-heading" tabindex="-1" class="sec-label text-[10.5px] font-semibold uppercase">PLAN LIMITS</h3>
          <div class="flex items-center gap-2 text-[11px] text-base-content-muted">
            <span data-testid="providers-count">{{ providers().length }} {{ providers().length === 1 ? 'provider' : 'providers' }}</span>
            <span
              class="limits-info"
              role="img"
              [attr.aria-label]="legend"
              [ptahTooltip]="legend"
            >i</span>
          </div>
        </div>
        @if (vm.refreshNotice) {
          <p role="status" data-testid="limits-refresh-failed" class="border-l-2 border-info pl-2 text-[11px] text-base-content-muted">{{ vm.refreshNotice }}</p>
        }
        @if (providers().length) {
          <ptah-inspector-limits-dials [providers]="cells()" [sessionId]="sessionId()" />
        }
      </section>
    }
  `,
  styles: `
    :host {
      container-type: inline-size;
      display: block;
    }
    .limits-info {
      display: grid;
      place-items: center;
      width: 14px;
      height: 14px;
      border: 1px solid currentColor;
      border-radius: 50%;
      font-weight: 600;
      line-height: 1;
      cursor: help;
    }
  `,
})
export class InspectorLimitsLanesComponent {
  readonly limits = input.required<StatsLimitViewModel>();
  readonly sessionId = input<string | null>(null);

  protected readonly legend =
    'Dials show percent used per window. A dash means usage is unknown. n/a means no usage source. Select a provider for details.';

  protected readonly providers = computed((): readonly ProviderLaneLimitModel[] => {
    const vm = this.limits();
    // The card is the session row's only body (TASK_2026_2460 C2): the view
    // model builds one for every session, so a row without one has nothing
    // left to render.
    const sessionCard = vm.sessionProviderCard;
    const session: ProviderLaneLimitModel[] = vm.planTiles.length && sessionCard ? [{
      id: 'session-provider', label: vm.sessionProviderLabel ?? 'Session', ownerState: 'single',
      windows: vm.planTiles, message: '', ownerDetails: [],
      accountId: vm.sessionProviderAccountId, source: vm.sessionProviderSource, indicator: vm.indicator,
      card: sessionCard,
    }] : [];
    // A lane on the session's own account reads the same windows: its row
    // would repeat the session row ("Claude · Weekly" twice, M8). Rows are
    // compared by tile id, which holds the owner key and the window key.
    const sessionTileIds = new Set(vm.planTiles.map(tile => tile.id));
    const repeatsSession = (provider: ProviderLaneLimitModel): boolean =>
      session.length > 0 && provider.windows.length > 0
      && provider.windows.every(tile => sessionTileIds.has(tile.id));
    return [...session, ...vm.providerLimits.filter(provider => !repeatsSession(provider)).map(provider => {
      const label = provider.id === 'provider:codex' ? 'Codex' : provider.label;
      // `card.title` is not rendered by the cells, so it is not renamed.
      return { ...provider, label };
    })];
  });

  /** The cells the grid renders; derived once, never twice. */
  protected readonly cells = computed(() =>
    inspectorLimitProviders(this.providers()),
  );
}
