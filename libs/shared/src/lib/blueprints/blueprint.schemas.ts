/**
 * Zod schema for a blueprint. It is the one place that fixes the field
 * mapping from authored content to the project state: a part colour is a
 * state palette slot and an entity owner is `ownerPartId`, a part id. Every
 * cross reference must resolve. Exported through
 * `@ptah-extension/shared/schemas` only: the main barrel stays zod-free.
 */

import { z } from 'zod';

import {
  ProjectDecisionOptionSchema,
  ProjectLearnMoreSchema,
  ProjectSimpleTextSchema,
  ProjectTermSchema,
} from '../types/project-state.schemas';
import {
  PROJECT_BUILD_PATHS,
  PROJECT_STATE_LIMITS,
} from '../types/project-state.types';
import { BLUEPRINT_SCHEMA_VERSION } from './blueprint.types';

const { maxId, maxText, maxItems } = PROJECT_STATE_LIMITS;

const IdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'ids use letters, digits, - and _')
  .max(maxId);
const LabelSchema = z.string().min(1).max(maxText);
const TextSchema = z.string().max(maxText);
const IdListSchema = z.array(IdSchema).max(maxItems);

/** The palette slots the state defines; `outside` marks a part you do not build. */
export const BLUEPRINT_PART_COLORS = [
  'c1',
  'c2',
  'c3',
  'c4',
  'c5',
  'c6',
  'c7',
  'c8',
  'outside',
] as const;

const PathNoteSchema = z.strictObject({
  how: z.enum(['covered', 'partly', 'custom', 'gap']),
  note: LabelSchema,
});

/** All three build paths are required: a part never has an unexplained path. */
const RequiredPathMapSchema = z.strictObject({
  supabase: PathNoteSchema,
  convex: PathNoteSchema,
  custom: PathNoteSchema,
});

const BlueprintPartSchema = z.strictObject({
  id: IdSchema,
  name: LabelSchema,
  class: z.enum(['build', 'adopt', 'outside']),
  vendorClass: TextSchema.optional(),
  role: LabelSchema,
  talksTo: IdListSchema,
  removable: z.boolean(),
  color: z.enum(BLUEPRINT_PART_COLORS),
  glyph: z.string().min(1).max(4),
  grid: z.strictObject({
    col: z.number().int().min(1).max(24),
    row: z.number().int().min(1).max(24),
  }),
  simple: ProjectSimpleTextSchema,
  pathMap: RequiredPathMapSchema,
});

const BlueprintGroupSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  description: LabelSchema,
  journeys: z
    .array(
      z.strictObject({
        id: IdSchema,
        title: LabelSchema,
        steps: z.array(LabelSchema).min(1).max(24),
      }),
    )
    .max(12),
});

const BlueprintEntitySchema = z.strictObject({
  id: IdSchema,
  name: LabelSchema,
  ownerPartId: IdSchema,
  note: LabelSchema,
  relatesTo: IdListSchema.optional(),
});

const BlueprintDecisionSchema = z.strictObject({
  id: IdSchema,
  title: LabelSchema,
  explain: LabelSchema,
  simple: ProjectSimpleTextSchema,
  expensive: z.boolean(),
  expensiveAfter: LabelSchema.optional(),
  affects: IdListSchema,
  options: z.array(ProjectDecisionOptionSchema).min(2).max(4),
  learn: ProjectLearnMoreSchema.optional(),
  kind: z.literal('build-path').optional(),
  blocksStage: z.boolean().optional(),
});

const BlueprintRiskSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  kind: z.enum(['time', 'money']),
  level: z.enum(['low', 'medium', 'high']),
  why: LabelSchema,
  decisionId: IdSchema.optional(),
});

const BlueprintCrossCuttingSchema = z.strictObject({
  id: IdSchema,
  concern: LabelSchema,
  approach: LabelSchema,
  decisionId: IdSchema.optional(),
});

const BlueprintGapSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  kind: z.enum(['text', 'list', 'features']),
  why: LabelSchema,
  prefill: z.array(LabelSchema).max(12).optional(),
});

const BlueprintFeatureSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  summary: LabelSchema,
  kind: z.enum(['core', 'optional']),
  partIds: IdListSchema,
  roadmapItemIds: IdListSchema,
  weeksAdded: z.number().int().min(1).max(520).optional(),
});

const BlueprintScopeSchema = z.strictObject({
  v1: z.array(LabelSchema).max(maxItems),
  v1Note: LabelSchema,
  notYet: z
    .array(
      z.strictObject({
        item: LabelSchema,
        reason: LabelSchema,
        unblocks: LabelSchema,
      }),
    )
    .max(maxItems),
});

/** A whole week of the plan, 1 to 52. */
const PlanWeekSchema = z.number().int().min(1).max(52);

const BlueprintRoadmapItemSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  weeks: LabelSchema,
  items: z.array(LabelSchema).max(maxItems),
  dependsOnDecisions: IdListSchema,
  dependsOnParts: IdListSchema,
  followsOptional: z.boolean().optional(),
  paths: z
    .array(z.enum(PROJECT_BUILD_PATHS))
    .min(1)
    .max(PROJECT_BUILD_PATHS.length)
    .optional(),
  startWeek: PlanWeekSchema,
  endWeek: PlanWeekSchema,
});

/** "Weeks 3 to 5" or "Week 3": the numbers the text states; other texts state none. */
function statedWeeks(text: string): [number, number] | null {
  const match = /^Weeks? (\d+)(?: to (\d+))?$/.exec(text.trim());
  if (match === null) return null;
  const start = Number(match[1]);
  return [start, match[2] === undefined ? start : Number(match[2])];
}

/** Issue at `path` when one of `ids` is not in `known`. */
function checkRefs(
  ctx: z.RefinementCtx,
  ids: readonly string[],
  known: ReadonlySet<string>,
  path: (string | number)[],
  noun: string,
): void {
  ids.forEach((id, index) => {
    if (!known.has(id)) {
      ctx.addIssue({
        code: 'custom',
        path: [...path, index],
        message: `no ${noun} with id "${id}"`,
      });
    }
  });
}

function checkUnique(
  ctx: z.RefinementCtx,
  key: string,
  items: readonly { id: string }[],
): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    if (seen.has(item.id)) {
      ctx.addIssue({
        code: 'custom',
        path: [key, index, 'id'],
        message: `duplicate id "${item.id}"`,
      });
    }
    seen.add(item.id);
  });
}

/**
 * Exactly one decision is the build path. Its options are the three build
 * paths, it is costly, and it is the only decision whose options carry product
 * examples.
 */
function checkBuildPathDecision(
  ctx: z.RefinementCtx,
  decisions: readonly z.infer<typeof BlueprintDecisionSchema>[],
): void {
  const buildPaths = decisions.filter((item) => item.kind === 'build-path');
  if (buildPaths.length !== 1) {
    ctx.addIssue({
      code: 'custom',
      path: ['decisions'],
      message: 'a blueprint has exactly one decision of kind "build-path"',
    });
  }
  decisions.forEach((decision, index) => {
    const isBuildPath = decision.kind === 'build-path';
    if (isBuildPath && !decision.expensive) {
      ctx.addIssue({
        code: 'custom',
        path: ['decisions', index, 'expensive'],
        message: 'the build-path decision is costly',
      });
    }
    decision.options.forEach((option, optionIndex) => {
      const base = ['decisions', index, 'options', optionIndex];
      if (
        isBuildPath &&
        !(PROJECT_BUILD_PATHS as readonly string[]).includes(option.id)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: [...base, 'id'],
          message: `a build-path option id is one of ${PROJECT_BUILD_PATHS.join(', ')}`,
        });
      }
      if (!isBuildPath && option.examples !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: [...base, 'examples'],
          message: 'examples belong to the build-path decision only',
        });
      }
    });
  });
}

const NeedLevelSchema = z.enum(['high', 'medium', 'low']);

const BuildPathNeedsSchema = z.strictObject({
  relationalData: NeedLevelSchema,
  liveScreens: NeedLevelSchema,
  specialRules: NeedLevelSchema,
});

