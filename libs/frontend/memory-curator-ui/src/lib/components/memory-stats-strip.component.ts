import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';

export interface MemoryStatCounts {
  readonly core: number;
  readonly recall: number;
  readonly archival: number;
  readonly codeIndex?: number;
}

interface InlineStatItem {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly testId: string;
  readonly valueTestId?: string;
}

@Component({
  selector: 'ptah-memory-stats-strip',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block min-w-0',
  },
  template: `
    <dl
      class="flex flex-wrap items-center gap-y-1 text-sm"
      aria-label="Memory tier statistics"
      data-testid="memory-stats-strip"
    >
      @for (item of items(); track item.id; let isFirst = $first) {
        <div
          class="flex items-baseline gap-1.5 px-3.5"
          [class.pl-0]="isFirst"
          [class.border-l]="!isFirst"
          [class.border-surface-border]="!isFirst"
          [attr.data-testid]="item.testId"
        >
          <dt class="text-base-content-muted">{{ item.label }}</dt>
          <dd
            class="font-mono font-semibold tabular-nums text-base-content"
            [attr.data-testid]="item.valueTestId ?? null"
          >
            {{ item.value }}
          </dd>
        </div>
      }
    </dl>
  `,
})
export class MemoryStatsStripComponent {
  public readonly counts = input.required<MemoryStatCounts>();
  public readonly lastCuratedLabel = input<string>('never');
  public readonly density = input<'inline' | 'band'>('inline');

  protected readonly items = computed<readonly InlineStatItem[]>(() => {
    const c = this.counts();
    return [
      {
        id: 'core',
        label: 'Core',
        value: c.core.toLocaleString('en-US'),
        testId: 'memory-stat-core',
      },
      {
        id: 'recall',
        label: 'Recall',
        value: c.recall.toLocaleString('en-US'),
        testId: 'memory-stat-recall-tile',
        valueTestId: 'memory-stat-recall',
      },
      {
        id: 'archival',
        label: 'Archival',
        value: c.archival.toLocaleString('en-US'),
        testId: 'memory-stat-archival',
      },
      {
        id: 'last-curated',
        label: 'Last curated',
        value: this.lastCuratedLabel(),
        testId: 'memory-stat-last-curated',
      },
    ];
  });
}
