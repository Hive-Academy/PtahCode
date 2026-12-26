import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  InjectionToken,
  Injector,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import { History, LucideAngularModule } from 'lucide-angular';
import {
  ATTENTION_ACTION_DISPATCHER,
  NavigationDrawerService,
  NotificationService,
  type AttentionItem,
} from '@ptah-extension/core';
import { DOCUMENT, NgTemplateOutlet } from '@angular/common';
import {
  PtahButtonDirective,
  RailIconActionDirective,
} from '@ptah-extension/ui';
import { ChildTabCloseBlocker } from '@ptah-extension/chat';
import type {
  CompactRailDensity,
  CompactRailRelation,
  CompactRailState,
} from '@ptah-extension/chat-ui';
import type { CanvasTile } from '../canvas.store';
import type { CanvasRailSort } from '../canvas-board-mode';
import { MAX_CANVAS_TILES } from '../canvas-layout-intent';
import {
  DEFAULT_MAX_RUNNING_SESSIONS,
  runningCapMessage,
  runningCountLabel,
} from '../canvas-running-cap';
import {
  CanvasRailCardComponent,
  SPLIT_ALREADY_FOCUSED_REASON,
} from './canvas-rail-card.component';
import {
  focusRailRow,
  handleCanvasRailKeydown,
  handleRailTreeKeydown,
} from './canvas-rail-keyboard';
import { CanvasRailFlip } from './canvas-rail-flip';
import {
  sameTileOrder,
  sortRailTiles,
  type RailGroupKey,
} from './canvas-rail-grouping.util';
import { CanvasRailFactsSource } from './canvas-rail-facts.source';
import { CanvasRailRenameSessions } from './canvas-rail-rename-sessions';
import {
  resolveRailParents,
  type RailTabFacts,
} from './canvas-rail-parent-resolver';
import {
  buildRailTree,
  railMoveBounds,
  railNeighbourAfterRemoval,
  railRelationshipTotal,
  railStateCounts,
  railVisibleOrder,
  RAIL_GROUPS,
  sameRailTree,
  summarizeRailRoot,
  type RailTree,
  type RailTreeGroup,
  type RailTreeRoot,
} from './canvas-rail-tree';
import {
  railFocusOwnerOf,
  railFocusRestoreTarget,
  type RailFocusOwner,
} from './canvas-rail-focus-owner';
import { planRailReveal, type RailRevealRequest } from './canvas-rail-reveal';
import { buildRailNeedsIndex } from './canvas-rail-needs-index';
import {
  railClearCheck,
  railFinishedChildren,
} from './canvas-rail-clear-finished';
import {
  CANVAS_RAIL_VIEW,
  type CanvasRailView,
  type RailClearCandidate,
  type RailClearCheck,
  type RailClearFinishedView,
} from './canvas-rail-view';

let railSequence = 0;

const TILE_BOUND_MESSAGE = `The board holds ${MAX_CANVAS_TILES} sessions. Close one to add another.`;
const AUTO_COLLAPSE_REASON = 'Widen the canvas to expand the Rail';

/** Optional hook provided by the Rail board to track the active drawer Rail view. */
export const CANVAS_DRAWER_RAIL_REGISTER = new InjectionToken<
  (view: CanvasRailView | null) => void
>('CANVAS_DRAWER_RAIL_REGISTER');

function keepComposingPlacement(
  previous: RailTree<CanvasTile>,
  natural: RailTree<CanvasTile>,
  tiles: readonly CanvasTile[],
): RailTree<CanvasTile> {
  const live = new Map(tiles.map((tile) => [tile.tabId, tile]));
  const roots = new Map<string, { tile: CanvasTile; children: CanvasTile[] }>();
  const buckets = new Map<RailGroupKey, RailTreeRoot<CanvasTile>[]>();
  const rootOf = new Map<string, string>();
  const addRoot = (tile: CanvasTile, key: RailGroupKey) => {
    const root = { tile, children: [] as CanvasTile[] };
    roots.set(tile.tabId, root);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(root);
    else buckets.set(key, [root]);
    return root;
  };
  const addChild = (
    root: { tile: CanvasTile; children: CanvasTile[] },
    child: CanvasTile,
  ) => {
    root.children.push(child);
    rootOf.set(child.tabId, root.tile.tabId);
  };
  for (const group of previous.groups) {
    for (const entry of group.roots) {
      const tile = live.get(entry.tile.tabId);
      if (!tile) continue;
      const root = addRoot(tile, group.key);
      for (const child of entry.children) {
        const current = live.get(child.tabId);
        if (current) addChild(root, current);
      }
    }
  }
  for (const group of natural.groups) {
    for (const { tile, children } of group.roots) {
      // A natural root that sits under a frozen root still has room for its
      // new children there, at the same depth as their parent for now.
      const root =
        roots.get(rootOf.get(tile.tabId) ?? tile.tabId) ??
        addRoot(tile, group.key);
      for (const child of children) {
        if (!roots.has(child.tabId) && !rootOf.has(child.tabId))
          addChild(root, child);
      }
    }
  }
  const groupOf = new Map<string, RailGroupKey>();
  const completeOrder: string[] = [];
  const groups: RailTreeGroup<CanvasTile>[] = [];
  for (const { key, label } of RAIL_GROUPS) {
    const groupRoots = buckets.get(key);
    if (!groupRoots) continue;
    const start = completeOrder.length;
    for (const { tile, children } of groupRoots) {
      for (const member of [tile, ...children]) {
        completeOrder.push(member.tabId);
        groupOf.set(member.tabId, key);
      }
    }
    groups.push({
      key,
      label,
      roots: groupRoots,
      size: completeOrder.length - start,
    });
  }
  const shapeKey = JSON.stringify(
    groups.map((group) => [
      group.key,
      group.roots.map(({ tile, children }) => [
        tile.tabId,
        children.map((child) => child.tabId),
      ]),
    ]),
  );
  return { groups, completeOrder, rootOf, groupOf, shapeKey };
}

const CHIP_STATES = [
  { state: 'needs', label: 'Needs input' },
  { state: 'error', label: 'Error' },
  { state: 'running', label: 'Running' },
  { state: 'background', label: 'Background' },
  { state: 'done', label: 'Done' },
  { state: 'idle', label: 'Idle' },
] as const;

