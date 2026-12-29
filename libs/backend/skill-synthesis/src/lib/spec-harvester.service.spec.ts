import 'reflect-metadata';
import { MIGRATIONS } from '@ptah-extension/persistence-sqlite';
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  stat,
  utimes,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import { SpecHarvesterService } from './spec-harvester.service';
import { SkillInvocationEventStore } from './skill-invocation-event.store';
import { extractSpec, HARVEST_MARKER_FILE } from './spec-extractor';
import * as specExtractor from './spec-extractor';
import { SkillTaskGradeStore } from './skill-task-grade.store';
import type { MergedLedgerRead } from './completion/task-completion-ledger.port';

function mergedLedger(
  repositoryRoots: readonly string[],
  taskIds: readonly string[],
) {
  const result: MergedLedgerRead = {
    kind: 'ok',
    repoKey: 'test-repo',
    repositoryRoots,
    memoryRoot: null,
    merged: new Map(
      taskIds.map((taskId, i) => [
        taskId,
        {
          prNumber: i + 1,
          prUrl: `https://example.test/pull/${i + 1}`,
        },
      ]),
    ),
  };
  return {
    readMerged: jest
      .fn<Promise<MergedLedgerRead>, [string]>()
      .mockResolvedValue(result),
    requestRescan: jest.fn(),
  };
}

const COMPLETED_TASKS_MD = `## Batch 1: Backend — COMPLETE

**Recommended Executor**: backend-developer

## Batch 2: Frontend — FAILED

**Recommended Executor**: frontend-developer
`;

const IN_PROGRESS_TASKS_MD = `## Batch 1: Backend — IN PROGRESS

**Recommended Executor**: backend-developer
`;

/** Build a valid `task.md` frontmatter carrier for the given status. */
function taskMd(
  id: string,
  status: string,
  extra: readonly string[] = [],
): string {
  return `---
id: ${id}
status: ${status}
type: FEATURE
title: Example task ${id}
${extra.length ? `${extra.join('\n')}\n` : ''}created: 2026-07-14T10:00:00.000Z
updated: 2026-07-14T10:00:00.000Z
---

## Description

Example body for ${id}.
`;
}

function makeLogger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

/**
 * A clean `writeGrades`: every key the harvester passed comes back as written.
 * The mock ECHOES those keys instead of returning a fixed list, so a prune that
 * reaches a key the run never wrote still fails a test (TASK_2026_2569 D).
 */
