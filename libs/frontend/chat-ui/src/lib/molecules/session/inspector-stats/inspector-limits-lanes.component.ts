import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { ProviderLaneLimitTileComponent } from '../plan-limits/provider-lane-limit-tile.component';
import type { ProviderLaneLimitModel, StatsLimitViewModel } from '../plan-limits/stats-limit-view-model.types';

@Component({
  selector: 'ptah-inspector-limits-lanes',
  standalone: true,
  imports: [ProviderLaneLimitTileComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let vm = limits();
    @if (providers().length || vm.refreshNotice) {
      <section class="border-t border-surface-border px-3 py-3" data-inspector-section="limits" aria-labelledby="inspector-plan-limits-heading">
        <div class="mb-1.5 flex items-center justify-between gap-2">
          <h3 id="inspector-plan-limits-heading" tabindex="-1" class="sec-label text-[10.5px] font-semibold uppercase">PLAN LIMITS</h3>
          <span data-testid="providers-count" class="text-[10.5px] text-base-content-muted">{{ providers().length }} {{ providers().length === 1 ? 'provider' : 'providers' }}</span>
        </div>
        @if (vm.refreshNotice) {
          <p role="status" data-testid="limits-refresh-failed" class="border-l-2 border-info pl-2 text-[11px] text-base-content-muted">{{ vm.refreshNotice }}</p>
        }
        <div class="grid gap-2">
          @for (provider of providers(); track provider.id) {
            <ptah-provider-lane-limit-tile [provider]="provider" />
          }
        </div>
      </section>
    }
  `,
})
export class InspectorLimitsLanesComponent {
  readonly limits = input.required<StatsLimitViewModel>();
  readonly sessionId = input<string | null>(null);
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
      return { ...provider, label, card: { ...provider.card, title: label } };
    })];
  });
}
