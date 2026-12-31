import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Injector,
  OnInit,
  booleanAttribute,
  computed,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
} from '@angular/core';
import {
  Activity,
  Brain,
  Clock,
  Code2,
  List,
  LucideAngularModule,
  Network,
} from 'lucide-angular';

import {
  AppStateManager,
  LoggingService,
  VSCodeService,
  injectWallClock,
} from '@ptah-extension/core';
import { WorkspaceIndexingService } from '@ptah-extension/workspace-indexing';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  formatRelative,
} from '@ptah-extension/ui';

import {
  MemoryStateService,
  type MemoryScopeFilter,
  type MemoryTierFilter,
} from '../services/memory-state.service';
import { MemoryDiagnosticsStateService } from '../services/memory-diagnostics-state.service';
import { MemoryGraphStateService } from '../services/memory-graph-state.service';
import { TimelineStateService } from '../services/timeline-state.service';
import { VecEmbedderRecoveryService } from '../services/vec-embedder-recovery.service';

import { MemoryPauseSwitchComponent } from './memory-pause-switch.component';
import { TimelineViewComponent } from './timeline-view.component';
import { MemoryIndexingBannerComponent } from './memory-indexing-banner.component';
import { MemoryStatsStripComponent } from './memory-stats-strip.component';
import { MemorySearchBarComponent } from './memory-search-bar.component';
import { MemoryEntryListComponent } from './memory-entry-list.component';
import {
  MemoryViewTabsComponent,
  type MemoryViewTab,
  type MemoryViewTabMeta,
} from './memory-view-tabs.component';
import { MemoryGraphViewComponent } from './graph/memory-graph-view.component';
import { MemoryCodePaneComponent } from './memory-code-pane.component';
import { MemoryHealthPaneComponent } from './memory-health-pane.component';

export type MemoryTabView = 'graph' | 'list' | 'timeline' | 'code' | 'health';

const SEARCH_DEBOUNCE_MS = 300;
const DAY_MS = 86_400_000;

/** Fixed purge failure sentences; the raw detail goes to the console log. */
export const PURGE_FAILED_MESSAGE =
  'Could not delete the matching memories. See the logs for details.';
export const PURGE_JUNK_FAILED_MESSAGE =
  'Could not clean the code-index junk. See the logs for details.';

