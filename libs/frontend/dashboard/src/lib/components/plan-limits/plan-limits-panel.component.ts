import {
  ChangeDetectionStrategy,
  Component,
  LOCALE_ID,
  computed,
  effect,
  inject,
  untracked,
} from '@angular/core';
import {
  AppStateManager,
  AuthStateService,
  ModelStateService,
  PlanLimitsStore,
} from '@ptah-extension/core';
import { TabManagerService, resolveTabModel } from '@ptah-extension/chat-state';
import { modelPoolKeyForModel, type LocalTimeOptions } from '@ptah-extension/shared';
import {
  PlanLimitCardComponent,
  ProviderMarkComponent,
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahSectionHeaderComponent,
  PtahSkeletonComponent,
  PtahStatusBadgeComponent,
  PtahStatePanelComponent,
  PtahSurfaceDirective,
  type PlanLimitCardAction,
} from '@ptah-extension/ui';
import { providerAccent } from '../provider-account-card/provider-accent';
import { groupProviderAccounts } from '../provider-account-card/provider-account-grouping.model';
import {
  buildProviderLimitCard,
  buildProviderLimitCompact,
  isUsageOnlyOwner,
  type ProviderLimitCard,
} from './provider-limit-card.view-model';
import { refreshFailedNotice } from './refresh-failed-notice';

function byRank(a: ProviderLimitCard, b: ProviderLimitCard): number {
  return a.rank - b.rank || a.label.localeCompare(b.label);
}

/**
 * Plan limits as a card grid (design-spec §5.6): the selected chat provider
 * first, then the other providers most constrained first, usage-only cards
 * last, then one compact line per provider without a reading. Every pool
 * and window of a card is shown.
 */
