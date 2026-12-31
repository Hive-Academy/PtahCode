import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import type {
  MemoryGraphEdgeKind,
  MemoryGraphNodeWire,
  MemoryWire,
} from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahInlineConfirmComponent,
} from '@ptah-extension/ui';
import { LucideAngularModule, Pin, PinOff, Trash2, X } from 'lucide-angular';
import type { GraphFocusSteps } from '../../services/memory-graph-state.service';
import {
  MARKER_LABEL,
  MARKER_SCOPE_NOTE,
  type MarkerKind,
} from './grouping/insight-markers';
import {
  GRAPH_BUTTON_TEXT_SM_STYLE,
  GRAPH_HEADING_FOCUS_STYLE,
} from './memory-graph-view.helpers';

export interface ConnectedMemory {
  readonly node: MemoryGraphNodeWire;
  readonly kind: MemoryGraphEdgeKind;
  readonly weight: number;
}

export interface InspectorLinkSelection {
  readonly id: string;
  readonly kind?: MemoryGraphEdgeKind;
  readonly visibleCount?: number;
}

export interface InspectorLinkFocusTarget {
  readonly nodeId: string;
  readonly kind?: MemoryGraphEdgeKind;
  readonly visibleCount?: number;
  readonly seq: number;
}

const CONNECTED_PAGE_SIZE = 20;

const FOCUS_OPTIONS: readonly {
  steps: GraphFocusSteps;
  label: string;
  name: string;
  hint: string;
}[] = [
  {
    steps: 0,
    label: 'Off',
    name: 'Focus off',
    hint: 'Show all memories in full color',
  },
  ...([1, 2, 3] as const).map((steps) => {
    const distance = `${steps} ${steps === 1 ? 'step' : 'steps'}`;
    return {
      steps,
      label: String(steps),
      name: `Focus within ${distance}`,
      hint: `Focus on memories within ${distance} of the selected one. The others are dimmed.`,
    };
  }),
];