@Component({
  selector: 'ptah-canvas-rail',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    CanvasRailCardComponent,
    LucideAngularModule,
    PtahButtonDirective,
    RailIconActionDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    CanvasRailRenameSessions,
    { provide: CANVAS_RAIL_VIEW, useExisting: CanvasRailComponent },
  ],
  host: {
    class: 'block h-full min-h-0',
    '(document:focusin)': 'onDocumentFocusIn($event)',
    '(focusout)': 'onRowFocusOut($event)',
  },
  styles: [
    `
      .rail-chips {
        mask-image: linear-gradient(
          to right,
          black calc(100% - 20px),
          transparent
        );
      }
      .state-needs {
        color: var(--state-ink-need, oklch(var(--wa)));
      }
      .state-error {
        color: var(--state-ink-err, oklch(var(--er)));
      }
      .state-running {
        color: var(--state-ink-run, oklch(var(--in)));
      }
      .state-background {
        color: color-mix(
          in oklch,
          var(--state-ink-run, oklch(var(--in))) 55%,
          var(--state-ink-done, oklch(var(--su)))
        );
      }
      .state-done {
        color: var(--state-ink-done, oklch(var(--su)));
      }
      .state-idle {
        color: var(--state-ink-idle, oklch(var(--bc)));
      }
      /* Collapsed: the 32/24 px card row needs the rail's full inner width, so
         no scrollbar gutter; the 1 px aside border is clipped, never scrolled. */
      .rail-scroll-collapsed {
        scrollbar-width: none;
        scrollbar-gutter: auto;
        overflow-x: hidden;
      }
      .rail-scroll-collapsed::-webkit-scrollbar {
        display: none;
      }
      .rail-tree[hidden],
      .rail-children[hidden] {
        display: none;
      }
      .rail-tree [role='treeitem'] {
        outline: none;
        min-width: 0;
      }
      .rail-children {
        margin-top: 6px;
      }
      .rail-tree-wide {
        --rail-title-centre: 18px;
      }
      .rail-tree-wide.rail-tree-dense {
        --rail-title-centre: 17px;
      }
      .rail-tree-wide [role='treeitem'] > .rail-row {
        --rail-workflow-offset: 0px;
        --rail-attention-offset: 0px;
      }
      .rail-tree-wide
        [role='treeitem']
        > .rail-row:has(> [data-workflow-extra='20']),
      .rail-tree-wide
        .rail-children
        > li:has(> .rail-row > [data-workflow-extra='20']) {
        --rail-workflow-offset: 20px;
      }
      .rail-tree-wide
        [role='treeitem']
        > .rail-row:has(> .rail-card-has-attention),
      .rail-tree-wide
        .rail-children
        > li:has(> .rail-row > .rail-card-has-attention) {
        --rail-attention-offset: 1px;
      }
      .rail-tree-wide .rail-gutter {
        padding-top: calc(
          var(--rail-title-centre) + var(--rail-workflow-offset) +
            var(--rail-attention-offset) - 12px
        );
      }
      .rail-tree-wide .rail-children > li {
        position: relative;
        padding-left: 40px;
        --rail-elbow: calc(
          var(--rail-title-centre) + var(--rail-workflow-offset, 0px) +
            var(--rail-attention-offset, 0px)
        );
      }
      .rail-tree-wide .rail-children > li::before,
      .rail-tree-wide .rail-children > li::after {
        content: '';
        position: absolute;
        left: 12px;
        background: var(--surface-border-strong);
        pointer-events: none;
      }
      .rail-tree-wide .rail-children > li::before {
        top: -6px;
        bottom: 0;
        width: 1px;
      }
      .rail-tree-wide .rail-children > li:last-child::before {
        bottom: auto;
        height: calc(var(--rail-elbow) + 6px);
      }
      .rail-tree-wide .rail-children > li::after {
        top: var(--rail-elbow);
        width: 24px;
        height: 1px;
      }
      :host
        ::ng-deep
        [role='treeitem']:focus-visible
        > .rail-row
        > [ptah-canvas-rail-card]
        ptah-compact-rail-card,
      :host
        ::ng-deep
        [role='treeitem']:focus-visible
        > .rail-row
        > [ptah-canvas-rail-card]
        .rail-collapsed {
        outline: 2px solid var(--rail-state-ink);
        outline-offset: -4px;
      }
      :host
        ::ng-deep
        [aria-level='2']
        > .rail-row
        > [ptah-canvas-rail-card]
        .rail-collapsed {
        position: relative;
      }
      :host
        ::ng-deep
        [aria-level='2']
        > .rail-row
        > [ptah-canvas-rail-card]
        .rail-collapsed::before {
        content: '';
        position: absolute;
        inset: 6px auto 6px 3px;
        width: 1px;
        background: var(--surface-border-strong);
        pointer-events: none;
      }
      :host ::ng-deep [data-rail-card].rail-card-carried,
      [data-rail-tree-block].rail-card-carried {
        position: relative;
      }
      :host ::ng-deep [data-rail-card].rail-card-carried::after,
      [data-rail-tree-block].rail-card-carried::after {
        content: '';
        position: absolute;
        inset: 0;
        /* The host has no radius; match the card frame's rounded-lg. */
        border-radius: 0.5rem;
        box-shadow: 0 10px 24px oklch(var(--bc) / 0.24);
        pointer-events: none;
        opacity: 0;
      }
      @media (max-width: 639.98px),
        (max-height: 499.98px) and (max-width: 1023.98px) {
        [data-testid='rail-sort-toggle'],
        .rail-chips button,
        [data-rail-group-toggle],
        [data-rail-twisty],
        [data-testid='canvas-footer-new-session'],
        [data-testid='rail-previous-sessions'] {
          min-height: 44px;
          height: auto;
        }
        [data-rail-twisty] {
          min-width: 44px;
        }
        .rail-gutter:has([data-rail-twisty]) {
          width: 44px;
        }
      }
    `,
  ],
  template: `
    <aside
      aria-label="Sessions"
      class="flex min-h-0 flex-col"
      [class.h-full]="!isDrawer()"
      [class.border-r]="!isDrawer()"
      [class.border-base-content/10]="!isDrawer()"
      [class.bg-base-100]="!isDrawer()"
      [class.w-full]="isDrawer()"
      [attr.data-glass-surface]="isDrawer() ? null : 'chrome'"
      [attr.data-rail-presentation]="presentation()"
      [class.w-[56px]]="!isDrawer() && effectiveCollapsed()"
      [class.w-[384px]]="
        !isDrawer() &&
        !effectiveCollapsed() &&
        (band() === 'xl' || band() === 'lg')
      "
      [class.w-[368px]]="
        !isDrawer() && !effectiveCollapsed() && band() === 'md'
      "
      [class.w-[352px]]="
        !isDrawer() && !effectiveCollapsed() && band() === 'sm'
      "
    >
      <header
        [class]="
          isDrawer()
            ? 'shrink-0 px-1 py-1'
            : 'h-[72px] shrink-0 overflow-hidden px-2 py-1'
        "
      >
        <div
          class="flex items-center gap-1"
          [class.h-7]="!isDrawer()"
          [class.min-h-7]="isDrawer()"
          [class.flex-wrap]="isDrawer()"
          [class.whitespace-nowrap]="!isDrawer()"
        >
          @if (!effectiveCollapsed()) {
            <strong
              id="rail-sessions-heading"
              tabindex="-1"
              class="min-w-0 flex-1 truncate text-sm"
              >Sessions</strong
            >
            <span class="text-xs text-base-content-muted">{{
              runningLabel()
            }}</span>
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="xs"
              data-testid="rail-sort-toggle"
              class="compact:!min-h-[44px] compact:!h-auto compact:min-w-[44px]"
              [attr.aria-label]="
                sort() === 'recent'
                  ? 'Sort: recent activity first. Switch to manual order'
                  : 'Sort: manual order. Switch to recent activity first'
              "
              [attr.title]="
                sort() === 'recent'
                  ? 'Recent activity first. Click for manual order'
                  : 'Manual order. Click for recent activity first'
              "
              (click)="sortToggled.emit()"
            >
              {{ sort() === 'recent' ? 'Recent' : 'Manual' }}
            </button>
            @if (!isDrawer()) {
              <button
                ptahRailIconAction
                type="button"
                [active]="effectiveDensity() === 'dense'"
                label="Dense cards"
                title="Dense cards"
                [attr.aria-describedby]="
                  showDensityHint() ? 'rail-density-hint' : null
                "
                (click)="densityToggled.emit()"
              >
                ≡
              </button>
            }
          }
          @if (!isDrawer()) {
            <button
              ptahRailIconAction
              type="button"
              class="min-h-6 min-w-6"
              data-testid="rail-collapse-toggle"
              [class.opacity-60]="autoCollapsed()"
              [label]="effectiveCollapsed() ? 'Expand rail' : 'Collapse rail'"
              [attr.aria-expanded]="!effectiveCollapsed()"
              [attr.aria-disabled]="autoCollapsed() ? 'true' : null"
              [attr.aria-describedby]="
                autoCollapsed() ? 'rail-collapse-reason' : null
              "
              [attr.title]="autoCollapsed() ? autoCollapseReason : null"
              (click)="onCollapseToggle()"
            >
              {{ effectiveCollapsed() ? '›' : '‹' }}
            </button>
            @if (autoCollapsed()) {
              <span id="rail-collapse-reason" class="sr-only">{{
                autoCollapseReason
              }}</span>
            }
          }
        </div>
        @if (!effectiveCollapsed()) {
          <div
            class="rail-chips flex items-center gap-1 overflow-x-auto whitespace-nowrap [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            [class.h-7]="!isDrawer()"
            [class.min-h-7]="isDrawer()"
            [class.flex-wrap]="isDrawer()"
            aria-label="Jump to session status"
          >
            @if (orderedTiles().length === 0) {
              <span class="text-xs text-base-content-muted">No sessions</span>
            }
            @for (chip of chips; track chip.state) {
              @if (count(chip.state) > 0) {
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  class="shrink-0 compact:!min-h-[44px] compact:!h-auto compact:min-w-[44px]"
                  [class.state-needs]="chip.state === 'needs'"
                  [class.state-error]="chip.state === 'error'"
                  [class.state-running]="chip.state === 'running'"
                  [class.state-background]="chip.state === 'background'"
                  [class.state-done]="chip.state === 'done'"
                  [class.state-idle]="chip.state === 'idle'"
                  [attr.aria-label]="
                    count(chip.state) +
                    ' ' +
                    chip.label.toLowerCase() +
                    ', jump to the next session'
                  "
                  (click)="onStatusJump(chip.state)"
                >
                  <span
                    class="h-2 w-2 rounded-full bg-current"
                    aria-hidden="true"
                    [class.state-needs]="chip.state === 'needs'"
                    [class.state-error]="chip.state === 'error'"
                    [class.state-running]="chip.state === 'running'"
                    [class.state-background]="chip.state === 'background'"
                    [class.state-done]="chip.state === 'done'"
                    [class.state-idle]="chip.state === 'idle'"
                  ></span>
                  <span>{{ chip.label }} </span
                  ><span class="tabular-nums">{{ count(chip.state) }}</span>
                </button>
              }
            }
          </div>
          @if (showDensityHint()) {
            <span id="rail-density-hint" class="sr-only"
              >Dense cards show more sessions at once.</span
            >
          }
        }
      </header>
      <div
        class="min-h-0 flex-1"
        [class.overflow-y-auto]="!isDrawer()"
        [class.[scrollbar-gutter:stable]]="!isDrawer()"
        data-rail-scroll
        [class.rail-scroll-collapsed]="effectiveCollapsed()"
        (scroll)="onScroll($event)"
      >
        @if (
          !effectiveCollapsed() &&
          (actionStatusMessages().length || notificationOpenError())
        ) {
          <div
            class="px-2 pb-2"
            role="status"
            data-testid="rail-attention-status"
          >
            @for (message of actionStatusMessages(); track $index) {
              <p class="text-xs text-base-content-muted">{{ message }}</p>
            }
            @if (notificationOpenError()) {
              <p class="text-xs text-base-content-muted">
                {{ notificationOpenError() }}
              </p>
            }
          </div>
        }
        @if (orderedTiles().length === 0) {
          @if (effectiveCollapsed()) {
            <!-- 56 px: the sentence cannot fit, so show a dash and keep the words for screen readers. -->
            <p
              class="py-4 text-center text-sm text-base-content-muted"
              data-testid="rail-empty"
            >
              <span aria-hidden="true">—</span
              ><span class="sr-only">No sessions yet</span>
            </p>
          } @else {
            <p
              class="px-3 py-4 text-sm text-base-content-muted"
              data-testid="rail-empty"
            >
              No sessions yet
            </p>
          }
        }
        <div (keydown)="onKeydown($event)">
          @for (
            group of tree().groups;
            track group.key;
            let firstGroup = $first
          ) {
            <section
              [attr.data-rail-group]="group.key"
              [class.mt-2]="!firstGroup"
            >
              @if (!effectiveCollapsed()) {
                <h2 class="m-0 text-xs font-semibold">
                  <button
                    type="button"
                    class="flex min-h-7 compact:min-h-[44px] w-full items-center gap-1 px-2 text-left text-xs font-semibold"
                    [attr.data-rail-group-toggle]="group.key"
                    [attr.aria-expanded]="isGroupExpanded(group.key)"
                    [attr.aria-controls]="groupId(group.key) + '-tree'"
                    (click)="toggleGroup(group.key)"
                  >
                    <span aria-hidden="true">{{
                      isGroupExpanded(group.key) ? '⌄' : '›'
                    }}</span>
                    <span
                      [id]="groupId(group.key) + '-label'"
                      class="min-w-0 flex-1"
                      >{{ group.label }}</span
                    >
                    @if (
                      !isGroupExpanded(group.key) && groupAttention(group) > 0
                    ) {
                      <span
                        class="shrink-0 text-state-need"
                        data-testid="rail-group-attention"
                        [attr.title]="groupAttention(group) + ' need input'"
                        ><span aria-hidden="true"
                          >● {{ groupAttention(group) }}</span
                        ><span class="sr-only"
                          >, {{ groupAttention(group) }} need input</span
                        ></span
                      >
                    }
                    <span class="text-base-content-muted">{{
                      group.size
                    }}</span>
                  </button>
                </h2>
              }
              <ul
                role="tree"
                class="rail-tree flex flex-col gap-1.5 pb-2"
                [class.px-2]="!effectiveCollapsed() && !isDrawer()"
                [class.rail-tree-wide]="!effectiveCollapsed()"
                [class.rail-tree-dense]="effectiveDensity() === 'dense'"
                [id]="groupId(group.key) + '-tree'"
                [attr.aria-labelledby]="
                  effectiveCollapsed() ? null : groupId(group.key) + '-label'
                "
                [attr.aria-label]="effectiveCollapsed() ? group.label : null"
                [hidden]="!effectiveCollapsed() && !isGroupExpanded(group.key)"
              >
                @for (
                  root of group.roots;
                  track root.tile.tabId;
                  let i = $index
                ) {
                  @let id = root.tile.tabId;
                  @let hiddenAttention =
                    !effectiveCollapsed() && !isParentOpen(id)
                      ? summaries().get(id)?.attentionChildren
                      : 0;
                  <!-- Pane selection uses aria-current. The tree has no selection state of its own. -->
                  <!-- eslint-disable @angular-eslint/template/role-has-required-aria -->
                  <li
                    role="treeitem"
                    aria-level="1"
                    [attr.aria-posinset]="i + 1"
                    [attr.aria-setsize]="group.roots.length"
                    [attr.aria-expanded]="
                      root.children.length
                        ? effectiveCollapsed() || isParentOpen(id)
                        : null
                    "
                    [attr.aria-current]="focusedTabId() === id ? 'true' : null"
                    [attr.aria-labelledby]="nameId(id)"
                    [tabIndex]="keyboardRow() === id ? 0 : -1"
                    [attr.data-rail-row-id]="id"
                    data-rail-tree-block
                    [attr.data-root-id]="id"
                    (click)="onTreeItemClick(id, $event)"
                  >
                    <!-- eslint-enable @angular-eslint/template/role-has-required-aria -->
                    <div class="rail-row flex gap-1">
                      @if (!effectiveCollapsed()) {
                        <span
                          aria-hidden="true"
                          class="rail-gutter w-6 shrink-0 text-center text-base-content-muted"
                        >
                          @if (root.children.length) {
                            <span
                              data-rail-twisty
                              class="flex size-6 compact:min-h-[44px] compact:min-w-[44px] cursor-pointer items-center justify-center rounded text-sm hover:bg-base-content/10 hover:text-base-content"
                              [title]="
                                isParentOpen(id)
                                  ? 'Collapse child sessions'
                                  : 'Expand child sessions'
                              "
                              (click)="toggleParent(id, $event)"
                              >{{ isParentOpen(id) ? '⌄' : '›' }}</span
                            >
                            @if (hiddenAttention) {
                              <span
                                data-rail-parent-attention
                                class="block text-xs text-state-need"
                                [title]="
                                  hiddenAttention +
                                  (hiddenAttention === 1
                                    ? ' child needs input'
                                    : ' children need input')
                                "
                                >●{{ hiddenAttention }}</span
                              >
                            }
                          }
                        </span>
                      }
                      <ng-container
                        [ngTemplateOutlet]="card"
                        [ngTemplateOutletContext]="{ $implicit: root.tile }"
                      />
                    </div>
                    @if (root.children.length) {
                      <ul
                        role="group"
                        class="rail-children flex flex-col gap-1.5"
                        data-rail-children
                        [hidden]="!effectiveCollapsed() && !isParentOpen(id)"
                      >
                        @for (
                          child of root.children;
                          track child.tabId;
                          let j = $index
                        ) {
                          <!-- eslint-disable @angular-eslint/template/role-has-required-aria -->
                          <li
                            role="treeitem"
                            aria-level="2"
                            [attr.aria-posinset]="j + 1"
                            [attr.aria-setsize]="root.children.length"
                            [attr.aria-current]="
                              focusedTabId() === child.tabId ? 'true' : null
                            "
                            [attr.aria-labelledby]="nameId(child.tabId)"
                            [attr.aria-describedby]="descId(child.tabId)"
                            [tabIndex]="keyboardRow() === child.tabId ? 0 : -1"
                            [attr.data-rail-row-id]="child.tabId"
                            (click)="onTreeItemClick(child.tabId, $event)"
                          >
                            <!-- eslint-enable @angular-eslint/template/role-has-required-aria -->
                            <span hidden [id]="descId(child.tabId)"
                              >Child of {{ titleOf(id) }}</span
                            >
                            <div class="rail-row flex">
                              <ng-container
                                [ngTemplateOutlet]="card"
                                [ngTemplateOutletContext]="{ $implicit: child }"
                              />
                            </div>
                          </li>
                        }
                      </ul>
                    }
                  </li>
                }
              </ul>
            </section>
          }
        </div>
        <ng-template #card let-tile>
          @let id = tile.tabId;
          @let bounds = moveBoundsOf().get(id);
          <div
            ptah-canvas-rail-card
            class="min-w-0 flex-1"
            [class.rail-card-has-attention]="needsFor(tile).length > 0"
            [tabId]="id"
            [density]="effectiveDensity()"
            [collapsed]="effectiveCollapsed()"
            [focused]="focusedTabId() === id"
            [tabStop]="keyboardRow() === id"
            [holdText]="holdTabId() === id"
            [state]="states().get(id) ?? 'idle'"
            [relation]="relations().get(id) ?? null"
            [nameId]="nameId(id)"
            [tintParentId]="tintParentOf(id)"
            [rowFocused]="focusedRowId() === id"
            [moveScope]="bounds?.scope ?? 'group'"
            [canMoveUp]="bounds?.canMoveUp ?? false"
            [canMoveDown]="bounds?.canMoveDown ?? false"
            [clearFinishedCount]="clearFinishedCounts().get(id) ?? 0"
            [attentionItems]="needsFor(tile)"
            [submittingKeys]="submitting()"
            [blockedKeys]="blockedKeys()"
            [reorderable]="sort() === 'manual'"
            [splitDisabledReason]="cardSplitReason(id)"
            (attentionAction)="
              activate($event.item, $event.actionId, $event.reason)
            "
            (otherRequests)="openNotifications()"
            (focusRequested)="onCardSelected($event)"
            (railState)="railState.emit({ tabId: id, state: $event })"
            (staleAction)="staleAction.emit($event)"
            (lanesRequested)="lanesRequested.emit($event)"
            (openBesideRequested)="openBesideRequested.emit($event)"
            (moveUpRequested)="moveUpRequested.emit($event)"
            (moveDownRequested)="moveDownRequested.emit($event)"
            (clearFinishedRequested)="clearFinishedRequested.emit($event)"
            (closeRequested)="closeRequested.emit($event)"
          ></div>
        </ng-template>
      </div>
      <footer
        class="shrink-0 py-2"
        [class.px-2]="!isDrawer()"
        [class.px-1]="isDrawer()"
        [class.h-[82px]]="!isDrawer() && effectiveCollapsed()"
        [class.min-h-[120px]]="!isDrawer() && !effectiveCollapsed()"
      >
        <div class="flex flex-col gap-1.5">
          <button
            type="button"
            data-testid="canvas-footer-new-session"
            ptahButton
            variant="outline"
            size="sm"
            class="h-[30px] compact:!h-auto compact:!min-h-[44px] w-full"
            [attr.aria-disabled]="disabledReason() ? 'true' : null"
            [attr.aria-describedby]="
              disabledReason() ? 'rail-new-session-reason' : null
            "
            [attr.title]="
              disabledReason() ?? (effectiveCollapsed() ? 'New session' : null)
            "
            [attr.aria-label]="effectiveCollapsed() ? 'New session' : null"
            (click)="onNewSession($event)"
          >
            {{ effectiveCollapsed() ? '+' : 'New session' }}
          </button>
          <button
            type="button"
            data-testid="rail-previous-sessions"
            data-previous-sessions-trigger
            ptahButton
            variant="ghost"
            size="sm"
            class="h-[30px] min-h-[30px] compact:!h-auto compact:!min-h-[44px] w-full gap-1.5 border border-[color:var(--surface-border-strong)] font-medium hover:!bg-surface-2 hover:!border-[color:var(--surface-border-strong)] [&[aria-expanded=true]]:!bg-surface-3"
            aria-haspopup="dialog"
            [attr.aria-expanded]="previousSessionsOpen()"
            [attr.aria-controls]="
              previousSessionsOpen() ? 'previous-sessions-dialog' : null
            "
            [attr.aria-label]="
              effectiveCollapsed() ? 'Previous sessions' : null
            "
            [attr.title]="effectiveCollapsed() ? 'Previous sessions' : null"
            (click)="previousSessionsRequested.emit()"
          >
            <lucide-angular
              [img]="HistoryIcon"
              class="w-3.5 h-3.5"
              aria-hidden="true"
            />
            @if (!effectiveCollapsed()) {
              <span>Previous sessions</span>
            }
          </button>
        </div>
        @if (disabledReason(); as reason) {
          <p
            id="rail-new-session-reason"
            class="mt-1 text-xs text-base-content-muted"
            [class.sr-only]="effectiveCollapsed()"
          >
            {{ reason }}
          </p>
        }
      </footer>
    </aside>
  `,
})
export class CanvasRailComponent implements CanvasRailView {
  private readonly document = inject(DOCUMENT);
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly factsSource = inject(CanvasRailFactsSource);
  private readonly renameSessions = inject(CanvasRailRenameSessions);
  private readonly railId = `rail-${++railSequence}`;
  private readonly notifications = inject(NotificationService);
  private readonly navDrawer = inject(NavigationDrawerService, {
    optional: true,
  });
  private readonly dispatcher = inject(ATTENTION_ACTION_DISPATCHER, {
    optional: true,
  });
  readonly workspacePath = input('');
  openNotifications(): void {
    const bell = this.document.querySelector<HTMLButtonElement>(
      '[data-testid="notification-center-bell"]',
    );
    if (!bell) {
      this.notificationOpenError.set('Notifications are unavailable.');
      return;
    }
    this.notificationOpenError.set('');
    if (bell.getAttribute('aria-expanded') !== 'true') bell.click();
  }
  readonly notificationOpenError = signal('');
  readonly submitting = signal<ReadonlySet<string>>(new Set());
  readonly actionStatus = signal<
    ReadonlyMap<string, { generation: number; message: string }>
  >(new Map());
  private readonly focusAfterAction = signal<{
    key: string;
    tabId: string;
  } | null>(null);
  private readonly needsIndex = computed(() =>
    buildRailNeedsIndex(
      this.notifications.needsYou(),
      this.workspacePath(),
      this.orderedTiles().map((tile) => tile.tabId),
      this.factsOf,
    ),
  );
  readonly localNeedsYou = computed(() => this.needsIndex().local);
  readonly blockedKeys = computed(
    () =>
      new Set(
        this.localNeedsYou()
          .filter((item) => this.isBlocked(item))
          .map((item) => item.key),
      ),
  );
  /** Each card shows its first request inline, so the open rail stands in for that request's snackbar. */
  private readonly railShownKeys = computed(() =>
    this.surfaceActive() &&
    (!this.isDrawer() || (this.navDrawer?.isOpen() ?? false)) &&
    !this.effectiveCollapsed()
      ? new Set(
          this.visibleIds()
            .flatMap(
              (id) => this.needsIndex().byTile.get(id)?.slice(0, 1) ?? [],
            )
            .filter((item) => this.actionableInline(item))
            .map((item) => item.key),
        )
      : new Set<string>(),
  );
  private railSuppressed = new Set<string>();
  private readonly syncSnackbarSuppression = effect(() => {
    const shown = this.railShownKeys();
    untracked(() => this.suppressSnackbars(shown));
  });
  readonly actionStatusMessages = computed(() =>
    this.localNeedsYou().flatMap((item) => {
      const message = this.statusFor(item);
      return message
        ? [`${item.sessionTitle || 'Session unavailable'}: ${message}`]
        : [];
    }),
  );
  private readonly pruneActionStatus = effect(() => {
    const current = this.localNeedsYou();
    const statuses = this.actionStatus();
    const retained = new Map(
      [...statuses].filter(([key, status]) =>
        current.some(
          (item) => item.key === key && item.generation === status.generation,
        ),
      ),
    );
    if (retained.size !== statuses.size) this.actionStatus.set(retained);
  });
  private readonly restoreActionFocus = effect(() => {
    const pending = this.focusAfterAction();
    if (
      !pending ||
      this.localNeedsYou().some((item) => item.key === pending.key)
    )
      return;
    this.focusAfterAction.set(null);
    afterNextRender(
      () => {
        if (
          this.document.activeElement !== this.document.body &&
          this.document.activeElement?.isConnected
        )
          return;
        if (!this.focusVisibleRow(pending.tabId)) {
          this.host.nativeElement
            .querySelector<HTMLElement>('#rail-sessions-heading')
            ?.focus();
        }
      },
      { injector: this.injector },
    );
  });
  private readonly registerDrawerRail = inject(CANVAS_DRAWER_RAIL_REGISTER, {
    optional: true,
  });
  constructor() {
    inject(DestroyRef).onDestroy(() => this.suppressSnackbars(new Set()));
    this.destroyRef.onDestroy(() => this.flip?.cancel());
    effect(() => {
      if (!this.isDrawer()) return;
      this.registerDrawerRail?.(this);
    });
    this.destroyRef.onDestroy(() => {
      if (this.isDrawer()) this.registerDrawerRail?.(null);
    });
    afterNextRender(
      () => {
        const container =
          this.host.nativeElement.querySelector<HTMLElement>(
            '[data-rail-scroll]',
          );
        if (container) this.flip ??= new CanvasRailFlip(container);
        this.flipReady = true;
      },
      { injector: this.injector },
    );
  }
  private suppressSnackbars(shown: ReadonlySet<string>): void {
    for (const key of this.railSuppressed)
      if (!shown.has(key))
        this.notifications.setSnackbarSuppressed(key, false, 'rail');
    for (const key of shown)
      this.notifications.setSnackbarSuppressed(key, true, 'rail');
    this.railSuppressed = new Set(shown);
  }
  needsFor(tile: CanvasTile): readonly AttentionItem[] {
    return this.needsIndex().byTile.get(tile.tabId) ?? [];
  }
  private readonly needsCountFor = (id: string): number =>
    this.needsIndex().byTile.get(id)?.length ?? 0;

