import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import type {
  MemoryGraphEdgeKind,
  MemoryGraphEdgeWire,
  MemoryGraphNodeWire,
  MemoryKindWire,
  MemoryTierWire,
} from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import { LucideAngularModule, X } from 'lucide-angular';
import { FALLBACK_GRAPH_PALETTE } from './graph-palette';
import { assignGroupColors } from './grouping/group-color';
import type { GroupAssignment } from './grouping/group.types';
import {
  MARKER_LABEL,
  MARKER_SCOPE_NOTE,
  type MarkerKind,
} from './grouping/insight-markers';
import {
  GRAPH_BUTTON_TEXT_SM_STYLE,
  GRAPH_HEADING_FOCUS_STYLE,
} from './memory-graph-view.helpers';

const KIND_ROWS: readonly { kind: MemoryKindWire; label: string }[] = [
  { kind: 'fact', label: 'Fact' },
  { kind: 'preference', label: 'Preference' },
  { kind: 'event', label: 'Event' },
  { kind: 'entity', label: 'Entity' },
];

const TIER_ROWS: readonly { tier: MemoryTierWire; label: string }[] = [
  { tier: 'core', label: 'Core' },
  { tier: 'recall', label: 'Recall' },
  { tier: 'archival', label: 'Archival' },
];

const EDGE_ROWS: readonly { kind: MemoryGraphEdgeKind; label: string }[] = [
  { kind: 'semantic', label: 'Similar meaning' },
  { kind: 'subject', label: 'Same subject' },
  { kind: 'session', label: 'Same session' },
];

const MARKER_KINDS: readonly MarkerKind[] = [
  'near-duplicate',
  'isolated',
  'old',
];