@Component({
  selector: 'ptah-memory-inspector',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahInlineConfirmComponent,
    LucideAngularModule,
  ],
  host: { class: 'block h-full w-full min-h-0' },
  styles: [GRAPH_BUTTON_TEXT_SM_STYLE, GRAPH_HEADING_FOCUS_STYLE],
  template: `
    <ng-template #focusControl>
      <div class="space-y-1" data-testid="memory-graph-focus">
        <div class="flex flex-wrap items-center gap-2">
          <span
            id="memory-inspector-focus-label"
            class="text-base-content-muted"
            >Focus (steps)</span
          >
          <div
            role="group"
            aria-labelledby="memory-inspector-focus-label"
            aria-describedby="memory-inspector-focus-hint"
            class="flex gap-1"
          >
            @for (option of focusOptions; track option.steps) {
              <button
                ptahButton
                type="button"
                size="xs"
                variant="ghost"
                class="text-sm"
                [selected]="focusSteps() === option.steps"
                [disabled]="nodes().length !== 1"
                [attr.aria-label]="option.name"
                [attr.title]="option.hint"
                [attr.data-focus-steps]="option.steps"
                (click)="focusStepsChange.emit(option.steps)"
              >
                {{ option.label }}
              </button>
            }
          </div>
        </div>
        <p id="memory-inspector-focus-hint" class="text-base-content-muted">
          {{ focusHint() }}
        </p>
      </div>
    </ng-template>
    <aside
      [attr.role]="sheet() ? 'dialog' : null"
      [attr.aria-modal]="sheet() ? 'true' : null"
      aria-labelledby="memory-inspector-heading"
      data-testid="memory-inspector"
      class="flex h-full w-full flex-col gap-3 overflow-auto bg-surface-2 p-4 text-sm text-base-content"
    >
      @if (nodes().length === 0) {
        <div class="flex items-center justify-between gap-2">
          <h3
            #heading
            id="memory-inspector-heading"
            tabindex="-1"
            class="text-base font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ptah-focus"
          >
            Inspector
          </h3>
          <button
            ptahIconButton
            type="button"
            size="xs"
            variant="ghost"
            label="Close inspector"
            (click)="closed.emit()"
          >
            <lucide-angular [img]="XIcon" class="size-4" aria-hidden="true" />
          </button>
        </div>
        <p class="text-base-content-muted">
          Select a node to see its content, its links and its actions.
          Shift-click adds more nodes.
        </p>
      } @else if (nodes().length > 1) {
        <div class="flex items-center justify-between gap-2">
          <h3
            #heading
            id="memory-inspector-heading"
            tabindex="-1"
            class="text-base font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ptah-focus"
          >
            {{ nodes().length.toLocaleString() }} memories selected
          </h3>
          <button
            ptahIconButton
            type="button"
            size="xs"
            variant="ghost"
            label="Close inspector"
            (click)="closed.emit()"
          >
            <lucide-angular [img]="XIcon" class="size-4" aria-hidden="true" />
          </button>
        </div>
        <ng-container [ngTemplateOutlet]="focusControl" />
        <ul class="space-y-1">
          @for (node of nodes(); track node.id) {
            <li>
              <button
                ptahButton
                type="button"
                size="sm"
                variant="ghost"
                align="start"
                class="w-full text-sm"
                [attr.data-node-id]="node.id"
                [attr.aria-label]="'Select memory ' + (node.subject || node.id)"
                (click)="onFollowLink(node.id)"
              >
                {{ node.subject || 'Untitled memory' }}
              </button>
            </li>
          }
        </ul>
      } @else {
        @let node = nodes()[0];
        <div class="flex items-center gap-2">
          <span ptahBadge tone="neutral" size="sm" class="text-sm capitalize">{{
            node.tier
          }}</span>
          <span ptahBadge tone="accent" size="sm" class="text-sm capitalize">{{
            node.kind
          }}</span>
          <span class="flex-1"></span>
          <button
            ptahIconButton
            type="button"
            size="xs"
            variant="ghost"
            label="Close inspector"
            (click)="closed.emit()"
          >
            <lucide-angular [img]="XIcon" class="size-4" aria-hidden="true" />
          </button>
        </div>
        <h3
          #heading
          id="memory-inspector-heading"
          tabindex="-1"
          class="break-words text-base font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ptah-focus"
        >
          {{ node.subject || 'Untitled memory' }}
        </h3>
        @if (detailLoading()) {
          <p role="status" class="text-base-content-muted">
            Loading full memory…
          </p>
        }
        @if (detail() && detail()?.id === node.id) {
          <section
            aria-label="Full content"
            class="whitespace-pre-wrap break-words"
          >
            {{ detail()?.content }}
          </section>
        } @else {
          <p class="whitespace-pre-wrap break-words">{{ node.preview }}</p>
        }
        <dl class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt class="text-base-content-muted">Salience</dt>
          <dd class="font-mono">{{ node.salience.toFixed(2) }}</dd>
          <dt class="text-base-content-muted">Hits</dt>
          <dd class="font-mono">{{ node.hits.toLocaleString() }}</dd>
          <dt class="text-base-content-muted">Created</dt>
          <dd>{{ date(node.createdAt) }}</dd>
          <dt class="text-base-content-muted">Last used</dt>
          <dd>{{ date(node.lastUsedAt) }}</dd>
          <dt class="text-base-content-muted">Session</dt>
          <dd class="truncate">{{ node.sessionId || 'None' }}</dd>
          @if (groupName(); as name) {
            <dt class="text-base-content-muted">Group</dt>
            <dd class="break-words" data-testid="memory-inspector-group">
              {{ name }}
            </dd>
          }
          @if (markers().length > 0) {
            <dt class="text-base-content-muted">Markers</dt>
            <dd data-testid="memory-inspector-markers">
              <ul>
                @for (marker of markers(); track marker) {
                  <li>{{ markerLabel[marker] }}</li>
                }
              </ul>
              <p class="text-base-content-muted">{{ markerScopeNote }}</p>
            </dd>
          }
        </dl>
        <ng-container [ngTemplateOutlet]="focusControl" />
        <section aria-label="Connected memories" class="space-y-1.5">
          <h4 class="text-sm font-semibold">
            Connected ({{ connected().length.toLocaleString() }})
          </h4>
          @if (connected().length === 0) {
            <p class="text-base-content-muted">No visible links.</p>
          } @else {
            <ul class="space-y-1">
              @for (
                link of visibleConnected();
                track link.node.id + ':' + link.kind
              ) {
                <li>
                  <button
                    ptahButton
                    type="button"
                    size="sm"
                    variant="ghost"
                    align="row"
                    class="w-full text-sm"
                    [attr.data-node-id]="link.node.id"
                    [attr.data-link-kind]="link.kind"
                    [attr.aria-label]="
                      'Select memory ' +
                      (link.node.subject || link.node.id) +
                      ', ' +
                      linkKindLabel(link.kind) +
                      ' link'
                    "
                    (click)="onFollowLink(link.node.id, link.kind)"
                  >
                    <span class="min-w-0 flex-1 truncate text-left">{{
                      link.node.subject || 'Untitled memory'
                    }}</span>
                    <span class="shrink-0 text-base-content-muted">{{
                      linkKindLabel(link.kind)
                    }}</span>
                  </button>
                </li>
              }
            </ul>
            @if (remainingConnected() > 0) {
              <button
                ptahButton
                type="button"
                size="sm"
                variant="outline"
                class="w-full text-sm"
                (click)="showMoreConnected()"
              >
                Show more
              </button>
            }
          }
        </section>
        <div class="mt-auto flex flex-wrap gap-2 pt-2">
          @if (node.pinned) {
            <button
              ptahButton
              type="button"
              size="sm"
              variant="outline"
              class="text-sm"
              data-testid="memory-entry-unpin"
              [disabled]="busy()"
              [attr.aria-label]="'Unpin entry ' + node.id"
              (click)="unpin.emit(node.id)"
            >
              <lucide-angular
                [img]="PinOffIcon"
                class="size-4"
                aria-hidden="true"
              />
              Unpin
            </button>
          } @else {
            <button
              ptahButton
              type="button"
              size="sm"
              variant="outline"
              class="text-sm"
              data-testid="memory-entry-pin"
              [disabled]="busy()"
              [attr.aria-label]="'Pin entry ' + node.id"
              (click)="pin.emit(node.id)"
            >
              <lucide-angular
                [img]="PinIcon"
                class="size-4"
                aria-hidden="true"
              />
              Pin
            </button>
          }
          @if (confirming()) {
            <ptah-inline-confirm
              message="Forget this memory?"
              tone="danger"
              [busy]="busy()"
              confirmLabel="Forget"
              (confirm)="forget.emit(node.id); confirming.set(false)"
              (cancelled)="confirming.set(false)"
            />
          } @else {
            <button
              ptahButton
              type="button"
              size="sm"
              variant="ghost"
              tone="danger"
              class="text-sm"
              data-testid="memory-entry-forget"
              [disabled]="busy()"
              [attr.aria-label]="'Forget entry ' + node.id"
              (click)="confirming.set(true)"
            >
              <lucide-angular
                [img]="TrashIcon"
                class="size-4"
                aria-hidden="true"
              />
              Forget
            </button>
          }
        </div>
      }
    </aside>
  `,
})
export class MemoryInspectorComponent {
  public readonly nodes = input.required<readonly MemoryGraphNodeWire[]>();
  public readonly connected = input<readonly ConnectedMemory[]>([]);
  public readonly detail = input<MemoryWire | null>(null);
  public readonly detailLoading = input(false);
  public readonly busy = input(false);
  public readonly sheet = input(false);
  public readonly restoreLinkFocus = input<InspectorLinkFocusTarget | null>(
    null,
  );
  /** Markers of the single selected memory. */
  public readonly markers = input<readonly MarkerKind[]>([]);
  /** Group of the single selected memory, or null without groups. */
  public readonly groupName = input<string | null>(null);
  public readonly focusSteps = input<GraphFocusSteps>(0);
  public readonly focusStepsChange = output<GraphFocusSteps>();
  public readonly pin = output<string>();
  public readonly unpin = output<string>();
  public readonly forget = output<string>();
  public readonly selectNode = output<string>();
  public readonly followLink = output<InspectorLinkSelection>();
  public readonly closed = output<void>();

