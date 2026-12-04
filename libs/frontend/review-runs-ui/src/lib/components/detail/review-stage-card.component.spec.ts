import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { StageRecord } from '@ptah-extension/review-contracts';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import { ReviewStageCardComponent } from './review-stage-card.component';
import { formatStageDuration } from './review-stage-visuals';

const stage: StageRecord = {
  name: 'lenses', status: 'failed', scope: 'correctness', family: null,
  durationMs: null, error: null, artifactPath: null,
};

describe('ReviewStageCardComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({
    providers: [{ provide: PTAH_CLOCK, useValue: { now: signal(Date.now()), acquire: () => () => undefined } }],
  }));

  it('cuts the raw reason at 160 characters and uses the full reason as its title', () => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    const error = 'x'.repeat(160) + ' remaining detail';
    fixture.componentRef.setInput('stage', { ...stage, error });
    fixture.detectChanges();
    const reason = fixture.nativeElement.querySelector(`p[title="${error}"]`);
    expect(reason?.textContent).toBe(error.slice(0, 160));
  });

  it('shows the limit-check warning chip when the stage skipped its check', () => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    fixture.componentRef.setInput('stage', { ...stage, stop: { cause: null, resetAt: null, limitCheckSkipped: true } });
    fixture.detectChanges();
    const chip = fixture.nativeElement.querySelector('.ptah-badge-text');
    expect(chip?.textContent).toBe('Ran without a limit check');
    expect(chip?.parentElement.querySelector('lucide-angular')).toBeTruthy();
  });

  it.each([
    ['2999-01-01T00:00:00Z', 'Resets', true],
    ['2000-01-01T00:00:00Z', 'Limit reset at', false],
    [null, 'Reset time unknown', false],
  ])('renders the reset detail for %s with the expected countdown', (resetAt, detail, countdown) => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    fixture.componentRef.setInput('stage', { ...stage, stop: { cause: 'usage-limit', resetAt, limitCheckSkipped: false } });
    fixture.detectChanges();
    const line = fixture.nativeElement.querySelector('.ptah-badge-text')?.closest('p');
    expect(line?.textContent).toContain(detail);
    expect(Boolean(line?.querySelector('ptah-countdown'))).toBe(countdown);
    expect(line?.textContent.includes('(in ')).toBe(countdown);
  });
  it('formats stage durations in seconds, then minutes and seconds', () => {
    expect([0, 59_400, 60_000, 182_000, 900_000].map(formatStageDuration)).toEqual(['0s', '59s', '1m', '3m 2s', '15m']);
  });

  it('shows no duration text for a running stage beside its status', () => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    fixture.componentRef.setInput('stage', { ...stage, status: 'running' });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('· running');
  });

  it('shows the status word beside the decorative icon', () => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    fixture.componentRef.setInput('stage', { ...stage, name: 'verification', scope: null, status: 'partial' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-stage-node]').parentElement.getAttribute('aria-hidden')).toBe('true');
    expect(fixture.nativeElement.querySelector('ptah-status')?.textContent).toContain('Partial coverage');
    expect(fixture.nativeElement.querySelector('h4')?.textContent).toBe('Verification');
  });

  it.each(['interrupted', 'skipped', 'superseded'] as const)('labels a %s stage with a visible word', (status) => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    fixture.componentRef.setInput('stage', { ...stage, status });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('ptah-status')?.textContent).toContain(status.charAt(0).toUpperCase() + status.slice(1));
  });

  it('shows compact tokens with the full sentence for screen readers and the usage row', () => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 1_071_682, costUsd: 1.5, tokensPartial: false, costPartial: false, runs: 2 };
    fixture.componentRef.setInput('stage', { ...stage, status: 'succeeded', durationMs: 182_000, usage });
    fixture.detectChanges();
    const row = fixture.nativeElement.querySelector('[data-testid="review-stage-usage"]');
    expect(row.querySelector('ptah-review-usage-figure span[aria-hidden="true"]').textContent).toBe('1.07M');
    expect(row.querySelector('.sr-only').textContent).toBe('1,071,682 tokens');
    expect(row.textContent).toContain('$1.50');
    expect(row.textContent).toContain('2 runs');
    expect(fixture.nativeElement.textContent).toContain('3m 2s');
  });

  it('omits the usage row without usage', () => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    fixture.componentRef.setInput('stage', stage);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="review-stage-usage"]')).toBeNull();
  });

  it('shows the lane chip with its model, or the lane default and family on a triage card', () => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    fixture.componentRef.setInput('stage', { ...stage, name: 'triage', scope: null, family: 'claude', lane: 'codex', model: 'gpt-x' });
    fixture.detectChanges();
    const lane = fixture.nativeElement.querySelector('[data-testid="review-stage-lane"]');
    expect(lane.textContent).toContain('codex');
    expect(lane.textContent).toContain('gpt-x');
    expect(lane.textContent).toContain('family claude');
    fixture.componentRef.setInput('stage', { ...stage, name: 'triage', scope: null, lane: 'codex', model: null });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="review-stage-lane"]').textContent).toContain('lane default');
  });

  it('shows only the family line when the stage has no lane', () => {
    const fixture = TestBed.createComponent(ReviewStageCardComponent);
    fixture.componentRef.setInput('stage', { ...stage, family: 'gpt' });
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="review-stage-lane"]')).toBeNull();
    expect(fixture.nativeElement.querySelector('[data-testid="review-stage-family"]').textContent).toContain('gpt');
  });
});
