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
import {
  modelPoolKeyForModel,
  type LocalTimeOptions,
} from '@ptah-extension/shared';
import {
  PtahSectionHeaderComponent,
  PtahSkeletonComponent,
  PtahStatusBadgeComponent,
  PtahStatePanelComponent,
  PtahSurfaceDirective,
  type PlanLimitCardAction,
} from '@ptah-extension/ui';
import { groupProviderAccounts } from '../provider-account-card/provider-account-grouping.model';
import {
  buildProviderLimitCard,
  buildProviderLimitCompact,
  isUsageOnlyOwner,
  type ProviderLimitCard,
} from './provider-limit-card.view-model';
import { compactBoardCard } from './plan-limit-board-row.model';
import { PlanLimitBoardRowComponent } from './plan-limit-board-row.component';
import { refreshFailedNotice } from './refresh-failed-notice';

function byRank(a: ProviderLimitCard, b: ProviderLimitCard): number {
  return a.rank - b.rank || a.label.localeCompare(b.label);
}

/**
 * Plan limits as a board (TASK_2026_2547_9da2): one row per provider, two
 * provider columns when the panel is wide. The selected chat provider comes
 * first, then the most constrained providers, the usage-only providers, and
 * last the providers without a reading.
 */
@Component({
  selector: 'ptah-plan-limits-panel',
  standalone: true,
  imports: [
    PlanLimitBoardRowComponent,
    PtahSectionHeaderComponent,
    PtahSkeletonComponent,
    PtahStatePanelComponent,
    PtahStatusBadgeComponent,
    PtahSurfaceDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  styles: [
    `
      :host {
        container-type: inline-size;
      }
      .board {
        --board-columns: 72px 112px minmax(0, 1fr);
        --board-label-min: 9.6rem;
        --board-figures: 2.6rem 3.9rem;
        --board-line-columns: fit-content(45%) minmax(0, 1fr)
          var(--board-figures);
        display: grid;
        gap: 10px;
        grid-template-columns: minmax(0, 1fr);
      }
      .board-heads {
        display: grid;
        grid-template-columns: var(--board-columns);
        gap: 14px;
        margin-bottom: -4px;
        padding: 0 15px;
        font-size: 12px;
        color: color-mix(in oklch, var(--base-content-muted) 78%, transparent);
      }
      .board-heads > :first-child {
        grid-column: 1 / 3;
      }
      .board-heads-line {
        display: grid;
        grid-template-columns: minmax(0, 1fr) var(--board-figures);
        gap: 12px;
      }
      .board-heads-line > :not(:first-child) {
        text-align: right;
        white-space: nowrap;
      }
      .board-heads--second {
        display: none;
      }
      @container (max-width: 634px) {
        .board {
          --board-columns: 72px 92px minmax(0, 1fr);
          --board-label-min: 0;
          --board-line-columns: minmax(0, 6.5rem) minmax(0, 1fr)
            var(--board-figures);
        }
      }
      /* Below this width two columns leave no length for the bars. A single
       provider keeps the full width, and the last of an odd number fills its
       line. */
      @container (min-width: 1240px) {
        .board--two {
          grid-template-columns: repeat(2, minmax(0, 1fr));
        }
        .board--two .board-heads--second {
          display: grid;
        }
        .board--two > ptah-plan-limit-board-row:last-child:nth-child(odd) {
          grid-column: 1 / -1;
        }
      }
      @media (max-width: 639.98px),
        (max-height: 499.98px) and (max-width: 1023.98px) {
        .board-heads {
          display: none;
        }
        .board {
          --board-columns: 72px minmax(0, 1fr);
          --board-label-min: 0;
        }
        /* Qualified by the row element: the row's own emulated-scope rules tie
         an unqualified selector and are injected later, so they would win. */
        :host ::ng-deep ptah-plan-limit-board-row .board-head {
          flex-wrap: wrap;
          white-space: normal;
        }
        :host ::ng-deep ptah-plan-limit-board-row .board-body {
          grid-template-columns: var(--board-columns);
        }
        :host ::ng-deep ptah-plan-limit-board-row .board-list {
          grid-column: 1 / -1;
          grid-template-columns:
            minmax(0, 1fr) minmax(2rem, 0.9fr)
            2.6rem 3.9rem;
          margin-top: 8px;
        }
        :host ::ng-deep ptah-plan-limit-board-row .board-line {
          grid-template-columns: subgrid;
          min-height: 44px;
        }
      }
    `,
  ],
  template: `
    <section
      ptahSurface
      class="flex min-w-0 flex-col gap-3.5"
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
        <div
          actions
          class="flex flex-wrap gap-ptah-label"
          data-testid="plan-limits-summary"
        >
          @if (reachedCount() > 0) {
            <ptah-ui-status-badge
              status="failed"
              [label]="
                reachedCount() +
                (reachedCount() === 1 ? ' limit reached' : ' limits reached')
              "
            />
          }
          @if (nearCount() > 0) {
            <ptah-ui-status-badge
              status="pending"
              [label]="nearCount() + ' near limit'"
            />
          }
        </div>
      </ptah-section-header>
      <p class="sr-only" aria-live="polite" data-testid="plan-limits-live">
        {{ liveText() }}
      </p>

      @if (cards().length === 0 && compacts().length === 0) {
        @if (loading()) {
          <p class="sr-only" role="status">Loading plan limits</p>
          <div class="board board--two" data-testid="plan-limits-loading">
            @for (slot of skeletonSlots; track slot) {
              <!-- The shape of a board row: header line, circle, window lines.
                   Every block is a ptah-skeleton component, never a raw
                   DaisyUI class, which the ui-class-audit blocks. -->
              <div
                class="surface-1 flex h-[127px] flex-col gap-3 rounded-ptah-surface px-3.5 py-3"
                aria-hidden="true"
              >
                <div class="w-40">
                  <ptah-skeleton shape="lines" size="sm" [lines]="1" />
                </div>
                <div class="flex items-center gap-3.5">
                  <div
                    class="h-[72px] w-[72px] shrink-0 overflow-hidden rounded-full"
                  >
                    <ptah-skeleton shape="block" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <ptah-skeleton shape="lines" size="sm" [lines]="2" />
                  </div>
                </div>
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
          <p
            class="text-xs text-base-content-muted"
            data-testid="plan-limits-no-selected"
          >
            No usage reading returned for the selected provider
          </p>
        }
        <div
          class="board"
          [class.board--two]="cards().length + compacts().length > 1"
          data-testid="plan-limits-board"
        >
          @if (hasWindows()) {
            @for (head of ['first', 'second']; track head) {
              <div
                class="board-heads"
                [class.board-heads--second]="head === 'second'"
                aria-hidden="true"
              >
                <span>Nearest limit</span>
                <div class="board-heads-line">
                  <span>Other windows</span><span>Used</span
                  ><span>Resets in</span>
                </div>
              </div>
            }
          }
          @for (card of cards(); track card.vm.id) {
            <ptah-plan-limit-board-row
              [vm]="card.vm"
              data-testid="provider-limit-card"
              [attr.data-provider]="card.vm.providerId"
              (action)="runAction($event)"
            />
          }
          @for (vm of compacts(); track vm.id) {
            <ptah-plan-limit-board-row
              [vm]="vm"
              data-testid="provider-limit-chip"
              [attr.data-provider]="vm.providerId"
              (action)="runAction($event)"
            />
          }
        </div>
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
    () =>
      resolveTabModel(
        this.tabManager.activeTab(),
        this.modelState.currentModel(),
      ).model,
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
    const build = (
      owner: Parameters<typeof buildProviderLimitCard>[0],
      isSelected: boolean,
    ) =>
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
    () =>
      this.cards().filter((card) => card.vm.status?.id === 'at-limit').length,
  );
  protected readonly nearCount = computed(
    () =>
      this.cards().filter((card) => card.vm.status?.id === 'near-limit').length,
  );

  /** Polite announcement of worst-state changes only, not every percent tick. */
  protected readonly liveText = computed(() =>
    this.cards()
      .filter(
        (card) => card.vm.status !== null && card.vm.status.id !== 'stale',
      )
      .map((card) => `${card.vm.title}: ${card.vm.status?.text.toLowerCase()}`)
      .join('. '),
  );

  protected readonly hasSelectedCard = computed(
    () => this.groups().selected.length > 0,
  );

  /** The column heads name window lines, so they need at least one window. */
  protected readonly hasWindows = computed(() =>
    this.cards().some((card) => card.vm.pools.length > 0),
  );

  /** Providers without a reading, as board rows that state the reason. */
  protected readonly compacts = computed(() => {
    const now = this.planLimits.now();
    return this.groups()
      .withoutReadings.filter((record) => !isUsageOnlyOwner(record.owner))
      .map((record) =>
        compactBoardCard(
          buildProviderLimitCompact(record.owner, now, this.timeOptions),
        ),
      );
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