  protected readonly focusOptions = FOCUS_OPTIONS;
  protected readonly markerLabel = MARKER_LABEL;
  protected readonly markerScopeNote = MARKER_SCOPE_NOTE;
  protected readonly focusHint = computed(() =>
    this.nodes().length === 1
      ? FOCUS_OPTIONS[this.focusSteps()].hint
      : 'Select one memory to use focus.',
  );
  protected readonly XIcon = X;
  protected readonly PinIcon = Pin;
  protected readonly PinOffIcon = PinOff;
  protected readonly TrashIcon = Trash2;

  private readonly hostRef = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly heading = viewChild<ElementRef<HTMLElement>>('heading');
  private lastRestoredSeq = 0;

  public constructor() {
    effect(() => {
      const target = this.restoreLinkFocus();
      if (!target || target.seq === this.lastRestoredSeq) return;
      this.lastRestoredSeq = target.seq;
      queueMicrotask(() => {
        if (!this.focusLinkButton(target.nodeId, target.kind)) {
          this.focusHeading();
        }
      });
    });
  }

  /** A change of the inspected memory closes the forget confirmation. */
  protected readonly confirming = linkedSignal({
    source: () => this.nodes()[0]?.id ?? null,
    computation: () => false,
  });

  protected readonly connectedLimit = linkedSignal({
    source: () => this.nodes()[0]?.id ?? null,
    computation: () =>
      Math.max(CONNECTED_PAGE_SIZE, this.restoreLinkFocus()?.visibleCount ?? 0),
  });