function writtenAll() {
  return jest.fn(
    (
      _taskId: string,
      _workspaceRoot: string,
      grades: readonly {
        subjectKind: string;
        subjectSlug: string;
        attributionKey: string;
      }[],
    ) => ({
      written: grades.map(
        (grade) =>
          `${grade.subjectKind}:${grade.subjectSlug}:${grade.attributionKey}`,
      ),
      refused: 0,
      failure: null,
    }),
  );
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

describe('SpecHarvesterService', () => {
  let root: string;
  let specsRoot: string;
  let store: { reconcileTaskEvents: jest.Mock };
  let svc: SpecHarvesterService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'spec-harvest-'));
    specsRoot = join(root, '.ptah', 'specs');
    await mkdir(specsRoot, { recursive: true });
    store = { reconcileTaskEvents: jest.fn().mockReturnValue(1) };
    const workspaceProvider = { getWorkspaceRoot: jest.fn(() => root) };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      workspaceProvider as never,
      store as never,
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeSpec(
    taskId: string,
    opts: {
      tasksMd?: string;
      completed?: boolean;
      status?: 'done' | 'cancelled' | 'in_progress' | 'in_review' | 'backlog';
      harvestedAt?: number;
      review?: string;
      /** Extra frontmatter lines (e.g. the retirement mark) for the carrier. */
      frontmatter?: readonly string[];
    } = {},
  ): Promise<string> {
    const dir = join(specsRoot, taskId);
    await mkdir(dir, { recursive: true });
    const status =
      opts.status ?? (opts.completed === false ? 'in_progress' : 'done');
    const completed = status === 'done' || status === 'cancelled';
    // Completion is driven by the `task.md` frontmatter status (no-legacy).
    await writeFile(
      join(dir, 'task.md'),
      taskMd(taskId, status, opts.frontmatter),
      'utf8',
    );
    const tasksMd =
      opts.tasksMd ?? (completed ? COMPLETED_TASKS_MD : IN_PROGRESS_TASKS_MD);
    await writeFile(join(dir, 'tasks.md'), tasksMd, 'utf8');
    if (opts.review) {
      await writeFile(join(dir, 'code-logic-review.md'), opts.review, 'utf8');
    }
    if (opts.harvestedAt !== undefined) {
      await writeFile(
        join(dir, HARVEST_MARKER_FILE),
        JSON.stringify({
          taskId,
          harvestedAt: opts.harvestedAt,
          reconciledCount: 0,
        }),
        'utf8',
      );
    }
    return dir;
  }

  it.each([
    'done',
    'cancelled',
    'in_progress',
    'in_review',
    'backlog',
  ] as const)(
    'harvests a merged task with a %s carrier and preserves its bytes',
    async (status) => {
      const taskId = 'TASK_2026_501';
      const dir = await writeSpec(taskId, {
        status,
        review: status === 'cancelled' ? undefined : 'Verdict: APPROVED',
      });
      const carrier = join(dir, 'task.md');
      const bytes = await readFile(carrier);
      const ledger = mergedLedger([root], [taskId]);
      svc = new SpecHarvesterService(
        makeLogger() as never,
        { getWorkspaceRoot: () => root } as never,
        store as never,
        undefined,
        ledger,
      );

      expect(await svc.harvest()).toMatchObject({
        scanned: 1,
        harvested: 1,
        pending: 0,
        completedFromStore: 1,
        storeAvailable: true,
        reasons:
          status === 'cancelled' ? { 'carrier-cancelled-but-merged': 1 } : {},
      });
      expect(ledger.readMerged).toHaveBeenCalledTimes(1);
      expect(ledger.readMerged).toHaveBeenCalledWith(root);
      expect(store.reconcileTaskEvents).toHaveBeenCalledWith(
        expect.objectContaining({ succeeded: status !== 'cancelled' }),
      );
      expect(await readFile(carrier)).toEqual(bytes);
    },
  );

  it('distinguishes an empty ledger from unavailable and throwing reads', async () => {
    const ledger = mergedLedger([root], []);
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      undefined,
      ledger,
    );
    await writeSpec('TASK_2026_502', {
      status: 'in_review',
      review: 'Verdict: APPROVED',
    });
    await writeSpec('TASK_2026_503', { status: 'in_progress' });
    await writeSpec('TASK_2026_504', {
      status: 'cancelled',
      review: 'Verdict: APPROVED',
    });
    expect(await svc.harvest()).toMatchObject({
      storeAvailable: true,
      completedFromStore: 0,
      pending: 2,
      harvested: 1,
      reasons: { 'cancelled-awaiting-merge': 1 },
    });
    expect(store.reconcileTaskEvents).not.toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 'TASK_2026_504' }),
    );
    ledger.readMerged
      .mockResolvedValueOnce({ kind: 'unavailable', reason: 'timeout' })
      .mockRejectedValueOnce(new Error('offline'));
    for (let i = 0; i < 2; i += 1) {
      expect(await svc.harvest()).toMatchObject({
        storeAvailable: false,
        completedFromStore: 0,
        pending: 2,
        alreadyHarvested: 1,
        reasons: { 'close-out-store-unavailable': 1 },
      });
    }
    expect(ledger.readMerged).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['cli', 'APPROVED', 'pass'],
    ['subagent', 'REJECTED', 'fail'],
  ])(
    'grades the winning %s review round and records its provenance',
    async (executorKind, verdict, expected) => {
      const taskId = 'TASK_2026_506';
      const dir = await writeSpec(taskId, { status: 'done', tasksMd: '' });
      const first = join(dir, 'code-logic-review-round-1.md');
      const second = join(dir, 'code-logic-review-round-2.md');
      await writeFile(first, 'Verdict: APPROVED\nRun ID: run-1');
      await writeFile(second, `Verdict: ${verdict}\nRun ID: run-1`);
      await utimes(first, 2_000, 2_000);
      await utimes(second, 1_000, 1_000);
      const grades = {
        findAttributions: jest.fn().mockReturnValue([
          {
            kind: 'agent',
            slug: 'backend-developer',
            runId: 'run-1',
            sessionId: null,
            attributionKey: 'run:run-1',
            executorKind,
            finalReview: null,
          },
        ]),
        attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
        writeGrades: writtenAll(),
        removeAbsent: jest.fn().mockReturnValue(0),
        countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      };
      svc = new SpecHarvesterService(
        makeLogger() as never,
        { getWorkspaceRoot: () => root } as never,
        store as never,
        grades as never,
      );
      await expect(svc.harvestTask(root, taskId)).resolves.toMatchObject({
        outcome: 'harvested',
      });
      expect(grades.writeGrades).toHaveBeenCalledWith(
        taskId,
        normalizeWorkspaceRoot(root),
        [
          expect.objectContaining({
            verdict: expected,
            sourceFile: 'code-logic-review-round-2.md',
            findingsRef: `${taskId}/code-logic-review-round-2.md`,
          }),
        ],
        undefined,
      );
    },
  );

  it('retries a refused grade even when the attribution fingerprint is unchanged', async () => {
    const taskId = 'TASK_2026_506';
    const dir = await writeSpec(taskId, {
      status: 'done',
      review: 'Verdict: APPROVED',
    });
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: null,
          attributionKey: 'run:run-1',
          finalReview: null,
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: jest
        .fn()
        .mockReturnValueOnce({ written: [], refused: 1, failure: null })
        .mockReturnValue({
          written: ['agent:backend-developer:run:run-1'],
          refused: 0,
          failure: null,
        }),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    await expect(svc.harvestTask(root, taskId)).resolves.toMatchObject({
      outcome: 'harvest-failed',
    });
    expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(false);
    await expect(svc.harvestTask(root, taskId)).resolves.toMatchObject({
      outcome: 'harvested',
    });
    expect(grades.writeGrades).toHaveBeenCalledTimes(2);
  });

  it('preserves existing grade state while a bound ledger is unavailable', async () => {
    const taskId = 'TASK_2026_506';
    const dir = await writeSpec(taskId, {
      status: 'done',
      review: 'Verdict: APPROVED',
    });
    const ledger = mergedLedger([root, join(root, 'worktree')], []);
    const grades = {
      findAttributions: jest.fn().mockReturnValue([]),
      attributionFingerprint: jest
        .fn()
        .mockReturnValueOnce('a'.repeat(64))
        .mockReturnValue('b'.repeat(64)),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
      ledger,
    );
    await expect(svc.harvestTask(root, taskId)).resolves.toMatchObject({
      outcome: 'harvested',
    });
    const marker = await readFile(join(dir, HARVEST_MARKER_FILE), 'utf8');
    grades.removeAbsent.mockClear();
    ledger.readMerged.mockResolvedValueOnce({
      kind: 'unavailable',
      reason: 'timeout',
    });
    await expect(svc.harvestTask(root, taskId)).resolves.toMatchObject({
      outcome: 'harvest-failed',
    });
    expect(grades.removeAbsent).not.toHaveBeenCalled();
    await expect(
      readFile(join(dir, HARVEST_MARKER_FILE), 'utf8'),
    ).resolves.toBe(marker);
  });

  it('grades an in-progress task only after merge and skips grade writes on replay', async () => {
    const taskId = 'TASK_2026_505';
    await writeSpec(taskId, {
      status: 'in_progress',
      review: 'Verdict: APPROVED\nRun ID: run-1',
    });
    const repositoryRoots = [root, join(tmpdir(), 'linked-worktree')];
    const ledger = mergedLedger(repositoryRoots, [taskId]);
    ledger.readMerged.mockResolvedValueOnce({
      kind: 'ok',
      repoKey: 'test-repo',
      repositoryRoots,
      memoryRoot: null,
      merged: new Map(),
    });
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: null,
          attributionKey: 'run:run-1',
          executorKind: 'cli',
          finalReview: null,
          reason: 'no-phase',
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
      ledger,
    );

    expect(await svc.harvestTask(root, taskId)).toMatchObject({
      outcome: 'not-completed',
    });
    expect(grades.writeGrades).not.toHaveBeenCalled();
    expect(await svc.harvestTask(root, taskId)).toMatchObject({
      outcome: 'harvested',
      reasons: { 'no-phase': 1 },
    });
    expect(grades.writeGrades).toHaveBeenCalledWith(
      taskId,
      normalizeWorkspaceRoot(root),
      [
        expect.objectContaining({
          verdict: 'pass',
          executorKind: 'cli',
          sourceFile: 'code-logic-review.md',
        }),
      ],
      repositoryRoots,
    );
    expect(grades.findAttributions).toHaveBeenCalledWith(
      taskId,
      normalizeWorkspaceRoot(root),
      repositoryRoots,
    );
    expect(grades.attributionFingerprint).toHaveBeenCalledWith(
      taskId,
      normalizeWorkspaceRoot(root),
      repositoryRoots,
    );
    expect(store.reconcileTaskEvents).toHaveBeenCalledWith(
      expect.objectContaining({ repositoryRoots }),
    );
    expect(await svc.harvestTask(root, taskId)).toMatchObject({
      outcome: 'already-harvested',
    });
    expect(grades.writeGrades).toHaveBeenCalledTimes(1);
    expect(ledger.readMerged).toHaveBeenCalledTimes(3);
  });

  it('rejects a merged record without a PR URL and keeps scanning after a task throws', async () => {
    const invalid = 'TASK_2026_506';
    const throwing = 'TASK_2026_507';
    const healthy = 'TASK_2026_508';
    for (const taskId of [invalid, throwing, healthy])
      await writeSpec(taskId, { review: 'Verdict: APPROVED' });
    const ledger = mergedLedger([root], []);
    ledger.readMerged.mockResolvedValue({
      kind: 'ok',
      repoKey: 'test-repo',
      repositoryRoots: [root],
      memoryRoot: null,
      merged: new Map([[invalid, { prNumber: 1, prUrl: null as never }]]),
    });
    store.reconcileTaskEvents.mockImplementation(({ taskId }) => {
      if (taskId === throwing) throw new Error('unavailable');
      return 1;
    });
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      undefined,
      ledger,
    );

    expect(await svc.harvest()).toMatchObject({
      harvested: 1,
      unrecoverable: 1,
      failedTaskIds: expect.arrayContaining([invalid, throwing]),
      reasons: { 'invalid-merged-record': 1, 'harvest-failed': 1 },
    });
    expect(await svc.harvestTask(root, invalid)).toMatchObject({
      outcome: 'harvest-failed',
      reasons: { 'invalid-merged-record': 1 },
    });
    expect(
      await fileExists(join(specsRoot, invalid, HARVEST_MARKER_FILE)),
    ).toBe(false);
    expect(store.reconcileTaskEvents).not.toHaveBeenCalledWith(
      expect.objectContaining({ taskId: invalid }),
    );
  });

  it.each([
    { runId: 'run-1', review: 'Run ID: run-1', ambiguous: false, graded: true },
    {
      runId: 'run-1',
      review: 'Run ID: other\nSession ID: session-1',
      ambiguous: false,
      graded: false,
    },
    {
      runId: 'run-1',
      review: 'Session ID: session-1',
      ambiguous: false,
      graded: true,
    },
    {
      runId: 'run-1',
      review: 'Session ID: session-1',
      ambiguous: true,
      graded: false,
    },
    {
      runId: null,
      review: 'Session ID: session-1',
      ambiguous: false,
      graded: true,
    },
    {
      runId: null,
      review: 'Session ID: session-1',
      ambiguous: true,
      graded: false,
    },
    { runId: null, review: '', ambiguous: false, graded: false },
  ])(
    'matches CLI work reviews only to their lane ($runId, $review, ambiguous=$ambiguous)',
    async ({ runId, review, ambiguous, graded }) => {
      const taskId = 'TASK_2026_509';
      await writeSpec(taskId, { review: `Verdict: APPROVED\n${review}` });
      const attribution = {
        kind: 'agent',
        slug: 'backend-developer',
        runId,
        sessionId: 'session-1',
        attributionKey: 'lane-1',
        executorKind: 'ptah-cli',
        finalReview: null,
      };
      const grades = {
        findAttributions: jest
          .fn()
          .mockReturnValue(
            ambiguous
              ? [attribution, { ...attribution, attributionKey: 'lane-2' }]
              : [attribution],
          ),
        attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
        writeGrades: writtenAll(),
        removeAbsent: jest.fn().mockReturnValue(0),
        countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      };
      svc = new SpecHarvesterService(
        makeLogger() as never,
        { getWorkspaceRoot: () => root } as never,
        store as never,
        grades as never,
      );
      await svc.harvestTask(root, taskId);
      if (graded) {
        expect(grades.writeGrades).toHaveBeenCalledWith(
          taskId,
          normalizeWorkspaceRoot(root),
          [
            expect.objectContaining({
              verdict: 'pass',
              evidenceSource: 'task-review',
              executorKind: 'ptah-cli',
            }),
          ],
          undefined,
        );
      } else {
        expect(grades.writeGrades).not.toHaveBeenCalled();
      }
    },
  );

  it('counts an equal-round approval and revision without reconciling or grading the CLI lane', async () => {
    const taskId = 'TASK_2026_511';
    const dir = await writeSpec(taskId);
    await writeFile(
      join(dir, 'code-logic-review-1.md'),
      'Verdict: APPROVED\nRun ID: run-1',
      'utf8',
    );
    await writeFile(
      join(dir, 'code-logic-review-round-1.md'),
      'Verdict: REVISE\nRun ID: run-1',
      'utf8',
    );
    await writeFile(join(dir, 'judge-round-1.json'), '{', 'utf8');
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: null,
          attributionKey: 'run:run-1',
          executorKind: 'cli',
          finalReview: null,
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: jest.fn(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    expect(await svc.harvest()).toMatchObject({
      harvested: 1,
      reconciled: 0,
      reviewsUnparsed: 1,
      reasons: { 'conflicting-verdicts': 1 },
    });
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
    expect(grades.writeGrades).not.toHaveBeenCalled();
  });

  it.each([
    ['**Verdict:** **FAIL**', false],
    ['**Verdict:** **PASS**', true],
    [
      '## Verdict\n\n**CHANGES_REQUIRED — 4/10.** Resolve the uncertain-outcome race...',
      null,
    ],
    [
      '## Score and Verdict\n\n8/10 — APPROVED after the fix in finding 1.',
      true,
    ],
    ['**Score: 6.5/10 — Verdict: REVISE**', null],
    ['**FAIL · 6/10**', false],
    ['**Verdict REVISE**', null],
    ['VERDICT: APPROVE WITH CHANGES', null],
    ['| Assessment          | APPROVED   |', true],
    ['## 6. Verdict\n\n**`APPROVED`** — 0 blocking', true],
    [
      'CHANGES REQUIRED. Score: 5/10. The repeated 12-second backfill sort...',
      null,
    ],
    ['Verdict: ✅ APPROVED', true],
  ])(
    'applies the parsed work verdict through harvest (%s)',
    async (review, succeeded) => {
      const taskId = 'TASK_2026_512';
      await writeSpec(taskId, { status: 'in_review', review });
      svc = new SpecHarvesterService(
        makeLogger() as never,
        { getWorkspaceRoot: () => root } as never,
        store as never,
        undefined,
        mergedLedger([root], [taskId]),
      );

      expect(await svc.harvestTask(root, taskId)).toMatchObject({
        outcome: 'harvested',
        reconciled: succeeded === null ? 0 : 1,
      });
      if (succeeded === null)
        expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
      else
        expect(store.reconcileTaskEvents).toHaveBeenCalledWith(
          expect.objectContaining({ succeeded }),
        );
    },
  );

  it('harvests completed unharvested specs, reconciles the task once and writes a v3 marker', async () => {
    const dir = await writeSpec('TASK_2026_001', {
      review: 'Verdict: APPROVED',
    });

    const result = await svc.harvest();

    expect(result).toMatchObject({
      scanned: 1,
      harvested: 1,
      reconciled: 1,
      pending: 0,
      skippedFolders: 0,
    });
    expect(store.reconcileTaskEvents).toHaveBeenCalledTimes(1);
    expect(store.reconcileTaskEvents).toHaveBeenCalledWith({
      taskId: 'TASK_2026_001',
      workspaceRoot: normalizeWorkspaceRoot(root),
      succeeded: true,
      verdictSource: 'spec:TASK_2026_001',
      reconciledAt: expect.any(Number),
    });
    const marker = JSON.parse(
      await readFile(join(dir, HARVEST_MARKER_FILE), 'utf8'),
    );
    expect(marker).toMatchObject({
      version: 3,
      taskId: 'TASK_2026_001',
      reconciledCount: 1,
    });
  });

  it('re-harvests a legacy marker to attach an artifact digest', async () => {
    await writeSpec('TASK_2026_002', { harvestedAt: 1 });
    const result = await svc.harvest();
    expect(result.harvested).toBe(1);
    // done without a work review: no task verdict, nothing reconciled.
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
  });

  it('re-harvests a v2 marker once and reconciles on every run regardless of the marker', async () => {
    const dir = await writeSpec('TASK_2026_003', {
      review: 'Verdict: REJECTED',
    });
    const digest = (await extractSpec(dir, specsRoot))?.artifactDigest;
    await writeFile(
      join(dir, HARVEST_MARKER_FILE),
      JSON.stringify({
        version: 2,
        artifactDigest: digest,
        taskId: 'TASK_2026_003',
        harvestedAt: 1,
        reconciledCount: 0,
      }),
      'utf8',
    );

    expect(await svc.harvest()).toMatchObject({ harvested: 1, reconciled: 1 });
    expect(store.reconcileTaskEvents).toHaveBeenLastCalledWith(
      expect.objectContaining({ succeeded: false }),
    );

    store.reconcileTaskEvents.mockReturnValue(0);
    expect(await svc.harvest()).toMatchObject({ harvested: 0, reconciled: 0 });
    expect(store.reconcileTaskEvents).toHaveBeenCalledTimes(2);
    const marker = JSON.parse(
      await readFile(join(dir, HARVEST_MARKER_FILE), 'utf8'),
    );
    expect(marker).toMatchObject({
      version: 3,
      artifactDigest: digest,
      reconciledCount: 1,
    });
  });

  it('replaces a grade after a corrected review and passes each verdict to the guarded reconcile', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: null,
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn().mockReturnValue(false),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const dir = await writeSpec('TASK_2026_090', {
      tasksMd:
        '## Batch 1: Backend — IN PROGRESS\n\n**Recommended Executor**: backend-developer\n',
      review: 'Verdict: FAIL\nRun ID: run-1',
    });
    await svc.harvest();
    expect(grades.writeGrades).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      [
        expect.objectContaining({
          verdict: 'fail',
          sourceFile: 'code-logic-review.md',
        }),
      ],
      undefined,
    );
    await expect(
      readFile(join(dir, HARVEST_MARKER_FILE), 'utf8'),
    ).resolves.toContain('artifactDigest');
    await writeFile(
      join(dir, 'code-logic-review.md'),
      'Verdict: PASS\nRun ID: run-1',
      'utf8',
    );
    await svc.harvest();
    expect(grades.writeGrades).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      [expect.objectContaining({ verdict: 'pass' })],
      undefined,
    );
    // The store's reconciled_at guard (not the harvester) stops a second flip.
    expect(store.reconcileTaskEvents).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ succeeded: false }),
    );
    expect(store.reconcileTaskEvents).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ succeeded: true }),
    );
  });

  it('never turns a planning-document review into a work grade', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: null,
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn(),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const dir = await writeSpec('TASK_2026_099', {
      tasksMd:
        '## Batch 1: Backend — IN PROGRESS\n\n**Recommended Executor**: backend-developer\n',
    });
    for (const file of [
      'task-description-review.md',
      'design-spec-review.md',
      'implementation-plan-review.md',
      'architecture-review.md',
    ]) {
      await writeFile(join(dir, file), 'Verdict: FAIL', 'utf8');
    }
    await svc.harvest();
    expect(grades.writeGrades).not.toHaveBeenCalled();

    // Run ID and session branches exclude document reviews too.
    await writeFile(
      join(dir, 'task-description-review.md'),
      'Verdict: FAIL\nRun ID: run-1',
      'utf8',
    );
    await writeFile(
      join(dir, 'design-spec-review.md'),
      'Verdict: FAIL\nSession ID: session-1',
      'utf8',
    );
    await svc.harvest();
    expect(grades.writeGrades).not.toHaveBeenCalled();

    // A work review in the same folder still grades the lone agent.
    await writeFile(join(dir, 'code-logic-review.md'), 'Verdict: PASS', 'utf8');
    await svc.harvest();
    expect(grades.writeGrades).toHaveBeenCalledTimes(1);
    expect(grades.writeGrades).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      [
        expect.objectContaining({
          taskId: 'TASK_2026_099',
          verdict: 'pass',
          sourceFile: 'code-logic-review.md',
        }),
      ],
      undefined,
    );
  });

  it('lets batch and lane verdicts outrank conflicting reviews', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: null,
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn(),
    };
    const logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const batchDir = await writeSpec('TASK_2026_091', {
      review: 'Verdict: FAIL',
    });
    await writeFile(
      join(batchDir, 'code-style-review.md'),
      'Verdict: PASS',
      'utf8',
    );
    await svc.harvest();
    expect(grades.writeGrades).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      [expect.objectContaining({ verdict: 'pass', evidenceSource: 'batch' })],
      undefined,
    );

    grades.findAttributions.mockReturnValue([
      {
        kind: 'agent',
        slug: 'backend-developer',
        runId: 'run-1',
        sessionId: 'session-1',
        attributionKey: 'run:run-1',
        finalReview: 'approved',
      },
    ]);
    const laneDir = await writeSpec('TASK_2026_092', {
      tasksMd:
        '## Batch 1: Backend — IN PROGRESS\n\n**Recommended Executor**: backend-developer\n',
      review: 'Verdict: FAIL',
    });
    await writeFile(
      join(laneDir, 'code-style-review.md'),
      'Verdict: PASS',
      'utf8',
    );
    await svc.harvest();
    expect(grades.writeGrades).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      [
        expect.objectContaining({
          verdict: 'pass',
          evidenceSource: 'lane-final-review',
        }),
      ],
      undefined,
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      '[spec-harvester] conflicting review verdicts',
      expect.anything(),
    );

    grades.findAttributions.mockReturnValue([
      {
        kind: 'agent',
        slug: 'backend-developer',
        runId: 'run-1',
        sessionId: 'session-1',
        attributionKey: 'run:run-1',
        finalReview: null,
      },
    ]);
    // An unambiguous higher-ranked round wins despite its older mtime.
    const latestDir = await writeSpec('TASK_2026_098', {
      tasksMd:
        '## Batch 1: Backend — IN PROGRESS\n\n**Recommended Executor**: backend-developer\n',
      review: 'Verdict: FAIL',
    });
    await writeFile(
      join(latestDir, 'code-logic-review-2.md'),
      'Verdict: PASS',
      'utf8',
    );
    await utimes(join(latestDir, 'code-logic-review.md'), 2_000, 2_000);
    await utimes(join(latestDir, 'code-logic-review-2.md'), 1_000, 1_000);
    await svc.harvest();
    expect(grades.writeGrades).toHaveBeenLastCalledWith(
      expect.any(String),
      expect.any(String),
      [
        expect.objectContaining({
          taskId: 'TASK_2026_098',
          verdict: 'pass',
          sourceFile: 'code-logic-review-2.md',
          evidenceSource: 'task-review',
        }),
      ],
      undefined,
    );
    expect(logger.warn).not.toHaveBeenCalledWith(
      '[spec-harvester] conflicting review verdicts',
      expect.anything(),
    );

    // Equal-ranked rounds disagree even though the passing file is newer.
    const reviewDir = await writeSpec('TASK_2026_095', {
      tasksMd:
        '## Batch 1: Backend — IN PROGRESS\n\n**Recommended Executor**: backend-developer\n',
      review: 'Verdict: FAIL',
    });
    await writeFile(
      join(reviewDir, 'code-logic-review-2.md'),
      'Verdict: PASS',
      'utf8',
    );
    await writeFile(
      join(reviewDir, 'code-logic-review-r2.md'),
      'Verdict: FAIL',
      'utf8',
    );
    await utimes(join(reviewDir, 'code-logic-review-2.md'), 3_000, 3_000);
    await utimes(join(reviewDir, 'code-logic-review-r2.md'), 2_000, 2_000);
    const priorWrites = grades.writeGrades.mock.calls.length;
    grades.removeAbsent.mockReturnValueOnce(2);
    await svc.harvest();
    expect(grades.writeGrades).toHaveBeenCalledTimes(priorWrites);
    expect(logger.warn).toHaveBeenCalledWith(
      '[spec-harvester] conflicting review verdicts',
      expect.objectContaining({ taskId: 'TASK_2026_095' }),
    );
    expect(grades.removeAbsent).toHaveBeenCalledWith(
      'TASK_2026_095',
      normalizeWorkspaceRoot(root),
      [],
    );
    expect(logger.info).toHaveBeenCalledWith(
      '[spec-harvester] pruned stale grades',
      {
        taskId: 'TASK_2026_095',
        removed: 2,
        kept: 0,
      },
    );
  });

  it('passes the canonical workspace root to grade attribution and writes', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: 'approved',
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn(),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    await writeSpec('TASK_2026_093');
    const suppliedRoot =
      process.platform === 'win32'
        ? `${root.replace(/^[a-zA-Z]:/, (drive) => drive.toUpperCase())}${sep}`
        : `${root}${sep}`;
    await svc.harvest(suppliedRoot);
    const normalized = normalizeWorkspaceRoot(root);
    expect(grades.findAttributions).toHaveBeenCalledWith(
      'TASK_2026_093',
      normalized,
      undefined,
    );
    expect(grades.writeGrades).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      [expect.objectContaining({ workspaceRoot: normalized })],
      undefined,
    );
    expect(grades.removeAbsent).toHaveBeenCalledWith(
      'TASK_2026_093',
      normalized,
      expect.any(Array),
    );
  });

  it('warns once when a batched spec has no grade attributions and still marks it harvested', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn(),
    };
    const logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const dir = await writeSpec('TASK_2026_096');
    expect((await svc.harvest()).harvested).toBe(1);
    expect(
      logger.warn.mock.calls.filter(
        ([message]) =>
          message === '[spec-harvester] no grade attributions for spec batches',
      ),
    ).toHaveLength(1);
    expect(logger.warn).toHaveBeenCalledWith(
      '[spec-harvester] no grade attributions for spec batches',
      { taskId: 'TASK_2026_096', batchCount: 2, attributionCount: 0 },
    );
    expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(true);
  });

  it.each(['attribution', 'write'] as const)(
    'retries after a failed grade %s without marking harvested',
    async (failure) => {
      const attribution = {
        kind: 'agent',
        slug: 'backend-developer',
        runId: 'run-1',
        sessionId: 'session-1',
        attributionKey: 'run:run-1',
        finalReview: 'approved',
      };
      const grades = {
        findAttributions: jest.fn().mockReturnValue([attribution]),
        attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
        writeGrades: writtenAll(),
        removeAbsent: jest.fn().mockReturnValue(0),
        countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
        hasGradeForTask: jest.fn(),
      };
      if (failure === 'attribution')
        grades.findAttributions.mockImplementationOnce(() => {
          throw new Error('unavailable');
        });
      else
        grades.writeGrades.mockImplementationOnce(() => {
          throw new Error('unavailable');
        });
      svc = new SpecHarvesterService(
        makeLogger() as never,
        { getWorkspaceRoot: () => root } as never,
        store as never,
        grades as never,
      );
      const dir = await writeSpec('TASK_2026_094');
      expect((await svc.harvest()).harvested).toBe(0);
      expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(false);
      expect((await svc.harvest()).harvested).toBe(1);
      expect(grades.writeGrades).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        [expect.objectContaining({ taskId: 'TASK_2026_094' })],
        undefined,
      );
      expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(true);
    },
  );

  it('caps persistent grade-write attempts and warnings for an unchanged spec', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: 'approved',
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: jest.fn(() => {
        throw new Error('unavailable');
      }),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn(),
    };
    const logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const dir = await writeSpec('TASK_2026_097');
    for (let attempt = 0; attempt < 5; attempt++) {
      expect((await svc.harvest()).harvested).toBe(0);
    }
    expect(grades.writeGrades).toHaveBeenCalledTimes(3);
    expect(
      logger.warn.mock.calls.filter(
        ([message]) => message === '[spec-harvester] grade write unavailable',
      ),
    ).toHaveLength(3);
    expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(false);
  });

  it('reconciles by task verdict: cancelled without merge defers, done follows the review, others stay pending', async () => {
    await writeSpec('TASK_2026_311', {
      status: 'cancelled',
      review: 'Verdict: APPROVED',
    });
    await writeSpec('TASK_2026_312', { review: 'Verdict: APPROVED' });
    await writeSpec('TASK_2026_313'); // done without a work review
    await writeSpec('TASK_2026_314', {
      status: 'in_progress',
      review: 'Verdict: APPROVED',
    });
    await mkdir(join(specsRoot, 'TASK_2026_315')); // no task.md carrier

    const result = await svc.harvest();

    expect(result).toMatchObject({
      scanned: 4,
      harvested: 3,
      reconciled: 1,
      pending: 1,
      skippedFolders: 1,
      reasons: { 'cancelled-awaiting-merge': 1 },
    });
    const calls = store.reconcileTaskEvents.mock.calls.map(([input]) => input);
    expect(calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          taskId: 'TASK_2026_312',
          succeeded: true,
          verdictSource: 'spec:TASK_2026_312',
        }),
      ]),
    );
    expect(calls).toHaveLength(1);
  });

  it('skips reconcile and grade for a retired cancelled carrier but writes the marker (0e.6)', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn().mockReturnValue(false),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const dir = await writeSpec('TASK_2026_330', {
      status: 'cancelled',
      review: 'Verdict: REJECTED',
      frontmatter: ['labels:', '  - Archived'],
    });

    const result = await svc.harvest();

    expect(result).toMatchObject({
      scanned: 1,
      harvested: 0,
      reconciled: 0,
      pending: 0,
      reasons: { 'skipped-retired': 1 },
      failedTaskIds: [],
    });
    // The whole point of the guard: no `succeeded: false` reconcile and no grade.
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
    expect(grades.findAttributions).not.toHaveBeenCalled();
    expect(grades.writeGrades).not.toHaveBeenCalled();
    const marker = JSON.parse(
      await readFile(join(dir, HARVEST_MARKER_FILE), 'utf8'),
    );
    expect(marker).toMatchObject({ version: 3, taskId: 'TASK_2026_330' });
  });

  it('skips reconcile and grade for a strong-merged retired cancelled carrier (U-P4-1, 0e.6)', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn().mockReturnValue(false),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    // Shape written by strong-merged retirement under U-P4-1: cancelled + archived label, no superseded_by.
    const dir = await writeSpec('TASK_2026_333', {
      status: 'cancelled',
      review: 'Verdict: APPROVED',
      frontmatter: ['labels:', '  - backend', '  - archived'],
    });

    const result = await svc.harvest();

    expect(result).toMatchObject({
      scanned: 1,
      harvested: 0,
      reconciled: 0,
      pending: 0,
      reasons: { 'skipped-retired': 1 },
      failedTaskIds: [],
    });
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
    expect(grades.findAttributions).not.toHaveBeenCalled();
    expect(grades.writeGrades).not.toHaveBeenCalled();
    const marker = JSON.parse(
      await readFile(join(dir, HARVEST_MARKER_FILE), 'utf8'),
    );
    expect(marker).toMatchObject({ version: 3, taskId: 'TASK_2026_333' });
  });

  it('defers the cancelled fallback for a non-retired carrier until merge evidence arrives (0e.6, #1637)', async () => {
    await writeSpec('TASK_2026_331', {
      status: 'cancelled',
      review: 'Verdict: REJECTED',
      frontmatter: ['labels:', '  - maintenance'],
    });

    const result = await svc.harvest();

    expect(result).toMatchObject({
      harvested: 1,
      reconciled: 0,
      failedTaskIds: [],
      reasons: { 'cancelled-awaiting-merge': 1 },
    });
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
  });

  it('re-harvests a retired carrier normally once the mark is withdrawn (0e.6)', async () => {
    const dir = await writeSpec('TASK_2026_332', {
      status: 'cancelled',
      frontmatter: ['labels:', '  - archived'],
    });
    expect(await svc.harvest()).toMatchObject({ harvested: 0, reconciled: 0 });

    // Restore: status and mark both change, so task.md's digest changes.
    await writeFile(
      join(dir, 'task.md'),
      taskMd('TASK_2026_332', 'in_review'),
      'utf8',
    );
    expect(await svc.harvest()).toMatchObject({ pending: 1 });

    await writeFile(
      join(dir, 'task.md'),
      taskMd('TASK_2026_332', 'done'),
      'utf8',
    );
    await writeFile(
      join(dir, 'code-logic-review.md'),
      'Verdict: APPROVED',
      'utf8',
    );
    expect(await svc.harvest()).toMatchObject({ harvested: 1, reconciled: 1 });
    expect(store.reconcileTaskEvents).toHaveBeenCalledWith(
      expect.objectContaining({ succeeded: true }),
    );
  });

  it('logs harvest complete at info with every count even when nothing was harvested', async () => {
    const logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
    );
    await writeSpec('TASK_2026_320', { completed: false });
    await mkdir(join(specsRoot, 'TASK_2026_321'));

    expect(await svc.harvest(undefined, { trigger: 'auto' })).toMatchObject({
      scanned: 1,
      harvested: 0,
      reconciled: 0,
      pending: 1,
      skippedFolders: 1,
    });
    expect(logger.info).toHaveBeenCalledWith(
      '[spec-harvester] harvest complete',
      {
        trigger: 'auto',
        scanned: 1,
        harvested: 0,
        reconciled: 0,
        pending: 1,
        skippedFolders: 1,
        alreadyHarvested: 0,
        completedFromStore: 0,
        storeAvailable: false,
        unrecoverable: 0,
        reviewsWithoutVerdict: 0,
        reviewsUnparsed: 0,
        reasons: { 'close-out-store-unavailable': 1 },
        failedTaskIds: [],
      },
    );
    await svc.harvest();
    expect(logger.info).toHaveBeenLastCalledWith(
      '[spec-harvester] harvest complete',
      expect.objectContaining({
        trigger: 'unspecified',
      }),
    );
  });

  it('counts a grade key owned by another workspace', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: 'approved',
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: jest
        .fn()
        .mockReturnValue({ written: [], refused: 1, failure: null }),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn(),
    };
    const logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    await writeSpec('TASK_2026_330');
    expect((await svc.harvest()).harvested).toBe(0);
    expect(logger.warn).toHaveBeenCalledWith(
      '[spec-harvester] grade key owned by another workspace',
      {
        taskId: 'TASK_2026_330',
        refused: 1,
      },
    );
    expect(grades.removeAbsent).not.toHaveBeenCalled();
  });

  it('reports a retryable failure when the attribution fingerprint fails', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: 'approved',
        },
      ]),
      attributionFingerprint: jest.fn(() => {
        throw new Error('db closed');
      }),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn(),
    };
    const logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const dir = await writeSpec('TASK_2026_331', {
      status: 'done',
      review: 'Verdict: APPROVED\nRun ID: run-1',
    });

    // Artifact-only matching used to keep the run "successful", so close-out
    // treated a real database failure as terminally fine (TASK_2026_2569 B).
    await expect(svc.harvestTask(root, 'TASK_2026_331')).resolves.toMatchObject(
      {
        outcome: 'harvest-failed',
        reasons: expect.objectContaining({
          'attribution-fingerprint-failed': 1,
        }),
      },
    );
    expect(grades.writeGrades).not.toHaveBeenCalled();
    expect(grades.removeAbsent).not.toHaveBeenCalled();
    expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(false);
  });

  it('never prunes after an incomplete grade write and reports what persisted', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: 'approved',
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      // One row persisted, then an upsert threw: the run must report that one
      // row, not zero, and must not prune (TASK_2026_2569 D).
      writeGrades: jest.fn().mockReturnValue({
        written: ['agent:backend-developer:run:run-1'],
        refused: 0,
        failure: 'SqliteError',
      }),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(0),
      hasGradeForTask: jest.fn(),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const dir = await writeSpec('TASK_2026_332', {
      status: 'done',
      review: 'Verdict: APPROVED\nRun ID: run-1',
    });

    await expect(svc.harvestTask(root, 'TASK_2026_332')).resolves.toMatchObject(
      {
        outcome: 'harvest-failed',
        graded: 1,
        reasons: expect.objectContaining({ 'grade-write-incomplete': 1 }),
      },
    );
    expect(grades.removeAbsent).not.toHaveBeenCalled();
    expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(false);
  });

  it('counts a qualified skill slug that matches no registry row', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      countUnresolvedSkillSlugs: jest.fn().mockReturnValue(2),
      hasGradeForTask: jest.fn(),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    await writeSpec('TASK_2026_333', {
      status: 'done',
      review: 'Verdict: APPROVED',
    });

    // The exclusion stays; only its visibility changes (TASK_2026_2569 C).
    await expect(svc.harvestTask(root, 'TASK_2026_333')).resolves.toMatchObject(
      {
        reasons: expect.objectContaining({ 'unresolved-skill-slug': 2 }),
      },
    );
  });

  it('still grades when the unresolved slug counter throws', async () => {
    const grades = {
      findAttributions: jest.fn().mockReturnValue([
        {
          kind: 'agent',
          slug: 'backend-developer',
          runId: 'run-1',
          sessionId: 'session-1',
          attributionKey: 'run:run-1',
          finalReview: 'approved',
        },
      ]),
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn().mockReturnValue(0),
      // A diagnostic count must never hold a task or cost it its grades.
      countUnresolvedSkillSlugs: jest.fn(() => {
        throw new Error('no such column');
      }),
      hasGradeForTask: jest.fn(),
    };
    const logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    await writeSpec('TASK_2026_334', {
      status: 'done',
      review: 'Verdict: APPROVED\nRun ID: run-1',
    });

    await expect(svc.harvestTask(root, 'TASK_2026_334')).resolves.toMatchObject(
      {
        outcome: 'harvested',
        graded: 1,
      },
    );
    expect(grades.writeGrades).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      '[spec-harvester] unresolved slug count unavailable',
      expect.objectContaining({ taskId: 'TASK_2026_334' }),
    );
  });

  // ─── Task 3.2: degradation — runtime without `.ptah/specs` ─────────────────
  it('reconciles nothing and does not throw when `.ptah/specs` is absent', async () => {
    const bare = await mkdtemp(join(tmpdir(), 'spec-harvest-bare-'));
    try {
      const logger = makeLogger();
      const bareSvc = new SpecHarvesterService(
        logger as never,
        { getWorkspaceRoot: () => bare } as never,
        store as never,
      );

      // readSpecs' readdir catch → [] no-op; the taskId threading is unreached.
      const result = await bareSvc.harvest();

      expect(result).toMatchObject({
        scanned: 0,
        harvested: 0,
        reconciled: 0,
        pending: 0,
        skippedFolders: 0,
      });
      expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
      expect(logger.error).not.toHaveBeenCalled();
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
  });

  it('classifies specs for the cleanup UI', async () => {
    await writeSpec('TASK_2026_A', { completed: false }); // active
    await writeSpec('TASK_2026_B'); // complete-unharvested
    await writeSpec('TASK_2026_C', { harvestedAt: 1 }); // harvested

    const specs = await svc.listSpecs();
    const byId = Object.fromEntries(specs.map((s) => [s.taskId, s.status]));
    expect(byId['TASK_2026_A']).toBe('active');
    expect(byId['TASK_2026_B']).toBe('complete-unharvested');
    expect(byId['TASK_2026_C']).toBe('harvested');
  });

  it('archives stale harvested specs and leaves active ones untouched', async () => {
    const staleDir = await writeSpec('TASK_2026_OLD', { harvestedAt: 1 });
    const activeDir = await writeSpec('TASK_2026_LIVE', { completed: false });

    const result = await svc.clearStaleSpecs(undefined, {
      retentionDays: 0,
      mode: 'archive',
    });

    expect(result.cleared).toBe(1);
    expect(result.taskIds).toEqual(['TASK_2026_OLD']);
    expect(await fileExists(staleDir)).toBe(false);
    expect(await fileExists(join(specsRoot, '.archive', 'TASK_2026_OLD'))).toBe(
      true,
    );
    expect(await fileExists(activeDir)).toBe(true);
  });

  it('returns graded findings for a slug from completed specs', async () => {
    await writeSpec('TASK_2026_F', {
      review: 'VERDICT: backend missed a null check',
    });

    const findings = await svc.getRecentFindings('backend-developer');
    expect(findings).toContain('backend missed a null check');

    const none = await svc.getRecentFindings('unrelated-agent');
    expect(none).toBeNull();
  });

  it('looks up grades for findings in the current workspace only', async () => {
    const grades = {
      attributionFingerprint: jest.fn().mockReturnValue('a'.repeat(64)),
      findAttributions: jest.fn(),
      writeGrades: writtenAll(),
      removeAbsent: jest.fn(),
      hasGradeForTask: jest.fn().mockReturnValue(true),
    };
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    await writeSpec('TASK_2026_G', {
      review: 'VERDICT: graded writer finding',
    });

    expect(await svc.getRecentFindings('writer', 'agent')).toContain(
      'graded writer finding',
    );
    expect(grades.hasGradeForTask).toHaveBeenCalledWith(
      'TASK_2026_G',
      'writer',
      'agent',
      normalizeWorkspaceRoot(root),
    );
  });
});

