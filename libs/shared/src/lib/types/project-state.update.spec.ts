import { randomUUID } from 'node:crypto';

import { ProjectStateSchema } from './project-state.schemas';
import {
  applyProjectStateUpdate,
  buildProjectStateDigest,
  buildProjectStateWriteReply,
  parseProjectStateUpdate,
} from './project-state.update';
import type { ProjectStateUpdateResult } from './project-state.update';
import type { ProjectStateUpdate } from './project-state.schemas';
import { PROJECT_STATE_LIMITS } from './project-state.types';
import type {
  ProjectDecision,
  ProjectPart,
  ProjectState,
  ProjectStateReadResult,
} from './project-state.types';

const NOW = '2026-02-03T04:05:06.000Z';
const OLD = '2026-01-01T00:00:00.000Z';

function part(id: string, talksTo: string[] = []): ProjectPart {
  return {
    id,
    name: id,
    class: 'build',
    role: 'role',
    talksTo,
    removable: true,
    included: true,
    color: 'c1',
    glyph: 'P',
    source: 'blueprint',
  };
}

function decision(id: string, affects: string[] = []): ProjectDecision {
  return {
    id,
    title: id,
    explain: 'e',
    expensive: true,
    affects,
    options: [
      { id: 'a', label: 'A', description: 'd', costNow: 'n', costLater: 'l' },
      { id: 'b', label: 'B', description: 'd', costNow: 'n', costLater: 'l' },
    ],
    status: 'open',
    source: 'blueprint',
  };
}

function base(): ProjectState {
  return ProjectStateSchema.parse({
    schemaVersion: 1,
    stateId: randomUUID(),
    revision: 4,
    updatedAt: OLD,
    stage: { index: 1, total: 4, label: 'Start' },
    status: 'working',
    facts: [
      { id: 'what', label: 'What', value: 'App', source: 'text' },
      { id: 'mine', label: 'Mine', value: 'x', source: 'user' },
    ],
    groups: [],
    parts: [part('identity', ['community']), part('community'), part('extra')],
    decisions: [decision('deployment', ['community'])],
    questions: [{ id: 'name', label: 'Name', answer: null, source: 'agent' }],
    roadmap: [
      {
        id: 'r1',
        label: 'Foundation',
        weeks: '1',
        items: [],
        dependsOnDecisions: ['deployment'],
        dependsOnParts: ['identity'],
      },
    ],
    gate: { briefConfirmed: true, created: false },
  });
}

const ok = (state: ProjectState): ProjectStateReadResult => ({
  kind: 'ok',
  state,
});

function run(
  current: ProjectStateReadResult,
  update: ProjectStateUpdate,
  newId: () => string = randomUUID,
): ProjectStateUpdateResult {
  return applyProjectStateUpdate(current, update, NOW, newId);
}

function parse(raw: unknown): ProjectStateUpdate {
  const parsed = parseProjectStateUpdate(raw);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return parsed.update;
}

function written(result: ProjectStateUpdateResult): ProjectState {
  if (result.kind !== 'written') {
    throw new Error(`expected written, got ${JSON.stringify(result)}`);
  }
  return result.state;
}

function messages(result: ProjectStateUpdateResult): string {
  return result.kind === 'rejected'
    ? result.issues.map((i) => `${i.path}: ${i.message}`).join('\n')
    : '';
}

describe('applyProjectStateUpdate reads', () => {
  it('an empty patch reads and leaves the revision alone', () => {
    const state = base();
    for (const empty of [{}, { set: {} }, { upsert: { facts: [] } }]) {
      const result = run(ok(state), parse(empty));
      expect(result.kind).toBe('read');
    }
  });

  it('a read ignores a stale baseRevision', () => {
    const result = run(ok(base()), parse({ baseRevision: 99 }));
    expect(result.kind).toBe('read');
  });

  it('returns a digest by default and the full state or a section on request', () => {
    const state = base();
    const digest = run(ok(state), parse({}));
    expect(digest.kind === 'read' && digest.view.view).toBe('digest');
    const full = run(ok(state), parse({ read: 'full' }));
    expect(full.kind === 'read' && full.view).toEqual({
      view: 'full',
      state,
    });
    const section = run(ok(state), parse({ read: 'parts' }));
    expect(section.kind === 'read' && section.view).toMatchObject({
      view: 'section',
      key: 'parts',
    });
  });

  it('refuses to read a missing or corrupt file', () => {
    expect(run({ kind: 'missing' }, parse({})).kind).toBe('rejected');
    const invalid = run(
      { kind: 'invalid', issues: [{ path: 'status', message: 'bad' }] },
      parse({}),
    );
    expect(messages(invalid)).toContain('status: bad');
  });
});