  statusFor(item: AttentionItem): string | undefined {
    const status = this.actionStatus().get(item.key);
    return status?.generation === item.generation ? status.message : undefined;
  }
  isBlocked(item: AttentionItem): boolean {
    return !!this.statusFor(item);
  }
  /** A blocked or busy callout cannot take the request's place, so its snackbar stays. */
  private actionableInline(item: AttentionItem): boolean {
    return (
      !this.isBlocked(item) &&
      !this.submitting().has(item.key) &&
      item.actions.some((action) => !action.disabledReason)
    );
  }
  async activate(
    item: AttentionItem,
    actionId: string,
    reason?: string,
  ): Promise<void> {
    const current = this.notifications
      .needsYou()
      .find(
        (candidate) =>
          candidate.key === item.key &&
          candidate.generation === item.generation,
      );
    if (
      !current?.actions.some(
        (action) => action.id === actionId && !action.disabledReason,
      ) ||
      this.submitting().has(item.key) ||
      this.isBlocked(item)
    )
      return;
    const tabId = this.needsIndex().tileOfKey.get(item.key);
    if (
      tabId &&
      (actionId === 'allow' ||
        actionId === 'always_allow' ||
        actionId === 'deny' ||
        actionId === 'deny_with_message')
    ) {
      this.focusAfterAction.set({ key: item.key, tabId });
    }
    this.submitting.update((keys) => new Set([...keys, item.key]));
    try {
      if (!this.dispatcher) {
        this.setActionStatus(item, 'Action unavailable');
        this.focusAfterAction.set(null);
      } else if (this.dispatcher.dispatchOutcome) {
        const outcome =
          reason === undefined
            ? await this.dispatcher.dispatchOutcome(
                item.key,
                item.generation,
                actionId,
              )
            : await this.dispatcher.dispatchOutcome(
                item.key,
                item.generation,
                actionId,
                reason,
              );
        if (outcome.kind === 'stale')
          this.setActionStatus(
            item,
            'Request changed. Open the current request.',
          );
        if (outcome.kind === 'unavailable')
          this.setActionStatus(item, outcome.reason);
        if (outcome.kind !== 'completed') this.focusAfterAction.set(null);
      } else if (
        !(reason === undefined
          ? await this.dispatcher.dispatch(item.key, item.generation, actionId)
          : await this.dispatcher.dispatch(
              item.key,
              item.generation,
              actionId,
              reason,
            ))
      ) {
        this.setActionStatus(item, 'Action unavailable');
        this.focusAfterAction.set(null);
      }
    } catch {
      this.setActionStatus(item, 'Action unavailable');
      this.focusAfterAction.set(null);
    } finally {
      this.submitting.update(
        (keys) => new Set([...keys].filter((key) => key !== item.key)),
      );
    }
  }
  private setActionStatus(item: AttentionItem, message: string): void {
    this.actionStatus.update((current) =>
      new Map(current).set(item.key, { generation: item.generation, message }),
    );
  }
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  readonly tiles = input<readonly CanvasTile[]>([]);
  readonly states = input<ReadonlyMap<string, CompactRailState>>(new Map());
  readonly focusedTabId = input<string | null>(null);
  readonly density = input<CompactRailDensity>('comfortable');
  /** In `recent` order the stored order is not shown, so cards offer no Move up / Move down. */
  readonly sort = input<CanvasRailSort>('manual');
  /** 'rail' renders the desktop sidebar Rail; 'drawer' renders full-width inside the navigation drawer. */
  readonly presentation = input<'rail' | 'drawer'>('rail');
  readonly isDrawer = computed(() => this.presentation() === 'drawer');
  readonly effectiveCollapsed = computed(() =>
    this.isDrawer() ? false : this.collapsed(),
  );
  readonly effectiveDensity = computed<CompactRailDensity>(() =>
    this.isDrawer() ? 'comfortable' : this.density(),
  );
  readonly collapsed = input(false);
  /** The board forces the 56 px form for its width; the toggle cannot expand it. */
  readonly autoCollapsed = input(false);
  readonly band = input<'xl' | 'lg' | 'md' | 'sm'>('lg');
  readonly runningCount = input(0);
  readonly canStart = input(true);
  /** Why a start is refused; the board passes the store's message. */
  readonly capMessage = input(runningCapMessage(DEFAULT_MAX_RUNNING_SESSIONS));
  readonly canAdd = input(true);
  readonly holdTabId = input<string | null>(null);
  readonly surfaceActive = input(true);
  readonly previousSessionsOpen = input(false);
  /** The board's reason no card can open beside (B6); null when split is possible. */
  readonly splitDisabledReason = input<string | null>(null);
  readonly revealRequest = input<RailRevealRequest | null>(null);
  readonly repairHold = input(false);
  readonly announced = output<string>();
  readonly clearFinishedRequested = output<string>();
  readonly focusRequested = output<string>();
  readonly collapseToggled = output<void>();
  readonly densityToggled = output<void>();
  readonly sortToggled = output<void>();
  readonly jumpTo = output<CompactRailState>();
  readonly newSession = output<HTMLElement>();
  readonly previousSessionsRequested = output<void>();
  readonly scrolled = output<number>();
  readonly railState = output<{ tabId: string; state: CompactRailState }>();
  readonly staleAction = output<string>();
  readonly lanesRequested = output<string>();
  readonly openBesideRequested = output<string>();
  /** A card menu's Close session, for that card's tab. */
  readonly closeRequested = output<string>();
  readonly moveUpRequested = output<string>();
  readonly moveDownRequested = output<string>();
  /** The running limit; 0 means no limit. */
  readonly runningLimit = input(DEFAULT_MAX_RUNNING_SESSIONS);
  readonly runningLabel = computed(() =>
    runningCountLabel(this.runningCount(), this.runningLimit()),
  );
  readonly chips = CHIP_STATES;
  readonly autoCollapseReason = AUTO_COLLAPSE_REASON;
  protected readonly HistoryIcon = History;
  private readonly index = computed(() =>
    this.factsSource.boardIndex(this.workspacePath())(),
  );
  private readonly facts = computed(() => {
    const index = this.index();
    return new Map(
      this.tiles().map(({ tabId }) => [tabId, index.factsFor(tabId)]),
    );
  });
  private readonly factsOf = (tabId: string): RailTabFacts | null =>
    this.facts().get(tabId) ?? null;
  private readonly parents = computed(() =>
    resolveRailParents({
      tiles: this.tiles(),
      facts: this.facts(),
      organizationParent: (id) => this.index().organizationParent(id),
    }),
  );
  private readonly treePlacement = linkedSignal({
    source: this.workspacePath,
    computation: (workspacePath, previous): RailTree<CanvasTile> => {
      const tiles = this.tiles();
      const natural = buildRailTree({
        tiles,
        parents: this.parents(),
        states: this.states(),
        sort: this.sort(),
        activity: (id) => this.factsOf(id)?.lastActivityAt,
      });
      const composing = this.renameSessions.composing();
      return previous?.source === workspacePath &&
        tiles.some(({ tabId }) => composing.has(tabId))
        ? keepComposingPlacement(previous.value, natural, tiles)
        : natural;
    },
    equal: sameRailTree,
  });
  readonly tree = this.treePlacement.asReadonly();

