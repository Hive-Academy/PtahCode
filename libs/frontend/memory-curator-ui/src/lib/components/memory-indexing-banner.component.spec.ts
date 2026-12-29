import { TestBed } from '@angular/core/testing';
import type { IndexingUiState } from '@ptah-extension/workspace-indexing';

import { MemoryIndexingBannerComponent } from './memory-indexing-banner.component';

describe('MemoryIndexingBannerComponent', () => {
  function setup(uiState: IndexingUiState, hasWorkspace = true) {
    TestBed.configureTestingModule({
      imports: [MemoryIndexingBannerComponent],
    });
    const fixture = TestBed.createComponent(MemoryIndexingBannerComponent);
    fixture.componentRef.setInput('state', uiState);
    fixture.componentRef.setInput('hasWorkspace', hasWorkspace);
    fixture.detectChanges();
    return {
      fixture,
      root: fixture.nativeElement as HTMLElement,
      component: fixture.componentInstance,
    };
  }

  it('renders running indexing banner with file count and Cancel action', () => {
    const { root, component } = setup({
      kind: 'indexing',
      percent: 42,
      label: 'Parsing',
      elapsedMs: 1000,
      totalKnown: true,
      processed: 312,
      total: 740,
    });
    const spy = jest.fn();
    component.cancelIndex.subscribe(spy);

    const banner = root.querySelector('[data-testid="memory-banner-indexing"]');
    expect(banner?.textContent).toContain('Indexing code 42 %');
    expect(banner?.textContent).toContain('312 of 740 files');
    const cancel = banner?.querySelector('button') as HTMLButtonElement;
    expect(cancel.textContent?.trim()).toBe('Cancel');
    cancel.click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('renders paused banner with Resume and Cancel actions', () => {
    const { root, component } = setup({ kind: 'paused', percent: 42 });
    const resumeSpy = jest.fn();
    const cancelSpy = jest.fn();
    component.resumeIndex.subscribe(resumeSpy);
    component.cancelIndex.subscribe(cancelSpy);

    const banner = root.querySelector('[data-testid="memory-banner-paused"]');
    expect(banner?.textContent).toContain('Code indexing is paused at 42 %.');
    const buttons = Array.from(banner?.querySelectorAll('button') ?? []);
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      'Resume',
      'Cancel',
    ]);
    buttons[0].click();
    buttons[1].click();
    expect(resumeSpy).toHaveBeenCalledTimes(1);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
  });

  it('renders never-indexed banner with Index now action', () => {
    const { root, component } = setup({ kind: 'never-indexed' });
    const spy = jest.fn();
    component.indexNow.subscribe(spy);

    const banner = root.querySelector(
      '[data-testid="memory-banner-never-indexed"]',
    );
    expect(banner?.textContent).toContain(
      'This workspace has no code index yet.',
    );
    const btn = banner?.querySelector('button') as HTMLButtonElement;
    expect(btn.textContent?.trim()).toBe('Index now');
    btn.click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('renders stale banner with Re-index and Dismiss actions', () => {
    const { root, component } = setup({
      kind: 'stale',
      prevSha: 'abc',
      currentSha: 'def',
      lastDismissedSha: null,
    });
    const reindexSpy = jest.fn();
    const dismissSpy = jest.fn();
    component.indexNow.subscribe(reindexSpy);
    component.dismissStale.subscribe(dismissSpy);

    const banner = root.querySelector('[data-testid="memory-banner-stale"]');
    expect(banner?.textContent).toContain('Code index is out of date.');
    const buttons = Array.from(banner?.querySelectorAll('button') ?? []);
    expect(buttons.map((b) => b.textContent?.trim())).toEqual([
      'Re-index',
      'Dismiss',
    ]);
    buttons[0].click();
    buttons[1].click();
    expect(reindexSpy).toHaveBeenCalledTimes(1);
    expect(dismissSpy).toHaveBeenCalledTimes(1);
  });

  it('hides Dismiss on the stale banner when dismissing is not offered', () => {
    const { root, fixture } = setup({
      kind: 'stale',
      prevSha: 'abc',
      currentSha: 'def',
      lastDismissedSha: null,
    });
    fixture.componentRef.setInput('canDismissStale', false);
    fixture.detectChanges();
    const banner = root.querySelector('[data-testid="memory-banner-stale"]');
    const labels = Array.from(banner?.querySelectorAll('button') ?? []).map(
      (b) => b.textContent?.trim(),
    );
    expect(labels).toEqual(['Re-index']);
  });

  it('renders error banner with fixed copy (never raw backend text) and Index now', () => {
    const { root, component } = setup({
      kind: 'error',
      message: 'SQLITE_BUSY /secret/path',
    });
    const spy = jest.fn();
    component.indexNow.subscribe(spy);

    const banner = root.querySelector('[data-testid="memory-banner-error"]');
    expect(banner?.textContent).toContain(
      'Code indexing failed. Details are in Code index → Advanced indexing.',
    );
    expect(banner?.textContent).not.toContain('SQLITE_BUSY');
    const btn = banner?.querySelector('button') as HTMLButtonElement;
    expect(btn.textContent?.trim()).toBe('Index now');
    btn.click();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('renders nothing for indexed, loading, and no-workspace', () => {
    for (const state of [
      { kind: 'indexed', lastIndexedAt: 1, isNonGit: false } as const,
      { kind: 'loading' } as const,
      { kind: 'no-workspace' } as const,
    ]) {
      TestBed.resetTestingModule();
      const { root } = setup(state);
      expect(root.textContent?.trim()).toBe('');
    }
  });

  it('gives all action buttons !text-sm so they stay >= 14 px despite btn-xs', () => {
    for (const state of [
      { kind: 'never-indexed' } as const,
      {
        kind: 'indexing',
        percent: 10,
        label: 'Scan',
        elapsedMs: 100,
        totalKnown: false,
      } as const,
      { kind: 'paused', percent: 50 } as const,
      {
        kind: 'stale',
        prevSha: 'a',
        currentSha: 'b',
        lastDismissedSha: null,
      } as const,
      { kind: 'error', message: 'fail' } as const,
    ]) {
      TestBed.resetTestingModule();
      const { root } = setup(state);
      const buttons = Array.from(root.querySelectorAll('button'));
      expect(buttons.length).toBeGreaterThan(0);
      for (const btn of buttons) {
        expect(btn.classList).toContain('!text-sm');
      }
    }
  });
});
