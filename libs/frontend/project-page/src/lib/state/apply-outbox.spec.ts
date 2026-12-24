import type { ProjectDecision, ProjectState } from '@ptah-extension/shared';
import {
  applyOutbox,
  choiceFingerprint,
  confirmedOption,
  decisionAnswerText,
  emptyOutboxRecord,
  parseOutboxRecord,
  parseOutboxRecordCounting,
  partRemovalText,
  questionAnswerText,
  reconcileOutbox,
  type OutboxEntry,
  type OutboxRecord,
} from './apply-outbox';

const STATE_ID = '3f1c2d4e-5a6b-4c7d-8e9f-0a1b2c3d4e5f';

function decision(over: Partial<ProjectDecision> = {}): ProjectDecision {
  return {
    id: 'auth',
    title: 'How do people sign in?',
    explain: 'Costly to change later.',
    expensive: true,
    affects: [],
    options: [
      {
        id: 'sso',
        label: 'Single sign-on',
        recommended: true,
        description: 'Use the company login.',
        costNow: 'Two days',
        costLater: 'A week',
      },
      {
        id: 'pw',
        label: 'Passwords',
        description: 'Store hashed passwords.',
        costNow: 'One day',
        costLater: 'Two weeks',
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
    stateId: STATE_ID,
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
        role: 'Serves data',
        talksTo: [],
        removable: true,
        included: true,
        color: 'c1',
        glyph: 'A',
        source: 'agent',
      },
    ],
    decisions: [
      decision({ id: 'theme', title: 'Which theme?', expensive: false }),
      decision(),
    ],
    questions: [
      { id: 'q1', label: 'Who pays?', answer: null, source: 'agent' },
    ],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
    ...over,
  };
}

function entry(over: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    id: 'e1',
    kind: 'decision',
    targetId: 'auth',
    value: 'sso',
    text: 'How do people sign in: Single sign-on.',
    phase: 'drafted',
    createdAt: 10,
    ...over,
  };
}

function record(over: Partial<OutboxRecord> = {}): OutboxRecord {
  return { ...emptyOutboxRecord(STATE_ID), ...over };
}

function confirmation(choice = decision()): Partial<OutboxRecord> {
  const option = choice.options[0];
  return {
    confirmations: { [choice.id]: option.id },
    confirmationFingerprints: { [choice.id]: choiceFingerprint(choice, option) },
  };
}

function reload(saved: OutboxRecord): OutboxRecord {
  const parsed = parseOutboxRecord(JSON.stringify(saved));
  if (!parsed) throw new Error('Could not read the saved outbox');
  return parsed;
}

describe('outbox text', () => {
  it('writes one plain sentence for each kind of answer', () => {
    expect(decisionAnswerText({ title: 'How do people sign in?' }, 'SSO')).toBe(
      'How do people sign in: SSO.',
    );
    expect(questionAnswerText({ label: 'Who pays?' }, ' the buyer ')).toBe(
      'Who pays: the buyer.',
    );
    expect(questionAnswerText({ label: 'Who pays?' }, 'Nobody!')).toBe(
      'Who pays: Nobody!',
    );
    expect(partRemovalText({ name: 'API' })).toBe(
      'Remove the part "API" from the project.',
    );
  });

  it('never writes text that the reader would reject', () => {
    const long = 'x'.repeat(1_500);
    const texts = [
      questionAnswerText({ label: 'Who pays for all of it?' }, long),
      decisionAnswerText({ title: 'T'.repeat(1_400) }, 'O'.repeat(400)),
      partRemovalText({ name: 'P'.repeat(1_600) }),
    ];
    for (const text of texts) {
      expect(text.length).toBeLessThanOrEqual(1_500);
      const raw = JSON.stringify(record({ entries: [entry({ text })] }));
      expect(parseOutboxRecordCounting(raw)?.dropped).toBe(0);
    }
  });
});

