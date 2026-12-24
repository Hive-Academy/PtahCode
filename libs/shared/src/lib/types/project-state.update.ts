/**
 * Pure merge of a `ptah_project_state_update` patch into the project state,
 * plus the digest and reply builders. No IO, no clock, no randomness: the
 * caller passes `now` and `newId`. Exported through
 * `@ptah-extension/shared/schemas` only.
 *
 * Failure is a result, never a throw: a rejected patch writes nothing.
 */

import type { ZodType } from 'zod';

import {
  ProjectDecisionSchema,
  ProjectEntitySchema,
  ProjectFactSchema,
  ProjectFeatureSchema,
  ProjectGroupSchema,
  ProjectJourneySchema,
  ProjectPartSchema,
  ProjectQuestionSchema,
  ProjectRiskSchema,
  ProjectRoadmapItemSchema,
  ProjectStateSchema,
  ProjectStateUpdateSchema,
  ProjectTermSchema,
  toProjectStateIssues,
} from './project-state.schemas';
import type { ProjectStateUpdate } from './project-state.schemas';
import { refreshBuildPathSuggestionForState } from '../blueprints/build-path.refresh';
import { isCostlyDecision } from './project-state.build-path';
import {
  PROJECT_STATE_ARRAY_KEYS,
  PROJECT_STATE_LIMITS,
  PROJECT_STATE_OPTIONAL_LIST_KEYS,
  PROJECT_STATE_SCHEMA_VERSION,
} from './project-state.types';
import type {
  ProjectDecision,
  ProjectDecisionOption,
  ProjectEntity,
  ProjectFact,
  ProjectFeature,
  ProjectGroup,
  ProjectJourney,
  ProjectPart,
  ProjectQuestion,
  ProjectRisk,
  ProjectRoadmapItem,
  ProjectState,
  ProjectStateArrayKey,
  ProjectStateIssue,
  ProjectStateOptionalListKey,
  ProjectStateReadResult,
  ProjectStatus,
  ProjectTerm,
  ProjectValueSource,
} from './project-state.types';

/** Every list a patch can upsert into or remove from. */
type ListKey = ProjectStateArrayKey | ProjectStateOptionalListKey;
const OPTIONAL_LIST_KEYS: readonly ProjectStateOptionalListKey[] =
  PROJECT_STATE_OPTIONAL_LIST_KEYS;

export type ProjectStateReadView =
  | { view: 'digest'; digest: ProjectStateDigest }
  | { view: 'full'; state: ProjectState }
  | { view: 'section'; key: ListKey; items: unknown[] };

export type ProjectStateUpdateResult =
  | { kind: 'read'; state: ProjectState; view: ProjectStateReadView }
  | { kind: 'written'; state: ProjectState }
  /** `current` is set when a valid file exists, so the reply can carry its digest. */
  | { kind: 'rejected'; issues: ProjectStateIssue[]; current?: ProjectState };

export interface ProjectStateDigest {
  stateId: string;
  revision: number;
  status: ProjectStatus;
  stage: ProjectState['stage'];
  gate: ProjectState['gate'];
  decisions: {
    id: string;
    status: ProjectDecision['status'];
    answer?: string;
    expensive: boolean;
  }[];
  questions: { id: string; answered: boolean }[];
  facts: { id: string; hasValue: boolean; source: ProjectValueSource }[];
  parts: { id: string; included: boolean }[];
  /** Sizes of the optional lists; present when the state has any. */
  counts?: {
    terms: number;
    risks: number;
    highRisks: number;
    journeys: number;
    entities: number;
    features: number;
  };
  /** How many entries were trimmed from each list to fit the digest budget. */
  omitted?: Partial<
    Record<'decisions' | 'questions' | 'facts' | 'parts', number>
  >;
}

export interface ProjectStateWriteReply {
  revision: number;
  status: ProjectStatus;
  openDecisions: string[];
}

export type ProjectStateUpdateParse =
  | { ok: true; update: ProjectStateUpdate }
  | { ok: false; issues: ProjectStateIssue[] };

