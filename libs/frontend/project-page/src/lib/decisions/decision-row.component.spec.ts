import { By } from '@angular/platform-browser';
import { CircleDollarSign } from 'lucide-angular';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import type { ProjectDecision, ProjectState } from '@ptah-extension/shared';
import {
  applyOutbox,
  emptyOutboxRecord,
  type DecisionView,
  type OutboxEntry,
  type OutboxPhase,
} from '../state/apply-outbox';
import { ViewDepthService } from '../depth/view-depth.service';
import { DecisionRowComponent } from './decision-row.component';

const STATE_ID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

function decision(
  over: Partial<ProjectDecision> & { blocksStage?: boolean } = {},
): ProjectDecision {
  return {
    id: 'auth',
    title: 'How do people sign in?',
    explain: 'A sign-in service checks who a person is.',
    expensive: false,
    affects: [],
    options: [
      {
        id: 'sso',
        label: 'Single sign-on',
        recommended: true,
        description: 'Members use one account.',
        costNow: 'two days',
        costLater: 'every member moves',
      },
      {
        id: 'pw',
        label: 'Passwords',
        description: 'Members pick a password.',
        costNow: 'half a day',
        costLater: 'a migration',
      },
    ],
    status: 'open',
    source: 'agent',
    ...over,
  } as ProjectDecision;
}

function entry(phase: OutboxPhase): OutboxEntry {
  return {
    id: 'e1',
    kind: 'decision',
    targetId: 'auth',
    value: 'pw',
    text: 'How do people sign in: Passwords.',
    phase,
    createdAt: 1,
  };
}

function viewOf(
  d: ProjectDecision,
  opts: { entry?: OutboxEntry; confirmed?: string; deferred?: boolean } = {},
): DecisionView {
  const state: ProjectState = {
    schemaVersion: 1,
    stateId: STATE_ID,
    revision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Brief' },
    status: 'waiting',
    facts: [],
    groups: [],
    parts: [],
    decisions: [d],
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
  };
  const record = {
    ...emptyOutboxRecord(STATE_ID),
    entries: opts.entry ? [opts.entry] : [],
    confirmations: opts.confirmed ? { [d.id]: opts.confirmed } : {},
    deferred: opts.deferred ? [d.id] : [],
  };
  return applyOutbox(state, record).decisions[0];
}

