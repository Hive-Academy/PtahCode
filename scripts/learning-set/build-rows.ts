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

export const LEARNING_SET_SCHEMA_VERSION = 1;
export const MAX_UNCLAIMED_SHARE = 0.2;
export const ROW_RULES = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7', 'Q8', 'Q9', 'Q10'] as const;
export type RowRule = (typeof ROW_RULES)[number];

/**
 * Sets that may not be built, with the reason. Text written by Claude stays
 * blocked until the provider-terms question has an answer (contract section 9).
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
  readonly labelledAt: number;
}

export interface BuildResult {
  readonly rows: readonly LearningRow[];
  readonly rejected: ReadonlyArray<{ readonly hash: string; readonly rule: RowRule }>;
  readonly counts: {
    readonly units: number;
    readonly rejectedByRule: Readonly<Record<RowRule, number>>;
    readonly unlinkedRuns: number;
    readonly malformedUnlinkedRuns: number;
    readonly withheldAgentFields: Readonly<Record<string, number>>;
    readonly skillsUnknown: number;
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
 * that has both a pass and a fail.
 */
export function firstCi(
  pull: PullRecord | undefined,
  asOf = Number.POSITIVE_INFINITY,
): { result: Target; at: number } | undefined {
  const attempts = (pull?.ci_attempts ?? []).filter((a) => a.started_at <= asOf);
  if (attempts.length === 0) return undefined;
  const start = Math.min(...attempts.map((a) => a.started_at));
  const firsts = attempts.filter((a) => a.started_at === start);
  const first = firsts[0];
  const settled = attempts.filter((a) => a.completed_at !== null && a.completed_at <= asOf);
  if (firsts.length !== 1 || !settled.includes(first)) return undefined;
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
  readonly poisoned: boolean;
}

function unitsOf(source: LearningSetSource): Unit[] {
  const byPr = new Map<string, RunRecord[]>();
  for (const run of source.runs) {
    if (run.pr_key === null) continue;
    byPr.set(run.pr_key, [...(byPr.get(run.pr_key) ?? []), run]);
  }
  return [...new Set([...byPr.keys(), ...source.poisoned])]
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
        poisoned: source.poisoned.has(prKey),
      };
    })
    .filter((unit) => unit.poisoned || unit.impl.length > 0);
}

/** Share of the pull request's code files that no implementing run changed. */
export function unclaimedShare(
  impl: readonly RunRecord[],
  pull: PullRecord | undefined,
): number | undefined {
  const files = new Set(pull?.changed_code_files ?? []);
  if (files.size === 0) return undefined;
  const claimed = new Set<string>();
  for (const run of impl) {
    // Tool-derived lists differ by vendor, so they count as missing.
    if (run.changed_files === null || run.changed_files_source !== 'git') return undefined;
    for (const file of run.changed_files) claimed.add(file);
  }
  return [...files].filter((file) => !claimed.has(file)).length / files.size;
}

function olderThan(value: string, minimum: string): boolean {
  const a = value.split('.').map(Number);
  const b = minimum.split('.').map(Number);
  const at = a.findIndex((part, index) => part !== b[index]);
  return at >= 0 && a[at] < b[at];
}

function isStudent(run: RunRecord, options: BuildOptions): boolean {
  const models = [run.requested_model, run.resolved_model, run.decision_model];
  return (
    options.studentLanes.some((lane) => lane.toLowerCase() === run.lane.toLowerCase()) ||
    options.studentModels.some((part) =>
      models.some((model) => model?.toLowerCase().includes(part.toLowerCase())),
    )
  );
}

const NOT_ABOUT_THE_MODEL: ReadonlyArray<RunRecord['failure_class']> = [
  null, 'user-stop', 'usage-limit', 'auth', 'infrastructure',
];

type Check = (unit: Unit, options: BuildOptions) => boolean;

/** Rules on who did the work. History uses them too. */
const oldHost: Check = ({ impl }, options) =>
  impl.some((run) => run.host_version === null || olderThan(run.host_version, options.minHostVersion));
const mixedWork: Check = ({ impl, pull }) => {
  const models = new Set(impl.map((run) => run.resolved_model).filter((model) => model !== null));
  const share = unclaimedShare(impl, pull);
  return (
    impl.some((run) => run.phase_kind === null) ||
    models.size > 1 ||
    new Set(impl.map((run) => run.lane)).size > 1 ||
    share === undefined ||
    share > MAX_UNCLAIMED_SHARE
  );
};
const unsureModel: Check = ({ impl }) =>
  impl.some(
    (run) =>
      run.resolved_model === null ||
      (run.requested_model !== null && run.requested_model !== run.resolved_model),
  );
const studentRan: Check = ({ all }, options) => all.some((run) => isStudent(run, options));
const stopped: Check = ({ impl }) => impl.some((run) => NOT_ABOUT_THE_MODEL.includes(run.failure_class));

const WHO_DID_IT: readonly Check[] = [oldHost, mixedWork, unsureModel, studentRan, stopped];

const hostValue = <T>(field: { value: T; origin: string } | null): T | null =>
  field?.origin === 'host' ? field.value : null;