/** Validate raw tool arguments. Unknown keys, including host-owned ones, are refused. */
export function parseProjectStateUpdate(raw: unknown): ProjectStateUpdateParse {
  const parsed = ProjectStateUpdateSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, update: parsed.data }
    : { ok: false, issues: toProjectStateIssues(parsed.error) };
}

export function buildProjectStateWriteReply(
  state: ProjectState,
): ProjectStateWriteReply {
  return {
    revision: state.revision,
    status: state.status,
    openDecisions: state.decisions
      .filter((decision) => decision.status === 'open')
      .map((decision) => decision.id),
  };
}

const DIGEST_TRIM_ORDER = ['parts', 'facts', 'questions', 'decisions'] as const;

/** Lists are trimmed from the tail, least important first, until the digest fits. */
export function buildProjectStateDigest(
  state: ProjectState,
  maxChars: number = PROJECT_STATE_LIMITS.maxDigestChars,
): ProjectStateDigest {
  const digest: ProjectStateDigest = {
    stateId: state.stateId,
    revision: state.revision,
    status: state.status,
    stage: state.stage,
    gate: state.gate,
    decisions: state.decisions.map((decision) => ({
      id: decision.id,
      status: decision.status,
      ...(decision.answer === undefined ? {} : { answer: decision.answer }),
      expensive: decision.expensive,
    })),
    questions: state.questions.map((question) => ({
      id: question.id,
      answered: question.answer !== null && question.answer !== '',
    })),
    facts: state.facts.map((fact) => ({
      id: fact.id,
      hasValue: fact.value !== null && fact.value !== '',
      source: fact.source,
    })),
    parts: state.parts.map((part) => ({
      id: part.id,
      included: part.included,
    })),
  };
  if (OPTIONAL_LIST_KEYS.some((key) => state[key] !== undefined)) {
    digest.counts = {
      terms: state.terms?.length ?? 0,
      risks: state.risks?.length ?? 0,
      highRisks: (state.risks ?? []).filter((risk) => risk.level === 'high')
        .length,
      journeys: state.journeys?.length ?? 0,
      entities: state.entities?.length ?? 0,
      features: state.features?.length ?? 0,
    };
  }
  const omitted: NonNullable<ProjectStateDigest['omitted']> = {};
  for (const key of DIGEST_TRIM_ORDER) {
    while (digest[key].length > 0 && JSON.stringify(digest).length > maxChars) {
      digest[key].pop();
      omitted[key] = (omitted[key] ?? 0) + 1;
      digest.omitted = omitted;
    }
  }
  return digest;
}

function readView(
  state: ProjectState,
  read: ProjectStateUpdate['read'],
): ProjectStateReadView {
  if (read === 'full') return { view: 'full', state };
  if (read === undefined || read === 'digest') {
    return { view: 'digest', digest: buildProjectStateDigest(state) };
  }
  return { view: 'section', key: read, items: state[read] ?? [] };
}

function hasWrites(update: ProjectStateUpdate): boolean {
  const set = update.set;
  const setCount =
    set === undefined
      ? 0
      : Object.values(set).filter((value) => value !== undefined).length;
  const listCount = (lists: Partial<Record<ListKey, unknown[]>> | undefined) =>
    lists === undefined
      ? 0
      : [...PROJECT_STATE_ARRAY_KEYS, ...OPTIONAL_LIST_KEYS].reduce(
          (sum, key) => sum + (lists[key]?.length ?? 0),
          0,
        );
  return setCount + listCount(update.upsert) + listCount(update.remove) > 0;
}

type Referenced = Partial<Record<ListKey, Set<string>>>;

