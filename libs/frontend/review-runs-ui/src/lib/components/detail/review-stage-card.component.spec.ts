import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { StageRecord } from '@ptah-extension/review-contracts';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import { formatStageDuration, ReviewStageCardComponent } from './review-stage-card.component';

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
});