describe('applyProjectStateUpdate revisions', () => {
  it('rejects a stale baseRevision and returns the current state', () => {
    const state = base();
    const result = run(
      ok(state),
      parse({ baseRevision: 3, set: { status: 'waiting' } }),
    );
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('stale: current revision is 4');
    expect(result.kind === 'rejected' && result.current).toBe(state);
  });

  it('applies a matching baseRevision and bumps the revision and time', () => {
    const next = written(
      run(ok(base()), parse({ baseRevision: 4, set: { status: 'waiting' } })),
    );
    expect(next.revision).toBe(5);
    expect(next.updatedAt).toBe(NOW);
    expect(next.status).toBe('waiting');
  });

  it('merges by id when baseRevision is absent, so two patches in sequence both apply', () => {
    const first = written(
      run(
        ok(base()),
        parse({ upsert: { facts: [{ id: 'what', value: 'B' }] } }),
      ),
    );
    const second = written(
      run(
        ok(first),
        parse({ upsert: { questions: [{ id: 'name', answer: 'Acme' }] } }),
      ),
    );
    expect(second.revision).toBe(6);
    expect(second.facts[0].value).toBe('B');
    expect(second.questions[0].answer).toBe('Acme');
  });
});

describe('applyProjectStateUpdate upsert', () => {
  it('needs a full item for a new id and names the missing fields', () => {
    const result = run(
      ok(base()),
      parse({ upsert: { parts: [{ id: 'billing', name: 'Billing' }] } }),
    );
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('upsert.parts[0]');
    expect(messages(result)).toContain('needs every field');
  });

  it('adds a full new item and merges a known id shallowly', () => {
    const next = written(
      run(
        ok(base()),
        parse({
          upsert: {
            parts: [
              { ...part('billing'), source: 'agent' },
              { id: 'extra', included: false },
            ],
          },
        }),
      ),
    );
    expect(next.parts.map((p) => p.id)).toContain('billing');
    const extra = next.parts.find((p) => p.id === 'extra');
    expect(extra).toMatchObject({ included: false, name: 'extra' });
  });

  it('replaces nested arrays whole', () => {
    const next = written(
      run(
        ok(base()),
        parse({ upsert: { parts: [{ id: 'identity', talksTo: [] }] } }),
      ),
    );
    expect(next.parts[0].talksTo).toEqual([]);
  });

  it('refuses a change to a fact the user set', () => {
    const result = run(
      ok(base()),
      parse({ upsert: { facts: [{ id: 'mine', value: 'y' }] } }),
    );
    expect(messages(result)).toContain('set by the user');
  });

  it('refuses source "user" in a patch', () => {
    const result = run(
      ok(base()),
      parse({ upsert: { facts: [{ id: 'what', source: 'user' }] } }),
    );
    expect(messages(result)).toContain('set by the host only');
  });

  it('refuses decided without an answer and an answer that is not an option', () => {
    const noAnswer = run(
      ok(base()),
      parse({
        upsert: { decisions: [{ id: 'deployment', status: 'decided' }] },
      }),
    );
    expect(messages(noAnswer)).toContain('needs an answer');
    const badAnswer = run(
      ok(base()),
      parse({
        upsert: {
          decisions: [{ id: 'deployment', status: 'decided', answer: 'zzz' }],
        },
      }),
    );
    expect(messages(badAnswer)).toContain('not an option');
  });

  it('accepts decided with an option id and clears the answer when leaving decided', () => {
    // A cheap decision: a costly one cannot be reopened by a patch.
    const cheap = base();
    cheap.decisions[0] = { ...cheap.decisions[0], expensive: false };
    const decided = written(
      run(
        ok(cheap),
        parse({
          upsert: {
            decisions: [{ id: 'deployment', status: 'decided', answer: 'a' }],
          },
        }),
      ),
    );
    expect(decided.decisions[0].answer).toBe('a');
    const reopened = written(
      run(
        ok(decided),
        parse({
          upsert: { decisions: [{ id: 'deployment', status: 'open' }] },
        }),
      ),
    );
    expect(reopened.decisions[0].status).toBe('open');
    expect(reopened.decisions[0].answer).toBeUndefined();
  });

  it('refuses an upsert that leaves a dangling reference', () => {
    const result = run(
      ok(base()),
      parse({ upsert: { parts: [{ id: 'identity', talksTo: ['ghost'] }] } }),
    );
    expect(messages(result)).toContain('parts[0].talksTo[0]');
  });

  it('keeps gate.briefConfirmed and host fields out of reach', () => {
    expect(
      parseProjectStateUpdate({ set: { gate: { briefConfirmed: false } } }).ok,
    ).toBe(false);
    const state = base();
    const next = written(
      run(ok(state), parse({ set: { gate: { created: true } } })),
    );
    expect(next.gate).toEqual({ briefConfirmed: true, created: true });
    expect(next.stateId).toBe(state.stateId);
  });
});