/** Items outside the removal set that still point at `id` of list `key`. */
function referrersOf(
  state: ProjectState,
  key: ListKey,
  id: string,
  removing: Referenced,
): string[] {
  const gone = (list: ListKey, itemId: string) =>
    removing[list]?.has(itemId) === true;
  const names: string[] = [];
  if (key === 'parts') {
    for (const part of state.parts) {
      if (part.talksTo.includes(id) && !gone('parts', part.id)) {
        names.push(`parts "${part.id}"`);
      }
    }
    for (const decision of state.decisions) {
      if (decision.affects.includes(id) && !gone('decisions', decision.id)) {
        names.push(`decisions "${decision.id}"`);
      }
    }
    for (const item of state.roadmap) {
      if (item.dependsOnParts.includes(id) && !gone('roadmap', item.id)) {
        names.push(`roadmap "${item.id}"`);
      }
    }
    for (const entity of state.entities ?? []) {
      if (entity.ownerPartId === id && !gone('entities', entity.id)) {
        names.push(`entities "${entity.id}"`);
      }
    }
    for (const journey of state.journeys ?? []) {
      if (
        journey.steps.some((step) => step.partId === id) &&
        !gone('journeys', journey.id)
      ) {
        names.push(`journeys "${journey.id}"`);
      }
    }
    for (const feature of state.features ?? []) {
      if (feature.partIds.includes(id) && !gone('features', feature.id)) {
        names.push(`features "${feature.id}"`);
      }
    }
  } else if (key === 'decisions') {
    for (const item of state.roadmap) {
      if (item.dependsOnDecisions.includes(id) && !gone('roadmap', item.id)) {
        names.push(`roadmap "${item.id}"`);
      }
    }
    for (const risk of state.risks ?? []) {
      if (risk.decisionId === id && !gone('risks', risk.id)) {
        names.push(`risks "${risk.id}"`);
      }
    }
  } else if (key === 'roadmap') {
    for (const feature of state.features ?? []) {
      if (
        feature.roadmapItemIds.includes(id) &&
        !gone('features', feature.id)
      ) {
        names.push(`features "${feature.id}"`);
      }
    }
  } else if (key === 'entities') {
    for (const entity of state.entities ?? []) {
      if (entity.relatesTo.includes(id) && !gone('entities', entity.id)) {
        names.push(`entities "${entity.id}"`);
      }
    }
  }
  return names;
}

// All fields count as authored content except item metadata and decision state.
const BLUEPRINT_METADATA_FIELDS = new Set([
  'id',
  'source',
  'status',
  'createdAt',
  'updatedAt',
  'answeredAt',
]);

/** Upsert one list. A new id must arrive as a full item; a known id merges shallowly. */
function upsertList<T extends { id: string; source?: ProjectValueSource }>(
  key: ListKey,
  list: T[],
  patches: readonly (Partial<T> & { id: string })[],
  schema: ZodType<T>,
  issues: ProjectStateIssue[],
  protectUser: boolean,
): void {
  patches.forEach((patch, index) => {
    const path = `upsert.${key}[${index}]`;
    if (patch.source === 'user') {
      issues.push({
        path: `${path}.source`,
        message: 'source "user" is set by the host only',
      });
      return;
    }
    const at = list.findIndex((item) => item.id === patch.id);
    // The blueprint seed writes `blueprint`. A patch may repeat it on an item
    // that already has it, never mark a new or another item with it.
    if (patch.source === 'blueprint' && list[at]?.source !== 'blueprint') {
      issues.push({
        path: `${path}.source`,
        message: 'source "blueprint" is set by the blueprint seed only',
      });
      return;
    }
    if (at < 0) {
      const created = schema.safeParse(patch);
      if (!created.success) {
        for (const issue of toProjectStateIssues(created.error)) {
          issues.push({
            path: issue.path === '' ? path : `${path}.${issue.path}`,
            message: `new ${key} item "${patch.id}" needs every field: ${issue.message}`,
          });
        }
        return;
      }
      list.push(created.data);
      return;
    }
    const existing = list[at];
    if (existing === undefined) return;
    if (protectUser && existing.source === 'user') {
      issues.push({
        path,
        message: `${key} "${patch.id}" was set by the user and cannot be changed`,
      });
      return;
    }
    const merged: T = { ...existing };
    for (const [field, value] of Object.entries(patch)) {
      if (value !== undefined) {
        (merged as Record<string, unknown>)[field] = value;
      }
    }
    if (existing.source === 'blueprint' && merged.source === 'blueprint') {
      const changed = Object.entries<unknown>(patch).some(([field, value]) => {
        const previous = (existing as Record<string, unknown>)[field];
        if (
          field === 'options' &&
          Array.isArray(previous) &&
          Array.isArray(value)
        ) {
          return !sameOptions(previous, value);
        }
        if (
          key === 'decisions' &&
          field === 'affects' &&
          Array.isArray(previous) &&
          Array.isArray(value)
        ) {
          return !sameIds(previous, value);
        }
        if (key === 'decisions' && field === 'blocksStage') {
          return (previous === true) !== (value === true);
        }
        return (
          value !== undefined &&
          !BLUEPRINT_METADATA_FIELDS.has(field) &&
          !(key === 'decisions' && field === 'answer') &&
          canonicalJson(previous) !== canonicalJson(value)
        );
      });
      if (changed) merged.source = 'agent';
    }
    list[at] = merged;
  });
}

