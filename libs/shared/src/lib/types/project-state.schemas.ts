/**
 * Zod schemas for `.ptah/project-state.json`, the tool patch and the change
 * notification. Exported through `@ptah-extension/shared/schemas` only: the
 * main barrel stays zod-free. Plain types live in `project-state.types.ts`.
 */

import { z } from 'zod';

import {
  PROJECT_BUILD_PATHS,
  PROJECT_STATE_ARRAY_KEYS,
  PROJECT_STATE_LIMITS,
  PROJECT_STATE_OPTIONAL_LIST_KEYS,
  PROJECT_STATE_SCHEMA_VERSION,
} from './project-state.types';
import type {
  ProjectStateIssue,
  ProjectStateReadResult,
} from './project-state.types';

const { maxId, maxText, maxItems } = PROJECT_STATE_LIMITS;

const IdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, 'ids use letters, digits, - and _')
  .max(maxId);
const LabelSchema = z.string().min(1).max(maxText);
const TextSchema = z.string().max(maxText);
const SourceSchema = z.enum(['text', 'blueprint', 'user', 'agent', 'unknown']);
const IdListSchema = z.array(IdSchema).max(maxItems);
const BuildPathSchema = z.enum(PROJECT_BUILD_PATHS);
const WeekSchema = z.number().int().min(1).max(520);
const ScoreSchema = z.number().int().min(1).max(5);
const ShortListSchema = z.array(LabelSchema).max(12);

export const ProjectSimpleTextSchema = z.strictObject({
  what: LabelSchema,
  meaning: LabelSchema,
  why: TextSchema.optional(),
  example: TextSchema.optional(),
});

export const ProjectLearnMoreSchema = z.strictObject({
  explain: LabelSchema,
  compare: ShortListSchema.optional(),
  mistakes: ShortListSchema.optional(),
  ask: LabelSchema,
  sources: z
    .array(
      z.strictObject({
        title: LabelSchema,
        // Rendered as a link: only http and https.
        url: z
          .string()
          .regex(
            /^https?:\/\/\S+$/i,
            'a source url starts with http:// or https://',
          )
          .max(500)
          .optional(),
      }),
    )
    .max(8)
    .optional(),
});

export const ProjectTermSchema = z.strictObject({
  id: IdSchema,
  term: LabelSchema,
  plain: LabelSchema,
});

const PathMapEntrySchema = z.strictObject({
  how: z.enum(['covered', 'partly', 'custom', 'gap']),
  note: TextSchema,
});

export const ProjectPathMapSchema = z.strictObject({
  supabase: PathMapEntrySchema.optional(),
  convex: PathMapEntrySchema.optional(),
  custom: PathMapEntrySchema.optional(),
});

export const ProjectRiskSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  kind: z.enum(['time', 'money', 'other']),
  level: z.enum(['low', 'medium', 'high']),
  why: LabelSchema,
  decisionId: IdSchema.optional(),
  source: SourceSchema.optional(),
});

export const ProjectDeadlineSchema = z.strictObject({
  label: LabelSchema,
  weeks: WeekSchema,
  source: SourceSchema,
});

export const ProjectFeatureSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  description: TextSchema,
  partIds: IdListSchema,
  roadmapItemIds: IdListSchema,
  included: z.boolean(),
  recommended: z.boolean(),
  source: SourceSchema,
});

export const ProjectJourneySchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  steps: z
    .array(z.strictObject({ label: LabelSchema, partId: IdSchema.optional() }))
    .min(1)
    .max(24),
});

export const ProjectEntitySchema = z.strictObject({
  id: IdSchema,
  name: LabelSchema,
  ownerPartId: IdSchema,
  relatesTo: IdListSchema,
  note: TextSchema.optional(),
});

export const ProjectFactSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  value: TextSchema.nullable(),
  source: SourceSchema,
  editedFrom: TextSchema.optional(),
  quote: TextSchema.optional(),
  why: TextSchema.optional(),
  simple: ProjectSimpleTextSchema.optional(),
});

export const ProjectGroupSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  description: TextSchema.optional(),
  source: SourceSchema,
});

