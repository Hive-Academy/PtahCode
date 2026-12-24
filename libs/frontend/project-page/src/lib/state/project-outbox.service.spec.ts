import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ComposerRestoreService } from '@ptah-extension/chat';
import { TabManagerService } from '@ptah-extension/chat-state';
import { ClaudeRpcService } from '@ptah-extension/core';
import type { ProjectDecision, ProjectState } from '@ptah-extension/shared';
import { parseOutboxRecord, type OutboxRecord } from './apply-outbox';
import {
  COMPOSER_TEXT_LEFT_MESSAGE,
  COMPOSER_TEXT_MESSAGE,
  ProjectOutboxService,
} from './project-outbox.service';
import { ProjectStateStore } from './project-state.store';

const A = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const B = '9b2d1c0e-7f6a-4b5c-9d8e-1f2a3b4c5d6e';
const ROOT = '/work/app';
const KEY = `ptah.projectOutbox.v2:${ROOT}`;

function auth(over: Partial<ProjectDecision> = {}): ProjectDecision {
  return {
    id: 'auth',
    title: 'How do people sign in?',
    explain: 'x',
    expensive: true,
    affects: [],
    options: [
      {
        id: 'sso',
        label: 'Single sign-on',
        description: 'a',
        costNow: 'x',
        costLater: 'y',
      },
      {
        id: 'pw',
        label: 'Passwords',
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

function makeState(over: Partial<ProjectState> = {}): ProjectState {
  return {
    schemaVersion: 1,
    stateId: A,
    revision: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Brief' },
    status: 'waiting',
    facts: [],
    groups: [],
    parts: [
      {
        id: 'api',
        name: 'API',
        class: 'build',
        role: 'x',
        talksTo: [],
        removable: true,
        included: true,
        color: 'c1',
        glyph: 'A',
        source: 'agent',
      },
    ],
    decisions: [auth()],
    questions: [
      { id: 'q1', label: 'Who pays?', answer: null, source: 'agent' },
    ],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
    ...over,
  };
}

function userMessage(rawContent: string, timestamp: number) {
  return {
    id: `m${timestamp}`,
    role: 'user',
    timestamp,
    rawContent,
    streamingState: null,
  };
}

describe('ProjectOutboxService', () => {
  const restore = jest.fn();
  // The composer queue: text waits here until the chat box shows it.
  const queue = new Map<string, string>();
  const fakeComposer = {
    restore: (tab: string, texts: readonly string[]) => {
      restore(tab, texts);
      const text = texts.filter((t) => t.trim()).join('\n');
      if (text)
        queue.set(tab, queue.has(tab) ? `${queue.get(tab)}\n${text}` : text);
    },
    pendingFor: (tab: string) => queue.get(tab) ?? null,
    consume: (tab: string) => {
      const text = queue.get(tab) ?? null;
      queue.delete(tab);
      return text;
    },
  };
  const tabList = signal<unknown[]>([]);
  const findAcross = jest.fn();
  let outbox: ProjectOutboxService;
  let store: ProjectStateStore;

  function setup(): void {
    TestBed.configureTestingModule({
      providers: [
        { provide: ClaudeRpcService, useValue: { call: jest.fn() } },
        { provide: ComposerRestoreService, useValue: fakeComposer },
        {
          provide: TabManagerService,
          useValue: {
            tabs: tabList.asReadonly(),
            findTabByIdAcrossWorkspaces: findAcross,
          },
        },
      ],
    });
    outbox = TestBed.inject(ProjectOutboxService);
    store = TestBed.inject(ProjectStateStore);
    store.applyPull(ROOT, { kind: 'ok', state: makeState() });
  }

  const record = () => outbox.recordFor(ROOT)();
  const stored = (): OutboxRecord | null => {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as OutboxRecord) : null;
  };

  beforeEach(() => {
    localStorage.clear();
    restore.mockReset();
    queue.clear();
    findAcross.mockReset();
    tabList.set([]);
    jest.spyOn(Date, 'now').mockReturnValue(1_000);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('drafting', () => {
    beforeEach(setup);

    function twoQuestions(): void {
      store.applyPull(ROOT, {
        kind: 'ok',
        state: makeState({
          revision: 2,
          questions: [
            { id: 'q1', label: 'Q one', answer: null, source: 'agent' },
            { id: 'q2', label: 'Q two', answer: null, source: 'agent' },
          ],
        }),
      });
    }

    it('drafts a decision answer as one sentence and saves it', () => {
      expect(outbox.draftDecision(ROOT, auth(), 'sso')).toBe(true);
      const [entry] = record().entries;
      expect(entry).toMatchObject({
        kind: 'decision',
        targetId: 'auth',
        value: 'sso',
        text: 'How do people sign in: Single sign-on.',
        phase: 'drafted',
      });
      expect(record().stateId).toBe(A);
      expect(stored()?.entries).toHaveLength(1);
      expect(outbox.viewFor(ROOT)()?.decisions[0].standing).toBe('drafted');
    });

    it('refuses a displayed decision superseded by a newer cost horizon', () => {
      const displayed = auth();
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({ revision: 2, decisions: [auth({ expensiveAfter: 'Launch' })] }),
      });
      expect(outbox.draftDecision(ROOT, displayed, 'sso')).toBe(false);
      expect(outbox.confirmChoice(ROOT, displayed, 'sso')).toBe(false);
      expect(stored()).toBeNull();
      expect(record().entries).toEqual([]);
      expect(record().confirmations).toEqual({});
      const current = auth({ expensiveAfter: 'Launch' });
      expect(outbox.draftDecision(ROOT, current, 'sso')).toBe(true);
      expect(outbox.confirmChoice(ROOT, current, 'sso')).toBe(true);
    });

    it('replaces an earlier answer for the same decision', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.draftDecision(ROOT, auth(), 'pw');
      expect(record().entries).toHaveLength(1);
      expect(record().entries[0].value).toBe('pw');
    });

    it('refuses an unknown option and a blank answer', () => {
      expect(outbox.draftDecision(ROOT, auth(), 'nope')).toBe(false);
      expect(
        outbox.draftQuestion(ROOT, { id: 'q1', label: 'Who pays?' }, '  '),
      ).toBe(false);
      expect(record().entries).toEqual([]);
    });

    it('refuses an answer the file already records', () => {
      store.applyPull(ROOT, {
        kind: 'ok',
        state: makeState({
          decisions: [auth({ status: 'decided', answer: 'sso' })],
        }),
      });
      expect(outbox.draftDecision(ROOT, auth(), 'sso')).toBe(false);
      expect(record().entries).toEqual([]);
    });

    it('drafts a question answer and a part removal', () => {
      expect(
        outbox.draftQuestion(
          ROOT,
          { id: 'q1', label: 'Who pays?' },
          'The buyer',
        ),
      ).toBe(true);
      expect(outbox.draftPartRemoval(ROOT, { id: 'api', name: 'API' })).toBe(
        true,
      );
      expect(record().entries.map((e) => e.text)).toEqual([
        'Who pays: The buyer.',
        'Remove the part "API" from the project.',
      ]);
    });

    it('defers without answering, and a later answer ends the deferral', () => {
      outbox.defer(ROOT, 'auth');
      outbox.defer(ROOT, 'auth');
      expect(record().deferred).toEqual(['auth']);
      expect(record().entries).toEqual([]);
      expect(outbox.viewFor(ROOT)()?.decisions[0].standing).toBe('deferred');
      outbox.draftDecision(ROOT, auth(), 'pw');
      expect(record().deferred).toEqual([]);
    });

    it('withdraws a drafted or in-composer entry and never a sent one', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      const id = record().entries[0].id;
      expect(outbox.withdraw(ROOT, id)).toBe(true);
      expect(record().entries).toEqual([]);
      expect(stored()).toBeNull();

      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      const inComposer = record().entries[0].id;
      expect(outbox.withdraw(ROOT, inComposer)).toBe(true);
      expect(outbox.withdraw(ROOT, inComposer)).toBe(false);
    });

    it('takes a queued in-composer text out of the composer queue and keeps the others', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.draftPartRemoval(ROOT, { id: 'api', name: 'API' });
      outbox.composeDrafted(ROOT, 'tab-1');
      const first = record().entries[0].id;
      expect(outbox.withdrawBlockReason(ROOT, first)).toBeNull();
      expect(outbox.withdraw(ROOT, first)).toBe(true);
      expect(queue.get('tab-1')).toBe(
        'Remove the part "API" from the project.',
      );
    });

    it('withdraws only the whole queued line, never a text that sits inside another line', () => {
      twoQuestions();
      outbox.draftQuestion(ROOT, { id: 'q1', label: 'Meal Plan?' }, 'Free');
      outbox.draftQuestion(ROOT, { id: 'q2', label: 'Plan?' }, 'Free');
      outbox.composeDrafted(ROOT, 'tab-1');
      const [meal, plan] = record().entries;
      expect(queue.get('tab-1')).toBe('Meal Plan: Free.\nPlan: Free.');
      expect(outbox.withdraw(ROOT, plan.id)).toBe(true);
      expect(queue.get('tab-1')).toBe('Meal Plan: Free.');
      expect(outbox.withdraw(ROOT, meal.id)).toBe(true);
      expect(queue.has('tab-1')).toBe(false);
    });

    it('takes a line out of the queue by whole line, not out of the longer line before it', () => {
      twoQuestions();
      // The longer line is queued first and holds the shorter one as its tail.
      outbox.draftQuestion(ROOT, { id: 'q1', label: 'Meal Plan?' }, 'Free');
      outbox.draftQuestion(ROOT, { id: 'q2', label: 'Plan?' }, 'Free');
      outbox.composeDrafted(ROOT, 'tab-1');
      const plan = record().entries[1];
      outbox.withdraw(ROOT, plan.id);
      expect(queue.get('tab-1')).toBe('Meal Plan: Free.');
    });

    it('cuts exactly one copy when the same line is queued twice', () => {
      twoQuestions();
      outbox.draftQuestion(ROOT, { id: 'q1', label: 'Plan?' }, 'Free');
      outbox.draftQuestion(ROOT, { id: 'q2', label: 'Plan?' }, 'Free');
      outbox.composeDrafted(ROOT, 'tab-1');
      outbox.withdraw(ROOT, record().entries[0].id);
      expect(queue.get('tab-1')).toBe('Plan: Free.');
    });

    it('does not count a text inside another queued line as still waiting', () => {
      twoQuestions();
      outbox.draftQuestion(ROOT, { id: 'q1', label: 'Meal Plan?' }, 'Free');
      outbox.draftQuestion(ROOT, { id: 'q2', label: 'Plan?' }, 'Free');
      outbox.composeDrafted(ROOT, 'tab-1');
      const plan = record().entries[1];
      queue.set('tab-1', 'Meal Plan: Free.'); // the chat box took "Plan: Free."
      expect(outbox.putBack(ROOT, 'tab-1', plan.id)).toBe(true);
      expect(queue.get('tab-1')).toBe('Meal Plan: Free.\nPlan: Free.');
    });

    it('clears an in-composer answer whose text already reached the chat box, and says the text may remain', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      const id = record().entries[0].id;
      queue.clear(); // the chat box took the text
      expect(outbox.withdrawBlockReason(ROOT, id)).toBeNull();
      expect(outbox.clearAnswer(ROOT, id)).toEqual({
        cleared: true,
        message: COMPOSER_TEXT_LEFT_MESSAGE,
      });
      expect(record().entries).toEqual([]);
    });

    it('withdraws such an answer too, so the part-removal undo works', () => {
      outbox.draftPartRemoval(ROOT, { id: 'api', name: 'API' });
      outbox.composeDrafted(ROOT, 'tab-1');
      const id = record().entries[0].id;
      queue.clear();
      expect(outbox.withdraw(ROOT, id)).toBe(true);
      expect(record().entries).toEqual([]);
    });

    it('says nothing extra when the cleared text was still in the composer queue, and takes it out', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      const id = record().entries[0].id;
      expect(outbox.clearAnswer(ROOT, id)).toEqual({
        cleared: true,
        message: null,
      });
      expect(queue.has('tab-1')).toBe(false);
    });

    it('never clears an answer Ptah already has, and says why', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      const id = record().entries[0].id;
      tabList.set([
        {
          id: 'tab-1',
          messages: [
            userMessage('How do people sign in: Single sign-on.', 2_000),
          ],
        },
      ]);
      TestBed.tick();
      expect(outbox.clearAnswer(ROOT, id)).toEqual({
        cleared: false,
        message: 'Ptah already has this answer.',
      });
      expect(record().entries).toHaveLength(1);
    });

    it('removes the old queued text when a draft replaces an in-composer entry', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      expect(outbox.draftDecision(ROOT, auth(), 'pw')).toBe(true);
      expect(queue.has('tab-1')).toBe(false);
      expect(record().entries).toHaveLength(1);
      expect(record().entries[0]).toMatchObject({
        value: 'pw',
        phase: 'drafted',
      });
    });

    it('does not replace an in-composer draft whose text is already in the chat box, and says why', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      expect(outbox.draftBlockReason(ROOT, 'decision', 'auth')).toBeNull();
      queue.clear();
      expect(outbox.draftBlockReason(ROOT, 'decision', 'auth')).toBe(
        COMPOSER_TEXT_MESSAGE,
      );
      expect(outbox.draftBlockReason(ROOT, 'question', 'q1')).toBeNull();
      expect(outbox.draftDecision(ROOT, auth(), 'pw')).toBe(false);
      expect(record().entries[0]).toMatchObject({
        value: 'sso',
        phase: 'in-composer',
      });
    });

    it('lets the user choose again after clearing an answer that is in the chat box', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      queue.clear();
      outbox.clearAnswer(ROOT, record().entries[0].id);
      expect(outbox.draftDecision(ROOT, auth(), 'pw')).toBe(true);
    });

    it('keeps the text of a long answer within the bound the stored record accepts', () => {
      const label = 'Who pays for the whole thing and why?';
      expect(
        outbox.draftQuestion(ROOT, { id: 'q1', label }, 'x'.repeat(1_500)),
      ).toBe(true);
      const [entry] = record().entries;
      expect(entry.text.length).toBeLessThanOrEqual(1_500);
      expect(entry.value.length).toBeLessThanOrEqual(1_500);
      // What was written is read back: nothing is lost on the next load.
      expect(parseOutboxRecord(localStorage.getItem(KEY) ?? '')).toEqual(
        record(),
      );
    });
  });

  describe('chat box', () => {
    beforeEach(setup);

    it('composes only drafted entries once and marks them in-composer', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.draftPartRemoval(ROOT, { id: 'api', name: 'API' });
      expect(outbox.composeDrafted(ROOT, 'tab-1')).toBe(2);
      expect(restore).toHaveBeenCalledTimes(1);
      expect(restore).toHaveBeenCalledWith('tab-1', [
        'How do people sign in: Single sign-on.',
        'Remove the part "API" from the project.',
      ]);
      expect(record().entries.map((e) => e.phase)).toEqual([
        'in-composer',
        'in-composer',
      ]);
      expect(record().entries[0].composedAt).toBe(1_000);

      expect(outbox.composeDrafted(ROOT, 'tab-1')).toBe(0);
      expect(restore).toHaveBeenCalledTimes(1);

      outbox.draftQuestion(ROOT, { id: 'q1', label: 'Who pays?' }, 'The buyer');
      expect(outbox.composeDrafted(ROOT, 'tab-1')).toBe(1);
      expect(restore).toHaveBeenLastCalledWith('tab-1', [
        'Who pays: The buyer.',
      ]);
    });

    it('puts one in-composer entry back, and nothing else', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      const id = record().entries[0].id;
      expect(outbox.putBack(ROOT, 'tab-1', id)).toBe(false);
      outbox.composeDrafted(ROOT, 'tab-1');
      queue.clear(); // the chat box took the text
      restore.mockClear();
      expect(outbox.putBack(ROOT, 'tab-1', id)).toBe(true);
      expect(restore).toHaveBeenCalledWith('tab-1', [
        'How do people sign in: Single sign-on.',
      ]);
      expect(record().entries[0].phase).toBe('in-composer');
    });

    it('does not queue the text a second time while it still waits for the chat box', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      const id = record().entries[0].id;
      restore.mockClear();
      expect(outbox.putBack(ROOT, 'tab-1', id)).toBe(false);
      expect(restore).not.toHaveBeenCalled();
      expect(queue.get('tab-1')).toBe('How do people sign in: Single sign-on.');
    });

    it('turns in-composer into sent-seen when a user message holds the text, and stores the confirmation', () => {
      const tab = { id: 'tab-1', messages: [] as unknown[] };
      tabList.set([tab]);
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      TestBed.tick();
      expect(record().entries[0].phase).toBe('in-composer');

      tabList.set([
        {
          ...tab,
          messages: [
            userMessage('Okay.\nHow do people sign in: Single sign-on.', 2_000),
          ],
        },
      ]);
      TestBed.tick();
      expect(record().entries[0].phase).toBe('sent-seen');
      expect(record().confirmations).toEqual({ auth: 'sso' });
      expect(stored()?.confirmations).toEqual({ auth: 'sso' });
      const changed = auth({ title: 'How do paying customers sign in?' });
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({ revision: 2, decisions: [changed] }),
      });
      TestBed.tick();
      expect(record().confirmations).toEqual({});
      expect(outbox.storageNotice()).toContain('Please confirm it again');
    });

    it.each([
      ['Hosting Plan: Free.', false],
      ['Plan: Free. More text.', false],
      ['Okay.\nPlan: Free.\nThanks.', true],
      ['Okay.\r\nPlan: Free.\r\nThanks.', true],
      ['Okay.\nPlan: Free.  \t\nThanks.', true],
    ])('matches only whole answer lines in %j', (message, sent) => {
      const decision = auth({
        title: 'Plan',
        options: [
          { id: 'free', label: 'Free', description: 'x', costNow: 'x', costLater: 'y' },
        ],
      });
      store.applyPull(ROOT, {
        kind: 'ok',
        state: makeState({ revision: 2, decisions: [decision] }),
      });
      outbox.draftDecision(ROOT, decision, 'free');
      outbox.composeDrafted(ROOT, 'tab-1');
      expect(record().entries[0].text).toBe('Plan: Free.');
      tabList.set([{ id: 'tab-1', messages: [userMessage(message, 2_000)] }]);
      TestBed.tick();
      expect(record().entries[0].phase).toBe(sent ? 'sent-seen' : 'in-composer');
      expect(record().confirmations).toEqual(sent ? { auth: 'free' } : {});
      expect(stored()?.confirmations).toEqual(sent ? { auth: 'free' } : {});
    });

    it('counts a multi-line answer as sent when an inner line ends with a space', () => {
      const state = makeState({
        revision: 2,
        openQuestions: [{ id: 'q1', label: 'Who pays?' }],
      } as Partial<ProjectState>);
      store.applyPull(ROOT, { kind: 'ok', state });
      outbox.draftQuestion(
        ROOT,
        { id: 'q1', label: 'Who pays?' },
        'The clinic \nand the patient',
      );
      outbox.composeDrafted(ROOT, 'tab-1');
      const text = record().entries[0].text;
      expect(text).toContain(' \n');
      tabList.set([{ id: 'tab-1', messages: [userMessage(text, 2_000)] }]);
      TestBed.tick();
      expect(record().entries[0].phase).toBe('sent-seen');
    });

    it('does not count an older message, an assistant message, or other text', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      tabList.set([
        {
          id: 'tab-1',
          messages: [
            userMessage('How do people sign in: Single sign-on.', 999),
            {
              ...userMessage('How do people sign in: Single sign-on.', 2_000),
              role: 'assistant',
            },
            userMessage('something else', 2_000),
          ],
        },
      ]);
      TestBed.tick();
      expect(record().entries[0].phase).toBe('in-composer');
      expect(record().confirmations).toEqual({});
    });

    it('does not count a message from another session that holds the exact text', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      tabList.set([
        {
          id: 'tab-1',
          messages: [
            {
              ...userMessage('How do people sign in: Single sign-on.', 2_000),
              inboundPeer: { label: 'lane' },
            },
          ],
        },
      ]);
      TestBed.tick();
      expect(record().entries[0].phase).toBe('in-composer');
      expect(record().confirmations).toEqual({});
      expect(stored()?.confirmations).toEqual({});
    });

    it('finds the tab across workspaces when it is not in the active set', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      findAcross.mockReturnValue({
        tab: {
          id: 'tab-1',
          messages: [
            userMessage('How do people sign in: Single sign-on.', 1_500),
          ],
        },
        workspacePath: ROOT,
      });
      tabList.set([]);
      TestBed.tick();
      expect(record().entries[0].phase).toBe('sent-seen');
    });
  });

  describe('confirmation and reconcile', () => {
    beforeEach(setup);

    it('stores a confirmation for the option the file holds', () => {
      store.applyPull(ROOT, {
        kind: 'ok',
        state: makeState({
          decisions: [auth({ status: 'decided', answer: 'sso' })],
        }),
      });
      TestBed.tick();
      expect(outbox.viewFor(ROOT)()?.decisions[0].needsConfirmation).toBe(true);
      outbox.confirmChoice(ROOT, auth(), 'sso');
      expect(outbox.viewFor(ROOT)()?.decisions[0].confirmed).toBe(true);
      expect(outbox.viewFor(ROOT)()?.canCreate).toBe(true);
    });

    it('removes the entry when the file records it and keeps the confirmation', () => {
      const tab = { id: 'tab-1', messages: [] as unknown[] };
      tabList.set([tab]);
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      tabList.set([
        {
          ...tab,
          messages: [
            userMessage('How do people sign in: Single sign-on.', 1_000),
          ],
        },
      ]);
      TestBed.tick();
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({
          revision: 2,
          decisions: [auth({ status: 'decided', answer: 'sso' })],
        }),
      });
      TestBed.tick();
      expect(record().entries).toEqual([]);
      expect(outbox.viewFor(ROOT)()?.decisions[0].confirmed).toBe(true);
    });

    it('lets the file win when it holds a different answer', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({
          revision: 2,
          decisions: [auth({ status: 'decided', answer: 'pw' })],
        }),
      });
      TestBed.tick();
      expect(record().entries).toEqual([]);
      expect(outbox.viewFor(ROOT)()?.decisions[0].standing).toBe('decided');
    });

    it('takes the queued text out of the composer when the file contradicts the answer', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.draftPartRemoval(ROOT, { id: 'api', name: 'API' });
      outbox.composeDrafted(ROOT, 'tab-1');
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({
          revision: 2,
          decisions: [auth({ status: 'decided', answer: 'pw' })],
        }),
      });
      TestBed.tick();
      expect(record().entries).toHaveLength(1);
      expect(queue.get('tab-1')).toBe(
        'Remove the part "API" from the project.',
      );
    });

    it('removes only the obsolete queued answer when its option changes while open', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.draftPartRemoval(ROOT, { id: 'api', name: 'API' });
      outbox.composeDrafted(ROOT, 'tab-1');
      const changed = auth();
      changed.options[0].label = 'Paid';
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({ revision: 2, decisions: [changed] }),
      });
      TestBed.tick();
      expect(queue.get('tab-1')).toBe('Remove the part "API" from the project.');
      expect(outbox.storageNotice()).toContain('Please confirm it again');
    });

    it('removes a contradicted answer from its originating tab after another tab opens the root', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      const text = record().entries[0].text;
      outbox.bindTab(ROOT, 'tab-2');
      fakeComposer.restore('tab-2', [text]);

      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({
          revision: 2,
          decisions: [auth({ status: 'decided', answer: 'pw' })],
        }),
      });
      TestBed.tick();

      expect(record().entries).toEqual([]);
      expect(queue.has('tab-1')).toBe(false);
      expect(queue.get('tab-2')).toBe(text);
    });

    it('takes the queued text out of the composer when the file is a new project', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({ stateId: B, revision: 1 }),
      });
      TestBed.tick();
      expect(record().entries).toEqual([]);
      expect(queue.has('tab-1')).toBe(false);
    });

    it('leaves text the chat box already took, and does not throw', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.composeDrafted(ROOT, 'tab-1');
      queue.clear(); // the chat box took the text
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({
          revision: 2,
          decisions: [auth({ status: 'decided', answer: 'pw' })],
        }),
      });
      TestBed.tick();
      expect(record().entries).toEqual([]);
    });

    it('discards the record when the file is a new project', () => {
      outbox.draftDecision(ROOT, auth(), 'sso');
      outbox.confirmChoice(ROOT, auth(), 'sso');
      store.applyPush(ROOT, {
        kind: 'ok',
        state: makeState({ stateId: B, revision: 1 }),
      });
      TestBed.tick();
      expect(record()).toEqual({
        stateId: B,
        entries: [],
        confirmations: {},
        deferred: [],
      });
      expect(stored()).toBeNull();
    });
  });

  describe('storage', () => {
    it.each([undefined, 'tab-1'])('restores a record with originating tab %s', (tabId) => {
      const saved: OutboxRecord = {
        stateId: A,
        entries: [
          {
            id: 'e1',
            kind: 'decision',
            targetId: 'auth',
            value: 'sso',
            text: 'How do people sign in: Single sign-on.',
            phase: 'in-composer',
            createdAt: 1,
            composedAt: 2,
            ...(tabId && { tabId }),
          },
        ],
        confirmations: {},
        deferred: ['auth'],
      };
      localStorage.setItem(KEY, JSON.stringify(saved));
      setup();
      expect(record()).toEqual(saved);
      TestBed.tick();
      expect(record()).toEqual(saved);
      outbox.bindTab(ROOT, 'tab-2');
      expect(record().entries[0].tabId).toBe(tabId ?? 'tab-2');
    });

    it('discards a record of another project when the file is read', () => {
      localStorage.setItem(
        KEY,
        JSON.stringify({
          stateId: B,
          entries: [],
          confirmations: { auth: 'sso' },
          deferred: [],
        }),
      );
      setup();
      outbox.recordFor(ROOT);
      TestBed.tick();
      expect(record().confirmations).toEqual({});
      expect(record().stateId).toBe(A);
    });

    it('discards a corrupt record and removes it', () => {
      localStorage.setItem(KEY, '{broken');
      setup();
      expect(record().entries).toEqual([]);
      expect(localStorage.getItem(KEY)).toBeNull();
      expect(outbox.storageNotice()).toMatch(/could not be read/);
    });

    it('keeps the readable answers and tells the user when one stored answer is unreadable', () => {
      const good = {
        id: 'e1',
        kind: 'question',
        targetId: 'q1',
        value: 'The buyer',
        text: 'Who pays: The buyer.',
        phase: 'drafted',
        createdAt: 1,
      };
      localStorage.setItem(
        KEY,
        JSON.stringify({
          stateId: A,
          entries: [good, { ...good, id: 'e2', text: 'x'.repeat(1_501) }],
          confirmations: { auth: 'sso' },
          deferred: ['theme'],
        }),
      );
      setup();
      expect(record().entries.map((e) => e.id)).toEqual(['e1']);
      expect(record().confirmations).toEqual({ auth: 'sso' });
      expect(record().deferred).toEqual(['theme']);
      expect(outbox.storageNotice()).toMatch(/could not be read/);
    });

    it('falls back to memory with a notice when storage cannot be written', () => {
      setup();
      jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('quota');
      });
      expect(outbox.draftDecision(ROOT, auth(), 'sso')).toBe(true);
      expect(record().entries).toHaveLength(1);
      expect(outbox.storageNotice()).toMatch(/this session only/);
    });

    it('falls back to memory with a notice when storage cannot be read', () => {
      jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('denied');
      });
      setup();
      expect(record().entries).toEqual([]);
      expect(outbox.storageNotice()).not.toBeNull();
      expect(outbox.draftDecision(ROOT, auth(), 'sso')).toBe(true);
    });
  });
});
