import { randomUUID } from 'node:crypto';

import { ProjectStateSchema } from './project-state.schemas';
import {
  applyProjectStateUpdate,
  buildProjectStateDigest,
} from './project-state.update';
import type { ProjectStateUpdate } from './project-state.schemas';
import { PROJECT_STATE_LIMITS } from './project-state.types';
import type {
  ProjectDecision,
  ProjectPart,
  ProjectState,
} from './project-state.types';

const NOW = '2026-02-03T04:05:06.000Z';
const simple = { what: 'It holds data', meaning: 'Customers keep their data' };

function part(id: string): ProjectPart {
  return {
    id,
    name: id,
    class: 'build',
    role: 'role',
    talksTo: [],
    removable: true,
    included: true,
    color: 'c1',
    glyph: 'P',
    source: 'blueprint',
  };
}

function option(id: string) {
  return {
    id,
    label: id,
    description: 'd',
    costNow: 'n',
    costLater: 'l',
  };
}

function buildPathDecision(): ProjectDecision {
  return {
    id: 'build-path',
    title: 'How to build',
    explain: 'Pick a way to build the product.',
    expensive: true,
    affects: [],
    options: [option('supabase'), option('convex'), option('custom')],
    status: 'open',
    source: 'agent',
    kind: 'build-path',
  };
}

function plainDecision(): ProjectDecision {
  return {
    id: 'deployment',
    title: 'One program?',
    explain: 'e',
    expensive: false,
    affects: [],
    options: [option('a'), option('b')],
    status: 'open',
    source: 'agent',
  };
}

const ROADMAP_ITEM = {
  id: 'r1',
  label: 'Foundation',
  weeks: '1',
  items: [],
  dependsOnDecisions: [],
  dependsOnParts: [],
};

function raw(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    stateId: randomUUID(),
    revision: 2,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Start' },
    status: 'working',
    facts: [],
    groups: [],
    parts: [part('db'), part('web')],
    decisions: [buildPathDecision(), plainDecision()],
    questions: [],
    roadmap: [ROADMAP_ITEM],
    gate: { briefConfirmed: true, created: false },
  };
}

function state(extra: Record<string, unknown> = {}): ProjectState {
  return ProjectStateSchema.parse({ ...raw(), ...extra });
}

function issuesOf(extra: Record<string, unknown>): string[] {
  const result = ProjectStateSchema.safeParse({ ...raw(), ...extra });
  return result.success
    ? []
    : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
}

function apply(current: ProjectState, update: ProjectStateUpdate) {
  return applyProjectStateUpdate(
    { kind: 'ok', state: current },
    update,
    NOW,
    () => randomUUID(),
  );
}