@Component({
  selector: 'ptah-memory-graph-summary',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PtahButtonDirective, PtahIconButtonDirective, LucideAngularModule],
  styles: [GRAPH_BUTTON_TEXT_SM_STYLE, GRAPH_HEADING_FOCUS_STYLE],
  template: `
    <section
      id="memory-graph-summary"
      data-testid="memory-graph-summary"
      role="region"
      aria-labelledby="memory-graph-summary-heading"
      class="flex max-h-full w-full flex-col gap-3 overflow-auto rounded-xl border border-surface-border-strong bg-surface-2 p-3 text-sm text-base-content shadow-lg"
    >
      <div class="flex items-center justify-between gap-2">
        <h3
          #heading
          id="memory-graph-summary-heading"
          tabindex="-1"
          class="text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ptah-focus"
        >
          Graph summary
        </h3>
        <button
          ptahIconButton
          type="button"
          size="xs"
          variant="ghost"
          label="Close graph summary"
          (click)="closed.emit()"
        >
          <lucide-angular [img]="XIcon" class="size-4" aria-hidden="true" />
        </button>
      </div>
      <p>
        {{ nodes().length.toLocaleString() }} memories shown{{
          capped() ? ' of ' + totalMatching().toLocaleString() : ''
        }}.
      </p>
      @if (canShowMax()) {
        <button
          ptahButton
          type="button"
          size="sm"
          variant="outline"
          class="self-start text-sm"
          data-testid="memory-graph-capped"
          (click)="onShowMax()"
        >
          Show up to 1,500
        </button>
      }
      @if (showGroups()) {
        <section
          aria-labelledby="memory-graph-summary-groups-heading"
          data-testid="memory-graph-summary-groups"
          class="space-y-1"
        >
          <h4
            id="memory-graph-summary-groups-heading"
            class="text-sm font-semibold"
          >
            Groups
          </h4>
          @if (groupsPending()) {
            <p role="status" class="text-base-content-muted">Finding topics…</p>
          } @else if (groupAssignment()) {
            @if (partialCoverage(); as coverage) {
              <p class="text-base-content-muted">{{ coverage }}</p>
            }
            <ul
              aria-labelledby="memory-graph-summary-groups-heading"
              class="space-y-1"
            >
              @for (group of groupRows(); track group.id) {
                <li>
                  @if (collapse()) {
                    <button
                      ptahButton
                      type="button"
                      size="sm"
                      variant="ghost"
                      align="row"
                      class="h-auto min-h-7 w-full py-1 text-sm"
                      [selected]="openGroupId() === group.id"
                      [attr.data-group-id]="group.id"
                      [attr.title]="
                        openGroupId() === group.id
                          ? 'Close this group'
                          : 'Open this group'
                      "
                      (click)="
                        openGroup.emit(
                          openGroupId() === group.id ? null : group.id
                        )
                      "
                    >
                      <span
                        class="inline-block size-2.5 shrink-0 rounded-full"
                        [style.background-color]="group.color"
                        aria-hidden="true"
                      ></span>
                      <span class="min-w-0 flex-1 break-words text-left">{{
                        group.label
                      }}</span>
                      <span class="shrink-0 font-mono">{{
                        group.count.toLocaleString()
                      }}</span>
                    </button>
                  } @else {
                    <div
                      class="flex items-center gap-2 py-0.5"
                      [attr.data-group-id]="group.id"
                    >
                      <span
                        class="inline-block size-2.5 shrink-0 rounded-full"
                        [style.background-color]="group.color"
                        aria-hidden="true"
                      ></span>
                      <span class="min-w-0 flex-1 break-words">{{
                        group.label
                      }}</span>
                      <span class="shrink-0 font-mono">{{
                        group.count.toLocaleString()
                      }}</span>
                    </div>
                  }
                </li>
              }
            </ul>
          } @else {
            <p role="status" class="text-error">Grouping failed</p>
          }
        </section>
      }
      @if (markerCounts()) {
        <section
          aria-labelledby="memory-graph-summary-markers-heading"
          data-testid="memory-graph-summary-markers"
          class="space-y-1"
        >
          <h4
            id="memory-graph-summary-markers-heading"
            class="text-sm font-semibold"
          >
            Markers
          </h4>
          <div
            role="group"
            aria-labelledby="memory-graph-summary-markers-heading"
            aria-describedby="memory-graph-summary-markers-note"
            class="flex flex-wrap gap-1"
          >
            @for (chip of markerChips(); track chip.kind) {
              <button
                ptahButton
                type="button"
                size="xs"
                variant="outline"
                class="text-sm"
                [selected]="chip.active"
                [disabled]="chip.count === 0 && !chip.active"
                [attr.data-marker-kind]="chip.kind"
                (click)="markerToggle.emit(chip.kind)"
              >
                {{ chip.label }} ({{ chip.count.toLocaleString() }})
              </button>
            }
          </div>
          <p
            id="memory-graph-summary-markers-note"
            class="text-base-content-muted"
          >
            {{ markerScopeNote }}
          </p>
        </section>
      }
      <table aria-label="Memories by kind" class="w-full border-collapse">
        <tbody>
          @for (row of kindCounts(); track row.kind) {
            <tr>
              <th scope="row" class="py-0.5 text-left font-normal">
                {{ row.label }}
              </th>
              <td class="py-0.5 text-right font-mono">
                {{ row.count.toLocaleString() }}
              </td>
            </tr>
          }
        </tbody>
      </table>
      <table aria-label="Memories by tier" class="w-full border-collapse">
        <tbody>
          @for (row of tierCounts(); track row.tier) {
            <tr>
              <th scope="row" class="py-0.5 text-left font-normal">
                {{ row.label }}
              </th>
              <td class="py-0.5 text-right font-mono">
                {{ row.count.toLocaleString() }}
              </td>
            </tr>
          }
        </tbody>
      </table>
      <table aria-label="Links by kind" class="w-full border-collapse">
        <tbody>
          @for (row of edgeCounts(); track row.kind) {
            <tr>
              <th scope="row" class="py-0.5 text-left font-normal">
                {{ row.label }}
              </th>
              <td class="py-0.5 text-right font-mono">
                {{ row.count.toLocaleString() }}
              </td>
            </tr>
          }
        </tbody>
      </table>
      <div class="space-y-1">
        <h4 id="memory-graph-summary-top-heading" class="text-sm font-semibold">
          Most connected
        </h4>
        @if (mostConnected().length === 0) {
          <p class="text-base-content-muted">No visible memories.</p>
        } @else {
          <ol
            aria-labelledby="memory-graph-summary-top-heading"
            class="list-decimal space-y-1 pl-5"
          >
            @for (item of mostConnected(); track item.node.id) {
              <li>
                <button
                  ptahButton
                  type="button"
                  size="sm"
                  variant="ghost"
                  align="start"
                  class="h-auto min-h-7 w-full justify-start py-1 text-left text-sm"
                  [attr.data-node-id]="item.node.id"
                  (click)="selectNode.emit(item.node.id)"
                >
                  {{ item.node.subject || 'Untitled memory' }} ({{
                    item.count.toLocaleString()
                  }}
                  {{ item.count === 1 ? 'link' : 'links' }})
                </button>
              </li>
            }
          </ol>
        }
      </div>
    </section>
  `,
})
export class GraphSummaryComponent {
  public readonly nodes = input.required<readonly MemoryGraphNodeWire[]>();
  public readonly edges = input.required<readonly MemoryGraphEdgeWire[]>();
  public readonly totalMatching = input.required<number>();
  public readonly capped = input(false);
  public readonly canShowMax = input(false);
  /** Group by is on. The group section never shows without it. */
  public readonly grouping = input(false);
  public readonly groupAssignment = input<GroupAssignment | null>(null);
  public readonly groupsPending = input(false);
  public readonly groupsFailed = input(false);
  /** Groups are drawn as bubbles. Only then can a group be opened. */
  public readonly collapse = input(false);
  public readonly openGroupId = input<string | null>(null);
  /** CSS colors in the order of the group slots. */
  public readonly groupPalette = input<readonly string[]>(
    FALLBACK_GRAPH_PALETTE.cluster,
  );
  /** Null hides the marker chips. */
  public readonly markerCounts = input<Readonly<
    Record<MarkerKind, number>
  > | null>(null);
  public readonly activeMarkers = input<ReadonlySet<MarkerKind>>(new Set());
  /** False when the similarity step did not run: near duplicates are unknown. */
  public readonly semanticAvailable = input(true);
  /** The group to open, or null to close the open one. */
  public readonly openGroup = output<string | null>();
  public readonly markerToggle = output<MarkerKind>();
  public readonly showMax = output<void>();
  public readonly selectNode = output<string>();
  public readonly closed = output<void>();

