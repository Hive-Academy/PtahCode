import type {
  LaneOutcomeRecord,
  OutcomeTaskKind,
} from '@ptah-extension/shared';
import type {
  SqliteConnectionService,
  SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { z } from 'zod';
import { normalizeWorkspaceRoot } from '@ptah-extension/shared';

/**
 * One more row than the reader layer's own `READ_LIMIT` (2000), so a reader
 * that slices its result back down to 2000 can tell a capped read from a
 * complete one (`rows.length > 2000`) instead of the cap silently discarding
 * the oldest rows in the window with no signal either side can observe.
 */
export const STORE_READ_LIMIT = 2001;
const WORKSPACE_MATCH = "(? IS NULL OR workspace_root IS NULL OR lower(replace(rtrim(workspace_root, '/\\'), '\\', '/')) = ? OR lower(replace(rtrim(workspace_root, '/\\'), '\\', '/')) LIKE ? ESCAPE '!')";
function workspaceBindings(root?: string | null): readonly [string | null, string | null, string | null] {
  if (root == null) return [null, null, null];
  const normalized = normalizeWorkspaceRoot(root);
  return [normalized, normalized, `${normalized.replace(/[!%_]/g, (value) => `!${value}`)}/%`];
}
import { LaneOutcomeRecordSchema, LaneOutcomeRowSchema } from '../lane-outcome.schema';
import type { LaneOutcomeLogger } from '../lane-outcome-logger';
import { applyOutcomeEffect } from './lane-outcome.store';
import type {
  HeldOutcomeReport,
  LaneOutcomeRouteIdentity,
  LaneOutcomeRow,
  LaneOutcomeStore,
  OutcomeEffectResolver,
} from './lane-outcome.store';

const columns = [
  ['runId', 'run_id'],
  ['executorKind', 'executor_kind'],
  ['laneId', 'lane_id'],
  ['agentId', 'agent_id'],
  ['subagentSessionId', 'subagent_session_id'],
  ['parentSessionId', 'parent_session_id'],
  ['workspaceRoot', 'workspace_root'],
  ['family', 'family'],
  ['provider', 'provider'],
  ['model', 'model'],
  ['role', 'role'],
  ['taskKind', 'task_kind'],
  ['taskKindSource', 'task_kind_source'],
  ['phaseKind', 'phase_kind'],
  ['taskId', 'task_id'],
  ['verdict', 'verdict'],
  ['failureClass', 'failure_class'],
  ['startedAt', 'started_at'],
  ['endedAt', 'ended_at'],
  ['durationMs', 'duration_ms'],
  ['inputTokens', 'input_tokens'],
  ['outputTokens', 'output_tokens'],
  ['costUsd', 'cost_usd'],
  ['routingSource', 'routing_source'],
  ['reviseRounds', 'revise_rounds'],
  ['finalReview', 'final_review'],
  ['deliverablesDeclaredAt', 'deliverables_declared_at'],
  ['modelSource', 'model_source'],
  ['resolvedModel', 'resolved_model'],
  ['resolvedModelProvenance', 'resolved_model_provenance'],
  ['requestedEffort', 'requested_effort'],
  ['effort', 'effort'],
  ['effortSource', 'effort_source'],
  ['effortProvenance', 'effort_provenance'],
  ['effortDisposition', 'effort_disposition'],
  ['resolvedEffort', 'resolved_effort'],
  ['resolvedEffortProvenance', 'resolved_effort_provenance'],
  ['routedModel', 'routed_model'],
  ['routedEffort', 'routed_effort'],
  ['routeId', 'route_id'],
  ['phaseId', 'phase_id'],
  ['decisionModel', 'decision_model'],
  ['proposalConfidence', 'proposal_confidence'],
  ['calibrationTaskType', 'calibration_task_type'],
  ['calibrationDepth', 'calibration_depth'],
  ['proposalTaskType', 'proposal_task_type'],
  ['proposalDepth', 'proposal_depth'],
  ['calibrationProposalConfidence', 'calibration_proposal_confidence'],
  ['limitWindowKind', 'limit_window_kind'],
  ['limitResetAt', 'limit_reset_at'],
  ['hostVersion', 'host_version'],
  ['decisionSnapshotJson', 'decision_snapshot_json'],
  ['phaseKindOrigin', 'phase_kind_origin'],
  ['machineCapabilitiesJson', 'machine_capabilities_json'],
  ['machineCapabilitiesOrigin', 'machine_capabilities_origin'],
  ['plannedTokens', 'planned_tokens'],
  ['plannedTokensOrigin', 'planned_tokens_origin'],
  ['userVerifiedPin', 'user_verified_pin'],
  ['overlapped', 'overlapped'],
  ['baseCommit', 'base_commit'],
  ['headSha', 'head_sha'],
  ['skillsDeliveredJson', 'skills_delivered_json'],
  ['skillDelivery', 'skill_delivery'],
  ['prKey', 'pr_key'],
  ['firstCiCommit', 'first_ci_commit'],
  ['firstCiResult', 'first_ci_result'],
  ['firstCiStartedAt', 'first_ci_started_at'],
  ['firstCiCompletedAt', 'first_ci_completed_at'],
  ['firstCiContradictedAt', 'first_ci_contradicted_at'],
  ['unclaimedShare', 'unclaimed_share'],
  ['filesChanged', 'files_changed'],
  ['linesChanged', 'lines_changed'],
  ['rework', 'rework'],
] as const;
const names = columns.map(([, column]) => column);
const INSERT = `INSERT OR IGNORE INTO lane_outcome_records (${names.join(', ')}, created_at, updated_at) VALUES (${names.map(() => '?').join(', ')}, ?, ?)`;
// Close-out owns first-CI facts. Even a stale full-row patch must leave them untouched.
const updateColumns = columns.filter(([, name]) => name !== 'run_id' && !name.startsWith('first_ci_'));
const UPDATE = `UPDATE lane_outcome_records SET ${updateColumns
  .map(([, name]) => `${name} = ?`)
  .join(', ')}, updated_at = ? WHERE run_id = ?`;

function decodeFlag(value: unknown): boolean | null {
  return value === 1 ? true : value === 0 ? false : null;
}

// The exported SQL snapshot uses snake_case throughout. Arrays keep their order.
function snapshotKeys(value: unknown, rename: (key: string) => string): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [rename(key), item]));
}