  readonly orderedTiles = computed(
    () =>
      sortRailTiles(
        this.tiles(),
        this.sort(),
        this.states(),
        (id) => this.factsOf(id)?.lastActivityAt,
      ),
    { equal: sameTileOrder },
  );
  private readonly counts = computed(() =>
    railStateCounts(this.tiles(), this.states()),
  );
  private readonly roots = computed(
    () =>
      new Map(
        this.tree().groups.flatMap((group) =>
          group.roots.map((root) => [root.tile.tabId, root] as const),
        ),
      ),
  );
  readonly summaries = computed(() => {
    const states = this.states();
    return new Map(
      [...this.roots()].map(([id, root]) => [
        id,
        summarizeRailRoot(
          root,
          states,
          (child) => this.needsCountFor(child) > 0,
        ),
      ]),
    );
  });
  private readonly totals = computed(() => {
    const index = this.index();
    const states = this.states();
    const assignedTo = new Map<string, Set<string>>();
    for (const [child, root] of this.tree().rootOf) {
      const sdk = this.factsOf(child)?.sessionId;
      if (!sdk) continue;
      const roots = assignedTo.get(sdk) ?? new Set<string>();
      roots.add(root);
      assignedTo.set(sdk, roots);
    }
    return new Map(
      this.tree().completeOrder.map((id) => {
        const sdk = this.factsOf(id)?.sessionId;
        const known = sdk ? index.knownChildren(sdk) : [];
        const reassigned = new Set(
          known
            .filter((child) => {
              const roots = assignedTo.get(child.sessionId);
              return roots && !roots.has(id);
            })
            .map((child) => child.sessionId),
        );
        const boardChildren =
          this.roots()
            .get(id)
            ?.children.map(({ tabId }) => ({
              tabId,
              sessionId: this.factsOf(tabId)?.sessionId ?? null,
              running: states.get(tabId) === 'running',
            })) ?? [];
        return [
          id,
          railRelationshipTotal({ boardChildren, known, reassigned }),
        ];
      }),
    );
  });
  readonly relations = computed(() => {
    const parents = this.parents();
    const index = this.index();
    const { completeOrder, rootOf } = this.tree();
    return new Map(
      completeOrder.map((id): [string, CompactRailRelation] => {
        const parent = rootOf.get(id);
        const resolution = parents.get(id);
        const totals = this.totals().get(id);
        const summary = this.summaries().get(id);
        return [
          id,
          {
            level: parent === undefined ? 1 : 2,
            total: totals?.total ?? 0,
            totalRunning: totals?.running ?? 0,
            board: summary
              ? {
                  boardCount: summary.boardCount,
                  rollup: summary.rollup,
                  offBoard: totals?.offBoard ?? 0,
                  hiddenAttention:
                    this.effectiveCollapsed() || this.isParentOpen(id)
                      ? 0
                      : summary.attentionChildren,
                }
              : null,
            missingParentLabel:
              !parent && resolution?.kind === 'orphan'
                ? this.factsSource.parentLabel(resolution.ids, index)
                : null,
            parentTitle: parent === undefined ? null : this.titleOf(parent),
          },
        ];
      }),
    );
  });
  readonly moveBoundsOf = computed(() => {
    const bounds = new Map<
      string,
      NonNullable<ReturnType<typeof railMoveBounds>>
    >();
    for (const group of this.tree().groups) {
      group.roots.forEach(({ tile, children }, i) => {
        bounds.set(tile.tabId, {
          scope: 'group',
          canMoveUp: i > 0,
          canMoveDown: i < group.roots.length - 1,
        });
        children.forEach(({ tabId }, j) => {
          bounds.set(tabId, {
            scope: 'parent',
            canMoveUp: j > 0,
            canMoveDown: j < children.length - 1,
          });
        });
      });
    }
    return bounds;
  });
  moveBounds(id: string): ReturnType<typeof railMoveBounds> {
    return this.moveBoundsOf().get(id) ?? null;
  }

