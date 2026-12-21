/** Contract rules Q1-Q10: source records in, accepted rows and counts out. Pure. */
import { createHash, createHmac } from 'node:crypto';
import {
  maxPossibleTokens,
  MAX_ROW_TOKENS,
  renderMessages,
  type ChatMessage,
  type ModelInput,
  type Target,
} from './render';
import type { LearningSetSource, PullRecord, RunRecord } from './source-schema';
import { assertDisjoint, splitByTime } from './split';

export const LEARNING_SET_SCHEMA_VERSION = 1;
export const MAX_UNCLAIMED_SHARE = 0.2;
export const ROW_RULES = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9', 'Q10'] as const;
export type RowRule = (typeof ROW_RULES)[number];

/**
 * Sets that may not be built, with the reason. Text written by Claude stays
 * blocked until the provider-terms question has an answer (contract section 10).
 */
const BLOCKED: Readonly<Record<string, string>> = {
  'routing-outcome/full': 'the full profile adds fields that a model chose',
  'routing-choice/strict': 'needs approved replays with two candidates for each task',
  'memories/strict': 'memories are text written by Claude',
  'transcripts/strict': 'transcripts hold text written by Claude',
};

export class BlockedSetError extends Error {}

/** Fails closed: only `routing-outcome` in the `strict` profile passes. */
export function assertSetAllowed(set: string, profile: string): void {
  if (set === 'routing-outcome' && profile === 'strict') return;
  const reason = BLOCKED[`${set}/${profile}`] ?? 'only routing-outcome/strict is allowed';
  throw new BlockedSetError(`Set blocked: ${reason}.`);
}

export const isKeyedId = (id: unknown): boolean =>
  typeof id === 'string' && /^[0-9a-f]{64}$/.test(id);

export const groupKeyId = (key: string): string =>
  createHmac('sha256', key).update('group-key-id').digest('hex');

export interface PriorBuilds {
  readonly cutoff: number;
  /** `reservedIds` of all earlier builds, and the key that made them. */
  readonly reservations?: { readonly groupKeyId: string; readonly ids: ReadonlySet<string> };
}

export interface BuildOptions {
  /** First release that records lane pins correctly. No default: see Q2. */
  readonly minHostVersion: string;
  /** Case-insensitive parts of the student's model IDs. */
  readonly studentModels: readonly string[];
  readonly studentLanes: readonly string[];
  /** Keys the group IDs, so that a pull request number cannot be guessed back. */
  readonly groupKey: string;
}

export interface RowRecord {
  readonly schema_version: number;
  readonly profile: 'strict';
  readonly host_version: string;
  readonly decided_at: number;
  readonly group_id: string;
  readonly task_group_id: string | null;
  readonly input: ModelInput;
  readonly lane: string;
  readonly model: string;
  readonly selection_source: RunRecord['selection_source'];
  readonly user_verified_pin: boolean | null;
  readonly first_ci: Target;
  readonly implement_runs: number;
  readonly overlapped: boolean | null;
  readonly skill_count: number | null;
  readonly rework: number | null;
  readonly minutes: number;
  readonly tokens: number | null;
  readonly files_changed: number | null;
  readonly lines_changed: number | null;
}

export interface LearningRow {
  readonly hash: string;
  readonly record: RowRecord;
  readonly messages: readonly ChatMessage[];
  /** Pull requests joined by a shared task. A split never divides a group. */
  readonly splitGroup: string;
}

export interface BuildResult {
  readonly cutoff: number | null;
  readonly train: readonly LearningRow[];
  readonly heldout: readonly LearningRow[];
  /**
   * Keyed IDs of every pull request and task in a held-out group, also from
   * runs without a row of their own, and of all earlier builds.
   */
  readonly reservedIds: readonly string[];
  /** Names the group key without showing it. IDs compare only under one key. */
  readonly groupKeyId: string;
  readonly rejected: ReadonlyArray<{ readonly hash: string; readonly rule: RowRule }>;
  readonly counts: {
    readonly units: number;
    readonly rejectedByRule: Readonly<Record<RowRule, number>>;
    readonly unlinkedRuns: number;
    readonly malformedUnlinkedRuns: number;
    readonly withheldAgentFields: Readonly<Record<string, number>>;
    /** Training groups with a result from after the cut-off, dropped whole. */
    readonly lateGroups: number;
    readonly lateRows: number;
  };
}

