import { randomUUID } from 'node:crypto';

import { refreshBuildPathSuggestionForState } from '../blueprints/build-path.refresh';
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
  const EXTRACTED_FACTS: ProjectFact[] = [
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

  const EXTRACTED_PLATFORM = {
    id: 'platform',
    label: 'Platform',
    value: 'Supabase',
    quote: 'Supabase.com',
    source: 'text',
  };

  it.each(['agent', 'text'] as const)(
    'leaves the path open despite misleading %s extractions',
    (source) => {
      const facts = [
        ...EXTRACTED_FACTS,
        {
          id: 'live',
          label: 'Send me email updates?',
          source,
          value: 'yes',
          quote: 'yes',
        },
        {
          id: 'scale',
          label: 'Budget',
          source,
          value: '1,000,000',
          quote: '1,000,000',
        },
        {
          id: 'preferences',
          label: 'Never use Supabase for my app.',
          source,
          value: 'Supabase',
          quote: 'Supabase',
        },
      ];
      for (const state of [
        seedWith(facts),
        write(seedWith([]), { upsert: { facts } }),
      ]) {
        expect(recommended(state)).toEqual([]);
        expect(JSON.stringify(buildPath(state))).not.toContain('You named');
        expect(buildPath(state).answer).toBeUndefined();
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
      const state = seedWith(EXTRACTED_FACTS);
      const decision = buildPath(state);
      const why = `Choose ${platform} for live screens.`;
      const named = write(state, {
        upsert: {
          facts: [EXTRACTED_PLATFORM],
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
      expect(buildPath(removed).simple?.why).toContain(
        'Pick one of the three paths',
      );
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
      const named = write(seedWith(EXTRACTED_FACTS), {
        upsert: { facts: [EXTRACTED_PLATFORM] },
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
      expect(buildPath(updated).simple?.why).toContain(
        'Pick one of the three paths',
      );
      expect(buildPath(updated).explain).toBe(buildPath(updated).simple?.why);
      expect(buildPath(updated).simple?.meaning).toBe(
        buildPath(updated).explain,
      );
      expect(recommended(updated)).toEqual([]);
    },
  );

  it.each([
    'Not enough facts yet to suggest a path. Still missing: expected scale; budget.',
    'Not enough facts yet to suggest a path. Pick one of the three paths. No clear leader among the three paths.',
    'Ptah suggests Convex, from your facts. This is a suggestion and an estimate, not an answer. You said people work on live shared screens: Convex fits. You expect a small number of users: Convex fits. Still missing: budget.',
    'You named Supabase. Ptah does not suggest another build path next to that. Check that this is what you want before you answer.',
  ])('replaces legacy host wording in every field: %s', (oldText) => {
    const seed = seedWith([]);
    const decision = buildPath(seed);
    const current = buildPath(
      write(seed, {
        upsert: {
          decisions: [
            {
              id: decision.id,
              explain: oldText,
              simple: { ...decision.simple, meaning: oldText, why: oldText },
            },
          ],
        },
      }),
    );
    expect(current.explain).toBe(
      'Ptah does not suggest a path. Pick one of the three paths.',
    );
    expect(current.simple?.meaning).toBe(current.explain);
    expect(current.simple?.why).toBe(current.explain);
  });

  it('keeps agent prose sharing a host prefix through an evidence change', () => {
    const seed = seedWith(EXTRACTED_FACTS);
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
    const refreshed = write(edited, {
      upsert: { facts: [EXTRACTED_PLATFORM] },
    });
    expect(buildPath(refreshed)).toMatchObject({
      explain: prose,
      simple: { meaning: prose, why: prose },
    });
  });

  it.each(['', '   '])('replaces a blank agent explanation (%j)', (why) => {
    const seed = seedWith(EXTRACTED_FACTS);
    const decision = buildPath(seed);
    const state = write(seed, {
      upsert: {
        facts: [EXTRACTED_PLATFORM],
        decisions: [{ id: decision.id, simple: { ...decision.simple, why } }],
      },
    });
    expect(buildPath(state).simple?.why).toContain(
      'Pick one of the three paths',
    );
  });

  it.each([false, true])(
    'clears advice when an option is removed (trusted name=%s)',
    (named) => {
      const state = seedWith(
        named
          ? [{ ...EXTRACTED_PLATFORM, source: 'user', value: 'Convex' }]
          : [],
      );
      const decision = buildPath(state);
      const changed = write(state, {
        upsert: {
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

  it('preserves the decided build path through a fact write and a title change', () => {
    const seeded = seedWith(EXTRACTED_FACTS);
    const { id, expensive } = buildPath(seeded);
    expect(expensive).toBe(true);
    const decided = write(seeded, {
      upsert: { decisions: [{ id, status: 'decided', answer: 'convex' }] },
    });
    expect(buildPath(decided)).toMatchObject({
      status: 'decided',
      answer: 'convex',
    });
    expect(refreshBuildPathSuggestionForState(decided)).toBe(decided);
    const before = JSON.stringify(buildPath(decided));

    const named = write(decided, { upsert: { facts: [EXTRACTED_PLATFORM] } });
    expect(JSON.stringify(buildPath(named))).toBe(before);
    const uncertain = write(named, {
      upsert: { facts: [{ ...EXTRACTED_PLATFORM, quote: 'Supabase is out' }] },
    });
    expect(JSON.stringify(buildPath(uncertain))).toBe(before);
    const renamed = write(uncertain, { set: { title: 'Another title' } });
    expect(JSON.stringify(buildPath(renamed))).toBe(before);
  });

  it('clears a recommendation the agent writes for another platform than the named one', () => {
    const named = write(seedWith(EXTRACTED_FACTS), {
      upsert: { facts: [EXTRACTED_PLATFORM] },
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

  it('clears a matching agent mark even when a trusted user fact names the option', () => {
    const named = seedWith([{ ...EXTRACTED_PLATFORM, source: 'user' }]);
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
    expect(recommended(agent)).toEqual([]);
    expect(buildPath(agent).simple?.why).toBe(reason);
    expect(recommended(write(agent, { set: { title: 'Again' } }))).toEqual([]);
  });
});