  private readonly closeBlockerOf = (id: string) =>
    this.injector.get(ChildTabCloseBlocker).blockerOf(id);

  private finishedOf(
    root: RailTreeRoot<CanvasTile>,
  ): readonly RailClearCandidate[] {
    return railFinishedChildren(
      root,
      this.states(),
      this.factsOf,
      this.needsCountFor,
      this.closeBlockerOf,
    );
  }

  readonly clearFinishedCounts = computed(
    () =>
      new Map(
        [...this.roots()]
          .filter(([, root]) => root.children.length)
          .map(([id, root]) => [id, this.finishedOf(root).length]),
      ),
  );

  clearFinishedView(parentId: string): RailClearFinishedView | null {
    const root = this.roots().get(parentId);
    return root?.children.length
      ? {
          parentId,
          parentTitle: this.titleOf(parentId),
          candidates: this.finishedOf(root),
        }
      : null;
  }

  clearFinishedCheck(
    parentId: string,
    candidate: RailClearCandidate,
  ): RailClearCheck {
    return railClearCheck(
      parentId,
      candidate,
      {
        rootOf: this.tree().rootOf,
        isParentRow: (id) => !!this.roots().get(id)?.children.length,
      },
      this.states(),
      this.factsOf,
      this.needsCountFor,
      this.closeBlockerOf,
    );
  }

