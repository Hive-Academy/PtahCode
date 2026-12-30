import 'reflect-metadata';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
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

/** Fail these exact paths with these codes; pass every other path through. */
const mockReaddirFailures = new Map<string, string>();
const mockOpenFailures = new Map<string, string>();

jest.mock('node:fs/promises', () => {
  const actual =
    jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises');
  const fail = (code: string, what: string): never => {
    const error: NodeJS.ErrnoException = new Error(
      `${code}: simulated ${what}`,
    );
    error.code = code;
    throw error;
  };
  return {
    ...actual,
    readdir: jest.fn(async (path: unknown, ...rest: unknown[]) => {
      const code =
        typeof path === 'string' ? mockReaddirFailures.get(path) : undefined;
      if (code !== undefined) fail(code, 'listing failure');
      return (actual.readdir as (...args: unknown[]) => unknown)(path, ...rest);
    }),
    open: jest.fn(async (path: unknown, ...rest: unknown[]) => {
      const code =
        typeof path === 'string' ? mockOpenFailures.get(path) : undefined;
      if (code !== undefined) fail(code, 'read failure');
      return (actual.open as (...args: unknown[]) => unknown)(path, ...rest);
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
    mockOpenFailures.clear();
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
    mockOpenFailures.clear();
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

    // The listing now fails transiently. Without the fix the harvest sees no
    // reviews, builds an empty keep-list and DELETES the row above while
    // reporting a terminal state. With the fix the harvest fails and the row
    // survives untouched.
    mockReaddirFailures.set(dir, 'EIO');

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

  it('keeps the grade when a LISTED review file cannot be read', async () => {
    await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
      outcome: 'harvested',
      graded: 1,
    });

    // The listing succeeds and still names the review, but reading it fails.
    // The review then drops out of the set, the keep-list is short, and the
    // prune deletes its grade: the same loss as a failed listing, one level
    // down (found in review of TASK_2026_2569 A).
    mockOpenFailures.set(join(dir, 'code-logic-review.md'), 'EIO');

    const result = await svc.harvestTask(root, TASK_ID);

    expect(gradeRows()).toEqual([
      {
        subject_slug: SKILL_SLUG,
        verdict: 'pass',
        evidence_source: 'task-review',
      },
    ]);
    expect(result).toMatchObject({ outcome: 'harvest-failed' });
  });

  // A PERMANENT failure must not block the task for ever. Retrying EACCES or
  // ELOOP on every run would never grade the task again, so the harvest
  // proceeds, keeps what it read and skips only the prune (found in review of
  // TASK_2026_2569 A).
  it.each([
    ['the whole listing', () => mockReaddirFailures.set(dir, 'EACCES')],
    [
      'one listed review',
      () => mockOpenFailures.set(join(dir, 'code-logic-review.md'), 'ELOOP'),
    ],
  ])(
    'settles and keeps the grade when %s is permanently unreadable',
    async (_case, blockTheRead) => {
      await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
        outcome: 'harvested',
        graded: 1,
      });

      blockTheRead();

      const result = await svc.harvestTask(root, TASK_ID);

      // The row survives, which is the point of the test.
      expect(gradeRows()).toEqual([
        {
          subject_slug: SKILL_SLUG,
          verdict: 'pass',
          evidence_source: 'task-review',
        },
      ]);
      // And the task settles instead of failing on every future run.
      expect(result).toMatchObject({
        outcome: 'harvested',
        reasons: expect.objectContaining({
          'prune-skipped-incomplete-reviews': 1,
        }),
      });
    },
  );

  it('prunes as before when the task folder itself is gone', async () => {
    await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
      outcome: 'harvested',
      graded: 1,
    });

    // DECIDED BEHAVIOR, recorded here so a later change is deliberate: an
    // absent directory is not a scan failure. The carrier was read from it, so
    // ENOENT means it was removed, and its reviews are gone with it.
    mockReaddirFailures.set(dir, 'ENOENT');

    const result = await svc.harvestTask(root, TASK_ID);

    expect(result).toMatchObject({ outcome: 'harvested' });
    expect(gradeRows()).toEqual([]);
  });

  it('never prunes a valid row after a failed or refused grade write', async () => {
    await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
      outcome: 'harvested',
      graded: 1,
    });

    // The REAL store, with only the write replaced. `removeAbsent` and the rows
    // are real, so a prune here would really delete the row below.
    const writeOutcome = jest.fn();
    const store2 = {
      findAttributions: (
        ...args: Parameters<SkillTaskGradeStore['findAttributions']>
      ) => store.findAttributions(...args),
      attributionFingerprint: (
        ...args: Parameters<SkillTaskGradeStore['attributionFingerprint']>
      ) => store.attributionFingerprint(...args),
      countUnresolvedSkillSlugs: (
        ...args: Parameters<SkillTaskGradeStore['countUnresolvedSkillSlugs']>
      ) => store.countUnresolvedSkillSlugs(...args),
      removeAbsent: (
        ...args: Parameters<SkillTaskGradeStore['removeAbsent']>
      ) => store.removeAbsent(...args),
      hasGradeForTask: (
        ...args: Parameters<SkillTaskGradeStore['hasGradeForTask']>
      ) => store.hasGradeForTask(...args),
      writeGrades: writeOutcome,
    };
    const svc2 = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      { reconcileTaskEvents: jest.fn().mockReturnValue(1) } as never,
      store2 as never,
    );

    for (const outcome of [
      { written: [], refused: 0, failure: 'SqliteError' },
      { written: [], refused: 1, failure: null },
    ]) {
      writeOutcome.mockReturnValue(outcome);
      // A fresh review file each round changes the artifact digest, so the
      // marker never short-circuits the harvest.
      await writeFile(
        join(dir, 'code-logic-review.md'),
        `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n${JSON.stringify(outcome)}\n`,
        'utf8',
      );

      await expect(svc2.harvestTask(root, TASK_ID)).resolves.toMatchObject({
        outcome: 'harvest-failed',
      });
      // The key is absent from `written` in both rounds, and the row survives.
      expect(gradeRows()).toEqual([
        {
          subject_slug: SKILL_SLUG,
          verdict: 'pass',
          evidence_source: 'task-review',
        },
      ]);
    }
  });

  it('grades but never prunes when the review list is truncated', async () => {
    await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
      outcome: 'harvested',
      graded: 1,
    });

    // A grade whose own review is NOT among the files the cap keeps. It is a
    // valid row with evidence on disk, and a truncated list is no evidence
    // that it is stale.
    db.prepare(
      `INSERT INTO skill_task_grades
        (task_id, subject_kind, subject_slug, attribution_key, run_id, verdict,
         source_file, source_digest, evidence_source, workspace_root, graded_at,
         findings_ref)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      TASK_ID,
      'agent',
      'older-writer',
      'run:older',
      'run:older',
      'pass',
      'code-logic-review.md',
      null,
      'task-review',
      normalizeWorkspaceRoot(root),
      1000,
      null,
    );

    // More review files than the artifact cap of 64.
    for (let i = 0; i < 70; i += 1) {
      await writeFile(
        join(dir, `code-logic-review-round-${i}.md`),
        `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n`,
        'utf8',
      );
    }

    const result = await svc.harvestTask(root, TASK_ID);

    // Both rows survive, including the one outside the truncated list. This is
    // the point of the test, so it is asserted first.
    expect(
      db
        .prepare(
          'SELECT subject_slug FROM skill_task_grades ORDER BY subject_slug',
        )
        .all(),
    ).toEqual([{ subject_slug: SKILL_SLUG }, { subject_slug: 'older-writer' }]);
    // Still a normal harvest: the grades it read are written, so a truncated
    // list never becomes a permanent failure or a retry loop.
    expect(result).toMatchObject({
      outcome: 'harvested',
      reasons: expect.objectContaining({
        'prune-skipped-incomplete-reviews': 1,
      }),
    });
  });

  /**
   * `batches.md` is the second verdict source, and an unread one reads as "no
   * batch has a verdict". A grade whose only evidence is a batch then falls out
   * of the keep-list and the prune DELETES it, exactly as an unread review does
   * (found in review of TASK_2026_2569 A).
   */
  describe('when batches.md is the only verdict source', () => {
    const LANE_ROLE = 'backend-developer';

    beforeEach(async () => {
      db.prepare(
        `INSERT INTO lane_outcome_records
          (run_id, subagent_session_id, parent_session_id, final_review,
           task_id, workspace_root, role, executor_kind, phase_kind)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        'lane-1',
        'lane-session-1',
        null,
        // No lane verdict and no matching review: the batch is the ONLY source.
        null,
        TASK_ID,
        normalizeWorkspaceRoot(root),
        LANE_ROLE,
        'subagent',
        null,
      );
      await writeFile(
        join(dir, 'batches.md'),
        `## Batch 1 - COMPLETE\n\n**Recommended Executor**: ${LANE_ROLE}\n`,
        'utf8',
      );
      await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
        outcome: 'harvested',
        graded: 2,
      });
      expect(
        db
          .prepare(
            'SELECT subject_slug, evidence_source FROM skill_task_grades ORDER BY subject_slug',
          )
          .all(),
      ).toEqual([
        { subject_slug: SKILL_SLUG, evidence_source: 'task-review' },
        { subject_slug: LANE_ROLE, evidence_source: 'batch' },
      ]);
    });

    function slugs(): readonly unknown[] {
      return db
        .prepare(
          'SELECT subject_slug FROM skill_task_grades ORDER BY subject_slug',
        )
        .all();
    }

    it('fails and keeps the batch grade on a transient read failure', async () => {
      mockOpenFailures.set(join(dir, 'batches.md'), 'EIO');

      const result = await svc.harvestTask(root, TASK_ID);

      expect(slugs()).toEqual([
        { subject_slug: SKILL_SLUG },
        { subject_slug: LANE_ROLE },
      ]);
      expect(result).toMatchObject({ outcome: 'harvest-failed' });
    });

    it('settles and keeps the batch grade on a permanent read failure', async () => {
      mockOpenFailures.set(join(dir, 'batches.md'), 'EACCES');

      const result = await svc.harvestTask(root, TASK_ID);

      expect(slugs()).toEqual([
        { subject_slug: SKILL_SLUG },
        { subject_slug: LANE_ROLE },
      ]);
      expect(result).toMatchObject({
        outcome: 'harvested',
        reasons: expect.objectContaining({
          'prune-skipped-incomplete-reviews': 1,
        }),
      });
    });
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

