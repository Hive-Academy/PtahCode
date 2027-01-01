import 'reflect-metadata';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { container as rootContainer } from 'tsyringe';
import {
  MIGRATIONS,
  PERSISTENCE_TOKENS,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import {
  PLATFORM_TOKENS,
  normalizeWorkspaceRoot,
} from '@ptah-extension/platform-core';
import { registerSkillSynthesisServices } from '@ptah-extension/skill-synthesis';
import {
  READ_ONLY_GIT_VECTORS,
  TASK_END_TOKENS,
  reconcileScanPass,
  type GitReadRunner,
  type HarvestPort,
  type ITaskCloseOutStore,
  type ReconcileScanDeps,
  type TaskCloseOutService,
  type TaskEndTransitionDetector,
  type TaskPrReconcilerService,
} from '@ptah-extension/task-end-hook';
import { TASK_SPECS_TOKENS } from '@ptah-extension/task-specs';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { registerTaskEndHookComposition } from './task-end-hook-composition';

const READY_TASK = 'TASK_2026_601';
const WAITING_TASK = 'TASK_2026_602';

async function writeReviewedCarrier(
  root: string,
  taskId: string,
): Promise<void> {
  const dir = join(root, '.ptah', 'specs', taskId);
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'task.md'),
    [
      '---',
      `id: ${taskId}`,
      'type: FEATURE',
      'title: Close-out learning fixture',
      'status: in_progress',
      'created: 2026-07-14T10:00:00.000Z',
      'updated: 2026-07-14T10:00:00.000Z',
      '---',
    ].join('\n'),
    'utf8',
  );
  await writeFile(
    join(dir, 'code-logic-review.md'),
    `Verdict: APPROVED\nRun ID: ${taskId}-linked\n`,
    'utf8',
  );
}

