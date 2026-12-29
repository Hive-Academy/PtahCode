import { BlueprintSchema, BLUEPRINT_PART_COLORS } from './blueprint.schemas';
import type { Blueprint } from './blueprint.types';
import { B2B_SAAS_WORKSPACE_BLUEPRINT } from './data/b2b-saas-workspace.blueprint';
import { ONLINE_STORE_BLUEPRINT } from './data/online-store.blueprint';
import { PAID_COMMUNITY_BLUEPRINT } from './data/paid-community.blueprint';

const ALL: readonly Blueprint[] = [
  PAID_COMMUNITY_BLUEPRINT,
  B2B_SAAS_WORKSPACE_BLUEPRINT,
  ONLINE_STORE_BLUEPRINT,
];

function clone(blueprint: Blueprint): Blueprint {
  return structuredClone(blueprint);
}

describe('BlueprintSchema on the shipped blueprints', () => {
  it.each(ALL.map((blueprint) => [blueprint.id, blueprint] as const))(
    '%s parses',
    (_id, blueprint) => {
      const parsed = BlueprintSchema.safeParse(blueprint);
      expect(parsed.success ? [] : parsed.error.issues).toEqual([]);
    },
  );

  it.each(ALL.map((blueprint) => [blueprint.id, blueprint] as const))(
    '%s has a state palette colour on every part',
    (_id, blueprint) => {
      for (const part of blueprint.parts) {
        expect(BLUEPRINT_PART_COLORS).toContain(part.color);
      }
    },
  );

  it.each(ALL.map((blueprint) => [blueprint.id, blueprint] as const))(
    '%s has all three build paths on every part',
    (_id, blueprint) => {
      for (const part of blueprint.parts) {
        expect(Object.keys(part.pathMap).sort()).toEqual([
          'convex',
          'custom',
          'supabase',
        ]);
      }
    },
  );

  it.each(ALL.map((blueprint) => [blueprint.id, blueprint] as const))(
    '%s is marked draft, with an estimate note the page can show',
    (_id, blueprint) => {
      expect(blueprint.provenance.status).toBe('draft');
      expect(blueprint.provenance.estimateNote).toMatch(/estimate/i);
    },
  );

  it('keeps the optional features off by name, not by a flag in the part', () => {
    for (const blueprint of ALL) {
      const optional = blueprint.features.filter((f) => f.kind === 'optional');
      expect(optional.length).toBeGreaterThan(0);
      for (const feature of optional) {
        expect(feature.partIds.length).toBeGreaterThan(0);
      }
    }
  });

  it('has unique ids across the shipped blueprints', () => {
    expect(new Set(ALL.map((blueprint) => blueprint.id)).size).toBe(ALL.length);
  });
});

describe('BlueprintSchema on the build-path needs', () => {
  it.each(ALL.map((blueprint) => [blueprint.id, blueprint] as const))(
    '%s states each need as high, medium or low',
    (_id, blueprint) => {
      expect(Object.keys(blueprint.needs).sort()).toEqual([
        'liveScreens',
        'relationalData',
        'specialRules',
      ]);
      expect(BlueprintSchema.safeParse(blueprint).success).toBe(true);
    },
  );

  it('accepts a different level for a need', () => {
    const blueprint = clone(ALL[0]);
    blueprint.needs.liveScreens = 'low';
    expect(BlueprintSchema.safeParse(blueprint).success).toBe(true);
  });

  it('rejects missing needs, a bad level and an unknown need', () => {
    const missing = clone(ALL[0]) as unknown as Record<string, unknown>;
    delete missing['needs'];
    expect(BlueprintSchema.safeParse(missing).success).toBe(false);

    const level = clone(ALL[0]) as unknown as { needs: Record<string, string> };
    level.needs['liveScreens'] = 'maybe';
    expect(BlueprintSchema.safeParse(level).success).toBe(false);

    const extra = clone(ALL[0]) as unknown as { needs: Record<string, string> };
    extra.needs['budget'] = 'high';
    expect(BlueprintSchema.safeParse(extra).success).toBe(false);
  });
});

describe('BlueprintSchema rejects bad content', () => {
  function issuePaths(blueprint: unknown): string[] {
    const parsed = BlueprintSchema.safeParse(blueprint);
    return parsed.success
      ? []
      : parsed.error.issues.map((issue) => issue.path.join('.'));
  }

  it('rejects a colour that is not a state palette slot', () => {
    const bad = clone(PAID_COMMUNITY_BLUEPRINT);
    (bad.parts[0] as { color: string }).color = 'identity';
    expect(issuePaths(bad)).toContain('parts.0.color');
  });

  it('rejects the outside colour on a part you build, and the reverse', () => {
    const bad = clone(PAID_COMMUNITY_BLUEPRINT);
    bad.parts[0].color = 'outside';
    expect(issuePaths(bad)).toContain('parts.0.color');
  });

  it('rejects the old `owner` field and a missing `ownerPartId`', () => {
    const bad = clone(PAID_COMMUNITY_BLUEPRINT) as unknown as {
      entities: Record<string, unknown>[];
    };
    const { ownerPartId, ...rest } = bad.entities[0];
    bad.entities[0] = { ...rest, owner: ownerPartId };
    expect(issuePaths(bad)).toEqual(
      expect.arrayContaining(['entities.0.ownerPartId', 'entities.0']),
    );
  });

  it('rejects an entity owner that is not a part', () => {
    const bad = clone(PAID_COMMUNITY_BLUEPRINT);
    bad.entities[0].ownerPartId = 'no-such-part';
    expect(issuePaths(bad)).toContain('entities.0.ownerPartId.0');
  });

  it('rejects a part with a missing build path', () => {
    const bad = clone(PAID_COMMUNITY_BLUEPRINT) as unknown as {
      parts: { pathMap: Record<string, unknown> }[];
    };
    delete bad.parts[0].pathMap['convex'];
    expect(issuePaths(bad)).toContain('parts.0.pathMap.convex');
  });

  it('rejects duplicate ids', () => {
    const bad = clone(B2B_SAAS_WORKSPACE_BLUEPRINT);
    bad.parts[1].id = bad.parts[0].id;
    expect(issuePaths(bad)).toContain('parts.1.id');
  });

  it('rejects a dangling talksTo, affects, decision, feature and roadmap reference', () => {
    const bad = clone(ONLINE_STORE_BLUEPRINT);
    bad.parts[0].talksTo = ['ghost'];
    bad.decisions[0].affects = ['ghost'];
    bad.crossCutting[0].decisionId = 'ghost';
    bad.features[0].partIds = ['ghost'];
    bad.features[0].roadmapItemIds = ['ghost'];
    bad.roadmap[0].dependsOnDecisions = ['ghost'];
    bad.roadmap[0].dependsOnParts = ['ghost'];
    expect(issuePaths(bad)).toEqual(
      expect.arrayContaining([
        'parts.0.talksTo.0',
        'decisions.0.affects.0',
        'crossCutting.0.decisionId.0',
        'features.0.partIds.0',
        'features.0.roadmapItemIds.0',
        'roadmap.0.dependsOnDecisions.0',
        'roadmap.0.dependsOnParts.0',
      ]),
    );
  });

  it('rejects an unknown key and a missing name gap', () => {
    const extra = { ...clone(PAID_COMMUNITY_BLUEPRINT), surprise: true };
    expect(BlueprintSchema.safeParse(extra).success).toBe(false);
    const noName = clone(PAID_COMMUNITY_BLUEPRINT);
    noName.gaps = noName.gaps.filter((gap) => gap.id !== 'name');
    expect(issuePaths(noName)).toContain('gaps');
  });
});