export const ProjectPartSchema = z.strictObject({
  id: IdSchema,
  name: LabelSchema,
  class: z.enum(['build', 'adopt', 'outside']),
  vendorClass: TextSchema.optional(),
  role: TextSchema,
  talksTo: IdListSchema,
  removable: z.boolean(),
  included: z.boolean(),
  color: z.enum(['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'outside']),
  glyph: z.string().min(1).max(4),
  grid: z
    .strictObject({
      col: z.number().int().min(1).max(24),
      row: z.number().int().min(1).max(24),
    })
    .optional(),
  source: SourceSchema,
  simple: ProjectSimpleTextSchema.optional(),
  learn: ProjectLearnMoreSchema.optional(),
  pathMap: ProjectPathMapSchema.optional(),
});

export const ProjectDecisionOptionSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  recommended: z.boolean().optional(),
  description: TextSchema,
  costNow: TextSchema,
  costLater: TextSchema,
  simple: z
    .strictObject({ label: LabelSchema, meaning: LabelSchema })
    .optional(),
  profile: z
    .strictObject({
      cost: TextSchema.optional(),
      limits: TextSchema.optional(),
      lockIn: TextSchema.optional(),
      leave: TextSchema.optional(),
    })
    .optional(),
  // Allowed only when the decision has `kind: 'build-path'` (state check).
  examples: z
    .array(z.strictObject({ name: LabelSchema, type: LabelSchema }))
    .max(6)
    .optional(),
  scoreNow: ScoreSchema.optional(),
  scoreLater: ScoreSchema.optional(),
});

export const ProjectDecisionSchema = z.strictObject({
  id: IdSchema,
  title: LabelSchema,
  explain: TextSchema.min(1),
  expensive: z.boolean(),
  expensiveAfter: TextSchema.optional(),
  blocksStage: z.boolean().optional(),
  affects: IdListSchema,
  options: z.array(ProjectDecisionOptionSchema).min(2).max(4),
  // `sent` and `answered` are renderer-local overlays and are rejected here.
  status: z.enum(['open', 'deferred', 'decided']),
  answer: IdSchema.optional(),
  source: SourceSchema,
  simple: ProjectSimpleTextSchema.optional(),
  learn: ProjectLearnMoreSchema.optional(),
  kind: z.literal('build-path').optional(),
});

export const ProjectQuestionSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  why: TextSchema.optional(),
  answer: TextSchema.nullable(),
  source: SourceSchema,
  simple: ProjectSimpleTextSchema.optional(),
});

export const ProjectRoadmapItemSchema = z.strictObject({
  id: IdSchema,
  label: LabelSchema,
  weeks: TextSchema,
  items: z.array(TextSchema).max(maxItems),
  dependsOnDecisions: IdListSchema,
  dependsOnParts: IdListSchema,
  paths: z
    .array(BuildPathSchema)
    .min(1)
    .max(PROJECT_BUILD_PATHS.length)
    .optional(),
  startWeek: WeekSchema.optional(),
  endWeek: WeekSchema.optional(),
});

export const ProjectStageSchema = z.strictObject({
  index: z.number().int().min(0).max(99),
  total: z.number().int().min(0).max(99),
  label: TextSchema,
});

export const ProjectBlueprintRefSchema = z.strictObject({
  id: IdSchema,
  version: z.string().min(1).max(32),
  status: z.enum(['draft', 'reviewed']).optional(),
  estimateNote: TextSchema.optional(),
});

export const ProjectCrossCuttingSchema = z.strictObject({
  id: IdSchema,
  concern: LabelSchema,
  approach: LabelSchema,
  decisionId: IdSchema.optional(),
});

export const ProjectScopeSchema = z.strictObject({
  v1: z.array(LabelSchema).max(maxItems),
  v1Note: TextSchema.optional(),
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

export const ProjectStatusSchema = z.enum(['working', 'waiting', 'ready']);

const ProjectGateSchema = z.strictObject({
  briefConfirmed: z.boolean(),
  created: z.boolean(),
});

/** A reference must name an existing item; one issue per dangling id. */
function checkReferences(
  ids: readonly string[],
  known: ReadonlySet<string>,
  basePath: (number | string)[],
  noun: string,
  ctx: z.RefinementCtx,
): void {
  ids.forEach((id, index) => {
    if (!known.has(id)) {
      ctx.addIssue({
        code: 'custom',
        path: [...basePath, index],
        message: `no ${noun} with id "${id}"`,
      });
    }
  });
}

/**
 * A `build-path` decision offers exactly the build paths; `examples` (product
 * names) belong to that decision only, so no other decision can carry an ad.
 */
function checkBuildPathDecision(
  decision: z.infer<typeof ProjectDecisionSchema>,
  index: number,
  ctx: z.RefinementCtx,
): void {
  const isBuildPath = decision.kind === 'build-path';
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
        message:
          'examples are allowed only in a decision with kind "build-path"',
      });
    }
  });
}

