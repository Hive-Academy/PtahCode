import { randomUUID } from 'node:crypto';

import { refreshBuildPathSuggestionForState } from '../blueprints/build-path.refresh.blueprint';
import {
  NOT_ENOUGH_FACTS,
  suggestBuildPath,
} from '../blueprints/build-path.suggestion';
import { buildBlueprintSeedState } from '../blueprints/blueprint.seed';
import { PAID_COMMUNITY_BLUEPRINT } from '../blueprints/data/paid-community.blueprint';
import { ProjectStateSchema } from './project-state.schemas';
import {
  applyProjectStateUpdate,
  parseProjectStateUpdate,
} from './project-state.update';
import type { ProjectStateUpdateResult } from './project-state.update';
import type {
  ProjectDecision,
  ProjectFact,
  ProjectState,
} from './project-state.types';

const NOW = '2026-02-03T04:05:06.000Z';

/** A project the blueprint seed started: it holds a blueprint reference and blueprint facts. */
function seeded(): ProjectState {
  return ProjectStateSchema.parse({
    schemaVersion: 1,
    stateId: randomUUID(),
    revision: 4,
    updatedAt: '2026-01-01T00:00:00.000Z',
    stage: { index: 1, total: 4, label: 'Start' },
    status: 'working',
    blueprint: {
      id: 'online-store',
      version: '1',
      status: 'draft',
      estimateNote: 'Estimates only.',
    },
    facts: [{ id: 'what', label: 'What', value: 'Shop', source: 'text' }],
    groups: [{ id: 'buyers', label: 'Buyers', source: 'blueprint' }],
    parts: [],
    decisions: [],
    questions: [],
    roadmap: [],
    gate: { briefConfirmed: true, created: false },
  });
}

function apply(raw: unknown): ProjectStateUpdateResult {
  const parsed = parseProjectStateUpdate(raw);
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
  return applyProjectStateUpdate(
    { kind: 'ok', state: seeded() },
    parsed.update,
    NOW,
    randomUUID,
  );
}

function messages(result: ProjectStateUpdateResult): string {
  return result.kind === 'rejected'
    ? result.issues.map((i) => `${i.path}: ${i.message}`).join('\n')
    : '';
}

describe('applyProjectStateUpdate: blueprint values belong to the host', () => {
  it('refuses a patch that sets the blueprint reference', () => {
    const parsed = parseProjectStateUpdate({
      set: {
        blueprint: { id: 'paid-community', version: '9', status: 'reviewed' },
      },
    });
    expect(parsed.ok).toBe(false);
  });

  it('keeps the blueprint reference through other writes', () => {
    const result = apply({ set: { title: 'Better title' } });
    expect(result.kind).toBe('written');
    if (result.kind === 'written') {
      expect(result.state.blueprint).toEqual(seeded().blueprint);
    }
  });

  it('rejects blueprint as the source of a deadline', () => {
    const result = apply({
      set: { deadline: { label: 'Launch', weeks: 4, source: 'blueprint' } },
    });
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain(
      'set.deadline.source: source "blueprint" is set by the host only',
    );
  });

  it.each([
    ['facts', { id: 'forged', label: 'F', value: 'x', source: 'blueprint' }],
    ['groups', { id: 'forged', label: 'G', source: 'blueprint' }],
  ])('refuses a new %s item marked source blueprint', (key, item) => {
    const result = apply({ upsert: { [key]: [item] } });
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('set by the blueprint seed only');
  });

  it('refuses to mark an existing item of another source as blueprint', () => {
    const result = apply({
      upsert: { facts: [{ id: 'what', source: 'blueprint' }] },
    });
    expect(result.kind).toBe('rejected');
    expect(messages(result)).toContain('set by the blueprint seed only');
  });

  it('attributes a changed label to the agent even when the patch repeats blueprint', () => {
    const result = apply({
      upsert: {
        groups: [{ id: 'buyers', label: 'Shoppers', source: 'blueprint' }],
      },
    });
    expect(result.kind).toBe('written');
    if (result.kind === 'written') {
      expect(result.state.groups[0]).toMatchObject({
        label: 'Shoppers',
        source: 'agent',
      });
    }
  });

  it('keeps blueprint provenance on an identical patch', () => {
    const result = apply({
      upsert: {
        groups: [{ id: 'buyers', label: 'Buyers', source: 'blueprint' }],
      },
    });
    expect(result.kind).toBe('written');
    if (result.kind === 'written') {
      expect(result.state.groups[0]).toMatchObject({
        label: 'Buyers',
        source: 'blueprint',
      });
    }
  });
});

