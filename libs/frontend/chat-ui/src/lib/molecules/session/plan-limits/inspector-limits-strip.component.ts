import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import {
  PtahTooltipDirective,
  ProviderMarkComponent,
} from '@ptah-extension/ui';
import { type InspectorLimitProvider } from './inspector-limit-presentation';

/**
 * The closed state of the inspector's plan-limit section (TASK_2026_2492,
 * concept C "Ticker"): one strip of chips, one chip per limit window.
 *
 * The chip carries the short window name and one number. Everything else —
 * the account, the reset, the source and the reason a reading is not
 * confirmed — lives in the tooltip, which `ptahTooltip` also opens on focus,
 * so a keyboard reaches the same facts as a pointer.
 *
 * A chip is a `<button>`, so it holds phrasing content only (`span`, `svg`):
 * flow content inside a button is invalid and it broke the prototype review.
 */
@Component({
  selector: 'ptah-inspector-limits-strip',
  standalone: true,
  imports: [NgTemplateOutlet, PtahTooltipDirective, ProviderMarkComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="strip" data-testid="limits-strip">
      @for (provider of providers(); track provider.id) {
        <span
          class="cluster"
          [class.cluster-wide]="provider.hasFamilies"
          data-testid="limit-cluster"
          [attr.data-provider-id]="provider.id"
        >
          <ptah-provider-mark [providerId]="provider.providerId" size="sm" />
          <span class="cluster-name">{{ provider.label }}</span>
          @for (family of provider.families; track family.group) {
            @if (family.group) {
              <span class="fam-line" [attr.data-family]="family.group">
                <button
                  type="button"
                  class="fam-label"
                  [ptahTooltip]="family.tooltip"
                  [attr.aria-label]="family.tooltip"
                >
                  {{ family.group }}
                </button>
                @for (cell of family.cells; track cell.id) {
                  <ng-container
                    [ngTemplateOutlet]="chip"
                    [ngTemplateOutletContext]="{ $implicit: cell }"
                  />
                }
              </span>
            } @else {
              @for (cell of family.cells; track cell.id) {
                <ng-container
                  [ngTemplateOutlet]="chip"
                  [ngTemplateOutletContext]="{ $implicit: cell }"
                />
              }
            }
          }
          <!-- A provider whose only reading is a meter (credits, a request
               count, local usage) has no window chip, so the value would
               vanish from the closed state. -->
          @for (tile of provider.extraTiles; track tile.id) {
            <button
              type="button"
              class="chip chip-muted"
              data-testid="limit-extra-chip"
              [attr.data-tile-id]="tile.id"
              [ptahTooltip]="tile.caption || tile.label"
              [attr.aria-label]="tile.label + ': ' + tile.value"
            >
              <span class="chip-win">{{ tile.label }}</span>
              <span class="chip-num">{{ tile.value }}</span>
            </button>
          }
          <!-- Recorded spend and tokens are the whole reading of a provider
               that reports no window. The one-line digest keeps the value on
               the provider's row; the ledger shows every cell. -->
          @if (provider.usage; as usage) {
            <span class="usage" data-testid="limit-usage">{{
              usage.summary
            }}</span>
          }
        </span>
      }
    </div>
    <!-- A sign-in prompt, a retry cooldown or a reader failure stays readable
         in the closed state instead of hiding inside a tooltip. -->
    @for (provider of providers(); track provider.id) {
      @if (provider.reason) {
        <p
          class="strip-notice"
          [attr.data-provider-id]="provider.id"
          data-testid="limits-strip-reason"
        >
          {{ provider.label }}: {{ provider.reason }}
        </p>
      }
    }
    <ng-template #chip let-cell>
      <button
        type="button"
        class="chip"
        data-testid="limit-chip"
        [attr.data-window-key]="cell.windowKey"
        [attr.data-state]="cell.state"
        [ptahTooltip]="cell.tooltip"
        [attr.aria-label]="cell.ariaLabel"
      >
        <span class="chip-win">{{ cell.shortLabel }}</span>
        @if (cell.flagGlyph) {
          <span class="chip-glyph" aria-hidden="true">{{
            cell.flagGlyph
          }}</span>
        }
        @if (cell.percentText) {
          <span class="chip-num">{{ cell.percentText }}</span>
        } @else if (cell.placeholder) {
          <span class="chip-na">{{ cell.placeholder }}</span>
        }
        @if (cell.percent !== null) {
          <span class="chip-bar" aria-hidden="true"
            ><i [style.--pct.%]="cell.percent"></i
          ></span>
        }
      </button>
    </ng-template>
  `,
  styles: `
    .strip {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: var(--ptah-space-1);
    }
    .cluster {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
    }
    /* A provider with model families needs its own line: its windows wrap
       under the name instead of pushing the next provider off the strip. */
    .cluster-wide {
      flex: 1 0 100%;
      flex-wrap: wrap;
    }
    .cluster-name {
      max-width: 92px;
      overflow: hidden;
      font-size: 11px;
      font-weight: 600;
      text-overflow: ellipsis;
      white-space: nowrap;
      color: var(--base-content);
    }
    .fam-line {
      display: flex;
      flex: 1 0 100%;
      align-items: center;
      gap: 4px;
      min-width: 0;
      padding-left: 18px;
    }
    .fam-label {
      flex: 0 1 auto;
      max-width: 118px;
      padding: 0;
      overflow: hidden;
      border: 0;
      background: transparent;
      font: inherit;
      font-size: 10px;
      text-align: left;
      text-decoration: underline dotted;
      text-overflow: ellipsis;
      text-underline-offset: 2px;
      white-space: nowrap;
      color: var(--base-content-muted);
      cursor: help;
    }
    .fam-label:hover {
      color: var(--base-content);
    }
    .fam-label:focus-visible {
      outline: 2px solid var(--base-content);
      outline-offset: 2px;
    }
    .chip {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 3px;
      height: 22px;
      padding: 0 5px 3px;
      overflow: hidden;
      border: 1px solid var(--surface-border);
      border-radius: var(--ptah-card-radius-inset);
      background: var(--surface-block-fill);
      color: var(--base-content);
      font: inherit;
      cursor: pointer;
    }
    .chip:hover {
      background: var(--surface-block-fill-hover);
    }
    /* base-content, not primary: primary is about 1.40:1 on the light
       surface and fails the 3:1 minimum for a focus indicator. */
    .chip:focus-visible {
      outline: 2px solid var(--base-content);
      outline-offset: 2px;
    }
    .chip-win {
      font-size: 9px;
      letter-spacing: 0.02em;
      color: var(--base-content-muted);
    }
    .chip-num {
      font-size: 12px;
      font-weight: 600;
      font-variant-numeric: tabular-nums;
      color: currentColor;
    }
    .chip-na {
      font-size: 11px;
      font-weight: 600;
      color: var(--base-content-muted);
    }
    .chip-glyph {
      font-size: 9px;
      line-height: 1;
      color: currentColor;
    }
    .chip-bar {
      position: absolute;
      right: 0;
      bottom: 0;
      left: 0;
      height: 2px;
      background: var(--surface-border);
    }
    .chip-bar i {
      display: block;
      width: var(--pct);
      height: 100%;
      background: currentColor;
    }
    /* The state comes from the window's own state field, never the percent.
       It rides the data-state attribute, not a class, so the chip keeps one
       static class list: ui-class-audit cannot prove a built class expression
       safe. */
    .chip[data-state='healthy'] {
      color: var(--state-ink-done);
    }
    .chip[data-state='warning'] {
      color: var(--state-ink-need);
    }
    .chip[data-state='at-limit'] {
      color: var(--state-ink-err);
      border-color: var(--state-ink-err);
    }
    .chip[data-state='unconfirmed'] {
      color: var(--state-ink-idle);
      border-style: dashed;
    }
    /* The extra-meter chip has no state of its own, so it keeps the class. */
    .chip-muted,
    .chip[data-state='muted'] {
      color: var(--base-content-muted);
      border-style: dashed;
    }
    .strip-notice {
      margin: var(--ptah-space-1) 0 0;
      font-size: 11px;
      line-height: 1.4;
      color: var(--base-content-muted);
    }

    /* The usage digest is a reading, not a control: no chip border, and it
       truncates rather than wrap the provider's row onto a second line. */
    .usage {
      overflow: hidden;
      flex: 0 1 auto;
      min-width: 0;
      font-size: 11px;
      color: var(--base-content-muted);
      text-overflow: ellipsis;
      white-space: nowrap;
    }
  `,
})
export class InspectorLimitsStripComponent {
  readonly providers = input.required<readonly InspectorLimitProvider[]>();
}