function parseJson(raw: string | null, snapshot = false): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw, snapshot ? (_, value: unknown) =>
      snapshotKeys(value, (key) => key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()))
      : undefined);
  } catch {
    // degradation-audit: optional-capability — an unreadable optional fact is unknown. Keep the rest of the outcome.
    return null;
  }
}

function encodeFlag(value: boolean | null): number | null {
  return value === null ? null : Number(value);
}
const SELECT = 'SELECT * FROM lane_outcome_records';
const HeldSchema = z.object({
  report_id: z.string(),
  run_id: z.string(),
  kind: z.enum(['deliverables', 'review', 'budget-stop']),
  payload: z.string(),
  held_at: z.number(),
  expires_at: z.number(),
});

export class SqliteLaneOutcomeStore implements LaneOutcomeStore {
  async listRecent(sinceMs: number, workspaceRoot?: string | null): Promise<readonly LaneOutcomeRow[]> {
    const raw = this.db.prepare(`${SELECT} WHERE ended_at >= ? AND ${WORKSPACE_MATCH} ORDER BY ended_at DESC LIMIT ${STORE_READ_LIMIT}`)
      .all(sinceMs, ...workspaceBindings(workspaceRoot));
    this.warnIfCapped(raw.length);
    return this.decodeMany(raw);
  }
  constructor(
    private readonly connection: SqliteConnectionService,
    private readonly logger: LaneOutcomeLogger,
  ) {}
  private get db(): SqliteDatabase {
    return this.connection.db;
  }

