/**
 * UsageDashboardComponent, StackedBarChartComponent and AnalyticsUsageStore
 * — the Usage tab over a fake RPC client: the default 30-day mount request,
 * the rendered fold (total, provider shares, KPIs, breakdown, quality),
 * honest rendering of unpriced and partial data, range switching with a
 * stale-response guard, error/empty states, the cost/tokens chart toggle and
 * the chart's keyboard-accessible day columns.
 */
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal, type WritableSignal } from '@angular/core';
import {
  AppStateManager,
  ClaudeRpcService,
  ModelStateService,
  RpcResult,
} from '@ptah-extension/core';
import type { UsageFact } from '@ptah-extension/shared';

import { UsageDashboardComponent } from './usage-dashboard.component';
import { StackedBarChartComponent } from './stacked-bar-chart.component';
import { AnalyticsUsageStore } from '../../services/analytics-usage.store';
import {
  FakeRpc,
  answerUsage,
  flush,
  mainUsageCalls,
  usageFact,
  usageSummary,
} from '../../services/dashboard-rpc.testing';

const factSonnetDay18: UsageFact = usageFact({
  inputUncachedTokens: 1000,
  cacheReadTokens: 500,
  cacheWriteTokens: 200,
  outputTokens: 300,
  costUsd: 2,
  cacheSavingsUsd: 1.5,
});
const factOpusDay19: UsageFact = usageFact({
  day: '2026-10-19',
  modelId: 'claude-opus-4-6',
  inputUncachedTokens: 100,
  outputTokens: 100,
  costUsd: 3,
  cacheSavingsUsd: 0.5,
});
const factQwenDay19: UsageFact = usageFact({
  day: '2026-10-19',
  providerId: 'opencode',
  modelId: 'qwen3-coder',
  sourceId: 'opencode-ledger',
  inputUncachedTokens: 700,
  outputTokens: 300,
  costUsd: null,
  costSource: 'unpriced',
});

