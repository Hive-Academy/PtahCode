import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import type { ReviewFinding, ReviewRun, StageRecord } from '@ptah-extension/review-contracts';
import { PTAH_CLOCK } from '@ptah-extension/ui';
import { ReviewLensTableComponent } from './review-lens-table.component';

const lens = (scope: string, overrides: Partial<StageRecord> = {}): StageRecord => ({
  name: 'lenses', status: 'succeeded', scope, family: 'claude', durationMs: null, error: null, artifactPath: null, ...overrides,
});
const usage = (totalTokens: number | null, extra: object = {}) => ({
  inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens, costUsd: 0.5,
  tokensPartial: false, costPartial: false, runs: 1, ...extra,
});
const run = (stages: StageRecord[]): ReviewRun => ({
  repo: { owner: 'owner', name: 'repo' }, prNumber: 1, headSha: 'a'.repeat(40), attemptId: 'one', trigger: 'poll',
  configHash: null, status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', startedAt: null, completedAt: null,
  deadlineAt: null, coverage: [], stages,
});
const finding = (lensName: string): ReviewFinding => ({
  schemaVersion: 1, lens: lensName, title: 't', failureMode: 'f', affectedBehavior: 'a', scenario: 's', path: 'a.ts', line: 1,
  evidence: [], affectedCaller: 'c', severity: 'Major', category: 'security', confidence: 0.9,
  verification: 'cross-family', suggestedDiff: null, fixPrompt: 'p',
} as ReviewFinding);

function render(stages: StageRecord[], findings: ReviewFinding[] | null = []): HTMLElement {
  const fixture = TestBed.createComponent(ReviewLensTableComponent);
  fixture.componentRef.setInput('run', run(stages));
  fixture.componentRef.setInput('findings', findings);
  fixture.detectChanges();
  return fixture.nativeElement;
}

