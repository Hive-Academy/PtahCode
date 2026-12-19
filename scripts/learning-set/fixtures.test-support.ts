/** Invented records only. No value comes from a real run. */
import type { Candidate, PullRecord, RunRecord } from './source-schema';

export const HOUR = 3_600_000;
export const T0 = Date.UTC(2030, 0, 1);

export const candidate = (over: Partial<Candidate> = {}): Candidate => ({
  lane: 'lane-a', model: 'model-a', effort: 'medium', context_tokens: 200_000,
  machine_capabilities: ['browser'], limit_state: 'confirmed-room', used_pct: 12.4,
  hours_to_reset: 30.26, billing: 'subscription', ...over,
});

export const run = (n: number, over: Partial<RunRecord> = {}): RunRecord => ({
  kind: 'run', run_id: `run-${n}`, pr_key: `repo#${n}`, task_id: `task-${n}`,
  host_version: '3.0.0',
  phase_kind: { value: 'implement', origin: 'host' },
  machine_capabilities: { value: [], origin: 'host' },
  planned_tokens: { value: 5000, origin: 'host' },
  decision: { decided_at: T0 + n * HOUR, candidates: [candidate()], chosen_index: 0 },
  selection_source: 'model', user_verified_pin: null, decision_model: 'router-x',
  lane: 'lane-a', requested_model: 'model-a', resolved_model: 'model-a',
  started_at: T0 + n * HOUR + 1000, ended_at: T0 + n * HOUR + 601_000,
  failure_class: 'none', tokens: 1000, changed_files: ['src/a.ts'], changed_files_source: 'git',
  overlapped: false, skills_delivered: null, ...over,
});

export const attempt = (
  n: number,
  over: Partial<PullRecord['ci_attempts'][number]> = {},
): PullRecord['ci_attempts'][number] => ({
  commit: 'a'.repeat(40), started_at: T0 + n * HOUR + 700_000,
  completed_at: T0 + n * HOUR + 900_000, result: 'pass', ...over,
});

export const pull = (n: number, over: Partial<PullRecord> = {}): PullRecord => ({
  kind: 'pull', pr_key: `repo#${n}`, ci_attempts: [attempt(n)], changed_code_files: ['src/a.ts'],
  files_changed: 1, lines_changed: 10, rework: 0, ...over,
});

export const toSource = (records: readonly unknown[]): string =>
  [{ kind: 'header', source_schema: 1, as_of: T0 + 1000 * HOUR }, ...records]
    .map((record) => JSON.stringify(record))
    .join('\n');

export const OPTIONS = {
  minHostVersion: '2.2.0', studentModels: ['Qwen4-35B-A3B'], studentLanes: ['intern'],
  groupKey: 'test-key',
};
