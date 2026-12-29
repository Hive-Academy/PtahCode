import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  signal,
  viewChild,
} from '@angular/core';
import type {
  MemoryGraphEdgeKind,
  MemoryKindWire,
  MemoryTierWire,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahRichSelectComponent,
  PtahToggleDirective,
  type PtahSelectOption,
} from '@ptah-extension/ui';
import { LucideAngularModule, X } from 'lucide-angular';
import { MemoryGraphStateService } from '../../services/memory-graph-state.service';
import { DEFAULT_EDGE_COLORS } from './graph-palette';
import {
  GRAPH_BUTTON_TEXT_SM_STYLE,
  GRAPH_HEADING_FOCUS_STYLE,
  GRAPH_MODE_PILL_STYLE,
} from './memory-graph-view.helpers';
import type { GraphViewOptions, MemoryGraphFilters } from './model/graph.types';
import {
  TimeBrushComponent,
  type TimeBrushRange,
} from './time-brush.component';

const DAY_MS = 86_400_000;
const ALL_SESSIONS_SENTINEL = 'all';

type CreatedPreset = '7d' | '30d' | '91d' | 'all' | 'custom';

@Component({
  selector: 'ptah-memory-graph-filter-rail',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahRichSelectComponent,
    PtahToggleDirective,
    TimeBrushComponent,
    LucideAngularModule,
  ],
  host: { class: 'block h-full min-h-0' },
  styles: [
    GRAPH_BUTTON_TEXT_SM_STYLE,
    GRAPH_HEADING_FOCUS_STYLE,
    GRAPH_MODE_PILL_STYLE,
  ],
  template: `
    <aside
      [id]="panelId()"
      [attr.role]="panelMode() === 'sheet' ? 'dialog' : null"
      [attr.aria-modal]="panelMode() === 'sheet' ? 'true' : null"
      aria-label="Filters and display"
      data-testid="memory-graph-rail"
      class="flex h-full flex-col gap-4 overflow-auto bg-surface-2 p-3 text-sm text-base-content"
    >
      <div class="flex items-center justify-between gap-2">
        <span
          #heading
          tabindex="-1"
          class="text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ptah-focus"
          >Filters and display</span
        >
        <div class="flex items-center gap-1">
          @if (panelMode() === 'sheet') {
            <button
              ptahButton
              type="button"
              size="xs"
              variant="outline"
              class="text-sm"
              (click)="closed.emit()"
            >
              Done
            </button>
          }
          <button
            ptahIconButton
            type="button"
            size="xs"
            variant="ghost"
            label="Close filter panel"
            (click)="closed.emit()"
          >
            <lucide-angular [img]="XIcon" class="size-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <section aria-labelledby="graph-display-heading" class="space-y-2.5">
        <h3
          id="graph-display-heading"
          class="text-sm font-semibold uppercase tracking-wide text-base-content-muted"
        >
          Display
        </h3>
        <div
          role="radiogroup"
          aria-label="Graph mode"
          data-testid="memory-graph-mode"
          class="inline-flex w-full rounded-full border border-surface-border bg-base-100 p-0.5"
        >
          <button
            ptahButton
            type="button"
            size="xs"
            shape="pill"
            variant="ghost"
            role="radio"
            class="flex-1 flex-nowrap text-sm"
            [class.font-semibold]="state.view().mode === 'nodes'"
            [selected]="state.view().mode === 'nodes'"
            selectedAs="none"
            [attr.aria-checked]="state.view().mode === 'nodes'"
            (click)="state.patchView({ mode: 'nodes' })"
          >
            @if (state.view().mode === 'nodes') {
              <span aria-hidden="true">✓</span>
            }
            <span>Nodes</span>
          </button>
          <button
            ptahButton
            type="button"
            size="xs"
            shape="pill"
            variant="ghost"
            role="radio"
            class="flex-1 flex-nowrap text-sm"
            [class.font-semibold]="state.view().mode === 'clusters'"
            [selected]="state.view().mode === 'clusters'"
            selectedAs="none"
            [attr.aria-checked]="state.view().mode === 'clusters'"
            (click)="state.patchView({ mode: 'clusters' })"
          >
            @if (state.view().mode === 'clusters') {
              <span aria-hidden="true">✓</span>
            }
            <span>Clusters</span>
          </button>
        </div>
        @if (state.view().mode === 'clusters') {
          <div class="space-y-1">
            <span
              id="graph-cluster-by-label"
              class="block text-sm font-medium text-base-content-muted"
              >Cluster by</span
            >
            <ptah-select
              labelledBy="graph-cluster-by-label"
              class="text-sm"
              [options]="clusterOptions"
              [value]="state.view().clusterBy"
              (valueChange)="onCluster($event)"
            />
          </div>
        }
        <div class="space-y-1">
          <span
            id="graph-color-by-label"
            class="block text-sm font-medium text-base-content-muted"
            >Color by</span
          >
          <ptah-select
            labelledBy="graph-color-by-label"
            class="text-sm"
            [options]="colorOptions"
            [value]="state.view().colorBy"
            (valueChange)="onColor($event)"
          />
        </div>
        <div class="space-y-1">
          <span
            id="graph-size-by-label"
            class="block text-sm font-medium text-base-content-muted"
            >Size by</span
          >
          <ptah-select
            labelledBy="graph-size-by-label"
            class="text-sm"
            [options]="sizeOptions"
            [value]="state.view().sizeBy"
            (valueChange)="onSize($event)"
          />
        </div>
        <label class="flex items-center gap-2 text-sm">
          <input
            ptahToggle
            type="checkbox"
            [checked]="state.view().showLabels"
            (change)="state.patchView({ showLabels: !state.view().showLabels })"
          />
          Show labels
        </label>
        <div class="flex flex-wrap items-center gap-2">
          <button
            ptahButton
            type="button"
            size="xs"
            variant="outline"
            class="text-sm"
            data-testid="memory-graph-relayout"
            (click)="relayout.emit()"
          >
            Re-run layout
          </button>
          <button
            ptahButton
            type="button"
            size="xs"
            variant="ghost"
            class="text-sm"
            data-testid="memory-graph-freeze"
            [selected]="state.view().frozen"
            (click)="state.patchView({ frozen: !state.view().frozen })"
          >
            Freeze
          </button>
        </div>
      </section>

      <section aria-labelledby="graph-show-heading" class="space-y-2.5">
        <h3
          id="graph-show-heading"
          class="text-sm font-semibold uppercase tracking-wide text-base-content-muted"
        >
          Show
        </h3>
        <div class="space-y-1">
          <span
            id="graph-tier-label"
            class="block text-sm font-medium text-base-content-muted"
            >Tier</span
          >
          <div
            role="group"
            aria-labelledby="graph-tier-label"
            class="flex flex-wrap gap-1.5"
          >
            @for (tier of tiers; track tier.value) {
              <button
                ptahButton
                type="button"
                size="xs"
                shape="pill"
                variant="outline"
                class="text-sm"
                [class.font-semibold]="
                  chipSelected(state.filters().tiers, tier.value)
                "
                [selected]="chipSelected(state.filters().tiers, tier.value)"
                (click)="toggleTier(tier.value)"
              >
                @if (chipSelected(state.filters().tiers, tier.value)) {
                  <span aria-hidden="true">✓</span>
                }
                {{ tier.label }}
              </button>
            }
          </div>
        </div>
        <div class="space-y-1">
          <span
            id="graph-kind-label"
            class="block text-sm font-medium text-base-content-muted"
            >Kind</span
          >
          <div
            role="group"
            aria-labelledby="graph-kind-label"
            class="flex flex-wrap gap-1.5"
          >
            @for (kind of kinds; track kind.value) {
              <button
                ptahButton
                type="button"
                size="xs"
                shape="pill"
                variant="outline"
                class="text-sm"
                [class.font-semibold]="
                  chipSelected(state.filters().kinds, kind.value)
                "
                [selected]="chipSelected(state.filters().kinds, kind.value)"
                (click)="toggleKind(kind.value)"
              >
                @if (chipSelected(state.filters().kinds, kind.value)) {
                  <span aria-hidden="true">✓</span>
                }
                {{ kind.label }}
              </button>
            }
          </div>
        </div>
        <label class="flex items-center gap-2 text-sm">
          <input
            ptahToggle
            type="checkbox"
            [checked]="state.filters().pinnedOnly"
            (change)="patchFilter({ pinnedOnly: !state.filters().pinnedOnly })"
          />
          Pinned only
        </label>
        <div class="space-y-1">
          <span
            id="graph-scope-label"
            class="block text-sm font-medium text-base-content-muted"
            >Scope</span
          >
          <ptah-select
            labelledBy="graph-scope-label"
            class="text-sm"
            [options]="scopeOptions"
            [value]="state.filters().scope"
            (valueChange)="onScope($event)"
          />
        </div>
        <div class="space-y-1">
          <span
            id="graph-session-label"
            class="block text-sm font-medium text-base-content-muted"
            >Session</span
          >
          <ptah-select
            labelledBy="graph-session-label"
            class="text-sm"
            [options]="sessionOptions()"
            [value]="state.filters().sessionId ?? allSessionsSentinel"
            (valueChange)="onSession($event)"
          />
        </div>
        <div class="space-y-1">
          <span
            id="graph-created-label"
            class="block text-sm font-medium text-base-content-muted"
            >Created</span
          >
          <ptah-select
            #createdSelect
            labelledBy="graph-created-label"
            class="text-sm"
            [options]="createdOptions"
            [value]="createdSelection()"
            (valueChange)="onCreatedPreset($event)"
          />
          @if (createdSelection() === 'custom' && !createdPopoverOpen()) {
            <button
              ptahButton
              type="button"
              size="xs"
              variant="ghost"
              class="text-sm"
              (click)="openCreatedPopover()"
            >
              Adjust range
            </button>
          }
          @if (createdPopoverOpen()) {
            <div
              role="dialog"
              aria-label="Custom created date range"
              data-testid="memory-graph-created-popover"
              class="mt-2 rounded-lg border border-surface-border-strong bg-surface-3 p-2 shadow-md"
            >
              <ptah-memory-time-brush
                [timestamps]="timestamps()"
                [from]="state.filters().createdFrom"
                [to]="state.filters().createdTo"
                (rangeChange)="onCustomRange($event)"
              />
              <div class="mt-2 flex justify-end">
                <button
                  ptahButton
                  type="button"
                  size="xs"
                  variant="outline"
                  class="text-sm"
                  (click)="closeCreatedPopover()"
                >
                  Done
                </button>
              </div>
            </div>
          }
        </div>
      </section>

      <section aria-labelledby="graph-connections-heading" class="space-y-2.5">
        <h3
          id="graph-connections-heading"
          class="text-sm font-semibold uppercase tracking-wide text-base-content-muted"
        >
          Links
        </h3>
        @for (edge of edges; track edge.kind) {
          <label
            class="flex items-center gap-2 text-sm"
            [class.text-base-content-muted]="!edgeEnabled(edge.kind)"
            [attr.title]="
              edge.kind === 'semantic' && !state.semanticAvailable()
                ? semanticReason
                : null
            "
          >
            <input
              ptahToggle
              type="checkbox"
              [attr.data-testid]="'memory-graph-edge-' + edge.kind"
              [checked]="edgeEnabled(edge.kind)"
              [disabled]="
                edge.kind === 'semantic' && !state.semanticAvailable()
              "
              [attr.aria-describedby]="
                edge.kind === 'semantic' && !state.semanticAvailable()
                  ? 'graph-semantic-reason'
                  : null
              "
              (change)="toggleEdge(edge.kind)"
            />
            <span
              class="inline-block w-5 shrink-0 border-t-2 border-solid"
              [style.border-color]="edgeColors()[edge.kind]"
              aria-hidden="true"
            ></span>
            <span class="min-w-0 flex-1">{{ edge.label }}</span>
            <span class="font-mono text-sm text-base-content-muted">{{
              edgeCountLabel(edge.kind)
            }}</span>
          </label>
        }
        @if (!state.semanticAvailable()) {
          <p id="graph-semantic-reason" class="text-sm text-base-content-muted">
            {{ semanticReason }}
          </p>
        }
        <label for="graph-similarity" class="flex justify-between text-sm">
          <span>Similarity at least</span>
          <span class="font-mono">{{
            state.filters().minSimilarity.toFixed(2)
          }}</span>
        </label>
        <input
          id="graph-similarity"
          data-testid="memory-graph-similarity"
          type="range"
          min="0.5"
          max="0.99"
          step="0.01"
          class="range range-primary range-xs w-full"
          [value]="state.filters().minSimilarity"
          [attr.aria-describedby]="
            !state.semanticAvailable() ? 'graph-semantic-reason' : null
          "
          (input)="onSimilarity($event)"
        />
        <p class="text-sm text-base-content-muted">
          Counts are the links that pass the similarity threshold, whether shown
          or hidden. Shown now: {{ state.edges().length.toLocaleString() }} of
          {{ totalThresholdedCount().toLocaleString() }}.
        </p>
      </section>

      <button
        ptahButton
        type="button"
        size="xs"
        variant="ghost"
        class="self-start text-sm"
        (click)="resetAll()"
      >
        Reset filters
      </button>
    </aside>
  `,
})
export class GraphFilterRailComponent {
  public readonly panelId = input('memory-graph-filter-panel');
  public readonly panelMode = input<'docked' | 'overlay' | 'sheet'>('docked');
  public readonly timestamps = input<readonly number[]>([]);
  public readonly edgeColors =
    input<Readonly<Record<MemoryGraphEdgeKind, string>>>(DEFAULT_EDGE_COLORS);
  public readonly relayout = output<void>();
  public readonly closed = output<void>();