// ─── Real-store task-level reconciliation ────────────────────────────────────
//
// The mock-store tests above prove the harvester passes the task verdict and
// workspace to the store. These tests wire a REAL SkillInvocationEventStore
// (and, for grades, a real SkillTaskGradeStore) against an in-memory
// better-sqlite3 DB so the stamped rows, the `reconciled_at` guard and the
// cross-workspace grade guard are observed end to end.
//
// Skipped when the native module can't load (ABI mismatch), matching
// skill-candidate.store.spec.ts.

interface BetterSqliteDb {
  exec(sql: string): void;
  prepare(sql: string): {
    run(...args: unknown[]): unknown;
    get(...args: unknown[]): unknown;
    all(...args: unknown[]): unknown[];
  };
  close(): void;
}

let nativeAvailable = false;
try {
  const DB = require('better-sqlite3') as new (path: string) => {
    close(): void;
  };
  const probe = new DB(':memory:');
  probe.close();
  nativeAvailable = true;
} catch {
  nativeAvailable = false;
}

const maybe = nativeAvailable ? it : it.skip;

const DatabaseCtor = nativeAvailable
  ? (require('better-sqlite3') as new (path: string) => BetterSqliteDb)
  : null;

function createEventsDb(): BetterSqliteDb {
  if (!DatabaseCtor) throw new Error('native not available');
  const db = new DatabaseCtor(':memory:');
  db.exec(`
    CREATE TABLE skill_invocation_events (
      id TEXT PRIMARY KEY,
      skill_slug TEXT NOT NULL,
      session_id TEXT NOT NULL,
      context_id TEXT,
      source TEXT NOT NULL,
      succeeded INTEGER NOT NULL,
      is_error INTEGER NOT NULL,
      invoked_at INTEGER NOT NULL,
      reconciled_at INTEGER,
      verdict_source TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      cache_read_tokens INTEGER,
      cache_creation_tokens INTEGER,
      cost_usd REAL,
      duration_ms INTEGER,
      tool_count INTEGER,
      task_id TEXT,
      -- Migration 0037 appends this last, nullable, with no default.
      workspace_root TEXT
    );
    CREATE INDEX idx_skill_inv_events_task
      ON skill_invocation_events(skill_slug, task_id);
  `);
  db.exec(MIGRATIONS.find((m) => m.version === 55)?.sql ?? '');
  return db;
}

