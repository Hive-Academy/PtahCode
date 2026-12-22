import { TestBed } from '@angular/core/testing';
import { SettledFactsComponent } from './settled-facts.component';
import {
  makeDecision,
  makeState,
  viewOf,
} from './section-test-data';
import { emptyOutboxRecord } from '../state/apply-outbox';
import type { ProjectState } from '@ptah-extension/shared';

function render(state: ProjectState, confirmations: Record<string, string> = {}) {
  const fixture = TestBed.createComponent(SettledFactsComponent);
  fixture.componentRef.setInput(
    'view',
    viewOf(state, { ...emptyOutboxRecord(state.stateId), confirmations }),
  );
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('SettledFactsComponent', () => {
  it('lists valued facts with their source and skips unknown ones', () => {
    const root = render(
      makeState({
        facts: [
          { id: 'a', label: 'Users', value: 'creators', source: 'text' },
          { id: 'b', label: 'Deadline', value: '3 months', source: 'user', editedFrom: '2' },
          { id: 'c', label: 'Budget', value: 'a lot', source: 'user' },
          { id: 'd', label: 'Region', value: null, source: 'unknown' },
          { id: 'e', label: 'Auth', value: 'email', source: 'blueprint' },
        ],
        decisions: [],
      }),
    );
    expect(root.querySelector('[data-testid="settled-fact-a"]')?.textContent).toContain('From your text');
    expect(root.querySelector('[data-testid="settled-fact-b"]')?.textContent).toContain('You edited');
    expect(root.querySelector('[data-testid="settled-fact-c"]')?.textContent).toContain('You added');
    expect(root.querySelector('[data-testid="settled-fact-e"]')?.textContent).toContain('From blueprint');
    expect(root.querySelector('[data-testid="settled-fact-d"]')).toBeNull();
    expect(root.querySelector('button')?.textContent).toContain('Settled: not asked again (4)');
  });

  it('shows groups and answered questions', () => {
    const root = render(
      makeState({
        groups: [{ id: 'g', label: 'Creators', description: 'sell memberships', source: 'text' }],
        questions: [{ id: 'q', label: 'Who pays?', answer: 'members', source: 'user' }],
        decisions: [],
      }),
    );
    expect(root.querySelector('[data-testid="settled-group-g"]')?.textContent).toContain('Creators: sell memberships');
    expect(root.querySelector('[data-testid="settled-question-q"]')?.textContent).toContain('members');
  });

  it('says "Decided by you" only when the user confirmed the option', () => {
    const decided = makeState({
      decisions: [makeDecision({ status: 'decided', answer: 'sso' })],
    });
    const recorded = render(decided);
    expect(recorded.querySelector('[data-testid="settled-decision-auth"]')?.textContent).toContain('Recorded by Ptah');
    expect(recorded.querySelector('[data-testid="settled-decision-auth"]')?.textContent).toContain('Single sign-on');

    const confirmed = render(decided, { auth: 'sso' });
    expect(confirmed.querySelector('[data-testid="settled-decision-auth"]')?.textContent).toContain('Decided by you');
  });

  it('shows an empty text and a collapsed body', () => {
    const root = render(makeState({ decisions: [] }));
    expect(root.querySelector('[data-testid="settled-empty"]')?.textContent).toContain('Nothing is settled yet');
    expect(root.querySelector('button')?.getAttribute('aria-expanded')).toBe('false');
  });
});
