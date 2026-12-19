import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { LEDGER_SEGMENTS, type InspectorLimitProvider } from './inspector-limit-presentation';

@Component({
  selector: 'ptah-inspector-limits-details',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="limit-table" [attr.data-bars]="showBars() ? '' : null">
      @for (family of provider().families; track family.group) {
        @if (family.group) {
          <p class="caption">{{ family.group }}</p>
        }
        @for (cell of family.cells; track cell.id) {
          @if (cell.windowKey !== null) {
            <div class="stat-row" data-testid="limit-stat-row"
              [attr.data-window-key]="cell.windowKey" [attr.data-state]="cell.state">
              <!-- The row prints short values; this text has the state, the note,
                   every reset fact and every source. -->
              <span class="sr-only">{{ cell.tooltip }}</span>
              <span aria-hidden="true">{{ cell.plainLabel }}</span>
              @if (showBars()) {
                <span class="segs" aria-hidden="true">
                  @for (segment of segments; track segment) {
                    <i [attr.data-on]="segment <= cell.filledSegments ? '' : null"></i>
                  }
                </span>
              }
              <span class="reading" aria-hidden="true">{{ cell.percentText ? cell.percentText + '%' : cell.usedText }}</span>
              <span class="reset" aria-hidden="true">{{ cell.resetShort }}</span>
              <span class="source" aria-hidden="true">{{ cell.sourceShort }}</span>
            </div>
          } @else if (!ownerRows().length) {
            <p class="note">{{ cell.label }}</p>
          }
        }
      }
      @for (row of ownerRows(); track $index) {
        @let previous = ownerRows()[$index - 1];
        @if (row.owner !== previous?.owner) {
          <p class="caption">{{ row.owner }}</p>
        }
        @if (row.note) {
          <p class="note" data-testid="limit-detail-owner">{{ row.note }}</p>
        } @else {
          @if (row.group && (row.owner !== previous?.owner || row.group !== previous?.group)) {
            <p class="caption">{{ row.group }}</p>
          }
          <div class="stat-row owner" data-testid="limit-detail-owner">
            @if (row.full) {
              <span class="sr-only">{{ row.full }}</span>
            }
            <span class="owner-label" [attr.aria-hidden]="row.full ? true : null">{{ row.label }}</span>
            <span class="reading" [attr.aria-hidden]="row.full ? true : null">{{ row.value }}</span>
            <span class="reset" [attr.aria-hidden]="row.full ? true : null">{{ row.reset }}</span>
            <span class="source" [attr.aria-hidden]="row.full ? true : null">{{ row.source }}</span>
          </div>
        }
      }
    </div>
  `,
  styles: `
    :host {
      --detail-muted: var(--base-content-muted, oklch(var(--bcm, var(--bc))));
      display: block;
      container-type: inline-size;
      font-size: 10px;
      color: var(--detail-muted);
      overflow-wrap: anywhere;
    }
    /* Not the class "stats": DaisyUI owns that class and clips it to a rounded box. */
    .limit-table {
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) minmax(0, 1fr);
      column-gap: var(--ptah-space-1);
      font-variant-numeric: tabular-nums;
    }
    .limit-table[data-bars] {
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr) minmax(4ch, 0.8fr) minmax(0, 0.85fr) minmax(0, 1.35fr);
    }
    .caption, .note, .stat-row {
      grid-column: 1 / -1;
      margin: 0;
    }
    .caption {
      font-weight: 600;
    }
    .caption:not(:first-child), .stat-row + .stat-row {
      border-top: 1px solid var(--surface-border);
    }
    .stat-row {
      display: grid;
      grid-template-columns: subgrid;
      align-items: center;
      padding-block: 2px;
    }
    .reading {
      font-weight: 600;
      text-align: right;
    }
    .source {
      text-align: right;
    }
    .source, .reset {
      color: var(--detail-muted);
    }
    [data-bars] .owner-label {
      grid-column: span 2;
    }
    .segs {
      display: flex;
      gap: 1px;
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
    [data-state='healthy'] { color: var(--state-ink-done); }
    [data-state='warning'] { color: var(--state-ink-need); }
    [data-state='at-limit'] { color: var(--state-ink-err); }
    [data-state='muted'] { color: var(--detail-muted); }
    [data-state='unconfirmed'] { color: var(--state-ink-idle, var(--detail-muted)); }
    [data-state='unconfirmed'] .segs i {
      outline: 1px dashed currentColor;
      outline-offset: -1px;
    }
    [data-state='unconfirmed'] .segs i[data-on] {
      background: color-mix(in oklch, currentColor 45%, transparent);
    }
    /* Keep metadata below the numbers in a single provider track. */
    @container (max-width: 180px) {
      .limit-table { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
      .limit-table[data-bars] { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) minmax(4ch, 0.75fr); }
      .reset { grid-column: 1; }
      .source { grid-column: 2 / -1; }
    }
    @container (max-width: 135px) {
      .limit-table[data-bars] { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
      [data-bars] .owner-label { grid-column: 1; }
      .segs {
        grid-column: 1 / -1;
        grid-row: 2;
        margin-block: 2px;
      }
      .reading { grid-row: 1; grid-column: 2; }
      .reset, .source { grid-column: 1 / -1; text-align: left; }
    }
  `,
})
export class InspectorLimitsDetailsComponent {
  readonly provider = input.required<InspectorLimitProvider>();
  readonly showBars = input(false);

  protected readonly segments = Array.from({ length: LEDGER_SEGMENTS }, (_, i) => i + 1);

  /**
   * Every row the model supplies is drawn: the panel never compares a row
   * against a chart to decide whether to print it. A provider with one
   * account draws all of its windows above, so its model sends notes only;
   * a provider with several accounts draws no chart, so its model sends the
   * window rows. One reading, one place (TASK_2026_2537_175d).
   */
  protected readonly ownerRows = computed(() => this.provider().ownerDetails);
}