/** Upsert an optional list; the list exists from its first item on. */
function upsertOptionalList<
  T extends { id: string; source?: ProjectValueSource },
>(
  key: ProjectStateOptionalListKey,
  current: T[] | undefined,
  patches: readonly (Partial<T> & { id: string })[] | undefined,
  schema: ZodType<T>,
  issues: ProjectStateIssue[],
  protectUser: boolean,
): T[] | undefined {
  if (patches === undefined || patches.length === 0) return current;
  const list = current ?? [];
  upsertList<T>(key, list, patches, schema, issues, protectUser);
  return list;
}

/** Leaving `decided` drops the answer; the host does it so the agent cannot forget. */
function clearStaleAnswers(
  before: readonly ProjectDecision[],
  after: ProjectDecision[],
  patches: readonly { id: string; answer?: string }[],
): void {
  for (const decision of after) {
    const previous = before.find((item) => item.id === decision.id);
    const patch = patches.find((item) => item.id === decision.id);
    if (
      previous?.status === 'decided' &&
      decision.status !== 'decided' &&
      patch?.answer === undefined
    ) {
      delete decision.answer;
    }
  }
}

/**
 * The two-step cost rule reads `expensive` from this file, so the agent must not
 * be able to turn it off, and must not reopen a costly decision the user made.
 */
function guardCostlyDecisions(
  before: readonly ProjectDecision[],
  after: readonly ProjectDecision[],
  patches: readonly (Partial<ProjectDecision> & { id: string })[],
  removedParts: ReadonlySet<string>,
  issues: ProjectStateIssue[],
): void {
  patches.forEach((patch, index) => {
    const previous = before.find((item) => item.id === patch.id);
    const next = after.find((item) => item.id === patch.id);
    if (previous === undefined || next === undefined) return;
    const path = `upsert.decisions[${index}]`;
    const clearsCost =
      (previous.expensive && !next.expensive) ||
      (previous.expensiveAfter !== undefined &&
        next.expensiveAfter === undefined);
    if (clearsCost) {
      issues.push({
        path: `${path}.expensive`,
        message: `decision "${patch.id}" is costly to change later; "expensive" cannot be cleared`,
      });
    }
    if (
      isCostlyDecision(previous) &&
      previous.status === 'decided' &&
      next.status !== 'decided'
    ) {
      issues.push({
        path: `${path}.status`,
        message: `decision "${patch.id}" is costly and already decided; its status cannot be changed`,
      });
    }
    // Swapping the answer is reopen plus decide, which is refused above.
    if (
      isCostlyDecision(previous) &&
      previous.status === 'decided' &&
      next.answer !== previous.answer
    ) {
      issues.push({
        path: `${path}.answer`,
        message: `decision "${patch.id}" is costly and already decided; its answer cannot be changed`,
      });
    }
    // The user answered this wording, and `blocksStage` gates the stage check
    // that runs on the merged draft. `kind` picks the build path, `affects`
    // and `source` say what the decision touches and who stated it. A costly
    // decided decision cannot be reopened above, so these fields stay as the
    // user saw them. Values compare as JSON, so a list or object counts too.
    // `affects` compares as a set, and may lose the parts that this same call
    // removes, so a part can still be removed. `blocksStage` absent is false.
    if (isCostlyDecision(previous) && previous.status === 'decided') {
      for (const field of [
        'title',
        'explain',
        'blocksStage',
        'simple',
        'learn',
        'kind',
        'affects',
        'source',
        'expensiveAfter',
      ] as const) {
        // The host may reattribute an allowed edit, such as removing a part reference.
        if (
          field === 'source' &&
          (patch.source ?? previous.source) === previous.source
        )
          continue;
        const unchanged =
          field === 'affects'
            ? sameIds(
                next.affects,
                previous.affects.filter((id) => !removedParts.has(id)),
              )
            : field === 'blocksStage'
              ? (next.blocksStage === true) === (previous.blocksStage === true)
              : canonicalJson(next[field]) === canonicalJson(previous[field]);
        if (!unchanged) {
          issues.push({
            path: `${path}.${field}`,
            message: `decision "${patch.id}" is costly and already decided; its ${field} cannot be changed`,
          });
        }
      }
    }
  });
}