/** JSON with sorted keys, so the same data always gives the same bytes. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}

export const sha256 = (data: string | Buffer): string =>
  createHash('sha256').update(data).digest('hex');

/**
 * First CI result as it was known at `asOf`. Unknown never becomes `fail`: a
 * cancelled, missing or running first attempt is unknown, and so is a commit
 * that has both a pass and a fail. So is a first attempt from before
 * `workDone`: it did not test this work, and no later attempt replaces it.
 */
export function firstCi(
  pull: PullRecord | undefined,
  asOf: number,
  workDone: number,
): { result: Target; at: number } | undefined {
  const attempts = (pull?.ci_attempts ?? []).filter((a) => a.started_at <= asOf);
  if (attempts.length === 0) return undefined;
  const start = Math.min(...attempts.map((a) => a.started_at));
  const firsts = attempts.filter((a) => a.started_at === start);
  const first = firsts[0];
  const settled = attempts.filter((a) => a.completed_at !== null && a.completed_at <= asOf);
  if (firsts.length !== 1 || start < workDone || !settled.includes(first)) return undefined;
  if (first.result !== 'pass' && first.result !== 'fail') return undefined;
  const contradicted = settled.some(
    (a) =>
      a.commit === first.commit &&
      (a.result === 'pass' || a.result === 'fail') &&
      a.result !== first.result,
  );
  return contradicted ? undefined : { result: first.result, at: first.completed_at as number };
}

interface Unit {
  readonly prKey: string;
  readonly all: readonly RunRecord[];
  /** Implementing runs by start. A run of unknown phase may have implemented. */
  readonly impl: readonly RunRecord[];
  readonly pull: PullRecord | undefined;
  /** When a malformed record of this pull request became visible. */
  readonly poisonedFrom: number | undefined;
}

function unitsOf(source: LearningSetSource): Unit[] {
  const byPr = new Map<string, RunRecord[]>();
  for (const run of source.runs) {
    if (run.pr_key === null) continue;
    byPr.set(run.pr_key, [...(byPr.get(run.pr_key) ?? []), run]);
  }
  return [...new Set([...byPr.keys(), ...source.poisoned.keys()])]
    .sort()
    .map((prKey) => {
      const all = byPr.get(prKey) ?? [];
      return {
        prKey,
        all,
        impl: all
          .filter((run) => run.phase_kind === null || run.phase_kind.value === 'implement')
          .sort((a, b) => a.started_at - b.started_at || (a.run_id < b.run_id ? -1 : 1)),
        pull: source.pulls.get(prKey),
        poisonedFrom: source.poisoned.get(prKey),
      };
    })
    .filter((unit) => unit.poisonedFrom !== undefined || unit.impl.length > 0);
}

function olderThan(value: string, minimum: string): boolean {
  const a = value.split('.').map(Number);
  const b = minimum.split('.').map(Number);
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] < b[at];
}

const chosenBy = (run: RunRecord) => run.decision?.candidates[run.decision.chosen_index];

function isStudent(run: RunRecord, options: BuildOptions): boolean {
  const models = [run.requested_model, run.resolved_model, run.decision_model, chosenBy(run)?.model];
  return (
    options.studentLanes.some((lane) =>
      [run.lane, chosenBy(run)?.lane].some((used) => used?.toLowerCase() === lane.toLowerCase()),
    ) ||
    options.studentModels.some((part) =>
      models.some((model) => model?.toLowerCase().includes(part.toLowerCase())),
    )
  );
}

const NOT_ABOUT_THE_MODEL: ReadonlyArray<RunRecord['failure_class']> = [
  null, 'user-stop', 'usage-limit', 'auth', 'infrastructure',
];

type Check = (unit: Unit, options: BuildOptions, asOf: number) => boolean;

const oldHost: Check = ({ impl }, options) =>
  impl.some((run) => run.host_version === null || olderThan(run.host_version, options.minHostVersion));
const mixedWork: Check = ({ impl }) =>
  impl.some((run) => run.phase_kind === null) ||
  new Set(impl.map((run) => run.resolved_model).filter((model) => model !== null)).size > 1 ||
  new Set(impl.map((run) => run.lane)).size > 1;
