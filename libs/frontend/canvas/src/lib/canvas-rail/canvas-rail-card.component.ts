import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  EnvironmentInjector,
  Injector,
  afterNextRender,
  afterRenderEffect,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  output,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import {
  ChatStore,
  CompactSessionCardComponent,
  SendToMessagingComponent,
  SESSION_CARD_ACTIONS,
  BOT_RENAME_REASON,
  SESSION_FORCED_CARD,
  SessionOrganizationCache,
  TabManagerService,
  SessionOrganizerService,
  SessionRowActionsService,
  SESSION_NAME_MAX_LENGTH,
  WorkflowBadgeComponent,
  type SessionCardActions,
} from '@ptah-extension/chat';
import {
  validCommandCenterOrigin,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import {
  COMPACT_RAIL_CARD_HEIGHT,
  compactRailStateLabel,
  SessionVoiceMarkComponent,
  sessionVoiceLabel,
  type CompactRailDensity,
  type CompactRailRelation,
  type CompactRailState,
} from '@ptah-extension/chat-ui';
import {
  NativePopoverComponent,
  PtahInputDirective,
  PtahButtonDirective,
  PtahBadgeDirective,
} from '@ptah-extension/ui';
import {
  LayoutBreakpointService,
  LoggingService,
  type AttentionItem,
} from '@ptah-extension/core';
import { AttentionPermissionActionsComponent } from '@ptah-extension/notification-center';
import { CircleAlert, LucideAngularModule } from 'lucide-angular';
import { CanvasStore } from '../canvas.store';
import { CanvasDetailService } from '../canvas-detail/canvas-detail.service';
import { isIgnoredCardClick } from '../canvas-card-click';
import { focusMenuItem, handleMenuKeydown } from './canvas-rail-keyboard';
import {
  CanvasRailRenameSessions,
  type RailRenameEntry,
} from './canvas-rail-rename-sessions';
import { isPrimaryAttentionAction } from './rail-attention-action';

/** B6: the board has fewer than two sessions, so there is nothing to split with. */
export const SPLIT_NEEDS_TWO_SESSIONS_REASON =
  'Open another session first to split';
/** B6: the card's session is the one already shown in the focused pane. */
export const SPLIT_ALREADY_FOCUSED_REASON =
  'This session is already in the focused pane';

@Component({
  // eslint-disable-next-line @angular-eslint/component-selector
  selector: '[ptah-canvas-rail-card]',
  standalone: true,
  imports: [
    PtahButtonDirective,
    PtahInputDirective,
    PtahBadgeDirective,
    CompactSessionCardComponent,
    NgTemplateOutlet,
    SessionVoiceMarkComponent,
    NativePopoverComponent,
    SendToMessagingComponent,
    WorkflowBadgeComponent,
    LucideAngularModule,
    AttentionPermissionActionsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: SESSION_CARD_ACTIONS,
      useExisting: forwardRef(() => CanvasRailCardComponent),
    },
    { provide: SESSION_FORCED_CARD, useFactory: () => signal(true) },
  ],
  host: {
    'data-rail-card': '',
    'data-rail-row': '',
    '[attr.data-workflow-extra]': 'tab()?.workflow && !collapsed() ? 20 : 0',
    '[attr.data-tab-id]': 'tabId()',
    '[attr.data-attention-count]': 'attentionItems().length',
    '[attr.data-attention-extra]': 'attentionExtra()',
    '[attr.data-state]': 'state()',
    '[style.height.px]':
      'breakpoints?.isBelowExpanded() ? null : (collapsed() ? 56 : cardHeight() + (tab()?.workflow ? 20 : 0) + attentionExtra())',
    '[style.min-height.px]':
      'breakpoints?.isBelowExpanded() ? (collapsed() ? 56 : cardHeight() + (tab()?.workflow ? 20 : 0) + attentionExtra()) : null',
    class: 'flex relative cursor-pointer',
    '[class.flex-col]':
      '!collapsed() && (!!tab()?.workflow || !!attentionItems().length)',
    '(click)': 'onClick($event)',
  },
  styles: [
    `
      :host {
        --rail-state-ink: var(--state-ink-idle, oklch(var(--bc)));
        --rail-active-fill: color-mix(
          in oklch,
          oklch(var(--p)) 22%,
          oklch(var(--b3))
        );
      }
      :host([data-state='running']) {
        --rail-state-ink: var(--state-ink-run, oklch(var(--in)));
      }
      /* Between running and done: the turn ended, its background work runs on. */
      :host([data-state='background']) {
        --rail-state-ink: color-mix(
          in oklch,
          var(--state-ink-run, oklch(var(--in))) 55%,
          var(--state-ink-done, oklch(var(--su)))
        );
      }
      :host([data-state='needs']) {
        --rail-state-ink: var(--state-ink-need, oklch(var(--wa)));
      }
      :host([data-state='error']) {
        --rail-state-ink: var(--state-ink-err, oklch(var(--er)));
      }
      :host([data-state='done']) {
        --rail-state-ink: var(--state-ink-done, oklch(var(--su)));
      }
      :host(:has(.rc-select:focus-visible)) {
        outline: 2px solid var(--ring, oklch(var(--bc)));
        outline-offset: 2px;
      }
      /* The collapsed card fills the 56 px rail, so its rings sit inside. */
      .rail-collapsed:focus-visible,
      .rail-actions-trigger:focus-visible {
        outline: 2px solid var(--ring, oklch(var(--bc)));
        outline-offset: -2px;
      }
      /* Paint-only hover: the 56 px collapsed control never changes size. */
      .rail-collapsed:hover {
        border-color: var(--rail-state-ink);
      }
      .rail-collapsed.rail-current {
        background-color: var(--rail-active-fill);
      }
      .rail-attention-frame {
        --rc-focus-frame: oklch(var(--p));
      }
      :host-context([data-theme='anubis-light']) .rail-attention-frame {
        --rc-focus-frame: oklch(var(--pc));
      }
      .rail-attention-frame:has(.rc-focused) {
        border-color: var(--rc-focus-frame);
        box-shadow: inset 0 0 0 1px var(--rc-focus-frame);
        background-color: var(--rail-active-fill);
      }
      :host ::ng-deep .rail-attention-frame ptah-compact-rail-card {
        border: 0;
        border-radius: 0;
        box-shadow: none;
        background: transparent;
      }
      /* The overlay shares the compact card's fixed title row. Leave room
         for it before the title, following the state dot and its gap. */
      :host(:has(.rail-origin-overlay)) ::ng-deep .rc-title > .rc-ellipsis {
        margin-inline-start: 28px;
      }
      @media (max-width: 639.98px),
        (max-height: 499.98px) and (max-width: 1023.98px) {
        .rail-actions-trigger {
          width: 44px;
          height: 44px;
          min-width: 44px;
          min-height: 44px;
        }
        [role='menu'] [role='menuitem'],
        [role='dialog'] button {
          min-height: 44px;
          height: auto;
        }
        :host ::ng-deep ptah-attention-permission-actions button {
          min-height: 44px;
          min-width: 44px;
          height: auto;
        }
        :host
          ::ng-deep
          ptah-compact-session-card
          .rc-corner-reserved
          .rc-title {
          padding-right: 44px;
        }
        :host ::ng-deep ptah-compact-rail-card {
          height: auto !important;
          min-height: 128px;
        }
        :host ::ng-deep ptah-compact-rail-card .rc-body {
          height: auto;
          grid-template-rows: minmax(26px, auto) auto minmax(44px, auto) auto;
        }
        :host ::ng-deep ptah-compact-rail-card .rc-action,
        :host ::ng-deep ptah-compact-rail-card .rc-lane-row,
        :host ::ng-deep ptah-compact-rail-meta button {
          min-width: 44px;
          min-height: 44px;
          height: auto;
        }
      }
    `,
  ],
  template: `
    @if (tab(); as current) {
      @if (collapsed()) {
        <ptah-compact-session-card
          style="display: none"
          aria-hidden="true"
          [tab]="current"
          variant="rail"
          [density]="density()"
          [railRelation]="relation()"
          [railNameId]="nameId()"
          [railTintParentId]="tintParentId()"
          [railRowFocused]="rowFocused()"
          [focused]="false"
          [tabStop]="false"
          (railState)="onRailState($event)"
        />
        <button
          type="button"
          class="rail-collapsed flex h-14 w-8 shrink-0 items-center justify-center gap-1 rounded-lg border border-base-content/10 text-xs"
          [class.flex-col]="isCommandCenter() || voice()"
          [attr.aria-label]="
            current.title +
            (isCommandCenter() ? ', Command Center' : '') +
            ', ' +
            (attentionItems().length
              ? 'Needs input, ' + attentionItems().length
              : compactRailStateLabel(state())) +
            voiceName() +
            (focused() ? ', in focus' : '')
          "
          [class.rail-current]="focused()"
          [attr.title]="
            current.title +
            (isCommandCenter() ? ', Command Center' : '') +
            ', ' +
            compactRailStateLabel(state()) +
            voiceName()
          "
          [tabIndex]="-1"
          (click)="openSession()"
        >
          <span
            class="h-2 w-2 rounded-full"
            [style.background]="
              attentionItems().length
                ? 'var(--state-ink-need)'
                : 'var(--rail-state-ink)'
            "
            aria-hidden="true"
          ></span>
          @if (isCommandCenter()) {
            <span
              ptahBadge
              size="xs"
              aria-hidden="true"
              data-testid="rail-command-center-badge"
              >CC</span
            >
          }
          @if (voice(); as mark) {
            <ptah-session-voice-mark [voice]="mark" />
          }
          <span class="sr-only">{{ current.title }}</span>
        </button>
      } @else {
        @if (current.workflow) {
          @if (isCommandCenter()) {
            <div
              class="ml-4 flex min-w-0 shrink-0 items-center gap-1 self-stretch"
            >
              <ptah-workflow-badge
                class="min-w-0 truncate"
                [workflow]="current.workflow"
              />
              <span
                ptahBadge
                size="xs"
                title="Command Center"
                aria-hidden="true"
                data-testid="rail-command-center-badge"
                >CC</span
              >
            </div>
          } @else {
            <ptah-workflow-badge
              class="ml-4 shrink-0 self-start"
              [workflow]="current.workflow"
            />
          }
        } @else if (isCommandCenter()) {
          <span
            ptahBadge
            size="xs"
            class="rail-origin-overlay absolute start-7 z-10 w-[24px] justify-center"
            title="Command Center"
            aria-hidden="true"
            [style.top.px]="density() === 'comfortable' ? 10 : 9"
            data-testid="rail-command-center-badge"
            >CC</span
          >
        }
        @if (attentionItems().length) {
          <div
            class="rail-attention-frame relative flex min-w-0 flex-1 flex-col overflow-hidden rounded-lg border border-base-content/10"
            data-testid="rail-attention-frame"
          >
            <ng-container [ngTemplateOutlet]="expandedCard" />
            <div
              class="relative z-10 min-w-0 px-2 pb-1 text-xs"
              data-testid="rail-card-needs-you"
              [attr.data-attention-key]="attentionItems()[0].key"
            >
              <span
                class="inline-flex items-center gap-1 font-semibold text-state-need"
                ><lucide-angular
                  [img]="needIcon"
                  class="size-3.5"
                  aria-hidden="true"
                />Needs you</span
              >
              <span
                class="ml-1 truncate text-base-content-muted"
                [title]="attentionText()"
                >{{ attentionText() }}</span
              >
              @if (attentionItems()[0].kind === 'permission') {
                <!-- One instance per request, so an open menu or a typed reason never carries over to the next request. -->
                @for (
                  item of attentionItems().slice(0, 1);
                  track item.key + ':' + item.generation
                ) {
                  <ptah-attention-permission-actions
                    class="mt-1 block"
                    [item]="item"
                    [compact]="true"
                    [tabbable]="tabStop()"
                    [busy]="
                      submittingKeys().has(item.key) ||
                      blockedKeys().has(item.key)
                    "
                    (selected)="
                      attentionAction.emit({
                        item,
                        actionId: $event.actionId,
                        reason: $event.reason,
                      })
                    "
                  />
                }
                @if (attentionItems().length > 1) {
                  <button
                    ptahButton
                    variant="ghost"
                    size="xs"
                    type="button"
                    class="min-h-11"
                    [tabIndex]="tabStop() ? 0 : -1"
                    (click)="otherRequests.emit()"
                  >
                    +{{ attentionItems().length - 1 }} more
                  </button>
                }
              } @else {
                <div class="mt-1 flex flex-wrap gap-1">
                  @for (
                    action of attentionItems()[0].actions;
                    track action.id
                  ) {
                    @if (
                      action.id === 'answer' ||
                      action.id === 'allow' ||
                      action.id === 'deny' ||
                      action.id === 'open'
                    ) {
                      <button
                        ptahButton
                        type="button"
                        size="sm"
                        class="min-h-11"
                        [tabIndex]="tabStop() ? 0 : -1"
                        [variant]="
                          isPrimaryAttentionAction(attentionItems()[0], action)
                            ? 'primary'
                            : 'ghost'
                        "
                        [disabled]="
                          !!action.disabledReason ||
                          submittingKeys().has(attentionItems()[0].key) ||
                          blockedKeys().has(attentionItems()[0].key)
                        "
                        [attr.title]="action.disabledReason ?? null"
                        [attr.aria-describedby]="
                          action.disabledReason
                            ? 'rail-card-attention-reason-' + tabId()
                            : null
                        "
                        [attr.aria-label]="
                          action.label +
                          ' for ' +
                          (attentionItems()[0].sessionTitle ?? current.title) +
                          ' in ' +
                          (attentionItems()[0].workspaceName ||
                            'Workspace unavailable')
                        "
                        (click)="
                          attentionAction.emit({
                            item: attentionItems()[0],
                            actionId: action.id,
                          })
                        "
                      >
                        {{ action.label }}
                      </button>
                    }
                  }
                  @if (attentionItems().length > 1) {
                    <button
                      ptahButton
                      variant="ghost"
                      size="xs"
                      type="button"
                      class="min-h-11"
                      [tabIndex]="tabStop() ? 0 : -1"
                      (click)="otherRequests.emit()"
                    >
                      +{{ attentionItems().length - 1 }} more
                    </button>
                  }
                </div>
              }
              @if (firstDisabledReason(); as reason) {
                <span
                  class="sr-only"
                  [id]="'rail-card-attention-reason-' + tabId()"
                  >{{ reason }}</span
                >
              }
            </div>
          </div>
        } @else {
          <ng-container [ngTemplateOutlet]="expandedCard" />
        }
        <ng-template #expandedCard>
          @if (isCommandCenter()) {
            <span #originName hidden>, Command Center</span>
          }
          <ptah-compact-session-card
            class="min-w-0 flex-1"
            [tab]="current"
            variant="rail"
            [density]="density()"
            [railRelation]="relation()"
            [railNameId]="nameId()"
            [railTintParentId]="tintParentId()"
            [railRowFocused]="rowFocused()"
            [focused]="focused()"
            [tabStop]="tabStop()"
            [reserveActionCorner]="true"
            (expandToFull)="openSession()"
            (railState)="onRailState($event)"
            (staleAction)="onStaleAction()"
            (lanesRequested)="lanesRequested.emit(tabId())"
          />
        </ng-template>
      }
      <!-- Expanded: the full-width card's top-right corner, 6 px inside its
           frame over the title line it reserves; a sibling of the card, so it
           is never inside its select button and never clipped by it.
           Collapsed: the 24 px second cell after the 32 px select button. -->
      <div #actions data-rail-actions [class]="actionsClass()">
        <!-- A block trigger wrapper adds no inline baseline gap to the cell.
             Rename opens below the trigger: Floating UI's shift moves a
             bottom placement along x, so a narrow rail beside the Workspaces
             panel keeps the panel inside the viewport (a right/left placement
             only shifts vertically and clipped at 400 px). -->
        <ptah-native-popover
          #renamePopover
          class="[&>.popover-trigger]:block"
          [isOpen]="renameOpen()"
          placement="bottom-end"
          [hasBackdrop]="true"
          backdropClass="transparent"
          (opened)="onRenameOpened()"
          (closed)="cancelRename()"
        >
          <div trigger>
            <ptah-native-popover
              class="[&>.popover-trigger]:block"
              [isOpen]="menuOpen()"
              [placement]="
                breakpoints?.isBelowExpanded() ? 'bottom-end' : 'right-start'
              "
              [hasBackdrop]="true"
              backdropClass="transparent"
              [capToViewport]="false"
              (opened)="onMenuOpened()"
              (closed)="closeMenu()"
            >
              <button
                #trigger
                trigger
                type="button"
                class="rail-actions-trigger flex w-6 compact:w-11 items-center justify-center rounded-md text-base-content-muted hover:bg-base-content/10 hover:text-base-content"
                [class.h-6]="!collapsed()"
                [class.compact:h-11]="!collapsed()"
                [class.h-14]="collapsed()"
                aria-label="Session actions"
                title="Session actions"
                aria-haspopup="menu"
                [attr.aria-expanded]="menuOpen()"
                [tabIndex]="tabStop() ? 0 : -1"
                (pointerdown)="onTriggerPointerDown()"
                (click)="toggleMenu($event)"
              >
                <span aria-hidden="true">⋮</span>
              </button>
              <div
                #menu
                content
                role="menu"
                aria-label="Session actions"
                class="flex w-60 flex-col gap-0.5"
                (keydown)="onMenuKeydown($event)"
              >
                @if (!breakpoints?.isBelowExpanded()) {
                  <button
                    type="button"
                    role="menuitem"
                    data-action="open-beside"
                    class="btn btn-ghost btn-sm h-auto min-h-8 compact:min-h-11 flex-col items-start justify-center py-1 text-left font-normal"
                    [class.opacity-60]="!!splitDisabledReason()"
                    [attr.aria-disabled]="splitDisabledReason() ? 'true' : null"
                    [attr.aria-describedby]="
                      splitDisabledReason() ? reasonId() : null
                    "
                    [attr.title]="splitDisabledReason()"
                    (click)="openBeside()"
                  >
                    <span>Open beside</span>
                    @if (splitDisabledReason(); as reason) {
                      <span
                        aria-hidden="true"
                        class="max-w-full truncate text-xs text-base-content-muted"
                        [id]="reasonId()"
                        [title]="reason"
                        >{{ reason }}</span
                      >
                    }
                  </button>
                }
                <button
                  type="button"
                  role="menuitem"
                  data-action="rename"
                  class="btn btn-ghost btn-sm h-auto min-h-8 compact:min-h-11 flex-col items-start justify-center py-1 text-left font-normal"
                  aria-haspopup="dialog"
                  [attr.aria-disabled]="renameBlockedReason() ? 'true' : null"
                  [attr.aria-describedby]="
                    renameBlockedReason()
                      ? 'rail-rename-reason-' + tabId()
                      : null
                  "
                  (click)="startRename()"
                >
                  <span [class.opacity-60]="!!renameBlockedReason()"
                    >Rename</span
                  >
                  @if (renameBlockedReason(); as reason) {
                    <span
                      [id]="'rail-rename-reason-' + tabId()"
                      aria-hidden="true"
                      class="text-xs text-base-content-muted"
                      >{{ reason }}</span
                    >
                  }
                </button>
                @if (organizer.available()) {
                  <button
                    type="button"
                    role="menuitem"
                    data-action="organize"
                    aria-haspopup="dialog"
                    class="btn btn-ghost btn-sm h-auto min-h-8 compact:min-h-11 flex-col items-start justify-center py-1 text-left font-normal"
                    [attr.aria-disabled]="sessionId() ? null : 'true'"
                    [attr.aria-describedby]="
                      sessionId() ? null : 'rail-organize-reason-' + tabId()
                    "
                    (click)="startOrganize()"
                  >
                    <span>Organize</span>
                    @if (!sessionId()) {
                      <span
                        [id]="'rail-organize-reason-' + tabId()"
                        aria-hidden="true"
                        class="text-xs text-base-content-muted"
                        >{{ draftReason }}</span
                      >
                    }
                  </button>
                }
                @if (reorderable()) {
                  <div
                    role="separator"
                    class="my-1 border-t border-base-content/10"
                  ></div>
                  <button
                    type="button"
                    role="menuitem"
                    data-action="move-up"
                    ptahButton
                    variant="ghost"
                    size="sm"
                    density="compact"
                    align="start"
                    class="font-normal"
                    [class.opacity-60]="!canMoveUp()"
                    [attr.aria-disabled]="canMoveUp() ? null : 'true'"
                    [attr.aria-label]="
                      canMoveUp() ? 'Move up' : moveUpBoundary()
                    "
                    [attr.title]="canMoveUp() ? null : moveUpBoundary()"
                    (click)="moveUp()"
                  >
                    Move up
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-action="move-down"
                    ptahButton
                    variant="ghost"
                    size="sm"
                    density="compact"
                    align="start"
                    class="font-normal"
                    [class.opacity-60]="!canMoveDown()"
                    [attr.aria-disabled]="canMoveDown() ? null : 'true'"
                    [attr.aria-label]="
                      canMoveDown() ? 'Move down' : moveDownBoundary()
                    "
                    [attr.title]="canMoveDown() ? null : moveDownBoundary()"
                    (click)="moveDown()"
                  >
                    Move down
                  </button>
                }
                <div
                  role="separator"
                  class="my-1 border-t border-base-content/10"
                ></div>
                <button
                  type="button"
                  role="menuitem"
                  data-action="toggle-view"
                  ptahButton
                  variant="ghost"
                  size="sm"
                  density="compact"
                  align="start"
                  class="font-normal"
                  (click)="toggleView()"
                >
                  {{
                    tab()?.viewMode === 'compact'
                      ? 'Switch to full view'
                      : 'Switch to compact view'
                  }}
                </button>
                <!-- Projected content exists while closed: build Hand off only in an open menu. -->
                @if (menuOpen()) {
                  <ptah-send-to-messaging [tabId]="tabId()" />
                }
                @if (running()) {
                  <button
                    type="button"
                    role="menuitem"
                    data-action="stop"
                    ptahButton
                    variant="ghost"
                    size="sm"
                    density="compact"
                    align="start"
                    class="font-normal"
                    (click)="stop()"
                  >
                    Stop session
                  </button>
                }
                <div
                  role="separator"
                  class="my-1 border-t border-base-content/10"
                ></div>
                @if (clearFinishedCount() >= 1) {
                  <button
                    type="button"
                    role="menuitem"
                    data-action="clear-finished"
                    aria-haspopup="dialog"
                    ptahButton
                    variant="ghost"
                    size="sm"
                    density="compact"
                    align="start"
                    class="font-normal"
                    [attr.title]="clearFinishedTitle()"
                    (click)="requestClearFinished()"
                  >
                    Clear finished ({{ clearFinishedCount() }})
                  </button>
                }
                <button
                  type="button"
                  role="menuitem"
                  data-action="close-session"
                  ptahButton
                  variant="ghost"
                  size="sm"
                  density="compact"
                  align="start"
                  class="font-normal"
                  (click)="closeSession($event)"
                >
                  Close session
                </button>
              </div>
            </ptah-native-popover>
          </div>
          <div
            content
            class="w-72 max-w-[calc(100vw-1rem)] p-4"
            role="dialog"
            aria-label="Rename session"
          >
            <h3 class="mb-3 text-sm font-semibold text-base-content-muted">
              Rename session
            </h3>
            <input
              #renameInput
              type="text"
              ptahInput
              size="sm"
              class="mb-3 w-full"
              aria-label="Session name"
              [attr.aria-describedby]="
                renameError() ? 'rail-rename-error-' + tabId() : null
              "
              [maxLength]="nameMaxLength"
              [value]="renameDraft()"
              [readOnly]="renaming()"
              (input)="onRenameInput(renameInput.value)"
              (compositionstart)="onRenameComposition(true)"
              (compositionend)="onRenameComposition(false)"
              (keydown.enter)="onRenameEnter($event)"
            />
            @if (renameError(); as error) {
              <p
                class="mb-3 text-xs text-error"
                [id]="'rail-rename-error-' + tabId()"
              >
                {{ error }}
              </p>
            }
            <!-- Equal grid columns: ghost and primary borders differ per theme, so flex-1 skewed them. -->
            <div class="grid grid-cols-2 gap-2">
              <button
                ptahButton
                variant="ghost"
                size="sm"
                type="button"
                class="w-full"
                (click)="cancelRename()"
              >
                Cancel
              </button>
              <button
                ptahButton
                variant="primary"
                size="sm"
                type="button"
                class="w-full"
                [disabled]="renaming()"
                (click)="saveRename()"
              >
                Save
              </button>
            </div>
          </div>
        </ptah-native-popover>
      </div>
    }
    <span class="sr-only" aria-live="polite">{{ announcement() }}</span>
  `,
})
export class CanvasRailCardComponent implements SessionCardActions {
  private readonly tabs = inject(TabManagerService);
  private readonly canvasStore = inject(CanvasStore);
  private readonly detail = inject(CanvasDetailService);
  readonly organizer = inject(SessionOrganizerService);
  private readonly rowActions = inject(SessionRowActionsService);
  private readonly renameSessions = inject(CanvasRailRenameSessions);
  private readonly chatStore = inject(ChatStore);
  private readonly logger = inject(LoggingService);
  protected readonly breakpoints = inject(LayoutBreakpointService, {
    optional: true,
  });
  private readonly injector = inject(Injector);
  private readonly appInjector = inject(EnvironmentInjector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly renameKeydown = (event: KeyboardEvent) =>
    this.onRenameKeydown(event);
  private readonly actions = viewChild<ElementRef<HTMLElement>>('actions');
  private readonly menu = viewChild<ElementRef<HTMLElement>>('menu');
  private readonly renamePopover = viewChild('renamePopover', {
    read: NativePopoverComponent,
  });
  private readonly trigger =
    viewChild<ElementRef<HTMLButtonElement>>('trigger');
  private readonly renameInput =
    viewChild<ElementRef<HTMLInputElement>>('renameInput');
  readonly tabId = input.required<string>();
  private readonly voiceOwner = inject(VoiceOwnerService);
  protected readonly voice = computed(() =>
    this.voiceOwner.sessionVoice(this.tabId()),
  );
  protected readonly voiceName = computed(() => {
    const voice = this.voice();
    return voice ? `, ${sessionVoiceLabel(voice)}` : '';
  });
  readonly attentionItems = input<readonly AttentionItem[]>([]);
  readonly submittingKeys = input<ReadonlySet<string>>(new Set());
  readonly blockedKeys = input<ReadonlySet<string>>(new Set());
  readonly isPrimaryAttentionAction = isPrimaryAttentionAction;
  readonly needIcon = CircleAlert;
  readonly attentionAction = output<{
    item: AttentionItem;
    actionId: string;
    reason?: string;
  }>();
  private readonly permissionActions = viewChild(
    AttentionPermissionActionsComponent,
  );
  /** A permission shows its redacted input, so Always allow is never chosen without seeing the operation. */
  readonly attentionText = computed(() => {
    const item = this.attentionItems()[0];
    return item
      ? item.permissionPreview || item.detail || item.context || item.title
      : '';
  });
  readonly otherRequests = output<void>();
  readonly firstDisabledReason = computed(
    () =>
      this.attentionItems()[0]?.actions.find((action) => action.disabledReason)
        ?.disabledReason,
  );
  readonly density = input<CompactRailDensity>('comfortable');
  readonly focused = input(false);
  readonly tabStop = input(false);
  readonly relation = input<CompactRailRelation | null>(null);
  readonly nameId = input<string | null>(null);
  readonly tintParentId = input<string | null | undefined>(undefined);
  readonly rowFocused = input<boolean | undefined>(undefined);
  readonly compactRailStateLabel = compactRailStateLabel;
  readonly collapsed = input(false);
  readonly index = input(1);
  readonly holdText = input(false);
  readonly state = input<CompactRailState>('idle');
  /** False while the rail sorts by recent activity: a manual move would not show. */
  readonly reorderable = input(true);
  readonly canMoveUp = input(false);
  readonly canMoveDown = input(false);
  readonly moveScope = input<'group' | 'parent'>('group');
  readonly moveUpBoundary = computed(() =>
    this.moveScope() === 'group'
      ? 'Move up — first in group'
      : 'Move up — first under parent',
  );
  readonly moveDownBoundary = computed(() =>
    this.moveScope() === 'group'
      ? 'Move down — last in group'
      : 'Move down — last under parent',
  );
  readonly clearFinishedCount = input(0);
  readonly clearFinishedTitle = computed(() => {
    const count = this.clearFinishedCount();
    return `Close the ${count} finished child ${count === 1 ? 'session' : 'sessions'} of this session`;
  });
  readonly clearFinishedRequested = output<string>();
  /** Why Open beside is unavailable for this card; null when it is available. */
  readonly splitDisabledReason = input<string | null>(null);
  readonly focusRequested = output<string>();
  readonly railState = output<CompactRailState>();
  readonly staleAction = output<string>();
  readonly lanesRequested = output<string>();
  readonly openBesideRequested = output<string>();
  readonly moveUpRequested = output<string>();
  readonly moveDownRequested = output<string>();
  /** Close session for this card's tab; the board owns the close path. */
  readonly closeRequested = output<string>();
  readonly announcement = signal('');
  private announcementTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly originName =
    viewChild<ElementRef<HTMLElement>>('originName');
  constructor() {
    // Self-reference keeps the compact card's live aria-label as the first
    // part of the name, including later state, branch and focus changes.
    afterRenderEffect((onCleanup) => {
      const suffix = this.originName()?.nativeElement;
      if (!suffix) return;
      const button =
        this.host.nativeElement.querySelector<HTMLElement>('.rc-select');
      if (!button) return;
      button.id ||= 'rail-select-' + crypto.randomUUID();
      suffix.id = button.id + '-origin';
      button.setAttribute('aria-labelledby', button.id + ' ' + suffix.id);
      onCleanup(() => button.removeAttribute('aria-labelledby'));
    });
    let previous: RailRenameEntry | null = null;
    effect(() => {
      const entry = this.renameEntry();
      const before = previous;
      previous = entry;
      untracked(() => {
        if (!entry && before) {
          this.host.nativeElement.ownerDocument.removeEventListener(
            'keydown',
            this.renameKeydown,
          );
          queueMicrotask(() => this.focusActionTrigger());
        }
        if (entry?.error && entry.token !== before?.token) {
          this.announce(entry.error);
          this.renameInput()?.nativeElement.focus();
        }
      });
    });
    this.destroyRef.onDestroy(() => {
      clearTimeout(this.announcementTimer);
      this.host.nativeElement.ownerDocument.removeEventListener(
        'keydown',
        this.renameKeydown,
      );
    });
  }
  readonly menuOpen = signal(false);
  /** The element focused before a pointer opened the menu; null for a keyboard open. */
  private focusBeforeMenu: Element | null = null;
  private readonly renameForTab = computed(() =>
    this.renameSessions.entry(this.tabId()),
  );
  private readonly renameEntry = computed(() => this.renameForTab()());
  private freshRenameToken: number | undefined;
  readonly renameOpen = computed(() => this.renameEntry() !== null);
  readonly renameDraft = computed(() => this.renameEntry()?.draft ?? '');
  readonly renameError = computed(() => this.renameEntry()?.error ?? '');
  readonly renaming = computed(() => this.renameEntry()?.renaming ?? false);
  readonly nameMaxLength = SESSION_NAME_MAX_LENGTH;
  readonly draftReason = 'Send a first message to save this session.';
  readonly cardHeight = computed(
    () => COMPACT_RAIL_CARD_HEIGHT[this.density()],
  );
  readonly attentionExtra = computed(() => {
    const items = this.attentionItems();
    if (this.collapsed() || items.length === 0) return 0;
    const permission = this.permissionActions();
    // The More menu and the denial form open inside the card, so its reserved height grows with them.
    // The menu can wrap to two rows; the form adds a line when the reason is missing.
    const open =
      (permission?.menuOpen() ? 64 : 0) +
      (permission?.expanded() ? 112 + (permission.reasonError() ? 24 : 0) : 0);
    return (items[0].actions.length > 2 || items.length > 1 ? 136 : 88) + open;
  });
  readonly tab = computed(
    () => this.tabs.findTabByIdAcrossWorkspaces(this.tabId())?.tab ?? null,
  );
  readonly sessionId = computed(() => this.tab()?.claudeSessionId ?? null);
  protected readonly renameBlockedReason = computed(() => {
    if (this.tab()?.bot) return BOT_RENAME_REASON;
    return this.sessionId() ? null : this.draftReason;
  });
  protected readonly isCommandCenter = computed(() => {
    const tab = this.tab();
    if (!tab || tab.agentOrigin) return false;

    const sessionId = this.sessionId();
    const organization =
      sessionId && this.chatStore.organizationAvailable?.()
        ? this.injector
            .get(SessionOrganizationCache)
            .organizationFor(sessionId)()
        : null;
    if (organization?.parentSessionId || organization?.startedBy === 'agent')
      return false;

    // The default chat origin may be cached before the root stamp succeeds.
    return (
      organization?.origin === 'command-center' ||
      validCommandCenterOrigin(tab.commandCenterOrigin)
    );
  });
  /** This card's session is running: the menu offers Stop session. */
  readonly running = computed(() =>
    this.canvasStore.isSessionRunning(this.tabId()),
  );
  /**
   * The expanded actions cell is absolute with a z-index, so it is a stacking
   * context that traps its popovers' z-50 (and their backdrop). While the
   * menu or Rename panel is open it rises to z-50, so the panel paints above
   * later page content (the chat welcome emblem, later rail cards); closed it
   * stays at z-10 over its own card only.
   */
  readonly actionsClass = computed(() => {
    if (this.collapsed())
      return 'flex w-6 shrink-0 items-center justify-center';
    const top = this.tab()?.workflow ? 'top-[26px]' : 'top-1.5';
    const layer = this.menuOpen() || this.renameOpen() ? 'z-50' : 'z-10';
    return `absolute right-1.5 ${top} ${layer} flex`;
  });
  readonly reasonId = computed(() => `rail-split-reason-${this.tabId()}`);

  openLane(key: string): void {
    this.detail.open(this.tabId(), key);
  }
  openSession(): void {
    this.canvasStore.focusTile(this.tabId());
    this.focusRequested.emit(this.tabId());
  }
  onRailState(state: CompactRailState): void {
    this.railState.emit(state);
  }
  onStaleAction(): void {
    this.announce('This request has changed. Open the current request.');
    this.staleAction.emit(this.tabId());
  }
  private announce(message: string): void {
    clearTimeout(this.announcementTimer);
    this.announcement.set('');
    this.announcementTimer = setTimeout(() => {
      this.announcement.set(message);
      this.announcementTimer = undefined;
    });
  }
  onClick(event: MouseEvent): void {
    // The trigger and menu items are buttons (the interactive-target rule);
    // the corner cell, menu panel and backdrop are action surface, never a select.
    const target = event.target;
    if (
      target instanceof Node &&
      this.actions()?.nativeElement.contains(target)
    )
      return;
    if (!isIgnoredCardClick(event, this.host.nativeElement)) this.openSession();
  }
  openBeside(): void {
    if (this.splitDisabledReason()) return;
    this.closeMenu();
    this.openBesideRequested.emit(this.tabId());
  }
  toggleView(): void {
    this.closeMenu();
    this.tabs.toggleTabViewMode(this.tabId());
  }
  /** Stop acts on the active chat tab, so this card's tile is focused first. */
  async stop(): Promise<void> {
    this.closeMenu();
    if (this.tabs.activeTabId() !== this.tabId())
      this.canvasStore.focusTile(this.tabId());
    try {
      await this.chatStore.abortWithConfirmation();
    } catch (error) {
      this.logger.error('CanvasRailCard', 'Could not stop session', error);
      this.announce('Could not stop this session.');
    }
  }
  /**
   * A keyboard close leaves focus on this card's trigger, so the board moves it
   * to a neighbour card. A pointer close (`detail > 0`) puts focus back where
   * it was before the menu opened (e.g. the composer) when that is outside this
   * card: after the render in which the popover returns focus to its trigger,
   * on the app injector so the hook outlives this removed card.
   */
  closeSession(event?: MouseEvent): void {
    const before = event?.detail ? this.focusBeforeMenu : null;
    this.closeMenu();
    if (
      before instanceof HTMLElement &&
      before !== before.ownerDocument.body &&
      !this.host.nativeElement.contains(before)
    )
      afterNextRender(
        () => {
          if (before.isConnected) before.focus();
        },
        { injector: this.appInjector },
      );
    this.closeRequested.emit(this.tabId());
  }
  requestClearFinished(): void {
    this.closeMenu();
    this.clearFinishedRequested.emit(this.tabId());
  }
  /** A press on the trigger runs before it takes focus: remember the focused element. */
  onTriggerPointerDown(): void {
    this.focusBeforeMenu = this.host.nativeElement.ownerDocument.activeElement;
  }
  toggleMenu(event: MouseEvent): void {
    if (!event.detail) this.focusBeforeMenu = null;
    this.menuOpen.set(!this.menuOpen());
  }
  moveUp(): void {
    if (!this.reorderable() || !this.canMoveUp()) return;
    this.closeMenu();
    this.moveUpRequested.emit(this.tabId());
  }
  moveDown(): void {
    if (!this.reorderable() || !this.canMoveDown()) return;
    this.closeMenu();
    this.moveDownRequested.emit(this.tabId());
  }
  startRename(): void {
    if (this.renameBlockedReason()) return;
    clearTimeout(this.announcementTimer);
    this.announcement.set('');
    this.closeMenu();
    this.freshRenameToken = this.renameSessions.open(
      this.tabId(),
      this.tab()?.title ?? '',
    );
  }
  onRenameOpened(): void {
    const entry = this.renameEntry();
    if (!entry) return;
    this.renamePopover()?.panel()?.nativeElement.classList.add('p-0');
    this.host.nativeElement.ownerDocument.addEventListener(
      'keydown',
      this.renameKeydown,
    );
    const input = this.renameInput()?.nativeElement;
    if (input) {
      input.focus();
      if (entry.token === this.freshRenameToken) input.select();
      else input.setSelectionRange(input.value.length, input.value.length);
    }
    this.freshRenameToken = undefined;
  }
  cancelRename(): void {
    const entry = this.renameEntry();
    if (entry) this.renameSessions.close(entry.tabId, entry.token);
  }
  onRenameInput(value: string): void {
    const entry = this.renameEntry();
    if (entry) this.renameSessions.setDraft(entry.tabId, entry.token, value);
  }
  onRenameComposition(composing: boolean): void {
    const entry = this.renameEntry();
    if (entry)
      this.renameSessions.setComposing(entry.tabId, entry.token, composing);
  }
  onRenameEnter(event: Event): void {
    if (
      event instanceof KeyboardEvent &&
      (event.isComposing || event.keyCode === 229)
    )
      return;
    this.saveRename();
  }
  onRenameKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Tab') return;
    const document = this.host.nativeElement.ownerDocument;
    const panel =
      this.renameInput()?.nativeElement.closest<HTMLElement>('[role="dialog"]');
    if (!this.renameOpen() || !panel?.isConnected) return;
    const controls = [
      ...panel.querySelectorAll<HTMLElement>('input, button:not(:disabled)'),
    ];
    const first = controls[0];
    const last = controls.at(-1);
    if (!panel.contains(document.activeElement)) {
      (event.shiftKey ? last : first)?.focus();
      event.preventDefault();
    } else if (event.shiftKey && document.activeElement === first) {
      last?.focus();
      event.preventDefault();
    } else if (!event.shiftKey && document.activeElement === last) {
      first?.focus();
      event.preventDefault();
    }
  }
  saveRename(): void {
    const entry = this.renameEntry();
    const id = this.sessionId();
    const current = this.tab();
    if (!entry || !id || !current) return;
    const { title } = current;
    const rowActions = this.rowActions;
    this.renameSessions.submit(entry.tabId, entry.token, (name) =>
      rowActions.rename(id, title, name),
    );
  }
  async startOrganize(): Promise<void> {
    const id = this.sessionId();
    const current = this.tab();
    if (!id || !current || !this.organizer.available()) return;
    clearTimeout(this.announcementTimer);
    this.announcement.set('');
    this.closeMenu();
    const restore = () => queueMicrotask(() => this.focusActionTrigger());
    if (this.organizer.rowFor(id)) {
      this.organizer.open(id, restore);
      return;
    }
    const result = await this.organizer.openForSession(
      id,
      current.title,
      restore,
    );
    if (result === 'failed')
      this.announce("Could not load this session's organization.");
  }
  private focusActionTrigger(): void {
    const trigger = this.trigger()?.nativeElement;
    if (trigger?.isConnected) trigger.focus();
    else
      this.host.nativeElement
        .closest<HTMLElement>('[role="treeitem"]')
        ?.focus();
  }
  /** Escape, a backdrop click or a chosen item: close and return to the trigger. */
  closeMenu(): void {
    this.menuOpen.set(false);
    const trigger = this.trigger()?.nativeElement;
    if (trigger?.isConnected) trigger.focus();
  }
  /** A late `opened` after the menu already closed must not pull focus back in. */
  onMenuOpened(): void {
    if (this.menuOpen()) this.focusMenuItem(0);
  }
  focusMenuItem(index: number): void {
    focusMenuItem(this.menuItems(), index);
  }
  onMenuKeydown(event: KeyboardEvent): void {
    // The Hand off picker nests inside the menu: its listbox roves its own options.
    if (
      event.target instanceof Element &&
      event.target.closest('[role="listbox"]')
    )
      return;
    handleMenuKeydown(event, this.menuItems());
  }
  private menuItems(): HTMLElement[] {
    return [
      ...(this.menu()?.nativeElement.querySelectorAll<HTMLElement>(
        '[role="menuitem"]',
      ) ?? []),
    ];
  }
}
