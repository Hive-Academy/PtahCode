import 'reflect-metadata';
import { container } from 'tsyringe';
import { registerLaneOutcomeServices } from './di/register';
import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  backfillPrFacts,
  changeFacts,
  collectFirstCiResult,
  collectPrFacts,
  readRunPaths,
  writePrFacts,
} from './first-ci-result.collector';

it('registers the PR backfill under the close-out service token', async () => {
  const host = container.createChildContainer();
  try {
    registerLaneOutcomeServices(host, {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    });
    expect(host.resolve(Symbol.for('PtahLanePrBackfill'))).toBe(
      backfillPrFacts,
    );
  } finally {
    await host.dispose();
  }
});

it('reads Batch C evidence only for the matching run and a complete Git capture', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pr-changes-'));
  try {
    const key = createHash('sha256').update('run').digest('hex');
    const path = join(dir, 'lane-run-changes', key + '.json');
    await mkdir(join(dir, 'lane-run-changes'));
    const capture = {
      runId: 'run',
      source: 'git',
      paths: ['a.ts'],
      filesChanged: 1,
      linesChanged: 3,
    };
    expect(await readRunPaths(dir, 'run')).toBeNull();
    await writeFile(path, '{');
    expect(await readRunPaths(dir, 'run')).toBeNull();
    for (const wrong of [
      { runId: 'other' },
      { source: null },
      { paths: null },
      { filesChanged: null },
      { filesChanged: 2 },
    ]) {
      await writeFile(path, JSON.stringify({ ...capture, ...wrong }));
      expect(await readRunPaths(dir, 'run')).toBeNull();
    }
    await writeFile(path, JSON.stringify(capture));
    expect(await readRunPaths(dir, 'run')).toEqual(['a.ts']);
    // A real Git capture can have an unknown line count (binary, oversized, or an
    // edit-distance product too large to bound). The known path list must survive that.
    await writeFile(path, JSON.stringify({ ...capture, linesChanged: null }));
    expect(await readRunPaths(dir, 'run')).toEqual(['a.ts']);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

const time = (clock: string) => `2026-12-19T${clock}Z`;
const first = {
  id: 10,
  head_sha: 'ab7061f4a1',
  name: 'CI',
  event: 'pull_request',
  pull_requests: [{ number: 5 }],
  created_at: time('22:55:00'),
  run_started_at: time('22:56:00'),
  run_attempt: 1,
  status: 'completed',
  conclusion: 'failure',
  updated_at: time('22:59:00'),
};
const second = {
  ...first,
  run_attempt: 2,
  run_started_at: time('23:00:00'),
  conclusion: 'success',
  updated_at: time('23:01:37'),
};
const later = {
  ...first,
  id: 11,
  head_sha: 'later',
  run_started_at: time('22:59:30'),
  conclusion: 'success',
};
const listing = (...runs: unknown[]) => ({
  total_count: runs.length,
  workflow_runs: runs,
});
const ci = {
  firstCiCommit: first.head_sha,
  firstCiStartedAt: Date.parse(first.run_started_at),
  firstCiCompletedAt: Date.parse(first.updated_at),
  firstCiResult: 'fail' as const,
  firstCiContradictedAt: Date.parse(second.updated_at),
};

it('freezes attempt one even when the listing puts a later commit before its retry', async () => {
  const api = jest
    .fn()
    .mockResolvedValueOnce(listing(later, second))
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(second);
  expect(await collectFirstCiResult(api, 5, 'feat/test')).toEqual(ci);
  expect(api.mock.calls.map((args) => args[0])).toEqual([
    'actions/runs?event=pull_request&branch=feat%2Ftest&per_page=100&page=1',
    'actions/runs/10/attempts/1',
    'actions/runs/10/attempts/2',
  ]);
});
it('uses the first differing completed retry even when it is attempt three', async () => {
  const third = { ...second, run_attempt: 3 };
  const api = jest
    .fn()
    .mockResolvedValueOnce(listing(third))
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce({ ...second, conclusion: 'failure' })
    .mockResolvedValueOnce(third);
  expect(await collectFirstCiResult(api, 5, 'feat')).toEqual(ci);
});
it.each([
  ['failure', 'completed', 'fail'],
  ['cancelled', 'completed', 'cancelled'],
  [null, 'in_progress', 'unknown'],
])(
  'keeps %s on the original head and never treats a later commit as a contradiction',
  async (conclusion, status, result) => {
    const api = jest
      .fn()
      .mockResolvedValueOnce(listing(later, first))
      .mockResolvedValueOnce({ ...first, conclusion, status });
    expect(await collectFirstCiResult(api, 5, 'feat')).toEqual({
      ...ci,
      firstCiResult: result,
      firstCiCompletedAt: status === 'completed' ? ci.firstCiCompletedAt : null,
      firstCiContradictedAt: null,
    });
  },
);
it('leaves every CI field null for unrelated events, workflows and PRs', async () => {
  const api = jest
    .fn()
    .mockResolvedValueOnce(
      listing(
        { ...first, name: 'review' },
        { ...first, id: 12, event: 'schedule' },
        { ...first, id: 13, pull_requests: [{ number: 7 }] },
        { ...first, id: 14, pull_requests: [], head_sha: 'other' },
      ),
    );
  expect(await collectFirstCiResult(api, 5, 'feat')).toEqual({
    firstCiCommit: null,
    firstCiResult: null,
    firstCiStartedAt: null,
    firstCiCompletedAt: null,
    firstCiContradictedAt: null,
  });
});
it('never accepts an unlinked run on a shared head SHA, even one this PR once had', async () => {
  // A branch name can be reused across PRs. An unlinked run (no
  // `pull_requests` entry) whose head SHA happens to equal one of this PR's
  // own commits must still stay unknown, not be attributed to this PR: that
  // SHA could belong to an older, unrelated PR that reused the branch name.
  const api = jest
    .fn()
    .mockResolvedValueOnce(
      listing({ ...first, id: 15, pull_requests: [] }),
    );
  expect(await collectFirstCiResult(api, 5, 'feat')).toEqual({
    firstCiCommit: null,
    firstCiResult: null,
    firstCiStartedAt: null,
    firstCiCompletedAt: null,
    firstCiContradictedAt: null,
  });
});

const file = (filename: string) => ({ filename, additions: 2, deletions: 3 });
const metadata = {
  merged: true,
  head: { ref: 'feat', sha: first.head_sha },
  number: 5,
  changed_files: 101,
  commits: 1,
};
it.each(['complete', 'truncated', 'failed'])(
  'counts only a complete paged files response (%s)',
  async (mode) => {
    const api = jest.fn(async (path: string) => {
      if (path === 'pulls/5') return metadata;
      if (path.includes('/commits')) return [{ sha: first.head_sha }];
      if (path.startsWith('actions/')) return listing();
      if (path === 'pulls/5/files?per_page=100&page=1')
        return Array.from({ length: 100 }, (_, i) => file(i + '.ts'));
      if (path === 'pulls/5/files?per_page=100&page=2' && mode !== 'failed')
        return mode === 'complete' ? [file('readme.md')] : [];
      throw new Error('unavailable');
    });
    const facts = await collectPrFacts(api, 5, 'feat');
    const changes = changeFacts(facts.files, [
      { started: 0, ended: 1, paths: ['1.ts'], overlapped: false },
    ]);
    expect(changes).toEqual(
      mode === 'complete'
        ? {
            filesChanged: 101,
            linesChanged: 505,
            rework: 0,
            unclaimedShare: 0.99,
          }
        : {
            filesChanged: null,
            linesChanged: null,
            rework: 0,
            unclaimedShare: null,
          },
    );
  },
);
it('excludes generated trees and locks, includes configuration, and distinguishes unknown from empty', () => {
  const files = [
    'a.sh',
    'b.sql',
    'c.json',
    'd.yml',
    'e.yaml',
    'README.md',
    'sub/package-lock.json',
    'pnpm-lock.yaml',
    'a/node_modules/b.js',
    'dist/a.js',
    'build/a.ts',
    '.nx/c.json',
    'coverage/foo.ts',
    '.ptah/specs/x.ts',
  ].map(file);
  const a = { started: 1, ended: 3, paths: ['a.sh', 'a.sh'], overlapped: false };
  expect(changeFacts(files, [a])).toMatchObject({
    rework: 0,
    unclaimedShare: 0.8,
  });
  expect(changeFacts(files, [a, { ...a, paths: null }])).toMatchObject({
    rework: null,
    unclaimedShare: null,
  });
  expect(changeFacts(files, [a, { ...a, started: 2 }]).rework).toBeNull();
  expect(changeFacts(files, [{ ...a, started: 4, ended: 5 }, a]).rework).toBe(
    1,
  );
  expect(changeFacts([file('README.md')], [a]).unclaimedShare).toBeNull();
});
it('stores unclaimedShare as null when any contributing run overlapped or has unknown overlap', () => {
  const files = [file('a.sh')];
  const a = { started: 1, ended: 3, paths: ['a.sh'], overlapped: false as boolean | null };
  expect(changeFacts(files, [a]).unclaimedShare).toBe(0);
  expect(changeFacts(files, [{ ...a, overlapped: true }]).unclaimedShare).toBeNull();
  expect(changeFacts(files, [{ ...a, overlapped: null }]).unclaimedShare).toBeNull();
  expect(
    changeFacts(files, [a, { ...a, overlapped: true }]).unclaimedShare,
  ).toBeNull();
});
it('stores rework as null when any contributing run overlapped or has unknown overlap', () => {
  const files = [file('a.sh')];
  const a = { started: 1, ended: 3, paths: ['a.sh'], overlapped: false as boolean | null };
  expect(changeFacts(files, [a]).rework).toBe(0);
  expect(changeFacts(files, [{ ...a, overlapped: true }]).rework).toBeNull();
  expect(changeFacts(files, [{ ...a, overlapped: null }]).rework).toBeNull();
});

const Database = require('better-sqlite3') as new (
  file: string,
) => SqliteDatabase;
const scope = {
  taskId: 'task',
  mainRoot: '/repo',
  worktreePath: '/repo/tree',
  sessionIds: ['parent'],
  prKey: 'org/repo#5',
};
const facts = { ci, files: [file('a.ts'), file('b.ts')] };
describe('transactional PR backfill', () => {
  let db: SqliteDatabase;
  beforeEach(() => {
    db = new Database(':memory:');
    db.exec(`CREATE TABLE lane_outcome_records (
      run_id TEXT PRIMARY KEY,task_id TEXT,workspace_root TEXT,parent_session_id TEXT,subagent_session_id TEXT,
      phase_kind TEXT,started_at INTEGER,ended_at INTEGER,pr_key TEXT,first_ci_result TEXT,first_ci_commit TEXT,
      first_ci_started_at INTEGER,first_ci_completed_at INTEGER,first_ci_contradicted_at INTEGER,
      unclaimed_share REAL,files_changed INTEGER,lines_changed INTEGER,rework INTEGER,updated_at INTEGER,
      overlapped INTEGER);
      INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,parent_session_id,phase_kind,started_at,ended_at,overlapped) VALUES
      ('a','task','/repo/tree',NULL,'implement',1,2,0),
      ('b','task','/repo/tree/sub',NULL,'review',3,5,NULL),
      ('c',NULL,'/repo/tree','parent','tests',6,7,NULL),
      ('d','task','/other/tree',NULL,'implement',1,2,0);`);
  });
  afterEach(() => db.close());
  const values = () =>
    db
      .prepare(
        'SELECT DISTINCT pr_key, first_ci_result,unclaimed_share,files_changed,lines_changed,rework FROM lane_outcome_records WHERE pr_key IS NOT NULL',
      )
      .all();
  it('covers every phase, excludes namesakes, and copies frozen CI onto late rows', () => {
    const paths = jest.fn(() => ['a.ts']);
    expect(writePrFacts(db, scope, facts, paths)).toBe(true);
    expect(paths.mock.calls).toEqual([['a']]);
    expect(values()).toEqual([
      {
        pr_key: scope.prKey,
        first_ci_result: 'fail',
        unclaimed_share: 0.5,
        files_changed: 2,
        lines_changed: 10,
        rework: 0,
      },
    ]);
    db.exec(
      "INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,phase_kind,started_at,ended_at,overlapped) VALUES ('e','task','/repo/tree','implement',8,9,0)",
    );
    expect(
      writePrFacts(
        db,
        scope,
        { ...facts, ci: { ...ci, firstCiResult: 'pass' } },
        paths,
      ),
    ).toBe(true);
    expect(values()).toEqual([
      expect.objectContaining({ first_ci_result: 'fail', rework: 1 }),
    ]);
    expect(
      db
        .prepare('SELECT run_id FROM lane_outcome_records WHERE pr_key IS NULL')
        .all(),
    ).toEqual([{ run_id: 'd' }]);
  });
  it('stores unclaimedShare as null through the real store when the stored overlapped column is true', () => {
    db.exec("UPDATE lane_outcome_records SET overlapped=1 WHERE run_id='a'");
    expect(writePrFacts(db, scope, facts, jest.fn(() => ['a.ts']))).toBe(true);
    expect(values()).toEqual([
      expect.objectContaining({ unclaimed_share: null }),
    ]);
  });
  it('stores unclaimedShare as null through the real store when the stored overlapped column is unknown', () => {
    db.exec("UPDATE lane_outcome_records SET overlapped=NULL WHERE run_id='a'");
    expect(writePrFacts(db, scope, facts, jest.fn(() => ['a.ts']))).toBe(true);
    expect(values()).toEqual([
      expect.objectContaining({ unclaimed_share: null }),
    ]);
  });
  it('stores rework as null through the real store when one of two runs sharing a path overlapped another lane', () => {
    db.exec("DELETE FROM lane_outcome_records WHERE run_id IN ('b','c')");
    db.exec(
      "INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,phase_kind,started_at,ended_at,overlapped) VALUES ('e','task','/repo/tree','implement',3,5,1)",
    );
    expect(writePrFacts(db, scope, facts, jest.fn(() => ['a.ts']))).toBe(true);
    expect(values()).toEqual([expect.objectContaining({ rework: null })]);
  });
  it('stores rework as null through the real store when one of two runs sharing a path has unknown overlap', () => {
    db.exec("DELETE FROM lane_outcome_records WHERE run_id IN ('b','c')");
    db.exec(
      "INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,phase_kind,started_at,ended_at,overlapped) VALUES ('e','task','/repo/tree','implement',3,5,NULL)",
    );
    expect(writePrFacts(db, scope, facts, jest.fn(() => ['a.ts']))).toBe(true);
    expect(values()).toEqual([expect.objectContaining({ rework: null })]);
  });
  it('stores rework as 1 through the real store when two clean runs share a path', () => {
    db.exec("DELETE FROM lane_outcome_records WHERE run_id IN ('b','c')");
    db.exec(
      "INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,phase_kind,started_at,ended_at,overlapped) VALUES ('e','task','/repo/tree','implement',3,5,0)",
    );
    expect(writePrFacts(db, scope, facts, jest.fn(() => ['a.ts']))).toBe(true);
    expect(values()).toEqual([expect.objectContaining({ rework: 1 })]);
  });
  it('does not treat a sibling path that merely shares the worktree prefix as inside it', () => {
    // "/repo/tree-2" is a literal string prefix of "/repo/tree" plus a
    // trailing character, not a true subdirectory: it must stay excluded,
    // not join on the boundary-free instr() prefilter.
    db.exec(
      "INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,phase_kind,started_at,ended_at) VALUES ('f','other-task','/repo/tree-2/sub','implement',1,2)",
    );
    expect(writePrFacts(db, scope, facts, jest.fn(() => ['a.ts']))).toBe(true);
    expect(
      db.prepare('SELECT pr_key FROM lane_outcome_records WHERE run_id=?').get('f'),
    ).toEqual({ pr_key: null });
  });
  it('treats an unresolved ".." segment in a stored root as unknown, not inside', () => {
    // "/repo/tree/../escaped" lexically starts with "/repo/tree/" but
    // resolves to "/repo/escaped", outside the worktree. normalized() never
    // resolves ".."; the whole backfill must stay unknown rather than trust it.
    db.exec(
      "INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,phase_kind,started_at,ended_at) VALUES ('g','task','/repo/tree/../escaped','implement',1,2)",
    );
    expect(writePrFacts(db, scope, facts, jest.fn(() => ['a.ts']))).toBe(false);
    expect(values()).toEqual([]);
  });
  it('does not reject a dotted directory name that is not a "." or ".." segment', () => {
    // ".claude-worktrees" is the normal location of task worktrees: the
    // check must compare whole path segments, never a substring, or every
    // task worktree would wrongly become unknown.
    db.exec(
      "INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,phase_kind,started_at,ended_at) VALUES ('h','task','/repo/tree/.claude-worktrees/wt','implement',1,2)",
    );
    expect(writePrFacts(db, scope, facts, jest.fn(() => ['a.ts']))).toBe(true);
    expect(
      db.prepare('SELECT pr_key FROM lane_outcome_records WHERE run_id=?').get('h'),
    ).toEqual({ pr_key: scope.prKey });
  });
  it('refuses an unlinked run anywhere in the worktree', () => {
    db.exec(
      "UPDATE lane_outcome_records SET parent_session_id=NULL WHERE run_id='c'",
    );
    expect(writePrFacts(db, scope, facts, () => [])).toBe(false);
    expect(values()).toEqual([]);
  });
  it('waits for pending captures and stores PR totals even with missing Git evidence', async () => {
    const request = { ...scope, repo: 'org/repo', prNumber: 5, branch: 'feat' };
    const api = jest
      .fn()
      .mockResolvedValueOnce({ ...metadata, changed_files: 1 })
      .mockResolvedValueOnce([file('a.ts')])
      .mockResolvedValueOnce([{ sha: first.head_sha }])
      .mockResolvedValueOnce(listing(first))
      .mockResolvedValueOnce(first);
    const drain = jest
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const dir = await mkdtemp(join(tmpdir(), 'pr-outcomes-'));
    try {
      await backfillPrFacts(db, dir, request, drain, api);
      expect(api).not.toHaveBeenCalled();
      await backfillPrFacts(db, dir, request, drain, api);
      expect(values()).toEqual([
        {
          pr_key: scope.prKey,
          first_ci_result: 'fail',
          unclaimed_share: null,
          files_changed: 1,
          lines_changed: 5,
          rework: null,
        },
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('logs instead of silently dropping enrichment when the run set changes during the drain', async () => {
    const request = { ...scope, repo: 'org/repo', prNumber: 5, branch: 'feat' };
    const api = jest
      .fn()
      .mockResolvedValueOnce({ ...metadata, changed_files: 1 })
      .mockResolvedValueOnce([file('a.ts')])
      .mockResolvedValueOnce([{ sha: first.head_sha }])
      .mockResolvedValueOnce(listing(first))
      .mockResolvedValueOnce(first);
    let calls = 0;
    const drain = jest.fn().mockImplementation(async () => {
      calls++;
      // A late lane completion lands after the run set was already
      // captured for the final write: that write must not silently finish
      // as if nothing changed.
      if (calls === 3) {
        db.exec(
          "INSERT INTO lane_outcome_records(run_id,task_id,workspace_root,phase_kind,started_at,ended_at,overlapped) VALUES ('late','task','/repo/tree','implement',10,11,0)",
        );
      }
      return true;
    });
    const log = jest.fn();
    const dir = await mkdtemp(join(tmpdir(), 'pr-outcomes-late-'));
    try {
      await backfillPrFacts(db, dir, request, drain, api, log);
      expect(log).toHaveBeenCalledWith('the run set changed while evidence was being read');
      expect(values()).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
  it('refuses a run set that changed while evidence was being read', () => {
    expect(writePrFacts(db, scope, facts, () => [], new Set(['a', 'b']))).toBe(
      false,
    );
    expect(values()).toEqual([]);
  });
  it('rolls back all rows if any write fails', () => {
    db.exec(
      "CREATE TRIGGER fail BEFORE UPDATE ON lane_outcome_records WHEN NEW.run_id='b' BEGIN SELECT RAISE(ABORT,'failed'); END",
    );
    expect(() => writePrFacts(db, scope, facts, () => null)).toThrow('failed');
    expect(values()).toEqual([]);
  });
});
