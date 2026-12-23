/**
 * The first `ProjectState` of a project that starts from a blueprint. Pure:
 * the caller passes `now` and `newId`, and no agent turn is needed. A
 * blueprint is a proposal, never consent: every decision is written `open`
 * (so every costly one waits for the user), nothing is answered on the user's
 * behalf, and every value the blueprint supplies has `source: 'blueprint'`.
 * Exported through `@ptah-extension/shared/schemas` only.
 */

import {
  ProjectStateSchema,
  toProjectStateIssues,
} from '../types/project-state.schemas';
import { PROJECT_STATE_SEED_STAGE } from '../types/project-state.seed';
import {
  PROJECT_STATE_LIMITS,
  PROJECT_STATE_SCHEMA_VERSION,
} from '../types/project-state.types';
import type {
  ProjectFact,
  ProjectFeature,
  ProjectGroup,
  ProjectJourney,
  ProjectPart,
  ProjectQuestion,
  ProjectState,
  ProjectStateIssue,
} from '../types/project-state.types';
import type { NewProjectUnknownFact } from '../types/rpc/rpc-harness.types';
import type { Blueprint, BlueprintGroup } from './blueprint.types';
import {
  applyNamedPlatform,
  buildPlatformPreferences,
} from './build-path.named';
import { suggestBuildPath } from './build-path.suggestion';
import { applyBuildPathSuggestion } from './data/build-path.decision';

/** What the user gave on the start screen and in the fill-in-the-gaps step. */
export interface BlueprintSeedInput {
  /** The project name: the answer of the blueprint's `name` gap. */
  name: string;
  /** Group labels after the user's edits; absent keeps the blueprint groups. */
  groups?: string[];
  /** Optional feature id to on or off. Absent means off. Core features are always on. */
  featureChoices?: Record<string, boolean>;
  /** Gap id to the answer; a `list` gap may be an array. Unanswered gaps stay open questions. */
  gapAnswers?: Record<string, string | string[]>;
  /** Facts the start screen understood from the text. */
  facts?: ProjectFact[];
  /** Things the text did not say; each becomes a fact with no value. */
  unknown?: NewProjectUnknownFact[];
  /**
   * The launch deadline the user stated, in whole weeks. Absent means no
   * deadline: the seed never defaults one. It is written with `source: 'user'`.
   */
  deadlineWeeks?: number;
}

export type BlueprintSeedResult =
  | { kind: 'ok'; state: ProjectState }
  | { kind: 'invalid'; issues: ProjectStateIssue[] };

/** Gap ids the seed fills from its own inputs; every other gap is a question. */
const NAME_GAP_ID = 'name';
const GROUPS_GAP_ID = 'groups';
/** The gap whose answer is a fact for the build-path suggestion. */
const SCALE_GAP_ID = 'scale';
/** The state schema's own bound for a deadline, in weeks. */
const MAX_DEADLINE_WEEKS = 520;

function clamp(text: string): string {
  const { maxText } = PROJECT_STATE_LIMITS;
  return text.length <= maxText ? text : `${text.slice(0, maxText - 1)}…`;
}

/** Longest slug: the `user-` prefix and a `-NN` suffix still fit the id bound. */
const USER_GROUP_PREFIX = 'user-';
const USER_SLUG_MAX = PROJECT_STATE_LIMITS.maxId - USER_GROUP_PREFIX.length - 3;

function slug(label: string): string {
  const base = label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, USER_SLUG_MAX);
  return base === '' ? 'group' : base;
}

function unknownIds(
  given: Record<string, unknown> | undefined,
  known: ReadonlySet<string>,
  path: string,
): ProjectStateIssue[] {
  return Object.keys(given ?? {})
    .filter((id) => !known.has(id))
    .map((id) => ({ path: `${path}.${id}`, message: `unknown id "${id}"` }));
}

/** Blueprint groups, or the user's labels: a kept group stays the blueprint's. */
function buildGroups(
  blueprint: Blueprint,
  labels: string[] | undefined,
): { groups: ProjectGroup[]; kept: BlueprintGroup[] } {
  const fromBlueprint = (group: BlueprintGroup): ProjectGroup => ({
    id: group.id,
    label: group.label,
    description: group.description,
    source: 'blueprint',
  });
  if (labels === undefined) {
    return {
      groups: blueprint.groups.map(fromBlueprint),
      kept: [...blueprint.groups],
    };
  }
  const groups: ProjectGroup[] = [];
  const kept: BlueprintGroup[] = [];
  const used = new Set<string>();
  for (const raw of labels) {
    const label = clamp(raw.trim());
    if (label === '') continue;
    const match = blueprint.groups.find(
      (group) =>
        group.label.toLowerCase() === label.toLowerCase() &&
        !used.has(group.id),
    );
    if (match !== undefined) {
      used.add(match.id);
      kept.push(match);
      groups.push(fromBlueprint(match));
      continue;
    }
    let id = `${USER_GROUP_PREFIX}${slug(label)}`;
    for (let n = 2; used.has(id); n += 1) {
      id = `${USER_GROUP_PREFIX}${slug(label)}-${n}`;
    }
    used.add(id);
    groups.push({ id, label, source: 'user' });
  }
  return { groups, kept };
}