describe('parseOutboxRecord', () => {
  it('reads back what was written', () => {
    const stored = record({
      entries: [entry({ phase: 'in-composer', composedAt: 12 })],
      confirmations: { auth: 'sso' },
      deferred: ['theme'],
    });
    expect(parseOutboxRecord(JSON.stringify(stored))).toEqual(stored);
  });

  it.each([
    ['not json', '{nope'],
    ['not an object', '[]'],
    [
      'no stateId',
      JSON.stringify({ entries: [], confirmations: {}, deferred: [] }),
    ],
    [
      'a confirmation that is not text',
      JSON.stringify({ ...record(), confirmations: { auth: 3 } }),
    ],
    [
      'deferred ids that are not text',
      JSON.stringify({ ...record(), deferred: [1] }),
    ],
  ])('discards a record with %s', (_name, raw) => {
    expect(parseOutboxRecord(raw)).toBeNull();
  });

  it('leaves out an entry it cannot read and keeps the rest of the record', () => {
    const good = entry({ id: 'good' });
    const raw = JSON.stringify(
      record({
        entries: [
          entry({ id: 'phase', phase: 'sent' as never }),
          good,
          entry({ id: 'long', text: 'x'.repeat(1_501) }),
        ],
        confirmations: { auth: 'sso' },
        deferred: ['theme'],
      }),
    );
    expect(parseOutboxRecordCounting(raw)).toEqual({
      record: record({
        entries: [good],
        confirmations: { auth: 'sso' },
        deferred: ['theme'],
      }),
      dropped: 2,
    });
    expect(parseOutboxRecord(raw)?.entries).toEqual([good]);
  });

  it('keeps a __proto__ key as data and never as a prototype', () => {
    const parsed = parseOutboxRecord(
      '{"stateId":"","entries":[],"confirmations":{"__proto__":"x"},"deferred":[]}',
    );
    expect(parsed).not.toBeNull();
    expect(Object.getPrototypeOf(parsed?.confirmations)).toBe(Object.prototype);
    expect(confirmedOption(parsed as OutboxRecord, '__proto__')).toBe('x');
    expect(confirmedOption(parsed as OutboxRecord, 'toString')).toBeUndefined();
  });
});

describe('reconcileOutbox', () => {
  it('empties a record that belongs to another project', () => {
    const next = reconcileOutbox(
      record({
        stateId: 'old',
        entries: [entry()],
        confirmations: { auth: 'sso' },
      }),
      makeState(),
    );
    expect(next).toEqual(emptyOutboxRecord(STATE_ID));
  });

  it('adopts the file id when the record had none and keeps its entries', () => {
    const next = reconcileOutbox(
      record({ stateId: '', entries: [entry()] }),
      makeState(),
    );
    expect(next.stateId).toBe(STATE_ID);
    expect(next.entries).toHaveLength(1);
  });

  it('returns the same record when nothing changes', () => {
    const current = record({ entries: [entry()] });
    expect(reconcileOutbox(current, makeState())).toBe(current);
  });

  it('removes an entry once the file records it', () => {
    const state = makeState({
      decisions: [decision({ status: 'decided', answer: 'sso' })],
      questions: [
        { id: 'q1', label: 'Who pays?', answer: 'The buyer', source: 'user' },
      ],
      parts: [{ ...makeState().parts[0], included: false }],
    });
    const next = reconcileOutbox(
      record({
        entries: [
          entry({ phase: 'sent-seen' }),
          entry({
            id: 'e2',
            kind: 'question',
            targetId: 'q1',
            value: 'The buyer',
          }),
          entry({
            id: 'e3',
            kind: 'part-removal',
            targetId: 'api',
            value: 'remove',
          }),
        ],
      }),
      state,
    );
    expect(next.entries).toEqual([]);
  });

  it('drops an entry the file contradicts: the file wins', () => {
    const state = makeState({
      decisions: [decision({ status: 'decided', answer: 'pw' })],
    });
    const next = reconcileOutbox(
      record({
        entries: [entry({ value: 'sso' })],
        confirmations: { auth: 'sso' },
      }),
      state,
    );
    expect(next.entries).toEqual([]);
    expect(next.confirmations).toEqual({});
  });

  it('drops entries, confirmations and deferrals for items the file no longer has', () => {
    const next = reconcileOutbox(
      record({
        entries: [entry({ targetId: 'gone' })],
        confirmations: { gone: 'x', auth: 'nope' },
        deferred: ['gone', 'auth'],
      }),
      makeState(),
    );
    expect(next.entries).toEqual([]);
    expect(next.confirmations).toEqual({});
    expect(next.deferred).toEqual(['auth']);
  });
});