  protected readonly XIcon = X;
  protected readonly markerScopeNote = MARKER_SCOPE_NOTE;
  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');

  protected readonly showGroups = computed(
    () =>
      this.grouping() &&
      (this.groupsPending() ||
        this.groupsFailed() ||
        this.groupAssignment() !== null),
  );

  protected readonly groupRows = computed(() => {
    const groups = this.groupAssignment()?.groups ?? [];
    const slots = assignGroupColors(groups);
    const palette = this.groupPalette();
    return groups.map((group) => ({
      id: group.id,
      label: group.label,
      count: group.count,
      color: palette[slots.get(group.id) ?? 0],
    }));
  });

  protected readonly partialCoverage = computed(() => {
    const loaded = this.groupAssignment()?.loaded ?? 0;
    const total = this.totalMatching();
    return total > loaded
      ? `Groups cover ${loaded.toLocaleString()} of ${total.toLocaleString()} memories`
      : null;
  });

  protected readonly markerChips = computed(() => {
    const counts = this.markerCounts();
    if (!counts) return [];
    return MARKER_KINDS.filter(
      (kind) => kind !== 'near-duplicate' || this.semanticAvailable(),
    ).map((kind) => ({
      kind,
      label: MARKER_LABEL[kind],
      count: counts[kind],
      active: this.activeMarkers().has(kind),
    }));
  });

  protected readonly kindCounts = computed(() => {
    const counts: Record<MemoryKindWire, number> = {
      fact: 0,
      preference: 0,
      event: 0,
      entity: 0,
    };
    for (const node of this.nodes()) counts[node.kind]++;
    return KIND_ROWS.map((row) => ({ ...row, count: counts[row.kind] }));
  });

  protected readonly tierCounts = computed(() => {
    const counts: Record<MemoryTierWire, number> = {
      core: 0,
      recall: 0,
      archival: 0,
    };
    for (const node of this.nodes()) counts[node.tier]++;
    return TIER_ROWS.map((row) => ({ ...row, count: counts[row.tier] }));
  });

  protected readonly edgeCounts = computed(() => {
    const nodeIds = new Set(this.nodes().map((node) => node.id));
    const counts: Record<MemoryGraphEdgeKind, number> = {
      semantic: 0,
      subject: 0,
      session: 0,
    };
    for (const edge of this.edges()) {
      if (nodeIds.has(edge.source) && nodeIds.has(edge.target)) {
        counts[edge.kind]++;
      }
    }
    return EDGE_ROWS.map((row) => ({ ...row, count: counts[row.kind] }));
  });

  protected readonly mostConnected = computed(() => {
    const nodes = this.nodes();
    const degree = new Map<string, number>();
    for (const node of nodes) degree.set(node.id, 0);
    for (const edge of this.edges()) {
      if (degree.has(edge.source) && degree.has(edge.target)) {
        degree.set(edge.source, (degree.get(edge.source) ?? 0) + 1);
        if (edge.target !== edge.source) {
          degree.set(edge.target, (degree.get(edge.target) ?? 0) + 1);
        }
      }
    }
    return [...nodes]
      .map((node) => ({ node, count: degree.get(node.id) ?? 0 }))
      .sort((a, b) => {
        if (b.count !== a.count) return b.count - a.count;
        const aSub = a.node.subject?.trim() || '\uffff';
        const bSub = b.node.subject?.trim() || '\uffff';
        return aSub.localeCompare(bSub) || a.node.id.localeCompare(b.node.id);
      })
      .slice(0, 10);
  });

  public focusHeading(): void {
    this.heading()?.nativeElement.focus({ preventScroll: true });
  }

  protected onShowMax(): void {
    this.showMax.emit();
    queueMicrotask(() => {
      if (!this.canShowMax()) this.focusHeading();
    });
  }

  public focusNodeButton(nodeId: string): boolean {
    const buttons =
      this.hostRef.nativeElement.querySelectorAll<HTMLButtonElement>(
        'button[data-node-id]',
      );
    const button = [...buttons].find(
      (item) => item.dataset['nodeId'] === nodeId,
    );
    if (!button) return false;
    button.focus({ preventScroll: true });
    return true;
  }
}
