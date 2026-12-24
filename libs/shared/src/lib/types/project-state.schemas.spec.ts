import { randomUUID } from 'node:crypto';

import {
  ProjectStateChangedNotificationSchema,
  ProjectStateSchema,
  ProjectStateUpdateSchema,
  formatProjectStateIssues,
  parseProjectStateFile,
} from './project-state.schemas';
import { PROJECT_STATE_LIMITS } from './project-state.types';
import type { ProjectState } from './project-state.types';

function validState(): ProjectState {
  return {
    schemaVersion: 1,
    stateId: randomUUID(),
    revision: 3,
    updatedAt: '2026-01-02T03:04:05.000Z',
    title: 'Paid community',
    stage: { index: 2, total: 4, label: 'Choosing the shape' },
    status: 'waiting',
    blueprint: { id: 'paid-community', version: '1' },
    facts: [
      { id: 'what', label: 'What', value: 'A paid community', source: 'text' },
      { id: 'deadline', label: 'Deadline', value: null, source: 'unknown' },
    ],
    groups: [{ id: 'members', label: 'Members', source: 'text' }],
    parts: [
      {
        id: 'identity',
        name: 'Identity',
        class: 'adopt',
        role: 'Sign-in',
        talksTo: ['community'],
        removable: false,
        included: true,
        color: 'c1',
        glyph: 'I',
        grid: { col: 1, row: 1 },
        source: 'blueprint',
      },
      {
        id: 'community',
        name: 'Community',
        class: 'build',
        role: 'Posts',
        talksTo: [],
        removable: true,
        included: true,
        color: 'c2',
        glyph: 'C',
        source: 'blueprint',
      },
    ],
    decisions: [
      {
        id: 'deployment',
        title: 'One program?',
        explain: 'A program is one thing you deploy.',
        expensive: true,
        affects: ['community'],
        options: [
          {
            id: 'one',
            label: 'One program',
            recommended: true,
            description: 'One thing to run',
            costNow: 'Low',
            costLater: 'High',
          },
          {
            id: 'many',
            label: 'Many services',
            description: 'Each alone',
            costNow: 'Twice',
            costLater: 'Low',
          },
        ],
        status: 'open',
        source: 'blueprint',
      },
    ],
    questions: [{ id: 'name', label: 'Name', answer: null, source: 'agent' }],
    roadmap: [
      {
        id: 'r1',
        label: 'Foundation',
        weeks: 'Weeks 1 to 2',
        items: ['Sign-in'],
        dependsOnDecisions: ['deployment'],
        dependsOnParts: ['identity'],
      },
    ],
    gate: { briefConfirmed: true, created: false },
  };
}

function issuesOf(value: unknown): string {
  const parsed = ProjectStateSchema.safeParse(value);
  return parsed.success ? '' : JSON.stringify(parsed.error.issues);
}

describe('ProjectStateSchema', () => {
  it('accepts a valid state, with and without a blueprint', () => {
    const state = validState();
    expect(ProjectStateSchema.safeParse(state).success).toBe(true);
    delete state.blueprint;
    expect(ProjectStateSchema.safeParse(state).success).toBe(true);
  });

  it('is assignable to the plain ProjectState type', () => {
    const parse: (value: unknown) => ProjectState = (value) =>
      ProjectStateSchema.parse(value);
    expect(parse(validState()).revision).toBe(3);
  });

  it.each(['text', 'blueprint', 'user', 'agent', 'unknown'] as const)(
    'accepts source %s',
    (source) => {
      const state = validState();
      state.facts[0] = { ...state.facts[0], source };
      expect(ProjectStateSchema.safeParse(state).success).toBe(true);
    },
  );

  it('rejects unknown keys at every level', () => {
    const top = { ...validState(), extra: 1 };
    expect(issuesOf(top)).toContain('extra');
    const nested = validState();
    (nested.parts[0] as unknown as Record<string, unknown>)['extra'] = 1;
    expect(issuesOf(nested)).toContain('extra');
  });

  it('rejects duplicate ids with a path', () => {
    const state = validState();
    state.parts.push({ ...state.parts[0] });
    const parsed = ProjectStateSchema.safeParse(state);
    expect(parsed.success).toBe(false);
    expect(issuesOf(state)).toContain('duplicate id');
  });

  it('rejects dangling references', () => {
    const talks = validState();
    talks.parts[0].talksTo = ['ghost'];
    expect(issuesOf(talks)).toContain('no part with id');
    const affects = validState();
    affects.decisions[0].affects = ['ghost'];
    expect(issuesOf(affects)).toContain('no part with id');
    const roadmap = validState();
    roadmap.roadmap[0].dependsOnDecisions = ['ghost'];
    expect(issuesOf(roadmap)).toContain('no decision with id');
  });

  it('rejects an answer that is not an option id', () => {
    const state = validState();
    state.decisions[0].status = 'decided';
    state.decisions[0].answer = 'maybe';
    expect(issuesOf(state)).toContain('not an option');
  });

  it('rejects decided without an answer and an answer without decided', () => {
    const decided = validState();
    decided.decisions[0].status = 'decided';
    expect(issuesOf(decided)).toContain('needs an answer');
    const open = validState();
    open.decisions[0].answer = 'one';
    expect(issuesOf(open)).toContain('only allowed when');
  });

  it.each(['sent', 'answered'])('rejects decision status %s', (status) => {
    const state = validState() as unknown as {
      decisions: { status: string }[];
    };
    state.decisions[0].status = status;
    expect(ProjectStateSchema.safeParse(state).success).toBe(false);
  });

  it('rejects stage.index above stage.total', () => {
    const state = validState();
    state.stage = { index: 5, total: 4, label: 'x' };
    expect(issuesOf(state)).toContain('stage.index');
  });

  it('rejects a state over maxStateChars', () => {
    const state = validState();
    for (let i = 0; i < 80; i += 1) {
      state.questions.push({
        id: `q${i}`,
        label: 'q',
        why: 'x'.repeat(PROJECT_STATE_LIMITS.maxText),
        answer: null,
        source: 'agent',
      });
    }
    expect(issuesOf(state)).toContain('characters');
  });

  it('requires a uuid stateId', () => {
    const state = { ...validState(), stateId: 'not-a-uuid' };
    expect(ProjectStateSchema.safeParse(state).success).toBe(false);
  });

  it('rejects an empty decision explain and accepts blocksStage', () => {
    const state = validState();
    state.decisions[0].explain = '';
    expect(ProjectStateSchema.safeParse(state).success).toBe(false);
    state.decisions[0].explain = 'Plain words.';
    state.decisions[0].blocksStage = true;
    expect(ProjectStateSchema.safeParse(state).success).toBe(true);
    state.decisions[0].blocksStage = 'yes' as unknown as boolean;
    expect(ProjectStateSchema.safeParse(state).success).toBe(false);
  });

  it('refuses an empty explain in an update patch too', () => {
    const patch = {
      upsert: { decisions: [{ id: 'deployment', explain: '' }] },
    };
    expect(ProjectStateUpdateSchema.safeParse(patch).success).toBe(false);
    const ok = {
      upsert: { decisions: [{ id: 'deployment', blocksStage: true }] },
    };
    expect(ProjectStateUpdateSchema.safeParse(ok).success).toBe(true);
  });

  it('rejects options outside 2 to 4', () => {
    const state = validState();
    state.decisions[0].options = [state.decisions[0].options[0]];
    expect(ProjectStateSchema.safeParse(state).success).toBe(false);
  });
});

