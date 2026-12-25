import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import {
  PtahTooltipDirective,
  PlanLimitUsageRowsComponent,
  ProviderMarkComponent,
} from '@ptah-extension/ui';
import {
  sharedSource,
  shortProviderLabel,
  usageHasRows,
  type InspectorLimitProvider,
} from './inspector-limit-presentation';
import { InspectorLimitsDetailsComponent } from './inspector-limits-details.component';
import { StatsTileExpansionState } from './stats-tile-expansion.state';
import { newPanelId } from './stats-tile.styles';
import { SPEND_TILE_PREFIX } from './plan-limit-tiles';

/** Each family partitions a provider's windows, including the unnamed default group. */
@Component({
  selector: 'ptah-inspector-limits-dials',
  standalone: true,
  imports: [
    InspectorLimitsDetailsComponent,
    PtahTooltipDirective,
    PlanLimitUsageRowsComponent,
    ProviderMarkComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="dial-grid" data-testid="limits-dials">
      @for (provider of providers(); track provider.id) {
        @let open = isOpen(provider.id);
        @let source = sharedSource(provider);
        <div class="provider" data-testid="limit-cell" [attr.data-provider-id]="provider.id">
        <div class="cell" [attr.data-open]="open ? '' : null" [attr.data-wide]="isWide(provider) ? '' : null">
          <div class="cell-main">
            @if (alignsToFamily(provider)) {
              <span class="fam-label fam-space" aria-hidden="true">&nbsp;</span>
            }
            @for (family of provider.families; track family.group) {
              @if (family.cells.length) {
                <div class="family-row" [attr.data-family]="family.group">
                  @if (family.group) {
                    <span class="fam-label" [ptahTooltip]="family.tooltip">{{ family.group }}</span>
                  }
                  <span class="dial-pair">
                    @for (cell of family.cells; track cell.id) {
                      <button
                        type="button"
                        class="gauge"
                        data-testid="limit-gauge"
                        [attr.data-window-key]="cell.windowKey"
                        [attr.data-state]="cell.state"
                        [attr.data-percent]="cell.percent"
                        [ptahTooltip]="cell.tooltip"
                        [attr.aria-label]="cell.ariaLabel"
                        [attr.aria-expanded]="open"
                        (click)="toggle(provider.id)"
                      >
                        <span class="dial">
                          <svg class="ring-gauge" viewBox="0 0 36 36" aria-hidden="true" focusable="false">
                            <circle class="ring-track" cx="18" cy="18" r="15.9" pathLength="100" />
                            @if (cell.percent !== null && cell.percent > 0) {
                              <circle class="ring-arc" cx="18" cy="18" r="15.9" pathLength="100"
                                [style.--pct]="cell.percent" />
                            }
                          </svg>
                          @if (cell.windowKey === null) {
                            <span class="dial-value" data-testid="limit-no-source">{{ cell.placeholder }}</span>
                          } @else {
                            <span class="dial-value">{{ cell.percentText || '—' }}</span>
                          }
                        </span>
                        @if (cell.windowKey !== null) {
                          <span class="gauge-cap">{{ cell.shortLabel }}</span>
                        }
                      </button>
                    }
                  </span>
                </div>
              }
            }
            @for (tile of provider.extraTiles; track tile.id) {
              <button
                type="button"
                class="meter"
                data-testid="limit-meter"
                [attr.data-tile-id]="tile.id"
                [ptahTooltip]="tile.caption || tile.label"
                [attr.aria-label]="tile.label + ': ' + tile.value"
                [attr.aria-expanded]="open"
                (click)="toggle(provider.id)"
              >
                <span class="meter-value">{{ tile.value }}</span>
                <span class="gauge-cap">{{ tile.label }}</span>
              </button>
            }
            @if (!provider.cells.length && provider.usage; as usage) {
              <span class="cap-only" data-testid="limit-usage">{{ usage.summary }}</span>
            }
          </div>

          @if (atLimit().has(provider.id)) {
            <span class="cell-dot" aria-hidden="true"></span>
          }
          <button
            type="button"
            class="disclose"
            data-testid="limit-cell-disclose"
            [ptahTooltip]="nameTooltip(provider)"
            [attr.aria-expanded]="open"
            [attr.aria-controls]="panelIdOf(provider.id)"
            [attr.aria-label]="discloseLabel(provider, open)"
            (click)="toggle(provider.id)"
          >
            <span
              class="cell-foot"
              role="img"
              [attr.aria-label]="nameTooltip(provider)"
              data-testid="limit-cell-name"
            >
              <ptah-provider-mark [providerId]="provider.providerId" size="sm" />
              <span class="cell-name">{{ shortLabel(provider) }}</span>
            </span>
            <svg class="chev-ic" aria-hidden="true" focusable="false" viewBox="0 0 24 24">
              <path
                fill="none"
                stroke="currentColor"
                stroke-width="2"
                stroke-linecap="round"
                stroke-linejoin="round"
                d="M6 9l6 6 6-6"
              />
            </svg>
          </button>
        </div>

          <!-- A grid item of its own, below the row of cells: an open panel
               changes neither the size nor the position of a neighbor cell. -->
          <div class="detail-panel" [id]="panelIdOf(provider.id)" [hidden]="!open" data-testid="limit-detail">
            <p class="panel-name">
              <span>{{ nameTooltip(provider) }}</span>
              @if (source) {
                <span class="panel-source" data-testid="limit-panel-source">{{ source }}</span>
              }
            </p>
            <ptah-inspector-limits-details [provider]="provider" [showBars]="true" [hideSource]="source !== null" />
            @if (provider.usage; as usage) {
              @if (usageHasRows(usage)) {
                <ptah-plan-limit-usage-rows
                  data-testid="limit-usage-rows"
                  [usage]="usage"
                  [cardTitle]="provider.label"
                  density="dense"
                  [reasonClamped]="false"
                />
              } @else {
                <p class="det-item" data-testid="limit-usage-summary">{{ usage.summary }}</p>
              }
            }
            @for (tile of provider.extraTiles; track tile.id) {
              <p class="det-item" [attr.data-tile-id]="tile.id" data-testid="plan-extra-tile">
                @if (tile.id.startsWith(spendPrefix)) {
                  @for (line of tile.detailLines; track $index) {
                    <span class="det-line">{{ line }}</span>
                  }
                } @else {
                  {{ tile.label }}: {{ tile.value }}
                }
              </p>
            }
          </div>
        </div>
      }
    </div>
    <!-- A sign-in prompt, a retry cooldown or a reader failure stays readable
         in every state instead of hiding inside a tooltip. -->
    @for (provider of providers(); track provider.id) {
      @if (provider.reason) {
        <p
          class="dial-notice"
          [attr.data-provider-id]="provider.id"
          data-testid="limits-dials-reason"
        >
          {{ provider.label }}: {{ provider.reason }}
        </p>
      }
    }
  `,
  styles: `
    :host {
      --dial-muted: var(--base-content-muted, oklch(var(--bcm, var(--bc))));
      display: block;
      min-width: 0;
    }
    .dial-grid {
      display: grid;
      /* Two cards per row. A card with several blocks takes a full row (data-wide). */
      grid-template-columns: repeat(2, minmax(0, 1fr));
      /* Dense: the next cell fills the row above an open panel. */
      grid-auto-flow: row dense;
      gap: var(--ptah-space-2);
    }
    .provider {
      display: contents;
    }
    .cell {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: center;
      min-width: 0;
      padding: var(--ptah-space-2) var(--ptah-space-1) var(--ptah-space-1);
      /* Only the ring is large. It stops at 56px in a wide rail, and a pair
         still fits a narrow card. Text keeps the sizes of the rail. */
      container-type: inline-size;
      --dial-size: min(56px, calc((100cqi - var(--ptah-space-1)) / 2));
      border: 1px solid var(--surface-border);
      border-radius: var(--ptah-card-radius-inset);
      background: var(--surface-block-fill);
      color: var(--base-content, oklch(var(--bc)));
      font-size: 11px;
      line-height: 1.3;
    }
    /* Several families or tiles stand side by side: the section grows across, not down. */
    .cell[data-wide] {
      grid-column: 1 / -1;
    }
    .cell[data-wide] .cell-main {
      flex-flow: row wrap;
      justify-content: space-evenly;
      align-items: center;
    }
    .cell[data-wide] .family-row {
      width: auto;
      min-width: 0;
    }
    .cell[data-wide] .family-row + .family-row {
      border-top: 0;
    }
    .cell:hover,
    .cell[data-open] {
      background: var(--surface-block-fill-hover);
    }
    .cell[data-open] {
      border-color: var(--surface-border-strong);
    }
    .cell-main {
      display: flex;
      flex: 1;
      flex-direction: column;
      align-items: center;
      width: 100%;
      gap: var(--ptah-space-1);
    }
    .family-row {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: var(--ptah-space-1);
      width: 100%;
    }
    .family-row[data-family] {
      padding-block: 2px;
    }
    .family-row + .family-row {
      border-top: 1px solid var(--surface-border);
    }
    /* Holds the family line of the neighbor card, so both first rings align. */
    .fam-space {
      margin-top: 2px;
    }
    .fam-label {
      color: var(--dial-muted);
      font-size: 11px;
      text-align: center;
      max-width: 100%;
      overflow-wrap: anywhere;
    }
    .dial-pair {
      display: flex;
      flex-wrap: wrap;
      justify-content: center;
      align-items: center;
      gap: var(--ptah-space-1);
      max-width: 100%;
    }
    .gauge,
    .meter,
    .disclose {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--dial-muted);
      font: inherit;
      cursor: pointer;
    }
    .cell button:focus-visible {
      outline: 2px solid var(--state-ink-run);
      outline-offset: 1px;
      border-radius: var(--rounded-btn);
    }
    .dial {
      position: relative;
      display: grid;
      place-items: center;
      width: var(--dial-size);
      height: var(--dial-size);
    }
    .ring-gauge {
      width: 100%;
      height: 100%;
      transform: rotate(-90deg);
      fill: none;
      stroke-width: 3;
    }
    .ring-track {
      stroke: var(--surface-border);
    }
    .gauge:not([data-percent]) .ring-track {
      stroke: var(--surface-border-strong);
    }
    .ring-arc {
      stroke: currentColor;
      stroke-linecap: round;
      stroke-dasharray: var(--pct) 100;
    }
    .dial-value {
      position: absolute;
      font-size: 13px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      line-height: 1;
      color: var(--base-content, oklch(var(--bc)));
    }
    .gauge-cap {
      font-size: 11px;
      color: var(--dial-muted);
      white-space: nowrap;
    }
    .gauge[data-state='healthy'] {
      color: var(--state-ink-done);
    }
    .gauge[data-state='warning'] {
      color: var(--state-ink-need);
    }
    .gauge[data-state='at-limit'] {
      color: var(--state-ink-err);
    }
    .cell-dot {
      position: absolute;
      top: 4px;
      right: 4px;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      outline: 1px solid var(--surface-border);
      outline-offset: 1px;
      background: var(--state-ink-err);
      pointer-events: none;
    }
    .gauge[data-state='unconfirmed'] {
      color: var(--state-ink-idle, var(--dial-muted));
    }
    .gauge[data-state='unconfirmed'][data-percent] .ring-track,
    .gauge:not([data-window-key]) .ring-track {
      stroke-dasharray: 3 2;
    }
    .gauge[data-state='muted'] {
      color: var(--dial-muted);
    }
    .meter,
    .cap-only {
      max-width: 100%;
      overflow-wrap: anywhere;
      text-align: center;
      font-variant-numeric: tabular-nums;
    }
    .cap-only {
      display: grid;
      place-items: center;
    }
    .meter-value {
      font-size: 13px;
      font-weight: 600;
      color: var(--base-content, oklch(var(--bc)));
    }
    .meter .gauge-cap {
      white-space: normal;
    }
    .disclose {
      flex-direction: row;
      justify-content: center;
      width: 100%;
      min-height: 24px;
    }
    .cell-foot {
      display: flex;
      align-items: center;
      gap: var(--ptah-space-1);
      min-width: 0;
    }
    ptah-provider-mark {
      flex: none;
      color: var(--base-content, oklch(var(--bc)));
    }
    .cell-name {
      display: -webkit-box;
      overflow: hidden;
      overflow-wrap: anywhere;
      text-align: left;
      -webkit-box-orient: vertical;
      -webkit-line-clamp: 2;
    }
    .chev-ic {
      flex: none;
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
    .detail-panel {
      grid-column: 1 / -1;
      min-width: 0;
      padding: var(--ptah-space-2);
      border: 1px solid var(--surface-border);
      border-radius: var(--ptah-card-radius-inset);
      background: var(--surface-block-fill);
      font-size: 11px;
      line-height: 1.5;
      color: var(--dial-muted);
    }
    .panel-name {
      display: flex;
      align-items: baseline;
      gap: var(--ptah-space-2);
      margin: 0;
      overflow-wrap: anywhere;
      font-weight: 600;
      color: var(--base-content, oklch(var(--bc)));
    }
    .panel-source {
      flex: none;
      font-size: 10px;
      font-weight: 400;
      color: var(--dial-muted);
    }
    .det-item {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .det-line {
      display: block;
      font-variant-numeric: tabular-nums;
    }
    .det-item + .det-item {
      border-top: 1px solid var(--surface-border);
      margin-top: var(--ptah-space-1);
      padding-top: var(--ptah-space-1);
    }
    .dial-notice {
      margin: var(--ptah-space-1) 0 0;
      overflow-wrap: anywhere;
      font-size: 11px;
      line-height: 1.4;
      color: var(--dial-muted);
    }
  `,
})
export class InspectorLimitsDialsComponent {
  protected readonly spendPrefix = SPEND_TILE_PREFIX;
  readonly providers = input.required<readonly InspectorLimitProvider[]>();
  readonly sessionId = input<string | null>(null);

  protected readonly usageHasRows = usageHasRows;
  protected readonly sharedSource = sharedSource;
  protected readonly atLimit = computed(() => new Set(
    this.providers()
      .filter(provider => provider.cells.some(cell => cell.state === 'at-limit'))
      .map(provider => provider.id),
  ));

  /**
   * View-scoped on purpose, as the stats summary does it: the chat view lists
   * the state in its own `providers`, and anything rendered outside that view
   * keeps its own instance rather than failing to inject.
   */
  private readonly expansion =
    inject(StatsTileExpansionState, { optional: true }) ??
    new StatsTileExpansionState();

  /** Document-unique prefix, so two inspectors never share an `aria-controls`. */
  private readonly panelPrefix = newPanelId();
  private readonly panelIds = new Map<string, string>();

  protected panelIdOf(providerId: string): string {
    const known = this.panelIds.get(providerId);
    if (known) return known;
    // A provider id can hold characters an id attribute reads badly, so the
    // id is the panel prefix plus the provider's position, never the raw id.
    const id = `${this.panelPrefix}-${this.panelIds.size + 1}`;
    this.panelIds.set(providerId, id);
    return id;
  }

  /** A plain method: `sessionKey` records the host in a map, which a `computed` must not do. */
  protected isOpen(providerId: string): boolean {
    return this.expansion.isOpen(this.expansionKey(), providerId);
  }

  protected toggle(providerId: string): void {
    this.expansion.toggle(this.expansionKey(), providerId);
  }

  protected shortLabel(provider: InspectorLimitProvider): string {
    return shortProviderLabel(provider.label, this.providers());
  }

  /** A card with more than one family or tile takes a full row and lays them side by side. */
  protected isWide(provider: InspectorLimitProvider): boolean {
    const families = provider.families.filter((family) => family.cells.length).length;
    return families + provider.extraTiles.length > 1;
  }

  /** True when the other card of the row starts with a family name and this one does not. */
  protected alignsToFamily(provider: InspectorLimitProvider): boolean {
    if (this.isWide(provider)) return false;
    // Wide cards own their row, so only the other cards pair up.
    const paired = this.providers().filter((other) => !this.isWide(other));
    const startsWithFamily = (other?: InspectorLimitProvider): boolean =>
      !!other?.families.find((family) => family.cells.length)?.group;
    return !startsWithFamily(provider) && startsWithFamily(paired[paired.indexOf(provider) ^ 1]);
  }

  /**
   * The cell is narrow, so it shows a short provider name. The full
   * name, with the account that tells two cells of one provider apart, stays
   * reachable by tooltip and by screen reader.
   */
  protected nameTooltip(provider: InspectorLimitProvider): string {
    return provider.account
      ? `${provider.label} (${provider.account})`
      : provider.label;
  }

  /**
   * Name the account and count only the reported windows.
   */
  protected discloseLabel(provider: InspectorLimitProvider, open: boolean): string {
    // The families partition the same cells, so only the flat list is counted,
    // and the stand-in cell of a provider with no window counts none: a name
    // must not promise a window that is not there.
    const windows = provider.cells.filter(
      (cell) => cell.windowKey !== null,
    ).length;
    const name = this.nameTooltip(provider);
    if (open) return `Hide the plan limit detail of ${name}`;
    return windows === 0
      ? `Show the plan limit detail of ${name}`
      : `Show every plan limit window of ${name}, ${windows} in total`;
  }

  private expansionKey(): string {
    return this.expansion.sessionKey(this, this.sessionId());
  }
}