describe('new optional fields: schema', () => {
  it('accepts a state without any new field (older files stay valid)', () => {
    expect(ProjectStateSchema.safeParse(raw()).success).toBe(true);
  });

  it('accepts simple, learn, pathMap, risks, deadline, journeys, entities, features and terms', () => {
    const parsed = state({
      parts: [
        {
          ...part('db'),
          simple,
          learn: {
            explain: 'More',
            compare: ['a'],
            mistakes: ['b'],
            ask: 'Tell me more',
            sources: [{ title: 'Docs', url: 'https://example.com/x' }],
          },
          pathMap: {
            supabase: { how: 'covered', note: 'Built in' },
            custom: { how: 'gap', note: 'You write it' },
          },
        },
        part('web'),
      ],
      terms: [{ id: 'api', term: 'API', plain: 'A way for programs to talk' }],
      risks: [
        {
          id: 'late',
          label: 'Late',
          kind: 'time',
          level: 'high',
          why: 'Small team',
          decisionId: 'build-path',
        },
      ],
      deadline: { label: 'Launch', weeks: 12, source: 'agent' },
      journeys: [
        {
          id: 'join',
          label: 'Join',
          steps: [{ label: 'Sign up', partId: 'web' }, { label: 'Pay' }],
        },
      ],
      entities: [
        {
          id: 'member',
          name: 'Member',
          ownerPartId: 'db',
          relatesTo: ['post'],
        },
        { id: 'post', name: 'Post', ownerPartId: 'db', relatesTo: [] },
      ],
      features: [
        {
          id: 'courses',
          label: 'Courses',
          description: 'Lessons',
          partIds: ['web'],
          roadmapItemIds: ['r1'],
          included: false,
          recommended: true,
          source: 'agent',
        },
      ],
    });
    expect(parsed.risks?.[0]?.level).toBe('high');
  });

  it.each([
    [
      'unknown key in simple',
      { parts: [{ ...part('db'), simple: { ...simple, x: 1 } }, part('web')] },
    ],
    [
      'empty simple.what',
      {
        parts: [
          { ...part('db'), simple: { ...simple, what: '' } },
          part('web'),
        ],
      },
    ],
    [
      'learn without ask',
      { parts: [{ ...part('db'), learn: { explain: 'x' } }, part('web')] },
    ],
    [
      'javascript: source url',
      {
        parts: [
          {
            ...part('db'),
            learn: {
              explain: 'x',
              ask: 'y',
              sources: [{ title: 't', url: 'javascript:alert(1)' }],
            },
          },
          part('web'),
        ],
      },
    ],
    [
      'pathMap with an old path',
      {
        parts: [
          {
            ...part('db'),
            pathMap: { 'ready-made': { how: 'covered', note: '' } },
          },
          part('web'),
        ],
      },
    ],
    [
      'pathMap with a bad how',
      {
        parts: [
          { ...part('db'), pathMap: { convex: { how: 'maybe', note: '' } } },
          part('web'),
        ],
      },
    ],
    [
      'roadmap path not a build path',
      { roadmap: [{ ...ROADMAP_ITEM, paths: ['mixed'] }] },
    ],
    ['empty roadmap paths', { roadmap: [{ ...ROADMAP_ITEM, paths: [] }] }],
    ['startWeek 0', { roadmap: [{ ...ROADMAP_ITEM, startWeek: 0 }] }],
    ['fractional endWeek', { roadmap: [{ ...ROADMAP_ITEM, endWeek: 1.5 }] }],
    [
      'deadline weeks 0',
      { deadline: { label: 'x', weeks: 0, source: 'agent' } },
    ],
    [
      'risk with bad level',
      {
        risks: [
          { id: 'r', label: 'r', kind: 'time', level: 'severe', why: 'w' },
        ],
      },
    ],
    [
      'journey without steps',
      { journeys: [{ id: 'j', label: 'j', steps: [] }] },
    ],
  ])('refuses %s', (_name, extra) => {
    expect(issuesOf(extra as Record<string, unknown>).length).toBeGreaterThan(
      0,
    );
  });

  it('refuses endWeek before startWeek', () => {
    const item = {
      ...ROADMAP_ITEM,
      startWeek: 4,
      endWeek: 2,
    };
    expect(issuesOf({ roadmap: [item] })).toEqual([
      'roadmap.0.endWeek: endWeek must not be before startWeek',
    ]);
    expect(
      issuesOf({ roadmap: [{ ...item, startWeek: 2, endWeek: 2 }] }),
    ).toEqual([]);
  });

  it('refuses score outside 1 to 5 and accepts the edges', () => {
    const withScore = (scoreNow: number) => ({
      decisions: [
        {
          ...plainDecision(),
          options: [{ ...option('a'), scoreNow, scoreLater: 5 }, option('b')],
        },
      ],
    });
    expect(issuesOf(withScore(1))).toEqual([]);
    expect(issuesOf(withScore(0)).length).toBeGreaterThan(0);
    expect(issuesOf(withScore(6)).length).toBeGreaterThan(0);
    expect(issuesOf(withScore(2.5)).length).toBeGreaterThan(0);
  });

  it('refuses duplicate ids and dangling references in the new lists', () => {
    expect(
      issuesOf({
        terms: [
          { id: 't', term: 'A', plain: 'a' },
          { id: 't', term: 'B', plain: 'b' },
        ],
      }),
    ).toEqual(['terms.1.id: duplicate id "t"']);
    expect(
      issuesOf({
        risks: [
          {
            id: 'r',
            label: 'r',
            kind: 'other',
            level: 'low',
            why: 'w',
            decisionId: 'nope',
          },
        ],
      }),
    ).toEqual(['risks.0.decisionId.0: no decision with id "nope"']);
    expect(
      issuesOf({
        journeys: [
          { id: 'j', label: 'j', steps: [{ label: 's', partId: 'nope' }] },
        ],
      }),
    ).toEqual(['journeys.0.steps.0.partId.0: no part with id "nope"']);
    expect(
      issuesOf({
        entities: [
          { id: 'e', name: 'E', ownerPartId: 'nope', relatesTo: ['x'] },
        ],
      }),
    ).toEqual([
      'entities.0.ownerPartId.0: no part with id "nope"',
      'entities.0.relatesTo.0: no entity with id "x"',
    ]);
    expect(
      issuesOf({
        features: [
          {
            id: 'f',
            label: 'f',
            description: '',
            partIds: ['nope'],
            roadmapItemIds: ['gone'],
            included: true,
            recommended: false,
            source: 'agent',
          },
          {
            id: 'f',
            label: 'g',
            description: '',
            partIds: [],
            roadmapItemIds: [],
            included: true,
            recommended: false,
            source: 'agent',
          },
        ],
      }),
    ).toEqual([
      'features.1.id: duplicate id "f"',
      'features.0.partIds.0: no part with id "nope"',
      'features.0.roadmapItemIds.0: no roadmap item with id "gone"',
    ]);
  });
});

