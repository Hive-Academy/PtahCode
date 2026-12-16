import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import {
  inspectorLimitProviders,
  inspectorWindowCount,
} from '../plan-limits/inspector-limit-presentation';
import { InspectorLimitsLedgerComponent } from '../plan-limits/inspector-limits-ledger.component';
import { InspectorLimitsStripComponent } from '../plan-limits/inspector-limits-strip.component';
import type { ProviderLaneLimitModel, StatsLimitViewModel } from '../plan-limits/stats-limit-view-model.types';
import { StatsTileExpansionState } from '../plan-limits/stats-tile-expansion.state';
import { newPanelId } from '../plan-limits/stats-tile.styles';

/** Expansion id of the whole section; one flag, not one per provider. */
const LIMITS_SECTION_TILE_ID = 'inspector-limits-section';

/**
 * The inspector's PLAN LIMITS section (TASK_2026_2492, decision "C closed +
 * D opened").
 *
 * Closed it is the Ticker: one strip of chips, one chip per limit window, a
 * provider mark and name once per provider, and every other fact in the
 * tooltip. Open it is the Ledger: one row per window in a fixed grid, with
 * the provider notice, the owner lines and the non-window tiles beside it.
 *
 * Both states render from `inspectorLimitProviders`, so a number or a state
 * can never differ between them. Replacing the per-provider dense card took
 * the section from 196 px to 178 px closed, measured over six providers and
 * ten windows.
 */
@Component({
  selector: 'ptah-inspector-limits-lanes',
  standalone: true,
  imports: [InspectorLimitsLedgerComponent, InspectorLimitsStripComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @let vm = limits();
    @if (providers().length || vm.refreshNotice) {
      <section class="border-t border-surface-border px-3 py-3" data-inspector-section="limits" aria-labelledby="inspector-plan-limits-heading">
        <div class="mb-1.5 flex items-center justify-between gap-2">
          <h3 id="inspector-plan-limits-heading" tabindex="-1" class="sec-label text-[10.5px] font-semibold uppercase">PLAN LIMITS</h3>
          <div class="flex items-center gap-1.5">
            <span data-testid="providers-count" class="text-[10.5px] text-base-content-muted">{{ providers().length }} {{ providers().length === 1 ? 'provider' : 'providers' }}</span>
            @if (providers().length) {
              <button
                type="button"
                class="disclose"
                data-testid="limits-disclose"
                [attr.aria-expanded]="open()"
                [attr.aria-controls]="panelId"
                [attr.aria-label]="discloseLabel()"
                (click)="toggle()"
              >
                <svg class="chev-ic" aria-hidden="true" focusable="false" viewBox="0 0 24 24">
                  <path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M6 9l6 6 6-6" />
                </svg>
              </button>
            }
          </div>
        </div>
        @if (vm.refreshNotice) {
          <p role="status" data-testid="limits-refresh-failed" class="border-l-2 border-info pl-2 text-[11px] text-base-content-muted">{{ vm.refreshNotice }}</p>
        }
        @if (providers().length) {
          <div [id]="panelId">
            @if (open()) {
              <ptah-inspector-limits-ledger [providers]="cells()" />
            } @else {
              <ptah-inspector-limits-strip [providers]="cells()" />
            }
          </div>
        }
      </section>
    }
  `,
  styles: `
    .disclose {
      display: grid;
      flex: none;
      place-items: center;
      width: 18px;
      height: 18px;
      padding: 0;
      border: 0;
      border-radius: var(--rounded-btn);
      background: transparent;
      color: var(--base-content-muted);
      font: inherit;
      cursor: pointer;
    }
    .disclose:hover {
      background: var(--surface-block-fill-hover);
    }
    /* base-content, not primary: primary is about 1.40:1 on the light
       surface and fails the 3:1 minimum for a focus indicator. */
    .disclose:focus-visible {
      outline: 2px solid var(--base-content);
      outline-offset: 2px;
    }
    .chev-ic {
      display: block;
      width: 12px;
      height: 12px;
      transition: transform var(--ptah-duration-fast) var(--ptah-ease-standard);
    }
    .disclose[aria-expanded='true'] .chev-ic {
      transform: rotate(180deg);
    }
    @media (prefers-reduced-motion: reduce) {
      .chev-ic {
        transition: none;
      }
    }
  `,
})
export class InspectorLimitsLanesComponent {
  readonly limits = input.required<StatsLimitViewModel>();
  readonly sessionId = input<string | null>(null);

  /**
   * View-scoped on purpose: the chat view lists the state in its own
   * `providers`, and anything rendered outside that view keeps its own
   * instance rather than failing to inject.
   */
  private readonly expansion =
    inject(StatsTileExpansionState, { optional: true }) ??
    new StatsTileExpansionState();

  /** Document-unique, so two inspectors never share one `aria-controls`. */
  protected readonly panelId = newPanelId();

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
      // `card.title` is not rendered by either state, so it is not renamed.
      return { ...provider, label };
    })];
  });

  /** The cells both states render; derived once, never twice. */
  protected readonly cells = computed(() =>
    inspectorLimitProviders(this.providers()),
  );

  /**
   * A plain method, as the stats summary does it: `sessionKey` records the
   * host in a map, which a `computed` must not do.
   */
  protected open(): boolean {
    return this.expansion.isOpen(this.expansionKey(), LIMITS_SECTION_TILE_ID);
  }

  /**
   * The accessible name states what the control does and how many windows it
   * reveals, because an icon-only button has no text to fall back on. A
   * provider with no readable window counts none, so the name omits a count
   * of zero rather than promise windows that are not there.
   */
  protected discloseLabel(): string {
    const windows = inspectorWindowCount(this.cells());
    if (windows === 0) {
      return this.open()
        ? 'Hide the plan limit detail and show the compact strip'
        : 'Show the plan limit detail';
    }
    return this.open()
      ? `Hide the plan limit detail and show the compact strip of ${windows} windows`
      : `Show every plan limit window in detail, ${windows} in total`;
  }

  protected toggle(): void {
    this.expansion.toggle(this.expansionKey(), LIMITS_SECTION_TILE_ID);
  }

  private expansionKey(): string {
    return this.expansion.sessionKey(this, this.sessionId());
  }
}