/** The same ids, in any order. */
function sameIds(a: readonly string[], b: readonly string[]): boolean {
  const sorted = (ids: readonly string[]) => [...ids].sort().join('\u0000');
  return a.length === b.length && sorted(a) === sorted(b);
}

/** JSON with sorted keys, so two options that differ only in key order compare equal. */
function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item,
  );
}

// The id identifies the decision, status and answer track its lifecycle, and
// source records provenance. Compare only the chosen option from options.
// ProjectState owns the timestamp, so it never enters this comparison.
const decisionMetadata = new Set(['id', 'status', 'answer', 'source', 'options']);

export function choiceFingerprint(
  decision: ProjectDecision,
  option: ProjectDecisionOption,
): string {
  const content = Object.entries(decision).filter(([key]) => !decisionMetadata.has(key));
  // The caller matches the option by id; all other chosen-option terms matter.
  const terms = Object.entries(option).filter(([key]) => key !== 'id');
  return canonicalJson([Object.fromEntries(content), Object.fromEntries(terms)]);
}

/** Same option ids and the same content per id; the order may differ. */
function sameOptions(
  a: readonly ProjectDecisionOption[],
  b: readonly ProjectDecisionOption[],
): boolean {
  if (a.length !== b.length) return false;
  return a.every((option) => {
    const other = b.find((item) => item.id === option.id);
    return (
      other !== undefined && canonicalJson(option) === canonicalJson(other)
    );
  });
}

/** A decision that holds the stage and waits for the user. */
function holdsStage(decision: ProjectDecision): boolean {
  return decision.blocksStage === true && decision.status !== 'decided';
}

/**
 * Only the user's answer releases a decision that blocks the stage. A patch
 * cannot clear `blocksStage` on it, so a later call cannot raise the stage
 * either. A patch that records the answer (status `decided`) is not refused.
 */
function guardBlockingDecisions(
  before: readonly ProjectDecision[],
  after: readonly ProjectDecision[],
  patches: readonly (Partial<ProjectDecision> & { id: string })[],
  issues: ProjectStateIssue[],
): void {
  patches.forEach((patch, index) => {
    const previous = before.find((item) => item.id === patch.id);
    const next = after.find((item) => item.id === patch.id);
    if (previous === undefined || next === undefined) return;
    if (holdsStage(previous) && !holdsStage(next) && next.status !== 'decided') {
      issues.push({
        path: `upsert.decisions[${index}].blocksStage`,
        message: `decision "${patch.id}" needs the user's answer; "blocksStage" cannot be cleared`,
      });
    }
  });
}