/** Add the grade table (0056) and the attribution tables `findAttributions` reads. */
function addGradeTables(db: BetterSqliteDb, agents: readonly string[]): void {
  const sql = MIGRATIONS.find((migration) => migration.version === 56)?.sql;
  const schema = sql?.match(
    /CREATE TABLE skill_task_grades \([\s\S]*?CREATE INDEX idx_skill_task_grades_run ON skill_task_grades\(run_id\);/,
  )?.[0];
  if (!schema) throw new Error('Migration 0056 grade schema unavailable');
  db.exec(schema);
  // Migration 0075 grade keys.
  db.exec(`ALTER TABLE skill_task_grades ADD COLUMN phase_kind TEXT;
    ALTER TABLE skill_task_grades ADD COLUMN executor_kind TEXT;`);
  db.exec(`CREATE TABLE skill_registry (slug TEXT, kind TEXT);
    CREATE TABLE session_task_links (workspace_root TEXT, session_id TEXT, task_id TEXT);
    CREATE TABLE lane_outcome_records (
      run_id TEXT, subagent_session_id TEXT, parent_session_id TEXT, final_review TEXT, task_id TEXT,
      workspace_root TEXT, role TEXT, executor_kind TEXT, phase_kind TEXT
    );`);
  for (const slug of agents)
    db.prepare('INSERT INTO skill_registry (slug, kind) VALUES (?, ?)').run(
      slug,
      'agent',
    );
}

function makeRealStore(db: BetterSqliteDb): SkillInvocationEventStore {
  const connection = { db, vecExtensionLoaded: false, isOpen: true };
  return new SkillInvocationEventStore(
    makeLogger() as never,
    connection as never,
  );
}

function makeRealGradeStore(db: BetterSqliteDb): SkillTaskGradeStore {
  const connection = { db, vecExtensionLoaded: false, isOpen: true };
  return new SkillTaskGradeStore(makeLogger() as never, connection as never);
}

/** Write a done spec folder whose final work review carries `verdict`. */
async function writeReviewedSpec(
  specsRoot: string,
  taskId: string,
  verdict: 'APPROVED' | 'REJECTED',
  status: 'done' | 'cancelled' = 'done',
): Promise<string> {
  const dir = join(specsRoot, taskId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'task.md'), taskMd(taskId, status), 'utf8');
  await writeFile(
    join(dir, 'code-logic-review.md'),
    `Verdict: ${verdict}`,
    'utf8',
  );
  return dir;
}

