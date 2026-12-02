import { signal } from '@angular/core';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import { TestBed } from '@angular/core/testing';
import type { ReviewRun, StageRecord } from '@ptah-extension/review-contracts';
import { ReviewCauseSummaryComponent } from './review-cause-summary.component';

const stage = (overrides: Partial<StageRecord>): StageRecord => ({ name: 'lenses', status: 'failed', family: null, scope: 'correctness', durationMs: null, error: null, artifactPath: null, ...overrides });
const run = (...stages: StageRecord[]) => ({ stages, status: 'failed' } as ReviewRun);
const stop = (cause: NonNullable<NonNullable<StageRecord['stop']>['cause']>, resetAt: string | null = null) => ({ cause, resetAt, limitCheckSkipped: false });

describe('ReviewCauseSummaryComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [{ provide: PTAH_CLOCK, useValue: { now: signal(Date.now()), acquire: () => () => undefined } }] }));
  it('hides an empty summary', () => {
    const fixture = TestBed.createComponent(ReviewCauseSummaryComponent);
    fixture.componentRef.setInput('run', run()); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="review-cause-summary"]')).toBeNull();
  });
  it('renders cause and note text once without duplicate screen-reader spans', () => {
    const fixture = TestBed.createComponent(ReviewCauseSummaryComponent);
    fixture.componentRef.setInput('run', run(stage({ stop: { ...stop('auth'), limitCheckSkipped: true } })));
    fixture.detectChanges();
    const [cause, note] = fixture.nativeElement.querySelectorAll('li');
    expect(cause.textContent).toContain('Lane sign-in failed');
    expect(cause.textContent).toContain("The lane's provider rejected its credentials.");
    expect(note.textContent).toContain('Ran without a limit check');
    expect(note.textContent).toContain('Usage limits could not be checked for this lane.');
    expect(cause.querySelector('.sr-only')).toBeNull();
    expect(note.querySelector('.sr-only')).toBeNull();
  });
  it('hides the lens badge when only non-lens stages are present', () => {
    const fixture = TestBed.createComponent(ReviewCauseSummaryComponent);
    fixture.componentRef.setInput('run', run(stage({ name: 'verification', stop: stop('auth') })));
    fixture.detectChanges();
    const heading = fixture.nativeElement.querySelector('h3');
    expect(heading.textContent).toBe('Why lanes stopped');
    expect(heading.nextElementSibling).toBeNull();
  });
  it('orders rows, counts lenses, shows only future countdowns and preserves detail title', () => {
    const fixture = TestBed.createComponent(ReviewCauseSummaryComponent);
    const long = 'x'.repeat(161);
    fixture.componentRef.setInput('run', run(stage({ stop: stop('output-invalid'), error: long }), stage({ stop: stop('usage-limit', '2000-01-01T00:00:00Z') }), stage({ stop: stop('usage-limit', '2999-01-01T00:00:00Z') })));
    fixture.detectChanges();
    const rows = fixture.nativeElement.querySelectorAll('li[data-testid]');
    expect(Array.from(rows).map((row) => (row as HTMLElement).dataset['testid'])).toEqual(['review-cause-row-usage-limit', 'review-cause-row-usage-limit', 'review-cause-row-output-invalid']);
    expect(fixture.nativeElement.textContent).toContain('3 of 3 lenses');
    expect(fixture.nativeElement.querySelectorAll('ptah-countdown').length).toBe(1);
    expect(fixture.nativeElement.querySelector(`[title="${long}"]`)).toBeTruthy();
    fixture.destroy();
  });
  it('separates the cause detail from the stage reason with a space', () => {
    const fixture = TestBed.createComponent(ReviewCauseSummaryComponent);
    fixture.componentRef.setInput('run', run(stage({ stop: stop('output-invalid'), error: 'Bad schema.' })));
    fixture.detectChanges();
    const detail = fixture.nativeElement.querySelector('li[data-testid] p') as HTMLElement;
    expect(detail.textContent).toMatch(/format\. Bad schema\.$/);
  });
  it('shows "Now at limit" only on usage-limit rows whose lane is at its limit now', () => {
    const fixture = TestBed.createComponent(ReviewCauseSummaryComponent);
    fixture.componentRef.setInput('run', run(stage({ lane: 'codex', stop: stop('usage-limit') }), stage({ lane: 'kimi', stop: stop('usage-limit') }), stage({ lane: 'gemini', stop: stop('auth') })));
    fixture.detectChanges();
    const chips = () => Array.from(fixture.nativeElement.querySelectorAll('[data-testid="review-cause-now-at-limit"]')).map((chip) => (chip as HTMLElement).querySelector('.ptah-badge-text')?.textContent);
    expect(chips()).toEqual([]);
    fixture.componentRef.setInput('liveLimits', new Map([['codex', 'at-limit'], ['kimi', 'confirmed-room'], ['gemini', 'at-limit']]));
    fixture.detectChanges();
    expect(chips()).toEqual(['Now at limit: codex']);
    fixture.componentRef.setInput('liveLimits', new Map([['codex', 'at-limit'], ['kimi', 'at-limit']]));
    fixture.detectChanges();
    expect(chips()).toEqual(['Now at limit']);
    // R3-2: the "not this run's record" qualifier reaches keyboard and screen-reader users, not only a mouse tooltip.
    const context = fixture.nativeElement.querySelector('[data-testid="review-cause-now-at-limit"] .sr-only') as HTMLElement;
    expect(context.textContent).toBe("(current lane state, not part of this run's record)");
    fixture.destroy();
  });
});
