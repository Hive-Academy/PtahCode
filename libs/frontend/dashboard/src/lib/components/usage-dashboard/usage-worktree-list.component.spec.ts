import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { UsageWorktreeListComponent } from './usage-worktree-list.component';
import type { WorktreeRow } from './usage-summary.view-model';

const row = (index: number, overrides: Partial<WorktreeRow> = {}): WorktreeRow => ({
  key: `c:/work/wt-${index}`,
  path: `C:\\work\\wt-${index}`,
  label: `wt-${index}`,
  detail: null,
  tokens: 1000 * index,
  knownCostUsd: index,
  hasUnknownTokens: false,
  ...overrides,
});

const rowsOf = (count: number): WorktreeRow[] =>
  Array.from({ length: count }, (_, i) => row(i + 1));

describe('UsageWorktreeListComponent', () => {
  let fixture: ComponentFixture<UsageWorktreeListComponent>;

  const render = (
    rows: readonly WorktreeRow[],
    inputs: { count?: number; capped?: boolean; unavailableReason?: string } = {},
  ): HTMLElement => {
    fixture = TestBed.createComponent(UsageWorktreeListComponent);
    fixture.componentRef.setInput('rows', rows);
    fixture.componentRef.setInput('count', inputs.count ?? rows.length);
    if (inputs.capped !== undefined) fixture.componentRef.setInput('capped', inputs.capped);
    if (inputs.unavailableReason !== undefined) {
      fixture.componentRef.setInput('unavailableReason', inputs.unavailableReason);
    }
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  };
  const q = (host: HTMLElement, id: string): HTMLElement | null =>
    host.querySelector(`[data-testid="${id}"]`);
  const toggle = (host: HTMLElement): HTMLButtonElement =>
    q(host, 'usage-worktrees-toggle') as HTMLButtonElement;
  const click = (el: HTMLElement | null): void => {
    el?.click();
    fixture.detectChanges();
  };
  const labels = (host: HTMLElement): string[] =>
    Array.from(host.querySelectorAll('[data-testid="usage-worktree-name"]'))
      .map((el) => el.textContent?.trim() ?? '');
  const range = (host: HTMLElement): string | undefined =>
    q(host, 'usage-worktrees-range')?.textContent?.trim();

  afterEach(() => {
    fixture?.nativeElement.remove();
  });

  it('starts collapsed with only the count and an expand control', () => {
    const host = render(rowsOf(25));
    const button = toggle(host);
    expect(button.textContent).toContain('25 worktrees');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(q(host, 'usage-worktrees-panel')).toBeNull();
    expect(host.textContent).not.toContain('wt-1');
  });

  it('renders the same collapsed markup for 1 and 91 worktrees', () => {
    const one = render(rowsOf(1)).querySelectorAll('*').length;
    const many = render(rowsOf(91)).querySelectorAll('*').length;
    expect(many).toBe(one);
    expect(toggle(fixture.nativeElement).textContent).toContain('91 worktrees');
  });

  it('expands and collapses from a native button that controls the list', () => {
    const host = render(rowsOf(3));
    const button = toggle(host);
    expect(button.tagName).toBe('BUTTON');
    click(button);
    const panel = q(host, 'usage-worktrees-panel');
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel?.id).toBe(button.getAttribute('aria-controls'));
    expect(labels(host)).toEqual(['wt-1', 'wt-2', 'wt-3']);
    click(button);
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(q(host, 'usage-worktrees-panel')).toBeNull();
  });

  it('gives each instance its own controlled list id', () => {
    const first = toggle(render(rowsOf(2))).getAttribute('aria-controls');
    const second = toggle(render(rowsOf(2))).getAttribute('aria-controls');
    expect(first).not.toBe(second);
  });

  it('shows label, a keyboard-reachable full path, tokens and cost per row', () => {
    const host = render([
      row(1, { knownCostUsd: 2.5, tokens: 12_345 }),
      row(2, { knownCostUsd: 1, hasUnknownTokens: true }),
      row(3, { knownCostUsd: null, hasUnknownTokens: true }),
    ]);
    click(toggle(host));
    const items = Array.from(host.querySelectorAll('[data-testid="usage-worktree-row"]'));
    const label = items[0]?.querySelector<HTMLElement>('[data-testid="usage-worktree-name"]');
    expect(label?.textContent?.trim()).toBe('wt-1');
    // Focusable, so the path tooltip opens from the keyboard; the path is also
    // screen-reader text in the row, not only a mouse-only title.
    expect(label?.tabIndex).toBe(0);
    expect(items[0]?.querySelector('[data-testid="usage-worktree-path"]')?.textContent?.trim())
      .toBe(', C:\\work\\wt-1');
    expect(items[0]?.querySelector('[data-testid="usage-worktree-path"]')?.classList).toContain('sr-only');
    expect(items[0]?.querySelector('[data-testid="usage-worktree-detail"]')).toBeNull();
    expect(items[0]?.textContent).toContain('12.3K');
    expect(items[0]?.querySelector('[title="12,345 tokens"]')).not.toBeNull();
    expect(items[0]?.querySelector('[data-testid="usage-worktree-cost"]')?.textContent?.trim()).toBe('$2.50');
    expect(items[1]?.querySelector('[data-testid="usage-worktree-cost"]')?.textContent).toContain('≥ $1.00');
    expect(items[1]?.textContent).toContain('partial');
    expect(items[2]?.querySelector('[data-testid="usage-worktree-cost"]')?.textContent?.trim()).toBe('unpriced');
  });

  it('shows the parent folder of rows that share a folder name', () => {
    const host = render([
      row(1, { label: 'app', path: 'C:\\a\\app', detail: 'a' }),
      row(2, { label: 'app', path: 'C:\\b\\app', detail: 'b' }),
    ]);
    click(toggle(host));
    expect(Array.from(host.querySelectorAll('[data-testid="usage-worktree-detail"]'))
      .map((el) => el.textContent?.trim())).toEqual(['a', 'b']);
  });

  it('pages 10 rows at a time with bounded previous and next buttons', () => {
    const host = render(rowsOf(25));
    click(toggle(host));
    const prev = q(host, 'usage-worktrees-prev') as HTMLButtonElement;
    const next = q(host, 'usage-worktrees-next') as HTMLButtonElement;
    expect(prev.getAttribute('aria-label')).toBe('Previous worktrees page');
    expect(next.getAttribute('aria-label')).toBe('Next worktrees page');
    expect(labels(host)).toHaveLength(10);
    expect(range(host)).toBe('Showing 1-10 of 25');
    // The range is announced politely when the page changes.
    expect(q(host, 'usage-worktrees-range')?.getAttribute('aria-live')).toBe('polite');
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(false);

    click(next);
    click(next);
    expect(q(host, 'usage-worktrees-range')?.textContent?.trim()).toBe('Showing 21-25 of 25');
    expect(labels(host)).toEqual(['wt-21', 'wt-22', 'wt-23', 'wt-24', 'wt-25']);
    expect(next.disabled).toBe(true);

    click(prev);
    expect(q(host, 'usage-worktrees-range')?.textContent?.trim()).toBe('Showing 11-20 of 25');
    expect(prev.disabled).toBe(false);
  });

  it('shows no paging controls for a single page', () => {
    const host = render(rowsOf(4));
    click(toggle(host));
    expect(q(host, 'usage-worktrees-next')).toBeNull();
    expect(q(host, 'usage-worktrees-range')?.textContent?.trim()).toBe('Showing 1-4 of 4');
  });

  it('keeps the expand state and page across collapse and a refresh of the same worktrees', () => {
    const host = render(rowsOf(25));
    click(toggle(host));
    click(q(host, 'usage-worktrees-next'));
    click(toggle(host));
    click(toggle(host));
    expect(range(host)).toBe('Showing 11-20 of 25');

    // A refresh: new row objects, same worktrees, new costs and order.
    fixture.componentRef.setInput('rows', rowsOf(25).reverse().map((r) => ({ ...r, knownCostUsd: 1 })));
    fixture.detectChanges();
    expect(toggle(host).getAttribute('aria-expanded')).toBe('true');
    expect(range(host)).toBe('Showing 11-20 of 25');
  });

  it('starts at page 1 when the listed worktrees change, never jumping back to an old page', () => {
    const host = render(rowsOf(25));
    click(toggle(host));
    click(q(host, 'usage-worktrees-next'));
    click(q(host, 'usage-worktrees-next'));
    expect(range(host)).toBe('Showing 21-25 of 25');
    fixture.componentRef.setInput('rows', rowsOf(15));
    fixture.detectChanges();
    expect(range(host)).toBe('Showing 1-10 of 15');
    // Growing back must not restore page 3 without a user action.
    fixture.componentRef.setInput('rows', rowsOf(25));
    fixture.detectChanges();
    expect(range(host)).toBe('Showing 1-10 of 25');
  });

  it('moves focus off a paging button that becomes disabled', () => {
    const host = render(rowsOf(25));
    document.body.appendChild(host);
    click(toggle(host));
    const prev = q(host, 'usage-worktrees-prev') as HTMLButtonElement;
    const next = q(host, 'usage-worktrees-next') as HTMLButtonElement;
    next.focus();
    click(next);
    expect(document.activeElement).toBe(next);
    click(next);
    expect(next.disabled).toBe(true);
    expect(document.activeElement).toBe(prev);
    click(prev);
    click(prev);
    expect(prev.disabled).toBe(true);
    expect(document.activeElement).toBe(next);
  });

  it('returns to page 1 when the current page no longer exists', () => {
    const host = render(rowsOf(25));
    click(toggle(host));
    click(q(host, 'usage-worktrees-next'));
    click(q(host, 'usage-worktrees-next'));
    fixture.componentRef.setInput('rows', rowsOf(15));
    fixture.componentRef.setInput('count', 15);
    fixture.detectChanges();
    expect(range(host)).toBe('Showing 1-10 of 15');
    expect((q(host, 'usage-worktrees-prev') as HTMLButtonElement).disabled).toBe(true);
  });

  it('operates every control from the keyboard as native buttons', () => {
    const host = render(rowsOf(12));
    const button = toggle(host);
    expect(button.getAttribute('type')).toBe('button');
    expect(button.tabIndex).toBe(0);
    click(button);
    const next = q(host, 'usage-worktrees-next') as HTMLButtonElement;
    expect(next.tagName).toBe('BUTTON');
    expect(next.getAttribute('type')).toBe('button');
    expect(next.disabled).toBe(false);
    next.focus();
    expect(document.activeElement).toBe(next);
  });

  it('states the true total and that only the top entries are listed when capped', () => {
    const host = render(rowsOf(12), { count: 1500, capped: true });
    expect(toggle(host).textContent).toContain('1,500 worktrees');
    // Collapsed, the toggle already says the list is truncated.
    expect(q(host, 'usage-worktrees-count-note')?.textContent?.trim()).toBe('(top 12 listed)');
    expect(q(host, 'usage-worktrees-capped')).toBeNull();
    click(toggle(host));
    expect(q(host, 'usage-worktrees-capped')?.textContent).toContain(
      'Only the top 12 of 1,500 worktrees by cost are listed.',
    );
  });

  it('shows the unavailable reason and a path-only list when totals are missing', () => {
    const paths = [row(1, { tokens: null, knownCostUsd: null }), row(2, { tokens: null, knownCostUsd: null })];
    const host = render(paths, { unavailableReason: 'stopped after the 2 s time budget' });
    // Collapsed, the toggle already says totals are missing.
    expect(q(host, 'usage-worktrees-count-note')?.textContent?.trim()).toBe('(totals unavailable)');
    expect(q(host, 'usage-worktrees-unavailable')).toBeNull();
    click(toggle(host));
    expect(q(host, 'usage-worktrees-unavailable')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'Worktree totals unavailable: stopped after the 2 s time budget',
    );
    expect(labels(host)).toEqual(['wt-1', 'wt-2']);
    expect(q(host, 'usage-worktree-cost')).toBeNull();
  });

  it('shows only the reason when no paths are present', () => {
    const host = render([], { count: 3, capped: true, unavailableReason: 'the database was locked' });
    expect(q(host, 'usage-worktrees-count-note')?.textContent?.trim()).toBe('(0 listed, totals unavailable)');
    expect(toggle(host).textContent).toContain('3 worktrees');
    click(toggle(host));
    expect(q(host, 'usage-worktrees-unavailable')?.textContent).toContain('the database was locked');
    expect(q(host, 'usage-worktrees-list')).toBeNull();
    expect(q(host, 'usage-worktrees-range')).toBeNull();
  });

  it('adds no count note when the list is complete and has totals', () => {
    expect(q(render(rowsOf(3)), 'usage-worktrees-count-note')).toBeNull();
  });

  it('uses the singular for one worktree', () => {
    expect(toggle(render(rowsOf(1))).textContent).toContain('1 worktree');
    expect(toggle(render(rowsOf(1))).textContent).not.toContain('worktrees');
  });
});