interface VerdictRow {
  invoked_at: number;
  succeeded: number;
  reconciled_at: number | null;
  verdict_source: string | null;
}

function eventRows(db: BetterSqliteDb): VerdictRow[] {
  return db
    .prepare(
      `SELECT invoked_at, succeeded, reconciled_at, verdict_source
       FROM skill_invocation_events ORDER BY invoked_at`,
    )
    .all() as VerdictRow[];
}

function recordRun(
  store: SkillInvocationEventStore,
  slug: string,
  invokedAt: number,
  taskId: string | null,
  workspaceRoot: string | null,
  options: { source?: string; runId?: string } = {},
): void {
  store.recordSkillEvent({
    skillSlug: slug,
    sessionId: `sess-${invokedAt}`,
    contextId: null,
    source: options.source ?? 'subagent',
    succeeded: true, // optimistic, as onSubagentStop records it
    isError: false,
    invokedAt,
    taskId,
    workspaceRoot,
    runId: options.runId ?? null,
  });
}

describe('SpecHarvesterService — real-store task reconciliation', () => {
  let root: string;
  let specsRoot: string;
  let db: BetterSqliteDb;
  let store: SkillInvocationEventStore;
  let svc: SpecHarvesterService;

  beforeEach(async () => {
    if (!nativeAvailable) return;
    root = await mkdtemp(join(tmpdir(), 'spec-harvest-real-'));
    specsRoot = join(root, '.ptah', 'specs');
    await mkdir(specsRoot, { recursive: true });
    db = createEventsDb();
    store = makeRealStore(db);
    svc = new SpecHarvesterService(
      makeLogger() as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
    );
  });

  afterEach(async () => {
    if (!nativeAvailable) return;
    db.close();
    await rm(root, { recursive: true, force: true });
  });

  maybe(
    'flips every event of a done task with a rejecting final review to failed',
    async () => {
      recordRun(store, 'backend-developer', 1, 'TASK_2026_001', root);
      recordRun(
        store,
        'frontend-developer',
        2,
        'TASK_2026_001',
        `${root}${sep}`,
      );
      recordRun(store, 'some-skill', 3, 'TASK_2026_001', root, {
        source: 'tool-use',
      });
      await writeReviewedSpec(specsRoot, 'TASK_2026_001', 'REJECTED');

      const result = await svc.harvest();

      expect(result).toMatchObject({ harvested: 1, reconciled: 3 });
      for (const row of eventRows(db)) {
        expect(row).toMatchObject({
          succeeded: 0,
          verdict_source: 'spec:TASK_2026_001',
        });
        expect(row.reconciled_at).not.toBeNull();
      }
    },
  );

  maybe(
    'reconciles and grades the external worktree while excluding a nested foreign repository',
    async () => {
      const taskId = 'TASK_2026_510';
      const external = await mkdtemp(join(tmpdir(), 'spec-external-'));
      try {
        const foreign = join(root, 'foreign');
        await mkdir(join(foreign, '.git'), { recursive: true });
        const dir = await writeReviewedSpec(specsRoot, taskId, 'REJECTED');
        await writeFile(
          join(dir, 'code-logic-review.md'),
          'Verdict: REJECTED\nRun ID: external-run',
          'utf8',
        );
        addGradeTables(db, []);
        const insertLane = db.prepare(`INSERT INTO lane_outcome_records
        (run_id, task_id, workspace_root, role, executor_kind, final_review) VALUES (?, ?, ?, ?, ?, ?)`);
        insertLane.run(
          'external-run',
          taskId,
          normalizeWorkspaceRoot(external),
          'backend-developer',
          'cli',
          null,
        );
        insertLane.run(
          'foreign-run',
          taskId,
          normalizeWorkspaceRoot(foreign),
          'backend-developer',
          'cli',
          'approved',
        );
        recordRun(store, 'skill-one', 1, taskId, external, {
          source: 'tool-use',
        });
        recordRun(store, 'skill-two', 2, taskId, foreign, {
          source: 'tool-use',
        });
        svc = new SpecHarvesterService(
          makeLogger() as never,
          { getWorkspaceRoot: () => root } as never,
          store,
          makeRealGradeStore(db),
          mergedLedger([root, external], [taskId]),
        );

        expect(await svc.harvest()).toMatchObject({
          harvested: 1,
          reconciled: 1,
          completedFromStore: 1,
        });
        expect(eventRows(db)).toMatchObject([
          { succeeded: 0 },
          { succeeded: 1, reconciled_at: null },
        ]);
        expect(
          db.prepare('SELECT run_id, verdict FROM skill_task_grades').all(),
        ).toEqual([{ run_id: 'external-run', verdict: 'fail' }]);
      } finally {
        await rm(external, { recursive: true, force: true });
      }
    },
  );

  maybe(
    'never reconciles NULL-task, NULL-root or other-workspace events (no time-window fallback)',
    async () => {
      const dir = await writeReviewedSpec(
        specsRoot,
        'TASK_2026_002',
        'APPROVED',
      );
      recordRun(store, 'backend-developer', 1_700_000_000_000, null, root);
      recordRun(
        store,
        'backend-developer',
        1_700_000_000_001,
        'TASK_2026_002',
        null,
      );
      recordRun(
        store,
        'backend-developer',
        1_700_000_000_002,
        'TASK_2026_002',
        join(tmpdir(), 'another-repo'),
      );
      // The spec's file-mtime window brackets every event above.
      await utimes(
        join(dir, 'task.md'),
        new Date(1_699_999_990_000),
        new Date(1_699_999_990_000),
      );

      expect(await svc.harvest()).toMatchObject({
        harvested: 1,
        reconciled: 0,
      });
      for (const row of eventRows(db)) {
        expect(row).toMatchObject({
          succeeded: 1,
          reconciled_at: null,
          verdict_source: null,
        });
      }
    },
  );

  maybe.each(['APPROVED', 'REJECTED'] as const)(
    'a later merge applies the %s review after deferring a cancelled fallback',
    async (review) => {
      const taskId = 'TASK_2026_004';
      recordRun(store, 'backend-developer', 1, taskId, root);
      await writeReviewedSpec(specsRoot, taskId, review, 'cancelled');

      // First harvest: no merged record yet. The cancelled fallback is deferred,
      // so the optimistic event stays unreconciled instead of being stamped
      // failed by the one-time guard.
      expect(await svc.harvest()).toMatchObject({
        harvested: 1,
        reconciled: 0,
        reasons: { 'cancelled-awaiting-merge': 1 },
      });
      expect(await svc.harvest()).toMatchObject({
        alreadyHarvested: 1,
        reconciled: 0,
        reasons: { 'cancelled-awaiting-merge': 1 },
      });
      expect(eventRows(db)).toMatchObject([
        { succeeded: 1, reconciled_at: null, verdict_source: null },
      ]);

      // The merged record arrives later with the work review. The marker
      // already matches (the artifacts did not change), but reconciliation runs
      // before the marker check, so the later verdict still reaches the row.
      const mergedSvc = new SpecHarvesterService(
        makeLogger() as never,
        { getWorkspaceRoot: () => root } as never,
        store as never,
        undefined,
        mergedLedger([root], [taskId]),
      );
      expect(await mergedSvc.harvest()).toMatchObject({
        harvested: 0,
        alreadyHarvested: 1,
        reconciled: 1,
      });
      expect(eventRows(db)).toMatchObject([
        {
          succeeded: review === 'APPROVED' ? 1 : 0,
          verdict_source: `spec:${taskId}`,
        },
      ]);
      expect(eventRows(db)[0].reconciled_at).not.toBeNull();
    },
  );

  maybe(
    'does not double-reconcile across repeated harvests (reconciled_at guard)',
    async () => {
      recordRun(store, 'backend-developer', 1, 'TASK_2026_003', root);
      const dir = await writeReviewedSpec(
        specsRoot,
        'TASK_2026_003',
        'APPROVED',
      );

      const first = await svc.harvest();
      expect(first).toMatchObject({ harvested: 1, reconciled: 1 });
      const [afterFirst] = eventRows(db);
      expect(afterFirst.succeeded).toBe(1);
      expect(afterFirst.reconciled_at).not.toBeNull();

      // Marker current: nothing to harvest, and the store finds no open rows.
      expect(await svc.harvest()).toMatchObject({
        harvested: 0,
        reconciled: 0,
      });

      // Even with the marker gone and the verdict flipped, a reconciled row stays.
      await rm(join(dir, HARVEST_MARKER_FILE), { force: true });
      await writeFile(
        join(dir, 'code-logic-review.md'),
        'Verdict: REJECTED',
        'utf8',
      );
      expect(await svc.harvest()).toMatchObject({
        harvested: 1,
        reconciled: 0,
      });
      expect(eventRows(db)).toEqual([afterFirst]);
    },
  );
});

