import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  linkedSignal,
} from '@angular/core';
import { DEFAULT_EDGE_COLORS, FALLBACK_GRAPH_PALETTE } from './graph-palette';
import { assignGroupColors } from './grouping/group-color';
import type { NodeGroup, RenderEdgeKind } from './grouping/group.types';
import type { GraphViewOptions } from './model/graph.types';

export interface GraphLegendColor {
  readonly label: string;
  readonly color: string;
}

const MAX_HIGH_CARDINALITY_ENTRIES = 8;

const COLOR_BY_LABELS: Readonly<Record<GraphViewOptions['colorBy'], string>> = {
  kind: 'Kind',
  tier: 'Tier',
  session: 'Session',
  cluster: 'Group',
};

function formatLegendLabel(value: string): string {
  if (!value) return value;
  return value.charAt(0).toUpperCase() + value.slice(1);
}

@Component({
  selector: 'ptah-graph-legend',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      data-testid="memory-graph-legend"
      class="flex max-h-40 flex-wrap items-center gap-x-3 gap-y-1 overflow-y-auto rounded-lg border border-surface-border bg-surface-2 px-2.5 py-1.5 text-sm text-base-content shadow-sm"
      [attr.aria-label]="'Graph legend, colored by ' + colorByLabel()"
    >
      <span class="font-semibold">{{ colorByLabel() }}:</span>
      @for (item of visibleColors(); track item.key) {
        <span class="inline-flex items-center gap-1.5">
          <span
            class="inline-block size-2.5 shrink-0 rounded-full"
            [style.background-color]="item.color"
            aria-hidden="true"
          ></span>
          {{ item.label }}
        </span>
      }
      @if (canCollapseOrExpand()) {
        <button
          type="button"
          data-testid="memory-graph-legend-toggle"
          class="inline-flex items-center rounded px-1.5 py-0.5 text-sm font-medium text-accent underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ptah-focus"
          [attr.aria-expanded]="expanded()"
          (click)="toggleExpanded()"
        >
          {{
            expanded() ? 'Show less' : hiddenCount().toLocaleString() + ' more'
          }}
        </button>
      }
      @if (groupRows().length > 0) {
        <span class="font-semibold">Groups:</span>
        @for (group of groupRows(); track group.id) {
          <span
            data-testid="memory-graph-legend-group"
            class="inline-flex items-center gap-1.5"
          >
            <span
              class="inline-block size-2.5 shrink-0 rounded-full border-2"
              [style.border-color]="group.color"
              aria-hidden="true"
            ></span>
            {{ group.label }}
          </span>
        }
      }
      <span class="inline-flex items-center gap-1.5 text-base-content-muted">
        <span
          class="inline-block size-3.5 shrink-0 rounded-full border border-current"
          aria-hidden="true"
        ></span>
        Core tier (larger)
      </span>
      <span class="inline-flex items-center gap-1.5 text-base-content-muted">
        <span
          class="inline-block w-4 border-t-2 border-solid"
          [style.border-color]="edgeColors().semantic"
          aria-hidden="true"
        ></span>
        Similar meaning
      </span>
      <span class="inline-flex items-center gap-1.5 text-base-content-muted">
        <span
          class="inline-block w-4 border-t-2 border-solid"
          [style.border-color]="edgeColors().subject"
          aria-hidden="true"
        ></span>
        Same subject
      </span>
      <span class="inline-flex items-center gap-1.5 text-base-content-muted">
        <span
          class="inline-block w-4 border-t-2 border-solid"
          [style.border-color]="edgeColors().session"
          aria-hidden="true"
        ></span>
        Same session
      </span>
      @if (showMixedLinks()) {
        <span
          data-testid="memory-graph-legend-mixed"
          class="inline-flex items-center gap-1.5 text-base-content-muted"
        >
          <span
            class="inline-block w-5 border-t-2 border-dashed"
            [style.border-color]="edgeColors().mixed"
            aria-hidden="true"
          ></span>
          Mixed links
        </span>
      }
    </div>
  `,
})
export class GraphLegendComponent {
  public readonly colorBy = input.required<GraphViewOptions['colorBy']>();
  public readonly colors = input.required<readonly GraphLegendColor[]>();
  public readonly edgeColors =
    input<Readonly<Record<RenderEdgeKind, string>>>(DEFAULT_EDGE_COLORS);
  /** The graph shows a link to a bubble that stands for links of several kinds. */
  public readonly showMixedLinks = input(false);
  /** The groups of the graph. Empty when Group by is off. */
  public readonly groups = input<readonly NodeGroup[]>([]);
  /** CSS colors in the order of the group slots. */
  public readonly groupPalette = input<readonly string[]>(
    FALLBACK_GRAPH_PALETTE.cluster,
  );

  /** With "Color by: Group" the color rows already list the groups. */
  protected readonly groupRows = computed(() => {
    if (this.colorBy() === 'cluster') return [];
    const groups = this.groups();
    const slots = assignGroupColors(groups);
    const palette = this.groupPalette();
    return groups.map((group) => ({
      id: group.id,
      label: group.label,
      color: palette[slots.get(group.id) ?? 0],
    }));
  });

  protected readonly expanded = linkedSignal({
    source: () => this.colorBy(),
    computation: () => false,
  });

  protected readonly colorByLabel = computed(
    () => COLOR_BY_LABELS[this.colorBy()],
  );
  protected readonly isHighCardinality = computed(
    () => this.colorBy() === 'session' || this.colorBy() === 'cluster',
  );
  /** Session IDs and subjects are user data: only kind and tier are capitalized. */
  protected readonly formattedColors = computed(() =>
    this.colors().map((item) => ({
      key: item.label,
      color: item.color,
      label: this.isHighCardinality()
        ? item.label
        : formatLegendLabel(item.label),
    })),
  );
  protected readonly canCollapseOrExpand = computed(
    () =>
      this.isHighCardinality() &&
      this.formattedColors().length > MAX_HIGH_CARDINALITY_ENTRIES,
  );
  protected readonly hiddenCount = computed(() =>
    Math.max(0, this.formattedColors().length - MAX_HIGH_CARDINALITY_ENTRIES),
  );
  protected readonly visibleColors = computed(() => {
    const items = this.formattedColors();
    if (!this.canCollapseOrExpand() || this.expanded()) return items;
    return items.slice(0, MAX_HIGH_CARDINALITY_ENTRIES);
  });

  protected toggleExpanded(): void {
    this.expanded.update((open) => !open);
  }
}