@Component({
  selector: 'ptah-memory-curator-tab',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'flex min-h-0 min-w-0 flex-1 flex-col',
  },
  imports: [
    PtahButtonDirective,
    LucideAngularModule,
    MemoryPauseSwitchComponent,
    TimelineViewComponent,
    MemoryIndexingBannerComponent,
    MemoryStatsStripComponent,
    MemorySearchBarComponent,
    MemoryEntryListComponent,
    MemoryViewTabsComponent,
    PtahAlertComponent,
    MemoryGraphViewComponent,
    MemoryCodePaneComponent,
    MemoryHealthPaneComponent,
  ],
  template: `
    @if (!isElectron()) {
      <div
        class="flex flex-col items-center gap-2 px-6 py-16 text-center"
        role="status"
      >
        <lucide-angular
          [img]="BrainIcon"
          class="size-8 text-base-content-muted"
          aria-hidden="true"
        />
        <p class="text-sm font-medium">Memory lives in the desktop app</p>
        <p class="text-sm text-base-content-muted">
          Memory curation needs the local index and runs only in PtahCode
          desktop.
        </p>
        <a
          ptahButton
          variant="primary"
          class="mt-1"
          href="https://github.com/Hive-Academy/PtahCode/releases"
          target="_blank"
          rel="noopener noreferrer"
          >Download PtahCode desktop</a
        >
      </div>
    } @else {
      <div
        class="surface-1 [container-type:inline-size] flex min-h-0 min-w-0 flex-1 flex-col gap-2 rounded-xl p-[var(--ptah-space-3)] max-sm:gap-1 max-sm:rounded-none max-sm:px-2 max-sm:py-1"
        data-testid="thoth-section-memory"
      >
        <header
          class="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 max-sm:min-h-8 max-sm:gap-x-2 max-sm:gap-y-1"
        >
          <h1
            class="text-[length:var(--ptah-text-page-title-size)] leading-[var(--ptah-text-page-title-leading)] font-semibold text-base-content max-sm:leading-tight"
          >
            Memory
          </h1>
          <ptah-memory-pause-switch
            variant="inline"
            [showInlineError]="false"
            (pausedChange)="pausedChange.emit($event)"
          />
          <span class="flex-1"></span>
          <button
            type="button"
            ptahButton
            variant="ghost"
            size="xs"
            class="!text-sm max-sm:px-2 [@container(min-width:600px)]:hidden"
            [attr.aria-expanded]="statsOpen()"
            aria-controls="memory-stats-disclosure"
            data-testid="memory-stats-details-btn"
            (click)="statsOpen.set(!statsOpen())"
          >
            Details
          </button>
          @if (statsUnavailable()) {
            <p
              class="hidden text-sm text-base-content-muted [@container(min-width:600px)]:block [@container(max-width:899px)]:basis-full [@container(max-width:899px)]:h-8"
              data-testid="memory-stats-unavailable"
            >
              Statistics unavailable
            </p>
          } @else {
            <ptah-memory-stats-strip
              class="hidden [@container(min-width:600px)]:block [@container(max-width:899px)]:basis-full [@container(max-width:899px)]:h-8"
              [counts]="statCounts()"
              [lastCuratedLabel]="lastCuratedAtLabel()"
            />
          }
          @if (statsOpen()) {
            <div
              id="memory-stats-disclosure"
              class="basis-full [@container(min-width:600px)]:hidden"
            >
              @if (statsUnavailable()) {
                <p class="text-sm text-base-content-muted">
                  Statistics unavailable
                </p>
              } @else {
                <ptah-memory-stats-strip
                  [counts]="statCounts()"
                  [lastCuratedLabel]="lastCuratedAtLabel()"
                />
              }
            </div>
          }
        </header>

        @if (memorySwitchError(); as switchErr) {
          <ptah-alert
            class="block shrink-0 [&_.alert]:min-h-10 [&_.alert]:px-3 [&_.alert]:py-1.5 [&_.alert]:text-sm"
            tone="error"
            live="assertive"
          >
            <span data-testid="memory-pause-error">{{ switchErr }}</span>
          </ptah-alert>
        } @else if (memoryPaused()) {
          <ptah-alert
            class="block shrink-0 [&_.alert]:min-h-10 [&_.alert]:px-3 [&_.alert]:py-1.5 [&_.alert]:text-sm"
            tone="warning"
            data-testid="memory-paused-alert"
          >
            Memory is paused. Curation and new captures stop until you turn
            Memory on.
          </ptah-alert>
        }

        <ptah-memory-indexing-banner
          class="block shrink-0 space-y-2 empty:hidden"
          [state]="indexingUiState()"
          [hasWorkspace]="hasWorkspace()"
          [busy]="indexingBusy()"
          [actionMessage]="indexingActionMessage()"
          [canDismissStale]="canDismissStale"
          [showStateBanner]="
            !(hasRow1Alert() && indexingActionMessage() !== null)
          "
          (indexNow)="onIndexNow()"
          (resumeIndex)="onResumeIndex()"
          (cancelIndex)="onCancelIndex()"
          (dismissStale)="onDismissStale()"
        />

        <ptah-memory-view-tabs
          [tabs]="viewTabs()"
          [activeId]="activeView()"
          [routed]="routed()"
          [syncRevision]="syncRevision()"
          (tabSelected)="onSelectView($event)"
          ariaLabel="Memory views"
          [fill]="activeView() === 'graph'"
          [progressPercent]="indexingProgressPercent()"
          [progressIndeterminate]="indexingProgressIndeterminate()"
        >
          @switch (activeView()) {
            @case ('graph') {
              <ptah-memory-graph-view
                class="flex min-h-0 flex-1 flex-col"
                (openHealth)="onSelectView('health')"
              />
            }
            @case ('list') {
              <div class="space-y-4 p-3">
                <ptah-memory-search-bar
                  [searchValue]="searchInput()"
                  [tier]="tierFilter()"
                  [scope]="scopeFilter()"
                  (searchInput)="onSearchInput($event)"
                  (tierChange)="onTierChipClick($event)"
                  (scopeChange)="onScopeFilterChange($event)"
                />
                @if (error()) {
                  <ptah-alert tone="error" live="assertive">{{
                    error()
                  }}</ptah-alert>
                }
                <ptah-memory-entry-list
                  class="mt-1 block"
                  [entries]="filteredEntries()"
                  [loading]="loading()"
                  (pin)="onPin($event)"
                  (unpin)="onUnpin($event)"
                  (forget)="onForget($event)"
                />
              </div>
            }
            @case ('timeline') {
              <div class="p-3">
                <ptah-timeline-view />
              </div>
            }
            @case ('code') {
              <div class="p-3">
                <ptah-memory-code-pane />
              </div>
            }
            @case ('health') {
              <div class="p-3">
                <ptah-memory-health-pane />
              </div>
            }
          }
        </ptah-memory-view-tabs>
      </div>
    }
  `,
})
export class MemoryCuratorTabComponent implements OnInit {
  protected readonly state = inject(MemoryStateService);
  private readonly graphState = inject(MemoryGraphStateService);
  private readonly vscodeService = inject(VSCodeService);
  private readonly appState = inject(AppStateManager);
  private readonly indexingService = inject(WorkspaceIndexingService);
  private readonly timelineState = inject(TimelineStateService, {
    optional: true,
  });
  private readonly recoveryService = inject(VecEmbedderRecoveryService, {
    optional: true,
  });
  private readonly injector = inject(Injector);
  private readonly logger = inject(LoggingService);