describe('SpecHarvesterService — two workspaces sharing a task id (R7)', () => {
  const TASK = 'TASK_2026_001';
  const AGENTS = ['backend-developer', 'frontend-developer'] as const;
  let rootA: string;
  let rootB: string;
  let db: BetterSqliteDb;
  let events: SkillInvocationEventStore;
  let logger: ReturnType<typeof makeLogger>;
  let svc: SpecHarvesterService;

  beforeEach(async () => {
    if (!nativeAvailable) return;
    rootA = await mkdtemp(join(tmpdir(), 'spec-harvest-ws-a-'));
    rootB = await mkdtemp(join(tmpdir(), 'spec-harvest-ws-b-'));
    db = createEventsDb();
    addGradeTables(db, AGENTS);
    events = makeRealStore(db);
    logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => rootA } as never,
      events as never,
      makeRealGradeStore(db),
    );
  });

  afterEach(async () => {
    if (!nativeAvailable) return;
    db.close();
    await rm(rootA, { recursive: true, force: true });
    await rm(rootB, { recursive: true, force: true });
  });

  /** A done + approved spec already carrying a v2 marker for its current digest. */
  async function writeV2HarvestedSpec(workspaceRoot: string): Promise<void> {
    const specsRoot = join(workspaceRoot, '.ptah', 'specs');
    const dir = await writeReviewedSpec(specsRoot, TASK, 'APPROVED');
    const digest = (await extractSpec(dir, specsRoot))?.artifactDigest;
    if (!digest) throw new Error('fixture spec did not parse');
    await writeFile(
      join(dir, HARVEST_MARKER_FILE),
      JSON.stringify({
        version: 2,
        artifactDigest: digest,
        taskId: TASK,
        harvestedAt: 1,
        reconciledCount: 0,
      }),
      'utf8',
    );
  }

  function gradeRows(): unknown[] {
    return db
      .prepare(
        'SELECT * FROM skill_task_grades ORDER BY workspace_root, attribution_key',
      )
      .all();
  }

  function gradeCount(workspaceRoot: string): number {
    const row = db
      .prepare(
        'SELECT COUNT(*) AS n FROM skill_task_grades WHERE workspace_root = ?',
      )
      .get(normalizeWorkspaceRoot(workspaceRoot)) as { n: number };
    return row.n;
  }

  function openEvents(workspaceRoot: string): number {
    const row = db
      .prepare(
        `SELECT COUNT(*) AS n FROM skill_invocation_events
      WHERE workspace_root = ? AND reconciled_at IS NULL`,
      )
      .get(workspaceRoot) as { n: number };
    return row.n;
  }

  maybe(
    'grades a phase lane added after harvest and upgrades a marker missing attributionDigest once',
    async () => {
      const dir = await writeReviewedSpec(
        join(rootA, '.ptah', 'specs'),
        TASK,
        'APPROVED',
      );
      expect(await svc.harvestTask(rootA, TASK)).toMatchObject({
        outcome: 'harvested',
      });
      expect(await svc.harvestTask(rootA, TASK)).toMatchObject({
        outcome: 'already-harvested',
      });

      db.prepare(
        `INSERT INTO lane_outcome_records
      (run_id, task_id, workspace_root, executor_kind, phase_kind, final_review)
      VALUES (?, ?, ?, ?, ?, ?)`,
      ).run('late-phase', TASK, rootA, 'cli', 'tests', 'approved');
      expect(await svc.harvestTask(rootA, TASK)).toMatchObject({
        outcome: 'harvested',
      });
      expect(
        db
          .prepare(
            `SELECT subject_kind, subject_slug, verdict FROM skill_task_grades
      WHERE task_id = ? AND attribution_key = ?`,
          )
          .get(TASK, 'run:late-phase'),
      ).toMatchObject({
        subject_kind: 'phase',
        subject_slug: 'tests',
        verdict: 'pass',
      });
      expect(await svc.harvestTask(rootA, TASK)).toMatchObject({
        outcome: 'already-harvested',
      });

      const markerPath = join(dir, HARVEST_MARKER_FILE);
      const marker = JSON.parse(await readFile(markerPath, 'utf8')) as Record<
        string,
        unknown
      >;
      delete marker['attributionDigest'];
      await writeFile(markerPath, JSON.stringify(marker), 'utf8');
      expect(await svc.harvestTask(rootA, TASK)).toMatchObject({
        outcome: 'harvested',
      });
      expect(await svc.harvestTask(rootA, TASK)).toMatchObject({
        outcome: 'already-harvested',
      });
    },
  );

  maybe(
    'upgrades v2 markers and keeps each workspace to its own grades and events',
    async () => {
      let at = 1;
      for (const [label, workspaceRoot] of [
        ['a', rootA],
        ['b', rootB],
      ] as const) {
        await writeV2HarvestedSpec(workspaceRoot);
        for (const slug of AGENTS) {
          recordRun(events, slug, at++, TASK, workspaceRoot, {
            runId: `run-${label}-${slug}`,
          });
        }
      }

      // Round 1: A, then B. Each harvest touches only its own workspace.
      expect(await svc.harvest(rootA)).toMatchObject({
        harvested: 1,
        reconciled: 2,
      });
      expect(openEvents(rootA)).toBe(0);
      expect(openEvents(rootB)).toBe(2);
      expect(gradeCount(rootA)).toBe(AGENTS.length);
      expect(gradeCount(rootB)).toBe(0);

      expect(await svc.harvest(rootB)).toMatchObject({
        harvested: 1,
        reconciled: 2,
      });
      expect(openEvents(rootB)).toBe(0);
      expect(gradeCount(rootA)).toBe(AGENTS.length);
      expect(gradeCount(rootB)).toBe(AGENTS.length);
      expect(gradeRows()).toHaveLength(AGENTS.length * 2);
      const verdicts = db
        .prepare(
          'SELECT DISTINCT succeeded, verdict_source FROM skill_invocation_events',
        )
        .all();
      expect(verdicts).toEqual([
        { succeeded: 1, verdict_source: `spec:${TASK}` },
      ]);

      // Round 2: both again. Nothing reconciles, no grade row moves or repeats.
      const grades = JSON.stringify(gradeRows());
      const eventsBefore = JSON.stringify(eventRows(db));
      expect(await svc.harvest(rootA)).toMatchObject({
        harvested: 0,
        reconciled: 0,
      });
      expect(await svc.harvest(rootB)).toMatchObject({
        harvested: 0,
        reconciled: 0,
      });
      expect(JSON.stringify(gradeRows())).toBe(grades);
      expect(JSON.stringify(eventRows(db))).toBe(eventsBefore);
      expect(logger.warn).not.toHaveBeenCalledWith(
        '[spec-harvester] grade key owned by another workspace',
        expect.anything(),
      );
    },
  );

  maybe(
    'never overwrites a colliding grade key owned by the other workspace',
    async () => {
      let at = 1;
      for (const workspaceRoot of [rootA, rootB]) {
        await writeV2HarvestedSpec(workspaceRoot);
        // Same run id in both workspaces -> same grade key for backend-developer.
        recordRun(events, 'backend-developer', at++, TASK, workspaceRoot, {
          runId: 'run-shared',
        });
      }

      await svc.harvest(rootA);
      const owned = JSON.stringify(gradeRows());
      expect(gradeCount(rootA)).toBe(1);

      expect(await svc.harvest(rootB)).toMatchObject({
        harvested: 0,
        reconciled: 1,
        failedTaskIds: [TASK],
        reasons: { 'cross-repo-key-collision': 1 },
      });
      expect(logger.warn).toHaveBeenCalledWith(
        '[spec-harvester] grade key owned by another workspace',
        {
          taskId: TASK,
          refused: 1,
        },
      );
      expect(JSON.stringify(gradeRows())).toBe(owned);
      expect(gradeCount(rootB)).toBe(0);
    },
  );
});