describe('UsageDashboardComponent', () => {
  let rpc: FakeRpc;
  let fixture: ComponentFixture<UsageDashboardComponent>;

  beforeEach(() => {
    rpc = new FakeRpc();
    TestBed.configureTestingModule({
      imports: [UsageDashboardComponent],
      providers: [
        { provide: ClaudeRpcService, useValue: rpc },
        {
          provide: AppStateManager,
          useValue: { workspaceInfo: signal({ path: '/ws/a' }) },
        },
        {
          provide: ModelStateService,
          useValue: {
            availableModels: signal([
              { id: 'claude-opus-4-6', name: 'Claude Opus 4.6' },
            ]),
          },
        },
      ],
    });
    fixture = TestBed.createComponent(UsageDashboardComponent);
    fixture.detectChanges();
  });

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (testId: string): string | null =>
    el().querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ??
    null;
  const count = (selector: string): number =>
    el().querySelectorAll(selector).length;
  const usageCall = (i = 0) => mainUsageCalls(rpc)[i]!;

  async function settle(): Promise<void> {
    await flush();
    fixture.detectChanges();
  }

  function clickButton(label: string): void {
    const button = Array.from(el().querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === label,
    );
    (button as HTMLButtonElement).click();
    fixture.detectChanges();
  }

  it('requests the default 30-day summary for the open workspace on mount', () => {
    expect(usageCall(0).params).toEqual({ range: 30, workspace: '/ws/a' });
    expect(
      el().querySelector('[aria-label="Loading usage"]'),
    ).not.toBeNull();
  });

  it('keeps the DOM order of the columns: daily usage, tables, cost share, repositories', async () => {
    answerUsage(usageCall(0), {
      ...usageSummary([factOpusDay19]),
      repositories: [{ repositoryId: 'repo-a', worktreePaths: [],
        inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0,
        knownCostMicroUsd: 250000, hasUnknownTokens: false }],
    });
    await settle();
    const ids = ['usage-chart', 'usage-cost-quality', 'usage-breakdown', 'usage-top-sessions', 'usage-cost-share', 'usage-repositories'];
    const found = Array.from(el().querySelectorAll('[data-testid]'))
      .map((node) => node.getAttribute('data-testid') ?? '')
      .filter((id) => ids.includes(id));
    expect(found).toEqual(ids);
  });

  it('shows repository totals, a collapsed worktree count and unknown coverage', async () => {
    answerUsage(usageCall(0), {
      ...usageSummary([]),
      repositories: [{ repositoryId: 'repo-a', worktreePaths: ['/ws/a/tree'],
        inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0,
        knownCostMicroUsd: 250000, hasUnknownTokens: true }],
    });
    await settle();
    // The section renders without any usage facts.
    expect(el().querySelector('[data-testid="usage-empty"]')).not.toBeNull();
    expect(el().querySelector('[data-testid="usage-repositories"]')?.getAttribute('aria-label'))
      .toBe('Repository usage');
    expect(text('usage-repository-name')).toBe('repo-a');
    expect(text('usage-repository-tokens')).toContain('Recorded tokens');
    expect(text('usage-repository-tokens')).toContain('15');
    expect(text('usage-repository-token-count')).toBe('15');
    expect(text('usage-repository-cost')).toContain('Known cost');
    expect(text('usage-repository-cost')).toContain('$0.25');
    const partial = el().querySelector('[data-testid="usage-repository-partial"]')!;
    expect(partial.getAttribute('title')).toBe('Partial cost (known priced rows only)');
    expect(partial.textContent).toContain('cost (known priced rows only)');
    // The coverage sentence stays visible text, not only a tooltip.
    expect(text('usage-repository-coverage')).toBe('Token coverage incomplete; some usage is unknown.');
    // The full id is keyboard-reachable (focusable tooltip host) and screen-reader text,
    // not a second visible line; a unique name gets no parent-folder detail.
    expect(el().querySelector<HTMLElement>('[data-testid="usage-repository-name"]')?.tabIndex).toBe(0);
    expect(el().querySelector('[data-testid="usage-repository-id"]')?.classList).toContain('sr-only');
    expect(text('usage-repository-id')).toBe(', repo-a');
    expect(el().querySelector('[data-testid="usage-repository-detail"]')).toBeNull();
    // Worktrees start as a collapsed count (AC 2.2); expanding shows the row.
    const toggle = el().querySelector<HTMLButtonElement>('[data-testid="usage-repository"] [data-testid="usage-worktrees-toggle"]')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.textContent?.trim()).toBe('1 worktree');
    expect(el().querySelector('[data-testid="usage-worktrees-panel"]')).toBeNull();
    toggle.click();
    fixture.detectChanges();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    const panel = el().querySelector('[data-testid="usage-worktrees-panel"]')!;
    expect(panel.id).toBe(toggle.getAttribute('aria-controls'));
    const row = panel.querySelector('[data-testid="usage-worktree-row"]');
    expect(row?.querySelector('[data-testid="usage-worktree-name"]')?.textContent?.trim()).toBe('tree');
    expect(row?.querySelector('[data-testid="usage-worktree-path"]')?.textContent?.trim()).toBe(', /ws/a/tree');
  });

  it('pages cost-sorted worktree totals and keeps the expanded page across a refresh', async () => {
    // 24 stored paths, two of them the same worktree with `/` vs `\`.
    const worktrees = Array.from({ length: 23 }, (_, i) => ({
      path: `C:\\projects\\app\\.claude-worktrees\\task-${String(i + 1).padStart(2, '0')}`,
      inputTokens: 1000 * (i + 1), outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0,
      knownCostMicroUsd: 10_000 * (i + 1), hasUnknownTokens: false,
    }));
    worktrees.push({ ...worktrees[0]!, path: 'C:/projects/app/.claude-worktrees/task-01' });
    const summary = {
      ...usageSummary([factSonnetDay18]),
      repositories: [{ repositoryId: 'C:\\projects\\app\\.git', worktreePaths: worktrees.map((w) => w.path),
        inputTokens: 300_000, outputTokens: 2_400, cacheReadTokens: 0, cacheWriteTokens: 0,
        knownCostMicroUsd: 2_900_000, hasUnknownTokens: false, worktrees, worktreeCount: 23 }],
    };
    answerUsage(usageCall(0), summary);
    await settle();

    expect(text('usage-repository-name')).toBe('app');
    const toggle = (): HTMLButtonElement =>
      el().querySelector<HTMLButtonElement>('[data-testid="usage-worktrees-toggle"]')!;
    expect(toggle().textContent?.trim()).toBe('23 worktrees');
    // Collapsed: no rows render, whatever the worktree count.
    expect(count('[data-testid="usage-worktree-row"]')).toBe(0);

    // Native buttons: Enter/Space activate them and Tab reaches them.
    expect(toggle().tagName).toBe('BUTTON');
    expect(toggle().type).toBe('button');
    toggle().click();
    fixture.detectChanges();
    const labels = (): string[] =>
      Array.from(el().querySelectorAll('[data-testid="usage-worktree-name"]'))
        .map((span) => span.textContent?.trim() ?? '');
    expect(labels()).toHaveLength(10);
    // Highest known cost first; the duplicate separator form is merged.
    expect(labels()[0]).toBe('task-23');
    expect(labels()).not.toContain('task-01');
    expect(text('usage-worktrees-range')).toBe('Showing 1-10 of 23');
    const prev = (): HTMLButtonElement => el().querySelector<HTMLButtonElement>('[data-testid="usage-worktrees-prev"]')!;
    const next = (): HTMLButtonElement => el().querySelector<HTMLButtonElement>('[data-testid="usage-worktrees-next"]')!;
    expect(prev().disabled).toBe(true);
    expect(prev().getAttribute('aria-label')).toBe('Previous worktrees page');
    next().click();
    fixture.detectChanges();
    expect(text('usage-worktrees-range')).toBe('Showing 11-20 of 23');
    expect(labels()[0]).toBe('task-13');

    // A same-scope refresh keeps the card instance (track repositoryId), so
    // the list stays expanded on the chosen page.
    TestBed.inject(AnalyticsUsageStore).refresh();
    fixture.detectChanges();
    answerUsage(usageCall(1), summary);
    await settle();
    expect(toggle().getAttribute('aria-expanded')).toBe('true');
    expect(text('usage-worktrees-range')).toBe('Showing 11-20 of 23');
    next().click();
    fixture.detectChanges();
    expect(text('usage-worktrees-range')).toBe('Showing 21-23 of 23');
    expect(next().disabled).toBe(true);
    expect(labels()).toContain('task-01');
  });

  it('states the true worktree total and why per-worktree totals are missing', async () => {
    answerUsage(usageCall(0), {
      ...usageSummary([]),
      repositories: [{ repositoryId: '/srv/mono/.git',
        worktreePaths: ['/srv/mono', '/srv/mono-wt/a', '/srv/mono-wt/b'],
        inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0,
        knownCostMicroUsd: null, hasUnknownTokens: false,
        worktreeCount: 1200, worktreeTotalsUnavailableReason: 'stopped after the 2 s time budget' }],
    });
    await settle();
    // Collapsed, the toggle already says the list is cut and totals are missing.
    expect(text('usage-worktrees-toggle').replace(/\s+/g, ' ')).toBe('1,200 worktrees (3 listed, totals unavailable)');
    el().querySelector<HTMLButtonElement>('[data-testid="usage-worktrees-toggle"]')?.click();
    fixture.detectChanges();
    expect(text('usage-worktrees-capped')).toBe('Only 3 of 1,200 worktree paths are listed.');
    expect(text('usage-worktrees-unavailable').replace(/\s+/g, ' '))
      .toBe('Worktree totals unavailable: stopped after the 2 s time budget');
    expect(count('[data-testid="usage-worktree-row"]')).toBe(3);
    // Paths only: no token or cost cells without per-worktree totals.
    expect(count('[data-testid="usage-worktree-cost"]')).toBe(0);
  });

  it('shows repository cost above the workspace total with the repository valuation reason', async () => {
    answerUsage(usageCall(0), {
      ...usageSummary([factSonnetDay18]),
      repositories: [{ repositoryId: '/work/ptah-extension.git', worktreePaths: [],
        inputTokens: 1000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0,
        knownCostMicroUsd: 3500000, hasUnknownTokens: false,
        valuationPartialReason: 'Other worktree valuation reached its row limit' }],
    });
    await settle();
    expect(text('usage-repository-name')).toBe('ptah-extension');
    // The raw id is screen-reader text and a focus tooltip, never a visible line.
    expect(text('usage-repository-id')).toBe(', /work/ptah-extension.git');
    const visible = el().querySelector('[data-testid="usage-repository"]')?.cloneNode(true) as HTMLElement;
    visible.querySelectorAll('.sr-only').forEach((node) => node.remove());
    expect(visible.textContent).not.toContain('/work/ptah-extension.git');
    expect(text('usage-repository-cost')).toContain('$3.50');
    expect(text('usage-repository-token-count')).toBe('1,200');
    expect(text('usage-repository-valuation-reason')).toBe('Other worktree valuation reached its row limit');
    expect(el().querySelector('[data-testid="usage-repository-share"]')).toBeNull();
    expect(text('usage-repository-cost')).not.toContain('$2.00');
    expect(el().querySelector('[data-testid="usage-repository-coverage"]')).toBeNull();
    // No worktrees: the section is absent, not an empty "0 worktrees" toggle.
    expect(el().querySelector('[data-testid="usage-worktrees"]')).toBeNull();
  });

  it('renders session counts and a compact priced and unpriced top sessions table', async () => {
    const base = usageSummary([factSonnetDay18]);
    answerUsage(usageCall(0), {
      ...base, sessionCount: 2, messageCount: 3, subagentCount: 1,
      topSessions: [
        { sessionId: 's1', title: 'Long descriptive session title', providerId: 'anthropic', modelId: 'claude-opus-4-6', costUsd: 2, unpriced: true, tokens: 1000, messageCount: 2, subagentCount: 1, lastActive: '2026-10-20T00:00:00.000Z' },
        { sessionId: 's2', title: 'Unknown cost session', providerId: 'opencode', modelId: 'qwen', costUsd: null, unpriced: true, tokens: 500, messageCount: 1, subagentCount: 0, lastActive: '2026-10-19T00:00:00.000Z' },
      ],
    });
    await settle();
    const table = el().querySelector('[data-testid="usage-top-sessions"]');
    expect(table?.textContent).toContain('≥ $2.00');
    expect(table?.textContent).toContain('Unpriced');
    expect(table?.textContent).toContain('Claude Opus 4.6');
    expect(table?.querySelector('[title="claude-opus-4-6"]')).not.toBeNull();
    expect(table?.querySelector('td[title="Long descriptive session title"]')).not.toBeNull();
    const headers = Array.from(table?.querySelectorAll('thead th') ?? []);
    expect(headers.map((th) => th.textContent?.trim())).toEqual([
      '#Rank', 'Session', 'Model', 'Cost', 'Tokens', 'Last active',
    ]);
    expect(headers.every((th) => th.getAttribute('scope') === 'col')).toBe(true);
    const sessionRows = table?.querySelectorAll('[data-testid="usage-session-row"]') ?? [];
    expect(sessionRows).toHaveLength(2);
    expect(sessionRows[0].querySelector('td')?.textContent?.trim()).toBe('1');
    expect(
      table?.querySelector('td[title="2026-10-20T00:00:00.000Z"]')?.textContent?.trim(),
    ).toMatch(/ago$|^Just now$/);
    const costBars = Array.from(
      table?.querySelectorAll('[data-testid="usage-session-cost-bar"]') ?? [],
    );
    expect(costBars).toHaveLength(2);
    expect(costBars.every((bar) => bar.getAttribute('aria-hidden') === 'true')).toBe(true);
    expect(costBars.map((bar) => (bar.firstElementChild as HTMLElement | null)?.style.width))
      .toEqual(['100%', '0%']);
    expect(text('usage-kpis')).toContain('Subagents1');
  });

  it('renders the folded summary: total, provider shares, KPIs, breakdown and quality', async () => {
    answerUsage(usageCall(0), usageSummary([
      factSonnetDay18,
      factOpusDay19,
      factQwenDay19,
    ]));
    await settle();

    expect(text('usage-date-span')).toBe('Oct 18 – Oct 20, 2026');
    // One fact is unpriced: the total is a known lower bound, never a
    // complete-looking total, and the tooltip names the unpriced facts.
    expect(text('usage-total-cost')).toBe('≥ $5.00');
    expect(
      el().querySelector('[data-testid="usage-total-cost"]')?.getAttribute('title'),
    ).toContain('1 fact unpriced, 1K tokens');
    expect(el().textContent).not.toContain('$9.00');

    const rows = Array.from(
      el().querySelectorAll('[data-testid="usage-provider-row"]'),
    );
    expect(rows).toHaveLength(2);
    expect(rows[0].getAttribute('data-provider')).toBe('anthropic');
    expect(rows[0].textContent).toContain('$5.00');
    // The denominator is the known priced cost only — the label says so.
    expect(rows[0].textContent).toContain('100% of known cost');
    expect(rows[1].getAttribute('data-provider')).toBe('opencode');
    // Unpriced spend renders as an em dash, never as $0.
    expect(rows[1].textContent).toContain('—');
    expect(rows[1].textContent).not.toContain('$0');

    expect(text('usage-kpi-processed')).toContain('3.2K');
    expect(el().querySelector('[data-testid="usage-kpis"]')?.getAttribute('aria-label'))
      .toBe('Usage totals for the selected range');
    const processed = el().querySelector('[data-testid="usage-kpi-processed"]')!;
    expect(processed.querySelector('[data-testid="usage-kpi-output"]')?.textContent).toContain('Output 700 tokens');
    expect(el().querySelectorAll('[data-testid="usage-kpis"] > div')).toHaveLength(6);
    const content = el().querySelector('[data-testid="usage-content"]')!;
    const kpi = content.querySelector('[data-testid="usage-kpis"]')!;
    // Charts and tables are rows after the projected plan limits.
    const chart = el().querySelector('[data-testid="usage-chart-row"] [data-testid="usage-chart"]')!;
    const share = el().querySelector('[data-testid="usage-cost-share"] [data-testid="usage-cost-donut"]')!;
    const breakdown = el().querySelector('[data-testid="usage-table-row"] [data-testid="usage-breakdown"]')!;
    expect(kpi.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(chart.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(share.compareDocumentPosition(breakdown) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Cost quality follows the daily usage in the same column.
    const quality = el().querySelector('[data-testid="usage-chart-row"] [data-testid="usage-cost-quality"]');
    if (!quality) throw new Error('cost quality is not below the daily usage');
    expect(chart.compareDocumentPosition(quality) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(quality.compareDocumentPosition(share) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Without repositories the tables come after the cost share.
    expect(el().querySelector('[data-testid="usage-repositories"]')).toBeNull();
    expect(el().querySelectorAll('[data-testid="usage-breakdown"]')).toHaveLength(1);
    // The tables sit on their own surface, not on the bare page background.
    expect(breakdown.hasAttribute('data-ptah-surface')).toBe(true);
    expect(el().querySelector('[data-testid="usage-top-sessions"]')?.hasAttribute('data-ptah-surface')).toBe(true);
    // Mixed savings: the known sum renders as a lower bound, never zero.
    expect(text('usage-kpi-cost')).toContain('a lower bound');
    expect(
      el()
        .querySelector('[data-testid="usage-total-cost"]')
        ?.getAttribute('title'),
    ).toContain('Cache savings ≥ $2.00');
    expect(text('usage-quality-savings')).toContain('≥ $2.00');
    expect(text('usage-quality-unpriced')).toContain('31.3%');
    expect(text('usage-quality-reported')).toContain('68.8%');

    const modelRows = Array.from(
      el().querySelectorAll('[data-testid="usage-model-row"]'),
    );
    expect(modelRows).toHaveLength(3);
    expect(modelRows[0].textContent).toContain('Claude Opus 4.6');
    expect(modelRows[0].textContent).toContain('$3.00');
    expect(rows[0].querySelector('ptah-provider-mark')?.getAttribute('size')).toBe('sm');
    expect(el().querySelector('[data-testid="usage-donut-svg"]')?.getAttribute('aria-label'))
      .toContain('Unpriced usage excluded from arcs');
    expect(el().querySelectorAll('[data-testid="usage-donut-arc"]')).toHaveLength(1);
    expect(text('usage-cost-donut')).toContain('unpriced');
    clickButton('Model');
    expect(el().querySelectorAll('[data-testid="usage-donut-arc"]')).toHaveLength(2);
    expect(el().querySelector('[aria-label="Cost share view"] [aria-pressed="true"]')?.textContent).toContain('Model');
  });

  it('shows the savings multiple when cost and savings are both fully known', async () => {
    answerUsage(
      usageCall(0),
      usageSummary([
        { ...factSonnetDay18, cacheSavingsUsd: 1.5 },
        { ...factOpusDay19, cacheSavingsUsd: 0.5 },
        {
          ...factQwenDay19,
          costUsd: 1,
          costSource: 'model-priced',
          cacheSavingsUsd: 0.4,
        },
      ]),
    );
    await settle();

    // Every fact is priced and reports savings: 6 raw + 2.4 saved → 1.4x.
    expect(text('usage-total-cost')).toBe('$6.00');
    expect(text('usage-kpi-cost')).toContain('Cost before cache savings: 1.4x raw cost');
    expect(el().querySelector('[data-testid="usage-total-cost"]')?.getAttribute('title')).toContain('Cache savings $2.40');
  });

  it('puts incomplete source reasons in the focusable partial badge', async () => {
    answerUsage(
      usageCall(0),
      usageSummary([factSonnetDay18], {
        sources: [
          {
            sourceId: 'claude-ledger',
            status: 'partial',
            reason: 'one malformed line',
          },
          {
            sourceId: 'antigravity',
            status: 'unavailable',
            reason: 'no dated history',
          },
        ],
      }),
    );
    await settle();

    expect(count('[data-testid="usage-partial-badge"]')).toBe(1);
    const badge = el().querySelector<HTMLButtonElement>('[data-testid="usage-partial-badge"]');
    const description = el().querySelector(`#${badge?.getAttribute('aria-describedby')}`);
    expect(description?.textContent).toContain('Antigravity: no dated history');
    expect(description?.textContent).toContain('Claude: one malformed line');
    badge?.dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    expect(badge?.classList).toContain('tooltip-open');
    badge?.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(badge?.classList).not.toContain('tooltip-open');
    // The same reasons are also a visible list, not only a tooltip (AC 3.3).
    const notes = el().querySelector('[data-testid="usage-source-notes"]');
    expect(notes?.getAttribute('role')).toBe('list');
    expect(Array.from(notes?.querySelectorAll('li') ?? []).map((li) => li.textContent?.replace(/\s+/g, ' ').trim()))
      .toEqual(['Claude: one malformed line', 'Antigravity: no dated history']);
    expect(el().querySelector('[data-testid="usage-error"]')).toBeNull();
  });

  it('lists actionable sources in plain words and folds info caveats away', async () => {
    answerUsage(usageCall(0), usageSummary([factSonnetDay18], { sources: [
      { sourceId: 'claude-ledger', status: 'complete', coverageStart: '2026-10-01' },
      { sourceId: 'grok', status: 'partial', severity: 'actionable', reasonCode: 'time-budget', reason: 'time-budget' },
      { sourceId: 'ollama-cloud', status: 'unavailable', severity: 'info', reasonCode: 'no-local-history' },
    ] }));
    await settle();

    expect(count('[data-testid="usage-partial-badge"]')).toBe(1);
    const tip = el().querySelector('[data-testid="usage-partial-badge"]')?.getAttribute('title') ?? '';
    expect(tip).toBe('Grok: stopped after its 10 s time budget; totals may be low');
    const notes = Array.from(el().querySelectorAll('[data-testid="usage-source-note"]'))
      .map((li) => li.textContent?.replace(/\s+/g, ' ').trim());
    expect(notes).toEqual(['Grok: stopped after its 10 s time budget; totals may be low']);
    // No raw machine code reaches the screen.
    expect(text('usage-meta')).not.toContain('time-budget');
    // The info caveat sits in a collapsed "Notes" disclosure, never in the warning list.
    const info = el().querySelector<HTMLDetailsElement>('[data-testid="usage-source-info"]')!;
    expect(info.open).toBe(false);
    expect(info.querySelector('summary')?.textContent?.trim()).toBe('Notes (1)');
    expect(info.querySelector('ul')?.getAttribute('role')).toBe('list');
    expect(text('usage-source-info-note')).toContain('no local history found');
    expect(text('usage-source-notes')).not.toContain('no local history found');
  });

  it('shows no badge, notes or chart markers when every source is healthy', async () => {
    answerUsage(usageCall(0), usageSummary([factSonnetDay18, factOpusDay19], { sources: [
      { sourceId: 'claude-ledger', status: 'complete', coverageStart: '2026-10-01' },
      { sourceId: 'codex', status: 'complete' },
    ] }));
    await settle();

    expect(count('[data-testid="usage-partial-badge"]')).toBe(0);
    expect(count('[data-testid="usage-source-notes"]')).toBe(0);
    expect(count('[data-testid="usage-source-info"]')).toBe(0);
    expect(count('[data-testid="usage-chart-not-recorded-day"]')).toBe(0);
    expect(count('[data-testid="usage-chart-not-recorded-legend"]')).toBe(0);
  });

  it('marks chart days before a source started recording', async () => {
    answerUsage(usageCall(0), usageSummary([factSonnetDay18, factOpusDay19], { sources: [
      { sourceId: 'claude-ledger', status: 'complete', coverageStart: '2026-10-01' },
      { sourceId: 'grok', status: 'complete', coverageStart: '2026-10-19' },
    ] }));
    await settle();

    // Oct 18 is before Grok's first recorded day: a partial marker, distinct
    // from the unpriced-day hatch, with a "Not yet recorded" tooltip.
    const marks = el().querySelectorAll('[data-testid="usage-chart-not-recorded-day"]');
    expect(marks).toHaveLength(1);
    expect(marks[0]?.getAttribute('data-kind')).toBe('partial');
    expect(count('[data-testid="usage-chart-not-recorded-legend"]')).toBe(1);
    expect(count('[data-testid="usage-chart-unknown-day"]')).toBe(0);
    expect(el().querySelector('#usage-chart-col-0 title')?.textContent).toBe('Not yet recorded: Grok');
    // A young but healthy source is a quiet note, never a warning badge.
    expect(count('[data-testid="usage-partial-badge"]')).toBe(0);
    expect(count('[data-testid="usage-source-notes"]')).toBe(0);
    expect(text('usage-source-info-note')).toContain('Grok: recorded since Oct 19');
  });

  it('switches the range, clears the old summary and renders the new window', async () => {
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await settle();
    expect(text('usage-total-cost')).toBe('$2.00');

    TestBed.inject(AnalyticsUsageStore).setRange(7);
    fixture.detectChanges();

    expect(mainUsageCalls(rpc)).toHaveLength(2);
    expect(usageCall(1).params).toEqual({ range: 7, workspace: '/ws/a' });
    expect(usageCall(0).signal?.aborted).toBe(true);
    // The old 30-day answer is never shown under the 7-day selection: the
    // summary is cleared and the loading state owns the screen.
    expect(
      el().querySelector('[aria-label="Loading usage"]'),
    ).not.toBeNull();
    expect(el().querySelector('[data-testid="usage-total-cost"]')).toBeNull();

    answerUsage(usageCall(1), usageSummary([factSonnetDay18], { range: 7 }));
    await settle();

    expect(text('usage-date-span')).toBe('Oct 14 – Oct 20, 2026');
    expect(text('usage-total-cost')).toBe('$2.00');
  });

  it('shows an error and no old data when the new range fails', async () => {
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await settle();

    TestBed.inject(AnalyticsUsageStore).setRange(7);
    fixture.detectChanges();
    usageCall(1).reply.resolve(
      new RpcResult(
        false,
        undefined,
        'RPC timeout: analytics:spendSummary (token=SECRET)',
      ),
    );
    await settle();

    // A failed reload for a different range keeps no result of that range.
    expect(text('usage-error')).toContain('Could not load usage data.');
    expect(el().textContent).not.toContain('SECRET');
    expect(el().querySelector('[data-testid="usage-total-cost"]')).toBeNull();

    clickButton('Retry');
    expect(mainUsageCalls(rpc)).toHaveLength(3);
  });

  it('keeps the last data but marks it updating during a refresh', async () => {
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await settle();

    TestBed.inject(AnalyticsUsageStore).refresh();
    fixture.detectChanges();

    // Same scope: the old summary stays visible, dimmed and labelled.
    expect(text('usage-total-cost')).toBe('$2.00');
    expect(text('usage-updating')).toContain('Updating usage');
    expect(
      el().querySelector('[data-testid="usage-content"]')?.classList,
    ).toContain('opacity-60');

    answerUsage(usageCall(1), usageSummary([factOpusDay19]));
    await settle();
    expect(el().querySelector('[data-testid="usage-updating"]')).toBeNull();
    expect(text('usage-total-cost')).toBe('$3.00');
  });

  it('keeps the last data with a note when a refresh fails', async () => {
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await settle();

    TestBed.inject(AnalyticsUsageStore).refresh();
    fixture.detectChanges();
    usageCall(1).reply.resolve(
      new RpcResult(false, undefined, 'transport reset: C:\\Users\\me\\secret'),
    );
    await settle();

    // Same scope, so the old summary stays — but no raw error text leaks.
    expect(text('usage-refresh-failed')).toContain(
      'Refresh failed; showing the last loaded data.',
    );
    expect(el().textContent).not.toContain('secret');
    expect(text('usage-total-cost')).toBe('$2.00');
  });

  it('shows an error with a retry when the load fails', async () => {
    usageCall(0).reply.resolve(
      new RpcResult(
        false,
        undefined,
        'RPC timeout: analytics:spendSummary (token=SECRET)',
      ),
    );
    await settle();

    // The UI shows the fixed message; the raw RPC detail never renders.
    expect(text('usage-error')).toContain('Could not load usage data.');
    expect(el().textContent).not.toContain('RPC timeout');
    expect(el().textContent).not.toContain('SECRET');

    clickButton('Retry');
    expect(mainUsageCalls(rpc)).toHaveLength(2);
  });

  it('shows the empty state when the range has no usage', async () => {
    answerUsage(usageCall(0), usageSummary([]));
    await settle();

    expect(count('[data-testid="usage-empty"]')).toBe(1);
    expect(text('usage-empty')).toContain('No usage in this range');
    expect(count('[data-testid="usage-total-cost"]')).toBe(0);
  });

  it('labels ledger coverage and explains partial empty usage', async () => {
    answerUsage(usageCall(0), usageSummary([], { sources: [
      { sourceId: 'claude-ledger', status: 'partial', coverageStart: '2026-10-19',
        reason: 'Historical sessions were not backfilled' },
      { sourceId: 'codex', status: 'unavailable' },
    ] }));
    await settle();
    // Per-source coverage replaces the old ledger-only "captured since" text.
    expect(el().querySelector('[data-testid="usage-coverage-start"]')).toBeNull();
    const notes = Array.from(el().querySelectorAll('[data-testid="usage-source-note"]'))
      .map((li) => li.textContent?.replace(/\s+/g, ' ').trim());
    expect(notes).toEqual(['Codex (subscription): unavailable']);
    // The backfill caveat and the ledger's late start are informational, folded into the Notes disclosure.
    expect(text('usage-source-info-note').replace(/\s+/g, ' '))
      .toBe('Claude: Historical sessions were not backfilled; recorded since Oct 19');
    expect(text('usage-empty')).toContain('Usage before 2026-10-19 was not captured');
    expect(text('usage-empty')).toContain('Some usage sources are unavailable for this range');
  });

  it('toggles the daily chart between cost and tokens', async () => {
    answerUsage(usageCall(0), usageSummary([
      factSonnetDay18,
      factOpusDay19,
      factQwenDay19,
    ]));
    await settle();

    const firstDay = (): SVGElement =>
      el().querySelectorAll('svg rect[role="img"]')[0] as SVGElement;
    expect(firstDay().getAttribute('aria-label')).toContain('total $2.00');

    clickButton('Tokens');
    expect(firstDay().getAttribute('aria-label')).toContain('total 2,000');
  });

  it('renders fixed-size chart labels outside the scalable SVG', async () => {
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await settle();

    const chart = el().querySelector('[data-testid="usage-chart"]')!;
    const svg = chart.querySelector('[data-testid="usage-chart-svg"]')!;
    expect(svg.getAttribute('preserveAspectRatio')).toBe('none');
    // The SVG fills a growing wrapper so the chart fills the card height.
    expect(svg.classList).toContain('absolute');
    expect(svg.classList).toContain('inset-0');
    expect(svg.classList).toContain('h-full');
    const plot = chart.querySelector('[data-testid="usage-chart-plot"]')!;
    expect(svg.parentElement).toBe(plot);
    expect(plot.classList).toContain('min-h-[220px]');
    expect(plot.classList).toContain('flex-1');
    expect(svg.querySelector('text')).toBeNull();
    const labels = chart.querySelector('[data-testid="usage-chart-axis-labels"]')!;
    expect(labels.classList).toContain('text-[11px]');
    expect(labels.textContent).toContain('Oct 18');
    expect(chart.querySelectorAll('svg rect[role="img"]')).toHaveLength(3);
  });

  it('marks days with unpriced usage in cost mode only', async () => {
    answerUsage(usageCall(0), usageSummary([
      factSonnetDay18,
      factOpusDay19,
      factQwenDay19,
    ]));
    await settle();

    const day19 = (): SVGElement =>
      el().querySelectorAll('svg rect[role="img"]')[1] as SVGElement;
    // Day 19 has an unpriced fact: cost mode shows a lower bound, hatched.
    expect(day19().getAttribute('aria-label')).toBe(
      'Oct 19: at least $3.00; some usage unpriced',
    );
    expect(count('[data-testid="usage-chart-unknown-day"]')).toBe(1);
    expect(count('[data-testid="usage-chart-unknown-legend"]')).toBe(1);

    // The focused readout reads each provider honestly: the fully priced
    // provider keeps its exact value, and the unpriced provider never reads
    // as a plain "$0".
    day19().dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    const costReadout = text('usage-chart-readout') ?? '';
    expect(costReadout).toContain('at least $3.00 (some usage unpriced)');
    expect(costReadout).toContain('Anthropic: $3.00');
    expect(costReadout).toContain('OpenCode: unpriced');
    expect(costReadout).not.toContain('OpenCode: $0');

    clickButton('Tokens');
    // Token counts are always known: no hatch, no lower-bound wording, and
    // the focused readout shows plain token values again.
    expect(day19().getAttribute('aria-label')).toBe(
      'Oct 19: total 1,200; Anthropic: 200; OpenCode: 1,000',
    );
    expect(count('[data-testid="usage-chart-unknown-day"]')).toBe(0);
    expect(count('[data-testid="usage-chart-unknown-legend"]')).toBe(0);
    const tokenReadout = text('usage-chart-readout') ?? '';
    expect(tokenReadout).toContain('OpenCode: 1,000');
    expect(tokenReadout).not.toContain('unpriced');
  });

  it('labels breakdown shares as of known cost when some usage is unpriced', async () => {
    answerUsage(usageCall(0), usageSummary([
      factSonnetDay18,
      factOpusDay19,
      factQwenDay19,
    ]));
    await settle();

    // One unpriced fact: every share divides by the known priced cost
    // only, and the heading states that denominator in both views.
    const modelHeadings = Array.from(
      el().querySelectorAll('[data-testid="usage-breakdown-model"] th'),
    ).map((th) => th.textContent?.trim());
    expect(modelHeadings).toContain('Share of known cost');
    expect(
      el()
        .querySelector('[data-testid="usage-breakdown-model"] th[title]')
        ?.getAttribute('title'),
    ).toBe(
      'Some usage in this range is unpriced; shares are of the known priced cost only',
    );
    const modelRows = Array.from(
      el().querySelectorAll('[data-testid="usage-model-row"]'),
    ).map((row) => row.textContent ?? '');
    // The unpriced model keeps an em-dash share, and no priced model reads
    // as a full 100% of the window.
    expect(modelRows[2]).toContain('—');
    expect(modelRows.join(' ')).not.toContain('100%');

    clickButton('Day');

    const dayHeadings = Array.from(
      el().querySelectorAll('[data-testid="usage-breakdown-day"] th'),
    ).map((th) => th.textContent?.trim());
    expect(dayHeadings).toContain('Share of known cost');
    const dayRows = Array.from(
      el().querySelectorAll('[data-testid="usage-day-row"]'),
    ).map((row) => row.textContent ?? '');
    expect(dayRows.join(' ')).not.toContain('100%');
  });

  it('switches the breakdown table between the model and day views', async () => {
    answerUsage(usageCall(0), usageSummary([
      factSonnetDay18,
      factOpusDay19,
      factQwenDay19,
    ]));
    await settle();

    expect(count('[data-testid="usage-breakdown-model"]')).toBe(1);
    expect(count('[data-testid="usage-breakdown-day"]')).toBe(0);

    clickButton('Day');

    expect(count('[data-testid="usage-breakdown-model"]')).toBe(0);
    expect(count('[data-testid="usage-breakdown-day"]')).toBe(1);
    const dayRows = Array.from(
      el().querySelectorAll('[data-testid="usage-day-row"]'),
    );
    expect(dayRows).toHaveLength(3);
    expect(dayRows[1].textContent).toContain('Claude Opus 4.6');
    expect(dayRows[1].textContent).toContain('$3.00');
  });
});

describe('StackedBarChartComponent', () => {
  let fixture: ComponentFixture<StackedBarChartComponent>;

  beforeEach(() => {
    TestBed.configureTestingModule({ imports: [StackedBarChartComponent] });
    fixture = TestBed.createComponent(StackedBarChartComponent);
    fixture.componentRef.setInput('series', [
      { id: 'a', label: 'A', color: '#123456', values: [1, 2] },
      { id: 'b', label: 'B', color: '#654321', values: [3, 4] },
    ]);
    fixture.componentRef.setInput('days', ['2026-10-18', '2026-10-19']);
    fixture.componentRef.setInput('valueFormat', (value: number) => String(value));
    fixture.detectChanges();
  });

  const el = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const text = (testId: string): string | null =>
    el().querySelector(`[data-testid="${testId}"]`)?.textContent?.trim() ??
    null;
  const dayColumns = (): SVGElement[] =>
    Array.from(el().querySelectorAll('svg rect[role="img"]'));

  it('draws one stacked segment per provider per active day', () => {
    expect(count(el(), '[data-testid="usage-chart-bar"]')).toBe(4);
  });

  it('draws no segment on zero days between sparse active days', () => {
    fixture.componentRef.setInput('days', ['2026-10-18', '2026-10-19', '2026-10-20']);
    fixture.componentRef.setInput('series', [
      { id: 'a', label: 'A', color: '#123456', values: [2, 0, 3] },
      { id: 'b', label: 'B', color: '#654321', values: [0, 0, 1] },
    ]);
    fixture.detectChanges();
    expect(count(el(), '[data-testid="usage-chart-bar"]')).toBe(3);
    expect(dayColumns()[1].getAttribute('aria-label')).toBe('Oct 19: no usage');
  });

  it('uses nice gridline ceilings and thinned day labels', () => {
    const labels = Array.from(el().querySelectorAll('[data-testid="usage-chart-axis-labels"] span')).map(
      (t) => t.textContent?.trim(),
    );
    // Max stack total is 6; a nice 2-unit step covers the scale.
    for (const expected of [
      '0',
      '2',
      '4',
      '6',
      '8',
      'Oct 18',
      'Oct 19',
    ]) {
      expect(labels).toContain(expected);
    }
  });

  it('exposes every day as a focusable column with a full label', () => {
    const columns = dayColumns();
    expect(columns).toHaveLength(2);
    expect(columns[0].getAttribute('tabindex')).toBe('0');
    expect(columns[0].getAttribute('aria-label')).toBe(
      'Oct 18: total 4; A: 1; B: 3',
    );
    expect(columns[1].getAttribute('aria-label')).toBe(
      'Oct 19: total 6; A: 2; B: 4',
    );
  });

  it('moves the readout to the focused day', () => {
    fixture.componentInstance.setFocusedDay(1);
    fixture.detectChanges();

    const readout = text('usage-chart-readout') ?? '';
    expect(readout).toContain('Oct 19 — 6');
    expect(readout).toContain('A: 2');
    expect(readout).toContain('B: 4');
  });

  it('formats the readout and day labels with the detail format, the axis with the value format', () => {
    fixture.componentRef.setInput('valueFormat', (value: number) => `~${Math.round(value)}`);
    fixture.componentRef.setInput('detailFormat', (value: number) => `$${value.toFixed(2)}`);
    fixture.componentRef.setInput('series', [
      { id: 'a', label: 'A', color: '#123456', values: [1.2, 1.24] },
    ]);
    fixture.componentInstance.setFocusedDay(1);
    fixture.detectChanges();

    const readout = text('usage-chart-readout') ?? '';
    expect(readout).toContain('Oct 19 — $1.24');
    expect(readout).toContain('A: $1.24');
    expect(readout).not.toContain('~1');
    expect(dayColumns()[0].getAttribute('aria-label')).toContain('$1.20');
    const axis = el().querySelector('[data-testid="usage-chart-axis-labels"]')?.textContent ?? '';
    expect(axis).toContain('~0');
    expect(axis).not.toContain('$');
  });

  it('names the peak only when every day in the range is priced', () => {
    const chartLabel = (): string =>
      el().querySelector('[data-testid="usage-chart-svg"]')?.getAttribute('aria-label') ?? '';
    fixture.componentRef.setInput('series', [
      { id: 'a', label: 'A', color: '#123456', values: [10, 0] },
    ]);
    fixture.detectChanges();
    expect(chartLabel()).toContain('; peak Oct 18: 10.');

    // Tuesday is wholly unpriced: Monday's $10 is only the highest known cost.
    fixture.componentRef.setInput('unknownDays', [false, true]);
    fixture.detectChanges();
    expect(chartLabel()).toContain('; highest known cost Oct 18: 10.');
    expect(chartLabel()).not.toContain('peak');
  });

  it('moves focus between day columns with the arrow keys', () => {
    const columns = dayColumns();
    columns[0].dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight' }),
    );
    expect(document.activeElement?.id).toBe('usage-chart-col-1');

    // The (focus) listener mirrors the newly focused day in the readout.
    columns[1].dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    expect(text('usage-chart-readout')).toContain('Oct 19 — 6');
  });

  it('renders the empty note when there are no days', () => {
    fixture.componentRef.setInput('series', []);
    fixture.componentRef.setInput('days', []);
    fixture.detectChanges();

    expect(text('usage-chart')).toContain('No usage in this range');
  });

  it('drops NaN and negative values instead of corrupting the chart', () => {
    fixture.componentRef.setInput('series', [
      { id: 'a', label: 'A', color: '#123456', values: [Number.NaN, 2] },
      { id: 'b', label: 'B', color: '#654321', values: [-5, 4] },
    ]);
    fixture.detectChanges();

    const columns = dayColumns();
    expect(columns[0].getAttribute('aria-label')).toBe('Oct 18: no usage');
    expect(columns[1].getAttribute('aria-label')).toBe(
      'Oct 19: total 6; A: 2; B: 4',
    );
    const labels = Array.from(el().querySelectorAll('[data-testid="usage-chart-axis-labels"] span')).map(
      (t) => t.textContent ?? '',
    );
    expect(labels.join(' ')).not.toContain('NaN');
    expect(labels.join(' ')).not.toContain('Infinity');
    expect(count(el(), '[data-testid="usage-chart-bar"]')).toBe(2);
  });

  it('scales very large values without invalid geometry or labels', () => {
    fixture.componentRef.setInput('series', [
      { id: 'a', label: 'A', color: '#123456', values: [1e12, 2e12] },
    ]);
    fixture.detectChanges();

    expect(count(el(), '[data-testid="usage-chart-bar"]')).toBe(2);
    const labels = Array.from(el().querySelectorAll('[data-testid="usage-chart-axis-labels"] span')).map(
      (t) => t.textContent ?? '',
    );
    expect(labels.join(' ')).not.toContain('NaN');
    expect(labels.join(' ')).not.toContain('Infinity');
    // The top gridline still labels the full 2e12 ceiling.
    expect(labels.join(' ')).toContain('2000000000000');
  });

  it('draws a centered bar, x label and focus marker for one day', () => {
    fixture.componentRef.setInput('series', [
      { id: 'a', label: 'A', color: '#123456', values: [3] },
      { id: 'b', label: 'B', color: '#654321', values: [2] },
    ]);
    fixture.componentRef.setInput('days', ['2026-10-18']);
    fixture.detectChanges();

    // The single day is a centered stacked bar.
    const bars = el().querySelectorAll(
      '[data-testid="usage-chart-bar"]',
    );
    expect(bars).toHaveLength(2);
    // PAD_L 48, PLOT_W 584: a 48px-wide bar centered on the plot.
    expect(bars[0].getAttribute('x')).toBe(String(48 + 584 / 2 - 24));

    fixture.componentInstance.setFocusedDay(0);
    fixture.detectChanges();
    const marker = el().querySelector('svg line.ptah-chart-marker');
    expect(marker).not.toBeNull();
    expect(marker?.getAttribute('x1')).toBe(String(48 + 584 / 2));
    expect(text('usage-chart-readout')).toContain('Oct 18 — 5');
  });

  it('hatches unknown days and never reads them as zero usage', () => {
    fixture.componentRef.setInput('unknownDays', [false, true]);
    fixture.detectChanges();

    expect(count(el(), '[data-testid="usage-chart-unknown-day"]')).toBe(1);
    expect(count(el(), '[data-testid="usage-chart-unknown-legend"]')).toBe(1);
    const columns = dayColumns();
    expect(columns[1].getAttribute('aria-label')).toBe(
      'Oct 19: at least 6; some usage unpriced',
    );

    fixture.componentInstance.setFocusedDay(1);
    fixture.detectChanges();
    expect(text('usage-chart-readout')).toContain(
      'at least 6 (some usage unpriced)',
    );

    // A day with only unpriced usage never reads as zero either.
    fixture.componentRef.setInput('series', [
      { id: 'a', label: 'A', color: '#123456', values: [0, 1] },
    ]);
    fixture.componentRef.setInput('unknownDays', [true, false]);
    fixture.detectChanges();
    expect(dayColumns()[0].getAttribute('aria-label')).toBe(
      'Oct 18: unpriced usage, cost unknown',
    );
  });
});

function count(root: HTMLElement, selector: string): number {
  return root.querySelectorAll(selector).length;
}

describe('AnalyticsUsageStore', () => {
  let rpc: FakeRpc;
  let workspaceInfo: WritableSignal<{ path: string } | null>;

  beforeEach(() => {
    rpc = new FakeRpc();
    workspaceInfo = signal({ path: '/ws/a' });
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: rpc },
        { provide: AppStateManager, useValue: { workspaceInfo } },
      ],
    });
  });

  const usageCall = (i = 0) => mainUsageCalls(rpc)[i]!;

  it('sends the default range and the open workspace, and stores the summary', async () => {
    const store = TestBed.inject(AnalyticsUsageStore);
    const summary = usageSummary([factSonnetDay18]);

    const done = store.load();
    expect(usageCall(0).params).toEqual({ range: 30, workspace: '/ws/a' });
    answerUsage(usageCall(0), summary);
    await done;

    expect(store.summary()).toBe(summary);
    expect(store.isLoading()).toBe(false);
    expect(store.loadError()).toBeNull();
  });

  it('aborts a superseded range and ignores its late response', async () => {
    const store = TestBed.inject(AnalyticsUsageStore);
    const staleSummary = usageSummary([factSonnetDay18]);
    const freshSummary = usageSummary([factOpusDay19], { range: 7 });

    const stale = store.load(); // range 30, stays pending
    store.setRange(7); // aborts it and requests the new range

    expect(mainUsageCalls(rpc)).toHaveLength(2);
    expect(usageCall(1).params).toEqual({ range: 7, workspace: '/ws/a' });
    expect(usageCall(0).signal?.aborted).toBe(true);

    answerUsage(usageCall(1), freshSummary);
    await flush();
    expect(store.summary()).toBe(freshSummary);

    // The late answer for the range the user left cannot overwrite it.
    answerUsage(usageCall(0), staleSummary);
    await flush();
    expect(store.summary()).toBe(freshSummary);

    await stale;
  });

  it('surfaces a failed load as a fixed user message, never the raw error', async () => {
    const store = TestBed.inject(AnalyticsUsageStore);

    const done = store.load();
    usageCall(0).reply.resolve(
      new RpcResult(
        false,
        undefined,
        'RPC timeout: analytics:spendSummary (token=SECRET)',
      ),
    );
    await done;

    expect(store.loadError()).toBe('Could not load usage data.');
    expect(store.summary()).toBeNull();
  });

  it('reports a failed load without logging to the console', async () => {
    // `console.*` is not allowed in libs: the failure path may surface the
    // fixed user message, but it must not log the raw error or workspace.
    const warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    const store = TestBed.inject(AnalyticsUsageStore);

    try {
      const done = store.load();
      usageCall(0).reply.resolve(
        new RpcResult(
          false,
          undefined,
          'RPC timeout: analytics:spendSummary (token=SECRET)',
        ),
      );
      await done;

      expect(store.loadError()).toBe('Could not load usage data.');
      expect(warnSpy).not.toHaveBeenCalled();
      expect(errorSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it('clears the old summary while a new range is loading', async () => {
    const store = TestBed.inject(AnalyticsUsageStore);
    const done = store.load();
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await done;
    expect(store.summary()).not.toBeNull();

    store.setRange(7);
    // The 30-day answer is gone the moment the 7-day request starts.
    expect(store.summary()).toBeNull();
    expect(store.isLoading()).toBe(true);
    expect(store.isSummaryStale()).toBe(false);

    answerUsage(usageCall(1), usageSummary([factOpusDay19], { range: 7 }));
    await flush();
    expect(store.summary()).not.toBeNull();
  });

  it('clears the old summary while a new workspace is loading', async () => {
    const store = TestBed.inject(AnalyticsUsageStore);
    const done = store.load();
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await done;

    workspaceInfo.set({ path: '/ws/b' });
    const pending = store.load();
    void pending;
    expect(usageCall(1).params).toEqual({ range: 30, workspace: '/ws/b' });
    expect(store.summary()).toBeNull();

    answerUsage(usageCall(1), usageSummary([factOpusDay19]));
    await pending;
    expect(store.summary()).not.toBeNull();
  });

  it('keeps the old summary, marked stale, during a same-scope refresh', async () => {
    const store = TestBed.inject(AnalyticsUsageStore);
    const done = store.load();
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await done;

    store.refresh();
    expect(store.summary()).not.toBeNull();
    expect(store.isSummaryStale()).toBe(true);

    answerUsage(usageCall(1), usageSummary([factOpusDay19]));
    await flush();
    expect(store.isSummaryStale()).toBe(false);
  });

  it('omits the workspace parameter when no workspace is open', async () => {
    workspaceInfo.set(null);
    const store = TestBed.inject(AnalyticsUsageStore);

    const done = store.load();
    expect(usageCall(0).params).toEqual({ range: 30 });
    answerUsage(usageCall(0), usageSummary([]));
    await done;

    expect(store.summary()).not.toBeNull();
  });

  it('re-runs the same request on refresh', async () => {
    const store = TestBed.inject(AnalyticsUsageStore);
    const done = store.load();
    answerUsage(usageCall(0), usageSummary([factSonnetDay18]));
    await done;

    store.refresh();

    expect(mainUsageCalls(rpc)).toHaveLength(2);
    expect(usageCall(1).params).toEqual({ range: 30, workspace: '/ws/a' });
  });
});
