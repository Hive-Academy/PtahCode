import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type {
  IFileSystemProvider,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  PostToolUseCallbackRegistry,
  SubagentStopCallbackRegistry,
  UserPromptExpansionCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import { reportedSubagentStopRow } from '@ptah-extension/lane-outcomes';
import { MIGRATIONS } from '@ptah-extension/persistence-sqlite';
import {
  resolveOpener,
  type TestDatabase,
} from './queue/queue-db.test-support';
import {
  SkillTaskGradeStore,
  type SkillTaskGrade,
} from './skill-task-grade.store';
import { SkillTriggerService } from './triggers/skill-trigger.service';

/**
 * The run id is a contract between two libraries. `LaneOutcomeRecorder` stores a
 * subagent run under `subagentRunId(agentId)`, while `SkillTriggerService` used to
 * store the BARE agent id for the same run, so `SkillTaskGradeStore` joined them on
 * values that could never be equal: every subagent skill event stayed ungraded and
 * the same run produced two attribution keys (TASK_2026_2554).
 *
 * This test drives BOTH real producers and the real reader, so it fails if either
 * side stops using the shared helper. It does not hand-write the prefix on either
 * side; that would pass even with the defect present.
 */
const ROOT = '/workspace';
const TASK_ID = 'TASK_2026_001';
const AGENT_ID = 'agent-42';
const ROLE = 'writer';

const opener = resolveOpener();
const maybe = opener ? describe : describe.skip;
const logger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
};