/** A decision the user answered keeps the options the user saw, unless it is reopened. */
function guardAnsweredOptions(
  before: readonly ProjectDecision[],
  after: readonly ProjectDecision[],
  patches: readonly (Partial<ProjectDecision> & { id: string })[],
  issues: ProjectStateIssue[],
): void {
  patches.forEach((patch, index) => {
    const previous = before.find((item) => item.id === patch.id);
    const next = after.find((item) => item.id === patch.id);
    if (previous === undefined || next === undefined) return;
    const wasAnswered =
      previous.status === 'decided' || previous.answer !== undefined;
    const stillAnswered =
      next.status === 'decided' || next.answer !== undefined;
    const costly = isCostlyDecision(previous) || isCostlyDecision(next);
    if (costly && previous.status !== 'decided' && stillAnswered) {
      const chosen = next.options.find((option) => option.id === next.answer);
      const original = previous.options.find((option) => option.id === next.answer);
      if (chosen && (
        !original || choiceFingerprint(previous, original) !== choiceFingerprint(next, chosen)
      )) {
        issues.push({
          path: `upsert.decisions[${index}]`,
          message: `decision "${patch.id}" is costly; its content or chosen option cannot be changed in the patch that answers it`,
        });
      }
    }
    if (wasAnswered && stillAnswered && !sameOptions(previous.options, next.options)) {
      issues.push({
        path: `upsert.decisions[${index}].options`,
        message: `decision "${patch.id}" is already answered; its options cannot be changed unless it is reopened`,
      });
    }
  });
}

/** A costly or answered decision cannot be removed; removing and re-adding it would skip the user's confirmation. */
function guardDecisionRemovals(
  before: readonly ProjectDecision[],
  ids: readonly string[],
  issues: ProjectStateIssue[],
): void {
  ids.forEach((id, index) => {
    const previous = before.find((item) => item.id === id);
    if (previous === undefined) return;
    if (isCostlyDecision(previous)) {
      issues.push({
        path: `remove.decisions[${index}]`,
        message: `decision "${id}" is costly to change later and cannot be removed`,
      });
    } else if (holdsStage(previous)) {
      issues.push({
        path: `remove.decisions[${index}]`,
        message: `decision "${id}" needs the user's answer and cannot be removed`,
      });
    } else if (previous.status === 'decided' || previous.answer !== undefined) {
      issues.push({
        path: `remove.decisions[${index}]`,
        message: `decision "${id}" is already answered and cannot be removed`,
      });
    }
  });
}

function dropIds(list: { id: string }[], gone: ReadonlySet<string>): void {
  for (let at = list.length - 1; at >= 0; at -= 1) {
    if (gone.has(list[at]?.id ?? '')) list.splice(at, 1);
  }
}

function removeFromList(
  key: ListKey,
  state: ProjectState,
  ids: readonly string[],
  removing: Referenced,
  issues: ProjectStateIssue[],
): void {
  const list: { id: string; source?: ProjectValueSource }[] = state[key] ?? [];
  ids.forEach((id, index) => {
    const path = `remove.${key}[${index}]`;
    const item = list.find((entry) => entry.id === id);
    if (item === undefined) {
      issues.push({ path, message: `no ${key} item with id "${id}"` });
    } else if (item.source === 'user') {
      issues.push({
        path,
        message: `${key} "${id}" was set by the user and cannot be removed`,
      });
    } else {
      const referrers = referrersOf(state, key, id, removing);
      if (referrers.length > 0) {
        issues.push({
          path,
          message: `${key} "${id}" is still used by ${referrers.join(', ')}`,
        });
      }
    }
  });
}

function emptyRecoveryState(
  update: ProjectStateUpdate,
  now: string,
  newId: () => string,
): ProjectState | undefined {
  const stage = update.set?.stage;
  const status = update.set?.status;
  if (stage === undefined || status === undefined) return undefined;
  return {
    schemaVersion: PROJECT_STATE_SCHEMA_VERSION,
    stateId: newId(),
    revision: 1,
    updatedAt: now,
    stage,
    status,
    facts: [],
    groups: [],
    parts: [],
    decisions: [],
    questions: [],
    roadmap: [],
    // Recovery is reachable only in a session the user started with "Looks right, start".
    gate: { briefConfirmed: true, created: false },
  };
}

