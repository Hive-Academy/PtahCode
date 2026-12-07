import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import {
  PtahDescriptionItemComponent,
  PtahDescriptionListComponent,
  PtahSectionHeaderComponent,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import { BarChart3 } from 'lucide-angular';

let nextNodeStatsId = 0;

export interface CommandNodeStatsRow {
  readonly label: string;
  readonly value: string;
  /** Estimated figure: shown with a `~` prefix and announced as "estimated". */
  readonly provisional?: boolean;
}

export interface CommandNodeStatsVm {
  readonly kind: 'session' | 'subagent' | 'lane' | 'child' | 'empty';
  /** Missing values are omitted by the caller; the grid reflows. */
  readonly rows: readonly CommandNodeStatsRow[];
}

/**
 * The Stats tab "This node" group: a compact label/value list without a card frame.
 * `empty` means no session yet; a known node with no figures reads as missing data.
 */
@Component({
  selector: 'ptah-command-node-stats',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PtahDescriptionItemComponent,
    PtahDescriptionListComponent,
    PtahSectionHeaderComponent,
    PtahStatePanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  template: `
    <ng-template #emptyState let-body let-test="test">
      <ptah-state-panel
        class="block py-[var(--ptah-space-6)]"
        state="empty"
        density="compact"
        [icon]="emptyIcon"
        [body]="body"
        [attr.data-test]="test"
      />
    </ng-template>
    @if (vm().kind === 'empty') {
      <ng-container
        [ngTemplateOutlet]="emptyState"
        [ngTemplateOutletContext]="{
          $implicit: 'Stats appear after the first turn.',
          test: 'stats-empty',
        }"
      />
    } @else {
      <section
        class="flex flex-col gap-2"
        [attr.aria-labelledby]="headingId"
      >
        <ptah-section-header
          heading="This node"
          size="group"
          [level]="3"
          [headingId]="headingId"
        />
        @if (vm().rows.length > 0) {
          <ptah-description-list density="compact" data-test="stats-grid">
            <!-- A bound value never waits for the item's post-render slot probe, so a reused
                 or new row cannot show the "Not set" placeholder for a value that exists (VR-03). -->
            @for (row of vm().rows; track row.label) {
              <div
                ptahDescriptionItem
                class="[&>dd:first-of-type]:font-semibold [&>dd:first-of-type]:tabular-nums"
                data-test="stats-row"
                [term]="row.label"
                [value]="display(row)"
                [attr.title]="display(row)"
              >
                @if (row.provisional) {
                  <span class="sr-only"> estimated</span>
                }
              </div>
            }
          </ptah-description-list>
        } @else {
          <ng-container
            [ngTemplateOutlet]="emptyState"
            [ngTemplateOutletContext]="{
              $implicit: 'No session data for this agent.',
              test: 'stats-missing',
            }"
          />
        }
      </section>
    }
  `,
})
export class CommandNodeStatsComponent {
  public readonly vm = input.required<CommandNodeStatsVm>();
  public readonly headingId = `command-node-stats-${++nextNodeStatsId}`;
  protected readonly emptyIcon = BarChart3;

  public display(row: CommandNodeStatsRow): string {
    return row.provisional ? `~${row.value}` : row.value;
  }
}