describe('applyProjectStateUpdate remove', () => {
  it('removes an item nothing refers to', () => {
    const next = written(
      run(
        ok(base()),
        parse({ remove: { parts: ['extra'], questions: ['name'] } }),
      ),
    );
    expect(next.parts.map((p) => p.id)).not.toContain('extra');
    expect(next.questions).toEqual([]);
  });

  it('names the referrers when an id is still used', () => {
    const result = run(ok(base()), parse({ remove: { parts: ['community'] } }));
    expect(result.kind).toBe('rejected');
    const text = messages(result);
    expect(text).toContain('remove.parts[0]');
    expect(text).toContain('parts "identity"');
    expect(text).toContain('decisions "deployment"');
    const dec = run(
      ok(base()),
      parse({ remove: { decisions: ['deployment'] } }),
    );
    expect(messages(dec)).toContain('roadmap "r1"');
  });

  it('allows removing an item together with its referrers', () => {
    // A cheap decision: a costly one cannot be removed.
    const state = base();
    state.decisions[0] = { ...state.decisions[0], expensive: false };
    const next = written(
      run(
        ok(state),
        parse({
          remove: {
            decisions: ['deployment'],
            roadmap: ['r1'],
            parts: ['community', 'identity'],
          },
        }),
      ),
    );
    expect(next.parts.map((p) => p.id)).toEqual(['extra']);
    expect(next.roadmap).toEqual([]);
  });

  it('refuses an unknown id and a user fact', () => {
    expect(
      messages(run(ok(base()), parse({ remove: { parts: ['ghost'] } }))),
    ).toContain('no parts item');
    expect(
      messages(run(ok(base()), parse({ remove: { facts: ['mine'] } }))),
    ).toContain('cannot be removed');
  });
});

