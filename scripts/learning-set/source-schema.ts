/**
 * Source interface of the learning-set export (TASK_2026_2544_9f40, contract v1).
 *
 * The recording side (R1, TASK_2026_2554_fc6c) produces these records; this
 * folder only reads them. Source file: JSONL, first line `header`, then `run`
 * and `pull` records in any order. `null` always means "not stored", never
 * "no" and never "failed".
 *
 * Every schema is strict: an unknown key is an error, so a new free-text field
 * cannot reach an export unseen. Error messages name a line, never its content.
 */
import { z } from 'zod';
// Relative: ts-node does not resolve the workspace alias at run time.
import {
  OUTCOME_ROUTING_SOURCES,
  STORED_LANE_FAILURE_CLASSES,
} from '../../libs/shared/src/lib/types/lane-outcome.types';
import {
  MACHINE_CAPABILITIES,
  PHASE_KINDS,
} from '../../libs/shared/src/lib/types/phase-contract.types';

export const SOURCE_SCHEMA_VERSION = 1;

const ms = z.number().int().positive();
const count = z.number().int().nonnegative();
const version = z.string().regex(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/);
export const laneId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
/** `name`, `vendor/name`, `name:tag` or `name[1m]`. Not a drive or deep path. */
export const modelId = z
  .string()
  .max(100)
  .regex(/^[A-Za-z0-9][\w.-]*(?:\/[A-Za-z0-9][\w.-]*)?(?::[\w.-]+)?(?:\[\w+\])?$/);
const key = z.string().min(1).max(200);
/** Repository-relative POSIX path. Read for Q4 only, never exported. */
const repoPath = z
  .string()
  .min(1)
  .max(1000)
  .refine(
    (path) =>
      !/^([/\\~]|[A-Za-z]:)/.test(path) &&
      !path.includes('\\') &&
      path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'),
  );

/** `host`: derived by Ptah code. `agent`: chosen by a model, withheld in `strict`. */
const origin = z.enum(['host', 'agent']);
const withOrigin = <T extends z.ZodType>(value: T) =>
  z.object({ value, origin }).strict().nullable();