  protected readonly BrainIcon = Brain;

  /**
   * Active view within the Memory page. Driven by the shell route
   * (`/thoth/memory/:view`) and updatable locally for standalone usage.
   */
  public readonly view = input<MemoryTabView>('graph');

  /** When true, `view` is driven by the settled route rather than local state. */
  public readonly routed = input(false, { transform: booleanAttribute });

  /** Incremented by the shell when a requested view navigation is canceled. */
  public readonly syncRevision = input(0);

  /** Emitted when the user picks a different Memory view. */
  public readonly viewChange = output<MemoryTabView>();

  protected readonly activeView = linkedSignal(() => this.view());

  /**
   * The Memory switch's committed value flipped (`true` = now paused). The
   * Thoth shell refreshes its sidebar badge on it.
   */
  public readonly pausedChange = output<boolean>();

  protected readonly statsOpen = signal(false);
  private readonly now = injectWallClock('coarse');

  protected readonly indexingUiState = this.indexingService.uiState;
  protected readonly indexingBusy = computed(() => {
    const kind = this.indexingUiState().kind;
    return (
      kind === 'indexing' || kind === 'loading' || this.indexingService.isBusy()
    );
  });
  protected readonly indexingActionMessage = this.indexingService.actionMessage;
  protected readonly canDismissStale = this.vscodeService.isAvailableRemotely(
    'indexing:dismissStale',
  );

  protected readonly indexingProgressPercent = computed<number | null>(() => {
    const ui = this.indexingUiState();
    return ui.kind === 'indexing' && ui.totalKnown ? ui.percent : null;
  });
  protected readonly indexingProgressIndeterminate = computed<boolean>(() => {
    const ui = this.indexingUiState();
    return ui.kind === 'indexing' && !ui.totalKnown;
  });

  public readonly isElectron = computed(
    () => this.vscodeService.config()?.isElectron === true,
  );
  // Electron only: the diagnostics state needs chat-state providers.
  private readonly diagnosticsState = computed(() =>
    this.isElectron() ? this.injector.get(MemoryDiagnosticsStateService) : null,
  );
  protected readonly memoryPaused = computed(
    () => this.diagnosticsState()?.memoryPaused() ?? false,
  );
  protected readonly memorySwitchError = computed(
    () => this.diagnosticsState()?.memorySwitchError() ?? null,
  );
  protected readonly hasRow1Alert = computed(
    () => this.memorySwitchError() !== null || this.memoryPaused(),
  );

  protected readonly searchInput = signal<string>('');

  protected readonly hasWorkspace = computed(() =>
    Boolean(this.appState.workspaceInfo()?.path),
  );
  protected readonly tierFilter = this.state.tierFilter;
  protected readonly scopeFilter = this.state.scopeFilter;
  protected readonly filteredEntries = this.state.filteredEntries;
  protected readonly loading = this.state.loading;
  protected readonly error = this.state.error;
  /** No partial counts and no "never" in the header after a failed stats read. */
  protected readonly statsUnavailable = computed(
    () => this.state.stats() === null && this.statsReadFailed(),
  );
  protected readonly statCounts = computed(() => {
    const remote = this.state.stats();
    if (remote) {
      return {
        core: remote.core,
        recall: remote.recall,
        archival: remote.archival,
        codeIndex: remote.codeIndex,
      };
    }
    const totals = this.state.totalsByTier();
    return {
      core: totals.core,
      recall: totals.recall,
      archival: totals.archival,
      codeIndex: totals.codeIndex,
    };
  });

