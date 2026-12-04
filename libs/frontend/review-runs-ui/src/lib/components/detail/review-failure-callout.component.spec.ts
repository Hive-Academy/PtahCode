import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ReviewRun } from '@ptah-extension/review-contracts';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import { ReviewFailureCalloutComponent } from './review-failure-callout.component';

describe('ReviewFailureCalloutComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({
    providers: [{ provide: PTAH_CLOCK, useValue: { now: signal(Date.now()), acquire: () => () => undefined } }],
  }));

  it.each([
    ['past', '2000-01-01T00:00:00Z', false],
    ['future', '2999-01-01T00:00:00Z', true],
  ])('shows the %s retry time with the expected countdown', (_label, nextEligibleAt, countdown) => {
    const fixture = TestBed.createComponent(ReviewFailureCalloutComponent);
    fixture.componentRef.setInput('run', {
      failure: { stage: 'context', code: 'checkout-missing', message: 'Checkout unavailable' },
      headRetry: { failureCount: 1, nextEligibleAt, automaticRetriesStopped: false },
    } as ReviewRun);
    fixture.detectChanges();
    const time = new Date(nextEligibleAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
    const retry = fixture.nativeElement.querySelectorAll('ptah-alert p')[1];
    expect(retry.textContent).toContain(`Retry after ${time}`);
    expect(Boolean(retry.querySelector('ptah-countdown'))).toBe(countdown);
    if (!countdown) expect(retry.textContent.trim()).toBe(`Retry after ${time}`);
  });
});