  protected readonly state = inject(MemoryGraphStateService);
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  protected readonly XIcon = X;
  protected readonly allSessionsSentinel = ALL_SESSIONS_SENTINEL;
  protected readonly semanticReason =
    'Semantic links are unavailable while vector search is off.';

  private readonly _createdPreset = signal<CreatedPreset | null>(null);
  protected readonly createdPopoverOpen = signal(false);

  protected readonly createdSelection = computed<CreatedPreset>(() => {
    const f = this.state.filters();
    if (f.createdFrom === null && f.createdTo === null) {
      return this._createdPreset() === 'custom' ? 'custom' : 'all';
    }
    return this._createdPreset() ?? 'custom';
  });

  protected readonly tiers: readonly {
    value: MemoryTierWire;
    label: string;
  }[] = [
    { value: 'core', label: 'Core' },
    { value: 'recall', label: 'Recall' },
    { value: 'archival', label: 'Archival' },
  ];
  protected readonly kinds: readonly {
    value: MemoryKindWire;
    label: string;
  }[] = [
    { value: 'fact', label: 'Fact' },
    { value: 'preference', label: 'Preference' },
    { value: 'event', label: 'Event' },
    { value: 'entity', label: 'Entity' },
  ];
  protected readonly edges: readonly {
    kind: MemoryGraphEdgeKind;
    label: string;
  }[] = [
    { kind: 'semantic', label: 'Similar meaning' },
    { kind: 'subject', label: 'Same subject' },
    { kind: 'session', label: 'Same session' },
  ];
  protected readonly scopeOptions: readonly PtahSelectOption<
    MemoryGraphFilters['scope']
  >[] = [
    { value: 'workspace', label: 'This workspace' },
    { value: 'all', label: 'All workspaces' },
  ];
  protected readonly colorOptions: readonly PtahSelectOption<
    GraphViewOptions['colorBy']
  >[] = [
    { value: 'kind', label: 'Kind' },
    { value: 'tier', label: 'Tier' },
    { value: 'session', label: 'Session' },
    { value: 'cluster', label: 'Cluster' },
  ];
  protected readonly sizeOptions: readonly PtahSelectOption<
    GraphViewOptions['sizeBy']
  >[] = [
    { value: 'salience', label: 'Salience' },
    { value: 'hits', label: 'Hits' },
    { value: 'uniform', label: 'Same size' },
  ];
  protected readonly clusterOptions: readonly PtahSelectOption<
    GraphViewOptions['clusterBy']
  >[] = [
    { value: 'subject', label: 'Subject' },
    { value: 'session', label: 'Session' },
    { value: 'kind', label: 'Kind' },
  ];
  protected readonly createdOptions: readonly PtahSelectOption<CreatedPreset>[] =
    [
      { value: '7d', label: 'Last 7 days' },
      { value: '30d', label: 'Last 30 days' },
      { value: '91d', label: 'Last 91 days' },
      { value: 'all', label: 'All time' },
      { value: 'custom', label: 'Custom…' },
    ];