describe('DecisionRowComponent', () => {
  let fixture: ComponentFixture<DecisionRowComponent>;
  let el: HTMLElement;
  const emitted = {
    toggled: jest.fn(),
    compare: jest.fn(),
    decideNow: jest.fn(),
    choose: jest.fn(),
    later: jest.fn(),
    clear: jest.fn(),
    putBack: jest.fn(),
    confirm: jest.fn(),
  };

  function render(
    view: DecisionView,
    inputs: { expanded?: boolean; first?: boolean; holdsStep?: string } = {},
  ): void {
    fixture = TestBed.createComponent(DecisionRowComponent);
    fixture.componentRef.setInput('view', view);
    fixture.componentRef.setInput('expanded', inputs.expanded ?? true);
    fixture.componentRef.setInput('first', inputs.first ?? false);
    fixture.componentRef.setInput('holdsStep', inputs.holdsStep ?? null);
    for (const [name, spy] of Object.entries(emitted)) {
      (
        fixture.componentInstance as unknown as Record<
          string,
          { subscribe: (fn: (v: unknown) => void) => void }
        >
      )[name].subscribe(spy);
    }
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
  }

  const button = (text: string): HTMLButtonElement | undefined =>
    Array.from(el.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes(text),
    );

  beforeEach(() => Object.values(emitted).forEach((spy) => spy.mockReset()));

  it('shows the explanation as the first line, also when the row is closed', () => {
    render(viewOf(decision()), { expanded: false });
    expect(el.textContent).toContain(
      'A sign-in service checks who a person is.',
    );
    const title = el.querySelector('h3 button') as HTMLButtonElement;
    expect(title.getAttribute('aria-expanded')).toBe('false');
    expect(
      el.querySelector(`#${title.getAttribute('aria-controls')}`),
    ).not.toBeNull();
    expect(
      (
        el.querySelector(
          `#${title.getAttribute('aria-controls')}`,
        ) as HTMLElement
      ).hidden,
    ).toBe(true);
  });

  it('wires the title button to the toggle', () => {
    render(viewOf(decision()));
    (el.querySelector('h3 button') as HTMLButtonElement).click();
    expect(emitted.toggled).toHaveBeenCalledTimes(1);
  });

  it('says Ptah waits before the next stage while a blocksStage decision is not decided', () => {
    render(viewOf(decision({ blocksStage: true })), {
      holdsStep: 'Holds up step 3',
    });
    expect(el.textContent).toContain('Holds up step 3');
    expect(el.textContent).toContain(
      'Ptah waits for your answer before the next stage',
    );
  });

  it('does not say it for a decided or an ordinary decision', () => {
    render(
      viewOf(decision({ blocksStage: true, status: 'decided', answer: 'sso' })),
    );
    expect(el.textContent).not.toContain('before the next stage');
    render(viewOf(decision()));
    expect(el.textContent).not.toContain('before the next stage');
  });

  it('shows each option with Ptah suggests as words, cost now and cost later', () => {
    render(viewOf(decision()));
    const text = el.textContent ?? '';
    expect(text).toContain('Single sign-on');
    expect(text).toContain('Ptah suggests this');
    expect(text).toContain('Cost now (estimate):');
    expect(text).toContain('two days');
    expect(text).toContain('Cost later (estimate):');
    expect(text).toContain('every member moves');
    expect(el.querySelectorAll('input[type="radio"]')).toHaveLength(2);
    expect(el.querySelector('fieldset legend')?.textContent).toContain(
      'Options for How do people sign in?',
    );
  });

  it('draws the option rings with the muted base-content token, not the pale primary (3:1 rule)', () => {
    render(viewOf(decision()));
    for (const radio of Array.from(el.querySelectorAll('input[type="radio"]'))) {
      expect(radio.classList.contains('border-base-content-muted')).toBe(true);
      expect(radio.classList.contains('radio-primary')).toBe(false);
    }
  });

  it('reports a picked option and does not answer on its own', () => {
    render(viewOf(decision()));
    (el.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement).click();
    expect(emitted.choose).toHaveBeenCalledWith('pw');
    expect(emitted.later).not.toHaveBeenCalled();
  });

  it('keeps a decision open when the user decides later', () => {
    render(viewOf(decision()));
    button('Decide later')?.click();
    expect(emitted.later).toHaveBeenCalledTimes(1);
    expect(emitted.choose).not.toHaveBeenCalled();
    expect(emitted.confirm).not.toHaveBeenCalled();
  });

  it('shows a kept-open decision as open without a second Decide later', () => {
    render(viewOf(decision(), { deferred: true }));
    expect(el.textContent).toContain('Kept open');
    expect(button('Decide later')).toBeUndefined();
  });

  it('shows a costly decision without radios and opens the dialog from its button', () => {
    render(viewOf(decision({ expensive: true })));
    expect(el.querySelectorAll('input[type="radio"]')).toHaveLength(0);
    const icon = fixture.debugElement.query(By.css('[data-testid="costly-marker"] lucide-angular'));
    expect(icon.componentInstance.img).toBe(CircleDollarSign);
    expect(icon.nativeElement.getAttribute('aria-hidden')).toBe('true');
    expect(el.textContent).toContain('Costly to change');
    expect(el.textContent).toContain('Blocks: Create project.');
    const decide = button('Decide now') as HTMLButtonElement;
    decide.click();
    expect(emitted.decideNow).toHaveBeenCalledWith(decide);
  });

  it('offers Change answer once a costly decision has an answer on the page', () => {
    render(viewOf(decision({ expensive: true }), { entry: entry('drafted') }));
    expect(button('Change answer')).toBeDefined();
    expect(el.textContent).toContain('Your answer:');
    expect(el.textContent).toContain('Passwords');
  });

  it('marks a normal decision and a costly-after decision with text', () => {
    render(viewOf(decision({ expensiveAfter: 'the first customers' })));
    // `expensiveAfter` alone is costly too: a word and an icon, and the dialog button.
    expect(
      el.querySelector('[data-testid="costly-marker"]')?.textContent,
    ).toContain('Costly to change after the first customers');
    expect(button('Decide now')).toBeDefined();
    expect(el.querySelectorAll('input[type="radio"]')).toHaveLength(0);
  });

  it('shows no costly marker when neither flag is set', () => {
    render(viewOf(decision()));
    expect(el.querySelector('[data-testid="costly-marker"]')).toBeNull();
    expect(button('Decide now')).toBeUndefined();
    expect(el.querySelectorAll('input[type="radio"]')).toHaveLength(2);
  });

  it('offers Compare options and reports the decision id', () => {
    render(viewOf(decision()));
    button('Compare options')?.click();
    expect(emitted.compare).toHaveBeenCalledWith('auth');
  });

  it('keeps "Clear my answer" until the sent message was seen', () => {
    render(viewOf(decision(), { entry: entry('drafted') }));
    expect(button('Clear my answer')).toBeDefined();
    expect(button('Put back')).toBeUndefined();
    button('Clear my answer')?.click();
    expect(emitted.clear).toHaveBeenCalledWith('e1');

    render(viewOf(decision(), { entry: entry('in-composer') }));
    expect(el.textContent).toContain('In your chat box');
    expect(button('Clear my answer')).toBeDefined();

    render(viewOf(decision(), { entry: entry('sent-seen') }));
    expect(button('Clear my answer')).toBeUndefined();
    expect(button('Put back')).toBeUndefined();
    expect(el.textContent).toContain('Sent. Waiting for Ptah to record it.');
  });

  it('names its decision on every repeated action button, starting with the visible words', () => {
    const title = 'How do people sign in?';
    const named = (text: string): void => {
      const label = button(text)?.getAttribute('aria-label') ?? '';
      expect(label.startsWith(text)).toBe(true);
      expect(label).toContain(title);
    };
    render(viewOf(decision()));
    named('Decide later');
    render(viewOf(decision(), { entry: entry('in-composer') }));
    named('Put back');
    named('Clear my answer');
    render(
      viewOf(decision({ expensive: true, status: 'decided', answer: 'sso' })),
    );
    const confirm = button('Yes, this is my choice')?.getAttribute(
      'aria-label',
    );
    expect(confirm).toBe(`Yes, this is my choice: ${title}`);
  });

  it('offers Put back on an in-composer row', () => {
    render(viewOf(decision(), { entry: entry('in-composer') }));
    button('Put back')?.click();
    expect(emitted.putBack).toHaveBeenCalledWith('e1');
  });

  it('says a costly decision was recorded by Ptah and asks for the user own word', () => {
    render(
      viewOf(decision({ expensive: true, status: 'decided', answer: 'sso' })),
    );
    expect(el.textContent).toContain(
      'Recorded by Ptah, not answered on the page',
    );
    expect(button('Decide now')).toBeUndefined();
    button('Yes, this is my choice')?.click();
    expect(emitted.confirm).toHaveBeenCalledWith('sso');
  });

  it('shows the plain summary in Simple view and the technical one in Technical view', () => {
    const view = viewOf(
      decision({
        explain: 'A tenant is one community.',
        simple: { what: 'Keep groups apart.', meaning: 'It protects trust.' },
      }),
    );
    const depth = TestBed.inject(ViewDepthService);
    depth.set('simple');
    render(view);
    expect(el.textContent).toContain('Keep groups apart. It protects trust.');
    expect(el.textContent).not.toContain('A tenant is one community.');
    depth.set('technical');
    fixture.destroy();
    render(view);
    expect(el.textContent).toContain('A tenant is one community.');
  });
});