function buildJourneys(kept: BlueprintGroup[]): ProjectJourney[] {
  return kept.flatMap((group) =>
    group.journeys.map((journey) => ({
      id: `${group.id}-${journey.id}`,
      label: `${group.label}: ${journey.title}`,
      steps: journey.steps.map((label) => ({ label })),
    })),
  );
}

function answerText(answer: string | string[] | undefined): string | null {
  if (answer === undefined) return null;
  const text = (
    Array.isArray(answer)
      ? answer.map((item) => item.trim()).filter((item) => item !== '')
      : [answer.trim()]
  )
    .filter((item) => item !== '')
    .join(', ');
  return text === '' ? null : clamp(text);
}

function buildQuestions(
  blueprint: Blueprint,
  answers: Record<string, string | string[]>,
): ProjectQuestion[] {
  return blueprint.gaps
    .filter(
      (gap) =>
        gap.kind !== 'features' &&
        gap.id !== NAME_GAP_ID &&
        gap.id !== GROUPS_GAP_ID,
    )
    .map((gap) => {
      const answer = answerText(answers[gap.id]);
      return {
        id: gap.id,
        label: gap.label,
        why: gap.why,
        answer,
        source: answer === null ? 'blueprint' : 'user',
      };
    });
}

/**
 * Build the first `ProjectState` from a blueprint and the user's inputs.
 * A new `stateId` is minted on every call. `gate.briefConfirmed` is true: the
 * user pressed the start button after the gaps step.
 */