@Component({
  selector: 'ptah-plan-limits-panel',
  standalone: true,
  imports: [
    PlanLimitCardComponent,
    ProviderMarkComponent,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahSectionHeaderComponent,
    PtahSkeletonComponent,
    PtahStatePanelComponent,
    PtahStatusBadgeComponent,
    PtahSurfaceDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  styles: [`
    .plan-limit-card-grid {
      container-type: inline-size;
      display: grid;
      gap: var(--ptah-gap-field);
      grid-template-columns: repeat(auto-fill, minmax(min(20rem, 100%), 1fr));
    }
    .plan-limit-compact-slot { flex: 1 1 18rem; min-width: 0; }
  `],
  template: `
    <section
      ptahSurface
      class="flex min-w-0 flex-col gap-ptah-group"
      aria-labelledby="plan-limits-heading"
      [attr.aria-busy]="loading() && cards().length === 0 ? 'true' : null"
      data-testid="dashboard-section-plan-limits"
    >
      <ptah-section-header
        heading="Plan limits"
        headingId="plan-limits-heading"
        description="Every usage window per provider"
        size="section"
        [level]="2"
      >
        <div actions class="flex flex-wrap gap-ptah-label" data-testid="plan-limits-summary">
          @if (reachedCount() > 0) {
            <ptah-ui-status-badge
              status="failed"
              [label]="reachedCount() + (reachedCount() === 1 ? ' limit reached' : ' limits reached')"
            />
          }
          @if (nearCount() > 0) {
            <ptah-ui-status-badge status="pending" [label]="nearCount() + ' near limit'" />
          }
        </div>
      </ptah-section-header>
      <p class="sr-only" aria-live="polite" data-testid="plan-limits-live">{{ liveText() }}</p>

      @if (cards().length === 0 && compacts().length === 0) {
        @if (loading()) {
          <p class="sr-only" role="status">Loading plan limits</p>
          <div class="plan-limit-card-grid" data-testid="plan-limits-loading">
            @for (slot of skeletonSlots; track slot) {
              <!-- The four zones of the real card (§1): header, the metric,
                   body rows. The footer is a rule, not a block. Every block
                   is a ptah-skeleton component, never a raw DaisyUI class,
                   which the ui-class-audit blocks outside the ui lib. -->
              <div class="surface-1 rounded-ptah-surface p-ptah-surface flex flex-col gap-3" aria-hidden="true">
                <ptah-skeleton shape="lines" size="lg" [lines]="2" />
                <div class="w-24"><ptah-skeleton shape="lines" size="lg" [lines]="1" /></div>
                <ptah-skeleton shape="lines" size="sm" [lines]="3" />
              </div>
            }
          </div>
        } @else if (loadError()) {
          <ptah-state-panel
            state="error"
            title="Couldn't load plan limits"
            body="The usage readings did not load."
            actionLabel="Retry"
            (action)="retry()"
          />
        } @else {
          <ptah-state-panel
            state="empty"
            title="No plan limits yet"
            body="Connect a provider to see its usage windows."
            actionLabel="Open Settings"
            (action)="openSettings()"
          />
        }
      } @else {
        @if (refreshNotice(); as notice) {
          <ptah-state-panel
            state="partial"
            title="Refresh failed"
            [body]="notice"
            data-testid="refresh-failed"
          />
        }
        @if (discoveryIncomplete()) {
          <p class="text-xs text-base-content-muted">
            Provider discovery is incomplete; more accounts may appear.
          </p>
        }
        @if (!hasSelectedCard()) {
          <p class="text-xs text-base-content-muted" data-testid="plan-limits-no-selected">
            No usage reading returned for the selected provider
          </p>
        }
        @if (cards().length > 0) {
          <div class="plan-limit-card-grid">
            @for (card of cards(); track card.vm.id) {
              <ptah-plan-limit-card
                class="h-full"
                layout="rings"
                [vm]="card.vm"
                [accent]="accentFor(card.vm.providerId)"
                data-testid="provider-limit-card"
                [attr.data-provider]="card.vm.providerId"
                (action)="runAction($event)"
              />
            }
          </div>
        }
        @if (compacts().length > 0) {
          <div
            class="flex flex-col gap-ptah-controls border-t border-[var(--surface-border)] pt-ptah-field"
            data-testid="plan-limits-chips"
          >
            <h3
              id="plan-limits-chips-heading"
              class="flex items-center gap-ptah-label text-xs font-semibold text-base-content-muted"
            >
              Without usage readings
              <span ptahBadge tone="neutral" size="xs" data-testid="plan-limits-chips-count">
                {{ compacts().length }}
              </span>
            </h3>
            <ul class="flex flex-wrap gap-ptah-controls" aria-labelledby="plan-limits-chips-heading">
              @for (compact of compacts(); track compact.key) {
                <li class="plan-limit-compact-slot flex">
                  <div
                    class="flex min-h-10 min-w-0 flex-1 items-center gap-ptah-controls rounded-ptah-chip border border-[var(--surface-border)] px-3 py-1.5"
                    data-testid="provider-limit-chip"
                    [attr.data-provider]="compact.providerId"
                  >
                    <ptah-provider-mark [providerId]="compact.providerId" size="sm" aria-hidden="true" />
                    <span class="shrink-0 text-xs font-semibold">{{ compact.label }}</span>
                    <span class="min-w-0 flex-1 truncate text-xs text-base-content-muted" [attr.title]="compact.reason">{{ compact.reason }}</span>
                    @if (compact.action; as act) {
                      <button type="button" ptahButton variant="ghost" size="xs" (click)="runAction(act)">{{ act.label }}</button>
                    }
                  </div>
                </li>
              }
            </ul>
          </div>
        }
      }
    </section>
  `,
})
export class PlanLimitsPanelComponent {
  private readonly planLimits = inject(PlanLimitsStore);
  private readonly auth = inject(AuthStateService);
  private readonly appState = inject(AppStateManager);
  private readonly modelState = inject(ModelStateService);
  private readonly tabManager = inject(TabManagerService);
  /**
   * The model the active chat tab's next turn uses, by the send path's rule
   * (`resolveTabModel`): tab override, then the session's model, then the
   * global selection. Its pool is the selected card's pool in use.
   */
  private readonly chatModel = computed(
    () => resolveTabModel(this.tabManager.activeTab(), this.modelState.currentModel()).model,
  );
  private readonly timeOptions: LocalTimeOptions = {
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    zoneNameLocale: inject(LOCALE_ID),
  };

  protected readonly loading = this.planLimits.loading;
  protected readonly loadError = this.planLimits.loadError;

  private readonly groups = computed(() =>
    groupProviderAccounts(
      this.planLimits.snapshot()?.owners ?? [],
      this.auth.activeProviderId(),
      this.planLimits.now(),
      this.timeOptions,
    ),
  );

  protected readonly skeletonSlots = [0, 1];

  protected readonly cards = computed(() => {
    const now = this.planLimits.now();
    const { selected, other, withoutReadings } = this.groups();
    const model = this.chatModel();
    // A known model resolves to its pool ("In use", headline scoped to it);
    // an unknown model leaves the scoped (pool-named) headline.
    const build = (owner: Parameters<typeof buildProviderLimitCard>[0], isSelected: boolean) =>
      buildProviderLimitCard(owner, {
        selected: isSelected,
        now,
        time: this.timeOptions,
        activePoolKey: isSelected
          ? (modelPoolKeyForModel(owner.owner.providerId, model) ?? null)
          : null,
      });
    return [
      ...selected.map((record) => build(record.owner, true)),
      ...[
        ...other.map((record) => build(record.owner, false)),
        ...withoutReadings
          .filter((record) => isUsageOnlyOwner(record.owner))
          .map((record) => build(record.owner, false)),
      ].sort(byRank),
    ];
  });

  protected readonly reachedCount = computed(
    () => this.cards().filter((card) => card.vm.status?.id === 'at-limit').length,
  );
  protected readonly nearCount = computed(
    () => this.cards().filter((card) => card.vm.status?.id === 'near-limit').length,
  );

  /** Polite announcement of worst-state changes only, not every percent tick. */
  protected readonly liveText = computed(() =>
    this.cards()
      .filter((card) => card.vm.status !== null && card.vm.status.id !== 'stale')
      .map((card) => `${card.vm.title}: ${card.vm.status?.text.toLowerCase()}`)
      .join('. '),
  );

  protected readonly hasSelectedCard = computed(() => this.groups().selected.length > 0);

  protected readonly compacts = computed(() => {
    const now = this.planLimits.now();
    return this.groups()
      .withoutReadings.filter((record) => !isUsageOnlyOwner(record.owner))
      .map((record) => buildProviderLimitCompact(record.owner, now, this.timeOptions));
  });

  protected readonly discoveryIncomplete = computed(
    () => this.planLimits.snapshot()?.discoveryIncomplete ?? false,
  );

  protected readonly refreshNotice = computed(() => {
    const snapshot = this.planLimits.snapshot();
    return this.loadError() && snapshot
      ? refreshFailedNotice(snapshot, this.planLimits.now())
      : null;
  });

  private readonly providerWatcher = effect(() => {
    const providerId = this.auth.activeProviderId();
    untracked(() => void this.planLimits.load({ providerId }));
  });

  protected accentFor(providerId: string): string {
    return providerAccent(providerId);
  }

  protected runAction(action: PlanLimitCardAction): void {
    // Reload discovery without changing the selected chat connection.
    if (action.kind === 'retry') this.retry();
    else if (action.kind === 'open-session') this.openChat();
    else this.openSettings(action.providerId);
  }

  protected retry(): void {
    void this.planLimits.load({ providerId: this.auth.activeProviderId() });
  }

  /** "Go to chat": chat opens, where a session with the provider reads its usage. */
  openChat(): void {
    this.appState.setCurrentView('chat');
  }

  /** "Add key": Settings opens on the Providers tab, focused on this provider. */
  openSettings(providerId?: string): void {
    this.appState.openSettingsTab('providers', providerId);
  }
}