describe('ProjectStateUpdateSchema', () => {
  it('accepts an empty patch and a read', () => {
    expect(ProjectStateUpdateSchema.safeParse({}).success).toBe(true);
    expect(ProjectStateUpdateSchema.safeParse({ read: 'full' }).success).toBe(
      true,
    );
    expect(ProjectStateUpdateSchema.safeParse({ read: 'parts' }).success).toBe(
      true,
    );
  });

  it('refuses host-owned fields and briefConfirmed', () => {
    for (const bad of [
      { stateId: randomUUID() },
      { revision: 4 },
      { set: { updatedAt: 'x' } },
      { set: { gate: { briefConfirmed: true } } },
      { set: { gate: { created: true, briefConfirmed: true } } },
    ]) {
      expect(ProjectStateUpdateSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('refuses a read combined with a write', () => {
    expect(
      ProjectStateUpdateSchema.safeParse({
        read: 'full',
        set: { title: 'x' },
      }).success,
    ).toBe(false);
  });

  it('requires an id on every upsert item', () => {
    expect(
      ProjectStateUpdateSchema.safeParse({
        upsert: { facts: [{ value: 'x' }] },
      }).success,
    ).toBe(false);
    expect(
      ProjectStateUpdateSchema.safeParse({
        upsert: { facts: [{ id: 'what', value: 'x' }] },
      }).success,
    ).toBe(true);
  });
});

describe('ProjectStateChangedNotificationSchema', () => {
  it('accepts ok and rejected outcomes', () => {
    expect(
      ProjectStateChangedNotificationSchema.safeParse({
        rootKey: '/work/app',
        tabId: 't1',
        outcome: { kind: 'ok', state: validState() },
      }).success,
    ).toBe(true);
    expect(
      ProjectStateChangedNotificationSchema.safeParse({
        rootKey: '/work/app',
        outcome: {
          kind: 'rejected',
          issues: [{ path: 'parts[0]', message: 'bad' }],
          at: '2026-01-02T03:04:05.000Z',
        },
      }).success,
    ).toBe(true);
  });

  it('rejects an unknown outcome kind and extra keys', () => {
    expect(
      ProjectStateChangedNotificationSchema.safeParse({
        rootKey: '/x',
        outcome: { kind: 'sent' },
      }).success,
    ).toBe(false);
    expect(
      ProjectStateChangedNotificationSchema.safeParse({
        rootKey: '/x',
        extra: 1,
        outcome: { kind: 'ok', state: validState() },
      }).success,
    ).toBe(false);
  });
});

describe('parseProjectStateFile', () => {
  it('returns ok for a valid file', () => {
    expect(parseProjectStateFile(validState()).kind).toBe('ok');
  });

  it('reports schemaVersion 2 as newer, not corrupt', () => {
    const result = parseProjectStateFile({ ...validState(), schemaVersion: 2 });
    expect(result).toMatchObject({ kind: 'invalid', newerVersion: true });
  });

  it('reports a corrupt file with path issues and no file content', () => {
    const result = parseProjectStateFile({
      ...validState(),
      status: 'secret-value',
    });
    expect(result.kind).toBe('invalid');
    if (result.kind === 'invalid') {
      const text = formatProjectStateIssues(result.issues);
      expect(text).toContain('status');
      expect(text).not.toContain('secret-value');
      expect(result.newerVersion).toBeUndefined();
    }
  });

  it.each([null, 'text', [], 7])('reports %p as invalid', (raw) => {
    expect(parseProjectStateFile(raw).kind).toBe('invalid');
  });

  it('caps the issue list', () => {
    const state = validState();
    for (let i = 0; i < 80; i += 1) {
      state.parts[0].talksTo.push(`ghost${i}`);
    }
    const result = parseProjectStateFile(state);
    expect(result.kind === 'invalid' && result.issues.length).toBe(
      PROJECT_STATE_LIMITS.maxIssues,
    );
  });
});
