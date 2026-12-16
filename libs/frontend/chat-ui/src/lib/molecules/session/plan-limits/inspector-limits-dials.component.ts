import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject, input } from '@angular/core';
import {
  PtahTooltipDirective,
  PlanLimitUsageRowsComponent,
  ProviderMarkComponent,
} from '@ptah-extension/ui';
import {
  usageHasRows,
  type InspectorLimitProvider,
} from './inspector-limit-presentation';
import { StatsTileExpansionState } from './stats-tile-expansion.state';
import { newPanelId } from './stats-tile.styles';

/**
 * The inspector's plan-limit section as concept B "Dials"
 * (TASK_2026_2492, prototype `prototypes/v2.1.html`, chosen by the user on
 * 2026-12-16 in place of concepts C and D).
 *
 * One cell per provider, one ring per limit window. The ring carries the bare
 * percent, the cap under it names the window, and the provider mark and name
 * sit at the foot of the cell. A provider with model families takes a cell of
 * full width with one row per family, so two families never share a ring.
 *
 * What stays visible, by the user's standing decisions:
 *
 * 1. An unknown percent stays unknown. The ring draws no arc and the dial
 *    reads `n/a`; it is never a zero and never a full ring.
 * 2. The reason line — a sign-in prompt, a retry cooldown, a reader failure —
 *    is a line under the grid in every state, never a tooltip alone.
 * 3. A provider that reports no window but does report recorded usage keeps
 *    that digest on its own cell, so the reading cannot vanish.
 *
 * Each ring is a `<button>`, so a keyboard reaches the same tooltip facts as
 * a pointer, and it holds phrasing content only. The disclosure of a cell
 * opens the detail panel of that one provider.
 */