describe('applyProjectStateUpdate: build path with a named platform', () => {
  const LEANS_CONVEX: ProjectFact[] = [
    {
      id: 'relational-data',
      label: 'Data',
      value: 'no',
      quote: 'no',
      source: 'text',
    },
    {
      id: 'live-screens',
      label: 'Live',
      value: 'yes',
      quote: 'yes',
      source: 'text',
    },
    {
      id: 'team',
      label: 'Team',
      value: 'yes',
      quote: 'yes',
      source: 'text',
    },
  ];

  function seedWith(
    facts: ProjectFact[],
    gapAnswers?: Record<string, string>,
  ): ProjectState {
    const result = buildBlueprintSeedState(
      PAID_COMMUNITY_BLUEPRINT,
      { name: 'My project', facts, gapAnswers },
      NOW,
      randomUUID,
    );
    if (result.kind !== 'ok') throw new Error(JSON.stringify(result.issues));
    return result.state;
  }

  function buildPath(state: ProjectState): ProjectDecision {
    const found = state.decisions.find((item) => item.kind === 'build-path');
    if (found === undefined) throw new Error('no build-path decision');
    return found;
  }

  function recommended(state: ProjectState): string[] {
    return buildPath(state)
      .options.filter((option) => option.recommended === true)
      .map((option) => option.id);
  }

  /** Runs one agent write on top of `state` and returns the written state. */
  function write(state: ProjectState, raw: unknown): ProjectState {
    const parsed = parseProjectStateUpdate(raw);
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.issues));
    const result = applyProjectStateUpdate(
      { kind: 'ok', state },
      parsed.update,
      NOW,
      randomUUID,
    );
    if (result.kind !== 'written') throw new Error(messages(result));
    return result.state;
  }

  const NAMES_SUPABASE = {
    id: 'platform',
    label: 'Platform',
    value: 'Supabase',
    quote: 'Supabase.com',
    source: 'text',
  };

  it.each([
    '< 500 users, no Convex, latency > 1s',
    '500 users, no Convex, latency > 1s',
    'Maybe <Convex>',
    'No Con&#118;ex',
    'No Con&ZeroWidthSpace;vex',
    'Avoid Con<span title="a>b">v</span>ex',
    'Avoid Conᴠex',
    'No Con&#x76;ex',
    'No Cοnνеx',
    'Do not use Cónvex',
    'Convéx maybe',
    'No Convex',
    'We use Convex',
    'Reject Cоnvex',
    'Maybe Cоnvex',
    'like Cоnvex',
    'Cónvex or Firebase',
    'Conve\u0301x maybe',
    'No Con<em>v</em>ex',
    'No Con&shy;vex',
    'No Sυpabase',
    'No Supa<b>base</b>',
    'Avoid Cоnvex',
    'Avoid Convex',
    'Use Convex',
    'Never use Convex',
    'Avoid Supabase',
    'Use Supabase',
    'Never use Supabase',
    'No __Convex__',
    'We use Supabase for auth or storage',
  ])(
    'ignores the whole field %j in scoring, seed, update and refresh',
    (words) => {
      const platform: ProjectFact = {
        ...NAMES_SUPABASE,
        source: 'text',
        value: words,
        quote: words,
      };
      for (const id of ['scale', 'live', 'platform', 'preferences']) {
        expect(
          suggestBuildPath({ facts: [{ ...platform, id }], needs: {} }),
        ).toEqual(suggestBuildPath({ facts: [], needs: {} }));
      }
      for (const signals of [LEANS_CONVEX, LEANS_CONVEX.slice(0, 2)]) {
        const baseline = seedWith(signals);
        const score = suggestBuildPath({ facts: signals, needs: {} });
        const facts = [...signals, platform];
        expect(suggestBuildPath({ facts, needs: {} })).toEqual(score);
        for (const state of [
          seedWith(facts),
          seedWith(signals, { scale: words }),
          write(baseline, { upsert: { facts: [platform] } }),
          refreshBuildPathSuggestionForState(seedWith(facts, { scale: words })),
        ]) {
          expect(buildPath(state)).toEqual(buildPath(baseline));
          expect(buildPath(state).answer).toBeUndefined();
        }
      }
    },
  );

  it.each([
    [
      'parts',
      'identity',
      'vendorClass',
      'managed sign-in service',
      'New vendor',
    ],
    ['risks', 'risk-tax', 'kind', 'money', 'time'],
  ] as const)(
    'attributes a change to %s.%s.%s',
    (key, id, field, original, changed) => {
      const state = seedWith([]);
      for (const [value, source] of [
        [original, 'blueprint'],
        [changed, 'agent'],
      ] as const) {
        const updated = write(state, {
          upsert: { [key]: [{ id, [field]: value }] },
        });
        expect(updated[key]?.find((item) => item.id === id)).toMatchObject({
          [field]: value,
          source,
        });
      }
    },
  );

  it.each(['Convex', '__Convex__'])(
    'replaces agent prose about a removed option written as %s',
    (platform) => {
      const state = seedWith(LEANS_CONVEX);
      const decision = buildPath(state);
      const why = `Choose ${platform} for live screens.`;
      const named = write(state, {
        upsert: {
          facts: [NAMES_SUPABASE],
          decisions: [{ id: decision.id, simple: { ...decision.simple, why } }],
        },
      });
      expect(buildPath(named).simple?.why).toBe(why);
      const removed = write(named, {
        upsert: {
          decisions: [
            {
              id: decision.id,
              options: decision.options.filter(
                (option) => option.id !== 'convex',
              ),
            },
          ],
        },
      });
      expect(buildPath(removed).simple?.why).toContain('You named Supabase');
      expect(buildPath(removed).simple?.why).not.toContain('Convex');
      expect(recommended(removed)).toEqual([]);
    },
  );

  it('attributes a rewritten option estimate to the agent', () => {
    const state = seedWith([]);
    const decision = buildPath(state);
    const updated = write(state, {
      upsert: {
        decisions: [
          {
            id: decision.id,
            options: decision.options.map((o, i) =>
              i === 0 ? { ...o, costNow: 'New estimate' } : o,
            ),
          },
        ],
      },
    });
    expect(buildPath(updated).source).toBe('agent');
  });

  it.each([{}, { source: 'blueprint' }])(
    'attributes an edited blueprint answer to the agent with %j',
    (source) => {
      const state = write(seedWith([]), {
        upsert: {
          questions: [{ id: 'countries', answer: 'Several', ...source }],
        },
      });
      expect(state.questions.find((q) => q.id === 'countries')?.source).toBe(
        'agent',
      );
    },
  );

  it.each(['remove', 'add', 'reorder'] as const)(
    'replaces positional agent prose when options %s',
    (change) => {
      const named = write(seedWith(LEANS_CONVEX), {
        upsert: { facts: [NAMES_SUPABASE] },
      });
      const original = buildPath(named);
      const starting =
        change === 'add'
          ? write(named, {
              upsert: {
                decisions: [
                  {
                    id: original.id,
                    options: original.options.filter(
                      (option) => option.id !== 'convex',
                    ),
                  },
                ],
              },
            })
          : named;
      const decision = buildPath(starting);
      const why = 'Choose the second option for live screens.';
      const agent = write(starting, {
        upsert: {
          decisions: [
            {
              id: decision.id,
              explain: 'Agent explanation',
              simple: { ...decision.simple, meaning: why, why },
            },
          ],
        },
      });
      expect(buildPath(agent)).toMatchObject({
        explain: 'Agent explanation',
        simple: { meaning: why, why },
      });
      const options =
        change === 'remove'
          ? decision.options.filter((option) => option.id !== 'convex')
          : change === 'reorder'
            ? [...decision.options].reverse()
            : original.options;
      const updated = write(agent, {
        upsert: { decisions: [{ id: decision.id, options }] },
      });
      expect(buildPath(updated).simple?.why).toContain('You named Supabase');
      expect(buildPath(updated).explain).toBe(buildPath(updated).simple?.why);
      expect(buildPath(updated).simple?.meaning).toBe(
        buildPath(updated).explain,
      );
      expect(recommended(updated)).toEqual([]);
    },
  );

  it('names an exact scale answer independently of a stored scale measurement', () => {
    const state = seedWith(
      [
        ...LEANS_CONVEX,
        {
          id: 'scale',
          label: 'Scale',
          value: '450',
          quote: '450',
          source: 'text',
        },
      ],
      { scale: '  SUPABASE.COM  ' },
    );
    for (const current of [state, write(state, { set: { title: 'Later' } })]) {
      expect(buildPath(current).simple?.why).toContain('You named Supabase.');
      expect(buildPath(current).answer).toBeUndefined();
    }
  });

  it('keeps numeric scale fact precedence over a different numeric gap answer', () => {
    const facts: ProjectFact[] = [
      ...LEANS_CONVEX,
      {
        id: 'scale',
        label: 'Scale',
        value: '300',
        quote: '300',
        source: 'text',
      },
    ];
    const expected = buildPath(seedWith(facts)).simple?.why;
    expect(expected).toContain('Ptah suggests Convex');
    const seed = seedWith(facts, { scale: '1 million' });
    const refreshed = write(seed, { set: { title: 'Later' } });
    expect(buildPath(seed).simple?.why).toBe(expected);
    expect(buildPath(refreshed).simple?.why).toBe(expected);
  });

  it('refreshes every named-platform copy after a reorder and a later refusal', () => {
    const fact = { ...NAMES_SUPABASE, value: 'Convex', quote: 'Convex' };
    const named = write(seedWith(LEANS_CONVEX), { upsert: { facts: [fact] } });
    const decision = buildPath(named);
    const reordered = write(named, {
      upsert: {
        decisions: [
          { id: decision.id, options: [...decision.options].reverse() },
        ],
      },
    });
    expect(buildPath(reordered).explain).toContain('You named Convex');
    const refused = write(reordered, {
      upsert: {
        facts: [{ ...fact, quote: 'Avoid Convex' }],
      },
    });
    expect(recommended(refused)).toEqual(['convex']);
    const expected = buildPath(seedWith(LEANS_CONVEX)).simple?.why;
    expect(buildPath(refused)).toMatchObject({
      explain: expected,
      simple: { meaning: expected, why: expected },
    });
    expect(JSON.stringify(buildPath(refused))).not.toContain(
      'You named Convex',
    );
  });

  it.each(['scored', 'missing'] as const)(
    'replaces all trimmed %s host copies when the evidence changes',
    (kind) => {
      const seed = seedWith(kind === 'scored' ? LEANS_CONVEX : []);
      const decision = buildPath(seed);
      const oldText = decision.simple?.why;
      expect(oldText).toContain(
        kind === 'scored' ? 'Ptah suggests Convex' : NOT_ENOUGH_FACTS,
      );
      const copied = write(seed, {
        upsert: {
          decisions: [
            {
              id: decision.id,
              explain: `  ${oldText}  `,
              simple: {
                ...decision.simple,
                meaning: `\n${oldText}\n`,
                why: ` ${oldText} `,
              },
            },
          ],
        },
      });
      const changed = write(copied, { upsert: { facts: [NAMES_SUPABASE] } });
      const current = buildPath(changed);
      expect(current.explain).toContain('You named Supabase.');
      expect(current.simple?.meaning).toBe(current.explain);
      expect(current.simple?.why).toBe(current.explain);
    },
  );

  it('keeps agent prose sharing a host prefix through an evidence change', () => {
    const seed = seedWith(LEANS_CONVEX);
    const decision = buildPath(seed);
    const prose = 'You named Convex during the planning session.';
    const edited = write(seed, {
      upsert: {
        decisions: [
          {
            id: decision.id,
            explain: prose,
            simple: { ...decision.simple, meaning: prose, why: prose },
          },
        ],
      },
    });
    const refreshed = write(edited, { upsert: { facts: [NAMES_SUPABASE] } });
    expect(buildPath(refreshed)).toMatchObject({
      explain: prose,
      simple: { meaning: prose, why: prose },
    });
  });

  it.each(['', '   '])('replaces a blank agent explanation (%j)', (why) => {
    const seed = seedWith(LEANS_CONVEX);
    const decision = buildPath(seed);
    const state = write(seed, {
      upsert: {
        facts: [NAMES_SUPABASE],
        decisions: [{ id: decision.id, simple: { ...decision.simple, why } }],
      },
    });
    expect(buildPath(state).simple?.why).toContain('You named Supabase');
  });

  it.each([false, true])(
    'clears advice when the scored or named option is removed (named=%s)',
    (named) => {
      const state = seedWith(LEANS_CONVEX);
      const decision = buildPath(state);
      const changed = write(state, {
        upsert: {
          facts: named
            ? [{ ...NAMES_SUPABASE, value: 'Convex', quote: 'Convex' }]
            : [],
          decisions: [
            {
              id: decision.id,
              options: decision.options.filter((o) => o.id !== 'convex'),
            },
          ],
        },
      });
      expect(recommended(changed)).toEqual([]);
      expect(buildPath(changed).simple?.why).not.toContain('Convex');
    },
  );

  it('starts with the suggestion from the facts when the text names no platform', () => {
    expect(recommended(seedWith(LEANS_CONVEX))).toEqual(['convex']);
  });

  it('keeps the named platform through an update and through every later refresh', () => {
    const seeded = seedWith(LEANS_CONVEX);
    const named = write(seeded, { upsert: { facts: [NAMES_SUPABASE] } });
    expect(recommended(named)).toEqual([]);
    expect(buildPath(named).simple?.why).toContain('You named Supabase');
    expect(buildPath(named).simple?.why).not.toContain('Ptah suggests');

    const later = write(named, { set: { title: 'Another title' } });
    expect(recommended(later)).toEqual([]);
    expect(buildPath(later).simple?.why).toContain('You named Supabase');
    expect(buildPath(later).status).toBe('open');
    expect(buildPath(later).answer).toBeUndefined();
  });

  it('preserves the decided build path through a fact write and a title change', () => {
    const seeded = seedWith(LEANS_CONVEX);
    const { id, expensive } = buildPath(seeded);
    expect(expensive).toBe(true);
    const decided = write(seeded, {
      upsert: { decisions: [{ id, status: 'decided', answer: 'convex' }] },
    });
    expect(buildPath(decided)).toMatchObject({
      status: 'decided',
      answer: 'convex',
    });
    const before = JSON.stringify(buildPath(decided));

    const named = write(decided, { upsert: { facts: [NAMES_SUPABASE] } });
    expect(JSON.stringify(buildPath(named))).toBe(before);
    const uncertain = write(named, {
      upsert: { facts: [{ ...NAMES_SUPABASE, quote: 'Supabase is out' }] },
    });
    expect(JSON.stringify(buildPath(uncertain))).toBe(before);
    const renamed = write(uncertain, { set: { title: 'Another title' } });
    expect(JSON.stringify(buildPath(renamed))).toBe(before);
  });

  it('clears a recommendation the agent writes for another platform than the named one', () => {
    const named = write(seedWith(LEANS_CONVEX), {
      upsert: { facts: [NAMES_SUPABASE] },
    });
    const decision = buildPath(named);
    const remarked = write(named, {
      upsert: {
        decisions: [
          {
            id: decision.id,
            options: decision.options.map((option) => ({
              ...option,
              ...(option.id === 'convex' ? { recommended: true } : {}),
            })),
          },
        ],
      },
    });
    expect(recommended(remarked)).toEqual([]);
  });

  it('keeps an option and a reason the agent wrote for the named platform', () => {
    const named = write(seedWith(LEANS_CONVEX), {
      upsert: { facts: [NAMES_SUPABASE] },
    });
    const decision = buildPath(named);
    const reason = 'I recommend Supabase, because it is the one you asked for.';
    const agent = write(named, {
      upsert: {
        decisions: [
          {
            id: decision.id,
            options: decision.options.map((option) => ({
              ...option,
              ...(option.id === 'supabase' ? { recommended: true } : {}),
            })),
            simple: { ...decision.simple, why: reason },
          },
        ],
      },
    });
    expect(recommended(agent)).toEqual(['supabase']);
    expect(buildPath(agent).simple?.why).toBe(reason);
    expect(recommended(write(agent, { set: { title: 'Again' } }))).toEqual([
      'supabase',
    ]);
  });

  it('gives an unnamed project the suggestion from the facts once they are enough', () => {
    const seeded = seedWith(LEANS_CONVEX.slice(0, 2));
    expect(recommended(seeded)).toEqual([]);
    expect(buildPath(seeded).simple?.why).toContain('Not enough facts');

    const written = write(seeded, { upsert: { facts: [LEANS_CONVEX[2]] } });
    expect(recommended(written)).toEqual(['convex']);
    expect(buildPath(written).simple?.why).toContain('Ptah suggests Convex');
  });
});
