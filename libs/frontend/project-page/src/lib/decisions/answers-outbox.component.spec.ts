import { signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ComposerRestoreService } from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';
import type { ProjectDecision, ProjectState } from '@ptah-extension/shared';
import { ProjectOutboxService } from '../state/project-outbox.service';
import { ProjectStateStore } from '../state/project-state.store';
import { AnswersOutboxComponent } from './answers-outbox.component';

const STATE_ID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const ROOT = '/work/app';

function decision(id: string): ProjectDecision {
  return {
    id,
    title: `Decision ${id}?`,
    explain: 'x',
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
  };
}

const DECISIONS = [decision('one'), decision('two'), decision('three')];

function makeState(): ProjectState {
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
    decisions: DECISIONS,
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
  };
}

describe('AnswersOutboxComponent', () => {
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
  let fixture: ComponentFixture<AnswersOutboxComponent>;
  let el: HTMLElement;
  let outbox: ProjectOutboxService;

  function bind(tabId: string | null = 'tab-1'): void {
    fixture.componentRef.setInput('view', outbox.viewFor(ROOT)());
    fixture.componentRef.setInput('rootKey', ROOT);
    fixture.componentRef.setInput('tabId', tabId);
    fixture.detectChanges();
  }

  const live = (): string =>
    (el.querySelector('[role="status"]')?.textContent ?? '').trim();
  const compose = (): HTMLButtonElement | undefined =>
    Array.from(el.querySelectorAll('button')).find((b) =>
      (b.textContent ?? '').includes('Put in chat box'),
    );

  beforeEach(() => {
    localStorage.clear();
    restore.mockClear();
    queued = [];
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
    TestBed.inject(ProjectStateStore).applyPull(ROOT, {
      kind: 'ok',
      state: makeState(),
    });
    outbox.recordFor(ROOT);
    fixture = TestBed.createComponent(AnswersOutboxComponent);
    el = fixture.nativeElement as HTMLElement;
    bind();
  });

  it('renders no bar and an empty live region when nothing waits', () => {
    expect(compose()).toBeUndefined();
    expect(el.querySelector('[role="status"]')).not.toBeNull();
    expect(live()).toBe('');
  });

  it('counts answers that are on the page and not sent', () => {
    outbox.draftDecision(ROOT, DECISIONS[0], 'a');
    bind();
    expect(el.textContent).toContain(
      '1 answer on the page, not sent to Ptah yet. You send them.',
    );
    outbox.draftDecision(ROOT, DECISIONS[1], 'b');
    bind();
    expect(el.textContent).toContain(
      '2 answers on the page, not sent to Ptah yet. You send them.',
    );
  });

  it('puts only the drafted answers in the chat box and never sends', () => {
    outbox.draftDecision(ROOT, DECISIONS[0], 'a');
    outbox.composeDrafted(ROOT, 'tab-1');
    restore.mockClear();
    outbox.draftDecision(ROOT, DECISIONS[1], 'b');
    outbox.draftDecision(ROOT, DECISIONS[2], 'a');
    bind();
    expect(el.textContent).toContain('1 answer already in your chat box.');
    compose()?.click();
    expect(restore).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledWith('tab-1', [
      'Decision two: Option B.',
      'Decision three: Option A.',
    ]);
    bind();
    expect(
      outbox
        .recordFor(ROOT)()
        .entries.every((e) => e.phase === 'in-composer'),
    ).toBe(true);
    expect(compose()).toBeUndefined();
    expect(el.textContent).toContain('3 answers in your chat box.');
  });

  it('keeps the button off without a tab', () => {
    outbox.draftDecision(ROOT, DECISIONS[0], 'a');
    bind(null);
    expect(compose()?.disabled).toBe(true);
    compose()?.click();
    expect(restore).not.toHaveBeenCalled();
  });

  it('changes the live text only when the number of unsent answers grows', () => {
    outbox.draftDecision(ROOT, DECISIONS[0], 'a');
    bind();
    expect(live()).toBe('Answer saved on the page. Not sent yet.');
    outbox.draftDecision(ROOT, DECISIONS[1], 'a');
    bind();
    const two = live();
    expect(two).toBe('Answer saved on the page. 2 answers not sent yet.');
    // Changing an answer, or moving it to the chat box, keeps the count.
    outbox.draftDecision(ROOT, DECISIONS[1], 'b');
    outbox.composeDrafted(ROOT, 'tab-1');
    bind();
    expect(live()).toBe(two);
    // Clearing the last answers empties the region.
    for (const entry of outbox.recordFor(ROOT)().entries) {
      outbox.withdraw(ROOT, entry.id);
    }
    bind();
    expect(live()).toBe('');
  });

  it('shows the storage notice when answers cannot be saved', () => {
    const setItem = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('full');
      });
    outbox.draftDecision(ROOT, DECISIONS[0], 'a');
    bind();
    expect(el.textContent).toContain('for this session only');
    setItem.mockRestore();
  });
});
