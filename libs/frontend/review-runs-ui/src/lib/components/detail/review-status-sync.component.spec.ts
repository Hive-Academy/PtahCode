import { TestBed } from '@angular/core/testing';
import type { ReviewRun, ReviewStatusSync } from '@ptah-extension/review-contracts';
import { ReviewStatusSyncComponent } from './review-status-sync.component';

const sync = (overrides: Partial<ReviewStatusSync>): ReviewStatusSync => ({ state: 'pending', description: 'Review complete', syncedState: 'success', pending: false, retryAt: null, error: null, kind: null, ...overrides });

describe('ReviewStatusSyncComponent', () => {
  it('hides absent sync', () => {
    const fixture = TestBed.createComponent(ReviewStatusSyncComponent);
    fixture.componentRef.setInput('run', {} as ReviewRun); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="review-status-sync"]')).toBeNull();
  });
  it('renders the shortened error on its own line after the retry time', () => {
    const error = 'Provider refused the request. '.repeat(8).trim();
    const fixture = TestBed.createComponent(ReviewStatusSyncComponent);
    fixture.componentRef.setInput('run', { statusSync: sync({ pending: true, error, kind: 'auth', retryAt: '2030-01-01T12:00:00Z' }) } as ReviewRun);
    fixture.detectChanges();
    const line = fixture.nativeElement.querySelector(`ptah-alert p[title="${error}"]`);
    expect(line?.textContent).toBe(error.slice(0, 160));
    const retry = line?.previousElementSibling;
    expect(retry?.textContent).toMatch(/^Retry at /);
    expect(retry?.previousElementSibling?.textContent).toBe('Bot authentication refused');
  });
  it('omits a stored error for a superseded attempt', () => {
    const fixture = TestBed.createComponent(ReviewStatusSyncComponent);
    fixture.componentRef.setInput('run', { statusSync: sync({ kind: 'superseded', error: 'Old provider error' }) } as ReviewRun);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('A newer attempt owns the GitHub status');
    expect(fixture.nativeElement.textContent).not.toContain('Old provider error');
  });
  it.each([
    [sync({}), 'Written'],
    [sync({ pending: true, retryAt: '2030-01-01T12:00:00Z' }), 'waiting to be written'],
    [sync({ pending: true, error: 'error', kind: 'auth', retryAt: '2030-01-01T12:00:00Z' }), 'Bot authentication refused'],
    [sync({ error: 'error', kind: 'timeout' }), 'Timed out talking to GitHub'],
    [sync({ kind: 'superseded' }), 'A newer attempt owns the GitHub status'],
  ])('renders state %#', (value, expected) => {
    const fixture = TestBed.createComponent(ReviewStatusSyncComponent);
    fixture.componentRef.setInput('run', { statusSync: value } as ReviewRun); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(expected);
    if (value.error) {
      expect(fixture.nativeElement.textContent).toContain('PR checks on GitHub may be out of date.');
      const lines = Array.from(fixture.nativeElement.querySelectorAll('ptah-alert p') as NodeListOf<HTMLElement>);
      expect(lines.some(line => line.textContent === value.error)).toBe(true);
    }
    if (value.retryAt) expect(fixture.nativeElement.textContent).toContain('Retry at');
  });
});
