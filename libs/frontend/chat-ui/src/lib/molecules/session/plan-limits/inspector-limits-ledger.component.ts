import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import {
  PtahTooltipDirective,
  PlanLimitUsageRowsComponent,
  ProviderMarkComponent,
} from '@ptah-extension/ui';
import {
  usageHasRows,
  LEDGER_SEGMENTS,
  type InspectorLimitProvider,
} from './inspector-limit-presentation';

/**
 * The open state of the inspector's plan-limit section (TASK_2026_2492,
 * concept D "Ledger"): one row per limit window, in a fixed five-column grid,
 * so the bars and the percents line up down the whole section.
 *
 * It reads the same cells as the closed strip, so the two states can never
 * disagree. Beside the windows it keeps the facts the strip leaves out: the
 * provider notice, the owner lines, and the tiles that are not windows
 * (credits, individual allowance, local usage).
 */
@Component({
  selector: 'ptah-inspector-limits-ledger',
  standalone: true,
  imports: [
    PtahTooltipDirective,
    PlanLimitUsageRowsComponent,
    ProviderMarkComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div data-testid="limits-ledger">
      @for (provider of providers(); track provider.id) {
        <div
          class="limit-row"
          data-testid="limit-provider"
          [attr.data-provider-id]="provider.id"
        >
          <div class="prov-head">
            <ptah-provider-mark [providerId]="provider.providerId" size="sm" />
            <span class="prov-name">{{ provider.label }}</span>
            <!-- Two accounts of one provider share a name; the account is
                 what tells their blocks apart. -->
            @if (provider.account) {
              <span class="prov-account" data-testid="limit-account">{{
                provider.account
              }}</span>
            }
          </div>
          @for (family of provider.families; track family.group) {
            @if (family.group) {
              <p class="fam-row" [attr.data-family]="family.group">
                {{ family.group }}
              </p>
            }
            @for (cell of family.cells; track cell.id) {
              <button
                type="button"
                class="row"
                data-testid="limit-row"
                [attr.data-window-key]="cell.windowKey"
                [attr.data-state]="cell.state"
                [ptahTooltip]="cell.tooltip"
                [attr.aria-label]="cell.ariaLabel"
              >
                <span class="row-ind" aria-hidden="true"></span>
                <span class="row-win">{{ cell.label }}</span>
                <span class="segs" aria-hidden="true">
                  @for (segment of segments; track segment) {
                    <i [class.on]="segment <= cell.filledSegments"></i>
                  }
                </span>
                <span class="row-pct">{{
                  cell.percentText ? cell.percentText + '%' : cell.placeholder
                }}</span>
                <span class="row-flag" aria-hidden="true">{{
                  cell.flagGlyph
                }}</span>
              </button>
            }
          }
          <!-- A provider that reports no window reports recorded usage
               instead. The shared rows render every cell and the spend by
               period, so the open state holds the whole reading. -->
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
              <!-- The chat builder puts the whole reading in the digest, so
                   the open state shows that rather than an empty list. -->
              <p class="prov-note" data-testid="limit-usage-summary">
                {{ usage.summary }}
              </p>
            }
          }
          <!-- The usage rows carry their own reason line, so repeating it
               here would print the same sentence twice. -->
          @if (reasonLine(provider); as reason) {
            <p class="prov-note" data-testid="limits-ledger-reason">
              {{ reason }}
            </p>
          }
          @for (line of provider.ownerDetails; track $index) {
            <p class="prov-note" data-testid="limits-ledger-owner">
              {{ line }}
            </p>
          }
          <!-- Credits, individual allowance and local usage are not windows,
               so they keep their own line under the provider's windows. -->
          @for (tile of provider.extraTiles; track tile.id) {
            <p
              class="prov-extra"
              [attr.data-tile-id]="tile.id"
              data-testid="plan-extra-tile"
            >
              <span>{{ tile.label }}</span>
              <span class="prov-extra-value">{{ tile.value }}</span>
            </p>
            <!-- The reset and the source qualify the value above, so dropping
                 them would leave an unqualified number. -->
            @if (tile.chip; as chip) {
              @if (chip.text !== tile.value) {
                <p class="prov-note">{{ chip.text }}</p>
              }
            }
            @if (tile.resetLine) {
              <p class="prov-note">{{ tile.resetLine }}</p>
            }
          }
        </div>
      }
    </div>
  `,
  styles: `
    .limit-row + .limit-row {
      margin-top: var(--ptah-space-1);
      border-top: 1px solid var(--surface-border);
    }
    .prov-head {
      display: flex;
      align-items: center;
      gap: var(--ptah-space-2);
      height: 20px;
    }
    .prov-account {
      flex: none;
      font-family: ui-monospace, monospace;
      font-size: 10px;
      color: var(--base-content-muted);
    }
    .prov-name {
      min-width: 0;
      max-width: 100%;
      overflow: hidden;
      font-size: 11px;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--base-content);
    }
    /* One grid on every row, so a bar never moves between providers. */
    .row {
      display: grid;
      grid-template-columns: 16px 56px 1fr 40px 12px;
      align-items: center;
      gap: var(--ptah-space-2);
      width: 100%;
      height: 24px;
      padding: 0;
      border: 0;
      background: transparent;
      color: var(--base-content);
      font: inherit;
      text-align: left;
      cursor: pointer;
    }
    .row:hover {
      background: var(--surface-block-fill-hover);
    }
    /* base-content, not primary: primary is about 1.40:1 on the light
       surface and fails the 3:1 minimum for a focus indicator. */
    .row:focus-visible {
      outline: 2px solid var(--base-content);
      outline-offset: -2px;
    }
    /* The empty first cell indents the bar under the mark column. */
    .row-ind {
      width: 100%;
      min-width: 0;
      height: 2px;
      background: transparent;
    }
    .row-win {
      min-width: 0;
      overflow: hidden;
      font-size: 11px;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--base-content-muted);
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
      border-radius: 1px;
      background: var(--surface-border);
    }
    .segs i.on {
      background: currentColor;
    }
    /* The state sits on the row, so segments, percent and flag share one ink.
       It comes from the window's state field, never the percent, and it rides
       the data-state attribute, not a class: ui-class-audit cannot prove a
       built class expression safe. */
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
      color: var(--state-ink-idle);
    }
    .row[data-state='muted'] {
      color: var(--base-content-muted);
    }
    /* Not confirmed reads without a sixth ink: one dashed track, same fill. */
    .row[data-state='unconfirmed'] .segs {
      height: 8px;
      padding: 1px;
      border: 1px dashed currentColor;
      border-radius: 2px;
    }
    .fam-row {
      min-width: 0;
      height: 18px;
      margin: 0;
      padding-left: 28px;
      overflow: hidden;
      font-size: 11px;
      line-height: 1.6;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--base-content-muted);
    }
    .prov-note {
      margin: 0;
      padding-left: 24px;
      font-size: 11px;
      line-height: 1.4;
      color: var(--base-content-muted);
    }
    .prov-extra {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: var(--ptah-space-2);
      margin: 0;
      padding-left: 24px;
      font-size: 11px;
      line-height: 1.5;
      color: var(--base-content-muted);
    }
    .prov-extra-value {
      font-weight: 600;
      font-variant-numeric: tabular-nums;
    }
  `,
})
export class InspectorLimitsLedgerComponent {
  readonly providers = input.required<readonly InspectorLimitProvider[]>();
  protected readonly usageHasRows = usageHasRows;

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
  /** 1…`LEDGER_SEGMENTS`, so an index compares with `filledSegments`. */
  protected readonly segments = Array.from(
    { length: LEDGER_SEGMENTS },
    (_unused, index) => index + 1,
  );
}