function baseFor(
  current: ProjectStateReadResult,
  update: ProjectStateUpdate,
  now: string,
  newId: () => string,
):
  | { ok: true; base: ProjectState; recovered: boolean }
  | { ok: false; result: ProjectStateUpdateResult } {
  if (current.kind === 'ok') {
    if (
      update.baseRevision !== undefined &&
      update.baseRevision !== current.state.revision
    ) {
      return {
        ok: false,
        result: {
          kind: 'rejected',
          issues: [
            {
              path: 'baseRevision',
              message: `stale: current revision is ${current.state.revision}`,
            },
          ],
          current: current.state,
        },
      };
    }
    return { ok: true, base: current.state, recovered: false };
  }
  if (current.kind === 'invalid' && current.newerVersion === true) {
    return {
      ok: false,
      result: { kind: 'rejected', issues: current.issues },
    };
  }
  const recoveryHint =
    'to create it, send baseRevision: 0 with set.stage, set.status and every item in full';
  if (update.baseRevision !== 0) {
    const issues: ProjectStateIssue[] =
      current.kind === 'missing'
        ? [
            {
              path: '',
              message: `there is no project state file; ${recoveryHint}`,
            },
          ]
        : [
            ...current.issues,
            {
              path: '',
              message: `the project state file is corrupt and is not overwritten; ${recoveryHint}`,
            },
          ];
    return { ok: false, result: { kind: 'rejected', issues } };
  }
  const base = emptyRecoveryState(update, now, newId);
  if (base === undefined) {
    return {
      ok: false,
      result: {
        kind: 'rejected',
        issues: [
          {
            path: 'set',
            message:
              'recovery needs set.stage and set.status plus every item in full',
          },
        ],
      },
    };
  }
  return { ok: true, base, recovered: true };
}

/**
 * Apply `update` to `current`.
 *
 * - No set, upsert or remove: a read; no revision change.
 * - `baseRevision`, when given, must equal the file's revision. When absent the
 *   patch merges by id into the current file, so two parallel calls both apply.
 * - File missing or corrupt: only `baseRevision: 0` with a full patch writes,
 *   with a fresh `stateId`, `revision: 1` and `gate.briefConfirmed: true`.
 */
