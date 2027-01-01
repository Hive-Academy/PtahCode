/**
 * Electron Shell Component
 *
 * Top-level layout for the Electron desktop application.
 * Shows a loading state until the first workspace sync settles, then the
 * welcome page or a configuration surface before a workspace opens.
 * With a workspace, the main app uses the 3-panel layout.
 * Machines (remote workers, TASK_2026_858) needs no local folder: its tab
 * stays in the navbar without one, and the welcome yields to it.
 *
 * 3-panel layout:
 *   - Global navbar: Logo, tabs (Chat, Voice, Tasks, Reviews, Apps,
 *     Machines, Analytics), Thoth/Marketplace/Setup/Settings icon buttons,
 *     theme toggle, notifications
 *   - Workspace sidebar (left) — folder list
 *   - Chat panel (center) — reuses AppShellComponent entirely
 *   - Git dock (right, toggleable) — git status, source control, diff view
 *
 * Resizable dividers between panels. macOS title bar drag region on navbar.
 */

import {
  Component,
  ChangeDetectionStrategy,
  DestroyRef,
  inject,
  signal,
  computed,
  effect,
  untracked,
  Type,
  ElementRef,
  viewChild,
  afterNextRender,
  Injector,
} from '@angular/core';
import { CdkTrapFocus } from '@angular/cdk/a11y';
import { DOCUMENT, NgComponentOutlet } from '@angular/common';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import {
  LucideAngularModule,
  BarChart3,
  ArrowLeft,
  ChevronDown,
  LayoutGrid,
  ClipboardList,
  Bot,
  GitBranch,
  GitPullRequest,
  AppWindow,
  Menu,
  Mic,
  RotateCw,
  Server,
  X,
} from 'lucide-angular';
import {
  AuthStateService,
  ElectronLayoutService,
  LayoutBreakpointService,
  NavigationDrawerService,
  VSCodeService,
  AppStateManager,
  SETUP_RUN_ENTRY,
  SpaceCatalogService,
  SurfaceRouterService,
  SpaceSurfaceOutletDirective,
  NOTIFICATION_FOCUS_ROUTER,
  type SpaceNavEntry,
  type ViewType,
} from '@ptah-extension/core';
import {
  MODEL_REFRESH_CONTROL,
  TabManagerService,
} from '@ptah-extension/chat-state';
import { formatProviderDisplayName } from '../../settings/providers/provider-consumer-rows';
import { spaceTabIcon } from './space-tab-icons';
// Component-free entry: the Machines view loads through the route table's
// `loadComponent`; the shell reads only the store for the tab badge.
import { MachinesStore } from '@ptah-extension/machines-ui/services';
import { AppShellComponent } from './app-shell.component';
// Used only inside `@defer` in the template: the compiler turns this
// declaration into a dynamic import (lazy chunk). Keep it a declaration of
// its own and do not use the class anywhere else in this file.
import { ElectronWelcomeComponent } from './electron-welcome.component';
import { WorkspaceLoadingStateComponent } from './workspace-loading-state.component';
import { GlobalConfigActionsComponent } from '../molecules/global-config-actions.component';
import { WorkspaceSidebarComponent } from '../organisms/workspace-sidebar.component';
import {
  SidebarTabComponent,
  ElectronResizeHandleComponent,
  ThemeToggleComponent,
} from '@ptah-extension/chat-ui';
import {
  NotificationAnnouncerComponent,
  NotificationCenterComponent,
  NotificationSnackbarComponent,
  NotificationSoundService,
} from '@ptah-extension/notification-center';
import { ChatFailedTurnAttentionService } from '../../services/chat-failed-turn-attention.service';
import { RemoteAccessToastComponent } from '../../settings/advanced/remote-access/remote-access-toast.component';
import { NotificationFocusCoordinator } from '../../services/notification-focus-coordinator.service';
import { ClosedTabSessionEnderService } from '../../services/closed-tab-session-ender.service';
import { CommandCenterVoiceIndicatorComponent } from './command-center-voice-indicator.component';
import {
  CompactGitBridge,
  type CompactGitOpenOptions,
} from '../../services/change-set/change-set-actions.service';
import { GitWindowSync } from '../../services/git-window/git-window-sync.service';
import { CompactTopBarComponent } from './shell/compact-top-bar.component';
import { MediumGitDrawerComponent } from './shell/medium-git-drawer.component';
import { NavigationDrawerComponent } from './shell/navigation-drawer.component';

import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';