  /**
   * Warns from the raw row count, before `decodeMany` can drop the signal by
   * skipping an invalid row: a read that hit `STORE_READ_LIMIT` is truncated
   * regardless of how many of those rows later decode cleanly (CodeRabbit,
   * PR #1688: decode skips could silently zero out the reader's own
   * `rows.length > READ_LIMIT` truncation check).
   */
  private warnIfCapped(rawLength: number): void {
    if (rawLength >= STORE_READ_LIMIT) {
      this.logger.warn('Outcome store read capped', { count: rawLength });
    }
  }

  private decode(raw: unknown): LaneOutcomeRow | null {
    if (raw === undefined) return null;
    const values = z.record(z.string(), z.unknown()).parse(raw);
    const record: Record<string, unknown> = {};
    for (const [key, column] of columns) record[key] = values[column];
    const row = LaneOutcomeRowSchema.parse({
      ...record,
      userVerifiedPin: decodeFlag(record['userVerifiedPin']),
      overlapped: decodeFlag(record['overlapped']),
      rework: decodeFlag(record['rework']),
      telemetryJoin: 'not-applicable',
      skillsLoaded: null,
      sessionEvidenceClass: null,
    });
    return {
      ...LaneOutcomeRecordSchema.parse({
        ...row,
        decisionSnapshot: parseJson(row.decisionSnapshotJson, true),
        machineCapabilities: parseJson(row.machineCapabilitiesJson),
        skillsDelivered: parseJson(row.skillsDeliveredJson),
      }),
      budgetStopped: values['budget_stopped'] === 1,
    };
  }

  private decodeMany(raw: readonly unknown[]): LaneOutcomeRow[] {
    const result: LaneOutcomeRow[] = [];
    let skipped = 0;
    for (const row of raw) {
      try {
        const decoded = this.decode(row);
        if (decoded) result.push(decoded);
      } catch {
        // degradation-audit: reported - invalid read rows are counted and warned once per query
        skipped++;
      }
    }
    if (skipped) {
      this.logger.warn('Lane outcome rows skipped', {
        count: skipped,
        code: 'ZOD_VALIDATION',
      });
    }
    return result;
  }

  private values(row: z.output<typeof LaneOutcomeRecordSchema>, selected: readonly (typeof columns)[number][] = columns): unknown[] {
    const values = {
      ...row,
      decisionSnapshotJson: row.decisionSnapshot === null ? null :
        JSON.stringify(row.decisionSnapshot, (_, value: unknown) =>
          snapshotKeys(value, (key) => key.replace(/[A-Z]/g, (letter) => '_' + letter.toLowerCase()))),
      machineCapabilitiesJson: row.machineCapabilities === null ? null : JSON.stringify(row.machineCapabilities),
      skillsDeliveredJson: row.skillsDelivered === null ? null : JSON.stringify(row.skillsDelivered),
      userVerifiedPin: encodeFlag(row.userVerifiedPin),
      overlapped: encodeFlag(row.overlapped),
      rework: encodeFlag(row.rework),
    };
    return selected.map(([key]) => values[key] ?? null);
  }

  async insertIfAbsent(input: LaneOutcomeRecord & LaneOutcomeRouteIdentity): Promise<boolean> {
    const row = LaneOutcomeRecordSchema.parse(input);
    const now = Date.now();
    return (
      this.db.prepare(INSERT).run(...this.values(row), now, now).changes > 0
    );
  }

  private heldReport(raw: unknown): HeldOutcomeReport {
    const row = HeldSchema.parse(raw);
    return {
      reportId: row.report_id,
      runId: row.run_id,
      kind: row.kind,
      payload: row.payload,
      heldAt: row.held_at,
      expiresAt: row.expires_at,
    };
  }