describe('SpecHarvesterService — carrier-less folder warning', () => {
  let root: string;
  let specsRoot: string;
  let logger: ReturnType<typeof makeLogger>;
  let svc: SpecHarvesterService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'spec-harvest-warn-'));
    specsRoot = join(root, '.ptah', 'specs');
    await mkdir(specsRoot, { recursive: true });
    logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: jest.fn(() => root) } as never,
      { reconcileTaskEvents: jest.fn().mockReturnValue(0) } as never,
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('warns exactly once, naming the carrier-less folder', async () => {
    await mkdir(join(specsRoot, 'TASK_2026_LEGACY'), { recursive: true });
    await writeFile(
      join(specsRoot, 'TASK_2026_LEGACY', 'context.md'),
      'prose but no carrier',
      'utf8',
    );

    await svc.harvest();

    expect(logger.warn).toHaveBeenCalledTimes(1);
    const [message, payload] = logger.warn.mock.calls[0];
    expect(String(message)).toContain('task.md');
    expect((payload as { folders: string[] }).folders).toEqual([
      'TASK_2026_LEGACY',
    ]);
  });

  it('skips carrier-less folders without extraction and warns again when the set changes', async () => {
    await mkdir(join(specsRoot, 'TASK_2026_LEGACY'));
    const extract = jest.spyOn(specExtractor, 'extractSpec');
    try {
      await svc.harvest();
      await svc.harvest();
      expect(logger.warn).toHaveBeenCalledTimes(1);
      await mkdir(join(specsRoot, 'TASK_2026_OTHER'));
      await svc.harvest();
      expect(logger.warn).toHaveBeenCalledTimes(2);
      // A definite miss (no carrier file) never needs the full extraction.
      expect(extract).not.toHaveBeenCalled();
    } finally {
      extract.mockRestore();
    }
  });

  it('re-reads a folder whose carrier exists but yields no spec, every run', async () => {
    const dir = join(specsRoot, 'TASK_2026_BROKEN');
    await mkdir(dir);
    await writeFile(join(dir, 'task.md'), 'no frontmatter here', 'utf8');
    const extract = jest.spyOn(specExtractor, 'extractSpec');
    try {
      await svc.harvest();
      await svc.harvest();
      // Not cached: a transient read failure looks the same as this from
      // outside extractSpec, and must not hide the folder.
      expect(extract).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalledTimes(1);
    } finally {
      extract.mockRestore();
    }
  });

  it('keys the skipped-set warning per specs root', async () => {
    const otherRoot = await mkdtemp(join(tmpdir(), 'spec-harvest-warn-b-'));
    try {
      await mkdir(join(specsRoot, 'TASK_2026_A'));
      await mkdir(join(otherRoot, '.ptah', 'specs', 'TASK_2026_B'), {
        recursive: true,
      });

      await svc.harvest(root);
      await svc.harvest(otherRoot);
      await svc.harvest(root);
      await svc.harvest(otherRoot);

      // One warn per root, not one per alternating call.
      expect(logger.warn).toHaveBeenCalledTimes(2);
    } finally {
      await rm(otherRoot, { recursive: true, force: true });
    }
  });

  it('names every skipped folder in ONE warn, not one warn per folder', async () => {
    const names = ['TASK_2026_150', 'TASK_2026_151', 'TASK_2026_152'];
    for (const name of names) {
      await mkdir(join(specsRoot, name), { recursive: true });
    }

    await svc.harvest();

    // R8: a workspace with a dozen carrier-less folders must not produce a
    // dozen log lines.
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const payload = logger.warn.mock.calls[0][1] as { folders: string[] };
    expect(payload.folders.sort()).toEqual(names);
  });

  it('stays silent when every TASK_* folder carries a valid task.md', async () => {
    const dir = join(specsRoot, 'TASK_2026_200');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'task.md'),
      taskMd('TASK_2026_200', 'done'),
      'utf8',
    );

    await svc.harvest();

    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('SpecHarvesterService.harvestTask (task-end hook)', () => {
  let root: string;
  let specsRoot: string;
  let store: { reconcileTaskEvents: jest.Mock };
  let logger: ReturnType<typeof makeLogger>;
  let svc: SpecHarvesterService;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'spec-harvest-task-'));
    specsRoot = join(root, '.ptah', 'specs');
    await mkdir(specsRoot, { recursive: true });
    store = { reconcileTaskEvents: jest.fn().mockReturnValue(1) };
    logger = makeLogger();
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function writeTaskSpec(
    taskId: string,
    status: 'done' | 'cancelled' | 'in_progress' = 'done',
  ): Promise<string> {
    const dir = join(specsRoot, taskId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'task.md'), taskMd(taskId, status), 'utf8');
    await writeFile(
      join(dir, 'code-logic-review.md'),
      'Verdict: APPROVED',
      'utf8',
    );
    return dir;
  }

  it('harvests only the named task: other finished specs keep no marker and get no reconcile call', async () => {
    const target = await writeTaskSpec('TASK_2026_301');
    const other = await writeTaskSpec('TASK_2026_302');

    const result = await svc.harvestTask(root, 'TASK_2026_301');

    expect(result).toMatchObject({ outcome: 'harvested', reconciled: 1 });
    expect(await fileExists(join(target, HARVEST_MARKER_FILE))).toBe(true);
    expect(await fileExists(join(other, HARVEST_MARKER_FILE))).toBe(false);
    expect(store.reconcileTaskEvents).toHaveBeenCalledTimes(1);
    expect(store.reconcileTaskEvents).toHaveBeenCalledWith(
      expect.objectContaining({
        taskId: 'TASK_2026_301',
        workspaceRoot: normalizeWorkspaceRoot(root),
        succeeded: true,
      }),
    );
    // The other spec is still harvested by a later full run.
    expect(await svc.harvest()).toMatchObject({ harvested: 1 });
    expect(await fileExists(join(other, HARVEST_MARKER_FILE))).toBe(true);
  });

  it('reports already-harvested when the current marker matches, still reconciling open events', async () => {
    await writeTaskSpec('TASK_2026_303');
    expect(await svc.harvestTask(root, 'TASK_2026_303')).toMatchObject({
      outcome: 'harvested',
      reconciled: 1,
    });
    store.reconcileTaskEvents.mockReturnValue(0);

    expect(await svc.harvestTask(root, 'TASK_2026_303')).toMatchObject({
      outcome: 'already-harvested',
      reconciled: 0,
    });
    expect(store.reconcileTaskEvents).toHaveBeenCalledTimes(2);
  });

  it('reports no-carrier for a missing folder, a folder without task.md, and a missing specs root', async () => {
    await mkdir(join(specsRoot, 'TASK_2026_305'), { recursive: true });

    expect(await svc.harvestTask(root, 'TASK_2026_304')).toMatchObject({
      outcome: 'no-carrier',
      reconciled: 0,
    });
    expect(await svc.harvestTask(root, 'TASK_2026_305')).toMatchObject({
      outcome: 'no-carrier',
      reconciled: 0,
    });
    const bare = await mkdtemp(join(tmpdir(), 'spec-harvest-task-bare-'));
    try {
      expect(await svc.harvestTask(bare, 'TASK_2026_304')).toMatchObject({
        outcome: 'no-carrier',
        reconciled: 0,
      });
    } finally {
      await rm(bare, { recursive: true, force: true });
    }
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
  });

  it('reports not-completed for an open task and writes nothing', async () => {
    const dir = await writeTaskSpec('TASK_2026_306', 'in_progress');

    expect(await svc.harvestTask(root, 'TASK_2026_306')).toMatchObject({
      outcome: 'not-completed',
      reconciled: 0,
    });
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
    expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(false);
  });

  it('reports not-completed for a retired cancelled carrier and writes the marker (0e.6)', async () => {
    const dir = join(specsRoot, 'TASK_2026_340');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'task.md'),
      taskMd('TASK_2026_340', 'cancelled', ['labels:', '  - archived']),
      'utf8',
    );
    await writeFile(
      join(dir, 'code-logic-review.md'),
      'Verdict: REJECTED',
      'utf8',
    );

    const result = await svc.harvestTask(root, 'TASK_2026_340');

    expect(result).toMatchObject({ outcome: 'not-completed', reconciled: 0 });
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
    expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(true);
  });

  it('refuses a task id that is not one path segment, and a relative workspace root', async () => {
    await writeTaskSpec('TASK_2026_307');

    for (const taskId of [
      '',
      '.',
      '..',
      '../TASK_2026_307',
      'TASK_2026_307/x',
      'TASK\\2026',
    ]) {
      expect(await svc.harvestTask(root, taskId)).toMatchObject({
        outcome: 'harvest-failed',
        reconciled: 0,
      });
    }
    expect(
      await svc.harvestTask('relative/root', 'TASK_2026_307'),
    ).toMatchObject({ outcome: 'harvest-failed', reconciled: 0 });
    expect(store.reconcileTaskEvents).not.toHaveBeenCalled();
  });

  it('reports harvest-failed when the grades cannot be written, and writes no marker', async () => {
    const grades = {
      findAttributions: jest.fn(() => {
        throw new Error('db closed');
      }),
      writeGrades: jest.fn(),
      removeAbsent: jest.fn(),
      hasGradeForTask: jest.fn(),
    };
    svc = new SpecHarvesterService(
      logger as never,
      { getWorkspaceRoot: () => root } as never,
      store as never,
      grades as never,
    );
    const dir = await writeTaskSpec('TASK_2026_308');

    expect(await svc.harvestTask(root, 'TASK_2026_308')).toMatchObject({
      outcome: 'harvest-failed',
      reconciled: 1,
    });
    expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(false);
  });

  const writable =
    typeof process.getuid !== 'function' || process.getuid() !== 0;
  (writable && process.platform !== 'win32' ? it : it.skip)(
    'reports harvest-failed when the marker is not written, while harvest() keeps counting it as harvested',
    async () => {
      const { chmod } = await import('node:fs/promises');
      const dir = await writeTaskSpec('TASK_2026_309');
      await chmod(dir, 0o555);
      try {
        expect(await svc.harvestTask(root, 'TASK_2026_309')).toMatchObject({
          outcome: 'harvest-failed',
          reconciled: 1,
        });
        expect(await svc.harvest()).toMatchObject({ harvested: 1 });
        expect(await fileExists(join(dir, HARVEST_MARKER_FILE))).toBe(false);
      } finally {
        await chmod(dir, 0o755);
      }
    },
  );

  maybe(
    'harvesting from the worktree root and then the main root reconciles no event twice',
    async () => {
      const mainRoot = await mkdtemp(join(tmpdir(), 'spec-harvest-task-main-'));
      const worktreeRoot = await mkdtemp(
        join(tmpdir(), 'spec-harvest-task-wt-'),
      );
      const db = createEventsDb();
      try {
        const realStore = makeRealStore(db);
        const realSvc = new SpecHarvesterService(
          makeLogger() as never,
          { getWorkspaceRoot: () => mainRoot } as never,
          realStore as never,
        );
        recordRun(
          realStore,
          'backend-developer',
          1,
          'TASK_2026_310',
          worktreeRoot,
        );
        recordRun(
          realStore,
          'frontend-developer',
          2,
          'TASK_2026_310',
          mainRoot,
        );
        await writeReviewedSpec(
          join(worktreeRoot, '.ptah', 'specs'),
          'TASK_2026_310',
          'APPROVED',
        );

        expect(
          await realSvc.harvestTask(worktreeRoot, 'TASK_2026_310'),
        ).toMatchObject({ outcome: 'harvested', reconciled: 1 });
        const afterWorktree = eventRows(db);
        expect(afterWorktree[0].reconciled_at).not.toBeNull();
        expect(afterWorktree[1].reconciled_at).toBeNull();

        // The spec folder reached the main root with the merge.
        await writeReviewedSpec(
          join(mainRoot, '.ptah', 'specs'),
          'TASK_2026_310',
          'APPROVED',
        );
        expect(
          await realSvc.harvestTask(mainRoot, 'TASK_2026_310'),
        ).toMatchObject({ outcome: 'harvested', reconciled: 1 });
        const afterMain = eventRows(db);
        expect(afterMain[0]).toEqual(afterWorktree[0]);
        expect(afterMain[1].reconciled_at).not.toBeNull();

        expect(
          await realSvc.harvestTask(worktreeRoot, 'TASK_2026_310'),
        ).toMatchObject({ outcome: 'already-harvested', reconciled: 0 });
        expect(
          await realSvc.harvestTask(mainRoot, 'TASK_2026_310'),
        ).toMatchObject({ outcome: 'already-harvested', reconciled: 0 });
        expect(eventRows(db)).toEqual(afterMain);
      } finally {
        db.close();
        await rm(mainRoot, { recursive: true, force: true });
        await rm(worktreeRoot, { recursive: true, force: true });
      }
    },
  );
});