  protected readonly lastCuratedAtLabel = computed(() => {
    const ts = this.state.stats()?.lastCuratedAt ?? null;
    if (ts === null) return 'never';
    // The coarse clock can be up to 30 s behind a run that just finished.
    return formatRelative(ts, Math.max(this.now(), ts)) || 'never';
  });

  protected readonly viewTabs = computed<readonly MemoryViewTab[]>(() => {
    const memoryMeta = this.memoryCountMeta();
    const timelineMeta = this.timelineMeta();
    const codeMeta = this.codeIndexMeta();
    const healthMeta = this.healthMeta();

    return [
      { id: 'graph', label: 'Graph', icon: Network, meta: memoryMeta },
      { id: 'list', label: 'List', icon: List, meta: memoryMeta },
      { id: 'timeline', label: 'Timeline', icon: Clock, meta: timelineMeta },
      {
        id: 'code',
        label: 'Code index',
        icon: Code2,
        separatorBefore: true,
        meta: codeMeta,
      },
      { id: 'health', label: 'Health', icon: Activity, meta: healthMeta },
    ];
  });

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private tierEffectInitialized = false;
  private scopeEffectInitialized = false;
  private indexingEffectInitialized = false;
  private lastWorkspacePath: string | null = null;

  public constructor() {
    effect(() => {
      this.state.tierFilter();
      if (!this.tierEffectInitialized) {
        this.tierEffectInitialized = true;
        return;
      }
      if (!this.isElectron()) return;
      void this.state.refresh();
    });
    effect(() => {
      this.state.scopeFilter();
      if (!this.scopeEffectInitialized) {
        this.scopeEffectInitialized = true;
        return;
      }
      if (!this.isElectron()) return;
      void this.state.refresh();
      void this.state.loadStats();
      void this.state.loadSymbols();
    });
    effect(() => {
      this.indexingService.completedAt();
      if (!this.indexingEffectInitialized) {
        this.indexingEffectInitialized = true;
        return;
      }
      untracked(() => {
        if (!this.isElectron()) return;
        void this.state.loadStats();
        void this.state.refresh();
        void this.state.loadSymbols();
        const root = this.appState.workspaceInfo()?.path;
        if (root) {
          void this.indexingService
            .loadStatus(root)
            .catch((error: unknown) => this.logStatusFailure(error));
        }
      });
    });
    this.lastWorkspacePath = this.appState.workspaceInfo()?.path ?? null;
    effect(() => {
      const path = this.appState.workspaceInfo()?.path ?? null;
      const prev = this.lastWorkspacePath;
      this.lastWorkspacePath = path;
      if (prev === path) return;
      untracked(() => this.onWorkspaceSwitch(path));
    });
    inject(DestroyRef).onDestroy(() => this.clearSearchDebounce());
  }

  private onWorkspaceSwitch(path: string | null): void {
    this.clearSearchDebounce();
    if (!this.isElectron()) return;
    // In 'all' scope the memory data is cross-workspace and identical
    // before/after a switch, so skip those round trips. Diagnostics and the
    // indexing status always belong to one workspace.
    if (this.state.scopeFilter() !== 'all') {
      this.state.invalidateStats?.();
      void this.state.loadStats();
      void this.state.refresh();
      void this.state.loadSymbols();
    }
    void this.diagnosticsState()?.refresh();
    if (path) {
      void this.indexingService
        .loadStatus(path)
        .catch((error: unknown) => this.logStatusFailure(error));
    }
  }