const CHECKS: ReadonlyArray<readonly [RowRule, Check]> = [
  // A snapshot from after the start could hold the outcome.
  ['Q1', ({ impl }) => !impl[0].decision || impl[0].decision.decided_at > impl[0].started_at],
  ['Q2', oldHost],
  ['Q3', ({ pull }) => firstCi(pull) === undefined],
  ['Q4', mixedWork],
  [
    'Q5',
    (unit, options) => {
      const [run] = unit.impl;
      const chosen = run.decision?.candidates[run.decision.chosen_index];
      return (
        unsureModel(unit, options) ||
        chosen?.lane !== run.lane ||
        (chosen.model !== null && chosen.model !== run.resolved_model)
      );
    },
  ],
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

/** Results of the same lane and model that were known at the decision time. */
function historyAt(unit: Unit, decidedAt: number, peers: readonly Unit[]): ModelInput['history'] {
  const [run] = unit.impl;
  const earlier = peers.filter(
    (peer) =>
      peer !== unit &&
      peer.impl[0].lane === run.lane &&
      peer.impl[0].resolved_model === run.resolved_model &&
      peer.impl.every((other) => other.ended_at < decidedAt),
  );
  const results = earlier.map((peer) => firstCi(peer.pull, decidedAt - 1)?.result);
  return {
    passes: results.filter((result) => result === 'pass').length,
    fails: results.filter((result) => result === 'fail').length,
    unknowns: results.filter((result) => result === undefined).length,
    median_minutes: median(earlier.map((peer) => minutesOf(peer.impl))),
  };
}

/** Joins pull requests that share a task. Rejected ones still join others. */
function splitGroups(units: readonly Unit[]): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (node: string): string => {
    const up = parent.get(node) ?? node;
    return up === node ? node : find(up);
  };
  for (const { prKey, all } of units)
    for (const { task_id } of all) {
      if (task_id === null) continue;
      const [a, b] = [find(`pr:${prKey}`), find(`task:${task_id}`)].sort();
      parent.set(b, a);
    }
  return new Map(units.map(({ prKey }) => [prKey, find(`pr:${prKey}`)]));
}

export function buildRows(source: LearningSetSource, options: BuildOptions): BuildResult {
  const keyed = (text: string): string =>
    createHmac('sha256', options.groupKey).update(text).digest('hex');
  const units = unitsOf(source);
  const groups = splitGroups(units);
  const peers = units.filter(
    (unit) => !unit.poisoned && !WHO_DID_IT.some((check) => check(unit, options)),
  );
  const rows: LearningRow[] = [];
  const rejected: Array<{ hash: string; rule: RowRule }> = [];
  const byRule = Object.fromEntries(ROW_RULES.map((rule) => [rule, 0])) as Record<RowRule, number>;
  const withheld: Record<string, number> = {
    phase_kind: 0, machine_capabilities: 0, planned_tokens: 0,
  };
  const reject = (unit: Unit, rule: RowRule): void => {
    byRule[rule] += 1;
    rejected.push({ hash: keyed(`unit:${unit.prKey}`), rule });
  };

  for (const unit of units) {
    // A malformed record cannot be judged by the other rules, so Q8 runs first.
    const broken = unit.poisoned ? 'Q8' : CHECKS.find(([, check]) => check(unit, options))?.[0];
    if (broken) {
      reject(unit, broken);
      continue;
    }
    const [run] = unit.impl;
    const label = firstCi(unit.pull);
    const decision = run.decision;
    if (!label || !decision || run.host_version === null || run.resolved_model === null)
      throw new Error('A rule let an incomplete row through');
    const { lane: _lane, model: _model, ...candidate } = decision.candidates[decision.chosen_index];
    const input: ModelInput = {
      phase_kind: hostValue(run.phase_kind),
      machine_capabilities: hostValue(run.machine_capabilities),
      planned_tokens: hostValue(run.planned_tokens),
      candidate,
      history: historyAt(unit, decision.decided_at, peers),
    };
    const messages = renderMessages(input, label.result);
    if (maxPossibleTokens(messages) > MAX_ROW_TOKENS) {
      reject(unit, 'Q10');
      continue;
    }
    for (const field of ['phase_kind', 'machine_capabilities', 'planned_tokens'] as const)
      if (run[field]?.origin === 'agent') withheld[field] += 1;
    const overlaps = unit.impl.map((item) => item.overlapped);
    const tokens = unit.impl.map((item) => item.tokens);
    const skills = unit.impl.map((item) => item.skills_delivered);
    const record: RowRecord = {
      schema_version: LEARNING_SET_SCHEMA_VERSION,
      profile: 'strict',
      host_version: run.host_version,
      decided_at: decision.decided_at,
      group_id: keyed(`pr:${unit.prKey}`),
      task_group_id: run.task_id === null ? null : keyed(`task:${run.task_id}`),
      input,
      lane: run.lane,
      model: run.resolved_model,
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
    rows.push({
      hash: sha256(canonicalJson(record)),
      record,
      messages,
      splitGroup: groups.get(unit.prKey) as string,
      labelledAt: label.at,
    });
  }
  const byHash = (a: { hash: string }, b: { hash: string }): number => (a.hash < b.hash ? -1 : 1);
  return {
    rows: rows.sort(byHash),
    rejected: rejected.sort(byHash),
    counts: {
      units: units.length,
      rejectedByRule: byRule,
      unlinkedRuns: source.runs.filter((run) => run.pr_key === null).length,
      malformedUnlinkedRuns: source.malformedUnlinkedRuns,
      withheldAgentFields: withheld,
      skillsUnknown: rows.filter((row) => row.record.skill_count === null).length,
    },
  };
}