  protected readonly sessionOptions = computed<
    readonly PtahSelectOption<string>[]
  >(() => [
    { value: ALL_SESSIONS_SENTINEL, label: 'All sessions' },
    ...this.state.sessions().map((value) => ({ value, label: value })),
  ]);

  protected readonly totalThresholdedCount = computed(() => {
    const counts = this.state.edgeCounts();
    return counts.semantic + counts.subject + counts.session;
  });

  public focusPanel(): void {
    this.heading()?.nativeElement.focus({ preventScroll: true });
  }

  public closeCreatedPopover(): boolean {
    if (!this.createdPopoverOpen()) return false;
    this.createdPopoverOpen.set(false);
    const trigger = this.hostRef.nativeElement.querySelector<HTMLElement>(
      'ptah-select[labelledBy="graph-created-label"] button',
    );
    trigger?.focus({ preventScroll: true });
    return true;
  }

  protected openCreatedPopover(): void {
    this.createdPopoverOpen.set(true);
  }

  protected chipSelected<T>(selected: readonly T[], value: T): boolean {
    return selected.length === 0 || selected.includes(value);
  }
  protected toggleTier(value: MemoryTierWire): void {
    this.toggleChip('tiers', value, ['core', 'recall', 'archival']);
  }
  protected toggleKind(value: MemoryKindWire): void {
    this.toggleChip('kinds', value, ['fact', 'preference', 'event', 'entity']);
  }
  private toggleChip(
    key: 'tiers',
    value: MemoryTierWire,
    all: readonly MemoryTierWire[],
  ): void;
  private toggleChip(
    key: 'kinds',
    value: MemoryKindWire,
    all: readonly MemoryKindWire[],
  ): void;
  private toggleChip(
    key: 'tiers' | 'kinds',
    value: MemoryTierWire | MemoryKindWire,
    all: readonly (MemoryTierWire | MemoryKindWire)[],
  ): void {
    const selected: readonly (MemoryTierWire | MemoryKindWire)[] =
      this.state.filters()[key];
    const current = selected.length ? selected : all;
    const next = current.includes(value)
      ? current.filter((item) => item !== value)
      : [...current, value];
    if (next.length === 0) return;
    this.state.patchFilters({ [key]: next.length === all.length ? [] : next });
  }
  protected edgeEnabled(kind: MemoryGraphEdgeKind): boolean {
    return this.state.filters().edgeKinds.includes(kind);
  }
  protected toggleEdge(kind: MemoryGraphEdgeKind): void {
    if (kind === 'semantic' && !this.state.semanticAvailable()) return;
    const current = this.state.filters().edgeKinds;
    this.state.patchFilters({
      edgeKinds: current.includes(kind)
        ? current.filter((item) => item !== kind)
        : [...current, kind],
    });
  }
  protected edgeCountLabel(kind: MemoryGraphEdgeKind): string {
    const count = this.state.edgeCounts()[kind].toLocaleString();
    return this.edgeEnabled(kind) ? count : `${count} (hidden)`;
  }
  protected patchFilter(patch: Partial<MemoryGraphFilters>): void {
    this.state.patchFilters(patch);
  }
  protected onScope(value: MemoryGraphFilters['scope'] | null): void {
    if (value) this.state.patchFilters({ scope: value });
  }
  protected onSession(value: string | null): void {
    this.state.patchFilters({
      sessionId: !value || value === ALL_SESSIONS_SENTINEL ? null : value,
    });
  }
  protected onCreatedPreset(value: CreatedPreset | null): void {
    if (!value) return;
    this._createdPreset.set(value);
    if (value === 'all') {
      this.createdPopoverOpen.set(false);
      this.state.patchFilters({ createdFrom: null, createdTo: null });
      return;
    }
    if (value === 'custom') {
      this.createdPopoverOpen.set(true);
      return;
    }
    this.createdPopoverOpen.set(false);
    const days = value === '7d' ? 7 : value === '30d' ? 30 : 91;
    this.state.patchFilters({
      createdFrom: Date.now() - days * DAY_MS,
      createdTo: null,
    });
  }
  protected onCustomRange(range: TimeBrushRange): void {
    this._createdPreset.set(
      range.from === null && range.to === null ? 'all' : 'custom',
    );
    this.state.patchFilters({ createdFrom: range.from, createdTo: range.to });
  }
  protected onColor(value: GraphViewOptions['colorBy'] | null): void {
    if (value) this.state.patchView({ colorBy: value });
  }
  protected onSize(value: GraphViewOptions['sizeBy'] | null): void {
    if (value) this.state.patchView({ sizeBy: value });
  }
  protected onCluster(value: GraphViewOptions['clusterBy'] | null): void {
    if (value) this.state.patchView({ clusterBy: value });
  }
  protected onSimilarity(event: Event): void {
    this.state.patchFilters({
      minSimilarity: Number((event.target as HTMLInputElement).value),
    });
  }
  protected resetAll(): void {
    this._createdPreset.set(null);
    this.createdPopoverOpen.set(false);
    this.state.resetFilters();
  }
}