/**
 * A verdict must never be written from a review set that is KNOWN to be
 * incomplete. Keeping the grades of an incomplete set (above) is only half of
 * the rule: the other half is that the verdict itself must be withheld, because
 * `winningReviewChains` keeps only the highest rank PRESENT in the set. A newer
 * round that was never read is simply not there, so an older round wins its
 * chain and its stale verdict is written to `reconcileTaskEvents` and to the
 * grade rows (found in the independent review of TASK_2026_2569 A).
 *
 * Three losses are covered here:
 *  - a LISTED review that reads as `absent` (a dangling symlink, or a file
 *    deleted between the listing and the read) set no flag at all;
 *  - a permanent LISTING failure wrote `succeeded: false` for a cancelled and
 *    merged task, on evidence that was never read;
 *  - an unread round of the same or a higher rank let an older round win.
 */
maybe('a verdict is never written from an incomplete review set', () => {
  let root: string;
  let specsRoot: string;
  let dir: string;
  let db: TestDatabase;
  let store: SkillTaskGradeStore;
  let reconcile: jest.Mock;

  /** The harvester, with `taskIds` recorded as merged in the close-out store. */
  function harvester(taskIds: readonly string[] = []): SpecHarvesterService {
    const ledger = {
      readMerged: jest.fn().mockResolvedValue({
        kind: 'ok',
        repoKey: 'test-repo',
        repositoryRoots: [normalizeWorkspaceRoot(root)],
        memoryRoot: null,
        merged: new Map(
          taskIds.map((taskId, i) => [
            taskId,
            { prNumber: i + 1, prUrl: `https://example.test/pull/${i + 1}` },
          ]),
        ),
      }),
      requestRescan: jest.fn(),
    };
    return new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      { reconcileTaskEvents: reconcile } as never,
      store as never,
      ledger as never,
    );
  }

  beforeEach(async () => {
    mockReaddirFailures.clear();
    mockOpenFailures.clear();
    root = await mkdtemp(join(tmpdir(), 'grade-verdict-safety-'));
    specsRoot = join(root, '.ptah', 'specs');
    await mkdir(specsRoot, { recursive: true });
    dir = await writeSpec(specsRoot);
    const setup = setupDatabase(normalizeWorkspaceRoot(root));
    db = setup.db;
    store = setup.store;
    reconcile = jest.fn().mockReturnValue(1);
  });

  afterEach(async () => {
    mockReaddirFailures.clear();
    mockOpenFailures.clear();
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

  /** Every `succeeded` value written to the task events, in call order. */
  function reconciledVerdicts(): readonly boolean[] {
    return reconcile.mock.calls.map(
      (call) => (call[0] as { succeeded: boolean }).succeeded,
    );
  }

  async function writeCarrier(status: 'done' | 'cancelled'): Promise<void> {
    await writeFile(
      join(dir, 'task.md'),
      `---
id: ${TASK_ID}
status: ${status}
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
  }

  it('keeps the grade when a listed review is a dangling symlink', async () => {
    const svc = harvester();
    await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
      outcome: 'harvested',
      graded: 1,
    });
    expect(gradeRows()).toHaveLength(1);

    // `readdir` still lists the name, so the file is NOT absent from the set:
    // it is a listed review whose verdict never arrived. `realpath` fails with
    // ENOENT on the dangling link, which the extractor maps to `absent`, and an
    // `absent` LISTED review set neither flag, so the prune deleted the row.
    const review = join(dir, 'code-logic-review.md');
    await rm(review);
    await symlink(join(dir, 'no-such-target.md'), review);

    const result = await svc.harvestTask(root, TASK_ID);

    // The surviving row is the point of this test, so it is asserted first.
    expect(gradeRows()).toEqual([
      {
        subject_slug: SKILL_SLUG,
        verdict: 'pass',
        evidence_source: 'task-review',
      },
    ]);
    expect(result).toMatchObject({
      outcome: 'harvested',
      reasons: expect.objectContaining({
        'prune-skipped-incomplete-reviews': 1,
      }),
    });
  });

  it('writes no verdict for a cancelled and merged task whose listing is unreadable', async () => {
    await writeCarrier('cancelled');
    // A permanent listing failure no longer stops the harvest, so the cancelled
    // branch reached `reconcileTaskEvents` with `succeeded: false` on reviews
    // that were never read. The reviews could have said `succeeded`.
    mockReaddirFailures.set(dir, 'EACCES');

    const result = await harvester([TASK_ID]).harvestTask(root, TASK_ID);

    expect(reconciledVerdicts()).toEqual([]);
    expect(result).toMatchObject({
      reasons: expect.objectContaining({
        'reconcile-skipped-incomplete-reviews': 1,
      }),
    });
  });

  it('defers the verdict of a cancelled task that never merged', async () => {
    await writeCarrier('cancelled');
    mockReaddirFailures.set(dir, 'EACCES');

    // DECIDED BEHAVIOR: reconciliation happens once, so a cancelled task without
    // a merge waits for merge evidence. An unreadable review set changes nothing.
    const result = await harvester().harvestTask(root, TASK_ID);

    expect(reconciledVerdicts()).toEqual([]);
    expect(result).toMatchObject({
      outcome: 'harvested',
      reasons: expect.objectContaining({ 'cancelled-awaiting-merge': 1 }),
    });
  });

  it('blocks the chain when a HIGHER round was not read', async () => {
    await writeFile(
      join(dir, 'code-logic-review-round-2.md'),
      `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n`,
      'utf8',
    );
    mockOpenFailures.set(join(dir, 'code-logic-review-round-2.md'), 'EACCES');

    const result = await harvester().harvestTask(root, TASK_ID);

    // Round 1 approved, round 2 is unknown, so NO verdict is written: not to
    // the task events and not to the grade rows.
    expect({ rows: gradeRows(), verdicts: reconciledVerdicts() }).toEqual({
      rows: [],
      verdicts: [],
    });
    // The reason names the file and the kind, so the capped diagnostics cannot
    // hide which artifact withheld the verdict.
    expect(result).toMatchObject({
      reasons: expect.objectContaining({
        'review-chain-blocked:code-logic-review-round-2.md:unreadable-permanent': 1,
      }),
    });
  });

  it('blocks the chain when an EQUAL round was not read', async () => {
    await writeFile(
      join(dir, 'code-logic-review-round-2.md'),
      `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n`,
      'utf8',
    );
    await writeFile(
      join(dir, 'code-logic-review.r2.md'),
      `Verdict: CHANGES REQUESTED\nSession ID: ${SESSION_ID}\n`,
      'utf8',
    );
    // The unread sibling has the SAME rank as the round that did read, and it
    // can carry the opposite verdict, so the chain is still undecided.
    mockOpenFailures.set(join(dir, 'code-logic-review.r2.md'), 'ELOOP');

    const result = await harvester().harvestTask(root, TASK_ID);

    expect({ rows: gradeRows(), verdicts: reconciledVerdicts() }).toEqual({
      rows: [],
      verdicts: [],
    });
    expect(result).toMatchObject({
      reasons: expect.objectContaining({
        'review-chain-blocked:code-logic-review.r2.md:unreadable-permanent': 1,
      }),
    });
  });

  it('does NOT block the chain when only an OLDER round was not read', async () => {
    await writeFile(
      join(dir, 'code-logic-review-round-2.md'),
      `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n`,
      'utf8',
    );
    // The newest round read, so the older unread one cannot change the winner.
    mockOpenFailures.set(join(dir, 'code-logic-review.md'), 'EACCES');

    const result = await harvester().harvestTask(root, TASK_ID);

    expect({
      slugs: db.prepare('SELECT subject_slug FROM skill_task_grades').all(),
      verdicts: reconciledVerdicts(),
    }).toEqual({ slugs: [{ subject_slug: SKILL_SLUG }], verdicts: [true] });
    expect(result).toMatchObject({ outcome: 'harvested', graded: 1 });
  });

  it('blocks every review verdict when the listing itself failed', async () => {
    mockReaddirFailures.set(dir, 'EACCES');

    // The names of the unread files are unknown, so no chain can be proved
    // complete and no review-based verdict can be trusted.
    const result = await harvester().harvestTask(root, TASK_ID);

    expect({ rows: gradeRows(), verdicts: reconciledVerdicts() }).toEqual({
      rows: [],
      verdicts: [],
    });
    expect(result).toMatchObject({
      reasons: expect.objectContaining({
        'review-listing-blocked:EACCES': 1,
      }),
    });
  });

  it('blocks the chain when the newer round is oversized', async () => {
    await writeFile(
      join(dir, 'code-logic-review-round-2.md'),
      `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n`.padEnd(
        256 * 1024 + 1,
        '.',
      ),
      'utf8',
    );

    const result = await harvester().harvestTask(root, TASK_ID);

    expect({ rows: gradeRows(), verdicts: reconciledVerdicts() }).toEqual({
      rows: [],
      verdicts: [],
    });
    expect(result).toMatchObject({
      reasons: expect.objectContaining({
        'review-chain-blocked:code-logic-review-round-2.md:oversized': 1,
      }),
    });
  });

  it('blocks a judge round from winning because a final review was not read', async () => {
    await writeFile(
      join(dir, 'judge-round-1.json'),
      JSON.stringify({ verdict: 'APPROVED', sessionId: SESSION_ID }),
      'utf8',
    );
    // Every FINAL review is unreadable, so the judge round is the only verdict
    // left in the set. It must not win by default.
    mockOpenFailures.set(join(dir, 'code-logic-review.md'), 'EACCES');

    const result = await harvester().harvestTask(root, TASK_ID);

    expect({ rows: gradeRows(), verdicts: reconciledVerdicts() }).toEqual({
      rows: [],
      verdicts: [],
    });
    expect(result).toMatchObject({
      reasons: expect.objectContaining({
        'review-chain-blocked:code-logic-review.md:unreadable-permanent': 1,
      }),
    });
  });

  it('blocks the chain when the newer round leaves the task folder', async () => {
    // A symlink that resolves OUTSIDE the task folder is excluded on purpose,
    // so its verdict is unknown and the older round must not win.
    await writeFile(
      join(root, 'outside-review.md'),
      `Verdict: CHANGES REQUESTED\nSession ID: ${SESSION_ID}\n`,
      'utf8',
    );
    await symlink(
      join(root, 'outside-review.md'),
      join(dir, 'code-logic-review-round-2.md'),
    );

    const result = await harvester().harvestTask(root, TASK_ID);

    expect({ rows: gradeRows(), verdicts: reconciledVerdicts() }).toEqual({
      rows: [],
      verdicts: [],
    });
    expect(result).toMatchObject({
      reasons: expect.objectContaining({
        'review-chain-blocked:code-logic-review-round-2.md:excluded': 1,
      }),
    });
  });

  it('blocks the chain when the artifact limit cut a round', async () => {
    // More review rounds than the 64-artifact cap. The cap keeps the lexically
    // first names, so a later round is cut while an earlier one is kept.
    for (let i = 1; i <= 70; i += 1) {
      await writeFile(
        join(dir, `code-logic-review-round-${i}.md`),
        `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n`,
        'utf8',
      );
    }

    const result = await harvester().harvestTask(root, TASK_ID);

    const blocked = Object.keys(result.reasons ?? {}).filter((reason) =>
      reason.endsWith(':truncated'),
    );
    expect({
      verdicts: reconciledVerdicts(),
      named: blocked.length > 0,
    }).toEqual({ verdicts: [], named: true });
    expect(gradeRows()).toEqual([]);
  });

  it('names at most 8 blocked chains and still counts them all', async () => {
    // One chain per review subject, each blocked on its own. The reasons object
    // must stay bounded, because a task folder can hold many subjects.
    for (let i = 1; i <= 10; i += 1) {
      const file = join(dir, `subject-${i}-review-round-2.md`);
      await writeFile(
        file,
        `Verdict: APPROVED\nSession ID: ${SESSION_ID}\n`,
        'utf8',
      );
      mockOpenFailures.set(file, 'EACCES');
    }

    const result = await harvester().harvestTask(root, TASK_ID);

    const reasons = result.reasons ?? {};
    expect({
      total: reasons['review-chain-blocked'],
      named: Object.keys(reasons).filter((reason) =>
        reason.startsWith('review-chain-blocked:'),
      ).length,
    }).toEqual({ total: 10, named: 8 });
  });

  it('harvests again once a permanently unreadable review becomes readable', async () => {
    const svc = harvester();
    mockOpenFailures.set(join(dir, 'code-logic-review.md'), 'EPERM');

    await expect(svc.harvestTask(root, TASK_ID)).resolves.toMatchObject({
      reasons: expect.objectContaining({
        'prune-skipped-incomplete-reviews': 1,
      }),
    });

    // The digest takes only `ok` reads, so the recovered file changes it and
    // `already-harvested` cannot hide the retry.
    mockOpenFailures.clear();
    const result = await svc.harvestTask(root, TASK_ID);

    expect({ rows: gradeRows(), verdicts: reconciledVerdicts() }).toEqual({
      rows: [
        {
          subject_slug: SKILL_SLUG,
          verdict: 'pass',
          evidence_source: 'task-review',
        },
      ],
      verdicts: [true],
    });
    expect(result).toMatchObject({ outcome: 'harvested', graded: 1 });
  });
});
