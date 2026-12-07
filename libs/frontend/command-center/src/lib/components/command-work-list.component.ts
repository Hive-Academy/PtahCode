import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  output,
  signal,
} from '@angular/core';
import {
  MonogramTileComponent,
  ProviderMarkComponent,
  PROVIDER_BRAND_SLUGS,
  PROVIDER_MARKS,
  PtahBadgeDirective,
  PtahListRowComponent,
  PtahSectionHeaderComponent,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';
import { GitBranch, ListTodo, LucideAngularModule } from 'lucide-angular';
import type { CommandWorkNode } from '../model/command-center.store';
import type { ProjectionResult } from '../model/work-projection';
import { relativeTime } from './command-relative-time';
import { stateColor, stateIcon, stateLabel } from './command-state-icon';

/** Inline-start padding of a depth-0 row, and the indent added per depth level (cap 3). */
const ROW_PADDING_PX = 12;
const DEPTH_INDENT_PX = 12;
/** Each row is a `div[ptahListRow]` acting as a button (the shared row is a div by contract). */
const ROW_SELECTOR = 'ul [role="button"]';

/**
 * Flat list of every delegated node of the session. It has no frame and no scroller of its
 * own: the rail panel is the frame and `.rail-scroll` is the one scroll region. Rows are the
 * shared `ptahListRow` (title, meta, gold selected bar); the heading is `ptah-section-header`.
 */
@Component({
  selector: 'ptah-command-work-list',
  standalone: true,
  imports: [
    ProviderMarkComponent,
    MonogramTileComponent,
    LucideAngularModule,
    PtahBadgeDirective,
    PtahListRowComponent,
    PtahSectionHeaderComponent,
    PtahStatePanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="flex flex-col gap-2" aria-label="Delegated work">
      <ptah-section-header heading="Delegated work" [level]="2" size="group">
        <span ptahBadge count status data-test="work-count">{{
          delegatedNodes().length
        }}</span>
      </ptah-section-header>
      <p class="sr-only" aria-live="polite" aria-atomic="true">
        {{ announcement() }}
      </p>
      @if (rows().length) {
        <ul class="flex flex-col gap-0.5" aria-label="Delegated work items">
          @for (row of rows(); track row.node.id; let index = $index) {
            @let node = row.node;
            <li>
              <div
                ptahListRow
                role="button"
                class="min-h-11 cursor-pointer"
                [title]="node.label"
                [meta]="meta(node)"
                [current]="selectedId() === node.id"
                [attr.tabindex]="index === clampedActiveIndex() ? 0 : -1"
                [style.padding-inline-start.px]="rowPadding(row.depth)"
                (click)="select(node)"
                (keydown)="onKeydown($event, node)"
              >
                <span leading class="flex items-center gap-1">
                  @if (knownProvider(node.providerId)) {
                    <ptah-provider-mark
                      [providerId]="node.providerId ?? ''"
                      size="sm"
                    />
                  } @else {
                    <ptah-monogram-tile
                      [label]="node.providerId || node.label"
                      size="sm"
                    />
                  }
                  @if (node.kind === 'child') {
                    <lucide-angular
                      [img]="GitBranch"
                      class="h-3.5 w-3.5 shrink-0 text-base-content"
                      aria-hidden="true"
                      data-test="child-kind-icon"
                    />
                  }
                </span>
                <lucide-angular
                  trailing
                  [img]="stateIcon(node.state)"
                  class="h-3.5 w-3.5 shrink-0"
                  [class]="stateColor(node.state)"
                  aria-hidden="true"
                  data-test="work-state-icon"
                  [class.animate-spin]="
                    (node.state === 'running' || node.state === 'starting') &&
                    !reducedMotion()
                  "
                />
              </div>
            </li>
          }
        </ul>
      } @else {
        <div class="py-[var(--ptah-space-6)]" data-test="work-empty">
          <ptah-state-panel
            state="empty"
            density="compact"
            [icon]="ListTodo"
            body="No delegated work yet. Try “Ptah, review the release plan” or “run a Crucible on this change.”"
          />
        </div>
      }
      @if (overflowCompleted() || overflowOther()) {
        <p class="text-ptah-caption text-base-content-muted">
          Off canvas:
          @if (overflowCompleted()) {
            {{ overflowCompleted() }} completed
          }
          @if (overflowCompleted() && overflowOther()) {
            ·
          }
          @if (overflowOther()) {
            {{ overflowOther() }} other
          }
        </p>
      }
    </section>
  `,
})
export class CommandWorkListComponent {
  private readonly element: ElementRef<HTMLElement> = inject(ElementRef);
  public readonly projection = input.required<ProjectionResult>();
  public readonly GitBranch = GitBranch;
  public readonly ListTodo = ListTodo;
  public readonly rows = computed(() => {
    const nodes = this.projection().nodes.filter((node) => node.kind !== 'root');
    const byParent = new Map<string, CommandWorkNode[]>();
    const ids = new Set(nodes.map((node) => node.id));
    for (const node of nodes) {
      const parent = node.parentId && ids.has(node.parentId) ? node.parentId : '';
      const siblings = byParent.get(parent) ?? [];
      siblings.push(node);
      byParent.set(parent, siblings);
    }
    const rows: { node: CommandWorkNode; depth: number }[] = [];
    const visited = new Set<string>();
    const visit = (node: CommandWorkNode, depth: number): void => {
      if (visited.has(node.id)) return;
      visited.add(node.id);
      rows.push({ node, depth: Math.min(depth, 3) });
      for (const child of byParent.get(node.id) ?? []) visit(child, depth + 1);
    };
    for (const node of byParent.get('') ?? []) visit(node, 0);
    for (const node of nodes) visit(node, 0);
    return rows;
  });
  public readonly delegatedNodes = computed(() => this.rows().map((row) => row.node));
  public readonly selectedId = input<string | null>(null);
  public readonly reducedMotion = input(false);
  public readonly now = input.required<number>();
  public readonly overflowCompleted = input(0);
  public readonly overflowOther = input(0);
  public readonly stateIcon = stateIcon;
  public readonly stateColor = stateColor;
  public readonly selection = output<string>();
  public readonly announcement = signal('');
  public readonly activeId = signal<string | null>(null);
  /** Page focus requests use projection indices, including the root. */
  public focusRow(index: number): void {
    const id = this.projection().nodes[index]?.id;
    const rowIndex = this.delegatedNodes().findIndex((node) => node.id === id);
    if (rowIndex < 0) return;
    this.activeId.set(id ?? null);
    const rows =
      this.element.nativeElement.querySelectorAll<HTMLElement>(ROW_SELECTOR);
    rows[rowIndex]?.focus();
  }
  public readonly clampedActiveIndex = computed(() => {
    const rows = this.rows();
    if (!rows.length) return -1;
    const index = rows.findIndex((row) => row.node.id === this.activeId());
    return index < 0 ? 0 : index;
  });
  private previousStates = new Map<string, string>();

  public constructor() {
    effect(() => {
      const nodes = this.delegatedNodes();
      const changed = nodes.filter(
        (node) =>
          this.previousStates.has(node.id) &&
          this.previousStates.get(node.id) !== node.state,
      );
      if (changed.length)
        this.announcement.set(
          changed.map((node) => `${node.label}: ${node.state}`).join('; '),
        );
      this.previousStates = new Map(nodes.map((node) => [node.id, node.state]));
    });
  }

  public rowPadding(depth: number): number {
    return ROW_PADDING_PX + depth * DEPTH_INDENT_PX;
  }

  /** Line 2: provider · state · updated, omitting the parts that are unknown. */
  public meta(node: CommandWorkNode): string {
    return [
      this.providerName(node.providerId),
      stateLabel(node.state),
      relativeTime(node.updatedAt, this.now()),
    ]
      .filter((part): part is string => !!part)
      .join(' · ');
  }

  public knownProvider(id: string | null): boolean {
    return (
      id !== null &&
      (Object.hasOwn(PROVIDER_BRAND_SLUGS, id) ||
        Object.hasOwn(PROVIDER_MARKS, id))
    );
  }

  public providerName(id: string | null): string | null {
    if (!id || id.toLowerCase() === 'unknown') return null;
    return id
      .replace(/[-_]+/g, ' ')
      .replace(/\b\w/g, (letter) => letter.toUpperCase());
  }

  public select(node: CommandWorkNode): void {
    this.activeId.set(node.id);
    this.selection.emit(node.id);
  }

  public onKeydown(
    event: KeyboardEvent,
    node: CommandWorkNode,
  ): void {
    const count = this.delegatedNodes().length;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      this.select(node);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    if (!count) return;
    const next =
      (this.clampedActiveIndex() +
        (event.key === 'ArrowDown' ? 1 : -1) +
        count) %
      count;
    this.activeId.set(this.rows()[next].node.id);
    const rowEls =
      this.element.nativeElement.querySelectorAll<HTMLElement>(ROW_SELECTOR);
    rowEls[next]?.focus();
  }
}
