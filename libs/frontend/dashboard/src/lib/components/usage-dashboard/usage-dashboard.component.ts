/**
 * UsageDashboardComponent
 *
 * Smart container for the Usage tab of the analytics card (TASK_2026_707
 * PR 2, T3-Code-style): range segmented control (7/30/90 days), refresh, the
 * raw-token-cost summary with provider share rows, the daily stacked bar
 * chart with a cost/tokens toggle and not-yet-recorded day markers, the
 * source status notes (actionable list, collapsed notes), the KPI strip, the full-width cost-quality
 * row, the model/day breakdown table and the top sessions table.
 *
 * Data flow: `AnalyticsUsageStore` owns the RPC request, range and
 * loading/error state; this component folds the summary through the pure
 * `buildUsageViewModel` inside a `computed` and hands the pieces to
 * presentational children. An effect reloads when the workspace changes;
 * destroying the component cancels the request in flight.
 */
import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
} from '@angular/core';
import { ModelStateService } from '@ptah-extension/core';
import { AnalyticsUsageStore } from '../../services/analytics-usage.store';
import { dailyTotals, downsample } from './usage-trend';
import { buildUsageViewModel, type UsageViewModel } from './usage-summary.view-model';
import { FolderGit2, LucideAngularModule } from 'lucide-angular';
import {
  formatChartUsd,
  formatCompactTokens,
  formatCount,
  formatTableUsd,
} from './usage-formatting';
import {
  StackedBarChartComponent,
  type StackedBarSeries,
} from './stacked-bar-chart.component';
import { UsageCostDonutComponent } from './usage-cost-donut.component';
import { UsageCostSummaryComponent } from './usage-cost-summary.component';
import { UsageKpiStripComponent } from './usage-kpi-strip.component';
import { UsageBreakdownTableComponent } from './usage-breakdown-table.component';
import { UsageCostQualityComponent } from './usage-cost-quality.component';
import { UsageTopSessionsComponent } from './usage-top-sessions.component';
import { UsageWorktreeListComponent } from './usage-worktree-list.component';
import {
  PtahBadgeDirective, PtahButtonDirective, PtahSectionHeaderComponent, PtahStatePanelComponent, PtahSurfaceDirective,
  PtahTooltipDirective,
} from '@ptah-extension/ui';

@Component({
  selector: 'ptah-usage-dashboard',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    StackedBarChartComponent,
    UsageCostDonutComponent,
    UsageCostSummaryComponent,
    UsageKpiStripComponent,
    UsageBreakdownTableComponent,
    UsageCostQualityComponent,
    UsageTopSessionsComponent,
    UsageWorktreeListComponent,
    LucideAngularModule,
    PtahButtonDirective,
    PtahBadgeDirective,
    PtahSectionHeaderComponent,
    PtahStatePanelComponent,
    PtahSurfaceDirective,
    PtahTooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './usage-dashboard.component.html',
  // The cards follow the page width (container), not the viewport.
  // Below 960 px: one column; the cost share card puts the donut beside the
  // provider list from 560. From 960: two independent stacks, 2fr / at least
  // 22rem. From 1650: three columns, and the repositories span all of them.
  // Cards keep their natural height. Only the two charts (daily usage and the
  // cost share donut) absorb the height difference between the columns.
  styles: [`
    .usage-dashboard { container-type: inline-size; }
    .usage-chart-fill { flex: 1 1 auto; min-height: 220px; }
    .usage-cards,
    .usage-stack { display: flex; min-width: 0; flex-direction: column; gap: var(--ptah-gap-field); }
    .usage-stack--daily { flex: 1 1 auto; }
    .usage-stack--daily > section { flex: 1 1 auto; }
    @container (min-width: 560px) and (max-width: 959.9px) {
      .usage-share-body { flex-direction: row; }
      .usage-share-body > * { flex: 1 1 0; }
    }
    @container (min-width: 960px) {
      .usage-cards--split { display: grid; grid-template-columns: minmax(0, 2fr) minmax(22rem, 1fr); }
      .usage-share { flex: 1 1 auto; }
      /* The donut and the provider rows share the free height of the card. */
      .usage-share-body > * { display: flex; flex: 1 1 auto; flex-direction: column; }
      .usage-share-body ptah-usage-cost-donut,
      .usage-share-body ptah-usage-cost-summary { flex: 1 1 auto; }
      /* No repositories below the cost share: the tables take the next line. */
      .usage-cards--no-repos > .usage-stack--tables { grid-column: 1 / -1; }
    }
    @container (min-width: 1200px) {
      .usage-cards:not(.usage-cards--split) .usage-repo-grid-multi {
        grid-template-columns: repeat(auto-fit, minmax(26rem, 1fr));
      }
    }
    @container (min-width: 1650px) {
      .usage-cards--split { grid-template-columns: minmax(0, 5fr) minmax(0, 4.4fr) minmax(20rem, 2.6fr); }
      .usage-cards--split > .usage-stack--main,
      .usage-cards--split > .usage-stack--side { display: contents; }
      .usage-cards--no-repos { grid-template-columns: minmax(0, 5fr) minmax(20rem, 2.6fr) minmax(0, 4.4fr); }
      .usage-cards--no-repos > .usage-stack--tables { grid-column: auto; }
      .usage-cards--split .usage-repositories { grid-column: 1 / -1; }
      .usage-repo-grid-multi { grid-template-columns: repeat(auto-fit, minmax(26rem, 1fr)); }
    }
  `],
})
export class UsageDashboardComponent {
  private readonly usageStore = inject(AnalyticsUsageStore);
  private readonly modelState = inject(ModelStateService);