  focusClearFinishedTrigger(parentId: string): boolean {
    const trigger = this.rowElement(parentId)?.querySelector<HTMLElement>(
      ':scope > .rail-row .rail-actions-trigger',
    );
    if (!trigger || trigger.closest('[hidden]')) return false;
    trigger.focus();
    return this.document.activeElement === trigger;
  }

  private readonly finishedOpenByDefault = computed(
    () =>
      (this.tree().groups.find((group) => group.key === 'finished')?.size ??
        0) <= 3,
  );
  readonly layoutKey = computed(
    () =>
      `${JSON.stringify(this.groupChoice())}|${this.finishedOpenByDefault()}|${[...this.foldedRoots()].sort().join(',')}|${this.tree().shapeKey}`,
  );
  private flip: CanvasRailFlip | null = null;
  private flipReady = false;
  private flipGeneration = 0;
  private previousCollapsed: boolean | null = null;
  /**
   * FLIP. A component effect runs during change detection before this view
   * refreshes, so `capture()` reads the old layout; the after-render hook
   * reads the new one and plays the difference.
   */
  private readonly animateGroupChanges = effect(() => {
    this.layoutKey();
    const collapsed = this.effectiveCollapsed();
    const canAnimate = this.flipReady && this.previousCollapsed === collapsed;
    if (this.previousCollapsed !== collapsed) this.flip?.cancel();
    this.previousCollapsed = collapsed;
    const container =
      this.host.nativeElement.querySelector<HTMLElement>('[data-rail-scroll]');
    if (!container) return;
    const flip = (this.flip ??= new CanvasRailFlip(container));
    const first = untracked(() => flip.capture());
    const generation = ++this.flipGeneration;
    afterNextRender(
      {
        earlyRead: () => flip.measure(first),
        write: (moves) => {
          // A later layout change owns the motion; an empty rail before (an
          // async restore) has nothing to move from, so nothing fades in.
          if (
            canAnimate &&
            generation === this.flipGeneration &&
            first.size > 0
          )
            flip.play(moves);
          this.flipReady = true;
        },
      },
      { injector: this.injector },
    );
  });
  readonly groupChoice = signal<Partial<Record<RailGroupKey, boolean>>>({});
  readonly foldedRoots = linkedSignal({
    source: this.tiles,
    computation: (tiles, previous): ReadonlySet<string> => {
      if (!previous?.value.size) return previous?.value ?? new Set();
      const live = new Set(tiles.map((tile) => tile.tabId));
      const folds = [...previous.value].filter((id) => live.has(id));
      return folds.length === previous.value.size
        ? previous.value
        : new Set(folds);
    },
  });
  readonly keyboardFocusTabId = signal<string | null>(null);
  readonly focusedRowId = signal<string | null>(null);
  isGroupExpanded(key: string): boolean {
    return (
      this.groupChoice()[key as RailGroupKey] ??
      (key !== 'finished' || this.finishedOpenByDefault())
    );
  }
  isParentOpen(id: string): boolean {
    return !this.foldedRoots().has(id);
  }
  readonly visibleIds = computed(() =>
    railVisibleOrder(
      this.tree(),
      (key) => this.isGroupExpanded(key),
      (id) => this.isParentOpen(id),
      this.effectiveCollapsed(),
    ),
  );
  private readonly visibleSet = computed(() => new Set(this.visibleIds()));
  private previousVisibleIds: readonly string[] = [];
  private focusOwner: RailFocusOwner = { kind: 'none' };
  private readonly renderedIds = signal<ReadonlySet<string>>(new Set());
  readonly consumedTileIds = this.renderedIds.asReadonly();