/** Unknown counts as too much: the row cannot show whose work CI tested. */
const unclaimedWork: Check = ({ pull }) =>
  (pull?.unclaimed_share ?? Infinity) > MAX_UNCLAIMED_SHARE;
const unsureModel: Check = ({ impl }) =>
  impl.some(
    (run) =>
      run.resolved_model === null ||
      (run.requested_model !== null && run.requested_model !== run.resolved_model) ||
      // A later run may lack a snapshot, but one that it has must agree.
      (run.decision !== null &&
        (chosenBy(run)?.lane !== run.lane ||
          (chosenBy(run)?.model ?? run.resolved_model) !== run.resolved_model)),
  );
const studentRan: Check = ({ all }, options) => all.some((run) => isStudent(run, options));
const stopped: Check = ({ impl }) => impl.some((run) => NOT_ABOUT_THE_MODEL.includes(run.failure_class));

/** Checks on finished runs alone. History uses only these. */
const RUN_CHECKS: readonly Check[] = [oldHost, mixedWork, unsureModel, studentRan, stopped];

const hostValue = <T>(field: { value: T; origin: string } | null): T | null =>
  field?.origin === 'host' ? field.value : null;

const hasLateSnapshot = (run: RunRecord): boolean =>
  (run.decision?.decided_at ?? 0) > run.started_at;

const CHECKS: ReadonlyArray<readonly [RowRule, Check]> = [
  // A snapshot from after the start could hold the outcome.
  [
    'Q1',
    ({ all, impl }) => !impl[0].decision || all.some(hasLateSnapshot),
  ],
  ['Q2', oldHost],
  ['Q3', ({ impl, pull }, _options, asOf) => !firstCi(pull, asOf, impl[0].ended_at)],
  ['Q4', (...args) => mixedWork(...args) || unclaimedWork(...args)],
  ['Q5', unsureModel],
  ['Q6', studentRan],
  ['Q7', stopped],
  // `strict` withholds agent-chosen fields. Without any other fact about the
  // task, the row could teach only which candidate is popular.
  [
    'Q9',
    ({ impl: [run] }) =>
      hostValue(run.machine_capabilities) === null && hostValue(run.planned_tokens) === null,
  ],
];

const minutesOf = (impl: readonly RunRecord[]): number =>
  Number((impl.reduce((sum, run) => sum + run.ended_at - run.started_at, 0) / 60_000).toFixed(1));

function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Results of the same lane and model, from facts that existed at the decision:
 * runs that had ended and CI that had completed. Work added later to a pull
 * request cannot change it. A live caller must count in the same way.
 */
function historyAt(
  unit: Unit,
  decidedAt: number,
  peers: readonly Unit[],
  options: BuildOptions,
): ModelInput['history'] {
  const [run] = unit.impl;
  const known = peers.flatMap((peer) => {
    if ((peer.poisonedFrom ?? Infinity) < decidedAt) return [];
    const seen = (runs: readonly RunRecord[]): RunRecord[] =>
      runs
        .filter((item) => item.ended_at < decidedAt)
        // A snapshot from after the start is not evidence about the start.
        .map((item) => (hasLateSnapshot(item) ? { ...item, decision: null } : item));
    const past = { ...peer, all: seen(peer.all), impl: seen(peer.impl) };
    const usable =
      past.impl.length > 0 &&
      // While the first run is open, a later one must not take its place.
      past.impl[0].run_id === peer.impl[0].run_id &&
      past.impl[0].lane === run.lane &&
      past.impl[0].resolved_model === run.resolved_model &&
      !RUN_CHECKS.some((check) => check(past, options, decidedAt));
    return usable ? [past] : [];
  });
  const results = known.map(
    (peer) => firstCi(peer.pull, decidedAt - 1, peer.impl[0].ended_at)?.result,
  );
  return {
    passes: results.filter((result) => result === 'pass').length,
    fails: results.filter((result) => result === 'fail').length,
    unknowns: results.filter((result) => result === undefined).length,
    median_minutes: median(known.map((peer) => minutesOf(peer.impl))),
  };
}

const LONGEST_HISTORY: ModelInput['history'] = {
  passes: 999_999, fails: 999_999, unknowns: 999_999, median_minutes: 999_999.9,
};