export const ProjectStateSchema = z
  .strictObject({
    schemaVersion: z.literal(PROJECT_STATE_SCHEMA_VERSION),
    stateId: z.uuid(),
    revision: z.number().int().min(1),
    updatedAt: z.iso.datetime(),
    title: LabelSchema.optional(),
    summary: TextSchema.optional(),
    stage: ProjectStageSchema,
    status: ProjectStatusSchema,
    blueprint: ProjectBlueprintRefSchema.optional(),
    facts: z.array(ProjectFactSchema).max(maxItems),
    groups: z.array(ProjectGroupSchema).max(maxItems),
    parts: z.array(ProjectPartSchema).max(maxItems),
    decisions: z.array(ProjectDecisionSchema).max(maxItems),
    questions: z.array(ProjectQuestionSchema).max(maxItems),
    roadmap: z.array(ProjectRoadmapItemSchema).max(maxItems),
    gate: ProjectGateSchema,
    terms: z.array(ProjectTermSchema).max(maxItems).optional(),
    risks: z.array(ProjectRiskSchema).max(maxItems).optional(),
    deadline: ProjectDeadlineSchema.optional(),
    journeys: z.array(ProjectJourneySchema).max(maxItems).optional(),
    entities: z.array(ProjectEntitySchema).max(maxItems).optional(),
    features: z.array(ProjectFeatureSchema).max(maxItems).optional(),
    crossCutting: z.array(ProjectCrossCuttingSchema).max(maxItems).optional(),
    scope: ProjectScopeSchema.optional(),
  })
  .superRefine((state, ctx) => {
    for (const key of [
      ...PROJECT_STATE_ARRAY_KEYS,
      ...PROJECT_STATE_OPTIONAL_LIST_KEYS,
    ]) {
      const seen = new Set<string>();
      (state[key] ?? []).forEach((item, index) => {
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
    const partIds = new Set(state.parts.map((part) => part.id));
    const decisionIds = new Set(state.decisions.map((d) => d.id));
    state.parts.forEach((part, index) =>
      checkReferences(
        part.talksTo,
        partIds,
        ['parts', index, 'talksTo'],
        'part',
        ctx,
      ),
    );
    state.decisions.forEach((decision, index) => {
      checkReferences(
        decision.affects,
        partIds,
        ['decisions', index, 'affects'],
        'part',
        ctx,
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
      checkBuildPathDecision(decision, index, ctx);
      if (decision.status === 'decided') {
        if (decision.answer === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['decisions', index, 'answer'],
            message: 'a decided decision needs an answer (an option id)',
          });
        } else if (!optionIds.has(decision.answer)) {
          ctx.addIssue({
            code: 'custom',
            path: ['decisions', index, 'answer'],
            message: `answer "${decision.answer}" is not an option of this decision`,
          });
        }
      } else if (decision.answer !== undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['decisions', index, 'answer'],
          message: 'an answer is only allowed when the decision is decided',
        });
      }
    });
    state.roadmap.forEach((item, index) => {
      checkReferences(
        item.dependsOnDecisions,
        decisionIds,
        ['roadmap', index, 'dependsOnDecisions'],
        'decision',
        ctx,
      );
      checkReferences(
        item.dependsOnParts,
        partIds,
        ['roadmap', index, 'dependsOnParts'],
        'part',
        ctx,
      );
      if (
        item.startWeek !== undefined &&
        item.endWeek !== undefined &&
        item.endWeek < item.startWeek
      ) {
        ctx.addIssue({
          code: 'custom',
          path: ['roadmap', index, 'endWeek'],
          message: 'endWeek must not be before startWeek',
        });
      }
    });
    const entityIds = new Set((state.entities ?? []).map((e) => e.id));
    const concernIds = new Set<string>();
    (state.crossCutting ?? []).forEach((item, index) => {
      if (concernIds.has(item.id)) {
        ctx.addIssue({
          code: 'custom',
          path: ['crossCutting', index, 'id'],
          message: `duplicate id "${item.id}"`,
        });
      }
      concernIds.add(item.id);
      if (item.decisionId !== undefined) {
        checkReferences(
          [item.decisionId],
          decisionIds,
          ['crossCutting', index, 'decisionId'],
          'decision',
          ctx,
        );
      }
    });
    (state.risks ?? []).forEach((risk, index) => {
      if (risk.decisionId !== undefined) {
        checkReferences(
          [risk.decisionId],
          decisionIds,
          ['risks', index, 'decisionId'],
          'decision',
          ctx,
        );
      }
    });
    (state.journeys ?? []).forEach((journey, index) =>
      journey.steps.forEach((step, stepIndex) => {
        if (step.partId !== undefined) {
          checkReferences(
            [step.partId],
            partIds,
            ['journeys', index, 'steps', stepIndex, 'partId'],
            'part',
            ctx,
          );
        }
      }),
    );
    const roadmapIds = new Set(state.roadmap.map((item) => item.id));
    (state.features ?? []).forEach((feature, index) => {
      checkReferences(
        feature.partIds,
        partIds,
        ['features', index, 'partIds'],
        'part',
        ctx,
      );
      checkReferences(
        feature.roadmapItemIds,
        roadmapIds,
        ['features', index, 'roadmapItemIds'],
        'roadmap item',
        ctx,
      );
    });
    (state.entities ?? []).forEach((entity, index) => {
      checkReferences(
        [entity.ownerPartId],
        partIds,
        ['entities', index, 'ownerPartId'],
        'part',
        ctx,
      );
      checkReferences(
        entity.relatesTo,
        entityIds,
        ['entities', index, 'relatesTo'],
        'entity',
        ctx,
      );
    });
    if (state.stage.index > state.stage.total) {
      ctx.addIssue({
        code: 'custom',
        path: ['stage', 'index'],
        message: 'stage.index must not exceed stage.total',
      });
    }
    const size = JSON.stringify(state).length;
    if (size > PROJECT_STATE_LIMITS.maxStateChars) {
      ctx.addIssue({
        code: 'custom',
        path: [],
        message: `state is ${size} characters; the limit is ${PROJECT_STATE_LIMITS.maxStateChars}`,
      });
    }
  });