  private receiptExists(reportId: string): boolean {
    return (
      this.db
        .prepare(
          'SELECT 1 FROM lane_outcome_report_receipts WHERE report_id = ?',
        )
        .get(reportId) !== undefined
    );
  }

  private applyInTransaction(
    report: HeldOutcomeReport,
    nowMs: number,
    resolve: OutcomeEffectResolver,
  ): 'applied' | 'duplicate' | 'missing' | 'invalid' {
    if (this.receiptExists(report.reportId)) return 'duplicate';
    const current = this.decode(
      this.db
        .prepare('SELECT * FROM lane_outcome_records WHERE run_id = ?')
        .get(report.runId),
    );
    if (!current) return 'missing';
    if (report.kind === 'budget-stop') return 'invalid';
    const effect = resolve(current, report);
    if (effect === null || effect.kind !== report.kind) return 'invalid';
    const updated = LaneOutcomeRecordSchema.parse(
      applyOutcomeEffect(current, effect),
    );
    if (effect.kind === 'review' && effect.verdict === 'revise')
      this.db
        .prepare(
          'UPDATE lane_outcome_records SET revise_rounds = revise_rounds + 1, updated_at = ? WHERE run_id = ?',
        )
        .run(nowMs, report.runId);
    else
      this.db
        .prepare(UPDATE)
        .run(...this.values(updated, updateColumns), nowMs, report.runId);
    this.db
      .prepare(
        'INSERT INTO lane_outcome_report_receipts (report_id, run_id, kind, applied_at) VALUES (?, ?, ?, ?)',
      )
      .run(report.reportId, report.runId, report.kind, nowMs);
    return 'applied';
  }

  async insertStopWithHeldReports(
    input: LaneOutcomeRecord,
    nowMs: number,
    resolve: OutcomeEffectResolver,
  ): Promise<{
    inserted: boolean;
    joined: readonly HeldOutcomeReport[];
    invalid: readonly HeldOutcomeReport[];
    budgetStopped: boolean;
  }> {
    return this.db.transaction(() => {
      const row = LaneOutcomeRecordSchema.parse(input);
      const inserted =
        this.db.prepare(INSERT).run(...this.values(row), nowMs, nowMs).changes >
        0;
      const joined: HeldOutcomeReport[] = [];
      const invalid: HeldOutcomeReport[] = [];
      // See heldReportJoinsRow: an early review held under the bare agent id
      // joins this row and is retargeted to its run id.
      const reports = this.db
        .prepare(
          "SELECT * FROM lane_outcome_held_reports WHERE (run_id = ? OR (run_id = ? AND kind = 'review')) AND expires_at > ? ORDER BY held_at, rowid",
        )
        .all(input.runId, row.agentId, nowMs)
        .map((raw) => ({ ...this.heldReport(raw), runId: input.runId }));
      for (const report of reports) {
        if (report.kind === 'budget-stop')
          this.db
            .prepare(
              'UPDATE lane_outcome_records SET budget_stopped = 1, updated_at = ? WHERE run_id = ?',
            )
            .run(nowMs, input.runId);
        else {
          const result = this.applyInTransaction(report, nowMs, resolve);
          if (result === 'applied') joined.push(report);
          if (result === 'invalid') invalid.push(report);
        }
        this.db
          .prepare('DELETE FROM lane_outcome_held_reports WHERE report_id = ?')
          .run(report.reportId);
      }
      const current = this.decode(
        this.db
          .prepare('SELECT * FROM lane_outcome_records WHERE run_id = ?')
          .get(input.runId),
      );
      if (!current) throw new Error('inserted outcome row unavailable');
      return {
        inserted,
        joined,
        invalid,
        budgetStopped: current.budgetStopped,
      };
    })();
  }

  async applyReportWithReceipt(
    report: HeldOutcomeReport,
    nowMs: number,
    resolve: OutcomeEffectResolver,
  ): Promise<'applied' | 'duplicate' | 'missing' | 'invalid'> {
    return this.db.transaction(() =>
      this.applyInTransaction(report, nowMs, resolve),
    )();
  }