  readonly keyboardRow = computed(() => {
    const current = this.keyboardFocusTabId();
    if (current !== null && this.visibleSet().has(current)) return current;
    const selected = this.focusedTabId();
    if (
      current === null &&
      selected !== null &&
      this.visibleSet().has(selected)
    )
      return selected;
    const parent =
      current === null ? undefined : this.tree().rootOf.get(current);
    if (parent !== undefined && this.visibleSet().has(parent)) return parent;
    return current === null
      ? (this.visibleIds()[0] ?? null)
      : railNeighbourAfterRemoval(
          this.previousVisibleIds,
          this.visibleIds(),
          current,
        );
  });

  private focusLayoutKey: string | undefined;
  private readonly restoreFocus = afterRenderEffect({
    write: () => {
      const tree = this.tree();
      const visibleIds = this.visibleIds();
      const layoutKey = this.layoutKey();
      const held = this.repairHold();
      const collapsed = this.effectiveCollapsed();
      untracked(() => {
        this.renderedIds.set(new Set(tree.completeOrder));
        const liveIds = new Set(this.tiles().map((tile) => tile.tabId));
        this.renameSessions.retain(liveIds);
        if (held) return;
        const previousVisibleIds = this.previousVisibleIds;
        const row = this.keyboardRow();
        this.previousVisibleIds = visibleIds;
        this.keyboardFocusTabId.set(row);
        const active = this.document.activeElement;
        const layoutChanged = layoutKey !== this.focusLayoutKey;
        this.focusLayoutKey = layoutKey;
        if (
          active &&
          active !== this.document.body &&
          active.isConnected &&
          !active.closest('[hidden]')
        ) {
          if (layoutChanged && row !== null && this.focusedRowId() === row)
            this.rowElement(row)?.scrollIntoView?.({ block: 'nearest' });
          return;
        }
        const target = railFocusRestoreTarget(this.focusOwner, {
          visibleIds,
          previousVisibleIds,
          rootOf: tree.rootOf,
          groupOf: tree.groupOf,
          isGroupOpen: (key) => collapsed || this.isGroupExpanded(key),
          isParentOpen: (id) => collapsed || this.isParentOpen(id),
        });
        if (target?.kind === 'row') {
          if (
            this.focusOwner.kind === 'editor' &&
            target.id === this.focusOwner.id
          ) {
            this.keyboardFocusTabId.set(target.id);
          } else {
            this.focusRow(target.id);
          }
        } else if (target?.kind === 'header') {
          this.focusGroupToggle(target.key);
        }
      });
    },
  });