  private logStatusFailure(error: unknown): void {
    this.logger.debug('MemoryCuratorTab', 'indexing:getStatus failed', {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }

  public ngOnInit(): void {
    if (!this.isElectron()) return;
    void this.state.loadStats();
    void this.state.refresh();
    void this.state.loadSymbols();
    void this.diagnosticsState()?.refresh();
    void this.recoveryService?.prime();
    const root = this.appState.workspaceInfo()?.path;
    if (root) {
      void this.indexingService
        .loadStatus(root)
        .catch((error: unknown) => this.logStatusFailure(error));
    }
  }

  protected onSelectView(viewId: string): void {
    if (
      viewId === 'graph' ||
      viewId === 'list' ||
      viewId === 'timeline' ||
      viewId === 'code' ||
      viewId === 'health'
    ) {
      if (viewId === this.activeView()) return;
      if (!this.routed()) {
        this.activeView.set(viewId);
      }
      this.viewChange.emit(viewId);
    }
  }

  protected onIndexNow(): void {
    const root = this.appState.workspaceInfo()?.path;
    if (!root) return;
    void this.indexingService.start(root, false);
  }

  protected onResumeIndex(): void {
    const root = this.appState.workspaceInfo()?.path;
    if (!root) return;
    void this.indexingService.resume(root);
  }

  protected onCancelIndex(): void {
    const root = this.appState.workspaceInfo()?.path;
    if (!root) return;
    void this.indexingService.cancel(root);
  }

  protected onDismissStale(): void {
    const root = this.appState.workspaceInfo()?.path;
    if (!root) return;
    void this.indexingService.dismissStale(root);
  }

  protected onSearchInput(value: string): void {
    this.searchInput.set(value);
    this.clearSearchDebounce();
    this.debounceTimer = setTimeout(() => {
      void this.state.search(value);
      this.debounceTimer = null;
    }, SEARCH_DEBOUNCE_MS);
  }

  private clearSearchDebounce(): void {
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
  }

  protected onTierChipClick(tier: MemoryTierFilter): void {
    this.state.setTierFilter(tier);
  }

  protected onScopeFilterChange(scope: MemoryScopeFilter): void {
    this.state.setScopeFilter(scope);
  }

  protected onPin(id: string): void {
    void this.state.pin(id);
  }

  protected onUnpin(id: string): void {
    void this.state.unpin(id);
  }

  protected async onForget(id: string): Promise<void> {
    if (await this.state.forget(id)) this.graphState.removeNodes([id]);
  }

  private memoryCountMeta(): MemoryViewTabMeta {
    const stats = this.state.stats();
    if (stats !== null) {
      const total = stats.core + stats.recall + stats.archival;
      const text = total.toLocaleString('en-US');
      return { text, shortText: text };
    }
    return this.statsReadFailed()
      ? { text: 'Unavailable', shortText: 'Unavailable', state: 'err' }
      : { text: '—', shortText: '—' };
  }

  /** The latest stats read for this workspace and scope failed. */
  private statsReadFailed(): boolean {
    // Older test doubles have no statsStatus; they report failure via error().
    const status = this.state.statsStatus?.();
    return status ? status === 'error' : Boolean(this.state.error());
  }

  private timelineMeta(): MemoryViewTabMeta {
    const tl = this.timelineState;
    if (!tl) return { text: 'All time', shortText: 'All time' };
    if (tl.loading()) return { text: '—', shortText: '—' };
    if (tl.error() !== null) {
      return { text: 'Unavailable', shortText: 'Unavailable', state: 'err' };
    }
    if (tl.exhausted() && tl.rows().length === 0) {
      return { text: 'No events', shortText: 'No events' };
    }
    const range = tl.dateRange();
    if (range === null) {
      return { text: 'All time', shortText: 'All time' };
    }
    const text = formatTimelineRange(this.now(), range.fromMs, range.toMs);
    return { text, shortText: text };
  }

  private codeIndexMeta(): MemoryViewTabMeta | undefined {
    const ui = this.indexingUiState();
    const stats = this.state.stats();
    const statsFailed = this.statsUnavailable();
    const symbolCount =
      stats?.codeIndex ??
      (ui.kind === 'code-only-no-memory' ? ui.codeSymbolCount : null);
    // No count prefix without a count: never show "0 symbols" for a failed read.
    const prefixWith = (suffix: string): { prefix?: string } =>
      symbolCount !== null
        ? { prefix: `${symbolCount.toLocaleString('en-US')}${suffix}` }
        : {};
    const unavailable: MemoryViewTabMeta = {
      text: 'Unavailable',
      shortText: 'Unavailable',
      state: 'err',
      dot: true,
      testId: 'memory-stat-code-index',
    };

    switch (ui.kind) {
      case 'no-workspace':
        return undefined;
      case 'loading':
        return { text: '—', shortText: '—', testId: 'memory-stat-code-index' };
      case 'indexing': {
        const text = ui.totalKnown ? `Indexing ${ui.percent} %` : 'Indexing…';
        return {
          text,
          shortText: text,
          state: 'run',
          dot: true,
          testId: 'memory-stat-code-index',
        };
      }
      case 'paused':
        return {
          text: 'Index paused',
          shortText: 'Paused',
          state: 'warn',
          dot: true,
          testId: 'memory-stat-code-index',
        };
      case 'never-indexed':
        return {
          text: 'Not indexed',
          shortText: 'Not indexed',
          state: 'idle',
          dot: true,
          testId: 'memory-stat-code-index',
        };
      case 'stale':
        if (statsFailed) return unavailable;
        return {
          ...prefixWith(' · '),
          text: 'Out of date',
          shortText: 'Out of date',
          state: 'warn',
          dot: true,
          testId: 'memory-stat-code-index',
        };
      case 'error':
        return {
          text: 'Index error',
          shortText: 'Error',
          state: 'err',
          dot: true,
          testId: 'memory-stat-code-index',
        };
      case 'code-only-no-memory':
      case 'indexed':
        if (ui.kind === 'indexed' && statsFailed) return unavailable;
        return {
          ...prefixWith(' symbols · '),
          text: 'Indexed',
          shortText: 'Indexed',
          state: 'ok',
          dot: true,
          testId: 'memory-stat-code-index',
        };
    }
  }

  private healthMeta(): MemoryViewTabMeta {
    const diag = this.diagnosticsState();
    if (!diag) {
      return {
        text: 'Checking…',
        shortText: 'Checking…',
        state: 'idle',
        dot: true,
      };
    }
    const dbHealth = diag.dbHealth();
    const storage = diag.storage();
    // Only a failed load: a failed action (Run curator now, a trigger save)
    // does not mean the diagnostics could not be read.
    const err = diag.loadError();

    if (err !== null || (dbHealth?.countErrors?.length ?? 0) > 0) {
      return { text: 'Error', shortText: 'Error', state: 'err', dot: true };
    }
    if (dbHealth === null && storage === null) {
      return {
        text: 'Checking…',
        shortText: 'Checking…',
        state: 'idle',
        dot: true,
      };
    }

    const vec = this.recoveryService?.vecDiagnostic();
    const embedder = this.recoveryService?.embedderStatus();
    const vecDegraded =
      (vec !== null && vec !== undefined && !vec.ok) ||
      storage?.memoryLifecycle.lastNote === 'vec-unavailable' ||
      dbHealth?.coherent === false;
    const embedderDegraded =
      embedder !== null &&
      embedder !== undefined &&
      embedder.error !== undefined;
    const lastRunFailed =
      diag.lastRun()?.stats?.['outcome'] === 'failed' ||
      diag.lastManualRun()?.outcome === 'failed';
    const stuckStorage =
      (storage?.observations.stuckEligibleRows ?? 0) > 0 ||
      storage?.retention.healthVerdict === 'stalled' ||
      storage?.retention.healthVerdict === 'never-completed';

    if (vecDegraded || embedderDegraded || lastRunFailed || stuckStorage) {
      return { text: 'Check', shortText: 'Check', state: 'warn', dot: true };
    }
    return { text: 'OK', shortText: 'OK', state: 'ok', dot: true };
  }
}

function formatIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** The date inputs give UTC midnight of the calendar date that the user picks. */
function isToday(ms: number, nowMs: number): boolean {
  const now = new Date(nowMs);
  return (
    formatIsoDate(ms) ===
    formatIsoDate(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()))
  );
}

function formatTimelineRange(
  nowMs: number,
  fromMs?: number,
  toMs?: number,
): string {
  if (
    fromMs !== undefined &&
    toMs !== undefined &&
    Number.isFinite(fromMs) &&
    Number.isFinite(toMs) &&
    toMs >= fromMs
  ) {
    const days = Math.round((toMs - fromMs) / DAY_MS) + 1;
    if (isToday(toMs, nowMs) && (days === 7 || days === 30 || days === 91)) {
      return `Last ${days} days`;
    }
    return `${formatIsoDate(fromMs)} – ${formatIsoDate(toMs)}`;
  }
  if (fromMs !== undefined && Number.isFinite(fromMs)) {
    return `Since ${formatIsoDate(fromMs)}`;
  }
  if (toMs !== undefined && Number.isFinite(toMs)) {
    return `Until ${formatIsoDate(toMs)}`;
  }
  return 'All time';
}