function inputOf({ impl: [run] }: Unit, history: ModelInput['history']): ModelInput {
  const chosen = chosenBy(run);
  if (!chosen) throw new Error('A rule let a row without a candidate through');
  const { lane: _lane, model: _model, ...candidate } = chosen;
  return {
    phase_kind: hostValue(run.phase_kind),
    machine_capabilities: hostValue(run.machine_capabilities),
    planned_tokens: hostValue(run.planned_tokens),
    candidate,
    history,
  };
}

/** Joins pull requests that share a task, also through a dropped record. */
function splitGroups(links: LearningSetSource['links']): (prKey: string) => string {
  const parent = new Map<string, string>();
  const find = (start: string): string => {
    let node = start;
    for (let up = parent.get(node); up !== undefined; up = parent.get(node)) node = up;
    return node;
  };
  for (const [prKey, taskId] of links) {
    const [a, b] = [find(`pr:${prKey}`), find(`task:${taskId}`)].sort();
    if (a !== b) parent.set(b, a);
  }
  return (prKey) => find(`pr:${prKey}`);
}

/** Results of `buildSet`, frozen. A plan accepts nothing else. */
const genuine = new WeakSet<BuildResult>();
export const isGenuine = (built: BuildResult): boolean => genuine.has(built);

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

/**
 * The split comes before any history. A training prompt must not count a
 * held-out result, because with few peers the counts reveal the answer.
 */
