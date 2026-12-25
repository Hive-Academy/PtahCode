import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ComposerRestoreService } from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';
import type { ProjectDecision, ProjectState } from '@ptah-extension/shared';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { ProjectStateStore } from '../state/project-state.store';
import { WaitingPanelComponent } from './waiting-panel.component';

const STATE_ID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const ROOT = '/work/app';

function decision(
  id: string,
  over: Partial<ProjectDecision> = {},
): ProjectDecision {
  return {
    id,
    title: `Decision ${id}?`,
    explain: `Explain ${id}.`,
    expensive: false,
    affects: [],
    options: [
      {
        id: 'a',
        label: 'Option A',
        description: 'a',
        costNow: 'x',
        costLater: 'y',
      },
      {
        id: 'b',
        label: 'Option B',
        description: 'b',
        costNow: 'x',
        costLater: 'y',
      },
    ],
    status: 'open',
    source: 'agent',
    ...over,
  };
}

function makeState(decisions: ProjectDecision[]): ProjectState {
  return {
    schemaVersion: 1,
    stateId: STATE_ID,
    revision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Brief' },
    status: 'waiting',
    facts: [],
    groups: [],
    parts: [],
    decisions,
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
  };
}

describe('WaitingPanelComponent', () => {
  // A small stand-in for the composer queue: restore adds lines, consume empties it.
  let queued: string[] = [];
  const restore = jest.fn((_tab: string, lines: string[]) => {
    queued = [...queued, ...lines];
  });
  const pendingFor = jest.fn(() =>
    queued.length > 0 ? queued.join('\n') : null,
  );
  const consume = jest.fn(() => {
    const text = queued.join('\n');
    queued = [];
    return text;
  });
  let fixture: ComponentFixture<WaitingPanelComponent>;
  let el: HTMLElement;
  let outbox: ProjectOutboxService;
  let store: ProjectStateStore;

  function setup(decisions: ProjectDecision[]): void {
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        {
          provide: ComposerRestoreService,
          useValue: { restore, pendingFor, consume },
        },
        {
          provide: TabManagerService,
          useValue: {
            tabs: signal<unknown[]>([]).asReadonly(),
            findTabByIdAcrossWorkspaces: jest.fn(),
          },
        },
      ],
    });
    outbox = TestBed.inject(ProjectOutboxService);
    store = TestBed.inject(ProjectStateStore);
    store.applyPull(ROOT, { kind: 'ok', state: makeState(decisions) });
    fixture = TestBed.createComponent(WaitingPanelComponent);
    // Load the record outside any computed, as the page shell does.
    outbox.recordFor(ROOT);
    fixture.componentRef.setInput('rootKey', ROOT);
    fixture.componentRef.setInput('tabId', 'tab-1');
    bind();
  }

  /** The page shell passes the current view; do the same after each change. */
  function bind(): void {
    fixture.componentRef.setInput('view', outbox.viewFor(ROOT)());
    fixture.detectChanges();
    el = fixture.nativeElement as HTMLElement;
  }

  const titles = (): string[] =>
    Array.from(el.querySelectorAll('h3 button')).map((b) =>
      (b.textContent ?? '').replace('▸', '').trim(),
    );
  const button = (text: string): HTMLButtonElement | undefined =>
    Array.from(el.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes(text),
    );
  const record = () => outbox.recordFor(ROOT)();
  const blocked = (): string =>
    el.querySelector('[data-testid="clear-blocked"]')?.textContent?.trim() ??
    '';

  beforeEach(() => {
    localStorage.clear();
    restore.mockClear();
    queued = [];
  });

  it('restores a refused native radio and lets the same option be retried after refresh', () => {
    setup([decision('one')]);
    const draft = jest.spyOn(outbox, 'draftDecision');
    const updated = decision('one', { title: 'Updated decision?' });
    store.applyPull(ROOT, {
      kind: 'ok',
      state: { ...makeState([updated]), revision: 2 },
    });
    const radios = el.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    const radio = radios[1];
    radio.focus();
    expect(document.activeElement).toBe(radio);

    radio.click();
    fixture.detectChanges();
    expect(document.activeElement).toBe(radio);
    expect(Array.from(radios, (input) => input.checked)).toEqual([false, false]);
    expect(
      el.querySelector('[data-testid="choice-changed"]')?.textContent,
    ).toContain(
      'The choice changed on the page. Check the new text and choose again.',
    );
    expect(record().entries).toEqual([]);
    expect(restore).not.toHaveBeenCalled();
    expect(draft).toHaveBeenCalledTimes(1);
    expect(draft.mock.results[0].value).toBe(false);

    bind();
    expect(document.activeElement).toBe(radio);
    expect(titles()).toEqual(['Updated decision?']);
    expect(el.querySelector('[data-testid="choice-changed"]')).toBeNull();
    radio.click();
    bind();
    expect(document.activeElement).toBe(radio);
    expect(radio.checked).toBe(true);
    expect(record().entries).toHaveLength(1);
    expect(record().entries[0]).toMatchObject({ value: 'b' });
    expect(record().entries[0].text).toContain(
      updated.title.replace(/\?$/, ''),
    );
    expect(draft).toHaveBeenCalledTimes(2);
    expect(draft).toHaveBeenLastCalledWith(ROOT, updated, 'b');
    expect(draft.mock.results[1].value).toBe(true);
    expect(restore).toHaveBeenCalledTimes(1);
    expect(el.querySelector('[data-testid="choice-changed"]')).toBeNull();
  });

  it('preserves focus on an unrelated button through refusal and refresh', () => {
    setup([decision('one')]);
    const other = el.querySelectorAll<HTMLButtonElement>('h3 button')[0];
    other.focus();
    expect(document.activeElement).toBe(other);
    store.applyPull(ROOT, {
      kind: 'ok',
      state: {
        ...makeState([decision('one', { title: 'Updated decision?' })]),
        revision: 2,
      },
    });
    el.querySelectorAll<HTMLInputElement>('input[type="radio"]')[1].click();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="choice-changed"]')).toBeTruthy();
    expect(document.activeElement).toBe(other);
    bind();
    expect(document.activeElement).toBe(other);
  });

  it('lists costly decisions first, then costly-after, then the rest', () => {
    setup([
      decision('plain'),
      decision('later', { expensiveAfter: 'launch' }),
      decision('costly', { expensive: true }),
    ]);
    expect(titles()).toEqual([
      'Decision costly?',
      'Decision later?',
      'Decision plain?',
    ]);
    expect(el.querySelector('h2')?.textContent).toContain('Open decisions');
    // The count and the next action live in the strip above, not here.
    expect(el.querySelector('[data-testid="waiting-count"]')).toBeNull();
    expect(el.querySelector('[data-testid="waiting-summary"]')).toBeNull();
  });

  it('opens the first row, gives it the one primary action and shows no "Start here" badge', () => {
    setup([decision('plain'), decision('costly', { expensive: true })]);
    const buttons = el.querySelectorAll<HTMLButtonElement>('h3 button');
    expect(buttons[0].getAttribute('aria-expanded')).toBe('true');
    expect(buttons[1].getAttribute('aria-expanded')).toBe('false');
    expect(el.textContent).not.toContain('Start here');
    buttons[1].click();
    fixture.detectChanges();
    expect(buttons[1].getAttribute('aria-expanded')).toBe('true');
    expect(buttons[0].getAttribute('aria-expanded')).toBe('false');
  });

  it('says nothing is waiting when every decision is recorded', () => {
    setup([decision('done', { status: 'decided', answer: 'a' })]);
    expect(el.querySelector('h2')?.textContent).toContain('No open decisions');
    expect(el.textContent).toContain('Every decision is recorded.');
    expect(el.querySelectorAll('ptah-decision-row')).toHaveLength(0);
  });

  it('never answers when the user decides later, and moves the row down', () => {
    setup([decision('one'), decision('two')]);
    button('Decide later')?.click();
    bind();
    expect(record().deferred).toEqual(['one']);
    expect(record().entries).toEqual([]);
    expect(titles()).toEqual(['Decision two?', 'Decision one?']);
    expect(el.textContent).toContain('Kept open');
  });

  it('saves a cheap answer in the outbox and can clear it', () => {
    setup([decision('one')]);
    (el.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement).click();
    bind();
    expect(record().entries.map((e) => e.text)).toEqual([
      'Decision one: Option B.',
    ]);
    // "Choose" stages the answer in the chat box of the wizard tab. It is never sent.
    expect(restore).toHaveBeenCalledWith('tab-1', ['Decision one: Option B.']);
    expect(record().entries.map((e) => e.phase)).toEqual(['in-composer']);
    expect(el.textContent).toContain('In your chat box');
    button('Clear my answer')?.click();
    bind();
    expect(record().entries).toEqual([]);
  });

  it('keeps the answer on the page when there is no wizard tab', () => {
    setup([decision('one')]);
    fixture.componentRef.setInput('tabId', null);
    bind();
    (el.querySelectorAll('input[type="radio"]')[1] as HTMLInputElement).click();
    bind();
    expect(restore).not.toHaveBeenCalled();
    expect(record().entries.map((e) => e.phase)).toEqual(['drafted']);
  });

  it('puts a costly-after decision with the costly ones and gives it the dialog', () => {
    setup([decision('later', { expensiveAfter: 'first-users' })]);
    expect(
      el.querySelector('[data-testid="costly-marker"]')?.textContent,
    ).toContain('Costly to change after the first users');
    expect(button('Decide now')).toBeDefined();
    expect(el.querySelectorAll('input[type="radio"]')).toHaveLength(0);
  });

  it('shows at most two badges on a row', () => {
    setup([
      decision('later', { expensiveAfter: 'first-users', source: 'agent' }),
    ]);
    outbox.defer(ROOT, 'later');
    bind();
    const row = el.querySelector('ptah-decision-row') as HTMLElement;
    const badges = row.querySelectorAll(
      '[data-ptah-badge], [data-ptah-status]',
    );
    // The cost marker and the standing; the source and "Start here" are gone.
    expect(badges).toHaveLength(2);
  });

  it('keeps a cheap decision (neither flag) inline, without the costly marker', () => {
    setup([decision('plain')]);
    expect(el.querySelector('[data-testid="costly-marker"]')).toBeNull();
    expect(button('Decide now')).toBeUndefined();
    expect(el.querySelectorAll('input[type="radio"]')).toHaveLength(2);
  });

  it('says which step a blocking decision holds up', () => {
    setup([
      decision('gate', { expensive: true, blocksStage: true }),
      decision('later', { status: 'deferred', blocksStage: true }),
      decision('optional', { status: 'deferred' }),
    ]);
    expect(el.querySelector('[data-testid="holds-up"]')?.textContent).toContain(
      'Holds up step 2',
    );
    expect(
      el.querySelector('[data-testid="waiting-summary"]')?.textContent,
    ).toContain(
      '1 decision needs your answer before the next step. 2 decisions are saved for later. ' +
        '1 of those saved for later needs an answer before the next step.',
    );
  });

  it('asks open questions next to the decisions and saves an answer to the outbox only', () => {
    setup([decision('one')]);
    const state = makeState([decision('one')]);
    state.questions = [
      {
        id: 'fee',
        label: 'What is the platform fee?',
        answer: null,
        source: 'agent',
      },
    ];
    store.applyPull(ROOT, { kind: 'ok', state: { ...state, revision: 2 } });
    bind();
    expect(el.textContent).toContain('Open questions (1)');
    const field = el.querySelector(
      'input[name="answer-fee"]',
    ) as HTMLInputElement;
    field.value = '5 percent';
    field.dispatchEvent(new Event('input'));
    button('Save answer')?.click();
    bind();
    expect(record().entries.map((e) => e.value)).toEqual(['5 percent']);
    expect(restore).not.toHaveBeenCalled();
  });

  it('opens the dialog for a costly decision and saves the chosen option', async () => {
    setup([decision('costly', { expensive: true })]);
    button('Decide now')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    const dialog = document.querySelector(
      '.cdk-dialog-container',
    ) as HTMLElement;
    expect(dialog).not.toBeNull();
    (
      dialog.querySelectorAll('input[type="radio"]')[0] as HTMLInputElement
    ).click();
    Array.from(dialog.querySelectorAll('button'))
      .find((b) => (b.textContent ?? '').includes('Save answer'))
      ?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    bind();
    expect(record().entries.map((e) => e.value)).toEqual(['a']);
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
  });

  it('keeps a costly decision open when its dialog is closed with Escape', async () => {
    setup([decision('costly', { expensive: true })]);
    button('Decide now')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    document
      .querySelector('[data-testid="native-modal-dialog"]')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
    fixture.detectChanges();
    await fixture.whenStable();
    bind();
    expect(record().entries).toEqual([]);
    expect(record().deferred).toEqual(['costly']);
    expect(document.querySelector('.cdk-dialog-container')).toBeNull();
  });

  it('puts an in-composer answer back in the chat box', () => {
    setup([decision('one')]);
    outbox.draftDecision(ROOT, decision('one'), 'a');
    outbox.composeDrafted(ROOT, 'tab-1');
    queued = []; // the chat box took the text
    restore.mockClear();
    bind();
    button('Put back')?.click();
    expect(restore).toHaveBeenCalledWith('tab-1', ['Decision one: Option A.']);
    fixture.detectChanges();
    expect(blocked()).toContain('delete one copy');
  });

  it('does not queue the answer twice when Put back is pressed while it waits', () => {
    setup([decision('one')]);
    outbox.draftDecision(ROOT, decision('one'), 'a');
    outbox.composeDrafted(ROOT, 'tab-1');
    restore.mockClear();
    bind();
    button('Put back')?.click();
    expect(restore).not.toHaveBeenCalled();
    expect(queued).toEqual(['Decision one: Option A.']);
  });

  it('tells the user why another choice did nothing, then lets them clear and choose again', () => {
    setup([decision('one')]);
    (el.querySelectorAll('input[type="radio"]')[0] as HTMLInputElement).click();
    queued = []; // the chat box took the text
    bind();
    const radios = el.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    radios[1].focus();
    expect(document.activeElement).toBe(radios[1]);
    radios[1].click();
    fixture.detectChanges();
    expect(blocked()).toContain('earlier answer is already in your chat box');
    expect(record().entries.map((e) => e.value)).toEqual(['a']);
    expect(document.activeElement).toBe(radios[1]);
    expect(radios[0].checked).toBe(true);
    expect(radios[1].checked).toBe(false);
    expect(el.querySelector('[data-testid="choice-changed"]')).toBeNull();

    button('Clear my answer')?.click();
    fixture.detectChanges();
    expect(record().entries).toEqual([]);
    expect(blocked()).toContain('If the text is still in your chat box');
    bind();
    (el.querySelectorAll('input[type="radio"]')[0] as HTMLInputElement).click();
    expect(record().entries.map((e) => e.value)).toEqual(['a']);
    fixture.detectChanges();
    expect(blocked()).toBe('');
  });

  it('shows a decision recorded by Ptah and writes a confirmation on "Yes, this is my choice"', () => {
    setup([
      decision('costly', { expensive: true, status: 'decided', answer: 'b' }),
    ]);
    expect(el.textContent).toContain(
      'Recorded by Ptah, not answered on the page',
    );
    button('Yes, this is my choice')?.click();
    expect(record().confirmations).toEqual({ costly: 'b' });
    bind();
    expect(el.querySelectorAll('ptah-decision-row')).toHaveLength(0);
    expect(el.querySelector('h2')?.textContent).toContain('No open decisions');
  });

  it('keeps the store free of answers: the panel writes no state', () => {
    setup([decision('one')]);
    const before = store.entry(ROOT)().state;
    button('Decide later')?.click();
    expect(store.entry(ROOT)().state).toBe(before);
  });
});