describe('applyProjectStateUpdate issues', () => {
  it('caps issues at maxIssues and gives every issue a path', () => {
    const parts = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}` }));
    const result = run(ok(base()), parse({ upsert: { parts } }));
    expect(result.kind === 'rejected' && result.issues.length).toBe(
      PROJECT_STATE_LIMITS.maxIssues,
    );
    expect(
      result.kind === 'rejected' && result.issues.every((i) => i.path !== ''),
    ).toBe(true);
  });

  it('writes nothing when the result breaks the size limit', () => {
    const long = 'x'.repeat(PROJECT_STATE_LIMITS.maxText);
    const questions = Array.from({ length: 80 }, (_, i) => ({
      id: `q${i}`,
      label: 'q',
      why: long,
      answer: null,
      source: 'agent' as const,
    }));
    const result = run(ok(base()), parse({ upsert: { questions } }));
    expect(messages(result)).toContain('characters');
  });
});

describe('applyProjectStateUpdate recovery', () => {
  const full = {
    baseRevision: 0,
    set: {
      stage: { index: 1, total: 4, label: 'Recovered' },
      status: 'working' as const,
    },
    upsert: { parts: [{ ...part('identity'), source: 'agent' }] },
  };

  it('creates a missing file with a fresh stateId, revision 1 and briefConfirmed', () => {
    const next = written(run({ kind: 'missing' }, parse(full)));
    expect(next).toMatchObject({
      revision: 1,
      updatedAt: NOW,
      gate: { briefConfirmed: true, created: false },
    });
    expect(next.parts).toHaveLength(1);
  });

  it('mints a new stateId on every recovery', () => {
    const a = written(run({ kind: 'missing' }, parse(full)));
    const b = written(run({ kind: 'missing' }, parse(full)));
    expect(a.stateId).not.toBe(b.stateId);
    const fixed = written(
      run({ kind: 'missing' }, parse(full), () => randomUUID()),
    );
    expect(fixed.stateId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('overwrites a corrupt file only with baseRevision 0', () => {
    const corrupt: ProjectStateReadResult = {
      kind: 'invalid',
      issues: [{ path: 'status', message: 'bad' }],
    };
    const refused = run(corrupt, parse({ set: { status: 'ready' } }));
    expect(messages(refused)).toContain('status: bad');
    expect(messages(refused)).toContain('baseRevision: 0');
    expect(run(corrupt, parse(full)).kind).toBe('written');
  });

  it('refuses a missing file without baseRevision 0 and an incomplete recovery', () => {
    expect(
      messages(run({ kind: 'missing' }, parse({ set: { status: 'ready' } }))),
    ).toContain('no project state file');
    const noStage = run(
      { kind: 'missing' },
      parse({
        baseRevision: 0,
        upsert: { parts: [{ ...part('a'), source: 'agent' }] },
      }),
    );
    expect(messages(noStage)).toContain('set.stage');
  });

  it('never overwrites a file from a newer Ptah', () => {
    const newer: ProjectStateReadResult = {
      kind: 'invalid',
      issues: [{ path: 'schemaVersion', message: 'newer' }],
      newerVersion: true,
    };
    expect(run(newer, parse(full)).kind).toBe('rejected');
  });

  it('treats baseRevision 0 against a valid file as stale', () => {
    expect(messages(run(ok(base()), parse(full)))).toContain('stale');
  });
});

describe('digest and replies', () => {
  function bigState(): ProjectState {
    const state = base();
    const id = (prefix: string, i: number) =>
      `${prefix}-${'x'.repeat(30)}-${i}`;
    state.facts = Array.from({ length: 120 }, (_, i) => ({
      id: id('fact', i),
      label: 'f',
      value: 'v',
      source: 'text' as const,
    }));
    state.parts = Array.from({ length: 120 }, (_, i) => part(id('part', i)));
    state.decisions = Array.from({ length: 120 }, (_, i) => ({
      ...decision(id('dec', i)),
      status: 'decided' as const,
      answer: 'a',
    }));
    state.questions = Array.from({ length: 120 }, (_, i) => ({
      id: id('q', i),
      label: 'q',
      answer: null,
      source: 'agent' as const,
    }));
    state.roadmap = [];
    return state;
  }

  it('fits 6,000 characters for a 120-item state and says what was trimmed', () => {
    const digest = buildProjectStateDigest(bigState());
    expect(JSON.stringify(digest).length).toBeLessThanOrEqual(
      PROJECT_STATE_LIMITS.maxDigestChars,
    );
    expect(digest.omitted).toBeDefined();
    expect(digest.stateId).toBeDefined();
  });

  it('keeps a small state whole, without an omitted marker', () => {
    const digest = buildProjectStateDigest(base());
    expect(digest.omitted).toBeUndefined();
    expect(digest).toMatchObject({
      revision: 4,
      status: 'working',
      decisions: [{ id: 'deployment', status: 'open', expensive: true }],
      questions: [{ id: 'name', answered: false }],
      facts: [
        { id: 'what', hasValue: true, source: 'text' },
        { id: 'mine', hasValue: true, source: 'user' },
      ],
    });
  });

  it('read:full returns the state itself, which always fits the 96,000 character cap', () => {
    const state = base();
    const result = run(ok(state), parse({ read: 'full' }));
    expect(result.kind === 'read' && result.view).toEqual({
      view: 'full',
      state,
    });
    expect(JSON.stringify(state).length).toBeLessThanOrEqual(
      PROJECT_STATE_LIMITS.maxStateChars,
    );
  });

  it('keeps the write reply tiny and lists open decisions', () => {
    const reply = buildProjectStateWriteReply(base());
    expect(reply).toEqual({
      revision: 4,
      status: 'working',
      openDecisions: ['deployment'],
    });
    expect(JSON.stringify(reply).length).toBeLessThan(400);
  });
});

describe('applyProjectStateUpdate stage guard', () => {
  const forward = { set: { stage: { index: 2, total: 4, label: 'Design' } } };

  function blocked(status: 'open' | 'deferred' = 'open'): ProjectState {
    const state = base();
    state.decisions.push({
      ...decision('after-edit'),
      blocksStage: true,
      status,
    });
    return state;
  }

  it('refuses a higher stage while a blocking decision is open', () => {
    const result = run(ok(blocked()), parse(forward));
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('set.stage');
    expect(messages(result)).toContain('after-edit');
    expect(messages(result)).toContain("needs the user's answer");
  });

  it('refuses a higher stage while a blocking decision is deferred', () => {
    const result = run(ok(blocked('deferred')), parse(forward));
    expect(messages(result)).toContain('after-edit');
  });

  it('lifts the guard once the decision is decided', () => {
    const result = run(
      ok(blocked()),
      parse({
        ...forward,
        upsert: {
          decisions: [{ id: 'after-edit', status: 'decided', answer: 'a' }],
        },
      }),
    );
    expect(written(result).stage.index).toBe(2);
    const state = blocked();
    state.decisions[1] = {
      ...state.decisions[1],
      status: 'decided',
      answer: 'a',
    };
    expect(run(ok(state), parse(forward)).kind).toBe('written');
  });

  it('does not block a decision without blocksStage, the same stage or a lower one', () => {
    const plain = base();
    expect(run(ok(plain), parse(forward)).kind).toBe('written');
    const same = {
      set: { stage: { index: 1, total: 4, label: 'Start again' } },
    };
    expect(run(ok(blocked()), parse(same)).kind).toBe('written');
    const back = blocked();
    back.stage = { index: 2, total: 4, label: 'Design' };
    const lower = { set: { stage: { index: 1, total: 4, label: 'Start' } } };
    expect(run(ok(back), parse(lower)).kind).toBe('written');
  });

  it('is not triggered by a patch that changes only a label', () => {
    const result = run(
      ok(blocked()),
      parse({ upsert: { facts: [{ id: 'what', label: 'What it is' }] } }),
    );
    expect(result.kind).toBe('written');
  });

  it('refuses a stage raise that also adds a blocking decision', () => {
    const result = run(
      ok(base()),
      parse({
        ...forward,
        upsert: {
          decisions: [
            { ...decision('fresh'), blocksStage: true, source: 'agent' },
          ],
        },
      }),
    );
    expect(messages(result)).toContain('fresh');
  });

  describe('a blocking decision that waits for the user', () => {
    // Not costly, so the rules for costly decisions do not apply to it.
    function waiting(status: 'open' | 'deferred' = 'open'): ProjectState {
      const state = blocked(status);
      state.decisions[1] = { ...state.decisions[1], expensive: false };
      return state;
    }

    it('refuses one call that clears blocksStage and raises the stage', () => {
      const result = run(
        ok(waiting()),
        parse({
          ...forward,
          upsert: { decisions: [{ id: 'after-edit', blocksStage: false }] },
        }),
      );
      expect(result.kind).toBe('rejected');
      expect(messages(result)).toContain('"blocksStage" cannot be cleared');
    });

    it('refuses one call that removes the decision and raises the stage', () => {
      const result = run(
        ok(waiting('deferred')),
        parse({ ...forward, remove: { decisions: ['after-edit'] } }),
      );
      expect(result.kind).toBe('rejected');
      expect(messages(result)).toContain('cannot be removed');
    });

    it('refuses a clear that comes alone, before any stage raise', () => {
      const result = run(
        ok(waiting()),
        parse({
          upsert: { decisions: [{ id: 'after-edit', blocksStage: false }] },
        }),
      );
      expect(result.kind).toBe('rejected');
      expect(messages(result)).toContain('"blocksStage" cannot be cleared');
    });

    it('refuses to remove it with no stage change', () => {
      const result = run(
        ok(waiting()),
        parse({ remove: { decisions: ['after-edit'] } }),
      );
      expect(result.kind).toBe('rejected');
    });
  });
});

describe('applyProjectStateUpdate user-owned values', () => {
  function withUserValues(): ProjectState {
    const state = base();
    state.questions = [
      { id: 'name', label: 'Name', answer: 'Shop', source: 'user' },
    ];
    state.groups = [{ id: 'g1', label: 'Group', source: 'user' }];
    state.parts[2] = { ...part('extra'), source: 'user' };
    state.features = [
      {
        id: 'courses',
        label: 'Courses',
        description: 'd',
        included: true,
        recommended: false,
        partIds: [],
        roadmapItemIds: [],
        source: 'user',
      },
    ];
    state.deadline = { label: 'Launch', weeks: 6, source: 'user' };
    return state;
  }

  it('keeps a question, group, part and feature the user set', () => {
    for (const patch of [
      { upsert: { questions: [{ id: 'name', answer: 'Other' }] } },
      { upsert: { groups: [{ id: 'g1', label: 'Other' }] } },
      { upsert: { parts: [{ id: 'extra', included: false }] } },
      { upsert: { features: [{ id: 'courses', included: false }] } },
    ]) {
      const result = run(ok(withUserValues()), parse(patch));
      expect(result.kind).toBe('rejected');
      expect(messages(result)).toContain('set by the user');
    }
  });

  it('refuses to remove an item the user set', () => {
    for (const patch of [
      { remove: { questions: ['name'] } },
      { remove: { groups: ['g1'] } },
      { remove: { parts: ['extra'] } },
      { remove: { features: ['courses'] } },
    ]) {
      const result = run(ok(withUserValues()), parse(patch));
      expect(messages(result)).toContain('cannot be removed');
    }
  });

  it('refuses to change a deadline the user set, and sets one the agent wrote', () => {
    const result = run(
      ok(withUserValues()),
      parse({
        set: { deadline: { label: 'Later', weeks: 20, source: 'agent' } },
      }),
    );
    expect(messages(result)).toContain('deadline was set by the user');

    const agentDeadline = base();
    agentDeadline.deadline = { label: 'Soon', weeks: 4, source: 'agent' };
    const next = written(
      run(
        ok(agentDeadline),
        parse({
          set: { deadline: { label: 'Later', weeks: 20, source: 'agent' } },
        }),
      ),
    );
    expect(next.deadline?.weeks).toBe(20);
  });
});

describe('applyProjectStateUpdate costly decisions', () => {
  it('refuses to clear expensive on a costly decision', () => {
    const result = run(
      ok(base()),
      parse({
        upsert: { decisions: [{ id: 'deployment', expensive: false }] },
      }),
    );
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('cannot be cleared');
  });

  it('refuses to reopen a decided costly decision', () => {
    const state = base();
    state.decisions[0] = {
      ...state.decisions[0],
      status: 'decided',
      answer: 'a',
    };
    const result = run(
      ok(state),
      parse({ upsert: { decisions: [{ id: 'deployment', status: 'open' }] } }),
    );
    expect(messages(result)).toContain('status cannot be changed');
  });

  it('refuses to change the answer of a decided costly decision', () => {
    const state = base();
    state.decisions[0] = {
      ...state.decisions[0],
      status: 'decided',
      answer: 'a',
    };
    const result = run(
      ok(state),
      parse({ upsert: { decisions: [{ id: 'deployment', answer: 'b' }] } }),
    );
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('answer cannot be changed');
  });

  it('refuses to reword or unblock a decided costly decision', () => {
    const state = base();
    state.decisions[0] = {
      ...state.decisions[0],
      status: 'decided',
      answer: 'a',
      blocksStage: true,
    };
    for (const [field, value] of [
      ['title', 'Something else'],
      ['explain', 'A different explanation'],
      ['blocksStage', false],
      ['simple', { what: 'Rewritten', meaning: 'Rewritten meaning' }],
      ['learn', { explain: 'Rewritten', ask: 'Rewritten question' }],
      ['kind', 'build-path'],
      ['affects', []],
      ['source', 'text'],
      ['expensiveAfter', 'Never'],
    ] as const) {
      const result = run(
        ok(state),
        parse({
          upsert: { decisions: [{ id: 'deployment', [field]: value }] },
        }),
      );
      expect(result.kind).toBe('rejected');
      expect(messages(result)).toContain(`its ${field} cannot be changed`);
    }
  });

  describe('affects and blocksStage of a decided costly decision', () => {
    function decided(over: Partial<ProjectDecision>): ProjectState {
      const state = base();
      state.decisions[0] = {
        ...state.decisions[0],
        status: 'decided',
        answer: 'a',
        affects: ['community', 'extra'],
        ...over,
      };
      return state;
    }

    it('lets a part be removed when the same call drops it from affects', () => {
      const next = written(
        run(
          ok(decided({})),
          parse({
            upsert: {
              decisions: [{ id: 'deployment', affects: ['community'] }],
            },
            remove: { parts: ['extra'] },
          }),
        ),
      );
      expect(next.decisions[0]?.affects).toEqual(['community']);
      expect(next.parts.map((item) => item.id)).not.toContain('extra');
    });

    it('still refuses to add to affects or to drop an id that stays', () => {
      for (const [affects, remove] of [
        [['community', 'extra', 'identity'], ['extra']],
        [['community'], []],
        [['community', 'extra', 'identity'], []],
      ] as const) {
        const result = run(
          ok(decided({})),
          parse({
            upsert: { decisions: [{ id: 'deployment', affects }] },
            ...(remove.length > 0 ? { remove: { parts: remove } } : {}),
          }),
        );
        expect(result.kind).toBe('rejected');
        expect(messages(result)).toContain('its affects cannot be changed');
      }
    });

    it('does not let the removal of a part change other fields', () => {
      const result = run(
        ok(decided({})),
        parse({
          upsert: {
            decisions: [
              { id: 'deployment', affects: ['community'], title: 'Other' },
            ],
          },
          remove: { parts: ['extra'] },
        }),
      );
      expect(result.kind).toBe('rejected');
      expect(messages(result)).toContain('its title cannot be changed');
    });

    it('accepts the same affects in another order', () => {
      const next = written(
        run(
          ok(decided({})),
          parse({
            upsert: {
              decisions: [
                { id: 'deployment', affects: ['extra', 'community'] },
              ],
            },
          }),
        ),
      );
      expect(next.decisions[0]?.affects).toEqual(['extra', 'community']);
    });

    it('treats an absent blocksStage as false', () => {
      const next = written(
        run(
          ok(decided({})),
          parse({
            upsert: { decisions: [{ id: 'deployment', blocksStage: false }] },
          }),
        ),
      );
      expect(next.decisions[0]?.blocksStage).toBe(false);
      const result = run(
        ok(decided({})),
        parse({
          upsert: { decisions: [{ id: 'deployment', blocksStage: true }] },
        }),
      );
      expect(messages(result)).toContain('its blocksStage cannot be changed');
    });
  });

  it('lets the agent reword a decision that is open or not costly', () => {
    const next = written(
      run(
        ok(base()),
        parse({
          upsert: { decisions: [{ id: 'deployment', title: 'New wording' }] },
        }),
      ),
    );
    expect(next.decisions[0]?.title).toBe('New wording');
  });

  it('still lets the agent decide an open costly decision', () => {
    const next = written(
      run(
        ok(base()),
        parse({
          upsert: {
            decisions: [{ id: 'deployment', status: 'decided', answer: 'a' }],
          },
        }),
      ),
    );
    expect(next.decisions[0]).toMatchObject({ status: 'decided', answer: 'a' });
  });
});

describe('applyProjectStateUpdate costly decision removal and rewrite', () => {
  /** A decision no roadmap item refers to, so only the guard can reject its removal. */
  function withLoose(over: Partial<ProjectDecision>): ProjectState {
    const state = base();
    state.decisions.push({ ...decision('loose'), ...over });
    return state;
  }

  it('refuses to remove a costly decision', () => {
    const result = run(
      ok(withLoose({})),
      parse({ remove: { decisions: ['loose'] } }),
    );
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('costly');
    expect(messages(result)).toContain('cannot be removed');
  });

  it('refuses to remove a costly decision that only turns costly later', () => {
    const result = run(
      ok(withLoose({ expensive: false, expensiveAfter: 'After launch' })),
      parse({ remove: { decisions: ['loose'] } }),
    );
    expect(messages(result)).toContain('cannot be removed');
  });

  it('refuses to remove a decided decision, even a cheap one', () => {
    const result = run(
      ok(withLoose({ expensive: false, status: 'decided', answer: 'a' })),
      parse({ remove: { decisions: ['loose'] } }),
    );
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('already answered');
  });

  it('still removes an open cheap decision', () => {
    const next = written(
      run(
        ok(withLoose({ expensive: false })),
        parse({ remove: { decisions: ['loose'] } }),
      ),
    );
    expect(next.decisions.map((item) => item.id)).toEqual(['deployment']);
  });

  it('cannot remove a costly decision and add it back as cheap in one patch', () => {
    const result = run(
      ok(withLoose({})),
      parse({
        remove: { decisions: ['loose'] },
        upsert: { decisions: [{ ...decision('loose'), expensive: false }] },
      }),
    );
    expect(result.kind).toBe('rejected');
  });

  it.each([
    ['a', 'decided'],
    ['a', 'open'],
  ])('refuses rewriting option %s while recording an answer as %s', (changedId, status) => {
    const state = base();
    const { id, options } = state.decisions[0];
    const result = run(ok(state), parse({
      upsert: { decisions: [{
        id,
        options: options.map((option) =>
          option.id === changedId ? { ...option, label: 'Paid' } : option),
        answer: 'a',
        status,
      }] },
    }));
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('cannot be changed in the patch that answers it');
  });

  it.each([
    ['recommended', { recommended: true }],
    ['costNow', { costNow: 'Setup fee' }],
    ['costLater', { costLater: '$500/month' }],
    ['profile.cost', { profile: { cost: 'Subscription' } }],
  ])('rejects changing the chosen %s while answering', (_, change) => {
    const state = base();
    const { id, options } = state.decisions[0];
    const result = run(ok(state), parse({
      upsert: { decisions: [{
        id, status: 'decided', answer: 'a',
        options: options.map((option) => option.id === 'a' ? { ...option, ...change } : option),
      }] },
    }));
    expect(messages(result)).toContain('cannot be changed in the patch that answers it');
  });

  it('rejects changing the cost horizon while answering', () => {
    const state = base();
    const result = run(ok(state), parse({
      upsert: { decisions: [{
        id: state.decisions[0].id, status: 'decided', answer: 'a', expensiveAfter: 'After launch',
      }] },
    }));
    expect(messages(result)).toContain('cannot be changed in the patch that answers it');
  });

  it('rejects changing the question and answering a costly decision in the same patch', () => {
    const state = base();
    const { id, options } = state.decisions[0];
    const result = run(ok(state), parse({
      upsert: { decisions: [{ id, options, title: 'Pay for hosting?', status: 'decided', answer: 'a' }] },
    }));
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('cannot be changed in the patch that answers it');
  });

  it('records a costly answer when the options match the stored choices', () => {
    const state = base();
    const { id, options } = state.decisions[0];
    const next = written(run(ok(state), parse({
      upsert: { decisions: [{ id, options: options.map((option) => option.id === 'b' ? { ...option, costNow: 'Extra' } : option).reverse(), status: 'decided', answer: 'a' }] },
    })));
    expect(next.decisions[0]).toMatchObject({ status: 'decided', answer: 'a' });
  });

  it('refuses new option ids on a decided decision', () => {
    const state = base();
    state.decisions[0] = {
      ...state.decisions[0],
      status: 'decided',
      answer: 'a',
    };
    const result = run(
      ok(state),
      parse({
        upsert: {
          decisions: [
            {
              id: 'deployment',
              options: [
                {
                  id: 'a',
                  label: 'A',
                  description: 'd',
                  costNow: 'n',
                  costLater: 'l',
                },
                {
                  id: 'c',
                  label: 'C',
                  description: 'd',
                  costNow: 'n',
                  costLater: 'l',
                },
              ],
            },
          ],
        },
      }),
    );
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('options cannot be changed');
  });

  it('refuses new content under the same option ids of a decided decision', () => {
    const state = base();
    state.decisions[0] = {
      ...state.decisions[0],
      status: 'decided',
      answer: 'a',
    };
    const result = run(
      ok(state),
      parse({
        upsert: {
          decisions: [
            {
              id: 'deployment',
              options: [
                {
                  id: 'a',
                  label: 'Cheap now',
                  description: 'd',
                  costNow: 'free',
                  costLater: 'free',
                },
                {
                  id: 'b',
                  label: 'B',
                  description: 'd',
                  costNow: 'n',
                  costLater: 'l',
                },
              ],
            },
          ],
        },
      }),
    );
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('options cannot be changed');
  });

  it('accepts the same options again, in another key and list order', () => {
    const state = base();
    state.decisions[0] = {
      ...state.decisions[0],
      status: 'decided',
      answer: 'a',
    };
    const next = written(
      run(
        ok(state),
        parse({
          upsert: {
            decisions: [
              {
                id: 'deployment',
                options: [
                  {
                    costLater: 'l',
                    costNow: 'n',
                    description: 'd',
                    label: 'B',
                    id: 'b',
                  },
                  {
                    id: 'a',
                    label: 'A',
                    description: 'd',
                    costNow: 'n',
                    costLater: 'l',
                  },
                ],
              },
            ],
          },
        }),
      ),
    );
    expect(next.decisions[0]).toMatchObject({ status: 'decided', answer: 'a' });
  });

  it('lets the options change while the decision is open', () => {
    const next = written(
      run(
        ok(base()),
        parse({
          upsert: {
            decisions: [
              {
                id: 'deployment',
                options: [
                  {
                    id: 'a',
                    label: 'A2',
                    description: 'd',
                    costNow: 'n',
                    costLater: 'l',
                  },
                  {
                    id: 'c',
                    label: 'C',
                    description: 'd',
                    costNow: 'n',
                    costLater: 'l',
                  },
                ],
              },
            ],
          },
        }),
      ),
    );
    expect(next.decisions[0].options.map((option) => option.id)).toEqual([
      'a',
      'c',
    ]);
  });

  it('lets the options change when a cheap decided decision is reopened in the same patch', () => {
    const state = base();
    state.decisions[0] = {
      ...state.decisions[0],
      expensive: false,
      status: 'decided',
      answer: 'a',
    };
    const next = written(
      run(
        ok(state),
        parse({
          upsert: {
            decisions: [
              {
                id: 'deployment',
                status: 'open',
                options: [
                  {
                    id: 'a',
                    label: 'A2',
                    description: 'd',
                    costNow: 'n',
                    costLater: 'l',
                  },
                  {
                    id: 'c',
                    label: 'C',
                    description: 'd',
                    costNow: 'n',
                    costLater: 'l',
                  },
                ],
              },
            ],
          },
        }),
      ),
    );
    expect(next.decisions[0].status).toBe('open');
    expect(next.decisions[0].answer).toBeUndefined();
  });
});