describe('build-path decision', () => {
  it('accepts exactly supabase, convex and custom as option ids', () => {
    expect(issuesOf({})).toEqual([]);
  });

  it.each([['ready-made'], ['mixed'], ['other']])(
    'refuses option id %s',
    (id) => {
      const decision = {
        ...buildPathDecision(),
        options: [option('supabase'), option(id)],
      };
      expect(issuesOf({ decisions: [decision] })).toEqual([
        `decisions.0.options.1.id: a build-path option id is one of supabase, convex, custom`,
      ]);
    },
  );

  it('allows other option ids in a decision without kind', () => {
    expect(issuesOf({ decisions: [plainDecision()] })).toEqual([]);
  });

  it('refuses examples outside a build-path decision and accepts them inside', () => {
    const examples = [{ name: 'Acme', type: 'Database service' }];
    const plain = {
      ...plainDecision(),
      options: [{ ...option('a'), examples }, option('b')],
    };
    expect(issuesOf({ decisions: [plain] })).toEqual([
      'decisions.0.options.0.examples: examples are allowed only in a decision with kind "build-path"',
    ]);
    const buildPath = {
      ...buildPathDecision(),
      options: [
        {
          ...option('supabase'),
          examples,
          profile: { cost: 'Low', lockIn: 'Some' },
        },
        option('convex'),
      ],
    };
    expect(issuesOf({ decisions: [buildPath] })).toEqual([]);
  });

  it('refuses a patch that adds kind build-path to a decision with other ids', () => {
    const result = apply(state({ decisions: [plainDecision()] }), {
      upsert: { decisions: [{ id: 'deployment', kind: 'build-path' }] },
    });
    expect(result.kind).toBe('rejected');
  });
});

