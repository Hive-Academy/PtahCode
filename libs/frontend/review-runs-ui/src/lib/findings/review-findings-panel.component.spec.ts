import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import type { ReviewFinding } from '@ptah-extension/review-contracts';
import { ReviewFindingsStore } from './review-findings.store';
import { ReviewFindingsPanelComponent } from './review-findings-panel.component';

const finding: ReviewFinding = {
  schemaVersion: 1,
  lens: 'correctness-lifecycle',
  title: 'Broken call',
  failureMode: 'Failure',
  affectedBehavior: 'Behavior',
  scenario: 'Scenario',
  path: 'src/a.ts',
  line: 3,
  evidence: [{ path: 'src/a.ts', line: 3, excerpt: 'evidence' }],
  affectedCaller: null,
  severity: 'Critical',
  category: 'functional',
  confidence: 0.9,
  verification: 'cross-family',
  suggestedDiff: null,
  fixPrompt: 'Fix it',
};

describe('ReviewFindingsPanelComponent', () => {
  beforeEach(() =>
    TestBed.configureTestingModule({
      imports: [ReviewFindingsPanelComponent],
      providers: [
        {
          provide: ReviewFindingsStore,
          useValue: {
            triage: signal({}),
            canOpenFile: () => true,
            openError: signal(null),
            copyError: signal(null),
            copied: signal(false),
            openEvidence: jest.fn(),
            respond: jest.fn(),
            sendToLane: jest.fn(),
          },
        },
      ],
    }),
  );
  it('shows empty copy for a run with no accepted findings', () => {
    const fixture = TestBed.createComponent(ReviewFindingsPanelComponent);
    fixture.componentRef.setInput('findings', []);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'No accepted findings for this run.',
    );
  });
  it('shows summary and a filtered empty state with clear action', () => {
    const fixture = TestBed.createComponent(ReviewFindingsPanelComponent);
    fixture.componentRef.setInput('findings', [finding]);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('1 findings');
    fixture.componentInstance.triageState.set('dismissed');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(
      'No matching findings.',
    );
    Array.from(
      fixture.nativeElement.querySelectorAll(
        'button',
      ) as NodeListOf<HTMLButtonElement>,
    )
      .find((button) => button.textContent?.includes('Clear filters'))
      ?.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Broken call');
  });
  it.each([
    [null, '0 findings'],
    [{ completed: 0, total: 0 }, 'Not reviewed: no lens ran'],
    [{ completed: 0, total: 4 }, 'Not reviewed: no lens ran'],
    [
      { completed: 2, total: 4 },
      '0 findings from 2 of 4 lenses (partial review)',
    ],
  ])(
    'labels the findings total for partial coverage %j (#1519)',
    (coverage, label) => {
      const fixture = TestBed.createComponent(ReviewFindingsPanelComponent);
      fixture.componentRef.setInput('findings', []);
      fixture.componentRef.setInput('partialCoverage', coverage);
      fixture.detectChanges();
      expect(
        fixture.nativeElement
          .querySelector('[data-testid="review-findings-total"]')
          .textContent.trim(),
      ).toBe(label);
    },
  );
  it('mutes zero-value tiles and keeps non-zero ones unmuted', () => {
    const fixture = TestBed.createComponent(ReviewFindingsPanelComponent);
    fixture.componentRef.setInput('findings', [finding]);
    fixture.detectChanges();
    const valueOf = (id: string) =>
      fixture.nativeElement.querySelector(
        `[data-testid="${id}"] .tabular-nums.text-2xl`,
      ) as HTMLElement;
    expect(
      valueOf('review-findings-tile-Major').classList.contains(
        'text-base-content-muted',
      ),
    ).toBe(true);
    expect(
      valueOf('review-findings-tile-Critical').classList.contains(
        'text-base-content-muted',
      ),
    ).toBe(false);
  });
  it('shows the severity bar only when there are findings', () => {
    const fixture = TestBed.createComponent(ReviewFindingsPanelComponent);
    fixture.componentRef.setInput('findings', []);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="review-findings-severity-bar"]',
      ),
    ).toBeNull();
    fixture.componentRef.setInput('findings', [finding]);
    fixture.detectChanges();
    expect(
      fixture.nativeElement.querySelector(
        '[data-testid="review-findings-severity-bar"]',
      ),
    ).not.toBeNull();
  });
  it('shows the visible count and keeps the full total sentence', () => {
    const fixture = TestBed.createComponent(ReviewFindingsPanelComponent);
    fixture.componentRef.setInput('findings', [finding]);
    fixture.detectChanges();
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="review-findings-showing"]')
        .textContent.replace(/\s+/g, ' ')
        .trim(),
    ).toBe('Showing 1 of 1');
    expect(
      fixture.nativeElement
        .querySelector('[data-testid="review-findings-total"]')
        .textContent.trim(),
    ).toBe('1 findings');
  });
});