@Component({
  selector: 'ptah-inspector-limits-dials',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PtahTooltipDirective,
    PlanLimitUsageRowsComponent,
    ProviderMarkComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="dial-grid" data-testid="limits-dials">
      @for (provider of providers(); track provider.id) {
        <div
          class="cell"
          [class.cell-wide]="provider.hasFamilies"
          data-testid="limit-cell"
          [attr.data-provider-id]="provider.id"
        >
          @if (provider.hasFamilies) {
            @for (family of provider.families; track family.group) {
              @if (family.group) {
                <div class="family-row" [attr.data-family]="family.group">
                  <button
                    type="button"
                    class="fam-label"
                    [ptahTooltip]="family.tooltip"
                    [attr.aria-label]="family.tooltip"
                  >
                    {{ family.group }}
                  </button>
                  <span class="dial-pair">
                    @for (cell of family.cells; track cell.id) {
                      <ng-container
                        [ngTemplateOutlet]="gauge"
                        [ngTemplateOutletContext]="{ $implicit: cell }"
                      />
                    }
                  </span>
                </div>
              } @else {
                <span class="dial-pair">
                  @for (cell of family.cells; track cell.id) {
                    <ng-container
                      [ngTemplateOutlet]="gauge"
                      [ngTemplateOutletContext]="{ $implicit: cell }"
                    />
                  }
                </span>
              }
            }
          } @else {
            <span class="dial-pair">
              @for (cell of provider.cells; track cell.id) {
                <ng-container
                  [ngTemplateOutlet]="gauge"
                  [ngTemplateOutletContext]="{ $implicit: cell }"
                />
              }
              <!-- Credits, an individual allowance or local usage are meters,
                   not windows: no percent, so no ring. The value still shows,
                   because it is the whole reading of that provider. -->
              @for (tile of provider.extraTiles; track tile.id) {
                <button
                  type="button"
                  class="meter"
                  data-testid="limit-meter"
                  [attr.data-tile-id]="tile.id"
                  [ptahTooltip]="tile.caption || tile.label"
                  [attr.aria-label]="tile.label + ': ' + tile.value"
                >
                  <span class="meter-value">{{ tile.value }}</span>
                  <span class="gauge-cap">{{ tile.label }}</span>
                </button>
              }
              <!-- Recorded spend and tokens are the whole reading of a
                   provider that reports no window, so the digest stays on the
                   cell; the detail panel lists every row. -->
              @if (!provider.cells.length && provider.usage; as usage) {
                <span class="cap-only" data-testid="limit-usage">{{ usage.summary }}</span>
              }
            </span>
          }

          <!-- A long provider name clips at the 360 pixel dock, so the full
               name rides a tooltip and the accessible name of the foot. -->
          <span
            class="cell-foot"
            [ptahTooltip]="nameTooltip(provider)"
            [attr.aria-label]="nameTooltip(provider)"
            data-testid="limit-cell-name"
          >
            <ptah-provider-mark [providerId]="provider.providerId" size="sm" />
            <span class="cell-name">{{ provider.label }}</span>
          </span>

          <button
            type="button"
            class="disclose"
            data-testid="limit-cell-disclose"
            [attr.aria-expanded]="isOpen(provider.id)"
            [attr.aria-controls]="panelIdOf(provider.id)"
            [attr.aria-label]="discloseLabel(provider)"
            (click)="toggle(provider.id)"
          >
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

          @if (isOpen(provider.id)) {
            <div class="detail-panel" [id]="panelIdOf(provider.id)" data-testid="limit-detail">
              <!-- The families partition the same cells as the flat list, so
                   listing them alone names every window exactly once. -->
              @for (family of provider.families; track family.group) {
                @for (cell of family.cells; track cell.id) {
                  <p class="det-item" [attr.data-window-key]="cell.windowKey">
                    @if (family.group) {
                      {{ family.group }} · {{ cell.tooltip }}
                    } @else {
                      {{ cell.tooltip }}
                    }
                  </p>
                }
              }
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
              @for (line of provider.ownerDetails; track $index) {
                <p class="det-item" data-testid="limit-detail-owner">{{ line }}</p>
              }
              @for (tile of provider.extraTiles; track tile.id) {
                <p class="det-item" [attr.data-tile-id]="tile.id" data-testid="plan-extra-tile">
                  {{ tile.label }}: {{ tile.value }}
                </p>
              }
            </div>
          }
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
    <!-- One ring per window. A provider that reports no window at all has no
         ring to draw: it states the absence in words instead of drawing a
         reading it does not have. -->
    <ng-template #gauge let-cell>
      @if (cell.windowKey === null) {
        <button
          type="button"
          class="gauge gauge-flat"
          data-testid="limit-gauge"
          [attr.data-state]="cell.state"
          [ptahTooltip]="cell.tooltip"
          [attr.aria-label]="cell.ariaLabel"
        >
          <span class="cap-only" data-testid="limit-no-source">{{ cell.shortLabel }}</span>
        </button>
      } @else {
        <button
          type="button"
          class="gauge"
          data-testid="limit-gauge"
          [attr.data-window-key]="cell.windowKey"
          [attr.data-state]="cell.state"
          [style.--pct]="cell.percent ?? 0"
          [ptahTooltip]="cell.tooltip"
          [attr.aria-label]="cell.ariaLabel"
        >
          <span class="dial">
            <svg class="ring-gauge" viewBox="0 0 36 36" aria-hidden="true" focusable="false">
              <circle class="ring-track" cx="18" cy="18" r="15.9" pathLength="100" />
              @if (cell.percent !== null) {
                <circle class="ring-arc" cx="18" cy="18" r="15.9" pathLength="100" />
              }
            </svg>
            @if (cell.percentText) {
              <span class="dial-value">{{ cell.percentText }}</span>
            } @else {
              <span class="dial-value dial-na">{{ cell.placeholder || '—' }}</span>
            }
          </span>
          <span class="gauge-cap">{{ cell.shortLabel }}</span>
        </button>
      }
    </ng-template>
  `,
  styles: `
    .dial-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: var(--ptah-space-1);
    }
    @container (max-width: 300px) {
      .dial-grid {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }
    }
    .cell {
      position: relative;
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: var(--ptah-space-1);
      min-width: 0;
      padding: var(--ptah-space-1);
      border: 1px solid var(--surface-border);
      border-radius: var(--ptah-card-radius-inset);
      background: var(--surface-block-fill);
      color: var(--base-content);
    }
    .cell-wide {
      grid-column: 1 / -1;
    }
    /* Twin rings sit side by side, never concentric: two readings of the same
       provider must stay separately readable. */
    .dial-pair {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      gap: var(--ptah-space-1);
      min-height: 40px;
      max-width: 100%;
    }
    .gauge,
    .meter {
      display: inline-flex;
      flex-direction: column;
      align-items: center;
      gap: 1px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--base-content-muted);
      font: inherit;
      cursor: pointer;
    }
    .gauge:focus-visible,
    .meter:focus-visible,
    .fam-label:focus-visible,
    .disclose:focus-visible {
      outline: 2px solid var(--base-content);
      outline-offset: 2px;
      border-radius: var(--rounded-btn);
    }
    .dial {
      position: relative;
      display: grid;
      place-items: center;
      width: 28px;
      height: 28px;
    }
    .ring-gauge {
      display: block;
      width: 28px;
      height: 28px;
      transform: rotate(-90deg);
    }
    .ring-track {
      fill: none;
      stroke: var(--surface-border);
      stroke-width: 3;
    }
    .ring-arc {
      fill: none;
      stroke: currentColor;
      stroke-width: 3;
      stroke-linecap: round;
      stroke-dasharray: var(--pct) 100;
    }
    .dial-value {
      position: absolute;
      inset: 0;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 9.5px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      line-height: 1;
      color: var(--base-content);
      pointer-events: none;
    }
    .dial-na {
      font-size: 8.5px;
      color: var(--base-content-muted);
    }
    .meter-value {
      font-size: 10px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: var(--base-content);
    }
    .meter,
    .gauge-flat {
      justify-content: center;
      min-height: 28px;
    }
    .gauge-cap {
      max-width: 54px;
      overflow: hidden;
      font-size: 9px;
      line-height: 1.2;
      color: var(--base-content-muted);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    /* The state comes from the window's own state field, never the percent,
       and it rides the data-state attribute, not a class: ui-class-audit
       cannot prove a built class expression safe. */
    .gauge[data-state='healthy'] {
      color: var(--state-ink-done);
    }
    .gauge[data-state='warning'] {
      color: var(--state-ink-need);
    }
    .gauge[data-state='at-limit'] {
      color: var(--state-ink-err);
    }
    .gauge[data-state='unconfirmed'] {
      color: var(--state-ink-idle);
    }
    .gauge[data-state='muted'] {
      color: var(--base-content-muted);
    }
    /* Not confirmed reads without a sixth ink: the track goes dashed. */
    .gauge[data-state='unconfirmed'] .ring-track {
      stroke-dasharray: 2 2;
    }
    .cap-only {
      display: flex;
      align-items: center;
      min-height: 28px;
      font-size: 10px;
      line-height: 1.3;
      color: var(--base-content-muted);
      overflow-wrap: anywhere;
    }
    .cell-foot {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
      max-width: 100%;
    }
    .cell-name {
      overflow: hidden;
      font-size: 10.5px;
      color: var(--base-content-muted);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .family-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: var(--ptah-space-1);
      align-self: stretch;
      min-width: 0;
    }
    .family-row .dial-pair {
      min-height: 0;
      flex: none;
    }
    .fam-label {
      flex: 1 1 0;
      min-width: 0;
      overflow: hidden;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--base-content-muted);
      font: inherit;
      font-size: 10px;
      text-align: start;
      text-overflow: ellipsis;
      white-space: nowrap;
      cursor: pointer;
    }
    .disclose {
      position: absolute;
      top: 2px;
      right: 2px;
      display: grid;
      place-items: center;
      width: 16px;
      height: 16px;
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
    .chev-ic {
      display: block;
      width: 11px;
      height: 11px;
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
      align-self: stretch;
      width: 100%;
      box-sizing: border-box;
      margin-top: var(--ptah-space-1);
      padding-top: var(--ptah-space-1);
      border-top: 1px solid var(--surface-border);
      font-size: 10.5px;
      line-height: 1.45;
      color: var(--base-content-muted);
    }
    .det-item {
      margin: 0;
      overflow-wrap: anywhere;
    }
    .det-item + .det-item {
      margin-top: 2px;
    }
    .dial-notice {
      margin: var(--ptah-space-1) 0 0;
      font-size: 11px;
      line-height: 1.4;
      color: var(--base-content-muted);
    }
  `,
})
export class InspectorLimitsDialsComponent {
  readonly providers = input.required<readonly InspectorLimitProvider[]>();
  readonly sessionId = input<string | null>(null);

  protected readonly usageHasRows = usageHasRows;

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

  /**
   * The cell is narrow, so a long provider name clips to an ellipsis. The full
   * name, with the account that tells two cells of one provider apart, stays
   * reachable by tooltip and by screen reader.
   */
  protected nameTooltip(provider: InspectorLimitProvider): string {
    return provider.account
      ? `${provider.label} (${provider.account})`
      : provider.label;
  }

  /**
   * An icon-only control has no text to fall back on, so the name states what
   * it does and for which provider. A provider with no readable window
   * promises no windows rather than a count of zero.
   */
  protected discloseLabel(provider: InspectorLimitProvider): string {
    // The families partition the same cells, so only the flat list is counted,
    // and the stand-in cell of a provider with no window counts none: a name
    // must not promise a window that is not there.
    const windows = provider.cells.filter(
      (cell) => cell.windowKey !== null,
    ).length;
    const open = this.isOpen(provider.id);
    if (windows === 0) {
      return open
        ? `Hide the plan limit detail of ${provider.label}`
        : `Show the plan limit detail of ${provider.label}`;
    }
    return open
      ? `Hide the plan limit detail of ${provider.label}`
      : `Show every plan limit window of ${provider.label}, ${windows} in total`;
  }

  private expansionKey(): string {
    return this.expansion.sessionKey(this, this.sessionId());
  }
}