describe('merge of the new fields', () => {
  it('replaces nested simple, learn, profile and pathMap objects whole', () => {
    const current = state({
      parts: [
        {
          ...part('db'),
          simple: { ...simple, why: 'old why', example: 'old example' },
          pathMap: {
            supabase: { how: 'covered', note: 'a' },
            convex: { how: 'partly', note: 'b' },
          },
        },
        part('web'),
      ],
      decisions: [
        {
          ...buildPathDecision(),
          options: [
            { ...option('supabase'), profile: { cost: 'c', limits: 'l' } },
            option('convex'),
          ],
        },
      ],
    });
    const result = apply(current, {
      upsert: {
        parts: [
          {
            id: 'db',
            simple: { what: 'new', meaning: 'new meaning' },
            pathMap: { custom: { how: 'gap', note: 'c' } },
          },
        ],
        decisions: [
          {
            id: 'build-path',
            options: [
              { ...option('supabase'), profile: { lockIn: 'x' } },
              option('convex'),
            ],
          },
        ],
      },
    });
    expect(result.kind).toBe('written');
    if (result.kind !== 'written') return;
    const db = result.state.parts.find((p) => p.id === 'db');
    expect(db?.simple).toEqual({ what: 'new', meaning: 'new meaning' });
    expect(db?.pathMap).toEqual({ custom: { how: 'gap', note: 'c' } });
    expect(result.state.decisions[0]?.options[0]?.profile).toEqual({
      lockIn: 'x',
    });
  });

  it('keeps fields the patch does not mention', () => {
    const current = state({ parts: [{ ...part('db'), simple }, part('web')] });
    const result = apply(current, {
      upsert: { parts: [{ id: 'db', role: 'changed' }] },
    });
    expect(result.kind === 'written' && result.state.parts[0]?.simple).toEqual(
      simple,
    );
  });

  it('sets the deadline and creates optional lists on the first item', () => {
    const result = apply(state(), {
      set: { deadline: { label: 'Launch', weeks: 8, source: 'agent' } },
      upsert: {
        terms: [{ id: 'api', term: 'API', plain: 'plain' }],
        risks: [
          { id: 'r', label: 'r', kind: 'money', level: 'medium', why: 'w' },
        ],
      },
    });
    expect(result.kind).toBe('written');
    if (result.kind !== 'written') return;
    expect(result.state.deadline).toEqual({
      label: 'Launch',
      weeks: 8,
      source: 'agent',
    });
    expect(result.state.terms).toHaveLength(1);
    expect(result.state.risks).toHaveLength(1);
    expect(result.state.journeys).toBeUndefined();
  });

  it('merges a known id of an optional list by field and needs full items for a new id', () => {
    const current = state({
      terms: [{ id: 'api', term: 'API', plain: 'old' }],
    });
    const updated = apply(current, {
      upsert: { terms: [{ id: 'api', plain: 'new' }] },
    });
    expect(updated.kind === 'written' && updated.state.terms).toEqual([
      { id: 'api', term: 'API', plain: 'new' },
    ]);
    const partial = apply(current, {
      upsert: { terms: [{ id: 'cache', term: 'Cache' }] },
    });
    expect(partial.kind).toBe('rejected');
  });

  it('removes items of an optional list and reads one as a section', () => {
    const current = state({ terms: [{ id: 'api', term: 'API', plain: 'p' }] });
    const removed = apply(current, { remove: { terms: ['api'] } });
    expect(removed.kind === 'written' && removed.state.terms).toEqual([]);
    const read = apply(current, { read: 'terms' });
    expect(read.kind === 'read' && read.view).toEqual({
      view: 'section',
      key: 'terms',
      items: [{ id: 'api', term: 'API', plain: 'p' }],
    });
  });

  it('refuses to remove an item that others still reference, and allows removal together', () => {
    const current = state({
      risks: [
        {
          id: 'r',
          label: 'r',
          kind: 'time',
          level: 'low',
          why: 'w',
          decisionId: 'deployment',
        },
      ],
      entities: [
        { id: 'e1', name: 'E1', ownerPartId: 'db', relatesTo: ['e2'] },
        { id: 'e2', name: 'E2', ownerPartId: 'db', relatesTo: [] },
      ],
      journeys: [
        { id: 'j', label: 'j', steps: [{ label: 's', partId: 'web' }] },
      ],
      features: [
        {
          id: 'f',
          label: 'f',
          description: 'd',
          partIds: ['web'],
          roadmapItemIds: ['r1'],
          included: true,
          recommended: false,
          source: 'agent',
        },
      ],
    });
    const blocked = apply(current, {
      remove: {
        decisions: ['deployment'],
        parts: ['db', 'web'],
        roadmap: ['r1'],
        entities: ['e2'],
      },
    });
    expect(blocked.kind).toBe('rejected');
    if (blocked.kind !== 'rejected') return;
    const text = blocked.issues.map((i) => i.message).join('\n');
    expect(text).toContain('decisions "deployment" is still used by risks "r"');
    expect(text).toContain('parts "db" is still used by entities "e1"');
    expect(text).toContain(
      'parts "web" is still used by journeys "j", features "f"',
    );
    expect(text).toContain('roadmap "r1" is still used by features "f"');
    expect(text).toContain('entities "e2" is still used by entities "e1"');

    const together = apply(current, {
      remove: {
        decisions: ['deployment'],
        parts: ['db', 'web'],
        roadmap: ['r1'],
        entities: ['e1', 'e2'],
        risks: ['r'],
        journeys: ['j'],
        features: ['f'],
      },
    });
    expect(together.kind).toBe('written');
  });

  it('refuses a deadline that claims source user at the update boundary', () => {
    const result = apply(state(), {
      set: { deadline: { label: 'x', weeks: 3, source: 'user' } },
    });
    expect(result.kind).toBe('rejected');
    if (result.kind !== 'rejected') return;
    expect(result.issues.map((i) => i.message).join('\n')).toContain(
      'source "user" is set by the host only',
    );
  });
});