function extractActiveSpaceId(url: string): string | null {
  const match = /^\/spaces\/([^/?#]+)/.exec(url);
  if (!match) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    // degradation-audit: optional-capability - malformed URI segment falls back to raw segment.
    return match[1];
  }
}

@Component({
  selector: 'ptah-electron-shell',
  standalone: true,
  imports: [
    AppShellComponent,
    CdkTrapFocus,
    CommandCenterVoiceIndicatorComponent,
    CompactTopBarComponent,
    ElectronWelcomeComponent,
    MediumGitDrawerComponent,
    NavigationDrawerComponent,
    WorkspaceLoadingStateComponent,
    WorkspaceSidebarComponent,
    SidebarTabComponent,
    ElectronResizeHandleComponent,
    NgComponentOutlet,
    RouterOutlet,
    SpaceSurfaceOutletDirective,
    GlobalConfigActionsComponent,
    ThemeToggleComponent,
    LucideAngularModule,
    NotificationCenterComponent,
    NotificationSnackbarComponent,
    NotificationAnnouncerComponent,
    RemoteAccessToastComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahBadgeDirective,
  ],
  providers: [
    {
      provide: NOTIFICATION_FOCUS_ROUTER,
      useExisting: NotificationFocusCoordinator,
    },
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    '(document:keydown.escape)': 'onDocumentEscape($event)',
    '(document:click)': 'onDocumentClick()',
  },
  styles: `
    :host {
      display: block;
      height: 100%;
      width: 100%;
    }

    .electron-shell-body[hidden] {
      display: none;
    }

    :host-context([data-glass='on']) > .bg-surface-0 {
      background-color: transparent;
    }

    :host-context([data-glass='on']) .electron-shell-root {
      padding: 8px;
      gap: 8px;
    }

    :host-context([data-glass='on']) .electron-shell-body {
      gap: 0;
    }

    /* Glass panes take their depth from an outer shadow. overflow: hidden
       would cut it at the body's top and bottom edges; clip with an 8px
       margin lets it reach into the root's 8px padding and still never
       scrolls or overflows the window. Glass on only (any theme). */
    :host-context([data-theme][data-glass='on']) .electron-shell-body {
      overflow: clip;
      overflow-clip-margin: 8px;
    }

    :host-context([data-glass='on'])
      .electron-shell-body
      > :not(ptah-electron-resize-handle):not(:last-child) {
      margin-inline-end: 8px;
    }

    :host-context([data-glass='on'])
      .electron-shell-body
      > [data-test='configuration-surface-host']:has(
        + ptah-electron-resize-handle
      ) {
      margin-inline-end: 0;
    }

    :host-context([data-glass='on'])
      .electron-shell-body
      > ptah-electron-resize-handle {
      margin-inline: 1px;
    }

    /* Glass frame yield: the 8px root padding is chrome around every pane
       (the resize handle's 6px + 1px margins already keep the chat↔dock
       gutter at 8px). The chat column's 400px floor drops by that 16px so
       the hidden-sidebar 1200px row still fits a 700px dock without flex
       taking those pixels out of the dock (git-rail-collapse e2e, 699–701).
       The dock keeps flex-shrink so a row that still does not fit — sidebar
       open — gives the leftover to the dock (down to its 300px min) instead
       of clipping the trailing Git tab. */
    @media (min-width: 1024px) {
      :host-context([data-glass='on'])
        .electron-shell-body
        > [data-test='configuration-surface-host'] {
        min-width: 384px;
      }
    }

    :host-context([data-glass='on'])
      .electron-shell-body
      > ptah-workspace-sidebar,
    :host-context([data-glass='on']) .electron-shell-body > ptah-sidebar-tab,
    :host-context([data-glass='on'])
      .electron-shell-body
      > [data-test='configuration-surface-host'],
    :host-context([data-glass='on']) .electron-shell-body > .electron-git-dock {
      border-radius: var(--glass-radius);
      overflow: hidden;
    }

    .titlebar-drag {
      -webkit-app-region: drag;
    }

    .no-drag {
      -webkit-app-region: no-drag;
    }
    .electron-tabs {
      scrollbar-width: none;
    }
    .electron-tabs::-webkit-scrollbar {
      display: none;
    }
    .electron-tabs .tab-label {
      white-space: nowrap;
    }
    @media (max-width: 1023px) {
      .electron-tabs .tab-label {
        display: none;
      }
      .electron-tabs .tab {
        min-width: 2.5rem;
        padding-inline: 0.65rem;
      }
    }
  `,
  template: `
    <div class="electron-shell-root flex flex-col h-full w-full bg-surface-0">
      @if (breakpoints.isCompact()) {
        <ptah-compact-top-bar
          [class.z-30]="notificationPanelOpen()"
          [attr.inert]="compactGitOpen() ? '' : null"
          [title]="compactTitle()"
          [subtitle]="compactSubtitle()"
          [subtitleShort]="compactSubtitleShort()"
          [showBack]="showNoFolderBack()"
          [titleOpensDrawer]="compactTitleOpensDrawer()"
          [showGit]="layout.hasWorkspaceFolders()"
          [setupAttentionCount]="setupAttentionCount()"
          [setupRunningCount]="setupRunningCount()"
          [setupLabel]="setupTabLabel()"
          (backClicked)="backToWelcome()"
          (setupOpen)="openSetupHub()"
          (gitClicked)="openCompactGit()"
          (notificationPanelOpenChange)="
            onCompactNotificationPanelChange($event)
          "
        />
      } @else {
        <!-- Global Navbar (spans full width, draggable on macOS).
             One surface-1 plane and a single bottom edge. The canvas behind
             the panels is the surface-0 root above. -->
        <div
          class="flex items-center h-10 medium:h-12 px-3 bg-surface-1 border-b border-surface-border gap-2 flex-shrink-0"
          [class.z-30]="notificationPanelOpen()"
          data-glass-surface="bar"
          [class.titlebar-drag]="isMac"
        >
          @if (breakpoints.isMedium()) {
            <button
              #mediumMenuOpener
              type="button"
              ptahIconButton
              size="lg"
              label="Open navigation"
              class="min-w-[44px] min-h-[44px] shrink-0 no-drag"
              data-testid="medium-nav-menu-button"
              [attr.aria-expanded]="navDrawer.isOpen()"
              [attr.aria-controls]="navDrawer.isOpen() ? drawerPanelId : null"
              (click)="openMediumNavigation(mediumMenuOpener)"
            >
              <lucide-angular
                [img]="MenuIcon"
                class="w-4 h-4"
                aria-hidden="true"
              />
            </button>
          }
          <!-- Logo + App name -->
          <div class="flex items-center gap-2 no-drag">
            <img
              [src]="ptahIconUri"
              alt="PtahCode"
              class="w-5 h-5 flex-shrink-0"
              width="20"
              height="20"
            />
            <span
              class="hidden expanded:inline text-sm font-semibold text-base-content-muted select-none"
              >PtahCode</span
            >
          </div>

          <!-- Spacer (left) -->
          <div class="flex-1"></div>

          <ptah-command-center-voice-indicator />

          <!-- Navbar tabs (DaisyUI tabs-lifted, fixed navigation).
             Without a local folder the strip shrinks to Bots and Machines
             (design-spec D12): remote machines need no local folder. -->
          @if (layout.hasWorkspaceFolders() || layout.workspaceResolved()) {
            <div
              #electronTabs
              role="tablist"
              class="tabs tabs-lifted electron-tabs no-drag min-w-0 overflow-x-auto"
            >
              @if (layout.hasWorkspaceFolders()) {
                <button
                  role="tab"
                  class="tab gap-1.5 no-drag whitespace-nowrap"
                  [class.tab-active]="appState.currentView() === 'chat'"
                  [attr.aria-selected]="appState.currentView() === 'chat'"
                  title="Chat"
                  aria-label="Chat"
                  (click)="onCanvasTab()"
                >
                  <lucide-angular [img]="LayoutGridIcon" class="w-3.5 h-3.5" />
                  <span class="tab-label whitespace-nowrap">Chat</span>
                </button>
                <button
                  role="tab"
                  class="tab gap-1.5 no-drag whitespace-nowrap"
                  [class.tab-active]="
                    appState.currentView() === 'command-center'
                  "
                  [attr.aria-selected]="
                    appState.currentView() === 'command-center'
                  "
                  title="Voice"
                  aria-label="Voice"
                  (click)="openCommandCenter()"
                >
                  <lucide-angular [img]="MicIcon" class="w-3.5 h-3.5" />
                  <span class="tab-label whitespace-nowrap">Voice</span>
                </button>
                <button
                  role="tab"
                  class="tab gap-1.5 no-drag whitespace-nowrap"
                  [class.tab-active]="appState.currentView() === 'tasks'"
                  [attr.aria-selected]="appState.currentView() === 'tasks'"
                  title="Tasks"
                  aria-label="Tasks"
                  (click)="openTasks()"
                >
                  <lucide-angular
                    [img]="ClipboardListIcon"
                    class="w-3.5 h-3.5"
                  />
                  <span class="tab-label whitespace-nowrap">Tasks</span>
                </button>
                <button
                  role="tab"
                  class="tab gap-1.5 no-drag whitespace-nowrap"
                  [class.tab-active]="appState.currentView() === 'review-runs'"
                  [attr.aria-selected]="
                    appState.currentView() === 'review-runs'
                  "
                  title="Reviews"
                  aria-label="Reviews"
                  (click)="openReviews()"
                >
                  <lucide-angular
                    [img]="GitPullRequestIcon"
                    class="w-3.5 h-3.5"
                  />
                  <span class="tab-label whitespace-nowrap">Reviews</span>
                </button>
                <button
                  role="tab"
                  class="tab gap-1.5 no-drag whitespace-nowrap"
                  [class.tab-active]="appState.currentView() === 'apps'"
                  [attr.aria-selected]="appState.currentView() === 'apps'"
                  title="Apps"
                  aria-label="Apps"
                  (click)="openApps()"
                >
                  <lucide-angular [img]="AppWindowIcon" class="w-3.5 h-3.5" />
                  <span class="tab-label whitespace-nowrap">Apps</span>
                </button>
              }
              @if (showSpaceTabs && visibleSpaceTabs().length > 0) {
                @for (space of visibleSpaceTabs(); track space.spaceId) {
                  <button
                    role="tab"
                    class="tab gap-1.5 no-drag whitespace-nowrap"
                    data-testid="space-nav-tab"
                    [attr.data-space-id]="space.spaceId"
                    [class.tab-active]="
                      appState.currentView() === 'space' &&
                      activeSpaceId() === space.spaceId
                    "
                    [attr.aria-selected]="
                      appState.currentView() === 'space' &&
                      activeSpaceId() === space.spaceId
                    "
                    [title]="space.title"
                    [attr.aria-label]="spaceTabLabel(space)"
                    (click)="openSpace(space.spaceId)"
                  >
                    <lucide-angular
                      [img]="spaceIcon(space.iconName)"
                      class="w-3.5 h-3.5"
                    />
                    <span class="tab-label whitespace-nowrap">{{
                      space.title
                    }}</span>
                    @if (space.isDevelopment) {
                      <span
                        ptahBadge
                        tone="warn"
                        size="xs"
                        data-testid="space-tab-dev-badge"
                        >dev</span
                      >
                    }
                    @if (
                      space.state !== 'offline' &&
                      typeof space.count === 'number'
                    ) {
                      <span
                        ptahBadge
                        tone="neutral"
                        size="xs"
                        count
                        data-testid="space-tab-count"
                        aria-hidden="true"
                        >{{ space.count }}</span
                      >
                    }
                  </button>
                }
                @if (overflowSpaces().length > 0) {
                  <button
                    #spacesOverflowBtn
                    type="button"
                    class="tab gap-1 no-drag whitespace-nowrap"
                    data-testid="spaces-overflow-trigger"
                    [class.tab-active]="overflowSpaceActive()"
                    aria-haspopup="menu"
                    [attr.aria-expanded]="spacesMenuOpen()"
                    title="Spaces"
                    aria-label="Spaces"
                    (click)="toggleSpacesMenu($event, spacesOverflowBtn)"
                  >
                    <span class="tab-label whitespace-nowrap">Spaces</span>
                    <lucide-angular
                      [img]="ChevronDownIcon"
                      class="w-3.5 h-3.5"
                      aria-hidden="true"
                    />
                  </button>
                }
              }
              <button
                role="tab"
                class="tab gap-1.5 no-drag whitespace-nowrap"
                [class.tab-active]="appState.currentView() === 'bots'"
                [attr.aria-selected]="appState.currentView() === 'bots'"
                title="Bots"
                aria-label="Bots"
                (click)="appState.setCurrentView('bots')"
              >
                <lucide-angular [img]="BotIcon" class="w-3.5 h-3.5" />
                <span class="tab-label whitespace-nowrap">Bots</span>
              </button>
              <button
                role="tab"
                class="tab gap-1.5 no-drag whitespace-nowrap"
                data-testid="machines-tab"
                [class.tab-active]="appState.currentView() === 'machines'"
                [attr.aria-selected]="appState.currentView() === 'machines'"
                title="Machines"
                [attr.aria-label]="machinesTabLabel()"
                (click)="openMachines()"
              >
                <lucide-angular [img]="ServerIcon" class="w-3.5 h-3.5" />
                <span class="tab-label whitespace-nowrap">Machines</span>
                <!-- A hint, not a button (D11); the tab's label says it. -->
                @if (pendingApprovals() > 0) {
                  <span
                    ptahBadge
                    tone="warn"
                    size="xs"
                    count
                    data-testid="machines-tab-approvals"
                    aria-hidden="true"
                    >{{ pendingApprovals() }}</span
                  >
                }
              </button>
              @if (layout.hasWorkspaceFolders()) {
                <button
                  role="tab"
                  class="tab gap-1.5 no-drag whitespace-nowrap"
                  [class.tab-active]="appState.currentView() === 'analytics'"
                  [attr.aria-selected]="appState.currentView() === 'analytics'"
                  title="Analytics"
                  aria-label="Analytics"
                  (click)="openDashboard()"
                >
                  <lucide-angular [img]="BarChart3Icon" class="w-3.5 h-3.5" />
                  <span class="tab-label whitespace-nowrap">Analytics</span>
                </button>
              }
            </div>
          }

          <!-- Spacer (right) -->
          <div class="flex-1"></div>

          <!-- Global actions: configuration, theme and notifications.
             The back-office activity ticker never sits in this row: an
             arriving message would resize the cluster and shift the tab
             strip (TASK_2026_405). It lives in the canvas dock row instead,
             pinned to that row's free left edge.
             The cluster keeps a fixed minimum width and an always-present
             32px back slot, so the conditional back button (and an in-flow
             badge up to that slack) cannot move the centered tabs. The slot
             is the back button's place; it stays empty while folders — and
             therefore the tab strip — are showing. -->
          <div
            class="flex min-w-[13rem] medium:min-w-0 shrink-0 items-center justify-end gap-0.5 pr-0.5 no-drag"
            data-testid="titlebar-global-actions"
          >
            @if (!breakpoints.isMedium() || showNoFolderBack()) {
              <span
                class="inline-flex h-8 w-8 shrink-0 items-center justify-center"
                data-testid="titlebar-back-slot"
              >
                @if (showNoFolderBack()) {
                  <button
                    type="button"
                    ptahIconButton
                    label="Back to welcome"
                    data-test="config-back-to-welcome"
                    (click)="backToWelcome()"
                  >
                    <lucide-angular
                      [img]="ArrowLeftIcon"
                      class="w-4 h-4"
                      aria-hidden="true"
                    />
                  </button>
                }
              </span>
            }
            @if (
              breakpoints.isMedium() &&
              layout.hasWorkspaceFolders() &&
              !gitWindowSync.detached()
            ) {
              <button
                #mediumGitButton
                type="button"
                ptahIconButton
                size="lg"
                label="Git"
                class="min-w-[44px] min-h-[44px] shrink-0"
                data-testid="medium-git-button"
                aria-haspopup="dialog"
                [attr.aria-expanded]="mediumGitOpen()"
                (click)="openMediumGit({ opener: mediumGitButton })"
              >
                <lucide-angular
                  [img]="GitBranchIcon"
                  class="w-4 h-4"
                  aria-hidden="true"
                />
              </button>
            }
            <ptah-global-config-actions
              [delegateSetup]="true"
              [setupAttentionCount]="setupAttentionCount()"
              [setupRunningCount]="setupRunningCount()"
              [setupLabel]="setupTabLabel()"
              (setupOpen)="openSetupHub()"
            />
            <ptah-theme-toggle />
            <ptah-notification-center #notificationCenter />
          </div>
        </div>
      }
      <ptah-notification-announcer class="absolute" />
      <ptah-notification-snackbar
        [panelOpen]="notificationPanelOpen()"
        [suppressed]="
          (breakpoints.isCompact() && compactGitOpen()) ||
          (breakpoints.isMedium() && mediumGitOpen())
        "
        (openNotifications)="openNotifications()"
      />
      <!-- U5 (TASK_2026_2458 P1): desktop-only "New device paired" toast; never in a remote client. -->
      @if (showRemoteAccessToast) {
        <ptah-remote-access-toast />
      }
      @if (
        !breakpoints.isCompact() &&
        showSpaceTabs &&
        spacesMenuOpen() &&
        overflowSpaces().length > 0
      ) {
        <div
          role="menu"
          aria-label="More Spaces"
          data-testid="spaces-overflow-menu"
          class="fixed z-50 min-w-44 overflow-y-auto rounded-md border border-surface-border bg-surface-1 py-1 shadow-lg"
          [style.top.px]="spacesMenuPosition().top"
          [style.left.px]="spacesMenuPosition().left"
          [style.max-height]="
            'calc(100vh - ' + (spacesMenuPosition().top + 8) + 'px)'
          "
          (click)="$event.stopPropagation()"
        >
          @for (space of overflowSpaces(); track space.spaceId) {
            <button
              type="button"
              role="menuitem"
              data-testid="spaces-overflow-item"
              [attr.data-space-id]="space.spaceId"
              class="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-base-content hover:bg-surface-2"
              [class.font-semibold]="
                appState.currentView() === 'space' &&
                activeSpaceId() === space.spaceId
              "
              (click)="openSpace(space.spaceId)"
            >
              <lucide-angular
                [img]="spaceIcon(space.iconName)"
                class="w-3.5 h-3.5 shrink-0"
                aria-hidden="true"
              />
              <span class="min-w-0 flex-1 truncate">{{ space.title }}</span>
              @if (space.isDevelopment) {
                <span
                  ptahBadge
                  tone="warn"
                  size="xs"
                  data-testid="space-tab-dev-badge"
                  >dev</span
                >
              }
              @if (
                space.state !== 'offline' && typeof space.count === 'number'
              ) {
                <span
                  ptahBadge
                  tone="neutral"
                  size="xs"
                  count
                  data-testid="space-tab-count"
                  aria-hidden="true"
                  >{{ space.count }}</span
                >
              }
            </button>
          }
        </div>
      }
      @if (workspaceSwitchError(); as switchError) {
        <div
          role="alert"
          data-testid="workspace-switch-error"
          class="flex shrink-0 items-center gap-2 border-b border-error/30 bg-error/10 px-3 py-1.5 text-xs text-error"
        >
          <span class="min-w-0 flex-1">{{ switchError }}</span>
          <button
            type="button"
            ptahIconButton
            size="sm"
            label="Dismiss workspace error"
            class="compact:!min-h-[44px] compact:!min-w-[44px] shrink-0"
            data-testid="workspace-switch-error-dismiss"
            (click)="dismissWorkspaceSwitchError()"
          >
            <lucide-angular
              [img]="XIcon"
              class="h-3.5 w-3.5"
              aria-hidden="true"
            />
          </button>
        </div>
      }

      @let showSpace =
        appState.currentView() === 'space' && layout.workspaceResolved();
      <div
        class="flex-1 min-h-0 overflow-hidden"
        [hidden]="!showSpace"
        [attr.data-shell-surface]="showSpace ? '' : null"
      >
        <ng-container ptahSpaceSurfaceOutlet />
      </div>
      <!-- Content: L1 loading until the first workspace sync settles, then
           welcome, pre-workspace configuration, or workspace layout. -->
      @if (!layout.workspaceResolved()) {
        <ptah-workspace-loading-state
          class="flex-1 min-h-0"
          data-shell-surface
          [workspaceName]="layout.pendingWorkspaceName()"
        />
      } @else if (
        !layout.hasWorkspaceFolders() &&
        appState.openConfigurationSurface() === null &&
        appState.currentView() !== 'machines' &&
        appState.currentView() !== 'bots' &&
        appState.currentView() !== 'space' &&
        appState.currentView() !== 'apps'
      ) {
        <!-- Deferred so the welcome, its vitals stores and the
             @ptah-extension/chat-ui/vitals molecules load as a lazy chunk,
             out of the initial bundle. The placeholder keeps the same
             flex-1 surface box, so the layout does not move while the
             chunk loads. The welcome must not be used outside this block
             nor re-exported by the chat barrel, or the compiler and esbuild
             keep it eager (electron-welcome.lazy-boundary.spec.ts). -->
        @defer (on immediate) {
          <ptah-electron-welcome class="flex-1" data-shell-surface />
        } @placeholder {
          <div
            class="flex-1"
            data-shell-surface
            data-testid="electron-welcome-placeholder"
            aria-hidden="true"
          ></div>
        } @error {
          <!-- A failed chunk load is cached by Angular and the module
               loader, so a remount would fail again: Reload restarts the
               renderer instead. -->
          <div
            class="flex-1 flex flex-col items-center justify-center gap-3 p-6 text-center"
            data-shell-surface
            data-testid="electron-welcome-error"
            role="alert"
          >
            <p class="text-sm text-base-content">
              The welcome screen could not load.
            </p>
            <button
              type="button"
              ptahButton
              variant="primary"
              data-testid="electron-welcome-reload"
              (click)="reloadWindow()"
            >
              <lucide-angular
                [img]="RotateCwIcon"
                class="w-3.5 h-3.5"
                aria-hidden="true"
              />
              Reload
            </button>
          </div>
        }
      } @else if (!layout.hasWorkspaceFolders()) {
        <!-- The router remains attached while the persistent Space view is visible. -->
        <div
          class="flex-1 min-h-0 overflow-hidden"
          [hidden]="showSpace"
          [attr.data-shell-surface]="showSpace ? null : ''"
        >
          <router-outlet />
        </div>
      } @else {
        <!-- 3-Panel Content Area -->
        <div
          class="electron-shell-body flex flex-1 min-h-0 overflow-hidden"
          [hidden]="showSpace"
          [attr.inert]="breakpoints.isCompact() && compactGitOpen() ? '' : null"
        >
          @if (breakpoints.isExpanded()) {
            <!-- Workspace sidebar (toggleable) -->
            @if (layout.workspaceSidebarVisible()) {
              <ptah-workspace-sidebar
                class="shrink-0"
                data-glass-surface="chrome"
                [width]="layout.workspaceSidebarWidth()"
              />
            }

            <!-- Workspaces vertical tab (between sidebar and chat) -->
            <ptah-sidebar-tab
              data-glass-surface="chrome"
              label="Workspaces"
              side="left"
              [isOpen]="layout.workspaceSidebarVisible()"
              (toggled)="layout.toggleWorkspaceSidebar()"
            />
          }

          <!-- Chat panel (reuses entire AppShellComponent) -->
          <div
            #configurationSurfaceHost
            data-test="configuration-surface-host"
            data-glass-surface="chrome"
            tabindex="-1"
            class="flex-1 min-h-0 min-w-0 expanded:min-w-[400px] overflow-hidden outline-none"
            [attr.data-shell-surface]="showSpace ? null : ''"
          >
            <ptah-app-shell class="h-full w-full" />
          </div>

          @if (breakpoints.isExpanded()) {
            <!-- Git dock: git-ui's review shell, lazy-loaded to keep git-ui out of the initial Electron renderer bundle -->
            @if (layout.editorPanelVisible() && !gitWindowSync.detached()) {
              <!-- Resize handle: chat ↔ editor -->
              <ptah-electron-resize-handle
                [direction]="'right'"
                (dragStarted)="layout.setEditorDragging(true)"
                (dragMoved)="layout.setEditorPanelWidth($event)"
                (dragEnded)="layout.setEditorDragging(false)"
              />

              <div
                class="electron-git-dock expanded:min-w-[300px] border-l border-surface-border overflow-hidden"
                data-glass-surface="chrome"
                [style.width.px]="layout.editorPanelWidth()"
              >
                @if (gitWindowSync.error()) {
                  <div class="text-xs text-error p-2" role="status">
                    {{ gitWindowSync.error() }}
                  </div>
                }
                @if (dockComponent()) {
                  <ng-container
                    *ngComponentOutlet="
                      dockComponent()!;
                      injector: dockInjector()
                    "
                  />
                } @else if (dockLoadFailed()) {
                  <div
                    class="flex flex-col items-center justify-center gap-2 h-full p-4 text-center"
                  >
                    <span class="text-xs text-error"
                      >Failed to load the git panel.</span
                    >
                    <button
                      type="button"
                      ptahButton
                      size="xs"
                      (click)="retryDockLoad()"
                    >
                      Retry
                    </button>
                  </div>
                } @else {
                  <div class="flex items-center justify-center h-full">
                    <span class="loading loading-spinner loading-md"></span>
                  </div>
                }
              </div>
            }

            @if (gitWindowSync.detached()) {
              <div
                class="electron-git-dock flex w-24 shrink-0 flex-col items-center gap-2 border-l border-surface-border p-2"
                data-glass-surface="chrome"
                data-testid="detached-git-rail"
              >
                <span class="text-xs text-base-content-muted">Git window</span>
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  (click)="gitWindowSync.focus()"
                >
                  Focus
                </button>
                <button
                  type="button"
                  ptahButton
                  variant="ghost"
                  size="xs"
                  (click)="gitWindowSync.attach()"
                >
                  Attach
                </button>
                @if (gitWindowSync.error()) {
                  <span class="text-xs text-error" role="status">{{
                    gitWindowSync.error()
                  }}</span>
                }
              </div>
            }

            <!-- Git vertical tab (always visible when folders exist) -->
            <ptah-sidebar-tab
              data-glass-surface="chrome"
              label="Git"
              side="right"
              [isOpen]="layout.editorPanelVisible() || gitWindowSync.detached()"
              (toggled)="toggleGitTab()"
            />
          }
        </div>

        @if (breakpoints.isCompact() && compactGitOpen()) {
          <section
            cdkTrapFocus
            role="dialog"
            aria-modal="true"
            aria-label="Git"
            data-testid="compact-git-sheet"
            class="ptah-safe-area fixed inset-0 z-40 flex flex-col bg-surface-0"
            (keydown.escape)="onCompactGitEscape($event)"
          >
            <header
              class="flex min-h-[48px] shrink-0 items-center gap-2 border-b border-surface-border bg-surface-1 px-1.5"
              data-glass-surface="bar"
            >
              <button
                #compactGitBackBtn
                type="button"
                ptahIconButton
                size="lg"
                label="Back"
                class="min-w-[44px] min-h-[44px]"
                data-testid="compact-git-back"
                (click)="closeCompactGit()"
              >
                <lucide-angular
                  [img]="ArrowLeftIcon"
                  class="h-4 w-4"
                  aria-hidden="true"
                />
              </button>
              <h2
                class="flex-1 truncate text-sm font-semibold text-base-content"
              >
                Git
              </h2>
            </header>
            <div
              class="flex min-h-0 flex-1 flex-col overflow-hidden"
              data-testid="compact-git-body"
            >
              @if (gitWindowSync.error()) {
                <div class="shrink-0 text-xs text-error p-2" role="status">
                  {{ gitWindowSync.error() }}
                </div>
              }
              @if (dockComponent()) {
                <div class="min-h-0 flex-1" data-testid="compact-git-dock-slot">
                  <ng-container
                    *ngComponentOutlet="
                      dockComponent()!;
                      injector: dockInjector()
                    "
                  />
                </div>
              } @else if (dockLoadFailed()) {
                <div
                  class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-4 text-center"
                >
                  <span class="text-xs text-error"
                    >Failed to load the git panel.</span
                  >
                  <button
                    type="button"
                    ptahButton
                    size="lg"
                    (click)="retryDockLoad()"
                  >
                    Retry
                  </button>
                </div>
              } @else {
                <div class="flex min-h-0 flex-1 items-center justify-center">
                  <span class="loading loading-spinner loading-md"></span>
                </div>
              }
            </div>
          </section>
        }

        @if (breakpoints.isMedium()) {
          <ptah-medium-git-drawer
            class="absolute"
            [isOpen]="mediumGitOpen()"
            [dockComponent]="dockComponent()"
            [dockInjector]="dockInjector()"
            [dockLoadFailed]="dockLoadFailed()"
            [gitError]="gitWindowSync.error()"
            (closed)="closeMediumGit()"
            (retryLoad)="retryDockLoad()"
          />
        }
      }
      <ptah-navigation-drawer
        class="absolute"
        [showSurfaces]="breakpoints.isCompact()"
        (surfaceSelected)="onDrawerSurfaceSelected($event)"
      />
    </div>
  `,
})
export class ElectronShellComponent {
  protected readonly notificationPanelOpen = signal(false);
  private readonly _failedTurns = inject(ChatFailedTurnAttentionService);
  private readonly _notificationSound = inject(NotificationSoundService);
  private readonly pendingNotificationOpen = signal(false);
  private readonly notificationCenter = viewChild(NotificationCenterComponent);
  private readonly compactTopBar = viewChild(CompactTopBarComponent);
  private readonly compactGitBackBtn =
    viewChild<ElementRef<HTMLElement>>('compactGitBackBtn');

  protected readonly breakpoints = inject(LayoutBreakpointService);
  protected readonly navDrawer = inject(NavigationDrawerService);
  protected readonly drawerPanelId = 'ptah-navigation-drawer';
  protected readonly compactGitOpen = signal(false);
  protected readonly mediumGitOpen = signal(false);
  private readonly compactGitBridge = inject(CompactGitBridge);
  private compactGitOpener: HTMLElement | null = null;
  private mediumGitOpener: HTMLElement | null = null;
  /**
   * Counts the moments that make a pending compact git request stale: Back, a
   * view or surface change, and leaving compact mode. A request that began
   * before such a moment must not open the sheet when its import settles.
   */
  private compactGitEpoch = 0;

  protected onCompactNotificationPanelChange(open: boolean): void {
    this.notificationPanelOpen.set(open);
  }

  protected openNotifications(): void {
    if (this.breakpoints.isCompact()) {
      if (this.compactTopBar()?.openNotificationPanel()) {
        return;
      }
    }
    const bell = this.notificationCenter();
    if (bell) {
      bell.openPanel();
      return;
    }
    // No panel yet: remember the request for the effect above. The fallback
    // is a view switch, so it claims the navigation like every other shell
    // entry point.
    this.pendingNotificationOpen.set(true);
    this.beginShellNavigation();
    this.appState.setCurrentView('chat');
  }

  protected readonly layout = inject(ElectronLayoutService);
  // Only resolve TabManagerService when its required MODEL_REFRESH_CONTROL token
  // is registered in the active injector (always true in app bootstrap; omitted in
  // isolated shell unit tests that do not exercise session tab state).
  private readonly tabManager = inject(MODEL_REFRESH_CONTROL, {
    optional: true,
  })
    ? inject(TabManagerService, { optional: true })
    : null;
  private readonly authState = inject(AuthStateService, { optional: true });
  protected readonly workspaceSwitchError = computed(
    () => this.layout.workspaceSwitchError?.() ?? null,
  );

  protected dismissWorkspaceSwitchError(): void {
    this.layout.clearWorkspaceSwitchError?.();
  }
  protected readonly gitWindowSync = inject(GitWindowSync);
  private readonly vscodeService = inject(VSCodeService);
  /** U5 shows only in the desktop window: a remote client never renders admin data (R-P1-31). */
  protected readonly showRemoteAccessToast = !this.vscodeService.isRemoteClient;
  /** Spaces are desktop Electron only (never VS Code or remote browser clients). */
  protected readonly showSpaceTabs = Boolean(
    this.vscodeService.isElectron && !this.vscodeService.isRemoteClient,
  );
  private readonly spaceCatalog = inject(SpaceCatalogService, {
    optional: true,
  });
  protected readonly appState = inject(AppStateManager);
  private readonly surfaceRouter = inject(SurfaceRouterService);
  /** The surface the compact effect last handled; see {@link isLeavingSurface}. */
  private lastCompactSurfaceKey = this.compactSurfaceKey();
  private readonly router = inject(Router);
  private readonly destroyRef = inject(DestroyRef);
  private readonly injector = inject(Injector);
  protected readonly activeSpaceId = signal<string | null>(
    extractActiveSpaceId(this.router.url ?? ''),
  );
  protected readonly visibleSpaceTabs = computed<readonly SpaceNavEntry[]>(
    () =>
      this.showSpaceTabs ? (this.spaceCatalog?.spaces() ?? []).slice(0, 3) : [],
  );
  protected readonly overflowSpaces = computed<readonly SpaceNavEntry[]>(() =>
    this.showSpaceTabs ? (this.spaceCatalog?.spaces() ?? []).slice(3) : [],
  );
  protected readonly overflowSpaceActive = computed(
    () =>
      this.appState.currentView() === 'space' &&
      this.overflowSpaces().some(
        (space) => space.spaceId === this.activeSpaceId(),
      ),
  );
  protected readonly spacesMenuOpen = signal(false);
  protected readonly spacesMenuPosition = signal<{
    readonly top: number;
    readonly left: number;
  }>({ top: 40, left: 0 });
  protected readonly spaceIcon = spaceTabIcon;
  private readonly electronTabs =
    viewChild<ElementRef<HTMLElement>>('electronTabs');
  // Injected only to instantiate the root singleton eagerly: it ends the backend session of a closed tab.
  private readonly _closedTabSessionEnder = inject(
    ClosedTabSessionEnderService,
  );
  private readonly configurationSurfaceHost = viewChild<
    ElementRef<HTMLElement>
  >('configurationSurfaceHost');

  /** Lazily loaded ReviewShellComponent — keeps git-ui out of the initial bundle. */
  readonly dockComponent = signal<Type<unknown> | null>(null);
  readonly dockInjector = signal<Injector | undefined>(undefined);

  /**
   * Set when the `@ptah-extension/git-ui` chunk fails to load (network blip,
   * corrupted build output, CSP block). Read as a tracked dependency in the
   * load effect below so flipping it back to `false` (via
   * {@link retryDockLoad}) re-triggers the import — without this the user
   * had no way to recover short of closing and reopening the whole panel,
   * and even that gave no visible indication anything had failed
   * (TASK_2026_385 Batch 3.1 fix pass, FIX 1).
   */
  readonly dockLoadFailed = signal(false);

  constructor() {
    // Detaching git while the overlay is open closes the overlay.
    effect(() => {
      if (this.gitWindowSync.detached()) {
        untracked(() => this.closeMediumGit());
      }
    });
    if (this.showSpaceTabs) {
      this.spaceCatalog?.ensureLoaded();
    }
    const routerSub = this.router.events?.subscribe((event) => {
      if (event instanceof NavigationEnd) {
        this.activeSpaceId.set(extractActiveSpaceId(event.urlAfterRedirects));
        this.spacesMenuOpen.set(false);
      }
    });
    if (routerSub) {
      this.destroyRef.onDestroy(() => routerSub.unsubscribe());
    }
    const unregisterCompactGit = this.compactGitBridge.register({
      isOpen: () =>
        this.breakpoints.isMedium()
          ? this.mediumGitOpen()
          : this.compactGitOpen(),
      open: (options) =>
        this.breakpoints.isMedium()
          ? this.openMediumGitFromAction(options)
          : this.openCompactGitFromAction(options),
      close: () => {
        this.closeCompactGit();
        this.closeMediumGit();
      },
      epoch: () => this.compactGitEpoch,
    });
    this.destroyRef.onDestroy(unregisterCompactGit);
    effect(() => {
      const bell = this.notificationCenter();
      if (!bell) return;
      this.notificationPanelOpen.set(bell.panelOpen());
      if (this.pendingNotificationOpen()) {
        this.pendingNotificationOpen.set(false);
        bell.openPanel();
      }
    });
    effect(() => {
      this.appState.currentView();
      this.appState.openConfigurationSurface();
      const strip = this.electronTabs()?.nativeElement;
      if (!strip) return;
      afterNextRender(
        () => {
          const active = strip.querySelector<HTMLElement>(
            '[role="tab"][aria-selected="true"]',
          );
          active?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
        },
        { injector: this.injector },
      );
    });

    let lastHandledTick = this.appState.configurationSurfaceRemountTick();
    effect(() => {
      const tick = this.appState.configurationSurfaceRemountTick();
      if (tick === lastHandledTick) return;
      lastHandledTick = tick;
      if (tick === 0) return;
      untracked(() => {
        if (this.surfaceRouter.pendingSurface() !== null) return;
        const host = this.configurationSurfaceHost()?.nativeElement;
        const active = document.activeElement;
        const wasInside = !!host && !!active && host.contains(active);
        this.surfaceRouter.remountActiveSurface();
        afterNextRender(
          () => {
            const renderedHost = this.configurationSurfaceHost()?.nativeElement;
            if (active === document.body || !active?.isConnected || wasInside) {
              renderedHost?.focus();
            }
          },
          { injector: this.injector },
        );
      });
    });

    let prevBreakpoint = this.breakpoints.breakpoint();
    effect(() => {
      const bp = this.breakpoints.breakpoint();
      const hasFolders = this.layout.hasWorkspaceFolders?.() ?? false;
      if (bp === 'compact') {
        this.spacesMenuOpen.set(false);
      }
      if (bp !== 'compact' || !hasFolders) {
        if (prevBreakpoint === 'compact' || !hasFolders) {
          this.compactGitEpoch += 1;
        }
        this.compactGitOpen.set(false);
        this.compactGitOpener = null;
      }
      if (bp !== 'medium' || !hasFolders) {
        if (prevBreakpoint === 'medium' || !hasFolders) {
          this.compactGitEpoch += 1;
        }
        this.mediumGitOpen.set(false);
        this.mediumGitOpener = null;
      }
      prevBreakpoint = bp;
    });

    effect(() => {
      const nextKey = this.compactSurfaceKey();
      if (nextKey === this.lastCompactSurfaceKey) return;
      this.lastCompactSurfaceKey = nextKey;
      if (this.breakpoints.isBelowExpanded()) {
        untracked(() => {
          this.compactGitEpoch += 1;
          this.compactGitOpen.set(false);
          this.compactGitOpener = null;
          this.mediumGitOpen.set(false);
          this.mediumGitOpener = null;
          if (this.navDrawer.isOpen()) {
            this.navDrawer.close({ restoreFocus: false });
          }
        });
      }
    });

    effect(() => {
      if (
        (this.layout.editorPanelVisible() ||
          (this.breakpoints.isCompact() && this.compactGitOpen()) ||
          (this.breakpoints.isMedium() && this.mediumGitOpen())) &&
        !untracked(this.dockComponent) &&
        !this.dockLoadFailed()
      ) {
        import('@ptah-extension/git-ui')
          .then((m) => {
            if (m.GIT_WINDOW_CONTEXT) {
              this.dockInjector.set(
                Injector.create({
                  parent: this.injector,
                  providers: [
                    {
                      provide: m.GIT_WINDOW_CONTEXT,
                      useValue: {
                        role: 'main',
                        detach: this.gitWindowSync.available
                          ? () => void this.gitWindowSync.detach()
                          : undefined,
                      },
                    },
                  ],
                }),
              );
            }
            this.dockComponent.set(m.ReviewShellComponent);
          })
          .catch((error: unknown) => {
            console.error(
              '[ElectronShellComponent] failed to load the git dock chunk:',
              error instanceof Error ? error.message : String(error),
            );
            this.dockLoadFailed.set(true);
          });
      }
    });
  }

  protected openCompactGit(options?: CompactGitOpenOptions): boolean {
    if (!this.breakpoints.isCompact()) return false;
    if (!this.layout.hasWorkspaceFolders?.()) return false;
    // Not a stale moment: bump only the id so overlapping requests stay valid.
    this.shellNavigationId += 1;
    if (this.navDrawer.isOpen()) {
      this.navDrawer.close({ restoreFocus: false });
    }
    if (this.compactGitOpen()) {
      return true;
    }
    const moreBtn = this.document.querySelector<HTMLElement>(
      '[data-testid="compact-more-menu-button"]',
    );
    const detailsTrigger = options?.returnToDetailsTrigger
      ? this.document.querySelector<HTMLElement>('[data-details-trigger]')
      : null;
    const active = this.document.activeElement;
    const activeOpener =
      active instanceof HTMLElement && active !== this.document.body
        ? active
        : null;
    this.compactGitOpener =
      (detailsTrigger?.isConnected ? detailsTrigger : null) ??
      (options?.opener?.isConnected ? options.opener : null) ??
      (options ? activeOpener : null) ??
      moreBtn ??
      activeOpener;
    this.compactGitOpen.set(true);
    afterNextRender(
      () => {
        if (this.compactGitOpen()) {
          this.compactGitBackBtn()?.nativeElement.focus();
        }
      },
      { injector: this.injector },
    );
    return true;
  }

  private compactSurfaceKey(): string {
    return `${this.appState.currentView()}|${this.appState.openConfigurationSurface() ?? ''}`;
  }

  /**
   * Whether the user is already on the way to another surface. Some callers
   * (the More menu's Settings, Marketplace and Thoth) navigate through
   * `AppStateManager` without {@link beginShellNavigation}, so the epoch does
   * not move until the surface effect runs. A late compact git request must not
   * open over that destination.
   */
  private isLeavingSurface(): boolean {
    const pending = this.surfaceRouter.pendingSurface();
    return (
      (pending !== null && pending !== this.appState.currentView()) ||
      this.compactSurfaceKey() !== this.lastCompactSurfaceKey
    );
  }

  private openCompactGitFromAction(options?: CompactGitOpenOptions): boolean {
    if (this.isLeavingSurface()) {
      // Marks the refused request as stale, so its caller shows no error.
      this.compactGitEpoch += 1;
      return false;
    }
    return this.openCompactGit(options ?? {});
  }

  protected openMediumNavigation(opener: HTMLElement): void {
    this.navDrawer.open(opener);
  }

  protected openMediumGit(options?: CompactGitOpenOptions): boolean {
    if (!this.breakpoints.isMedium()) return false;
    if (!this.layout.hasWorkspaceFolders?.()) return false;
    // The review lives in its own window while detached: a second view would
    // double the git state and its Detach control would rewrite the saved layout.
    if (this.gitWindowSync.detached()) return false;
    // Not a stale moment: bump only the id so overlapping requests stay valid.
    this.shellNavigationId += 1;
    if (this.navDrawer.isOpen()) {
      this.navDrawer.close({ restoreFocus: false });
    }
    if (this.mediumGitOpen()) {
      return true;
    }
    const gitBtn = this.document.querySelector<HTMLElement>(
      '[data-testid="medium-git-button"]',
    );
    const detailsTrigger = options?.returnToDetailsTrigger
      ? this.document.querySelector<HTMLElement>('[data-details-trigger]')
      : null;
    const active = this.document.activeElement;
    const activeOpener =
      active instanceof HTMLElement && active !== this.document.body
        ? active
        : null;
    this.mediumGitOpener =
      (detailsTrigger?.isConnected ? detailsTrigger : null) ??
      (options?.opener?.isConnected ? options.opener : null) ??
      (options ? activeOpener : null) ??
      gitBtn ??
      activeOpener;
    this.mediumGitOpen.set(true);
    return true;
  }

  private openMediumGitFromAction(options?: CompactGitOpenOptions): boolean {
    if (this.isLeavingSurface()) {
      // Marks the refused request as stale, so its caller shows no error.
      this.compactGitEpoch += 1;
      return false;
    }
    return this.openMediumGit(options ?? {});
  }

  protected closeMediumGit(): void {
    this.compactGitEpoch += 1;
    if (!this.mediumGitOpen()) return;
    const opener = this.mediumGitOpener;
    this.mediumGitOpener = null;
    this.mediumGitOpen.set(false);
    afterNextRender(
      () => {
        if (opener?.isConnected) {
          opener.focus();
          return;
        }
        this.document
          .querySelector<HTMLElement>('[data-testid="medium-git-button"]')
          ?.focus();
      },
      { injector: this.injector },
    );
  }

  protected onCompactGitEscape(event: Event): void {
    if (
      !this.breakpoints.isCompact() ||
      !this.compactGitOpen() ||
      event.defaultPrevented
    ) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    this.closeCompactGit();
  }

  protected onDocumentClick(): void {
    if (this.spacesMenuOpen()) {
      this.spacesMenuOpen.set(false);
    }
  }

  protected onDocumentEscape(event: Event): void {
    if (this.spacesMenuOpen() && !event.defaultPrevented) {
      event.preventDefault();
      this.spacesMenuOpen.set(false);
      return;
    }
    if (
      !this.breakpoints.isCompact() ||
      !this.compactGitOpen() ||
      event.defaultPrevented
    ) {
      return;
    }
    event.preventDefault();
    this.closeCompactGit();
  }

  protected toggleSpacesMenu(event: MouseEvent, trigger: HTMLElement): void {
    event.stopPropagation();
    const next = !this.spacesMenuOpen();
    if (next) {
      const rect = trigger.getBoundingClientRect();
      const viewportWidth = this.document.defaultView?.innerWidth;
      const clampedLeft =
        typeof viewportWidth === 'number' && viewportWidth > 0
          ? Math.max(8, Math.min(Math.round(rect.left), viewportWidth - 200))
          : Math.max(8, Math.round(rect.left));
      this.spacesMenuPosition.set({
        top: Math.round(rect.bottom + 4),
        left: clampedLeft,
      });
    }
    this.spacesMenuOpen.set(next);
  }

  protected spaceTabLabel(space: SpaceNavEntry): string {
    if (space.state !== 'offline' && typeof space.count === 'number') {
      return `${space.title}, ${space.count}`;
    }
    return space.title;
  }

  protected openSpace(spaceId: string): void {
    if (this.appState.canSwitchViews && !this.appState.canSwitchViews()) return;
    this.spacesMenuOpen.set(false);
    this.beginShellNavigation();
    // degradation-audit: reported — Angular Router handles navigation errors through its own error handler.
    void this.router.navigate(['/spaces', spaceId]).catch(() => undefined);
  }

  protected closeCompactGit(): void {
    this.compactGitEpoch += 1;
    if (!this.compactGitOpen()) return;
    const opener = this.compactGitOpener;
    this.compactGitOpener = null;
    this.compactGitOpen.set(false);
    afterNextRender(
      () => {
        if (opener?.isConnected) {
          opener.focus();
          return;
        }
        this.document
          .querySelector<HTMLElement>(
            '[data-testid="compact-more-menu-button"]',
          )
          ?.focus();
      },
      { injector: this.injector },
    );
  }

  protected onDrawerSurfaceSelected(view: ViewType): void {
    this.beginShellNavigation();
    this.appState.setCurrentView(view);
  }

  protected readonly showNoFolderBack = computed(
    () =>
      !(this.layout.hasWorkspaceFolders?.() ?? true) &&
      (this.appState.openConfigurationSurface() !== null ||
        this.appState.currentView() === 'machines' ||
        this.appState.currentView() === 'bots'),
  );

  protected readonly compactTitleOpensDrawer = computed(
    () =>
      (this.layout.hasWorkspaceFolders?.() ?? false) &&
      this.appState.openConfigurationSurface() === null &&
      this.appState.currentView() === 'chat',
  );

  protected readonly compactTitle = computed(() => {
    if (!(this.layout.workspaceResolved?.() ?? true)) {
      return this.layout.pendingWorkspaceName?.() ?? 'Loading workspace...';
    }
    const configSurface = this.appState.openConfigurationSurface();
    if (configSurface) {
      switch (configSurface) {
        case 'thoth':
          return 'Thoth';
        case 'marketplace':
          return 'Marketplace';
        case 'onboarding':
          return 'Setup';
        case 'settings':
          return 'Settings';
      }
    }
    const view = this.appState.currentView();
    if (!(this.layout.hasWorkspaceFolders?.() ?? true) && view === 'chat') {
      return 'PtahCode';
    }
    switch (view) {
      case 'chat': {
        const activeTitle = this.tabManager?.activeTab?.()?.title?.trim();
        return activeTitle || 'Chat';
      }
      case 'command-center':
        return 'Voice';
      case 'tasks':
        return 'Tasks';
      case 'review-runs':
        return 'Reviews';
      case 'apps':
        return 'Apps';
      case 'space':
        return 'Space';
      case 'bots':
        return 'Bots';
      case 'machines':
        return 'Machines';
      case 'analytics':
        return 'Analytics';
      default:
        return 'Chat';
    }
  });

  /** Workspace and provider names of the compact bar, or null when it shows neither. */
  private readonly compactSubtitleParts = computed(() => {
    if (
      !(this.layout.hasWorkspaceFolders?.() ?? false) ||
      this.appState.openConfigurationSurface() !== null ||
      this.appState.currentView() !== 'chat'
    ) {
      return null;
    }
    const workspace = this.layout.activeWorkspace?.()?.name?.trim() || null;
    const tab = this.tabManager?.activeTab?.() ?? null;
    const providerId =
      tab?.providerId ?? this.authState?.activeProviderId?.() ?? null;
    const provider = providerId ? this.formatSessionProvider(providerId) : null;
    return { workspace, provider };
  });

  protected readonly compactSubtitle = computed(() => {
    const parts = this.compactSubtitleParts();
    if (!parts) return null;
    const { workspace, provider } = parts;
    if (workspace && provider) return `${workspace} - ${provider}`;
    return workspace ?? provider;
  });

  /**
   * The phone form of the subtitle. Only the provider drops its parenthetical
   * qualifier ("Claude (subscription)" becomes "Claude"); the workspace name
   * stays as it is, even when it contains parentheses.
   */
  protected readonly compactSubtitleShort = computed(() => {
    const parts = this.compactSubtitleParts();
    if (!parts) return null;
    const { workspace } = parts;
    const provider =
      parts.provider?.replace(/\s*\([^)]*\)/g, '').trim() || null;
    if (workspace && provider) return `${workspace} - ${provider}`;
    return workspace ?? provider;
  });

  private formatSessionProvider(providerId: string): string {
    if (providerId === 'ptah-cli') return 'Ptah CLI';
    if (providerId === 'vscode-lm') return 'VS Code';
    return formatProviderDisplayName(providerId);
  }

  /** Manual retry for a failed git-dock chunk load (see {@link dockLoadFailed}). */
  protected retryDockLoad(): void {
    this.dockLoadFailed.set(false);
  }
  protected toggleGitTab(): void {
    if (this.gitWindowSync.detached()) {
      void this.gitWindowSync.focus();
      return;
    }
    this.layout.toggleEditorPanel();
  }
  readonly BarChart3Icon = BarChart3;
  readonly ArrowLeftIcon = ArrowLeft;
  readonly ChevronDownIcon = ChevronDown;
  readonly LayoutGridIcon = LayoutGrid;
  readonly ClipboardListIcon = ClipboardList;
  readonly BotIcon = Bot;
  readonly GitBranchIcon = GitBranch;
  readonly GitPullRequestIcon = GitPullRequest;
  readonly AppWindowIcon = AppWindow;
  readonly MenuIcon = Menu;
  readonly MicIcon = Mic;
  readonly RotateCwIcon = RotateCw;
  readonly ServerIcon = Server;
  readonly XIcon = X;

  private readonly machines = inject(MachinesStore);
  /** Pending remote tool approvals across opened remote sessions (D11). */
  protected readonly pendingApprovals = this.machines.pendingApprovalCount;
  protected readonly machinesTabLabel = computed(() => {
    const pending = this.pendingApprovals();
    if (pending === 0) return 'Machines';
    return `Machines, ${pending} ${pending === 1 ? 'approval' : 'approvals'} waiting`;
  });

  /**
   * The Setup entry port (TASK_2026_2330). Optional by design: a host that
   * does not install it (a unit test, or a host without the provider) makes
   * both counts read 0 and `openSetupHub` fall back to bare Home.
   */
  private readonly setupEntry = inject(SETUP_RUN_ENTRY, { optional: true });
  /**
   * Monotonic id of the newest shell navigation intent (a tab click, the back
   * button, a Setup click). A Setup click whose port settles late compares its
   * own token against this counter before the Home fallback, so a failure
   * that arrives after a newer navigation started never replaces that
   * destination. No timer and no polling: only shell entry points bump it.
   */
  private shellNavigationId = 0;

  /** Claims the navigation: bumps {@link shellNavigationId} and returns it. */
  private beginShellNavigation(): number {
    // Every user navigation also makes a pending compact git request stale,
    // before the async route or the surface effect can notice the change.
    this.compactGitEpoch += 1;
    return ++this.shellNavigationId;
  }
  /** Runs that need input plus terminal runs not opened yet; drives the badge. */
  protected readonly setupAttentionCount = computed(
    () => this.setupEntry?.attentionCount() ?? 0,
  );
  /** Setup runs still running; drives the Setup button's pulsing dot. */
  protected readonly setupRunningCount = computed(
    () => this.setupEntry?.runningCount() ?? 0,
  );
  protected readonly setupTabLabel = computed(() => {
    const attention = this.setupAttentionCount();
    if (attention === 0) return 'Setup';
    return `Setup: ${attention} ${attention === 1 ? 'run needs' : 'runs need'} attention`;
  });

  private readonly document = inject(DOCUMENT);

  /** Retry of the deferred welcome: restarts the renderer (see `@error`). */
  protected reloadWindow(): void {
    this.document.defaultView?.location.reload();
  }
  readonly ptahIconUri = this.vscodeService.getPtahIconUri();
  readonly isMac = this.vscodeService.config().platform === 'darwin';

  onCanvasTab(): void {
    this.beginShellNavigation();
    this.appState.setCurrentView('chat');
  }

  openDashboard(): void {
    this.beginShellNavigation();
    this.appState.setCurrentView('analytics');
  }

  openTasks(): void {
    this.beginShellNavigation();
    this.appState.setCurrentView('tasks');
  }

  openReviews(): void {
    this.beginShellNavigation();
    this.appState.setCurrentView('review-runs');
  }

  openMachines(): void {
    this.beginShellNavigation();
    this.appState.setCurrentView('machines');
  }
  openApps(): void {
    this.beginShellNavigation();
    this.appState.setCurrentView('apps');
  }

  public openCommandCenter(): void {
    this.beginShellNavigation();
    this.appState.setCurrentView('command-center');
  }

  /** Back to the welcome view: a shell navigation like every tab click. */
  backToWelcome(): void {
    this.beginShellNavigation();
    this.appState.setCurrentView('chat');
  }

  /**
   * Opens Setup on the active run's current step through the entry port.
   *
   * Outcome contract (`surface-router.service.ts`): `cancelled` belongs to the
   * newer navigation that superseded this click, so this request must not act
   * on it; `navigated` and `already-there` need nothing. Only `failed` — or a
   * port call that throws or rejects, which the port is not required to
   * convert — falls back to bare Home. Without the port, a click from
   * another surface uses the app-state switch. From a Setup child page,
   * the surface router opens Home directly.
   *
   * The fallback also carries an ownership token from
   * {@link beginShellNavigation}: the port may settle long after the click,
   * and by then a newer shell navigation (another tab, a second Setup click,
   * the back button) may own the screen. A stale failure must not replace
   * that destination with Setup Home, so it returns without acting.
   */
  async openSetupHub(): Promise<void> {
    const intent = this.beginShellNavigation();
    const entry = this.setupEntry;
    if (!entry) {
      if (this.appState.currentView() === 'onboarding') {
        this.fallBackToSetupHome();
      } else {
        this.appState.setCurrentView('onboarding');
      }
      return;
    }
    const navigationAtClick = this.router.lastSuccessfulNavigation()?.id;
    const viewAtClick = this.appState.currentView();
    try {
      if ((await entry.openSetup()) !== 'failed') return;
    } catch {
      // Not an unhandled rejection: the same failure fallback owns it.
    }
    if (intent !== this.shellNavigationId) return;
    // A navigation that did not pass through a shell handler (the global
    // config actions, a host SWITCH_VIEW, a direct router call) also owns
    // the screen once it starts or lands. The failed Setup attempt changed
    // nothing, so any difference means a newer navigation won. The id of the
    // last successful navigation (not the URL) also catches a round trip
    // such as Settings -> Marketplace -> Settings.
    if (
      this.router.getCurrentNavigation() !== null ||
      this.router.lastSuccessfulNavigation()?.id !== navigationAtClick ||
      this.appState.currentView() !== viewAtClick
    ) {
      return;
    }
    this.fallBackToSetupHome();
  }

  /**
   * The port could not open Setup. `setCurrentView('onboarding')` alone is a
   * no-op while the workspace already owns the onboarding surface
   * (`app-state.service.ts` stay branch), so a failed run-step navigation
   * from a Setup child page would leave that child on screen. Ask the surface
   * router for the bare onboarding root instead, behind the same
   * `canSwitchViews` gate every app-state navigation entry point uses.
   */
  private fallBackToSetupHome(): void {
    if (!this.appState.canSwitchViews()) return;
    void this.surfaceRouter.navigateToSurface('onboarding');
  }
}