describe('ReviewLensTableComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({
    providers: [{ provide: PTAH_CLOCK, useValue: { now: signal(Date.now()), acquire: () => () => undefined } }],
  }));

  it('renders a native table with column headers and a row header per lens', () => {
    const el = render([lens('security'), lens('correctness')]);
    const columns = [...el.querySelectorAll('table th[scope="col"]')].map(th => th.textContent?.trim());
    expect(columns).toEqual(['Lens', 'Findings', 'Duration', 'Tokens', 'Cost']);
    const rows = [...el.querySelectorAll('table th[scope="row"]')].map(th => th.textContent?.trim());
    expect(rows).toEqual([expect.stringContaining('security'), expect.stringContaining('correctness')]);
    expect(el.querySelector('table caption')?.textContent).toBe('Lens results');
  });

  it('associates each wide-layout notes cell with its lens row header', () => {
    const el = render([lens('security'), lens('correctness')]);
    const bodies = [...el.querySelectorAll('table tbody')];
    const ids = bodies.map(body => body.querySelector('th[scope="row"]')?.id);
    expect(new Set(ids).size).toBe(2);
    bodies.forEach((body, index) => {
      expect(ids[index]).toBeTruthy();
      expect(body.querySelector('td[colspan="5"]')?.getAttribute('headers')).toBe(ids[index]);
    });
  });

  it('renders the narrow card list with one item per lens and repeated stat labels', () => {
    const el = render([lens('security'), lens('correctness')]);
    const items = el.querySelectorAll('ul.lens-list > li');
    expect(items).toHaveLength(2);
    expect([...items[0].querySelectorAll('dt')].map(dt => dt.textContent?.trim())).toEqual(['Findings', 'Duration', 'Tokens', 'Cost']);
    expect(items[0].querySelector('h4')?.textContent?.trim()).toBe('security');
  });

  it('counts findings per lens and mutes zero', () => {
    const el = render([lens('security'), lens('correctness')], [finding('security'), finding('security'), finding('other')]);
    const cells = [...el.querySelectorAll('table tbody')].map(body => body.querySelector('td span.text-xl') as HTMLElement);
    expect(cells.map(cell => cell.textContent?.trim())).toEqual(['2', '0']);
    expect(cells[0].classList.contains('text-base-content-muted')).toBe(false);
    expect(cells[1].classList.contains('text-base-content-muted')).toBe(true);
  });

  it('shows a dash, not a zero, while findings are not loaded', () => {
    const el = render([lens('security')], null);
    const cell = el.querySelector('table tbody td [data-testid="review-lens-findings-unknown"]');
    expect(cell?.textContent).toContain('—');
    expect(cell?.querySelector('.sr-only')?.textContent).toBe('Findings not loaded');
    expect(el.querySelector('table tbody td span.text-xl')?.textContent?.trim()).not.toBe('0');
  });

  it('draws a duration meter only for a known duration with a maximum', () => {
    const el = render([lens('a', { durationMs: 5000 }), lens('b', { durationMs: null }), lens('c', { status: 'running' })]);
    const bodies = [...el.querySelectorAll('table tbody')];
    expect(bodies[0].querySelector('ptah-meter')).toBeTruthy();
    expect(bodies[0].textContent).toContain('5s');
    expect(bodies[1].querySelector('ptah-meter')).toBeNull();
    expect(bodies[1].querySelector('.sr-only')?.textContent).toContain('Duration unknown');
    expect(bodies[2].textContent).toContain('Still running');
  });

  it('draws no meter when every known duration is zero', () => {
    const el = render([lens('a', { durationMs: 0 })]);
    expect(el.querySelector('ptah-meter')).toBeNull();
    expect(el.querySelector('table tbody')?.textContent).toContain('0s');
  });

  it('shows compact tokens aria-hidden with the full sentence as sr-only text, and a dash for unknown', () => {
    const el = render([lens('a', { usage: usage(1_071_682) as never }), lens('b', { usage: usage(null) as never }), lens('c')]);
    const figures = [...el.querySelectorAll('table [data-testid="review-lens-tokens"]')];
    expect(figures[0].querySelector('[aria-hidden="true"]')?.textContent).toBe('1.07M');
    expect(figures[0].querySelector('.sr-only')?.textContent).toBe('1,071,682 tokens');
    expect(figures[1].querySelector('[aria-hidden="true"]')?.textContent).toBe('—');
    expect(figures[1].querySelector('.sr-only')?.textContent).toBe('Token usage unknown');
    expect(figures[2].querySelector('.sr-only')?.textContent).toBe('Token usage unknown');
  });

  it('shows the run count only above one run', () => {
    const el = render([lens('a', { usage: usage(10, { runs: 3 }) as never }), lens('b', { usage: usage(10) as never })]);
    const bodies = [...el.querySelectorAll('table tbody')];
    expect(bodies[0].textContent).toContain('3 runs');
    expect(bodies[1].textContent).not.toContain('runs');
  });

  it('keeps the notes badges and the fallback note', () => {
    const el = render([lens('a', {
      lane: 'codex', model: 'gpt-x', ranModels: ['gpt-y'], stop: { cause: null, resetAt: null, limitCheckSkipped: true },
      fallback: [{ source: 'pool', lane: 'claude', model: null, reason: 'at-limit' }],
    } as never)]);
    const body = el.querySelector('table tbody') as HTMLElement;
    const badges = [...body.querySelectorAll('.ptah-badge-text')].map(b => b.textContent);
    expect(badges).toEqual(expect.arrayContaining(['Model substituted', 'Ran without a limit check']));
    expect(body.querySelector('[data-testid="review-stage-fallback"]')?.textContent).toContain('at limit');
    expect(body.querySelector('[data-testid="review-stage-lane"]')?.textContent).toContain('gpt-x');
  });

  it.each([
    ['claude', 'gpt', 'cross', 'claude → gpt'],
    ['claude', 'claude', 'same', 'same family'],
    ['claude', null, 'missing', 'Unavailable'],
  ])('shows the %s lane against the %s verifier as %s', (family, verifierFamily, variant, text) => {
    const el = render([lens('a', { family }), { ...lens('v'), name: 'verification', scope: null, family: verifierFamily }]);
    const node = el.querySelector('table [data-testid="review-lens-family"]') as HTMLElement;
    expect(node.dataset['family']).toBe(variant);
    expect(node.textContent).toContain(text);
    expect(node.querySelector('.sr-only')?.textContent).toContain('verifier family');
  });
});