  protected readonly range = this.usageStore.range;
  protected readonly isLoading = this.usageStore.isLoading;
  protected readonly loadError = this.usageStore.loadError;
  /** True while a same-scope refresh runs and the old summary stays visible. */
  protected readonly isStale = this.usageStore.isSummaryStale;
  protected readonly summaryGeneratedAt = computed(() => this.usageStore.summary()?.generatedAt ?? '');

  /** Folded summary; `null` while nothing has loaded. */
  protected readonly viewModel = computed<UsageViewModel | null>(() =>
    buildUsageViewModel(
      this.usageStore.summary(),
      this.modelState.availableModels(),
    ),
  );

  /**
   * Partial-badge tooltip: the actionable sources with their plain reasons.
   * Informational caveats never reach it, so a healthy state has no badge.
   */
  protected readonly sourceTip = computed(() =>
    (this.viewModel()?.actionableSources ?? [])
      .map((note) => `${note.displayName}: ${note.text}`)
      .join('; '),
  );

  /** KPI change against the previous equal range; null parts hide the line. */
  protected readonly kpiDeltas = this.usageStore.kpiDeltas;

  /** Daily totals for the KPI sparklines, at most 12 points. */
  protected readonly costTrend = computed(() =>
    downsample(dailyTotals((this.viewModel()?.providerSeries ?? []).map((p) => p.costValues))),
  );
  protected readonly tokenTrend = computed(() =>
    downsample(dailyTotals((this.viewModel()?.providerSeries ?? []).map((p) => p.tokenValues))),
  );

  protected readonly partialBadgeFocused = signal(false);

  protected readonly repositoryIcon = FolderGit2;
  protected readonly formatCount = formatCount;
  protected readonly formatCompactTokens = formatCompactTokens;

  protected readonly chartMode = signal<'cost' | 'tokens'>('cost');

  protected readonly chartSeries = computed<readonly StackedBarSeries[]>(
    () => {
      const vm = this.viewModel();
      if (!vm) return [];
      const mode = this.chartMode();
      return vm.providerSeries.map((provider) => ({
        id: provider.providerId,
        label: provider.displayName,
        color: provider.accent,
        values: mode === 'cost' ? provider.costValues : provider.tokenValues,
      }));
    },
  );

  protected readonly chartValueFormat = computed<(value: number) => string>(
    () => (this.chartMode() === 'cost' ? formatChartUsd : formatCompactTokens),
  );

  /** Precise values for the focused-day readout and per-day labels. */
  protected readonly chartDetailFormat = computed<(value: number) => string>(
    () => (this.chartMode() === 'cost' ? formatTableUsd : formatCount),
  );

  /**
   * Per day: the plotted cost is a lower bound because the day has unpriced
   * facts. Token counts are always known, so token mode passes no flags.
   */
  protected readonly chartUnknownDays = computed<readonly boolean[]>(() => {
    const vm = this.viewModel();
    if (!vm || this.chartMode() === 'tokens') return [];
    return vm.dayCostUnknown;
  });

  constructor() {
    effect(() => {
      this.usageStore.workspacePath();
      untracked(() => void this.usageStore.load());
    });
    // While the view is open, `usage:ledgerChanged` re-reads the summary.
    const detach = this.usageStore.attachView();
    inject(DestroyRef).onDestroy(() => {
      detach();
      this.usageStore.cancelLoad();
    });
  }

  protected retry(): void {
    this.usageStore.refresh();
  }

  protected setChartMode(mode: 'cost' | 'tokens'): void {
    this.chartMode.set(mode);
  }
}