  protected readonly visibleConnected = computed(() =>
    this.connected().slice(0, this.connectedLimit()),
  );

  protected readonly remainingConnected = computed(() =>
    Math.max(0, this.connected().length - this.connectedLimit()),
  );

  public focusHeading(): void {
    this.heading()?.nativeElement.focus({ preventScroll: true });
  }

  public focusLinkButton(nodeId: string, kind?: MemoryGraphEdgeKind): boolean {
    const root = this.hostRef.nativeElement;
    const buttons = root.querySelectorAll<HTMLButtonElement>(
      'button[data-node-id]',
    );
    const button = Array.from(buttons).find(
      (btn) =>
        btn.dataset['nodeId'] === nodeId &&
        (!kind || btn.dataset['linkKind'] === kind),
    );
    if (!button) return false;
    button.focus({ preventScroll: true });
    button.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    return true;
  }

  protected onFollowLink(id: string, kind?: MemoryGraphEdgeKind): void {
    this.selectNode.emit(id);
    this.followLink.emit({
      id,
      kind,
      visibleCount: kind ? this.connectedLimit() : undefined,
    });
  }

  protected showMoreConnected(): void {
    this.connectedLimit.update((count) => count + CONNECTED_PAGE_SIZE);
  }

  protected linkKindLabel(kind: MemoryGraphEdgeKind): string {
    return kind === 'semantic'
      ? 'semantic'
      : kind === 'subject'
        ? 'subject'
        : 'session';
  }

  protected date(value: number): string {
    return new Date(value).toLocaleDateString();
  }
}