/** Patch item: only `id` is required; a new id is checked against the full schema. */
const ProjectFactPatchSchema = ProjectFactSchema.partial().required({
  id: true,
});
const ProjectGroupPatchSchema = ProjectGroupSchema.partial().required({
  id: true,
});
const ProjectPartPatchSchema = ProjectPartSchema.partial().required({
  id: true,
});
const ProjectDecisionPatchSchema = ProjectDecisionSchema.partial().required({
  id: true,
});
const ProjectQuestionPatchSchema = ProjectQuestionSchema.partial().required({
  id: true,
});
const ProjectRoadmapItemPatchSchema =
  ProjectRoadmapItemSchema.partial().required({ id: true });

const ProjectTermPatchSchema = ProjectTermSchema.partial().required({
  id: true,
});
const ProjectRiskPatchSchema = ProjectRiskSchema.partial().required({
  id: true,
});
const ProjectJourneyPatchSchema = ProjectJourneySchema.partial().required({
  id: true,
});
const ProjectFeaturePatchSchema = ProjectFeatureSchema.partial().required({
  id: true,
});
const ProjectEntityPatchSchema = ProjectEntitySchema.partial().required({
  id: true,
});

const ProjectStateSetSchema = z.strictObject({
  deadline: ProjectDeadlineSchema.optional(),
  title: LabelSchema.optional(),
  summary: TextSchema.optional(),
  stage: ProjectStageSchema.optional(),
  status: ProjectStatusSchema.optional(),
  // The agent cannot set `blueprint` (only the host seed writes it) or
  // `briefConfirmed`; strict mode rejects both keys.
  gate: z.strictObject({ created: z.boolean() }).optional(),
});

const ProjectStateUpsertSchema = z.strictObject({
  facts: z.array(ProjectFactPatchSchema).max(maxItems).optional(),
  groups: z.array(ProjectGroupPatchSchema).max(maxItems).optional(),
  parts: z.array(ProjectPartPatchSchema).max(maxItems).optional(),
  decisions: z.array(ProjectDecisionPatchSchema).max(maxItems).optional(),
  questions: z.array(ProjectQuestionPatchSchema).max(maxItems).optional(),
  roadmap: z.array(ProjectRoadmapItemPatchSchema).max(maxItems).optional(),
  terms: z.array(ProjectTermPatchSchema).max(maxItems).optional(),
  risks: z.array(ProjectRiskPatchSchema).max(maxItems).optional(),
  journeys: z.array(ProjectJourneyPatchSchema).max(maxItems).optional(),
  entities: z.array(ProjectEntityPatchSchema).max(maxItems).optional(),
  features: z.array(ProjectFeaturePatchSchema).max(maxItems).optional(),
});