function setupDatabase(): { db: TestDatabase; store: SkillTaskGradeStore } {
  if (!opener) throw new Error('SQLite unavailable');
  const db = opener(':memory:');
  const sql = MIGRATIONS.find((migration) => migration.version === 56)?.sql;
  const schema = sql?.match(
    /CREATE TABLE skill_task_grades \([\s\S]*?CREATE INDEX idx_skill_task_grades_run ON skill_task_grades\(run_id\);/,
  )?.[0];
  if (!schema) throw new Error('Migration 0056 grade schema unavailable');
  db.exec(schema);
  db.exec(`ALTER TABLE skill_task_grades ADD COLUMN phase_kind TEXT;
    ALTER TABLE skill_task_grades ADD COLUMN executor_kind TEXT;`);
  db.exec(`CREATE TABLE skill_invocation_events (
    id TEXT, source TEXT, skill_slug TEXT, run_id TEXT, session_id TEXT,
    workspace_root TEXT, task_id TEXT
  );
  CREATE TABLE skill_registry (slug TEXT, kind TEXT);
  CREATE TABLE session_task_links (workspace_root TEXT, session_id TEXT, task_id TEXT);
  CREATE TABLE lane_outcome_records (
    run_id TEXT, subagent_session_id TEXT, parent_session_id TEXT, final_review TEXT,
    task_id TEXT, workspace_root TEXT, role TEXT, executor_kind TEXT, phase_kind TEXT
  );`);
  db.prepare('INSERT INTO skill_registry (slug, kind) VALUES (?, ?)').run(
    ROLE,
    'agent',
  );
  return {
    db,
    store: new SkillTaskGradeStore(
      logger as never,
      {
        db,
        isOpen: true,
      } as never,
    ),
  };
}

/**
 * The real trigger service, wired so that whatever run id it produces is the run id
 * that reaches the events table. Nothing in the test rewrites that value.
 */
function makeTrigger(db: TestDatabase): {
  service: SkillTriggerService;
  subagentStopRegistry: SubagentStopCallbackRegistry;
} {
  const typedLogger = logger as unknown as Logger;
  const workspace = {
    getConfiguration: jest.fn(
      (_section: string, _key: string, defaultValue: unknown) => defaultValue,
    ),
  } as unknown as IWorkspaceProvider;
  const subagentStopRegistry = new SubagentStopCallbackRegistry(typedLogger);
  const insertEvent = db.prepare(`INSERT INTO skill_invocation_events
    (id, source, skill_slug, run_id, session_id, workspace_root, task_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const recordSkillEvent = jest.fn(
    (event: {
      slug: string;
      source: string;
      sessionId: string;
      workspaceRoot: string;
      runId?: string | null;
    }) => {
      insertEvent.run(
        `event-${event.runId ?? 'none'}`,
        event.source,
        event.slug,
        event.runId ?? null,
        event.sessionId,
        event.workspaceRoot,
        TASK_ID,
      );
    },
  );
  const service = new SkillTriggerService(
    typedLogger,
    workspace,
    {} as IFileSystemProvider,
    subagentStopRegistry,
    new PostToolUseCallbackRegistry(typedLogger),
    new UserPromptExpansionCallbackRegistry(typedLogger),
    { recordSkillEvent } as never,
    {
      extract: jest.fn().mockResolvedValue({
        metrics: {
          inputTokens: null,
          outputTokens: null,
          cacheReadTokens: null,
          cacheCreationTokens: null,
          costUsd: null,
          durationMs: null,
          toolCount: null,
        },
        taskId: null,
      }),
    } as never,
  );
  return { service, subagentStopRegistry };
}

maybe('subagent skill event joins its lane result', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('grades one joined row for one subagent run and never duplicates it', async () => {
    const { db, store } = setupDatabase();
    try {
      const trigger = makeTrigger(db);
      trigger.service.start();

      // Producer 1: the real lane recorder row for this run.
      const laneRow = reportedSubagentStopRow(AGENT_ID, 1000);
      db.prepare(
        `INSERT INTO lane_outcome_records (run_id, subagent_session_id,
          parent_session_id, final_review, task_id, workspace_root, role,
          executor_kind, phase_kind)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        laneRow.runId,
        'subagent-session-1',
        'session-1',
        'approved',
        TASK_ID,
        ROOT,
        ROLE,
        'subagent',
        null,
      );

      // Producer 2: the real trigger, through the real SubagentStop hook.
      trigger.subagentStopRegistry.notifyAll({
        agentId: AGENT_ID,
        agentType: ROLE,
        parentSessionId: 'session-1',
        subagentSessionId: 'subagent-session-1',
        transcriptPath: '/tmp/transcript.jsonl',
        workspaceRoot: ROOT,
        timestamp: 1000,
      } as never);
      await jest.runAllTimersAsync();

      // Both producers must have agreed on the stored run id.
      const storedRunIds = db
        .prepare('SELECT run_id FROM skill_invocation_events')
        .all() as readonly { run_id: string | null }[];
      expect(storedRunIds).toEqual([{ run_id: laneRow.runId }]);

      // One subject, one attribution key, and the lane verdict actually joined.
      const found = store.findAttributions(TASK_ID, ROOT);
      expect(found).toEqual([
        expect.objectContaining({
          kind: 'agent',
          slug: ROLE,
          runId: laneRow.runId,
          attributionKey: `run:${laneRow.runId}`,
          finalReview: 'approved',
          executorKind: 'subagent',
        }),
      ]);

      // The grade is written once, so a second pass adds no duplicate row.
      const grades = found.map((row): SkillTaskGrade => ({
        taskId: TASK_ID,
        subjectKind: row.kind,
        subjectSlug: row.slug,
        attributionKey: row.attributionKey,
        runId: row.runId,
        verdict: 'pass',
        sourceFile: 'review.md',
        sourceDigest: null,
        evidenceSource: 'review',
        workspaceRoot: ROOT,
        gradedAt: 1000,
        findingsRef: null,
        phaseKind: row.phaseKind,
        executorKind: row.executorKind,
      }));
      // A clean write reports its own keys and refuses nothing.
      const expected = {
        written: [`agent:${ROLE}:run:${laneRow.runId}`],
        refused: 0,
        failure: null,
      };
      expect(store.writeGrades(TASK_ID, ROOT, grades)).toEqual(expected);
      expect(store.writeGrades(TASK_ID, ROOT, grades)).toEqual(expected);
      expect(db.prepare('SELECT * FROM skill_task_grades').all()).toHaveLength(
        1,
      );
    } finally {
      db.close();
    }
  });
});