describe('digest counts', () => {
  it('has no counts for a state without optional lists', () => {
    expect(buildProjectStateDigest(state()).counts).toBeUndefined();
  });

  it('counts optional lists and high risks, and stays under the digest limit', () => {
    const risks = Array.from({ length: 120 }, (_, n) => ({
      id: `risk-${n}`,
      label: 'r',
      kind: 'time' as const,
      level: n % 2 === 0 ? ('high' as const) : ('low' as const),
      why: 'w',
    }));
    const digest = buildProjectStateDigest(state({ risks }));
    expect(digest.counts).toEqual({
      terms: 0,
      risks: 120,
      highRisks: 60,
      journeys: 0,
      entities: 0,
      features: 0,
    });
    expect(JSON.stringify(digest).length).toBeLessThan(
      PROJECT_STATE_LIMITS.maxDigestChars,
    );
  });
});

describe('state size limit', () => {
  it('is 96,000 characters', () => {
    expect(PROJECT_STATE_LIMITS.maxStateChars).toBe(96_000);
    expect(PROJECT_STATE_LIMITS.maxFileBytes).toBe(262_144);
  });

  it('fits 120 parts with simple and learn text, and refuses a state over the limit', () => {
    const text = 'x'.repeat(80);
    const parts = Array.from({ length: 120 }, (_, n) => ({
      ...part(`part-${n}`),
      simple: { what: text, meaning: text, why: text, example: text },
      learn: { explain: text, ask: text },
    }));
    const fits = ProjectStateSchema.safeParse({ ...raw(), parts });
    expect(fits.success).toBe(true);
    expect(JSON.stringify(fits.data).length).toBeLessThan(96_000);

    const bigText = 'y'.repeat(1_400);
    const tooBig = ProjectStateSchema.safeParse({
      ...raw(),
      parts: parts.map((p) => ({
        ...p,
        simple: {
          what: bigText,
          meaning: bigText,
          why: bigText,
          example: bigText,
        },
      })),
    });
    expect(tooBig.success).toBe(false);
  });
});
