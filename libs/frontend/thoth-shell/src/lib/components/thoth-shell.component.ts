import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  DOCUMENT,
  OnInit,
  computed,
  inject,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  ActivatedRoute,
  NavigationEnd,
  NavigationStart,
  PRIMARY_OUTLET,
  Router,
} from '@angular/router';
import { filter } from 'rxjs';
import {
  ArrowLeft,
  BookOpen,
  Brain,
  CalendarClock,
  LucideAngularModule,
  MessagesSquare,
  RadioTower,
  Sparkles,
  type LucideIconData,
} from 'lucide-angular';

import {
  AppStateManager,
  SurfaceRouterService,
  VSCodeService,
  type ThothActiveTabId,
} from '@ptah-extension/core';
import {
  ThothStatusService,
  type ThothGatewayBadge,
} from '@ptah-extension/dashboard';
import {
  KnowledgePageComponent,
  MemoryCuratorTabComponent,
} from '@ptah-extension/memory-curator-ui';
import { SkillSynthesisTabComponent } from '@ptah-extension/skill-synthesis-ui';
import { CronSchedulerTabComponent } from '@ptah-extension/cron-scheduler-ui';
import { MessagingGatewayTabComponent } from '@ptah-extension/messaging-gateway-ui';
import {
  MotionStageDirective,
  PtahBadgeDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';

import {
  THOTH_TAB_IDS,
  isKnowledgeTabView,
  isMemoryTabView,
  isThothTabId,
  resolveThothDestination,
  type KnowledgeTabView,
  type MemoryTabView,
} from '../thoth-destination';
import { ThothViewMemoryService } from '../thoth-view-memory.service';

export { THOTH_TAB_IDS, isThothTabId, type ThothActiveTabId };

/** The surface route id this shell is mounted under (`/thoth/:tab`). */
const THOTH_SURFACE_PATH = 'thoth';

interface ThothTabSpec {
  readonly id: ThothActiveTabId;
  readonly label: string;
  readonly icon: LucideIconData;
  /** When true, this tab requires the Electron desktop platform. */
  readonly electronOnly: boolean;
}

/**
 * ThothShellComponent — the standalone Thoth page hosting the agentic
 * platform features (Memory, Knowledge, Skills, Schedules, Messaging). Renders
 * a left navigation rail on wide layouts that collapses to a horizontal strip
 * on narrow ones.
 *
 * The URL decides both the tab and (for Memory/Knowledge) the sub-view: the
 * shell is mounted by `THOTH_ROUTES` over component-less `:tab` / `:tab/:view`
 * children, and passes `[view]` down to the active tab body.
 */
@Component({
  selector: 'ptah-thoth-shell',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block h-full min-h-0',
  },
  imports: [
    CommonModule,
    LucideAngularModule,
    MemoryCuratorTabComponent,
    KnowledgePageComponent,
    SkillSynthesisTabComponent,
    CronSchedulerTabComponent,
    MessagingGatewayTabComponent,
    MotionStageDirective,
    PtahBadgeDirective,
    PtahIconButtonDirective,
  ],
  template: `
    <div class="flex h-full min-h-0 w-full flex-col bg-surface-0 lg:flex-row">
      <aside
        class="surface-1 flex shrink-0 flex-col lg:w-64"
        data-testid="thoth-section-nav"
      >
        <div
          class="flex items-center gap-[var(--ptah-gap-controls)] px-[var(--ptah-surface-pad)] pb-3 pt-4 max-sm:h-8 max-sm:py-0"
          data-testid="thoth-shell-title-row"
        >
          <button
            type="button"
            ptahIconButton
            size="xs"
            label="Back to chat"
            (click)="goBack()"
          >
            <lucide-angular
              [img]="ArrowLeftIcon"
              class="size-4"
              aria-hidden="true"
            />
          </button>
          <lucide-angular
            [img]="RadioTowerIcon"
            class="size-4 text-secondary"
            aria-hidden="true"
          />
          <div class="leading-tight">
            <h1 class="text-sm font-semibold text-base-content">Thoth</h1>
            <p
              class="text-[length:var(--ptah-text-body-size)] leading-[var(--ptah-text-body-leading)] text-base-content-muted max-sm:hidden"
              data-testid="thoth-shell-subtitle"
            >
              Agentic platform
            </p>
          </div>
        </div>

        <nav
          role="tablist"
          aria-label="Thoth feature tabs"
          class="flex gap-[var(--ptah-gap-controls)] overflow-x-auto px-[var(--ptah-surface-pad)] pb-3 [mask-image:linear-gradient(90deg,#000_88%,transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden lg:flex-col lg:overflow-visible lg:pb-4 lg:[mask-image:none] max-sm:h-12 max-sm:items-center max-sm:pb-0"
        >
          @for (tab of visibleTabs(); track tab.id) {
            @let status = pillars()[tab.id];
            @let isActive = activeTab() === tab.id;
            <button
              type="button"
              role="tab"
              class="flex min-w-[8.5rem] flex-col gap-[var(--ptah-gap-controls)] rounded-xl px-[var(--ptah-surface-pad)] py-[var(--ptah-space-3)] text-left transition-colors duration-150 lg:min-w-0 max-sm:h-11 max-sm:min-w-0 max-sm:shrink-0 max-sm:justify-center max-sm:px-3 max-sm:py-1"
              [class.surface-3]="isActive"
              [class.hover:bg-surface-2]="!isActive"
              [class.opacity-70]="!status.available"
              [attr.aria-selected]="isActive"
              [attr.aria-controls]="'thoth-panel-' + tab.id"
              [id]="'thoth-tab-' + tab.id"
              data-testid="dashboard-status-card"
              [attr.data-pillar]="tab.id"
              (click)="selectTab(tab.id)"
            >
              <div class="flex items-center gap-[var(--ptah-gap-controls)]">
                <lucide-angular
                  [img]="tab.icon"
                  class="size-4 shrink-0"
                  [class.text-secondary]="isActive"
                  [class.text-base-content-muted]="!isActive"
                  aria-hidden="true"
                />
                <span
                  data-testid="thoth-tab-label"
                  class="text-sm whitespace-nowrap"
                  [class.font-medium]="isActive"
                  [class.text-base-content]="isActive"
                  [class.text-base-content-muted]="!isActive"
                  >{{ tab.label }}</span
                >
                @if (status.paused) {
                  <span
                    ptahBadge
                    tone="warn"
                    size="sm"
                    class="ml-auto !text-[length:var(--ptah-text-body-size)] !leading-[var(--ptah-text-body-leading)] font-medium max-sm:hidden"
                    data-testid="thoth-tab-paused"
                    >Paused</span
                  >
                }
              </div>

              @if (status.available) {
                <div
                  class="flex items-baseline gap-[var(--ptah-space-1)] pl-6 max-sm:hidden"
                >
                  <span
                    data-testid="dashboard-status-card-value"
                    class="text-xl font-semibold leading-none text-base-content"
                    >{{ status.value }}</span
                  >
                  @if (status.unit) {
                    <span class="text-sm text-base-content-muted">{{
                      status.unit
                    }}</span>
                  }
                </div>
                @if (tab.id === 'gateway' && status.platforms.length > 0) {
                  <div
                    class="flex flex-wrap items-center gap-[var(--ptah-gap-controls)] pl-6 max-sm:hidden"
                  >
                    @for (
                      platform of status.platforms;
                      track platform.platform
                    ) {
                      <span
                        ptahBadge
                        [tone]="badgeToneFor(platform.state)"
                        size="xs"
                        [attr.title]="platform.lastError ?? platform.state"
                        ><span class="ptah-badge-text">{{
                          platform.platform
                        }}</span></span
                      >
                    }
                  </div>
                } @else {
                  <span
                    class="truncate pl-6 text-sm text-base-content-muted max-sm:hidden"
                    >{{ status.desc }}</span
                  >
                }
              } @else {
                <span
                  class="pl-6 text-sm text-base-content-muted max-sm:hidden"
                  >{{ status.desc }}</span
                >
              }
            </button>
          }
        </nav>
      </aside>

      <section
        class="min-w-0 flex-1 overflow-y-auto"
        [class.flex]="isFullHeightTab()"
        [class.flex-col]="isFullHeightTab()"
        [class.min-h-0]="isFullHeightTab()"
        data-testid="thoth-section-panel"
        role="tabpanel"
        [id]="'thoth-panel-' + activeTab()"
        [attr.aria-labelledby]="'thoth-tab-' + activeTab()"
      >
        <div
          class="w-full"
          [class.flex]="isFullHeightTab()"
          [class.flex-col]="isFullHeightTab()"
          [class.flex-1]="isFullHeightTab()"
          [class.min-h-0]="isFullHeightTab()"
          ptahMotionStage
          [motionIndex]="activeTabIndex()"
        >
          @switch (activeTab()) {
            @case ('memory') {
              <div
                class="ptah-motion-panel flex min-h-[34rem] flex-1 flex-col p-[var(--ptah-space-3)] max-sm:p-0"
                [animate.enter]="hasSwitchedTabs() ? 'ptah-motion-enter' : ''"
                animate.leave="ptah-motion-leave"
              >
                <ptah-memory-curator-tab
                  [view]="memoryView()"
                  [routed]="true"
                  [syncRevision]="viewSyncRevision()"
                  (viewChange)="onViewChange('memory', $event)"
                  (pausedChange)="onPausedChange()"
                />
              </div>
            }
            @case ('knowledge') {
              <div
                class="ptah-motion-panel flex min-h-0 flex-1 flex-col p-[var(--ptah-space-3)] max-sm:p-2"
                [animate.enter]="hasSwitchedTabs() ? 'ptah-motion-enter' : ''"
                animate.leave="ptah-motion-leave"
              >
                <ptah-knowledge-page
                  [view]="knowledgeView()"
                  [routed]="true"
                  [syncRevision]="viewSyncRevision()"
                  (viewChange)="onViewChange('knowledge', $event)"
                  (boardsStateChange)="onKnowledgeBoardsChange($event)"
                />
              </div>
            }
            @case ('skills') {
              <div
                class="ptah-motion-panel px-3 py-6 sm:px-4 lg:py-8"
                [animate.enter]="hasSwitchedTabs() ? 'ptah-motion-enter' : ''"
                animate.leave="ptah-motion-leave"
              >
                <ptah-skill-synthesis-tab (pausedChange)="onPausedChange()" />
              </div>
            }
            @case ('cron') {
              <div
                class="ptah-motion-panel px-3 py-6 sm:px-4 lg:py-8"
                [animate.enter]="hasSwitchedTabs() ? 'ptah-motion-enter' : ''"
                animate.leave="ptah-motion-leave"
              >
                <ptah-cron-scheduler-tab />
              </div>
            }
            @case ('gateway') {
              <div
                class="ptah-motion-panel px-3 py-6 sm:px-4 lg:py-8"
                [animate.enter]="hasSwitchedTabs() ? 'ptah-motion-enter' : ''"
                animate.leave="ptah-motion-leave"
              >
                <ptah-messaging-gateway-tab />
              </div>
            }
          }
        </div>
      </section>
    </div>
  `,
})
export class ThothShellComponent implements OnInit {
  private readonly appState = inject(AppStateManager);
  private readonly vscodeService = inject(VSCodeService);
  private readonly thothStatus = inject(ThothStatusService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly surfaceRouter = inject(SurfaceRouterService);
  private readonly viewMemory = inject(ThothViewMemoryService);

  private readonly routeTab = signal<ThothActiveTabId | null>(
    this.tabOfRoute(),
  );
  private readonly routeView = signal<string | null>(this.viewOfRoute());

  public readonly hasSwitchedTabs = signal(false);
  protected readonly viewSyncRevision = signal(0);
  private viewNavigationSeq = 0;
  /** Workspace that was active when the latest navigation started. */
  private navigationOrigin: {
    readonly id: number;
    readonly workspacePath: string | null;
  } | null = null;
  /**
   * A navigation that was pending when a workspace switch mounted this shell
   * again. The previous workspace started it, so its view is not recorded.
   */
  private readonly inheritedNavigationId = this.pendingNavigationIdAtMount();

  protected readonly RadioTowerIcon = RadioTower;
  protected readonly ArrowLeftIcon = ArrowLeft;

  protected readonly pillars = this.thothStatus.pillars;

  public constructor() {
    const doc = inject(DOCUMENT);
    const view = doc.defaultView;
    const reread = (): void => void this.thothStatus.refreshPaused();
    const onVisibility = (): void => {
      if (doc.visibilityState === 'visible') reread();
    };
    view?.addEventListener('focus', reread);
    doc.addEventListener('visibilitychange', onVisibility);
    inject(DestroyRef).onDestroy(() => {
      view?.removeEventListener('focus', reread);
      doc.removeEventListener('visibilitychange', onVisibility);
    });

    const seeded = this.routeTab();
    if (seeded !== null && this.router.currentNavigation() === null) {
      const rememberedTab = this.appState.thothActiveTab();
      const dest = resolveThothDestination(
        { tab: rememberedTab },
        {
          isRemoteClient: this.vscodeService.isRemoteClient,
          rememberedViews: this.viewMemory.viewsFor(
            this.currentWorkspacePath(),
          ),
        },
      );
      if (dest.tab !== seeded || this.router.url !== dest.path) {
        this.routeTab.set(dest.tab);
        this.routeView.set(dest.view);
        void this.surfaceRouter.navigateToSurface(
          THOTH_SURFACE_PATH,
          [...dest.commands],
          { replaceUrl: true },
        );
      }
    }

    this.router.events
      .pipe(
        filter(
          (event): event is NavigationStart => event instanceof NavigationStart,
        ),
        takeUntilDestroyed(),
      )
      .subscribe(({ id }) => {
        this.navigationOrigin = {
          id,
          workspacePath: this.currentWorkspacePath(),
        };
      });

    this.router.events
      .pipe(
        filter(
          (event): event is NavigationEnd => event instanceof NavigationEnd,
        ),
        takeUntilDestroyed(),
      )
      .subscribe((event) => {
        if (!this.isThothUrl(event.urlAfterRedirects)) return;
        const tab = this.tabOfRoute();
        if (tab === null) return;
        const rawView = this.viewOfRoute();
        if (
          tab === 'knowledge' &&
          rawView === 'library' &&
          this.vscodeService.isRemoteClient
        ) {
          void this.surfaceRouter.navigateToSurface(
            THOTH_SURFACE_PATH,
            ['knowledge', 'boards'],
            { replaceUrl: true },
          );
          return;
        }
        if (tab !== this.activeTab()) this.hasSwitchedTabs.set(true);
        this.routeTab.set(tab);
        this.routeView.set(rawView);
        if (this.startedInActiveWorkspace(event.id))
          this.recordViewFromRoute(tab, rawView);
        this.appState.setThothActiveTab(tab);
      });
  }

  public ngOnInit(): void {
    void this.thothStatus.refreshIfNeeded();
  }

  /** A tab's master switch flipped: update the sidebar "Paused" badge. */
  protected onPausedChange(): void {
    void this.thothStatus.refreshPaused();
  }

  /** Sync the Knowledge sidebar tile when the Boards list reloads or errors. */
  protected onKnowledgeBoardsChange(state: {
    readonly count: number | null;
    readonly error: boolean;
    readonly workspaceRoot: string | null;
  }): void {
    this.thothStatus.updateKnowledgeBoards?.(state);
  }

  /** Badge tone for a gateway platform's connection state. */
  protected badgeToneFor(
    state: ThothGatewayBadge,
  ): 'ok' | 'info' | 'err' | 'neutral' {
    switch (state) {
      case 'running':
        return 'ok';
      case 'enabled':
        return 'info';
      case 'error':
        return 'err';
      case 'disabled':
      default:
        return 'neutral';
    }
  }

  protected readonly tabs: readonly ThothTabSpec[] = [
    { id: 'memory', label: 'Memory', icon: Brain, electronOnly: true },
    { id: 'knowledge', label: 'Knowledge', icon: BookOpen, electronOnly: true },
    { id: 'skills', label: 'Skills', icon: Sparkles, electronOnly: true },
    { id: 'cron', label: 'Schedules', icon: CalendarClock, electronOnly: true },
    {
      id: 'gateway',
      label: 'Messaging',
      icon: MessagesSquare,
      electronOnly: true,
    },
  ];

  public readonly isElectron = computed(
    () => this.vscodeService.config()?.isElectron === true,
  );

  public readonly visibleTabs = computed(() => this.tabs);

  public readonly activeTab = computed<ThothActiveTabId>(
    () => this.routeTab() ?? this.appState.thothActiveTab(),
  );

  protected readonly isFullHeightTab = computed(
    () => this.activeTab() === 'memory' || this.activeTab() === 'knowledge',
  );

  protected readonly memoryView = computed<MemoryTabView>(() => {
    const dest = resolveThothDestination(
      {
        tab: 'memory',
        view: this.activeTab() === 'memory' ? this.routeView() : null,
      },
      {
        isRemoteClient: this.vscodeService.isRemoteClient,
        rememberedViews: this.viewMemory.viewsFor(this.currentWorkspacePath()),
      },
    );
    return isMemoryTabView(dest.view) ? dest.view : 'graph';
  });

  protected readonly knowledgeView = computed<KnowledgeTabView>(() => {
    const dest = resolveThothDestination(
      {
        tab: 'knowledge',
        view: this.activeTab() === 'knowledge' ? this.routeView() : null,
      },
      {
        isRemoteClient: this.vscodeService.isRemoteClient,
        rememberedViews: this.viewMemory.viewsFor(this.currentWorkspacePath()),
      },
    );
    return isKnowledgeTabView(dest.view) ? dest.view : 'boards';
  });

  protected readonly activeTabIndex = computed(() =>
    THOTH_TAB_IDS.indexOf(this.activeTab()),
  );

  public selectTab(tabId: ThothActiveTabId): void {
    if (tabId === this.activeTab()) return;
    const dest = resolveThothDestination(
      { tab: tabId },
      {
        isRemoteClient: this.vscodeService.isRemoteClient,
        rememberedViews: this.viewMemory.viewsFor(this.currentWorkspacePath()),
      },
    );
    void this.surfaceRouter.navigateToSurface(
      THOTH_SURFACE_PATH,
      [...dest.commands],
      { replaceUrl: true },
    );
    void this.thothStatus.refresh();
  }

  protected async onViewChange(
    tab: 'memory' | 'knowledge',
    view: MemoryTabView | KnowledgeTabView,
  ): Promise<void> {
    const seq = ++this.viewNavigationSeq;
    const dest = resolveThothDestination(
      { tab, view },
      { isRemoteClient: this.vscodeService.isRemoteClient },
    );
    const result = await this.surfaceRouter.navigateToSurface(
      THOTH_SURFACE_PATH,
      [...dest.commands],
      { replaceUrl: true },
    );
    if (
      seq === this.viewNavigationSeq &&
      result !== 'navigated' &&
      result !== 'already-there'
    ) {
      this.viewSyncRevision.update((n) => n + 1);
    }
  }

  public goBack(): void {
    this.appState.setCurrentView('chat');
  }

  private currentWorkspacePath(): string | null {
    return this.appState.workspaceInfo?.()?.path ?? null;
  }

  /**
   * While a navigation activates this shell, the Router already shows its final
   * URL. A pending navigation to another URL started before the mount.
   */
  private pendingNavigationIdAtMount(): number | null {
    const pending = this.router.currentNavigation();
    if (pending === null) return null;
    const activating =
      pending.finalUrl !== undefined &&
      this.router.serializeUrl(pending.finalUrl) === this.router.url;
    return activating ? null : pending.id;
  }

  private startedInActiveWorkspace(navigationId: number): boolean {
    if (navigationId === this.inheritedNavigationId) return false;
    const origin = this.navigationOrigin;
    // The navigation that activated this shell started before the mount.
    if (origin?.id !== navigationId) return true;
    return origin.workspacePath === this.currentWorkspacePath();
  }

  private tabOfRoute(): ThothActiveTabId | null {
    const tab = this.route.snapshot.firstChild?.paramMap.get('tab');
    return isThothTabId(tab) ? tab : null;
  }

  private viewOfRoute(): string | null {
    return this.route.snapshot.firstChild?.paramMap.get('view') ?? null;
  }

  private recordViewFromRoute(
    tab: ThothActiveTabId,
    view: string | null,
  ): void {
    const workspacePath = this.currentWorkspacePath();
    if (tab === 'memory' && isMemoryTabView(view)) {
      this.viewMemory.record(workspacePath, 'memory', view);
    } else if (tab === 'knowledge' && isKnowledgeTabView(view)) {
      this.viewMemory.record(workspacePath, 'knowledge', view);
      const rememberedMemory = this.viewMemory.viewsFor(workspacePath).memory;
      if (rememberedMemory === 'boards' || rememberedMemory === 'library') {
        this.viewMemory.clearTab(workspacePath, 'memory');
      }
    }
  }

  private isThothUrl(url: string): boolean {
    const segments =
      this.router.parseUrl(url).root.children[PRIMARY_OUTLET]?.segments;
    return segments?.[0]?.path === THOTH_SURFACE_PATH;
  }
}