export const EFFORTS = ['minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export const CandidateSchema = z
  .object({
    lane: laneId,
    model: modelId.nullable(),
    effort: z.enum(EFFORTS).nullable(),
    context_tokens: count.nullable(),
    machine_capabilities: z.array(z.enum(MACHINE_CAPABILITIES)).nullable(),
    limit_state: z.enum(['at-limit', 'near-limit', 'confirmed-room', 'unknown']),
    used_pct: z.number().min(0).max(100).nullable(),
    hours_to_reset: z.number().min(0).max(10_000).nullable(),
    billing: z.enum(['subscription', 'api-key', 'unknown']),
  })
  .strict();

export const RunSchema = z
  .object({
    kind: z.literal('run'),
    run_id: key,
    /** `<repository>#<number>`. Null: the run has no linked pull request. */
    pr_key: key.nullable(),
    task_id: key.nullable(),
    host_version: version.nullable(),
    phase_kind: withOrigin(z.enum(PHASE_KINDS)),
    /** Closed host list only. The phase files' `requiredCapabilities` are prose. */
    machine_capabilities: withOrigin(z.array(z.enum(MACHINE_CAPABILITIES))),
    /** Size planned before the start. Never the real size. */
    planned_tokens: withOrigin(count),
    decision: z
      .object({
        decided_at: ms,
        candidates: z.array(CandidateSchema).min(1).max(100),
        chosen_index: count,
      })
      .strict()
      .refine((d) => d.chosen_index < d.candidates.length)
      .nullable(),
    selection_source: z.enum(OUTCOME_ROUTING_SOURCES),
    user_verified_pin: z.boolean().nullable(),
    decision_model: modelId.nullable(),
    lane: laneId,
    requested_model: modelId.nullable(),
    resolved_model: modelId.nullable(),
    started_at: ms,
    ended_at: ms,
    /** `none`: ended without a failure. Null: unknown. */
    failure_class: z.enum(['none', ...STORED_LANE_FAILURE_CLASSES]).nullable(),
    tokens: count.nullable(),
    changed_files: z.array(repoPath).nullable(),
    changed_files_source: z.enum(['git', 'tool']).nullable(),
    /** Another non-review run was active in the same worktree. */
    overlapped: z.boolean().nullable(),
    /** `[]` only when the host confirmed none. */
    skills_delivered: z.array(key).nullable(),
  })
  .strict()
  .refine((run) => run.ended_at >= run.started_at)
  .refine((run) => (run.changed_files === null) === (run.changed_files_source === null));

export const PullSchema = z
  .object({
    kind: z.literal('pull'),
    pr_key: key,
    /** Every attempt of the CI workflow, one result for the whole workflow. */
    ci_attempts: z.array(
      z
        .object({
          commit: z.string().regex(/^[0-9a-f]{40}$/),
          started_at: ms,
          completed_at: ms.nullable(),
          result: z.enum(['pass', 'fail', 'cancelled', 'unknown']),
        })
        .strict()
        .refine((a) => a.completed_at === null || a.completed_at >= a.started_at),
    ),
    /** Changed code files of the pull request, from Git. */
    changed_code_files: z.array(repoPath).nullable(),
    files_changed: count.nullable(),
    lines_changed: count.nullable(),
    rework: count.nullable(),
  })
  .strict();

const HeaderSchema = z
  .object({
    kind: z.literal('header'),
    source_schema: z.literal(SOURCE_SCHEMA_VERSION),
    as_of: ms,
  })
  .strict();

export type Candidate = z.infer<typeof CandidateSchema>;
export type RunRecord = z.infer<typeof RunSchema>;
export type PullRecord = z.infer<typeof PullSchema>;

export interface LearningSetSource {
  readonly asOf: number;
  readonly runs: readonly RunRecord[];
  /** Every pull request and task pair, also from records that are dropped. */
  readonly links: ReadonlyArray<readonly [prKey: string, taskId: string]>;
  readonly pulls: ReadonlyMap<string, PullRecord>;
  /** Pull requests with a malformed or contradictory record. Dropped whole (Q8). */
  readonly poisoned: ReadonlySet<string>;
  readonly malformedUnlinkedRuns: number;
}

export class SourceError extends Error {}

const MODEL_KEYS = ['requested_model', 'resolved_model'] as const;

/** A copy without a model never overwrites a known one. Null: contradiction. */
function mergeDuplicate(a: RunRecord, b: RunRecord): RunRecord | null {
  const merged = { ...a };
  for (const name of MODEL_KEYS) {
    if (a[name] !== null && b[name] !== null && a[name] !== b[name]) return null;
    merged[name] = a[name] ?? b[name];
  }
  const rest = (run: RunRecord): string =>
    JSON.stringify({ ...run, requested_model: null, resolved_model: null });
  return rest(a) === rest(b) ? merged : null;
}

export function parseSource(text: string): LearningSetSource {
  const lines = text.split('\n');
  const runs = new Map<string, RunRecord>();
  const pulls = new Map<string, PullRecord>();
  const poisoned = new Set<string>();
  const links: Array<readonly [string, string]> = [];
  let asOf: number | undefined;
  let malformedUnlinkedRuns = 0;

  lines.forEach((line, index) => {
    if (line.trim() === '') return;
    const at = `source line ${index + 1}`;
    let raw: unknown;
    try {
      raw = JSON.parse(line);
    } catch {
      // The engine's message quotes the line, so it must not be passed on.
      throw new SourceError(`${at}: not valid JSON`);
    }
    if (asOf === undefined) {
      const header = HeaderSchema.safeParse(raw);
      if (!header.success) throw new SourceError(`${at}: expected a v1 header`);
      asOf = header.data.as_of;
      return;
    }
    const record = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
    const schema =
      record['kind'] === 'run' ? RunSchema : record['kind'] === 'pull' ? PullSchema : undefined;
    if (!schema) throw new SourceError(`${at}: unknown record kind`);
    const parsed = schema.safeParse(raw);
    const prKey = record['pr_key'];
    const taskId = record['task_id'];
    const linked = typeof prKey === 'string' && prKey !== '';
    if (linked && typeof taskId === 'string') links.push([prKey, taskId]);
    // A run from after the snapshot time is as impossible as a wrong type.
    const usable =
      parsed.success &&
      (parsed.data.kind !== 'run' ||
        Math.max(parsed.data.ended_at, parsed.data.decision?.decided_at ?? 0) <= asOf);
    if (!usable) {
      // Without the task, the split could divide it between both parts.
      if (record['kind'] === 'run' && taskId !== null && typeof taskId !== 'string')
        throw new SourceError(`${at}: malformed run without a readable task_id`);
      if (linked) poisoned.add(prKey);
      else if (prKey === null && record['kind'] === 'run') malformedUnlinkedRuns += 1;
      // Its pull request is unknown, so it could hide a second model anywhere.
      else throw new SourceError(`${at}: malformed record without a readable pr_key`);
      return;
    }
    const value = parsed.data;
    if (value.kind === 'pull') {
      if (pulls.has(value.pr_key)) poisoned.add(value.pr_key);
      pulls.set(value.pr_key, value);
      return;
    }
    const known = runs.get(value.run_id);
    const merged = known ? mergeDuplicate(known, value) : value;
    if (merged) runs.set(value.run_id, merged);
    else for (const prKey of [known?.pr_key, value.pr_key]) if (prKey) poisoned.add(prKey);
  });
  if (asOf === undefined) throw new SourceError('source: no header');
  return { asOf, runs: [...runs.values()], links, pulls, poisoned, malformedUnlinkedRuns };
}
