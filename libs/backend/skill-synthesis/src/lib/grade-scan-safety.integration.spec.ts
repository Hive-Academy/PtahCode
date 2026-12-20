import 'reflect-metadata';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import { MIGRATIONS } from '@ptah-extension/persistence-sqlite';
import {
  resolveOpener,
  type TestDatabase,
} from './queue/queue-db.test-support';
import { SkillTaskGradeStore } from './skill-task-grade.store';
import { SpecHarvesterService } from './spec-harvester.service';

/**
 * A failed review listing must never look like "this task has no reviews".
 *
 * `spec-extractor` read the review directory with `readdir(dir).catch(() => [])`,
 * so a listing error and an empty directory were indistinguishable. The harvester
 * then built an empty keep-list and `removeAbsent` DELETED every review-derived
 * grade of the task: a transient I/O error destroyed recorded data and the run
 * still reported a terminal state (TASK_2026_2569 A).
 *
 * The folder provably exists at that point, because the carrier `task.md` was
 * read from it moments earlier, so an absent directory cannot explain an empty
 * result here. These tests drive the REAL extractor, the REAL harvester and the
 * REAL grade store against real SQLite, so they fail if any of the three stops
 * carrying the scan failure.
 */
const TASK_ID = 'TASK_2026_601';
const SESSION_ID = 'session-1';
const SKILL_SLUG = 'angular-component';

const opener = resolveOpener();
const maybe = opener ? describe : describe.skip;

/** Fail `readdir` for exactly the paths put in this set; pass everything else through. */
const mockReaddirFailures = new Map<string, string>();

jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    readdir: jest.fn(async (path: unknown, ...rest: unknown[]) => {
      const code =
        typeof path === 'string' ? mockReaddirFailures.get(path) : undefined;
      if (code !== undefined) {
        const error: NodeJS.ErrnoException = new Error(
          `${code}: simulated listing failure`,
        );
        error.code = code;
        throw error;
      }
      return (actual.readdir as (...args: unknown[]) => unknown)(path, ...rest);
    }),
  };
});

function makeLogger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function setupDatabase(workspaceRoot: string): {
  db: TestDatabase;
  store: SkillTaskGradeStore;
} {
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
    SKILL_SLUG,
    'skill',
  );
  // One eligible attribution, graded by the REVIEW FILE and not by a lane
  // verdict: `final_review` stays NULL on purpose, so the grade exists only
  // while the review listing succeeds. That is exactly the row at risk.
  db.prepare(
    `INSERT INTO skill_invocation_events
      (id, source, skill_slug, run_id, session_id, workspace_root, task_id)
      VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    'event-1',
    'tool-use',
    SKILL_SLUG,
    null,
    SESSION_ID,
    workspaceRoot,
    TASK_ID,
  );
  return {
    db,
    store: new SkillTaskGradeStore(
      makeLogger() as never,
      {
        db,
        isOpen: true,
      } as never,
    ),
  };
}

async function writeSpec(specsRoot: string): Promise<string> {
  const dir = join(specsRoot, TASK_ID);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'task.md'),
    `---
id: ${TASK_ID}
status: done
type: FEATURE
title: Example task ${TASK_ID}
created: 2026-07-14T10:00:00.000Z
updated: 2026-07-14T10:00:00.000Z
---

## Description

Example body for ${TASK_ID}.
`,
    'utf8',
  );
  await writeFile(join(dir, 'tasks.md'), '', 'utf8');
  await writeFile(
    join(dir, 'code-logic-review.md'),
    `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n`,
    'utf8',
  );
  return dir;
}

maybe('a failed review listing never prunes grades', () => {
  let root: string;
  let specsRoot: string;
  let dir: string;
  let db: TestDatabase;
  let store: SkillTaskGradeStore;
  let svc: SpecHarvesterService;

  beforeEach(async () => {
    mockReaddirFailures.clear();
    root = await mkdtemp(join(tmpdir(), 'grade-scan-safety-'));
    specsRoot = join(root, '.ptah', 'specs');
    await mkdir(specsRoot, { recursive: true });
    dir = await writeSpec(specsRoot);
    const setup = setupDatabase(normalizeWorkspaceRoot(root));
    db = setup.db;
    store = setup.store;
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      { reconcileTaskEvents: jest.fn().mockReturnValue(1) } as never,
      store as never,
    );
  });

  afterEach(async () => {
    mockReaddirFailures.clear();
    db.close();
    await rm(root, { recursive: true, force: true });
  });

  function gradeRows(): readonly unknown[] {
    return db
      .prepare(
        'SELECT subject_slug, verdict, evidence_source FROM skill_task_grades',
      )
      .all();
  }

  it('keeps the review grade when the listing fails on a later harvest', async () => {
    await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
      outcome: 'harvested',
      graded: 1,
    });
    expect(gradeRows()).toEqual([
      {
        subject_slug: SKILL_SLUG,
        verdict: 'pass',
        evidence_source: 'task-review',
      },
    ]);

    // The listing now fails. Without the fix the harvest sees no reviews, builds
    // an empty keep-list and DELETES the row above while reporting a terminal
    // state. With the fix the harvest fails and the row survives untouched.
    mockReaddirFailures.set(dir, 'EACCES');

    const result = await svc.harvestTask(root, TASK_ID);

    // The surviving row is the point of this test, so it is asserted first.
    expect(gradeRows()).toEqual([
      {
        subject_slug: SKILL_SLUG,
        verdict: 'pass',
        evidence_source: 'task-review',
      },
    ]);
    expect(result).toMatchObject({ outcome: 'harvest-failed' });
  });

  it('reports the failed task and writes no marker for it', async () => {
    mockReaddirFailures.set(dir, 'EMFILE');

    const result = await svc.harvest();

    expect(result).toMatchObject({
      scanned: 1,
      harvested: 0,
      failedTaskIds: [TASK_ID],
      reasons: expect.objectContaining({ 'review-scan-failed': 1 }),
    });
    // No marker: the next harvest must retry instead of treating the reduced
    // artifact set as the harvested truth.
    const { readdir } =
      jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
    await expect(readdir(dir)).resolves.toEqual(
      expect.not.arrayContaining(['.harvested.json']),
    );
  });
});