it('harvests a requeued merge and resumes a learning wait from the next scan without looking up a PR', async () => {
  const sandbox = await mkdtemp(join(tmpdir(), 'task-end-composition-'));
  const Database = require('better-sqlite3') as new (
    path: string,
  ) => SqliteDatabase;
  let db: SqliteDatabase | undefined;
  try {
    const database = (db = new Database(':memory:'));
    database.pragma('foreign_keys = ON');
    for (const migration of MIGRATIONS) {
      if (migration.sql) database.exec(migration.sql);
    }
    const main = join(sandbox, 'main');
    const commonDir = join(main, '.git');
    const linked = join(sandbox, 'linked');
    const unverified = join(sandbox, 'session-path');
    await mkdir(commonDir, { recursive: true });
    await mkdir(linked);
    await mkdir(unverified);
    const repoId = await realpath(commonDir);

    const c = rootContainer.createChildContainer();
    const logger = Object.assign(Object.create(null) as Logger, {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    });
    c.registerInstance(TOKENS.LOGGER, logger);
    c.registerInstance(PERSISTENCE_TOKENS.SQLITE_CONNECTION, { db: database });
    c.registerInstance(PLATFORM_TOKENS.WORKSPACE_PROVIDER, {
      getWorkspaceRoot: () => main,
      getWorkspaceFolders: () => [main],
    });
    registerSkillSynthesisServices(c, logger);
    registerTaskEndHookComposition(c, logger);
    c.registerInstance(TASK_END_TOKENS.SETTINGS_READER, { read: jest.fn() });
    c.registerInstance(TASK_SPECS_TOKENS.TASK_INDEX_SERVICE, {
      notifyStatusOverlayChanged: jest.fn(),
    });
    c.registerInstance(TASK_SPECS_TOKENS.TASK_WRITER, {});
    c.registerInstance(TASK_END_TOKENS.GIT_CLEANUP_PORT, {});
    let linkedListed = true;
    const git: GitReadRunner = {
      async run(args) {
        if (args.join(' ') === READ_ONLY_GIT_VECTORS.commonDir().join(' ')) {
          return { exitCode: 0, stdout: commonDir, stderr: '' };
        }
        if (args.join(' ') === READ_ONLY_GIT_VECTORS.worktreeList().join(' ')) {
          const linkedEntry = linkedListed ? `worktree ${linked}\0\0` : '';
          return {
            exitCode: 0,
            stdout: `worktree ${main}\0\0${linkedEntry}`,
            stderr: '',
          };
        }
        throw new Error('Unexpected Git operation in the fixture');
      },
    };
    c.registerInstance(TASK_END_TOKENS.GIT_READ_RUNNER, git);
    const prStatus = jest.fn();
    c.registerInstance(TASK_END_TOKENS.CLOSE_OUT_PR_STATUS_PORT, { prStatus });

    const store = c.resolve<ITaskCloseOutStore>(TASK_END_TOKENS.STORE);
    const detector = c.resolve<TaskEndTransitionDetector>(
      TASK_END_TOKENS.DETECTOR,
    );
    const closeOut = c.resolve<TaskCloseOutService>(
      TASK_END_TOKENS.CLOSE_OUT_SERVICE,
    );
    const reconciler = c.resolve<TaskPrReconcilerService>(
      TASK_END_TOKENS.PR_RECONCILER,
    );
    const scan: ReconcileScanDeps = {
      listTasks: async () => ({ tasks: [] }),
      listTaskLinks: () => [],
      resolveRepoId: (root) => detector.resolveRepoId(root),
      resolveMainRoot: (root) => detector.resolveMainRoot(root),
      getCloseOutForTask: (repo, task, prNumber) =>
        store.getCloseOutForTask(repo, task, prNumber),
      listIncompleteRuns: (repo) => store.listIncompleteRuns(repo),
      isOptedIn: () => false,
      scheduleContinuation: jest.fn(),
      readPhaseState: async () => ({ state: 'none', unprotected: false }),
      reconcile: (input, hasCloseOut, isHeld) =>
        reconciler.reconcile(input, hasCloseOut, isHeld),
      resumeStored: (_run, request) => closeOut.run(request),
      warnLearningWait: (run, request) =>
        reconciler.watchLearningWait(run, request),
      logger,
    };
    const insertLane = database.prepare(`INSERT INTO lane_outcome_records
      (run_id, executor_kind, lane_id, agent_id, model, role, task_id, verdict, ended_at,
       final_review, workspace_root, created_at, updated_at, phase_kind)
      VALUES (?, 'cli', 'fixture-lane', 'fixture-agent', 'fixture-model', 'backend-developer',
       ?, 'success', 1, 'approved', ?, 1, 1, 'implement')`);
    const gradeRows =
      database.prepare(`SELECT attribution_key, subject_kind, verdict, workspace_root
      FROM skill_task_grades WHERE task_id = ? ORDER BY attribution_key, subject_kind`);
    const learning = (taskId: string) =>
      store
        .getCloseOutForTask(repoId, taskId)
        ?.steps.find((step) => step.step === 'learning');

    try {
      for (const [taskId, prNumber] of [
        [READY_TASK, 11],
        [WAITING_TASK, 12],
      ] as const) {
        const { record } = store.getOrCreateCloseOut({
          repoId,
          taskId,
          prNumber,
          prUrl: `https://github.com/example/repo/pull/${prNumber}`,
          mainRoot: main,
          worktreePath: linked,
          branch: `task-${prNumber}`,
          linked: true,
        });
        store.startCloseOutStep(record.runId, 'learning');
        store.finishCloseOutStep(
          record.runId,
          'learning',
          'failed',
          'no-carrier',
        );
        insertLane.run(`${taskId}-linked`, taskId, linked);
        insertLane.run(`${taskId}-unverified`, taskId, unverified);
      }

      await writeReviewedCarrier(main, READY_TASK);
      expect(await reconcileScanPass(scan, main)).toMatchObject({
        resumed: 2,
        failed: {},
      });
      expect(learning(READY_TASK)).toMatchObject({ state: 'ok', attempts: 2 });
      const expectedGrades = (taskId: string) =>
        ['agent', 'phase'].map((kind) => ({
          attribution_key: `run:${taskId}-linked`,
          subject_kind: kind,
          verdict: 'pass',
          workspace_root: normalizeWorkspaceRoot(main),
        }));
      expect(gradeRows.all(READY_TASK)).toEqual(expectedGrades(READY_TASK));
      expect(learning(WAITING_TASK)).toMatchObject({
        state: 'pending',
        reason: 'awaiting-main-update',
        attempts: 1,
        waits: 1,
      });
      expect(gradeRows.all(WAITING_TASK)).toEqual([]);
      expect(prStatus).not.toHaveBeenCalled();

      linkedListed = false;
      const harvest = c.resolve<HarvestPort>(TASK_END_TOKENS.HARVEST_PORT);
      await expect(
        harvest.harvestTask(main, READY_TASK),
      ).resolves.toMatchObject({
        outcome: 'already-harvested',
      });
      expect(gradeRows.all(READY_TASK)).toEqual(expectedGrades(READY_TASK));
      await writeReviewedCarrier(main, WAITING_TASK);
      expect(await reconcileScanPass(scan, main)).toMatchObject({
        resumed: 2,
        failed: {},
      });
      expect(learning(WAITING_TASK)).toMatchObject({
        state: 'ok',
        attempts: 2,
      });
      expect(gradeRows.all(WAITING_TASK)).toEqual(expectedGrades(WAITING_TASK));
      expect(prStatus).not.toHaveBeenCalled();
    } finally {
      reconciler.dispose();
      detector.dispose();
    }
  } finally {
    db?.close();
    await rm(sandbox, { recursive: true, force: true });
  }
});