  private lastRevealRevision: number | undefined;
  private pendingReveal: RailRevealRequest | null = null;
  private readonly receiveReveal = effect(() => {
    const request = this.revealRequest();
    untracked(() => {
      if (this.lastRevealRevision === undefined) {
        // The store retains the last request when this Rail is remounted.
        this.lastRevealRevision = request?.revision ?? -1;
        return;
      }
      if (
        !request ||
        request.workspacePath !== this.workspacePath() ||
        request.revision <= this.lastRevealRevision
      )
        return;
      this.lastRevealRevision = request.revision;
      this.pendingReveal = request;
      if (!this.effectiveCollapsed()) this.revealPendingRow();
    });
  });
  private readonly revealOnWiden = effect(() => {
    if (!this.effectiveCollapsed()) untracked(() => this.revealPendingRow());
  });
  private revealPendingRow(): void {
    const request = this.pendingReveal;
    this.pendingReveal = null;
    if (!request || request.workspacePath !== this.workspacePath()) return;
    const plan = planRailReveal(
      request.tabId,
      this.tree(),
      (key) => this.isGroupExpanded(key),
      (id) => this.isParentOpen(id),
      {
        title: (id) => this.titleOf(id),
        groupLabel: (key) =>
          RAIL_GROUPS.find((group) => group.key === key)?.label ?? key,
      },
    );
    if (!plan) return;
    const group = plan.openGroup;
    if (group)
      this.groupChoice.update((choice) => ({ ...choice, [group]: true }));
    if (plan.openParent) this.setParentExpanded(plan.openParent, true);
    this.keyboardFocusTabId.set(request.tabId);
    afterNextRender(
      () => {
        if (
          request.revision !== this.lastRevealRevision ||
          request.workspacePath !== this.workspacePath() ||
          !this.visibleSet().has(request.tabId)
        )
          return;
        const row = this.rowElement(request.tabId);
        const active = this.document.activeElement;
        if (
          active === this.document.body ||
          this.host.nativeElement.contains(active)
        ) {
          this.focusRow(request.tabId);
        } else {
          row?.scrollIntoView?.({ block: 'nearest' });
        }
        if (plan.message) this.announced.emit(plan.message);
      },
      { injector: this.injector },
    );
  }
  readonly showDensityHint = computed(
    () =>
      !this.effectiveCollapsed() &&
      this.effectiveDensity() === 'comfortable' &&
      this.tiles().length >= 12,
  );
  readonly disabledReason = computed(() =>
    !this.canAdd()
      ? TILE_BOUND_MESSAGE
      : !this.canStart()
        ? this.capMessage()
        : null,
  );
  /** The board's reason wins; otherwise only the focused card cannot open beside. */
  cardSplitReason(tabId: string): string | null {
    return (
      this.splitDisabledReason() ??
      (this.focusedTabId() === tabId ? SPLIT_ALREADY_FOCUSED_REASON : null)
    );
  }
  count(state: CompactRailState): number {
    return this.counts()[state];
  }
  groupId(key: string): string {
    return `${this.railId}-${key}`;
  }
  nameId(id: string): string {
    return `${this.railId}-name-${id}`;
  }
  descId(id: string): string {
    return `${this.railId}-desc-${id}`;
  }
  titleOf(id: string): string {
    return this.factsSource.title(id, this.index()) || id;
  }
  tintParentOf(id: string): string | null {
    const parent = this.tree().rootOf.get(id);
    return parent === undefined
      ? null
      : (this.factsOf(parent)?.sessionId ?? null);
  }
  toggleGroup(key: RailGroupKey): void {
    this.groupChoice.update((choice) => ({
      ...choice,
      [key]: !this.isGroupExpanded(key),
    }));
    this.focusGroupToggle(key);
  }
  private setParentExpanded(
    id: string,
    expanded: boolean,
    reason?: 'key',
  ): void {
    this.foldedRoots.update((folds) => {
      const next = new Set(folds);
      if (expanded) next.delete(id);
      else next.add(id);
      return next;
    });
    if (reason === 'key')
      this.announced.emit(
        `${this.titleOf(id)} ${expanded ? 'expanded' : 'collapsed'}`,
      );
  }
  toggleParent(id: string, event: MouseEvent): void {
    event.stopPropagation();
    this.setParentExpanded(id, !this.isParentOpen(id));
    this.focusRow(id);
  }
  private focusGroupToggle(key?: string): boolean {
    const host = this.host.nativeElement;
    const toggle =
      (key &&
        host.querySelector<HTMLElement>(`[data-rail-group-toggle="${key}"]`)) ||
      host.querySelector<HTMLElement>('[data-rail-group-toggle]');
    toggle?.focus();
    return !!toggle && this.document.activeElement === toggle;
  }
  groupAttention(group: RailTreeGroup<CanvasTile>): number {
    let count = 0;
    for (const { tile, children } of group.roots) {
      if (this.needsCountFor(tile.tabId)) count++;
      for (const child of children)
        if (this.needsCountFor(child.tabId)) count++;
    }
    return count;
  }
  onStatusJump(state: CompactRailState): void {
    this.jumpTo.emit(state);
  }
  onTreeItemClick(id: string, event: MouseEvent): void {
    if (event.target === event.currentTarget) this.onCardSelected(id);
  }
  onCardSelected(id: string): void {
    this.focusRow(id);
    this.focusRequested.emit(id);
  }
  private rowElement(id: string): HTMLElement | null {
    return (
      [
        ...this.host.nativeElement.querySelectorAll<HTMLElement>(
          '[data-rail-row-id]',
        ),
      ].find((row) => row.dataset['railRowId'] === id) ?? null
    );
  }
  focusRow(id: string): void {
    this.focusVisibleRow(id);
  }
  private focusVisibleRow(id: string): boolean {
    const row = this.visibleSet().has(id) ? this.rowElement(id) : null;
    if (!row || row.closest('[hidden]')) return false;
    this.keyboardFocusTabId.set(id);
    focusRailRow(row);
    return this.document.activeElement === row;
  }
  focusEscapeTarget(): boolean {
    const selected = this.focusedTabId();
    const roving = this.keyboardRow();
    if (selected !== null && this.focusVisibleRow(selected)) return true;
    if (roving !== null && this.focusVisibleRow(roving)) return true;
    const folded = this.tree().groups.find(
      (group) => !this.isGroupExpanded(group.key),
    );
    return folded !== undefined && this.focusGroupToggle(folded.key);
  }
  onDocumentFocusIn(event: FocusEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    const host = this.host.nativeElement;
    let owner = railFocusOwnerOf(target, host);
    // Rename uses a connected overlay outside the rail's DOM. Its draft is
    // scoped to the rail, so another surface's editor cannot claim a rail row.
    if (target?.closest('[role="dialog"][aria-label="Rename session"]')) {
      const focused = this.focusOwner;
      const activeRenames = this.visibleIds().filter(
        (id) => this.renameSessions.entry(id)() !== null,
      );
      const id =
        'id' in focused && activeRenames.includes(focused.id)
          ? focused.id
          : activeRenames[0];
      if (id !== undefined) owner = { kind: 'editor', id };
    }
    this.focusOwner = owner;
    const id = 'id' in owner ? owner.id : null;
    this.focusedRowId.set(id);
    if (id !== null) this.keyboardFocusTabId.set(id);
  }
  onRowFocusOut(event: FocusEvent): void {
    if (!event.relatedTarget) this.focusedRowId.set(null);
  }
  onCollapseToggle(): void {
    if (!this.autoCollapsed()) this.collapseToggled.emit();
  }
  onNewSession(event: MouseEvent): void {
    if (!this.disabledReason() && event.currentTarget instanceof HTMLElement)
      this.newSession.emit(event.currentTarget);
  }
  onScroll(event: Event): void {
    if (event.target instanceof HTMLElement)
      this.scrolled.emit(event.target.scrollTop);
  }
  onKeydown(event: KeyboardEvent): void {
    const tree = this.tree();
    const ids = this.visibleIds();
    const surfaceActive = this.surfaceActive();
    if (
      handleRailTreeKeydown(event, {
        surfaceActive,
        rows: ids.map((id) => ({
          id,
          parentId: tree.rootOf.get(id) ?? null,
          expandable: !!this.roots().get(id)?.children.length,
          expanded: this.isParentOpen(id),
        })),
        collapsedRail: this.effectiveCollapsed(),
        reorderable: this.sort() === 'manual',
        canMove: (id, direction) => {
          const bounds = this.moveBounds(id);
          return (
            (direction < 0 ? bounds?.canMoveUp : bounds?.canMoveDown) ?? false
          );
        },
        focusRow: (id) => this.focusRow(id),
        setExpanded: (id, expanded, reason) =>
          this.setParentExpanded(id, expanded, reason),
        select: (id) => this.onCardSelected(id),
        move: (id, direction) =>
          (direction < 0 ? this.moveUpRequested : this.moveDownRequested).emit(
            id,
          ),
        firstRowOfGroup: (key) =>
          tree.groups.find((group) => group.key === key)?.roots[0]?.tile
            .tabId ?? null,
      })
    )
      return;
    handleCanvasRailKeydown(event, {
      surfaceActive,
      orderedIds: this.orderedTiles().map((tile) => tile.tabId),
      focusedId: this.keyboardRow(),
      focus: (id) => this.onCardSelected(id),
      focusRow: (id) => this.focusRow(id),
      focusEscapeTarget: () => this.focusEscapeTarget(),
    });
  }
}