describe('applyOutbox', () => {
  const decided = (answer: string) =>
    makeState({
      decisions: [decision({ status: 'decided', answer })],
    });

  it('does not confirm a costly decision the file holds without the user word', () => {
    const view = applyOutbox(decided('sso'), record());
    const row = view.decisions[0];
    expect(row.standing).toBe('decided');
    expect(row.confirmed).toBe(false);
    expect(row.needsConfirmation).toBe(true);
    expect(row.waiting).toBe(true);
    expect(view.createBlockers).toEqual(['auth']);
    expect(view.canCreate).toBe(false);
  });

  it('blocks create for a blueprint project that has no build-path decision', () => {
    const base = decided('sso');
    const withBlueprint = { ...base, blueprint: { id: 'shop', version: '1' } };
    const confirmed = record({ confirmations: { auth: 'sso' } });
    expect(applyOutbox(withBlueprint, confirmed)).toMatchObject({
      buildPathMissing: true,
      canCreate: false,
    });
    const withPath = {
      ...withBlueprint,
      decisions: [
        ...withBlueprint.decisions,
        decision({
          id: 'path',
          kind: 'build-path',
          expensive: false,
          status: 'decided',
          answer: 'sso',
        }),
      ],
    };
    expect(applyOutbox(withPath, confirmed)).toMatchObject({
      buildPathMissing: false,
    });
    // No blueprint: the file never promised a build-path decision.
    expect(applyOutbox(base, confirmed).buildPathMissing).toBe(false);
  });

  it('confirms when the user said the same option', () => {
    const view = applyOutbox(
      decided('sso'),
      record(confirmation()),
    );
    const row = view.decisions[0];
    expect(row.confirmed).toBe(true);
    expect(row.waiting).toBe(false);
    expect(view.createBlockers).toEqual([]);
    expect(view.canCreate).toBe(true);
  });

  it.each([
    ['recommendation', { recommended: false }],
    ['selected label', { label: 'Paid' }],
    ['cost later', { costLater: '$500/month' }],
    ['cost now', { costNow: '$500 upfront' }],
    ['profile cost', { profile: { cost: 'Subscription' } }],
    ['selected description', { description: 'Costs extra.' }],
    ['plain wording', { simple: { label: 'Paid', meaning: 'A subscription.' } }],
  ])('keeps Create blocked when the open decision changes its %s before being answered', (_, change) => {
    const open = decision();
    const free = { ...open.options[0], label: 'Free', costLater: 'No charge', profile: { cost: 'Free' } };
    open.options = [free, open.options[1]];
    const fingerprint = choiceFingerprint(open, free);
    const sent = record({
      entries: [entry({ phase: 'sent-seen', fingerprint })],
      confirmations: { auth: free.id },
      confirmationFingerprints: { auth: fingerprint },
    });
    const restored = reload(sent);
    const changed = { ...open, options: [{ ...free, ...change }, open.options[1]] };
    const pending = reconcileOutbox(restored, makeState({ decisions: [changed] }));
    expect(pending.entries).toEqual([]);
    expect(pending.confirmations).toEqual({});
    const file = makeState({ decisions: [{ ...changed, status: 'decided', answer: free.id }] });
    for (const local of [restored, reconcileOutbox(pending, file)]) {
      const view = applyOutbox(file, local);
      expect(view.decisions[0].confirmed).toBe(false);
      expect(view.createBlockers).toEqual(['auth']);
    }
  });

  it.each(['why', 'example'] as const)('requires confirmation again when only simple.%s changes', (field) => {
    const simple = { what: 'Sign in', meaning: 'Account access', why: 'Privacy', example: 'Staff' };
    const open = decision({ simple });
    const saved = reload(record(confirmation(open)));
    const changed = { ...open, simple: { ...simple, [field]: 'Different context' } };
    const pending = reconcileOutbox(saved, makeState({ decisions: [changed] }));
    const file = makeState({ decisions: [{ ...changed, status: 'decided', answer: 'sso' }] });
    for (const local of [saved, pending]) {
      expect(applyOutbox(file, local).canCreate).toBe(false);
      expect(applyOutbox(file, local).decisions[0].needsConfirmation).toBe(true);
    }
  });

  it.each([false, true])('keeps confirmation after reordering options (other choice edited=%s)', (editOther) => {
    const open = decision();
    const saved = reload(record(confirmation(open)));
    const other = open.options[1];
    const file = makeState({ decisions: [{
      ...open, options: [editOther ? { ...other, recommended: true } : other, open.options[0]],
      status: 'decided', answer: 'sso',
    }] });
    const view = applyOutbox(file, reconcileOutbox(saved, file));
    expect(view.decisions[0].confirmed).toBe(true);
    expect(view.canCreate).toBe(true);
  });

  it.each([true, false])('restores a fingerprintless confirmation according to cost (expensive=%s)', (expensive) => {
    const file = makeState({ decisions: [decision({ expensive, status: 'decided', answer: 'sso' })] });
    const saved = reload(record({ confirmations: { auth: 'sso' } }));
    for (const local of [saved, reconcileOutbox(saved, file)]) {
      const view = applyOutbox(file, local);
      expect(view.decisions[0].confirmedOptionId).toBe(expensive ? null : 'sso');
      expect(view.decisions[0].needsConfirmation).toBe(expensive);
      expect(view.canCreate).toBe(!expensive);
    }
  });

  it('drops the match when the file holds another answer', () => {
    const view = applyOutbox(
      decided('pw'),
      record(confirmation()),
    );
    expect(view.decisions[0].confirmed).toBe(false);
    expect(view.decisions[0].confirmedOptionId).toBe('sso');
    expect(view.canCreate).toBe(false);
  });

  it('treats a decided normal decision as confirmed', () => {
    const view = applyOutbox(
      makeState({
        decisions: [
          decision({
            id: 'theme',
            expensive: false,
            status: 'decided',
            answer: 'pw',
          }),
        ],
      }),
      record(),
    );
    expect(view.decisions[0].confirmed).toBe(true);
    expect(view.decisions[0].blocksCreate).toBe(false);
  });

  it('treats a decision that is costly after launch as costly', () => {
    const costlyAfter = (status: 'open' | 'decided') =>
      makeState({
        decisions: [
          decision({
            id: 'payout',
            expensive: false,
            expensiveAfter: 'After launch',
            status,
            ...(status === 'decided' ? { answer: 'sso' } : {}),
          }),
        ],
      });
    const open = applyOutbox(costlyAfter('open'), record());
    expect(open.decisions[0].blocksCreate).toBe(true);
    expect(open.createBlockers).toEqual(['payout']);

    const unconfirmed = applyOutbox(costlyAfter('decided'), record());
    expect(unconfirmed.decisions[0].needsConfirmation).toBe(true);
    expect(unconfirmed.decisions[0].blocksCreate).toBe(true);
    expect(unconfirmed.canCreate).toBe(false);

    const confirmed = applyOutbox(
      costlyAfter('decided'),
      record(confirmation(costlyAfter('open').decisions[0])),
    );
    expect(confirmed.decisions[0].confirmed).toBe(true);
    expect(confirmed.canCreate).toBe(true);
  });

  it('sorts a decision that is costly after launch before the cheap ones', () => {
    const state = makeState({
      decisions: [
        decision({ id: 'a', expensive: false }),
        decision({ id: 'b', expensive: false, expensiveAfter: 'Later' }),
      ],
    });
    expect(
      applyOutbox(state, record()).decisions.map((v) => v.decision.id),
    ).toEqual(['b', 'a']);
  });

  it('lists costly decisions first and keeps the file order inside each group', () => {
    const state = makeState({
      decisions: [
        decision({ id: 'a', expensive: false }),
        decision({ id: 'b' }),
        decision({ id: 'c', expensive: false }),
        decision({ id: 'd' }),
      ],
    });
    expect(
      applyOutbox(state, record()).decisions.map((v) => v.decision.id),
    ).toEqual(['b', 'd', 'a', 'c']);
  });

  it('shows the local answer and its phase on an open decision', () => {
    const view = applyOutbox(
      makeState(),
      record({ entries: [entry({ phase: 'in-composer' })] }),
    );
    const row = view.decisions.find((v) => v.decision.id === 'auth');
    expect(row?.standing).toBe('in-composer');
    expect(row?.pendingOptionId).toBe('sso');
    expect(view.unsentCount).toBe(1);
  });

  it('shows deferred locally or in the file, and never as an answer', () => {
    const local = applyOutbox(makeState(), record({ deferred: ['auth'] }));
    expect(local.decisions[0].standing).toBe('deferred');
    expect(local.decisions[0].pendingOptionId).toBeNull();
    const file = applyOutbox(
      makeState({ decisions: [decision({ status: 'deferred' })] }),
      record(),
    );
    expect(file.decisions[0].standing).toBe('deferred');
  });

  it('carries pending question answers and part removals', () => {
    const view = applyOutbox(
      makeState(),
      record({
        entries: [
          entry({
            id: 'e2',
            kind: 'question',
            targetId: 'q1',
            value: 'The buyer',
          }),
          entry({
            id: 'e3',
            kind: 'part-removal',
            targetId: 'api',
            value: 'remove',
          }),
        ],
      }),
    );
    expect(view.questions[0].pendingAnswer).toBe('The buyer');
    expect(view.parts[0].removalEntry?.id).toBe('e3');
  });

  it('ignores a record of another project', () => {
    const view = applyOutbox(
      makeState(),
      record({
        stateId: 'old',
        entries: [entry()],
        confirmations: { auth: 'sso' },
      }),
    );
    expect(view.unsentCount).toBe(0);
  });

  it('blocks Create until the brief is confirmed, and after it was created', () => {
    const settled = record(confirmation());
    const base = decided('sso');
    expect(
      applyOutbox(
        { ...base, gate: { briefConfirmed: false, created: false } },
        settled,
      ).canCreate,
    ).toBe(false);
    expect(
      applyOutbox(
        { ...base, gate: { briefConfirmed: true, created: true } },
        settled,
      ).canCreate,
    ).toBe(false);
  });
});