export function applyProjectStateUpdate(
  current: ProjectStateReadResult,
  update: ProjectStateUpdate,
  now: string,
  newId: () => string,
): ProjectStateUpdateResult {
  if (!hasWrites(update)) {
    if (current.kind === 'ok') {
      return {
        kind: 'read',
        state: current.state,
        view: readView(current.state, update.read),
      };
    }
    return {
      kind: 'rejected',
      issues:
        current.kind === 'invalid'
          ? current.issues
          : [{ path: '', message: 'there is no project state file yet' }],
    };
  }

  const prepared = baseFor(current, update, now, newId);
  if (!prepared.ok) return prepared.result;
  const { base, recovered } = prepared;

  const draft: ProjectState = JSON.parse(JSON.stringify(base));
  const issues: ProjectStateIssue[] = [];

  const set = update.set;
  if (set?.title !== undefined) draft.title = set.title;
  if (set?.summary !== undefined) draft.summary = set.summary;
  if (set?.stage !== undefined) draft.stage = set.stage;
  if (set?.status !== undefined) draft.status = set.status;
  if (set?.deadline !== undefined) {
    if (set.deadline.source === 'user' || set.deadline.source === 'blueprint') {
      issues.push({
        path: 'set.deadline.source',
        message: `source "${set.deadline.source}" is set by the host only`,
      });
    } else if (base.deadline?.source === 'user') {
      issues.push({
        path: 'set.deadline',
        message: 'the deadline was set by the user and cannot be changed',
      });
    } else {
      draft.deadline = set.deadline;
    }
  }
  if (set?.gate !== undefined) draft.gate.created = set.gate.created;

  const upsert = update.upsert;
  if (upsert !== undefined) {
    upsertList<ProjectFact>(
      'facts',
      draft.facts,
      upsert.facts ?? [],
      ProjectFactSchema,
      issues,
      true,
    );
    upsertList<ProjectGroup>(
      'groups',
      draft.groups,
      upsert.groups ?? [],
      ProjectGroupSchema,
      issues,
      true,
    );
    upsertList<ProjectPart>(
      'parts',
      draft.parts,
      upsert.parts ?? [],
      ProjectPartSchema,
      issues,
      true,
    );
    upsertList<ProjectDecision>(
      'decisions',
      draft.decisions,
      upsert.decisions ?? [],
      ProjectDecisionSchema,
      issues,
      false,
    );
    upsertList<ProjectQuestion>(
      'questions',
      draft.questions,
      upsert.questions ?? [],
      ProjectQuestionSchema,
      issues,
      true,
    );
    upsertList<ProjectRoadmapItem>(
      'roadmap',
      draft.roadmap,
      upsert.roadmap ?? [],
      ProjectRoadmapItemSchema,
      issues,
      false,
    );
    clearStaleAnswers(base.decisions, draft.decisions, upsert.decisions ?? []);
    guardCostlyDecisions(
      base.decisions,
      draft.decisions,
      upsert.decisions ?? [],
      new Set(update.remove?.parts ?? []),
      issues,
    );
    guardBlockingDecisions(
      base.decisions,
      draft.decisions,
      upsert.decisions ?? [],
      issues,
    );
    guardAnsweredOptions(
      base.decisions,
      draft.decisions,
      upsert.decisions ?? [],
      issues,
    );
    const terms = upsertOptionalList<ProjectTerm>(
      'terms',
      draft.terms,
      upsert.terms,
      ProjectTermSchema,
      issues,
      false,
    );
    if (terms !== undefined) draft.terms = terms;
    const risks = upsertOptionalList<ProjectRisk>(
      'risks',
      draft.risks,
      upsert.risks,
      ProjectRiskSchema,
      issues,
      false,
    );
    if (risks !== undefined) draft.risks = risks;
    const journeys = upsertOptionalList<ProjectJourney>(
      'journeys',
      draft.journeys,
      upsert.journeys,
      ProjectJourneySchema,
      issues,
      false,
    );
    if (journeys !== undefined) draft.journeys = journeys;
    const entities = upsertOptionalList<ProjectEntity>(
      'entities',
      draft.entities,
      upsert.entities,
      ProjectEntitySchema,
      issues,
      false,
    );
    if (entities !== undefined) draft.entities = entities;
    const features = upsertOptionalList<ProjectFeature>(
      'features',
      draft.features,
      upsert.features,
      ProjectFeatureSchema,
      issues,
      true,
    );
    if (features !== undefined) draft.features = features;
  }

  const remove = update.remove;
  if (remove !== undefined) {
    const removing: Referenced = {};
    const keys: readonly ListKey[] = [
      ...PROJECT_STATE_ARRAY_KEYS,
      ...OPTIONAL_LIST_KEYS,
    ];
    for (const key of keys) {
      removing[key] = new Set(remove[key] ?? []);
    }
    for (const key of keys) {
      removeFromList(key, draft, remove[key] ?? [], removing, issues);
    }
    guardDecisionRemovals(base.decisions, remove.decisions ?? [], issues);
    if (issues.length === 0) {
      for (const key of keys) {
        const gone = removing[key];
        const list = draft[key];
        if (gone === undefined || gone.size === 0 || list === undefined) {
          continue;
        }
        dropIds(list, gone);
      }
    }
  }

  if (set?.stage !== undefined && set.stage.index > base.stage.index) {
    // Clearing the flag or removing a waiting decision is refused above, so
    // the merged draft still holds every decision that blocks the stage.
    const blocking = draft.decisions.find(holdsStage);
    if (blocking !== undefined) {
      issues.push({
        path: 'set.stage',
        message: `the stage cannot go forward while decision "${blocking.id}" needs the user's answer`,
      });
    }
  }

  const reject = (found: ProjectStateIssue[]): ProjectStateUpdateResult => ({
    kind: 'rejected',
    issues: found.slice(0, PROJECT_STATE_LIMITS.maxIssues),
    ...(current.kind === 'ok' ? { current: current.state } : {}),
  });
  if (issues.length > 0) return reject(issues);

  const refreshed = refreshBuildPathSuggestionForState(draft, base);
  refreshed.revision = recovered ? 1 : base.revision + 1;
  refreshed.updatedAt = now;
  const checked = ProjectStateSchema.safeParse(refreshed);
  return checked.success
    ? { kind: 'written', state: checked.data }
    : reject(toProjectStateIssues(checked.error));
}
