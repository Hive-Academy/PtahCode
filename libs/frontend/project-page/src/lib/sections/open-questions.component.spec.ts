import { TestBed } from '@angular/core/testing';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { ProjectStateStore } from '../state/project-state.store';
import { OpenQuestionsComponent } from './open-questions.component';
import { makeState, outboxTestProviders, ROOT } from './section-test-data';

const state = makeState({
  decisions: [],
  questions: [
    { id: 'q1', label: 'Who pays?', why: 'Changes billing.', answer: null, source: 'agent' },
    { id: 'q2', label: 'Which region?', answer: 'EU', source: 'user' },
  ],
});

describe('OpenQuestionsComponent', () => {
  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({ providers: outboxTestProviders() });
  });

  function render() {
    TestBed.inject(ProjectStateStore).applyPull(ROOT, { kind: 'ok', state });
    const outbox = TestBed.inject(ProjectOutboxService);
    const fixture = TestBed.createComponent(OpenQuestionsComponent);
    const show = () => {
      fixture.componentRef.setInput('view', outbox.viewFor(ROOT)());
      fixture.detectChanges();
    };
    fixture.componentRef.setInput('rootKey', ROOT);
    show();
    return { fixture, outbox, show, root: fixture.nativeElement as HTMLElement };
  }

  function type(root: HTMLElement, value: string): void {
    const input = root.querySelector('input') as HTMLInputElement;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }

  const click = (root: HTMLElement, text: string) =>
    (
      [...root.querySelectorAll('button')].find((b) =>
        b.textContent?.includes(text),
      ) as HTMLButtonElement
    ).click();

  it('lists only unanswered questions, with the count and the why text', () => {
    const { root } = render();
    expect(root.querySelector('h2')?.textContent).toContain('Open questions (1)');
    expect(root.querySelector('[data-testid="question-q1"]')?.textContent).toContain('Changes billing.');
    expect(root.querySelector('[data-testid="question-q2"]')).toBeNull();
  });

  it('shows an empty state when nothing is open', () => {
    TestBed.inject(ProjectStateStore).applyPull(ROOT, {
      kind: 'ok',
      state: makeState({ decisions: [], questions: [] }),
    });
    const fixture = TestBed.createComponent(OpenQuestionsComponent);
    fixture.componentRef.setInput('view', TestBed.inject(ProjectOutboxService).viewFor(ROOT)());
    fixture.componentRef.setInput('rootKey', ROOT);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[data-testid="questions-empty"]')).not.toBeNull();
  });

  it('saves an answer into the outbox and offers to clear it', () => {
    const { root, show, outbox } = render();
    type(root, 'Members');
    click(root, 'Save answer');
    expect(outbox.recordFor(ROOT)().entries[0]).toMatchObject({
      kind: 'question',
      targetId: 'q1',
      value: 'Members',
      phase: 'drafted',
    });
    show();
    expect(root.textContent).toContain('Your answer: Members');
    expect(root.textContent).toContain('On the page, not sent yet');
    expect(root.querySelector('[data-testid="questions-status"]')?.textContent).toContain(
      'Answer saved on the page. Not sent yet.',
    );

    click(root, 'Clear my answer');
    expect(outbox.recordFor(ROOT)().entries).toHaveLength(0);
    show();
    expect(root.querySelector('input')).not.toBeNull();
  });

  it('refuses an empty answer with an inline error and saves nothing', () => {
    const { root, fixture, outbox } = render();
    click(root, 'Save answer');
    fixture.detectChanges();
    expect(root.querySelector('[role="alert"]')?.textContent).toContain('Type an answer first');
    expect(outbox.recordFor(ROOT)().entries).toHaveLength(0);
  });

  it('keeps "Clear my answer" off once the message was seen', () => {
    const { root, show, outbox } = render();
    type(root, 'Members');
    click(root, 'Save answer');
    const record = outbox.recordFor(ROOT)();
    // simulate the renderer having seen the message
    (outbox as unknown as { write(k: string, r: unknown): void }).write(ROOT, {
      ...record,
      entries: record.entries.map((e) => ({ ...e, phase: 'sent-seen' })),
    });
    show();
    expect([...root.querySelectorAll('button')].some((b) => b.textContent?.includes('Clear my answer'))).toBe(false);
    expect(root.textContent).toContain('Sent, waiting for Ptah to record it');
  });
});