  async markBudgetStopped(
    runId: string,
    nowMs: number,
  ): Promise<'applied' | 'held' | 'duplicate'> {
    return this.db.transaction(() => {
      const current = this.decode(
        this.db
          .prepare('SELECT * FROM lane_outcome_records WHERE run_id = ?')
          .get(runId),
      );
      if (current) {
        if (current.budgetStopped) return 'duplicate';
        this.db
          .prepare(
            'UPDATE lane_outcome_records SET budget_stopped = 1, updated_at = ? WHERE run_id = ?',
          )
          .run(nowMs, runId);
        return 'applied';
      }
      const reportId = `budget-stop:${runId}`;
      const result = this.db
        .prepare(
          'INSERT OR IGNORE INTO lane_outcome_held_reports (report_id, run_id, kind, payload, held_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(reportId, runId, 'budget-stop', '{}', nowMs, nowMs + 86_400_000);
      return result.changes > 0 ? 'held' : 'duplicate';
    })();
  }

  async update(
    runId: string,
    patch: Partial<LaneOutcomeRecord>,
  ): Promise<boolean> {
    return this.db.transaction(() => {
      const current = this.decode(
        this.db.prepare(`${SELECT} WHERE run_id = ?`).get(runId),
      );
      if (!current) return false;
      const row = LaneOutcomeRecordSchema.parse({ ...current, ...patch, runId });
      return (
        this.db
          .prepare(UPDATE)
          .run(...this.values(row, updateColumns), Date.now(), runId).changes > 0
      );
    })();
  }

  async setClassifiedTaskKind(
    runId: string,
    kind: OutcomeTaskKind,
  ): Promise<boolean> {
    return (
      this.db
        .prepare(
          "UPDATE lane_outcome_records SET task_kind = ?, task_kind_source = 'classified', updated_at = ? WHERE run_id = ? AND task_kind IS NULL AND (task_kind_source IS NULL OR task_kind_source = 'unclassified')",
        )
        .run(kind, Date.now(), runId).changes > 0
    );
  }

  async fillMissingSubagentJoin(
    runId: string,
    join: {
      readonly subagentSessionId: string | null;
      readonly parentSessionId: string | null;
      readonly workspaceRoot: string | null;
    },
  ): Promise<boolean> {
    return (
      this.db
        .prepare(
          `UPDATE lane_outcome_records SET
            subagent_session_id = COALESCE(subagent_session_id, ?),
            parent_session_id = COALESCE(parent_session_id, ?),
            workspace_root = COALESCE(workspace_root, ?),
            updated_at = ?
          WHERE run_id = ? AND (
            (subagent_session_id IS NULL AND ? IS NOT NULL) OR
            (parent_session_id IS NULL AND ? IS NOT NULL) OR
            (workspace_root IS NULL AND ? IS NOT NULL)
          )`,
        )
        .run(
          join.subagentSessionId,
          join.parentSessionId,
          join.workspaceRoot,
          Date.now(),
          runId,
          join.subagentSessionId,
          join.parentSessionId,
          join.workspaceRoot,
        ).changes > 0
    );
  }

  async get(runId: string): Promise<LaneOutcomeRow | null> {
    return this.decode(
      this.db.prepare(`${SELECT} WHERE run_id = ?`).get(runId),
    );
  }

  async findLatestByAgent(agentId: string): Promise<LaneOutcomeRow | null> {
    return this.decode(
      this.db
        .prepare(`${SELECT} WHERE agent_id = ? ORDER BY ended_at DESC LIMIT 1`)
        .get(agentId),
    );
  }

  async listByLane(
    laneId: string,
    sinceMs: number,
    workspaceRoot?: string | null,
  ): Promise<readonly LaneOutcomeRow[]> {
    // Legacy null-root rows remain visible until they leave the outcome window.
    const raw = this.db
      .prepare(
        `${SELECT} WHERE lane_id = ? AND ended_at >= ? AND ${WORKSPACE_MATCH} ORDER BY ended_at DESC LIMIT ${STORE_READ_LIMIT}`,
      )
      .all(laneId, sinceMs, ...workspaceBindings(workspaceRoot));
    this.warnIfCapped(raw.length);
    return this.decodeMany(raw);
  }

  async listByRoles(
    slugs: readonly string[],
    sinceMs: number,
    workspaceRoot?: string | null,
  ): Promise<readonly LaneOutcomeRow[]> {
    // Apply the same null-root transition to agent signals.
    if (slugs.length === 0) return [];
    const raw: unknown[] = [];
    for (const slug of slugs) {
      const rowsForSlug = this.db
        .prepare(
           `${SELECT} WHERE role = ? AND ended_at >= ? AND ${WORKSPACE_MATCH} ORDER BY ended_at DESC LIMIT ${STORE_READ_LIMIT}`,
        )
         .all(slug, sinceMs, ...workspaceBindings(workspaceRoot));
      this.warnIfCapped(rowsForSlug.length);
      raw.push(...rowsForSlug);
    }
    return this.decodeMany(raw)
      .sort((a, b) => b.endedAt - a.endedAt)
      .slice(0, STORE_READ_LIMIT);
  }

  async hasReceipt(reportId: string): Promise<boolean> {
    return (
      this.db
        .prepare(
          'SELECT 1 FROM lane_outcome_report_receipts WHERE report_id = ?',
        )
        .get(reportId) !== undefined
    );
  }

  async holdReport(report: HeldOutcomeReport): Promise<boolean> {
    if (report.kind === 'budget-stop') return false;
    this.db
      .prepare('DELETE FROM lane_outcome_held_reports WHERE expires_at <= ?')
      .run(Date.now());
    return (
      this.db
        .prepare(
          'INSERT OR IGNORE INTO lane_outcome_held_reports (report_id, run_id, kind, payload, held_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .run(
          report.reportId,
          report.runId,
          report.kind,
          report.payload,
          report.heldAt,
          report.expiresAt,
        ).changes > 0
    );
  }

  async listHeldReports(nowMs: number): Promise<readonly HeldOutcomeReport[]> {
    return this.db.transaction(() =>
      this.db
        .prepare(
          "SELECT * FROM lane_outcome_held_reports WHERE expires_at > ? AND kind IN ('deliverables', 'review') ORDER BY held_at, rowid",
        )
        .all(nowMs)
        .map((raw) => this.heldReport(raw)),
    )();
  }

  async expireHeldReports(
    nowMs: number,
  ): Promise<readonly HeldOutcomeReport[]> {
    return this.db.transaction(() => {
      const expired = this.db
        .prepare(
          'SELECT * FROM lane_outcome_held_reports WHERE expires_at <= ? ORDER BY held_at, rowid',
        )
        .all(nowMs)
        .map((raw) => this.heldReport(raw));
      this.db
        .prepare('DELETE FROM lane_outcome_held_reports WHERE expires_at <= ?')
        .run(nowMs);
      return expired;
    })();
  }

  async countHeldReports(nowMs: number): Promise<number> {
    const raw = this.db
      .prepare(
        "SELECT COUNT(*) AS count FROM lane_outcome_held_reports WHERE expires_at > ? AND kind IN ('deliverables', 'review')",
      )
      .get(nowMs);
    return z.object({ count: z.number() }).parse(raw).count;
  }

  async hasHeldDeliverables(runId: string, nowMs: number): Promise<boolean> {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM lane_outcome_held_reports WHERE run_id = ? AND kind = 'deliverables' AND expires_at > ? LIMIT 1",
        )
        .get(runId, nowMs) !== undefined
    );
  }

  isPersistent(): boolean {
    return this.connection.isOpen;
  }
}
