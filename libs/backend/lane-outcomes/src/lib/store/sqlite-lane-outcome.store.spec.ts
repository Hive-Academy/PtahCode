import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MIGRATIONS, SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import { FILE_BASED_SETTINGS_DEFAULTS, PtahFileSettingsManager } from '@ptah-extension/platform-core';
import { MACHINE_CAPABILITIES, MAX_OUTCOME_EFFORT_LENGTH } from '@ptah-extension/shared';
import { LaneOutcomeRowSchema } from '../lane-outcome.schema';
import {
  hostDeliverablesReportId,
  reportEffectOf,
} from '../write/report-effect';
import type { HeldOutcomeReport } from './lane-outcome.store';
import { SqliteLaneOutcomeStore, STORE_READ_LIMIT } from './sqlite-lane-outcome.store';
import { heldReport, outcomeRow } from './store.test-support';
import { testLogger } from '../write/pipeline.test-support';

type Database = {
  exec(sql: string): void;
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
  };
  close(): void;
};
const DatabaseConstructor = require('better-sqlite3') as new (
  file: string,
) => Database;

function applyMigration(db: Database, version: number): void {
  const migration = MIGRATIONS.find((entry) => entry.version === version);
  if (!migration?.sql) throw new Error(`Missing SQL migration ${version}`);
  db.exec(migration.sql);
}

function fixture(file = ':memory:', migrate = false) {
  const db = new DatabaseConstructor(file);
  if (migrate) {
    for (const version of [54, 64]) {
      applyMigration(db, version);
    }
    // The lane half of migration 0075; its grade half needs skill_task_grades.
    db.exec('ALTER TABLE lane_outcome_records ADD COLUMN phase_kind TEXT;');
    applyMigration(db, 78);
    applyMigration(db, 79);
    applyMigration(db, 85); // lane outcome route identity
    applyMigration(db, 89); // lane outcome limit window kind and reset
  } else db.exec(`
    CREATE TABLE IF NOT EXISTS lane_outcome_records (
      run_id TEXT NOT NULL PRIMARY KEY, executor_kind TEXT NOT NULL,
      lane_id TEXT NOT NULL, agent_id TEXT NOT NULL, family TEXT,
      subagent_session_id TEXT, parent_session_id TEXT, workspace_root TEXT,
      provider TEXT, model TEXT NOT NULL, role TEXT, task_kind TEXT,
      task_kind_source TEXT, phase_kind TEXT,
      task_id TEXT, verdict TEXT NOT NULL, failure_class TEXT,
      budget_stopped INTEGER NOT NULL DEFAULT 0, started_at INTEGER,
      ended_at INTEGER NOT NULL, duration_ms INTEGER, input_tokens INTEGER,
      output_tokens INTEGER, cost_usd REAL, routing_source TEXT NOT NULL,
      revise_rounds INTEGER NOT NULL DEFAULT 0, final_review TEXT,
      deliverables_declared_at INTEGER, model_source TEXT, resolved_model TEXT,
      resolved_model_provenance TEXT, requested_effort TEXT, effort TEXT,
      effort_source TEXT, effort_provenance TEXT, effort_disposition TEXT,
      resolved_effort TEXT, resolved_effort_provenance TEXT, routed_model TEXT,
      routed_effort TEXT, route_id TEXT, phase_id TEXT, decision_model TEXT, proposal_confidence REAL,
      calibration_task_type TEXT, calibration_depth TEXT,
      calibration_proposal_confidence REAL,
      proposal_task_type TEXT, proposal_depth TEXT,
      limit_window_kind TEXT, limit_reset_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lane_outcome_report_receipts (
      report_id TEXT NOT NULL PRIMARY KEY, run_id TEXT NOT NULL,
      kind TEXT NOT NULL, applied_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS lane_outcome_held_reports (
      report_id TEXT NOT NULL PRIMARY KEY, run_id TEXT NOT NULL,
      kind TEXT NOT NULL, payload TEXT NOT NULL,
      held_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
    );
  `);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('lane_outcome_records') WHERE name = 'host_version'").get()) {
    applyMigration(db, 103);
  }
  const connection = Object.create(
    SqliteConnectionService.prototype,
  ) as SqliteConnectionService;
  Object.defineProperty(connection, 'db', { value: db });
  Object.defineProperty(connection, 'isOpen', { value: true });
  const logger = testLogger();
  return { db, store: new SqliteLaneOutcomeStore(connection, logger), logger };
}

/**
 * holdReport prunes with the wall clock, and the fixture holds expire one
 * second after `now`. Freezing only Date keeps a slow run from expiring them.
 */
function freezeDate(nowMs: number): void {
  jest.useFakeTimers({
    now: nowMs,
    doNotFake: [
      'nextTick',
      'queueMicrotask',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'hrtime',
      'performance',
    ],
  });
}

