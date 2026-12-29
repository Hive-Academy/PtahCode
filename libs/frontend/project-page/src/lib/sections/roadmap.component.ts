import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import { PtahBadgeDirective } from '@ptah-extension/ui';
import type { ProjectView } from '../state/apply-outbox';
import { buildTimeline, type TimelineRow } from './roadmap-timeline';
import { SectionFrameComponent } from './section-frame.component';

/**
 * The plan by week: a Gantt chart with a week axis, the deadline marked, and
 * the part after the deadline hatched as optional. A step that depends on a
 * removed part is hidden, so the page follows the user; steps for another
 * build path than the chosen one are hidden too. Each row is a button that
 * opens the step's items. The deadline is also written as text above the
 * chart, so a narrow pane that scrolls the chart still shows it.
 */
@Component({
  selector: 'ptah-roadmap',
  standalone: true,
  imports: [PtahBadgeDirective, SectionFrameComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './roadmap.component.html',
  styleUrls: ['./section-tokens.css', './roadmap.component.css'],
})
export class RoadmapComponent {
  public readonly view = input.required<ProjectView>();
  public readonly startOpen = input(true);

  private readonly open = signal<ReadonlySet<string>>(new Set());

  protected readonly timeline = computed(() => buildTimeline(this.view()));
  protected readonly axis = computed(() =>
    Array.from({ length: this.timeline().weeks }, (_, i) => i + 1),
  );

  /** The first grid row of the steps: the axis takes two rows when there are bars. */
  protected readonly offset = computed(() => (this.timeline().hasBars ? 3 : 1));

  protected isOpen(row: TimelineRow): boolean {
    return this.open().has(row.item.id);
  }

  protected toggle(row: TimelineRow): void {
    this.open.update((current) => {
      const next = new Set(current);
      if (!next.delete(row.item.id)) next.add(row.item.id);
      return next;
    });
  }

  /** CSS grid column of a week: column 1 holds the labels. */
  protected barColumn(row: TimelineRow): string | null {
    return row.startWeek !== null && row.endWeek !== null
      ? `${row.startWeek + 1} / ${row.endWeek + 2}`
      : null;
  }
}