const ProjectStateRemoveSchema = z.strictObject({
  facts: IdListSchema.optional(),
  groups: IdListSchema.optional(),
  parts: IdListSchema.optional(),
  decisions: IdListSchema.optional(),
  questions: IdListSchema.optional(),
  roadmap: IdListSchema.optional(),
  terms: IdListSchema.optional(),
  risks: IdListSchema.optional(),
  journeys: IdListSchema.optional(),
  entities: IdListSchema.optional(),
  features: IdListSchema.optional(),
});

/** Arguments of `ptah_project_state_update`. `stateId`, `revision`, `updatedAt` are host-owned. */
export const ProjectStateUpdateSchema = z
  .strictObject({
    baseRevision: z.number().int().min(0).optional(),
    read: z
      .enum([
        'digest',
        'full',
        ...PROJECT_STATE_ARRAY_KEYS,
        ...PROJECT_STATE_OPTIONAL_LIST_KEYS,
      ])
      .optional(),
    set: ProjectStateSetSchema.optional(),
    upsert: ProjectStateUpsertSchema.optional(),
    remove: ProjectStateRemoveSchema.optional(),
  })
  .superRefine((update, ctx) => {
    if (
      update.read !== undefined &&
      (update.set !== undefined ||
        update.upsert !== undefined ||
        update.remove !== undefined)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['read'],
        message: 'read cannot be combined with set, upsert or remove',
      });
    }
  });

export type ProjectStateUpdate = z.infer<typeof ProjectStateUpdateSchema>;
export type ProjectStateUpsert = NonNullable<ProjectStateUpdate['upsert']>;

export const ProjectStateIssueSchema = z.strictObject({
  path: z.string().max(200),
  message: z.string().max(400),
});

export const ProjectStateOutcomeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('ok'), state: ProjectStateSchema }),
  z.strictObject({
    kind: z.literal('rejected'),
    issues: z
      .array(ProjectStateIssueSchema)
      .max(PROJECT_STATE_LIMITS.maxIssues),
    at: z.iso.datetime(),
  }),
]);

export const ProjectStateChangedNotificationSchema = z.strictObject({
  rootKey: z.string().min(1).max(1_000),
  tabId: z.string().min(1).max(200).optional(),
  outcome: ProjectStateOutcomeSchema,
});

function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((text, segment) => {
    if (typeof segment === 'number') return `${text}[${segment}]`;
    const name = String(segment);
    return text === '' ? name : `${text}.${name}`;
  }, '');
}

/** Zod issues as `path: message` pairs, capped at `maxIssues`. */
export function toProjectStateIssues(error: z.ZodError): ProjectStateIssue[] {
  return error.issues.slice(0, PROJECT_STATE_LIMITS.maxIssues).map((issue) => ({
    path: formatPath(issue.path),
    message: issue.message,
  }));
}

/** One `path: message` line per issue; never includes file content. */
export function formatProjectStateIssues(
  issues: readonly ProjectStateIssue[],
): string {
  return issues
    .map((issue) =>
      issue.path === '' ? issue.message : `${issue.path}: ${issue.message}`,
    )
    .join('\n');
}

export const PROJECT_STATE_NEWER_VERSION_MESSAGE =
  'This file is from a newer Ptah. Update Ptah to open it.';

/** Check parsed file JSON. A `schemaVersion` above 1 is reported as newer, not as corrupt. */
export function parseProjectStateFile(raw: unknown): ProjectStateReadResult {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return {
      kind: 'invalid',
      issues: [{ path: '', message: 'the file must hold a JSON object' }],
    };
  }
  const version = (raw as Record<string, unknown>)['schemaVersion'];
  if (typeof version === 'number' && version > PROJECT_STATE_SCHEMA_VERSION) {
    return {
      kind: 'invalid',
      issues: [
        { path: 'schemaVersion', message: PROJECT_STATE_NEWER_VERSION_MESSAGE },
      ],
      newerVersion: true,
    };
  }
  const parsed = ProjectStateSchema.safeParse(raw);
  return parsed.success
    ? { kind: 'ok', state: parsed.data }
    : { kind: 'invalid', issues: toProjectStateIssues(parsed.error) };
}