describe('SqliteLaneOutcomeStore', () => {
  it('round-trips run and PR facts, protects CI and defaults legacy fields to null', async () => {
    const { store, db } = fixture(':memory:', true);
    try {
      const facts = {
        hostVersion: '1.2.3',
        decisionSnapshot: {
          decidedAt: 100, chosenIndex: 0,
          candidates: [{
            lane: 'lane', model: 'model', effort: 'high', contextTokens: 8000,
            machineCapabilities: [MACHINE_CAPABILITIES[0]], limitState: 'available',
            usedPct: 25, hoursToReset: 1.5, billing: 'plan', score: 0.8,
          }],
        },
        phaseKindOrigin: 'agent', machineCapabilities: [MACHINE_CAPABILITIES[0]],
        machineCapabilitiesOrigin: 'host', plannedTokens: 400, plannedTokensOrigin: 'agent',
        userVerifiedPin: false, overlapped: true, baseCommit: 'a'.repeat(40), headSha: 'b'.repeat(40),
        skillsDelivered: [], skillDelivery: 'inline', prKey: 'owner/repo#1',
        firstCiCommit: 'c'.repeat(40), firstCiResult: 'fail', firstCiStartedAt: 101,
        firstCiCompletedAt: 102, firstCiContradictedAt: 103, unclaimedShare: 0.2,
        filesChanged: 3, linesChanged: 40, rework: true,
      } as const;
      await store.insertIfAbsent({ ...outcomeRow('facts'), ...facts });
      await store.update('facts', { finalReview: 'approved', firstCiResult: 'pass', firstCiCommit: null });
      await store.insertIfAbsent(outcomeRow('legacy'));
      expect(await store.get('facts')).toMatchObject({ ...facts, finalReview: 'approved' });
      expect(await store.get('legacy')).toMatchObject(
        Object.fromEntries(Object.keys(facts).map((key) => [key, null])),
      );
      expect(db.prepare("SELECT * FROM lane_outcome_records WHERE run_id = 'facts'").get()).toMatchObject({
        user_verified_pin: 0, overlapped: 1, rework: 1, skills_delivered_json: '[]',
        decision_snapshot_json: expect.stringContaining('"chosen_index":0'),
      });
      db.exec("UPDATE lane_outcome_records SET decision_snapshot_json = '{' WHERE run_id = 'facts'");
      expect(await store.get('facts')).toMatchObject({ ...facts, decisionSnapshot: null });
      db.exec(`UPDATE lane_outcome_records SET machine_capabilities_json = '{}',
        skills_delivered_json = '[', rework = 2 WHERE run_id = 'facts'`);
      expect(await store.get('facts')).toMatchObject({
        ...facts, decisionSnapshot: null, machineCapabilities: null, skillsDelivered: null, rework: null,
      });
    } finally {
      db.close();
    }
  });

  const nullCalibration = {
    calibrationTaskType: null,
    calibrationProposalConfidence: null,
    calibrationDepth: null,
    proposalTaskType: null,
    proposalDepth: null,
  };

  it('round-trips populated and omitted calibration fields', async () => {
    const { db, store } = fixture(':memory:', true);
    try {
      const fields = {
        calibrationTaskType: 'implementation',
        calibrationDepth: 'deep',
        calibrationProposalConfidence: 0.25,
        proposalConfidence: 0.75,
        proposalTaskType: 'review',
        proposalDepth: 'shallow',
      };
      await store.insertIfAbsent({ ...outcomeRow('populated'), ...fields });
      expect(await store.get('populated')).toMatchObject(fields);
      expect(db.prepare(`SELECT calibration_task_type, calibration_depth, proposal_task_type,
        proposal_depth FROM lane_outcome_records WHERE run_id = ?`).get('populated')).toEqual({
        calibration_task_type: fields.calibrationTaskType,
        calibration_depth: fields.calibrationDepth,
        proposal_task_type: fields.proposalTaskType,
        proposal_depth: fields.proposalDepth,
      });
      await store.insertIfAbsent(outcomeRow('omitted'));
      expect(await store.get('omitted')).toMatchObject(nullCalibration);
    } finally {
      db.close();
    }
  });

  it('reads legacy null provenance and writes new sources after migrations 0054 and 0064', async () => {
    const { db, store } = fixture(':memory:', true);
    try {
      db.prepare(`INSERT INTO lane_outcome_records
        (run_id, executor_kind, lane_id, agent_id, family, model, verdict,
         ended_at, created_at, updated_at)
        VALUES (?, 'subagent', 'lane', 'old', 'subagent', 'model', 'unverified', 1, 1, 1)`)
        .run('legacy');
      expect((await store.get('legacy'))?.taskKindSource).toBeNull();
      await store.insertIfAbsent({
        ...outcomeRow('fresh'),
        taskKind: 'review',
        taskKindSource: 'mapped',
      });
      expect(await store.get('fresh')).toMatchObject({
        taskKind: 'review',
        taskKindSource: 'mapped',
      });
    } finally {
      db.close();
    }
  });

  it('stores the phase kind and reads a legacy row as null (migration 0075)', async () => {
    const { db, store } = fixture(':memory:', true);
    try {
      db.prepare(`INSERT INTO lane_outcome_records
        (run_id, executor_kind, lane_id, agent_id, family, model, verdict,
         ended_at, created_at, updated_at)
        VALUES (?, 'cli', 'lane', 'old', 'codex', 'model', 'delivered', 1, 1, 1)`)
        .run('legacy-phase');
      expect((await store.get('legacy-phase'))?.phaseKind).toBeNull();
      await store.insertIfAbsent({ ...outcomeRow('phased'), executorKind: 'cli', phaseKind: 'tests' });
      expect((await store.get('phased'))?.phaseKind).toBe('tests');
      expect(db.prepare('SELECT phase_kind FROM lane_outcome_records WHERE run_id = ?')
        .get('phased')).toEqual({ phase_kind: 'tests' });
      await store.update('phased', { failureClass: 'crash' });
      expect((await store.get('phased'))?.phaseKind).toBe('tests');
    } finally {
      db.close();
    }
  });

  it('round-trips the limit window kind and reset time (migration 0089)', async () => {
    const { db, store } = fixture(':memory:', true);
    try {
      const limit = { limitWindowKind: 'weekly_model' as const, limitResetAt: 1_800_000_000_000 };
      await store.insertIfAbsent({ ...outcomeRow('limited'), executorKind: 'cli', failureClass: 'usage-limit', ...limit });
      expect(await store.get('limited')).toMatchObject(limit);
      expect(db.prepare('SELECT limit_window_kind, limit_reset_at FROM lane_outcome_records WHERE run_id = ?')
        .get('limited')).toEqual({ limit_window_kind: 'weekly_model', limit_reset_at: 1_800_000_000_000 });
      await store.update('limited', { reviseRounds: 1 });
      expect(await store.get('limited')).toMatchObject(limit);
      await store.insertIfAbsent(outcomeRow('unlimited'));
      expect(await store.get('unlimited')).toMatchObject({ limitWindowKind: null, limitResetAt: null });
    } finally {
      db.close();
    }
  });

  it('round-trips infrastructure with the verdict and limit window kind', async () => {
    const { db, store } = fixture(':memory:', true);
    try {
      const row = {
        ...outcomeRow('infrastructure'),
        executorKind: 'cli',
        verdict: 'no-deliverable',
        failureClass: 'infrastructure',
        limitWindowKind: 'weekly_model',
      } as const;
      await store.insertIfAbsent(row);
      expect(await store.get(row.runId)).toMatchObject({
        failureClass: row.failureClass,
        verdict: row.verdict,
        limitWindowKind: row.limitWindowKind,
        endedAt: row.endedAt,
      });
    } finally {
      db.close();
    }
  });

  it('reads a pre-0089 row as null and coerces corrupt limit values to null', async () => {
    const db = new DatabaseConstructor(':memory:');
    try {
      for (const version of [54, 64]) applyMigration(db, version);
      db.exec('ALTER TABLE lane_outcome_records ADD COLUMN phase_kind TEXT;');
      for (const version of [78, 79, 85]) applyMigration(db, version);
      db.prepare(`INSERT INTO lane_outcome_records
        (run_id, executor_kind, lane_id, agent_id, family, model, verdict,
         ended_at, created_at, updated_at)
        VALUES (?, 'cli', 'lane', 'old', 'codex', 'model', 'failed', 1, 1, 1)`)
        .run('pre-0089');
      const connection = Object.create(
        SqliteConnectionService.prototype,
      ) as SqliteConnectionService;
      Object.defineProperty(connection, 'db', { value: db });
      Object.defineProperty(connection, 'isOpen', { value: true });
      const store = new SqliteLaneOutcomeStore(connection, testLogger());
      const nullLimit = { limitWindowKind: null, limitResetAt: null };
      // Before the migration the columns are absent from SELECT *.
      expect(await store.get('pre-0089')).toMatchObject(nullLimit);

      applyMigration(db, 89);
      expect(await store.get('pre-0089')).toMatchObject(nullLimit);

      db.prepare(`INSERT INTO lane_outcome_records
        (run_id, executor_kind, lane_id, agent_id, family, model, verdict,
         ended_at, created_at, updated_at, limit_window_kind, limit_reset_at)
        VALUES (?, 'cli', 'lane', 'old', 'codex', 'model', 'failed', 1, 1, 1, ?, ?)`)
        .run('corrupt', 'fortnightly', -5);
      expect(await store.get('corrupt')).toMatchObject({ runId: 'corrupt', ...nullLimit });
    } finally {
      db.close();
    }
  });

  it('reopens a database migrated through 0085 and reads and writes outcomes with spawn routing off', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lane-outcome-routing-off-'));
    const file = join(dir, 'outcomes.sqlite');
    const logger = testLogger() as ConstructorParameters<typeof SqliteConnectionService>[1];
    const first = new SqliteConnectionService(file, logger);
    const reopened = new SqliteConnectionService(file, logger);
    first.configure({ vecPathResolver: null });
    reopened.configure({ vecPathResolver: null });
    try {
      await first.openAndMigrate();
      expect(first.db.prepare('SELECT version FROM schema_migrations WHERE version = 85').get())
        .toEqual({ version: 85 });
      const override = { routeId: 'original-route', phaseId: 'original-phase', routingSource: 'pin' } as const;
      const enabledStore = new SqliteLaneOutcomeStore(first, logger);
      await enabledStore.insertIfAbsent({ ...outcomeRow('verified-override'), executorKind: 'cli', ...override });
      await enabledStore.insertIfAbsent({ ...outcomeRow('synthetic-pin'), executorKind: 'cli', routingSource: 'pin' });
      first.close();

      const key = 'agentOrchestration.spawnRoutingPolicy';
      await new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS, dir).set(key, 'off');
      expect(new PtahFileSettingsManager(FILE_BASED_SETTINGS_DEFAULTS, dir).get(key)).toBe('off');
      await reopened.openAndMigrate();
      const store = new SqliteLaneOutcomeStore(reopened, logger);
      await store.update('verified-override', { failureClass: 'crash' });
      const now = Date.now();
      const report = {
        ...heldReport(83, now),
        runId: 'verified-override',
        payload: JSON.stringify({ checks: [], routingSource: 'ranking' }),
      };
      expect(await store.applyReportWithReceipt(report, now, reportEffectOf)).toBe('applied');
      expect(await store.get('verified-override')).toMatchObject({ ...override, failureClass: 'crash' });
      await store.insertIfAbsent({ ...outcomeRow('while-off'), executorKind: 'cli', routingSource: 'pin' });
      for (const runId of ['synthetic-pin', 'while-off']) {
        expect(await store.get(runId)).toMatchObject({
          routingSource: 'pin', routeId: null, phaseId: null,
        });
      }
    } finally {
      first.close();
      reopened.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('round-trips all 14 choice-key fields and decodes pre-0078 rows as null (migration 0078)', async () => {
    const db = new DatabaseConstructor(':memory:');
    try {
      for (const version of [54, 64]) {
        applyMigration(db, version);
      }
      db.exec('ALTER TABLE lane_outcome_records ADD COLUMN phase_kind TEXT;');
      // Insert a pre-0078 row before applying migration 0078.
      db.prepare(`INSERT INTO lane_outcome_records
        (run_id, executor_kind, lane_id, agent_id, family, model, verdict,
         ended_at, created_at, updated_at)
        VALUES ('pre-0078', 'cli', 'claude-code', 'old', 'claude', 'claude-sonnet-4-6', 'delivered', 1, 1, 1)`)
        .run();

      applyMigration(db, 78);
      applyMigration(db, 79);
      applyMigration(db, 85);
      applyMigration(db, 89);
      applyMigration(db, 103);

      const connection = Object.create(
        SqliteConnectionService.prototype,
      ) as SqliteConnectionService;
      Object.defineProperty(connection, 'db', { value: db });
      Object.defineProperty(connection, 'isOpen', { value: true });
      const store = new SqliteLaneOutcomeStore(connection, testLogger());

      const nullChoiceKeys = {
        modelSource: null,
        resolvedModel: null,
        resolvedModelProvenance: null,
        requestedEffort: null,
        effort: null,
        effortSource: null,
        effortProvenance: null,
        effortDisposition: null,
        resolvedEffort: null,
        resolvedEffortProvenance: null,
        routedModel: null,
        routedEffort: null,
        decisionModel: null,
        proposalConfidence: null,
      };
      expect(await store.get('pre-0078')).toMatchObject({ ...nullChoiceKeys, routeId: null, phaseId: null });
      expect(await store.get('pre-0078')).toMatchObject(nullCalibration);

      const choiceKeys = {
        modelSource: 'route' as const,
        resolvedModel: 'claude-sonnet-4-6',
        resolvedModelProvenance: 'native' as const,
        requestedEffort: 'high',
        effort: 'high',
        effortSource: 'route' as const,
        effortProvenance: 'native' as const,
        effortDisposition: 'native-match' as const,
        resolvedEffort: 'high',
        resolvedEffortProvenance: 'native' as const,
        routedModel: 'claude-sonnet-4-6',
        routedEffort: 'high',
        decisionModel: 'anthropic:claude-haiku-4-5',
        proposalConfidence: 0.875,
      };
      await store.insertIfAbsent({
        ...outcomeRow('choice-full'),
        executorKind: 'cli',
        ...choiceKeys,
      });
      expect(await store.get('choice-full')).toMatchObject(choiceKeys);
      expect(
        db
          .prepare(
            `SELECT model_source, resolved_model, resolved_model_provenance,
                    requested_effort, effort, effort_source, effort_provenance,
                    effort_disposition, resolved_effort, resolved_effort_provenance,
                    routed_model, routed_effort, decision_model, proposal_confidence
             FROM lane_outcome_records WHERE run_id = ?`,
          )
          .get('choice-full'),
      ).toEqual({
        model_source: 'route',
        resolved_model: 'claude-sonnet-4-6',
        resolved_model_provenance: 'native',
        requested_effort: 'high',
        effort: 'high',
        effort_source: 'route',
        effort_provenance: 'native',
        effort_disposition: 'native-match',
        resolved_effort: 'high',
        resolved_effort_provenance: 'native',
        routed_model: 'claude-sonnet-4-6',
        routed_effort: 'high',
        decision_model: 'anthropic:claude-haiku-4-5',
        proposal_confidence: 0.875,
      });

      await store.update('choice-full', { failureClass: 'crash' });
      expect(await store.get('choice-full')).toMatchObject({
        ...choiceKeys,
        failureClass: 'crash',
      });

      await store.insertIfAbsent({
        ...outcomeRow('choice-zero-confidence'),
        proposalConfidence: 0,
      });
      expect((await store.get('choice-zero-confidence'))?.proposalConfidence).toBe(0);

      // Old JSON-shaped rows (without the 14 properties) default to null.
      expect(LaneOutcomeRowSchema.parse(outcomeRow('old-json'))).toMatchObject(
        nullChoiceKeys,
      );
    } finally {
      db.close();
    }
  });

  it('enforces choice-key schema bounds and native-only resolved provenance', () => {
    const base = outcomeRow('schema-check');
    expect(
      LaneOutcomeRowSchema.safeParse({
        ...base,
        resolvedModel: 'm'.repeat(200),
        routedModel: 'm'.repeat(200),
        requestedEffort: 'e'.repeat(MAX_OUTCOME_EFFORT_LENGTH),
        effort: 'e'.repeat(MAX_OUTCOME_EFFORT_LENGTH),
        resolvedEffort: 'e'.repeat(MAX_OUTCOME_EFFORT_LENGTH),
        routedEffort: 'e'.repeat(MAX_OUTCOME_EFFORT_LENGTH),
        decisionModel: 'd'.repeat(128),
        proposalConfidence: 1,
      }).success,
    ).toBe(true);

    const invalidCases: Record<string, unknown>[] = [
      { resolvedModel: '' },
      { resolvedModel: 'm'.repeat(201) },
      { routedModel: '' },
      { routedModel: 'm'.repeat(201) },
      { resolvedModelProvenance: 'ptah-fallback' },
      { resolvedEffortProvenance: 'ptah-fallback' },
      { requestedEffort: '' },
      { requestedEffort: 'e'.repeat(MAX_OUTCOME_EFFORT_LENGTH + 1) },
      { effort: '' },
      { effort: 'e'.repeat(MAX_OUTCOME_EFFORT_LENGTH + 1) },
      { resolvedEffort: '' },
      { resolvedEffort: 'e'.repeat(MAX_OUTCOME_EFFORT_LENGTH + 1) },
      { routedEffort: '' },
      { routedEffort: 'e'.repeat(MAX_OUTCOME_EFFORT_LENGTH + 1) },
      { decisionModel: 'd'.repeat(129) },
      { proposalConfidence: -0.01 },
      { proposalConfidence: 1.01 },
      { calibrationProposalConfidence: -0.01 },
      { calibrationProposalConfidence: 1.01 },
    ];
    for (const bad of invalidCases) {
      expect(LaneOutcomeRowSchema.safeParse({ ...base, ...bad }).success).toBe(
        false,
      );
    }
  });

  it.each(['', '  '])('reads a blank decision model %j as unattributed', (decisionModel) => {
    const row = LaneOutcomeRowSchema.parse({ ...outcomeRow('blank-decision-model'), decisionModel });
    expect(row.decisionModel).toBeNull();
  });

  it('round-trips provenance and guards classification', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent({
        ...outcomeRow('pending'),
        taskKind: null,
        taskKindSource: 'unclassified',
      });
      expect((await store.get('pending'))?.taskKindSource).toBe('unclassified');
      expect(await store.setClassifiedTaskKind('missing', 'review')).toBe(false);
      expect(await store.setClassifiedTaskKind('pending', 'implement')).toBe(true);
      expect(await store.get('pending')).toMatchObject({
        taskKind: 'implement',
        taskKindSource: 'classified',
      });
      expect(await store.setClassifiedTaskKind('pending', 'review')).toBe(false);
      await store.insertIfAbsent({
        ...outcomeRow('explicit'),
        taskKind: 'review',
        taskKindSource: 'explicit',
      });
      expect(await store.setClassifiedTaskKind('explicit', 'implement')).toBe(false);
      expect(await store.get('explicit')).toMatchObject({
        taskKind: 'review',
        taskKindSource: 'explicit',
      });
      await store.insertIfAbsent({
        ...outcomeRow('protected'),
        taskKind: null,
        taskKindSource: 'mapped',
      });
      expect(await store.setClassifiedTaskKind('protected', 'implement')).toBe(false);
      expect((await store.get('protected'))?.taskKindSource).toBe('mapped');
    } finally {
      db.close();
    }
  });

  it('enriches null join columns without replacing prior evidence', async () => {
    const { db, store } = fixture();
    try {
      const join = {
        subagentSessionId: 'replacement',
        parentSessionId: 'parent',
        workspaceRoot: '/workspace',
      };
      expect(await store.fillMissingSubagentJoin('missing', join)).toBe(false);
      await store.insertIfAbsent({
        ...outcomeRow('joined'),
        subagentSessionId: 'original',
        parentSessionId: null,
        workspaceRoot: null,
      });
      expect(await store.fillMissingSubagentJoin('joined', join)).toBe(true);
      expect(await store.get('joined')).toMatchObject({
        subagentSessionId: 'original',
        parentSessionId: 'parent',
        workspaceRoot: '/workspace',
      });
      expect(await store.fillMissingSubagentJoin('joined', join)).toBe(false);
    } finally {
      db.close();
    }
  });

  it('scopes lane and role reads while retaining null-root history', async () => {
    const { db, store } = fixture();
    try {
      for (const [id, root] of [['same', '/ws'], ['other', '/other'], ['legacy', null]] as const) {
        await store.insertIfAbsent({ ...outcomeRow(id), laneId: 'lane', role: 'backend-developer', workspaceRoot: root });
      }
      expect((await store.listByLane('lane', 0, '/ws')).map((row) => row.runId).sort()).toEqual(['legacy', 'same']);
      expect((await store.listByRoles(['backend-developer'], 0, '/ws')).map((row) => row.runId).sort()).toEqual(['legacy', 'same']);
    } finally {
      db.close();
    }
  });
  it('matches normalized worktree paths without crossing a workspace prefix', async () => {
    const { db, store } = fixture();
    try {
      for (const [id, root] of [['root', 'D:\\Repo\\'], ['worktree', 'd:/repo/.claude-worktrees/task'], ['other', 'd:/repository'], ['wildcard', 'd:/repX']] as const) {
        await store.insertIfAbsent({ ...outcomeRow(id), laneId: 'lane', workspaceRoot: root });
      }
      expect((await store.listByLane('lane', 0, 'D:/REPO/')).map((row) => row.runId).sort()).toEqual(['root', 'worktree']);
      expect((await store.listRecent(0, 'd:/repo')).map((row) => row.runId).sort()).toEqual(['root', 'worktree']);
    } finally { db.close(); }
  });

  it('returns one row past the reader cap (2,001) so a capped read is detectable, not silently dropped', async () => {
    const { db, store } = fixture();
    try {
      const total = STORE_READ_LIMIT + 5;
      const endedAt = Date.now();
      for (let i = 0; i < total; i += 1) {
        await store.insertIfAbsent({
          ...outcomeRow(`row-${i}`),
          laneId: 'lane',
          role: 'backend-developer',
          endedAt,
        });
      }
      // Hardcoded, not `STORE_READ_LIMIT`: a regression of the constant back
      // to 2000 must fail this test, not pass it trivially.
      expect(await store.listByLane('lane', 0)).toHaveLength(2001);
      expect(await store.listRecent(0)).toHaveLength(2001);
      expect(
        await store.listByRoles(['backend-developer'], 0),
      ).toHaveLength(2001);
    } finally {
      db.close();
    }
  }, 30_000);

  it('still signals a capped read when a decode skip would otherwise hide it (CodeRabbit, PR #1688)', async () => {
    const { db, store, logger } = fixture();
    try {
      const total = STORE_READ_LIMIT + 5;
      const endedAt = Date.now();
      for (let i = 0; i < total; i += 1) {
        await store.insertIfAbsent({
          ...outcomeRow(`capped-${i}`),
          laneId: 'lane',
          // The corrupted row sorts first (newest), guaranteeing it lands
          // inside the LIMIT window regardless of tie-break order.
          endedAt: i === 0 ? endedAt + 1 : endedAt,
        });
      }
      // Corrupt the newest row so decoding drops it: the raw SQL read still
      // hit STORE_READ_LIMIT, but the decoded array would fall to 2000 or
      // below without the fix, hiding the truncation from the reader's own
      // `rows.length > READ_LIMIT` check.
      db.prepare(
        'UPDATE lane_outcome_records SET verdict = ? WHERE run_id = ?',
      ).run('unknown-verdict', 'capped-0');
      const rows = await store.listByLane('lane', 0);
      expect(rows.length).toBeLessThanOrEqual(2000);
      expect(logger.warn).toHaveBeenCalledWith('Outcome store read capped', {
        count: STORE_READ_LIMIT,
      });
    } finally {
      db.close();
    }
  }, 30_000);

  it('skips invalid rows in lane and role reads with one warning per read', async () => {
    const { db, store, logger } = fixture();
    try {
      const row = {
        ...outcomeRow('subagent:valid'),
        role: 'backend-developer',
      };
      await store.insertIfAbsent(row);
      db.prepare(
        'UPDATE lane_outcome_records SET verdict = ? WHERE run_id = ?',
      ).run('unknown-verdict', row.runId);
      await store.insertIfAbsent({
        ...outcomeRow('subagent:good'),
        role: 'backend-developer',
      });
      expect(
        (await store.listByLane('subagent', 0)).map((item) => item.runId),
      ).toEqual(['subagent:good']);
      expect(
        (await store.listByRoles(['backend-developer'], 0)).map(
          (item) => item.runId,
        ),
      ).toEqual(['subagent:good']);
      expect(logger.warn).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalledWith('Lane outcome rows skipped', {
        count: 1,
        code: 'ZOD_VALIDATION',
      });
    } finally {
      db.close();
    }
  });
  it('keeps a concurrent patch and revise receipt', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent(outcomeRow('subagent:atomic'));
      const report = {
        ...heldReport(301, Date.now()),
        runId: 'subagent:atomic',
        kind: 'review' as const,
        payload: '{"verdict":"revise"}',
      };
      await Promise.all([
        store.update('subagent:atomic', { failureClass: 'crash' }),
        store.applyReportWithReceipt(report, Date.now(), reportEffectOf),
      ]);
      expect(await store.get('subagent:atomic')).toMatchObject({
        failureClass: 'crash',
        reviseRounds: 1,
      });
      expect(await store.hasReceipt(report.reportId)).toBe(true);
    } finally {
      db.close();
    }
  });

  it('preserves failed lane verdict when deliverables arrive', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent({
        ...outcomeRow('lane:failed'),
        executorKind: 'cli',
        laneId: 'lane',
        verdict: 'failed',
        failureClass: 'crash',
      });
      const report = { ...heldReport(302, Date.now()), runId: 'lane:failed' };
      expect(
        await store.applyReportWithReceipt(report, Date.now(), reportEffectOf),
      ).toBe('applied');
      expect(await store.get('lane:failed')).toMatchObject({
        verdict: 'failed',
        failureClass: 'crash',
      });
      expect(await store.hasReceipt(report.reportId)).toBe(true);
    } finally {
      db.close();
    }
  });
  it('round-trips subagent session identifiers', async () => {
    const { db, store } = fixture();
    try {
      const row = {
        ...outcomeRow('subagent:session'),
        subagentSessionId: 'session',
        parentSessionId: 'parent',
        workspaceRoot: '/workspace',
      };
      await store.insertIfAbsent(row);
      expect(await store.get(row.runId)).toMatchObject({
        subagentSessionId: 'session',
        parentSessionId: 'parent',
        workspaceRoot: '/workspace',
      });
    } finally {
      db.close();
    }
  });
  it('joins in held order with receipts and replay no-op', async () => {
    const { db, store } = fixture();
    try {
      const now = Date.now();
      await store.holdReport({
        ...heldReport(2, now),
        kind: 'review',
        payload: '{"verdict":"revise"}',
        heldAt: now,
      });
      await store.holdReport(heldReport(1, now));
      await store.holdReport({
        ...heldReport(3, now),
        heldAt: now + 1,
        payload: '{',
      });
      const first = await store.insertStopWithHeldReports(
        { ...outcomeRow('subagent:a'), startedAt: now - 2000 },
        now,
        reportEffectOf,
      );
      expect(first.joined.map((r) => r.reportId)).toEqual([
        'report-1',
        'report-2',
      ]);
      expect(first.invalid.map((r) => r.reportId)).toEqual(['report-3']);
      expect(await store.get('subagent:a')).toMatchObject({
        verdict: 'delivered',
        reviseRounds: 1,
      });
      expect(await store.hasReceipt('report-1')).toBe(true);
      expect(await store.hasReceipt('report-2')).toBe(true);
      expect(
        (
          await store.insertStopWithHeldReports(
            outcomeRow('subagent:a'),
            now,
            reportEffectOf,
          )
        ).joined,
      ).toEqual([]);
      expect((await store.get('subagent:a'))?.reviseRounds).toBe(1);
    } finally {
      db.close();
    }
  });

  it('rolls back insert and held walk when resolver throws midway', async () => {
    const { db, store } = fixture();
    try {
      const now = Date.now();
      await store.holdReport(heldReport(1, now));
      await store.holdReport(heldReport(2, now));
      let calls = 0;
      await expect(
        store.insertStopWithHeldReports(
          outcomeRow('subagent:a'),
          now,
          (row, report) => {
            if (++calls === 2) throw new Error('fault');
            return reportEffectOf(row, report);
          },
        ),
      ).rejects.toThrow('fault');
      expect(await store.get('subagent:a')).toBeNull();
      expect(await store.listHeldReports(now)).toHaveLength(2);
      expect(await store.hasReceipt('report-1')).toBe(false);
    } finally {
      db.close();
    }
  });

  it('returns missing, invalid and duplicate without writes; revise once', async () => {
    const { db, store } = fixture();
    try {
      const now = Date.now();
      const review = {
        ...heldReport(3, now),
        kind: 'review' as const,
        payload: '{"verdict":"revise"}',
      };
      expect(
        await store.applyReportWithReceipt(review, now, reportEffectOf),
      ).toBe('missing');
      await store.insertIfAbsent(outcomeRow('subagent:a'));
      expect(
        await store.applyReportWithReceipt(
          { ...review, payload: '{' },
          now,
          reportEffectOf,
        ),
      ).toBe('invalid');
      expect(await store.hasReceipt('report-3')).toBe(false);
      expect(
        await store.applyReportWithReceipt(review, now, reportEffectOf),
      ).toBe('applied');
      expect(
        await store.applyReportWithReceipt(review, now, reportEffectOf),
      ).toBe('duplicate');
      expect((await store.get('subagent:a'))?.reviseRounds).toBe(1);
    } finally {
      db.close();
    }
  });

  it('applies budget marker before insert and flag after insert, excluding markers', async () => {
    const { db, store } = fixture();
    try {
      const now = Date.now();
      expect(await store.markBudgetStopped('subagent:a', now)).toBe('held');
      expect(await store.markBudgetStopped('subagent:a', now)).toBe(
        'duplicate',
      );
      expect(await store.countHeldReports(now)).toBe(0);
      expect(await store.hasHeldDeliverables('subagent:a', now)).toBe(false);
      expect(await store.listHeldReports(now)).toEqual([]);
      expect(
        (
          await store.insertStopWithHeldReports(
            outcomeRow('subagent:a'),
            now,
            reportEffectOf,
          )
        ).budgetStopped,
      ).toBe(true);
      expect((await store.get('subagent:a'))?.budgetStopped).toBe(true);
      await store.insertIfAbsent(outcomeRow('b'));
      expect(await store.markBudgetStopped('b', now)).toBe('applied');
      expect((await store.get('b'))?.budgetStopped).toBe(true);
    } finally {
      db.close();
    }
  });

  it('lists non-destructively, expires reports with markers and keeps 497 plus one', async () => {
    const { db, store } = fixture();
    try {
      const now = Date.now();
      freezeDate(now);
      for (let i = 0; i < 500; i++)
        await store.holdReport(heldReport(i, now, i < 3));
      expect(await store.countHeldReports(now)).toBe(497);
      await store.holdReport(heldReport(500, now));
      expect(await store.countHeldReports(now)).toBe(498);
      expect(
        (await store.listHeldReports(now)).some(
          (r) => r.reportId === 'report-0',
        ),
      ).toBe(false);
      expect(await store.listHeldReports(now)).toHaveLength(498);
      expect(await store.listHeldReports(now)).toHaveLength(498);
      await store.markBudgetStopped('marker', now);
      const expired = await store.expireHeldReports(now + 86_400_001);
      expect(expired).toHaveLength(499);
      expect(expired.some((r) => r.kind === 'budget-stop')).toBe(true);
    } finally {
      jest.useRealTimers();
      db.close();
    }
  });

  it('reopens a file with held reports and a budget marker', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lane-outcome-'));
    const file = join(dir, 'outcomes.sqlite');
    try {
      const now = Date.now();
      const first = fixture(file);
      await first.store.holdReport(heldReport(1, now));
      await first.store.markBudgetStopped('subagent:a', now);
      first.db.close();
      const reopened = fixture(file);
      try {
        expect(await reopened.store.listHeldReports(now)).toHaveLength(1);
        expect(
          (
            await reopened.store.insertStopWithHeldReports(
              outcomeRow('subagent:a'),
              now,
              reportEffectOf,
            )
          ).budgetStopped,
        ).toBe(true);
        expect(await reopened.store.hasReceipt('report-1')).toBe(true);
      } finally {
        reopened.db.close();
      }
      expect(existsSync(file)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('SqliteLaneOutcomeStore host-observed deliverables', () => {
  const runId = 'subagent:host';
  const deliverables = (
    reportId: string,
    payload: Record<string, unknown>,
    heldAt: number,
  ): HeldOutcomeReport => ({
    reportId,
    runId,
    kind: 'deliverables',
    payload: JSON.stringify(payload),
    heldAt,
    expiresAt: heldAt + 60_000,
  });
  const missing = [{ exists: false, bytes: 0, mtimeMs: null }];
  const written = [{ exists: true, bytes: 3, mtimeMs: null }];
  const host = (heldAt: number) =>
    deliverables(
      hostDeliverablesReportId(runId),
      { checks: missing, origin: 'host' },
      heldAt,
    );
  const explicit = (heldAt: number) =>
    deliverables('explicit-1', { checks: written }, heldAt);
  const receiptCount = (db: ReturnType<typeof fixture>['db'], id: string) =>
    (
      db
        .prepare(
          'SELECT COUNT(*) AS n FROM lane_outcome_report_receipts WHERE report_id = ?',
        )
        .get(id) as { n: number }
    ).n;

  it('applies a host report to an undeclared row', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent(outcomeRow(runId));
      const now = Date.now();
      expect(
        await store.applyReportWithReceipt(host(now), now, reportEffectOf),
      ).toBe('applied');
      expect(await store.get(runId)).toMatchObject({
        verdict: 'no-deliverable',
        deliverablesDeclaredAt: now,
      });
    } finally {
      db.close();
    }
  });

  it('lets an explicit report after a host report set the verdict', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent(outcomeRow(runId));
      const now = Date.now();
      await store.applyReportWithReceipt(host(now), now, reportEffectOf);
      expect(
        await store.applyReportWithReceipt(
          explicit(now + 1),
          now + 1,
          reportEffectOf,
        ),
      ).toBe('applied');
      expect((await store.get(runId))?.verdict).toBe('delivered');
    } finally {
      db.close();
    }
  });

  it('leaves an explicitly declared row unchanged on a later host report', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent(outcomeRow(runId));
      const now = Date.now();
      await store.applyReportWithReceipt(explicit(now), now, reportEffectOf);
      const before = await store.get(runId);
      await store.applyReportWithReceipt(
        host(now + 1),
        now + 1,
        reportEffectOf,
      );
      expect(await store.get(runId)).toEqual(before);
      expect(before?.verdict).toBe('delivered');
    } finally {
      db.close();
    }
  });

  it('keeps an explicit report held before the stop over the host report', async () => {
    const { db, store } = fixture();
    try {
      const now = Date.now();
      await store.holdReport(explicit(now - 10));
      const stop = await store.insertStopWithHeldReports(
        outcomeRow(runId),
        now,
        reportEffectOf,
      );
      expect(stop.joined.map((r) => r.reportId)).toEqual(['explicit-1']);
      await store.applyReportWithReceipt(
        host(now + 1),
        now + 1,
        reportEffectOf,
      );
      expect((await store.get(runId))?.verdict).toBe('delivered');
    } finally {
      db.close();
    }
  });

  it('joins a host report held before insert, then yields to a later explicit one', async () => {
    const { db, store } = fixture();
    try {
      const now = Date.now();
      await store.holdReport(host(now - 10));
      const stop = await store.insertStopWithHeldReports(
        outcomeRow(runId),
        now,
        reportEffectOf,
      );
      expect(stop.joined.map((r) => r.reportId)).toEqual([
        hostDeliverablesReportId(runId),
      ]);
      expect((await store.get(runId))?.verdict).toBe('no-deliverable');
      await store.applyReportWithReceipt(
        explicit(now + 1),
        now + 1,
        reportEffectOf,
      );
      expect((await store.get(runId))?.verdict).toBe('delivered');
    } finally {
      db.close();
    }
  });

  it('keeps a classified failed verdict on a host report and still receipts it', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent({
        ...outcomeRow(runId),
        verdict: 'failed',
        failureClass: 'timeout',
      });
      const before = await store.get(runId);
      const now = Date.now();
      const hostWritten = deliverables(
        hostDeliverablesReportId(runId),
        { checks: written, origin: 'host' },
        now,
      );
      expect(
        await store.applyReportWithReceipt(hostWritten, now, reportEffectOf),
      ).toBe('applied');
      expect(await store.get(runId)).toEqual(before);
      expect(receiptCount(db, hostDeliverablesReportId(runId))).toBe(1);
      // An explicit report keeps its current behaviour on a subagent row.
      await store.applyReportWithReceipt(
        explicit(now + 1),
        now + 1,
        reportEffectOf,
      );
      expect((await store.get(runId))?.verdict).toBe('delivered');
    } finally {
      db.close();
    }
  });

  it('receipts a repeated host report once', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent(outcomeRow(runId));
      const now = Date.now();
      expect(
        await store.applyReportWithReceipt(host(now), now, reportEffectOf),
      ).toBe('applied');
      expect(
        await store.applyReportWithReceipt(
          host(now + 1),
          now + 1,
          reportEffectOf,
        ),
      ).toBe('duplicate');
      expect(receiptCount(db, hostDeliverablesReportId(runId))).toBe(1);
    } finally {
      db.close();
    }
  });

  it('rejects an unknown origin without writing', async () => {
    const { db, store } = fixture();
    try {
      await store.insertIfAbsent(outcomeRow(runId));
      const now = Date.now();
      const agentClaim = deliverables(
        'claim-1',
        { checks: written, origin: 'agent' },
        now,
      );
      expect(
        await store.applyReportWithReceipt(agentClaim, now, reportEffectOf),
      ).toBe('invalid');
      expect(await store.get(runId)).toMatchObject({
        verdict: 'unverified',
        deliverablesDeclaredAt: null,
      });
      expect(receiptCount(db, 'claim-1')).toBe(0);
    } finally {
      db.close();
    }
  });
});