export const BlueprintSchema = z
  .strictObject({
    schemaVersion: z.literal(BLUEPRINT_SCHEMA_VERSION),
    id: IdSchema,
    version: z.string().min(1).max(32),
    provenance: z.strictObject({
      status: z.enum(['draft', 'reviewed']),
      maintainer: LabelSchema,
      reviewedOn: z.iso.date(),
      sourceLabel: LabelSchema,
      note: LabelSchema,
      estimateNote: LabelSchema,
    }),
    title: LabelSchema,
    shortName: LabelSchema,
    summary: LabelSchema,
    matchHints: z.array(LabelSchema).max(40),
    forWhom: z.array(LabelSchema).min(1).max(12),
    notFor: z
      .array(z.strictObject({ when: LabelSchema, instead: LabelSchema }))
      .max(12),
    groups: z.array(BlueprintGroupSchema).min(1).max(12),
    parts: z.array(BlueprintPartSchema).min(1).max(maxItems),
    entities: z.array(BlueprintEntitySchema).max(maxItems),
    decisions: z.array(BlueprintDecisionSchema).max(maxItems),
    crossCutting: z.array(BlueprintCrossCuttingSchema).max(maxItems),
    gaps: z.array(BlueprintGapSchema).max(maxItems),
    needs: BuildPathNeedsSchema,
    features: z.array(BlueprintFeatureSchema).max(maxItems),
    scope: BlueprintScopeSchema,
    roadmap: z.array(BlueprintRoadmapItemSchema).max(maxItems),
    risks: z.array(BlueprintRiskSchema).min(2).max(4).optional(),
    terms: z.array(ProjectTermSchema).max(maxItems),
  })
  .superRefine((blueprint, ctx) => {
    checkUnique(ctx, 'groups', blueprint.groups);
    checkUnique(ctx, 'parts', blueprint.parts);
    checkUnique(ctx, 'entities', blueprint.entities);
    checkUnique(ctx, 'decisions', blueprint.decisions);
    checkUnique(ctx, 'crossCutting', blueprint.crossCutting);
    checkUnique(ctx, 'gaps', blueprint.gaps);
    checkUnique(ctx, 'features', blueprint.features);
    checkUnique(ctx, 'roadmap', blueprint.roadmap);
    checkUnique(ctx, 'terms', blueprint.terms);
    checkUnique(ctx, 'risks', blueprint.risks ?? []);

    const partIds = new Set(blueprint.parts.map((part) => part.id));
    const decisionIds = new Set(blueprint.decisions.map((item) => item.id));
    const roadmapIds = new Set(blueprint.roadmap.map((item) => item.id));
    const entityIds = new Set(blueprint.entities.map((item) => item.id));

    blueprint.parts.forEach((part, index) => {
      checkRefs(
        ctx,
        part.talksTo,
        partIds,
        ['parts', index, 'talksTo'],
        'part',
      );
      if ((part.class === 'outside') !== (part.color === 'outside')) {
        ctx.addIssue({
          code: 'custom',
          path: ['parts', index, 'color'],
          message: 'the colour "outside" belongs to parts of class "outside"',
        });
      }
    });
    blueprint.entities.forEach((entity, index) => {
      checkRefs(
        ctx,
        [entity.ownerPartId],
        partIds,
        ['entities', index, 'ownerPartId'],
        'part',
      );
      checkRefs(
        ctx,
        entity.relatesTo ?? [],
        entityIds,
        ['entities', index, 'relatesTo'],
        'entity',
      );
    });
    blueprint.decisions.forEach((decision, index) => {
      checkRefs(
        ctx,
        decision.affects,
        partIds,
        ['decisions', index, 'affects'],
        'part',
      );
      const optionIds = new Set<string>();
      decision.options.forEach((option, optionIndex) => {
        if (optionIds.has(option.id)) {
          ctx.addIssue({
            code: 'custom',
            path: ['decisions', index, 'options', optionIndex, 'id'],
            message: `duplicate option id "${option.id}"`,
          });
        }
        optionIds.add(option.id);
      });
    });
    checkBuildPathDecision(ctx, blueprint.decisions);
    blueprint.risks?.forEach((risk, index) => {
      if (risk.decisionId !== undefined) {
        checkRefs(
          ctx,
          [risk.decisionId],
          decisionIds,
          ['risks', index, 'decisionId'],
          'decision',
        );
      }
    });
    blueprint.crossCutting.forEach((item, index) => {
      if (item.decisionId !== undefined) {
        checkRefs(
          ctx,
          [item.decisionId],
          decisionIds,
          ['crossCutting', index, 'decisionId'],
          'decision',
        );
      }
    });
    blueprint.features.forEach((feature, index) => {
      checkRefs(
        ctx,
        feature.partIds,
        partIds,
        ['features', index, 'partIds'],
        'part',
      );
      checkRefs(
        ctx,
        feature.roadmapItemIds,
        roadmapIds,
        ['features', index, 'roadmapItemIds'],
        'roadmap item',
      );
    });
    blueprint.roadmap.forEach((item, index) => {
      if (item.endWeek < item.startWeek) {
        ctx.addIssue({
          code: 'custom',
          path: ['roadmap', index, 'endWeek'],
          message: 'endWeek must not be before startWeek',
        });
      }
      const stated = statedWeeks(item.weeks);
      if (
        stated !== null &&
        (stated[0] !== item.startWeek || stated[1] !== item.endWeek)
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['roadmap', index, 'startWeek'],
          message: `startWeek and endWeek must match the text "${item.weeks}"`,
        });
      }
      checkRefs(
        ctx,
        item.dependsOnDecisions,
        decisionIds,
        ['roadmap', index, 'dependsOnDecisions'],
        'decision',
      );
      checkRefs(
        ctx,
        item.dependsOnParts,
        partIds,
        ['roadmap', index, 'dependsOnParts'],
        'part',
      );
    });
    if (
      blueprint.gaps.filter((gap) => gap.kind === 'features').length > 1 ||
      blueprint.gaps.some((gap) => gap.id === 'name') === false
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['gaps'],
        message:
          'a blueprint has a "name" gap and at most one gap of kind "features"',
      });
    }
  });