export function buildSet(
  source: LearningSetSource,
  options: BuildOptions,
    prior?: PriorBuilds,
): BuildResult {
  const keyed = (text: string): string =>
    createHmac('sha256', options.groupKey).update(text).digest('hex');
  const reservations = prior?.reservations;
  if (
    reservations &&
    (reservations.groupKeyId !== groupKeyId(options.groupKey) ||
      ![...reservations.ids].every(isKeyedId))
  )
    throw new Error('The reservations were not made with this group key');
  const units = unitsOf(source);
  const groupOf = splitGroups(source.links);
  // Facts about a whole group come from every record, also from dropped ones.
  // Otherwise a later rejection could move the rest of a held-out group.
  const groupTime = new Map<string, number>();
  const groupLastCi = new Map<string, number>();
  const reserved = new Set<string>();
  const raise = (map: Map<string, number>, group: string, time: number): void => {
    map.set(group, Math.max(map.get(group) ?? 0, time));
  };
  for (const [prKey, startedAt] of source.starts) raise(groupTime, groupOf(prKey), startedAt);
  for (const [prKey, completedAt] of source.ciTimes) raise(groupLastCi, groupOf(prKey), completedAt);
  const heldBefore = (text: string): boolean => reservations?.ids.has(keyed(text)) ?? false;
  for (const { prKey } of units) if (heldBefore(`pr:${prKey}`)) reserved.add(groupOf(prKey));
  for (const [prKey, taskId] of source.links)
    if (heldBefore(`task:${taskId}`) || heldBefore(`pr:${prKey}`)) reserved.add(groupOf(prKey));

  const rejected: Array<{ hash: string; rule: RowRule }> = [];
  const byRule = Object.fromEntries(ROW_RULES.map((rule) => [rule, 0])) as Record<RowRule, number>;
  const withheld: Record<string, number> = {
    phase_kind: 0, machine_capabilities: 0, planned_tokens: 0,
  };
  const reject = (unit: Unit, rule: RowRule): void => {
    byRule[rule] += 1;
    rejected.push({ hash: keyed(`unit:${unit.prKey}`), rule });
  };

  const accepted = units.flatMap((unit) => {
    // A malformed record cannot be judged by the other rules, so Q8 runs first.
    const broken = unit.poisonedFrom !== undefined
      ? 'Q8'
      : CHECKS.find(([, check]) => check(unit, options, source.asOf))?.[0];
    if (broken) {
      reject(unit, broken);
      return [];
    }
    const label = firstCi(unit.pull, source.asOf, unit.impl[0].ended_at);
    const { decision } = unit.impl[0];
    if (!label || !decision) throw new Error('A rule let an incomplete row through');
    // Before the split, with the longest possible history, so that a row which
    // cannot fit never decides the cut-off.
    const longest = renderMessages(inputOf(unit, LONGEST_HISTORY), label.result);
    if (maxPossibleTokens(longest) > MAX_ROW_TOKENS) {
      reject(unit, 'Q10');
      return [];
    }
    const splitGroup = groupOf(unit.prKey);
    return [{
      unit, label, decision,
      splitGroup,
      groupTime: groupTime.get(splitGroup) ?? source.asOf,
      groupLastCi: groupLastCi.get(splitGroup) ?? source.asOf,
      reserved: reserved.has(splitGroup),
    }];
  });
  const split = splitByTime(accepted, prior?.cutoff);
  // Also without an accepted row, a group from after the cut-off stays unseen.
  const isOpen = (prKey: string): boolean => {
    const group = groupOf(prKey);
    return (
      !reserved.has(group) &&
      (split.cutoff === null || (groupTime.get(group) ?? source.asOf) < split.cutoff)
    );
  };
  const peers = units.filter((unit) => unit.impl.length > 0);
  const trainPeers = peers.filter((unit) => isOpen(unit.prKey));

  const toRows = (items: typeof accepted, visible: readonly Unit[]): LearningRow[] =>
    items
      .flatMap(({ unit, label, decision, splitGroup }) => {
        const [run] = unit.impl;
        const input = inputOf(
          unit,
          historyAt(unit, decision.decided_at, visible.filter((peer) => peer !== unit), options),
        );
        const messages = renderMessages(input, label.result);
        for (const field of ['phase_kind', 'machine_capabilities', 'planned_tokens'] as const)
          if (run[field]?.origin === 'agent') withheld[field] += 1;
        const overlaps = unit.impl.map((item) => item.overlapped);
        const tokens = unit.impl.map((item) => item.tokens);
        const skills = unit.impl.map((item) => item.skills_delivered);
        const record: RowRecord = {
          schema_version: LEARNING_SET_SCHEMA_VERSION,
          profile: 'strict',
          host_version: run.host_version as string,
          decided_at: decision.decided_at,
          group_id: keyed(`pr:${unit.prKey}`),
          task_group_id: run.task_id === null ? null : keyed(`task:${run.task_id}`),
          input,
          lane: run.lane,
          model: run.resolved_model as string,
          selection_source: run.selection_source,
          user_verified_pin: run.user_verified_pin,
          first_ci: label.result,
          implement_runs: unit.impl.length,
          overlapped: overlaps.includes(true) ? true : overlaps.includes(null) ? null : false,
          skill_count: skills.includes(null) ? null : new Set(skills.flat()).size,
          rework: unit.pull?.rework ?? null,
          minutes: minutesOf(unit.impl),
          tokens: tokens.includes(null) ? null : tokens.reduce<number>((sum, n) => sum + (n ?? 0), 0),
          files_changed: unit.pull?.files_changed ?? null,
          lines_changed: unit.pull?.lines_changed ?? null,
        };
        return [{ hash: sha256(canonicalJson(record)), record, messages, splitGroup }];
      })
      .sort(byHash);

  const reservedIds = new Set(reservations?.ids);
  for (const prKey of [...source.starts, ...source.links].map(([key]) => key))
    if (!isOpen(prKey)) reservedIds.add(keyed(`pr:${prKey}`));
  for (const [prKey, taskId] of source.links)
    if (!isOpen(prKey)) reservedIds.add(keyed(`task:${taskId}`));

  const parts = { train: toRows(split.train, trainPeers), heldout: toRows(split.heldout, peers) };
  assertDisjoint(parts);
  const built: BuildResult = deepFreeze({
    cutoff: split.cutoff,
    ...parts,
    reservedIds: [...reservedIds].sort(),
    groupKeyId: groupKeyId(options.groupKey),
    rejected: rejected.sort(byHash),
    counts: {
      units: units.length,
      rejectedByRule: byRule,
      unlinkedRuns: source.runs.filter((run) => run.pr_key === null).length,
      malformedUnlinkedRuns: source.malformedUnlinkedRuns,
      withheldAgentFields: withheld,
      lateGroups: split.lateGroups,
      lateRows: split.lateRows,
    },
  });
  genuine.add(built);
  return built;
}

const byHash = (a: { hash: string }, b: { hash: string }): number => (a.hash < b.hash ? -1 : 1);
