import { TestBed } from '@angular/core/testing';
import { SettledFactsComponent } from './settled-facts.component';
import {
  makeDecision,
  confirmedRecord,
  makeState,
  viewOf,
} from './section-test-data';
import type { ProjectState } from '@ptah-extension/shared';

function render(state: ProjectState, confirmations: Record<string, string> = {}) {
  const fixture = TestBed.createComponent(SettledFactsComponent);
  fixture.componentRef.setInput(
    'view',
    viewOf(state, confirmedRecord(state, confirmations)),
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

  it('shows groups and answered questions with a neutral label', () => {
    const root = render(
      makeState({
        facts: [{ id: 'f', label: 'Stack', value: 'Node', source: 'agent' }],
        groups: [{ id: 'g', label: 'Creators', description: 'sell memberships', source: 'text' }],
        questions: [{ id: 'q', label: 'Who pays?', answer: 'members', source: 'agent' }],
        decisions: [],
      }),
    );
    expect(root.querySelector('[data-testid="settled-fact-f"]')?.textContent).toContain('Added by Ptah');
    expect(root.querySelector('[data-testid="settled-group-g"]')?.textContent).toContain('Creators: sell memberships');
    const questionRow = root.querySelector('[data-testid="settled-question-q"]');
    expect(questionRow?.textContent).toContain('members');
    expect(questionRow?.textContent).toContain('Answered in chat');
    expect(questionRow?.textContent).not.toContain('Added by Ptah');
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

  it('gives each instance a unique heading id matching aria-labelledby', () => {
    const first = render(makeState({ decisions: [] }));
    const second = render(makeState({ decisions: [] }));
    const h1 = first.querySelector('h2') as HTMLElement;
    const h2 = second.querySelector('h2') as HTMLElement;
    expect(h1.id).toBeTruthy();
    expect(h2.id).toBeTruthy();
    expect(h1.id).not.toBe(h2.id);
    expect(first.querySelector('section')?.getAttribute('aria-labelledby')).toBe(h1.id);
    expect(second.querySelector('section')?.getAttribute('aria-labelledby')).toBe(h2.id);
  });
});
