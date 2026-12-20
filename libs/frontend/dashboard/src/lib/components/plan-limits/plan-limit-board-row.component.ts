import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';
import { SELECTED_BADGE } from '@ptah-extension/shared';
import {
  NativePopoverComponent,
  PlanLimitBadgeComponent,
  ProviderMarkComponent,
  PtahButtonDirective,
  PtahDescriptionListComponent,
  type PlanLimitCardAction,
  type PlanLimitCardVm,
} from '@ptah-extension/ui';
import { BOARD_SEGMENTS, buildBoardRow } from './plan-limit-board-row.model';

let nextRowId = 0;

/**
 * One provider of the Plan limits board (TASK_2026_2547_9da2): a header line,
 * the nearest limit in a circle, then one bar line for each other window.
 * The host sets the column widths, so all rows share one scan column.
 */
@Component({
  selector: 'ptah-plan-limit-board-row',
  standalone: true,
  imports: [
    NativePopoverComponent,
    PlanLimitBadgeComponent,
    ProviderMarkComponent,
    PtahButtonDirective,
    PtahDescriptionListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  templateUrl: './plan-limit-board-row.component.html',
  styleUrl: './plan-limit-board-row.component.css',
})
export class PlanLimitBoardRowComponent {
  readonly vm = input.required<PlanLimitCardVm>();
  readonly action = output<PlanLimitCardAction>();

  protected readonly row = computed(() => buildBoardRow(this.vm()));
  protected readonly titleId = `ptah-plan-limit-board-${++nextRowId}`;
  protected readonly detailsOpen = signal(false);
  protected readonly selectedBadge = SELECTED_BADGE;
  protected readonly segments = Array.from({ length: BOARD_SEGMENTS }, (_, index) => index);
  /** A healthy reading has no badge: the circle already shows it. */
  protected readonly status = computed(() => {
    const status = this.vm().status;
    return status?.id === 'healthy' ? null : status;
  });
}
