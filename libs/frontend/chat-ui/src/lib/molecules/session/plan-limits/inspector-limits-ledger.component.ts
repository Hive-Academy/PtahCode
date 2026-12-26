import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import {
  PtahTooltipDirective,
  PlanLimitUsageRowsComponent,
  ProviderMarkComponent,
} from '@ptah-extension/ui';
import {
  LEDGER_SEGMENTS,
  usageHasRows,
  type InspectorLimitProvider,
} from './inspector-limit-presentation';
import { InspectorLimitsDetailsComponent } from './inspector-limits-details.component';
import { StatsTileExpansionState } from './stats-tile-expansion.state';
import { newPanelId } from './stats-tile.styles';
import { SPEND_TILE_PREFIX } from './plan-limit-tiles';

@Component({
  selector: 'ptah-inspector-limits-ledger',
  standalone: true,
  imports: [
    InspectorLimitsDetailsComponent,
    PtahTooltipDirective,
    PlanLimitUsageRowsComponent,
    ProviderMarkComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div data-testid="limits-ledger">
      @for (provider of providers(); track provider.id) {
        @let open = isOpen(provider.id);
        <div
          class="provider"
          data-testid="limit-provider"
          [attr.data-provider-id]="provider.id"
          (keydown.escape)="close($event, provider.id, disclosure)"
        >
          <button
            #disclosure
            type="button"
            class="disclose"
            data-testid="limit-cell-disclose"
            [ptahTooltip]="nameTooltip(provider)"
            [attr.aria-expanded]="open"
            [attr.aria-controls]="panelIdOf(provider.id)"
            [attr.aria-label]="discloseLabel(provider, open)"
            (click)="toggle(provider.id)"
          >
            <ptah-provider-mark [providerId]="provider.providerId" size="sm" />
            <span class="prov-name">{{ provider.label }}</span>
            @if (provider.account) {
              <span class="prov-account" data-testid="limit-account">{{ provider.account }}</span>
            }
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
          @for (family of provider.families; track family.group) {
            @if (family.group) {
              <p class="fam-row" [attr.data-family]="family.group" [ptahTooltip]="family.tooltip">
                {{ family.group }}
              </p>
            }
            @if (family.cells.length) {
              <ul class="windows">
                @for (cell of family.cells; track cell.id) {
                  <li
                    class="row"
                    data-testid="limit-row"
                    [attr.data-window-key]="cell.windowKey"
                    [attr.data-state]="cell.state"
                    [ptahTooltip]="cell.tooltip"
                  >
                    <span class="sr-only">{{ cell.ariaLabel }}</span>
                    <!-- The family caption above names the group, so the row
                         prints the window alone: one name, one place. -->
                    <span class="row-win" aria-hidden="true">{{ cell.plainLabel }}</span>
                    <span class="segs" aria-hidden="true">
                      @for (segment of segments; track segment) {
                        <i [attr.data-on]="segment <= cell.filledSegments ? '' : null"></i>
                      }
                    </span>
                    <span class="row-pct" aria-hidden="true">{{
                      cell.percentText ? cell.percentText + '%' : cell.placeholder || '—'
                    }}</span>
                    <span class="row-flag" aria-hidden="true">{{ cell.flagGlyph }}</span>
                  </li>
                }
              </ul>
            }
          }
          <!-- The dials show these readings on the closed cell, so the ledger
               shows them too: a usage-only provider must not look empty. -->
          @for (tile of provider.extraTiles; track tile.id) {
            <p class="meter-row" data-testid="limit-meter" [attr.data-tile-id]="tile.id" [ptahTooltip]="tile.caption || tile.label">
              <span class="sr-only">{{ tile.label }}: {{ tile.value }}</span>
              <span class="row-win" aria-hidden="true">{{ tile.label }}</span>
              <span class="meter-value" aria-hidden="true">{{ tile.value }}</span>
            </p>
          }
          @if (!provider.cells.length && provider.usage; as usage) {
            <p class="prov-note" data-testid="limit-usage">{{ usage.summary }}</p>
          }
          @if (reasonLine(provider); as reason) {
            <p class="prov-note" data-testid="limits-ledger-reason">{{ reason }}</p>
          }
          <div class="detail-panel" [id]="panelIdOf(provider.id)" [hidden]="!open" data-testid="limit-detail">
            <ptah-inspector-limits-details [provider]="provider" />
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
                  {{ tile.detailLines.join(' · ') }}
                } @else {
                  {{ tile.label }}: {{ tile.value }}
                }
              </p>
            }
          </div>
        </div>
      }
    </div>
  `,
  styles: `
    :host {
      --ledger-muted: var(--base-content-muted, oklch(var(--bcm, var(--bc))));
      display: block;
      color: var(--base-content, oklch(var(--bc)));
      font-size: 11px;
    }
    /* Each provider sits in its own light card: a thin border, no fill, so the
       rows of one provider no longer run into the next. */
    .provider {
      padding: var(--ptah-space-1) var(--ptah-space-2);
      border: 1px solid var(--surface-border);
      border-radius: var(--ptah-card-radius);
    }
    .provider + .provider {
      margin-top: var(--ptah-space-2);
    }
    .disclose {
      display: flex;
      align-items: center;
      gap: var(--ptah-space-2);
      width: 100%;
      min-height: 24px;
      padding: 0;
      border: 0;
      border-radius: var(--rounded-btn);
      background: transparent;
      font: inherit;
      color: inherit;
      cursor: pointer;
    }
    .disclose:hover {
      background: var(--surface-block-fill-hover);
    }
    .disclose:focus-visible {
      outline: 2px solid var(--base-content, oklch(var(--bc)));
      outline-offset: -2px;
    }
    .prov-name,
    .prov-account {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .prov-name {
      font-weight: 600;
    }
    .prov-account {
      padding-inline: var(--ptah-space-1);
      border: 1px solid var(--surface-border);
      border-radius: var(--rounded-btn);
      font-family: ui-monospace, monospace;
      font-size: 10px;
      color: var(--ledger-muted);
    }
    .chev-ic {
      flex: none;
      margin-left: auto;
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
    .windows {
      list-style: none;
      padding: 0;
      margin: 0;
    }
    .row {
      display: grid;
      grid-template-columns: 56px minmax(0, 1fr) 40px 12px;
      align-items: center;
      gap: var(--ptah-space-2);
      min-height: 24px;
    }
    .row-win {
      min-width: 0;
      overflow: hidden;
      font-size: 11px;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--ledger-muted);
    }
    .row-pct {
      font-size: 12px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      text-align: right;
      color: currentColor;
    }
    .row-flag {
      width: 12px;
      font-size: 10px;
      line-height: 1;
      text-align: center;
    }
    .segs {
      display: flex;
      gap: 2px;
      height: 6px;
      min-width: 0;
    }
    .segs i {
      flex: 1;
      border-radius: var(--rounded-btn);
      background: var(--surface-border);
    }
    .segs i[data-on] {
      background: currentColor;
    }
    .row[data-state='healthy'] {
      color: var(--state-ink-done);
    }
    .row[data-state='warning'] {
      color: var(--state-ink-need);
    }
    .row[data-state='at-limit'] {
      color: var(--state-ink-err);
    }
    .row[data-state='unconfirmed'] {
      color: var(--state-ink-idle, var(--ledger-muted));
    }
    .row[data-state='muted'] {
      color: var(--ledger-muted);
    }
    .row[data-state='unconfirmed'] .segs i {
      outline: 1px dashed currentColor;
      outline-offset: -1px;
    }
    .row[data-state='unconfirmed'] .segs i[data-on] {
      background: color-mix(in oklch, currentColor 45%, transparent);
    }
    .meter-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--ptah-space-2);
      min-height: 24px;
      margin: 0;
    }
    .meter-value {
      font-size: 12px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }
    .fam-row,
    .prov-note {
      margin: 0;
      overflow-wrap: anywhere;
      line-height: 1.5;
      color: var(--ledger-muted);
    }
    .fam-row {
      margin-top: var(--ptah-space-1);
      font-weight: 600;
    }
    .detail-panel {
      margin-top: var(--ptah-space-1);
      padding: var(--ptah-space-2);
      border-top: 1px solid var(--surface-border);
      background: var(--surface-block-fill);
      line-height: 1.5;
      color: var(--ledger-muted);
    }
    .det-item {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .det-item + .det-item {
      border-top: 1px solid var(--surface-border);
      margin-top: var(--ptah-space-1);
      padding-top: var(--ptah-space-1);
    }
  `,
})
export class InspectorLimitsLedgerComponent {
  protected readonly spendPrefix = SPEND_TILE_PREFIX;
  readonly providers = input.required<readonly InspectorLimitProvider[]>();
  readonly sessionId = input<string | null>(null);

  protected readonly usageHasRows = usageHasRows;
  protected readonly segments = Array.from(
    { length: LEDGER_SEGMENTS },
    (_unused, index) => index + 1,
  );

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

  protected close(event: Event, providerId: string, disclosure: HTMLButtonElement): void {
    if (!this.isOpen(providerId)) return;
    event.stopPropagation();
    event.preventDefault();
    this.expansion.setOpen(this.expansionKey(), providerId, false);
    disclosure.focus();
  }

  /**
   * The provider notice, or `null` when the usage rows already print that
   * same sentence. Only those rows carry a reason of their own; the digest
   * line does not, so the notice stays beside it.
   */
  protected reasonLine(provider: InspectorLimitProvider): string | null {
    const usage = provider.usage;
    const printedByRows =
      usage !== null &&
      usageHasRows(usage) &&
      provider.reason === usage.reason;
    return printedByRows ? null : provider.reason;
  }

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