export function buildBlueprintSeedState(
  blueprint: Blueprint,
  input: BlueprintSeedInput,
  now: string,
  newId: () => string,
): BlueprintSeedResult {
  const choices = input.featureChoices ?? {};
  const answers = input.gapAnswers ?? {};
  const name = clamp(input.name.trim());
  const issues: ProjectStateIssue[] = [
    ...(name === ''
      ? [{ path: 'name', message: 'a project name is required' }]
      : []),
    ...(input.deadlineWeeks === undefined ||
    (Number.isInteger(input.deadlineWeeks) &&
      input.deadlineWeeks >= 1 &&
      input.deadlineWeeks <= MAX_DEADLINE_WEEKS)
      ? []
      : [
          {
            path: 'deadlineWeeks',
            message: `deadlineWeeks is a whole number of weeks from 1 to ${MAX_DEADLINE_WEEKS}`,
          },
        ]),
    ...unknownIds(
      choices,
      new Set(blueprint.features.map((feature) => feature.id)),
      'featureChoices',
    ),
    ...unknownIds(
      answers,
      new Set(blueprint.gaps.map((gap) => gap.id)),
      'gapAnswers',
    ),
  ];
  if (issues.length > 0) return { kind: 'invalid', issues };

  // Core features are always in; an optional one is in only when the user chose it.
  const isIncluded = (kind: 'core' | 'optional', id: string): boolean =>
    kind === 'core' || choices[id] === true;
  const features: ProjectFeature[] = blueprint.features.map((feature) => ({
    id: feature.id,
    label: feature.label,
    description: feature.summary,
    partIds: [...feature.partIds],
    roadmapItemIds: [...feature.roadmapItemIds],
    included: isIncluded(feature.kind, feature.id),
    recommended: feature.kind === 'core',
    source: feature.id in choices ? 'user' : 'blueprint',
  }));
  const hiddenPartIds = new Set(
    blueprint.features
      .filter((feature) => !isIncluded(feature.kind, feature.id))
      .flatMap((feature) => feature.partIds),
  );

  const parts: ProjectPart[] = blueprint.parts.map((part) => ({
    id: part.id,
    name: part.name,
    class: part.class,
    ...(part.vendorClass === undefined
      ? {}
      : { vendorClass: part.vendorClass }),
    role: part.role,
    talksTo: [...part.talksTo],
    removable: part.removable,
    included: !hiddenPartIds.has(part.id),
    color: part.color,
    glyph: part.glyph,
    grid: { ...part.grid },
    source: 'blueprint',
    simple: { ...part.simple },
    pathMap: structuredClone(part.pathMap),
  }));

  const stated = input.facts ?? [];
  const seen = new Set(stated.map((fact) => fact.id));
  const facts: ProjectFact[] = [...stated];
  if (!seen.has(NAME_GAP_ID)) {
    seen.add(NAME_GAP_ID);
    facts.push({
      id: NAME_GAP_ID,
      label: 'Project name',
      value: name,
      source: 'user',
    });
  }
  for (const item of input.unknown ?? []) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    facts.push({
      id: item.id,
      label: item.label,
      value: null,
      source: 'unknown',
      ...(item.why === undefined ? {} : { why: item.why }),
    });
  }

  // The build path is suggested from the facts, never fixed by the blueprint.
  // The user's answer to the scale gap counts as a fact when the text had none.
  const scaleAnswer = answerText(answers[SCALE_GAP_ID]);
  const scaleGap = blueprint.gaps.find((gap) => gap.id === SCALE_GAP_ID);
  const scaleKnown = facts.some(
    (fact) =>
      fact.id === SCALE_GAP_ID &&
      fact.source !== 'unknown' &&
      (fact.value ?? '').trim() !== '',
  );
  // A platform the user named is theirs to choose: nothing else is suggested.
  const { named: namedPlatforms, refused } = buildPlatformPreferences(facts);
  const buildPathSuggestion = suggestBuildPath({
    facts:
      scaleAnswer === null || scaleGap === undefined || scaleKnown
        ? facts
        : [
            ...facts,
            {
              id: SCALE_GAP_ID,
              label: scaleGap.label,
              value: scaleAnswer,
              source: 'user',
            },
          ],
    needs: blueprint.needs,
    excludedPaths: refused,
  });

  const questionAnswers = { ...answers };
  const weeks = input.deadlineWeeks;
  const deadlineText = `${weeks} ${weeks === 1 ? 'week' : 'weeks'}`;
  if (weeks !== undefined && answerText(answers['deadline']) === null) {
    questionAnswers['deadline'] = deadlineText;
  }

  const { groups, kept } = buildGroups(blueprint, input.groups);
  const candidate: ProjectState = {
    schemaVersion: PROJECT_STATE_SCHEMA_VERSION,
    stateId: newId(),
    revision: 1,
    updatedAt: now,
    title: name,
    stage: { ...PROJECT_STATE_SEED_STAGE },
    status: 'working',
    blueprint: {
      id: blueprint.id,
      version: blueprint.version,
      status: blueprint.provenance.status,
      estimateNote: blueprint.provenance.estimateNote,
    },
    facts,
    groups,
    parts,
    // Every decision starts open: the blueprint recommends, the user decides.
    decisions: blueprint.decisions
      .map((decision) => {
        if (decision.kind !== 'build-path') return decision;
        if (namedPlatforms.length === 0) {
          return applyBuildPathSuggestion(decision, buildPathSuggestion);
        }
        const named = applyNamedPlatform(
          decision.options,
          decision.simple.why,
          namedPlatforms,
        );
        return {
          ...decision,
          options: named.options,
          simple: { ...decision.simple, why: named.why },
        };
      })
      .map((decision) => ({
        id: decision.id,
        title: decision.title,
        explain: decision.explain,
        expensive: decision.expensive,
        ...(decision.expensiveAfter === undefined
          ? {}
          : { expensiveAfter: decision.expensiveAfter }),
        affects: [...decision.affects],
        options: structuredClone(decision.options),
        status: 'open',
        source: 'blueprint',
        simple: { ...decision.simple },
        ...(decision.kind === undefined ? {} : { kind: decision.kind }),
        ...(decision.blocksStage === undefined
          ? {}
          : { blocksStage: decision.blocksStage }),
        ...(decision.learn === undefined
          ? {}
          : { learn: structuredClone(decision.learn) }),
      })),
    questions: buildQuestions(blueprint, questionAnswers),
    roadmap: blueprint.roadmap.map((item) => ({
      id: item.id,
      label: item.label,
      weeks: item.weeks,
      items: [...item.items],
      dependsOnDecisions: [...item.dependsOnDecisions],
      dependsOnParts: [...item.dependsOnParts],
      ...(item.paths === undefined ? {} : { paths: [...item.paths] }),
      startWeek: item.startWeek,
      endWeek: item.endWeek,
    })),
    ...(blueprint.risks === undefined
      ? {}
      : {
          risks: blueprint.risks.map((risk) => ({
            ...risk,
            source: 'blueprint' as const,
          })),
        }),
    ...(input.deadlineWeeks === undefined
      ? {}
      : {
          deadline: {
            label: `Launch in about ${deadlineText}`,
            weeks: input.deadlineWeeks,
            source: 'user' as const,
          },
        }),
    gate: { briefConfirmed: true, created: false },
    ...(blueprint.terms.length === 0
      ? {}
      : { terms: blueprint.terms.map((term) => ({ ...term })) }),
    journeys: buildJourneys(kept),
    entities: blueprint.entities.map((entity) => ({
      id: entity.id,
      name: entity.name,
      ownerPartId: entity.ownerPartId,
      relatesTo: [...(entity.relatesTo ?? [])],
      note: entity.note,
    })),
    features,
    crossCutting: blueprint.crossCutting.map((item) => ({ ...item })),
    scope: structuredClone(blueprint.scope),
  };
  const checked = ProjectStateSchema.safeParse(candidate);
  return checked.success
    ? { kind: 'ok', state: checked.data }
    : { kind: 'invalid', issues: toProjectStateIssues(checked.error) };
}
