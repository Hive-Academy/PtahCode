import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addedLineShare,
  branchStem,
  classify,
  collect,
  doneElsewhere,
  formatAge,
  headerPath,
  liveWorktrees,
  notes,
  output,
  parseArgs,
  parseStatus,
  parseWorktrees,
  prForBranch,
  refineByLines,
  render,
  replacementFor,
  replacementInComment,
  taskFromCarrier,
  taskIdOf,
  toJson,
} from './open-work-check.mjs';

const MERGED = { number: 7, state: 'MERGED', baseRefName: 'main' };

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 1);
const base = {
  ahead: 0,
  dirty: 0,
  filesChanged: 0,
  filesStillDifferent: 0,
  dirtyStillDifferent: 0,
  mergeBase: 'mb',
  baseName: 'main',
  pr: null,
  live: false,
  lastChangeMs: NOW - 5 * DAY,
  tasks: [],
};

// Integration repos: the user's git config must not change the result, so it is ignored.
const OLD = '2026-01-01T00:00:00Z';
const ISOLATED = {
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};
const SANDBOX_ENV = {
  ...process.env,
  ...ISOLATED,
  GIT_AUTHOR_DATE: OLD,
  GIT_COMMITTER_DATE: OLD,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const gitIn = (cwd, args) =>
  execFileSync('git', args, { cwd, env: SANDBOX_ENV, stdio: 'pipe' });

/** Runs collect() with the user's git config ignored. */
async function collectIsolated(opts, cwd) {
  const saved = { ...process.env };
  Object.assign(process.env, ISOLATED);
  try {
    return await collect(opts, cwd);
  } finally {
    for (const k of Object.keys(ISOLATED))
      if (k in saved) process.env[k] = saved[k];
      else delete process.env[k];
  }
}

test('parseArgs reads the options and refuses unknown ones', () => {
  assert.deepEqual(parseArgs([]), {
    staleDays: 2,
    base: 'main',
    json: false,
    showPaths: false,
    all: false,
    public: false,
  });
  assert.equal(parseArgs(['--public']).public, true);
  assert.equal(parseArgs(['--stale-days', '7']).staleDays, 7);
  assert.equal(parseArgs(['--json', '--show-paths']).showPaths, true);
  assert.throws(() => parseArgs(['--stale-days', 'x']), /number/);
  assert.throws(() => parseArgs(['--base', 'a;b']), /branch/);
  assert.throws(() => parseArgs(['--write']), /unknown argument/);
});

test('parseWorktrees reads -z records: branch, detached, prunable and bare', () => {
  const text =
    'worktree /r\0HEAD aaa\0branch refs/heads/main\0\0' +
    'worktree /r/w1\0HEAD bbb\0detached\0\0' +
    'worktree /r/w2\0HEAD ccc\0branch refs/heads/fix/x\0prunable gitdir file points\nto non-existent location\0\0' +
    'worktree /r/b.git\0bare\0\0';
  const w = parseWorktrees(text);
  assert.equal(w.length, 4);
  assert.deepEqual(
    [w[0].branch, w[1].detached, w[2].branch, w[2].prunable, w[3].bare],
    ['main', true, 'fix/x', true, true],
  );
  assert.equal(w[0].bare, false);
});

test('parseWorktrees keeps a path with a newline and odd characters', () => {
  const w = parseWorktrees(
    'worktree /r/wt-a\nworktree /evil\0HEAD aaa\0branch refs/heads/fix/a\0\0' +
      'worktree /r/wt "b"\tc\0HEAD bbb\0detached\0\0',
  );
  assert.equal(w.length, 2);
  assert.equal(w[0].path, '/r/wt-a\nworktree /evil');
  assert.equal(w[0].branch, 'fix/a');
  assert.equal(w[1].path, '/r/wt "b"\tc');
  assert.equal(w[1].detached, true);
});

test('parseStatus splits tracked and untracked files and skips rename sources', () => {
  const s = parseStatus(' M a.ts\0?? new file.ts\0R  b.ts\0old-b.ts\0');
  assert.deepEqual(s, {
    tracked: ['a.ts', 'b.ts'],
    untracked: ['new file.ts'],
    staged: ['b.ts'],
  });
  assert.deepEqual(parseStatus(''), { tracked: [], untracked: [], staged: [] });
  // Index-only work: staged, then restored or deleted on disk.
  assert.deepEqual(parseStatus('MM x.ts\0AD y.ts\0').staged, ['x.ts', 'y.ts']);
});

// The board's own carrier reader: the samples below are read by the same rules as the board.
const { parseTaskFile } = await import('./check-task-carrier-pr-gate.mjs');
const carrier = (status, extra = '') =>
  `---\nid: TASK_1\nstatus: ${status}\ntitle: T one\nupdated: '2026-12-01T00:00:00.000Z'\n${extra}---\nbody`;

test('taskFromCarrier reads a carrier like the board: BOM, case, comment, quotes', () => {
  for (const [name, text] of Object.entries({
    plain: carrier('in_progress'),
    bom: '\uFEFF' + carrier('in_progress'),
    'other case': carrier('In_Progress'),
    comment: carrier('in_progress # waiting'),
    quoted: carrier('"in_progress"'),
    crlf: carrier('in_progress').replace(/\n/g, '\r\n'),
  })) {
    assert.deepEqual(
      taskFromCarrier('TASK_1', text, parseTaskFile),
      {
        id: 'TASK_1',
        status: 'in_progress',
        updated: '2026-12-01T00:00:00.000Z',
        title: 'T one',
      },
      name,
    );
  }
});

test('taskFromCarrier keeps a carrier that cannot be read, as unknown with the reason', () => {
  const unknown = (text) => taskFromCarrier('TASK_9', text, parseTaskFile);
  const bad = {
    'no frontmatter': 'just text',
    'empty file': '',
    'missing file': undefined,
    'unknown status': carrier('waiting'),
    'bad yaml': '---\nstatus: [in_progress\n---\n',
  };
  for (const [name, text] of Object.entries(bad)) {
    const t = unknown(text);
    assert.equal(t.id, 'TASK_9', name);
    assert.equal(t.status, 'unknown', name);
    assert.ok(t.reason, name);
  }
  // A reader that throws is also "unknown", not a missing task.
  assert.equal(
    taskFromCarrier('TASK_9', 'x', () => {
      throw new Error('boom');
    }).status,
    'unknown',
  );
});

test('collect reads the carriers on the base like the board and lists the unreadable ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ow-carriers-'));
  try {
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    gitIn(repo, ['init', '-q', '-b', 'main']);
    const put = (folder, text) => {
      mkdirSync(join(repo, '.ptah', 'specs', folder), { recursive: true });
      writeFileSync(join(repo, '.ptah', 'specs', folder, 'task.md'), text);
    };
    put('TASK_A', '\uFEFF' + carrier('in_progress'));
    put('TASK_B', carrier('In_Progress'));
    put('TASK_C', carrier('in_progress # waiting'));
    put('TASK_D', carrier('done'));
    put('TASK_E', carrier('waiting'));
    put('TASK_F', 'no frontmatter at all');
    gitIn(repo, ['add', '.']);
    gitIn(repo, ['commit', '-q', '-m', 'carriers']);
    const report = await collectIsolated(
      { staleDays: 2, base: 'main', showPaths: false },
      repo,
    );
    assert.deepEqual(report.staleTasks.map((t) => t.id).sort(), [
      'TASK_A',
      'TASK_B',
      'TASK_C',
    ]);
    assert.deepEqual(
      report.unreadableTasks.map((t) => [t.id, t.reason]).sort(),
      [
        ['TASK_E', 'invalid_status'],
        ['TASK_F', 'no_frontmatter'],
      ],
    );
    assert.match(
      output(report, { staleDays: 2, public: true }),
      /Task carriers on the base that cannot be read: 2/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('notes and render name unreadable carriers: a count in public text, the ids in private', () => {
  const report = {
    checkedAt: '2027-01-01T00:00:00.000Z',
    ms: 1,
    prs: 'ok',
    stashes: 0,
    shallow: false,
    commentsSkipped: 0,
    commentsFailed: 0,
    live: 'ok',
    items: [],
    staleTasks: [],
    unreadableTasks: [
      { id: 'TASK_SECRET_1', status: 'unknown', reason: 'invalid_status' },
    ],
  };
  const opts = { staleDays: 14, showPaths: false, all: false, json: false };
  const pub = output(report, { ...opts, public: true });
  assert.match(pub, /Task carriers on the base that cannot be read: 1/);
  assert.doesNotMatch(pub, /TASK_SECRET_1/);
  const priv = output(report, opts);
  assert.match(priv, /TASK_SECRET_1: invalid_status/);
  assert.equal(notes({ ...report, unreadableTasks: [] }).length, 0);
});

test('liveWorktrees maps a cwd to the deepest worktree and reports unknown', () => {
  const live = liveWorktrees(
    ['/r', '/r/a', '/r/a/.ptah/tmp/n'],
    ['/r/a/src', '/r/a/.ptah/tmp/n/x', '/other'],
  );
  assert.deepEqual([...live].sort(), ['/r/a', '/r/a/.ptah/tmp/n']);
  assert.equal(liveWorktrees(['/r/ab'], ['/r/a']).size, 0);
  assert.equal(liveWorktrees(['/r'], null), null);
});

test('classify: nothing open, content on main, merged PR', () => {
  assert.equal(classify(base, NOW, 2).state, 'nothing-open');
  assert.equal(
    classify(
      { ...base, ahead: 2, filesChanged: 3, filesStillDifferent: 0 },
      NOW,
      2,
    ).state,
    'content-on-main',
  );
  assert.equal(
    classify({ ...base, dirty: 2, dirtyStillDifferent: 0 }, NOW, 2).state,
    'content-on-main',
  );
  assert.equal(
    classify(
      {
        ...base,
        ahead: 1,
        filesChanged: 1,
        filesStillDifferent: 1,
        pr: MERGED,
        commitsAfterMerge: false,
      },
      NOW,
      2,
    ).state,
    'merged-pr',
  );
  // A PR merged into another branch is not on main.
  assert.equal(
    classify(
      {
        ...base,
        ahead: 1,
        filesChanged: 1,
        filesStillDifferent: 1,
        pr: { ...MERGED, baseRefName: 'feat/stack' },
        commitsAfterMerge: false,
      },
      NOW,
      2,
    ).state,
    'no-owner',
  );
});

test('classify: commits after a merge or uncommitted files keep the item open', () => {
  const merged = MERGED;
  const after = classify(
    {
      ...base,
      ahead: 1,
      filesChanged: 1,
      filesStillDifferent: 1,
      pr: merged,
      commitsAfterMerge: true,
    },
    NOW,
    2,
  );
  assert.equal(after.state, 'no-owner');
  assert.equal(
    classify({ ...base, dirty: 1, dirtyStillDifferent: 1, pr: merged }, NOW, 2)
      .state,
    'no-owner',
  );
});

test('classify: a live process or a recent change counts as owned', () => {
  const open = { ...base, ahead: 1, filesChanged: 1, filesStillDifferent: 1 };
  assert.equal(classify({ ...open, live: true }, NOW, 2).state, 'owned');
  assert.equal(
    classify({ ...open, lastChangeMs: NOW - 3_600_000 }, NOW, 2).state,
    'recent',
  );
  const r = classify(open, NOW, 2);
  assert.equal(r.state, 'no-owner');
  assert.match(r.reason, /1 unmerged commits, no PR; no change for 5 d/);
});

test('classify: a failed git read is unknown, an idle process no owner', () => {
  assert.equal(
    classify({ ...base, refUnknown: true }, NOW, 2).state,
    'unknown',
  );
  const open = {
    ...base,
    ahead: 1,
    filesChanged: 1,
    filesStillDifferent: 1,
    live: true,
  };
  const idle = classify({ ...open, lastChangeMs: NOW - 10 * DAY }, NOW, 2);
  assert.equal(idle.state, 'no-owner');
  assert.match(idle.reason, /a process runs there but changes nothing/);
});

test('classify: unknown facts never read as fine', () => {
  const open = { ...base, ahead: 1, filesChanged: 1, filesStillDifferent: 1 };
  assert.match(
    classify({ ...open, pr: 'unknown' }, NOW, 2).reason,
    /PR state unknown/,
  );
  assert.match(
    classify({ ...open, live: null }, NOW, 2).reason,
    /owner unknown/,
  );
  // A failed git status is unknown even when a process runs there.
  assert.equal(
    classify({ ...base, statusUnknown: true }, NOW, 2).state,
    'unknown',
  );
  assert.equal(
    classify({ ...open, statusUnknown: true, live: true }, NOW, 2).state,
    'unknown',
  );
  assert.equal(classify({ ...open, mergeBase: null }, NOW, 2).state, 'unknown');
  assert.match(
    classify({ ...open, prunable: true }, NOW, 2).reason,
    /folder is missing/,
  );
  assert.match(
    classify({ ...open, lastChangeMs: 0 }, NOW, 2).reason,
    /unknown time/,
  );
});

test('classify: a main checkout without origin/<base> is unknown, dirty or clean', () => {
  const clean = classify({ ...base, upstreamMissing: 'origin/main' }, NOW, 2);
  assert.equal(clean.state, 'unknown');
  assert.match(clean.reason, /origin\/main not found/);
  const dirty = classify(
    {
      ...base,
      upstreamMissing: 'origin/main',
      dirty: 2,
      dirtyStillDifferent: 2,
    },
    NOW,
    2,
  );
  assert.equal(dirty.state, 'unknown');
  assert.match(dirty.reason, /2 uncommitted files/);
});

test('addedLineShare counts long added code lines found on the base', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1 +1,3 @@',
    '+export const alreadyOnMain = 1;',
    '+export const brandNewLine = 2;',
    '+}',
    'diff --git a/.ptah/specs/T/task.md b/.ptah/specs/T/task.md',
    '+++ b/.ptah/specs/T/task.md',
    '@@ -1 +1 @@',
    '+status: in_progress and more text',
    'diff --git a/gone.ts b/gone.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '+ignored because the file was deleted',
  ].join('\n');
  const base = { 'src/a.ts': new Set(['export const alreadyOnMain = 1;']) };
  assert.deepEqual(
    addedLineShare(patch, (f) => base[f] ?? null),
    { added: 2, present: 1, removedOnBase: 0, newFiles: 0 },
  );
  const onlyNew =
    'diff --git a/src/new.ts b/src/new.ts\n+++ b/src/new.ts\n@@ -0,0 +1 @@\n+export const onlyInBranch = 3;';
  assert.deepEqual(
    addedLineShare(onlyNew, () => null),
    { added: 1, present: 0, removedOnBase: 0, newFiles: 1 },
  );
});

test('addedLineShare counts removed lines that the base still has', () => {
  const patch = [
    'diff --git a/src/guard.ts b/src/guard.ts',
    '--- a/src/guard.ts',
    '+++ b/src/guard.ts',
    '@@ -1 +1 @@',
    '-  if (value > LIMIT) throw new Error();',
    '+  if (value < LIMIT) throw new Error();',
    'diff --git a/src/del.ts b/src/del.ts',
    '--- a/src/del.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-export function securityCheck() {}',
  ].join('\n');
  const onBase = {
    'src/guard.ts': new Set([
      'if (value > LIMIT) throw new Error();',
      'if (value < LIMIT) throw new Error();',
    ]),
    'src/del.ts': new Set(['export function securityCheck() {}']),
  };
  assert.deepEqual(
    addedLineShare(patch, (f) => onBase[f] ?? null),
    { added: 1, present: 1, removedOnBase: 2, newFiles: 0 },
  );
});

test('addedLineShare ignores moved lines and removals that the base also has', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,3 +1 @@',
    '-  const result = await scanAll();',
    '+  const result = await scanAll();',
    '-  logger.debug(removedDebugLine);',
  ].join('\n');
  const count = (entries) => new Map(entries);
  // Old side: 2 copies of the debug line; the branch removed 1; the base has 1 left.
  const old = count([
    ['const result = await scanAll();', 1],
    ['logger.debug(removedDebugLine);', 2],
  ]);
  const onBase = count([
    ['const result = await scanAll();', 1],
    ['logger.debug(removedDebugLine);', 1],
  ]);
  assert.equal(
    addedLineShare(
      patch,
      () => onBase,
      () => old,
    ).removedOnBase,
    0,
  );
  // The base still has both copies: the removal is not on the base.
  const kept = count([['logger.debug(removedDebugLine);', 2]]);
  assert.equal(
    addedLineShare(
      patch,
      () => kept,
      () => old,
    ).removedOnBase,
    1,
  );
});

test('addedLineShare reads "-- x" and "++ x" lines inside a hunk as changes', () => {
  const patch = [
    'diff --git a/db/policy.sql b/db/policy.sql',
    '--- a/db/policy.sql',
    '+++ b/db/policy.sql',
    '@@ -11,2 +10,0 @@',
    '--- enforce row level security on users',
    '-ALTER TABLE users ENABLE ROW LEVEL SECURITY;',
  ].join('\n');
  const onBase = new Set([
    '-- enforce row level security on users',
    'ALTER TABLE users ENABLE ROW LEVEL SECURITY;',
  ]);
  assert.equal(addedLineShare(patch, () => onBase).removedOnBase, 2);
});

test('addedLineShare counts a second copy of an existing line as new work', () => {
  const patch = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1 +1,2 @@',
    '+  return computeTheTotal(items);',
  ].join('\n');
  const one = new Map([['return computeTheTotal(items);', 1]]);
  assert.equal(
    addedLineShare(
      patch,
      () => one,
      () => one,
    ).present,
    0,
  );
  const two = new Map([['return computeTheTotal(items);', 2]]);
  assert.equal(
    addedLineShare(
      patch,
      () => two,
      () => one,
    ).present,
    1,
  );
});

test('headerPath reads quoted and plain patch headers', () => {
  assert.equal(headerPath('+++ b/src/café.ts', 'b/'), 'src/café.ts');
  assert.equal(headerPath('+++ "b/q\\"x.ts"', 'b/'), 'q"x.ts');
  assert.equal(headerPath('+++ "b/tab\\there.ts"', 'b/'), 'tab\there.ts');
  assert.equal(headerPath('+++ /dev/null', 'b/'), null);
  assert.equal(headerPath('--- a/x y.ts\t', 'a/'), 'x y.ts');
});

test('refineByLines keeps an item open when it adds files the base lacks', () => {
  const item = { state: 'no-owner', reason: 'r' };
  const r = refineByLines(
    {
      ...item,
      lines: { added: 100, present: 95, removedOnBase: 0, newFiles: 2 },
    },
    'main',
  );
  assert.equal(r.state, undefined);
  assert.match(r.reason, /2 files that main does not have/);
});

test('doneElsewhere uses live branches and closing comments; done tasks only add a note', () => {
  const item = {
    state: 'no-owner',
    reason: 'r',
    ahead: 1,
    dirty: 0,
    tasks: ['T1', 'T2'],
    lines: { added: 5, present: 1, newFiles: 0 },
  };
  const done = new Map([
    ['T1', 'done'],
    ['T2', 'done'],
  ]);
  assert.match(
    doneElsewhere(item, new Map(), 'feat/live').reason,
    /inside the live branch feat\/live/,
  );
  // Uncommitted work is never inside another branch.
  assert.deepEqual(
    doneElsewhere({ ...item, ahead: 0, dirty: 3 }, new Map(), 'feat/live'),
    {},
  );
  const noted = doneElsewhere(item, done, null);
  assert.equal(noted.state, undefined);
  assert.match(noted.reason, /tasks are done on the base .*closed too early/);
  assert.deepEqual(
    doneElsewhere(
      item,
      new Map([
        ['T1', 'done'],
        ['T2', 'in_progress'],
      ]),
      null,
    ),
    {},
  );
  assert.deepEqual(doneElsewhere({ ...item, tasks: [] }, done, null), {});
  assert.match(
    doneElsewhere(item, new Map(), null, 42).reason,
    /names #42 as the replacement/,
  );
  assert.deepEqual(doneElsewhere({ ...item, state: 'owned' }, done, 'x'), {});
});

test('doneElsewhere: a merged replacement PR never hides uncommitted files', () => {
  const item = {
    state: 'no-owner',
    reason: 'r',
    ahead: 1,
    dirty: 2,
    tasks: [],
  };
  const r = doneElsewhere(item, new Map(), null, 42);
  assert.equal(r.state, undefined);
  assert.match(r.reason, /#42/);
  assert.match(r.reason, /2 uncommitted files/);
  assert.equal(
    doneElsewhere({ ...item, dirty: 0 }, new Map(), null, 42).state,
    'likely-replaced',
  );
});

test('replacementInComment reads the replacing PR number', () => {
  assert.equal(replacementInComment('Superseded by #1956'), 1956);
  assert.equal(replacementInComment('Replaced by #2200.'), 2200);
  assert.equal(replacementInComment('closed in favour of #12'), 12);
  // A loose mention is not a replacement.
  assert.equal(
    replacementInComment(
      'decided to remove the service from the app completely (#2200), so',
    ),
    null,
  );
  assert.equal(replacementInComment('Thanks, closing.'), null);
  assert.equal(replacementInComment(''), null);
});

test('refineByLines separates likely merged, task files only and real work', () => {
  const item = { state: 'no-owner', reason: 'r', codeFiles: 2 };
  const lines = (added, present, extra = {}) => ({
    added,
    present,
    removedOnBase: 0,
    newFiles: 0,
    ...extra,
  });
  assert.equal(
    refineByLines({ ...item, lines: lines(100, 95) }, 'main').state,
    'likely-merged',
  );
  assert.equal(
    refineByLines({ ...item, lines: lines(100, 95), untrackedCode: 1 }, 'main')
      .state,
    undefined,
  );
  // A deletion that main does not have keeps it open (a flipped guard, a removed check).
  const removed = refineByLines(
    { ...item, lines: lines(100, 95, { removedOnBase: 1 }) },
    'main',
  );
  assert.equal(removed.state, undefined);
  assert.match(removed.reason, /1 removed lines that main still has/);
  // Uncommitted lines are judged on their own share.
  assert.equal(
    refineByLines(
      {
        ...item,
        lines: lines(100, 95),
        dirtyLines: lines(10, 5),
      },
      'main',
    ).state,
    undefined,
  );
  // A changed file with no long line (binary, short lines) is not proved by lines.
  const unproved = refineByLines(
    { ...item, lines: lines(100, 95, { unproved: 1 }) },
    'main',
  );
  assert.equal(unproved.state, undefined);
  assert.match(unproved.reason, /1 changed files with no long line to compare/);
  // Only task files: decided by the changed paths, not by the line count.
  assert.equal(
    refineByLines({ ...item, codeFiles: 0, lines: lines(0, 0) }, 'main').state,
    'no-code',
  );
  // A deletion-only, binary or short-line change has code files but no long added line.
  const noLines = refineByLines({ ...item, lines: lines(0, 0) }, 'main');
  assert.equal(noLines.state, undefined);
  assert.equal(
    refineByLines({ ...item, lines: null }, 'main').reason,
    'r; line share unknown',
  );
  const real = refineByLines({ ...item, lines: lines(10, 2) }, 'main');
  assert.equal(real.state, undefined);
  assert.match(
    real.reason,
    /20% of 10 added lines on main, 8 added lines are not on main/,
  );
  assert.deepEqual(
    refineByLines({ ...item, state: 'owned', lines: lines(1, 1) }, 'main'),
    {},
  );
});

test('branchStem drops one rework suffix only', () => {
  assert.equal(branchStem('fix/a-v2'), 'fix/a');
  assert.equal(branchStem('fix/a-pr-v2'), 'fix/a-pr');
  assert.equal(branchStem('feat/memory-page-ux-3'), 'feat/memory-page-ux');
  assert.equal(branchStem('feat/x-local'), 'feat/x-local');
  assert.equal(branchStem('feat/task-2026-101'), 'feat/task-2026-101');
  assert.equal(branchStem('fix/issue-1234'), 'fix/issue-1234');
});

test('replacementFor needs a later rework of the same branch and a clean item', () => {
  const old = {
    state: 'no-owner',
    branch: 'fix/a',
    reason: 'r',
    dirty: 0,
    lastChangeMs: NOW - 5 * DAY,
  };
  const later = new Date(NOW - DAY).toISOString();
  const earlier = new Date(NOW - 9 * DAY).toISOString();
  const pr = (extra) => [
    {
      number: 9,
      state: 'MERGED',
      baseRefName: 'main',
      headRefName: 'fix/a-v2',
      mergedAt: later,
      ...extra,
    },
  ];
  assert.equal(replacementFor(old, [], pr()).state, 'likely-replaced');
  assert.match(
    replacementFor(old, [], pr()).reason,
    /#9 \(fix\/a-v2\) merged later/,
  );
  // An older merge, a merge into another branch or a fork PR does not replace it.
  assert.deepEqual(replacementFor(old, [], pr({ mergedAt: earlier })), {});
  assert.deepEqual(replacementFor(old, [], pr({ baseRefName: 'dev' })), {});
  assert.deepEqual(
    replacementFor(old, [], pr({ isCrossRepository: true })),
    {},
  );
  // Uncommitted work is never replaced by a name alone.
  assert.deepEqual(replacementFor({ ...old, dirty: 2 }, [], pr()), {});
  const liveLater = {
    branch: 'fix/a-2',
    state: 'owned',
    lastChangeMs: NOW,
    files: ['src/a.ts'],
  };
  // A live branch with the same name but other work does not replace it.
  assert.deepEqual(
    replacementFor({ ...old, files: ['src/b.ts'] }, [liveLater], []),
    {},
  );
  old.files = ['src/a.ts'];
  assert.equal(replacementFor(old, [liveLater], []).state, 'likely-replaced');
  assert.deepEqual(
    replacementFor(old, [{ ...liveLater, lastChangeMs: NOW - 9 * DAY }], []),
    {},
  );
  assert.deepEqual(
    replacementFor(old, [{ ...liveLater, state: 'no-owner' }], []),
    {},
  );
  // The base branch is never a rework of a branch named like it.
  assert.deepEqual(
    replacementFor(
      { ...old, branch: 'main-2' },
      [{ branch: 'main', state: 'recent', lastChangeMs: NOW }],
      [],
    ),
    {},
  );
  assert.deepEqual(replacementFor(old, [], 'unknown'), {});
});

test('prForBranch prefers an open PR and passes unknown through', () => {
  const prs = [
    { number: 1, headRefName: 'b', state: 'CLOSED' },
    { number: 3, headRefName: 'b', state: 'MERGED' },
    { number: 2, headRefName: 'b', state: 'OPEN' },
  ];
  assert.equal(prForBranch(prs, 'b').number, 2);
  assert.equal(prForBranch(prs.slice(0, 2), 'b').number, 3);
  assert.equal(prForBranch(prs, 'x'), null);
  assert.equal(
    prForBranch(
      [{ number: 5, headRefName: 'b', state: 'OPEN', isCrossRepository: true }],
      'b',
    ),
    null,
  );
  assert.equal(prForBranch('unknown', 'b'), 'unknown');
});

test('taskIdOf and formatAge', () => {
  assert.equal(
    taskIdOf('.ptah/specs/TASK_2026_1_ab/task.md'),
    'TASK_2026_1_ab',
  );
  assert.equal(taskIdOf('src/a.ts'), null);
  assert.equal(formatAge(0.5), '12 h');
  assert.equal(formatAge(3.4), '3 d');
});

test('render and toJson print no absolute path unless asked', () => {
  const report = {
    checkedAt: 'T',
    ms: 1,
    prs: 'unknown',
    live: null,
    staleTasks: [{ id: 'TASK_1', updated: 'U', title: 'T1' }],
    items: [
      {
        path: '/home/someone/repo/.claude-worktrees/w',
        label: '.claude-worktrees/w',
        branch: 'fix/a',
        state: 'no-owner',
        reason: 'r',
        tasks: [],
      },
    ],
  };
  const opts = { staleDays: 2, showPaths: false, all: false };
  const text = render(report, opts);
  assert.match(
    text,
    /Open work without an owner: 1 worktrees or branches, 1 tasks/,
  );
  assert.match(text, /PR state: unknown/);
  assert.match(text, /Owner check: unknown/);
  assert.doesNotMatch(text, /\/home\//);
  assert.doesNotMatch(toJson(report, opts), /\/home\//);
  assert.match(toJson(report, { ...opts, showPaths: true }), /\/home\/someone/);
  const pub = output(report, { ...opts, public: true });
  assert.match(
    pub,
    /Open work without an owner: 1 worktrees or branches, 1 tasks/,
  );
  assert.doesNotMatch(pub, /fix\/a|TASK_1|claude-worktrees/);
  assert.match(pub, /Owner check: unknown/);
  const unknownTasks = output(
    { ...report, staleTasks: 'unknown', stashes: 'unknown' },
    { ...opts, public: true },
  );
  assert.match(unknownTasks, /unknown tasks/);
  assert.match(unknownTasks, /Task list: unknown/);
  assert.match(unknownTasks, /Stash list: unknown/);
});

test('output: --public wins over --json, --show-paths and --all; no name leaks', () => {
  const secrets = [
    '/home/someone/repo/.claude-worktrees/secret-wt',
    'secret-wt',
    'feat/secret-branch',
    'TASK_2026_999',
    'Secret task title',
    'fix/other-secret',
    'secret reason text',
  ];
  const report = {
    checkedAt: '2027-01-01T00:00:00.000Z',
    ms: 5,
    prs: 'cut',
    stashes: 2,
    shallow: true,
    commentsSkipped: 1,
    commentsFailed: 1,
    live: null,
    staleTasks: [
      {
        id: 'TASK_2026_999',
        updated: '2026-01-01',
        title: 'Secret task title',
      },
    ],
    items: [
      {
        kind: 'worktree',
        path: '/home/someone/repo/.claude-worktrees/secret-wt',
        label: 'secret-wt',
        branch: 'feat/secret-branch',
        ref: 'feat/secret-branch',
        state: 'no-owner',
        reason: 'secret reason text; fix/other-secret is recent',
        tasks: ['TASK_2026_999'],
        files: ['secret-wt/file.ts'],
      },
      {
        kind: 'worktree',
        path: '/home/someone/repo/.claude-worktrees/secret-wt',
        label: 'secret-wt',
        branch: 'fix/other-secret',
        state: 'recent',
        reason: 'secret reason text',
        tasks: ['TASK_2026_999'],
      },
    ],
  };
  const base = { staleDays: 2, public: true };
  const combos = [
    {},
    { json: true },
    { showPaths: true },
    { json: true, showPaths: true },
    { all: true },
    { json: true, showPaths: true, all: true },
  ];
  for (const c of combos) {
    const text = output(report, { ...base, ...c });
    for (const name of secrets)
      assert.ok(
        !text.includes(name),
        `${JSON.stringify(c)} leaks ${name}:\n${text}`,
      );
    if (c.json) {
      const j = JSON.parse(text);
      assert.deepEqual(j.counts, { 'no-owner': 1, recent: 1 });
      assert.equal(j.tasks, 1);
      assert.equal(j.prs, 'cut');
      assert.equal(j.checkedAt, report.checkedAt);
      assert.equal(j.items, undefined);
      assert.ok(Array.isArray(j.notes) && j.notes.length > 0);
    } else assert.match(text, /Open work without an owner: 1 worktrees/);
  }
  // Without --public the names are the point of the output.
  assert.match(output(report, { staleDays: 2 }), /feat\/secret-branch/);
  assert.match(
    output(report, { staleDays: 2, json: true }),
    /feat\/secret-branch/,
  );
  assert.doesNotMatch(output(report, { staleDays: 2, json: true }), /\/home\//);
});

test(
  'collect finds an old unowned worktree and ignores a merged one',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-work-'));
    try {
      const old = OLD;
      // The user's git config is ignored (collectIsolated); hostile diff options are set in
      // the repository itself below.
      const git = (args, cwd = join(dir, 'repo')) => gitIn(cwd, args);
      gitIn(dir, ['init', '-q', '-b', 'main', join(dir, 'repo')]);
      const repo = join(dir, 'repo');
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      // Like .claude-worktrees/ in the real repository, the nested worktrees are ignored.
      writeFileSync(join(repo, '.gitignore'), 'wt-*/\n');
      writeFileSync(
        join(repo, 'lib.ts'),
        'export function securityCheckHere() { return true; }\n',
      );
      git(['add', '.']);
      git(['commit', '-qm', 'init']);
      // One branch per case that once hid a real orphan.
      const branchCase = (name, change) => {
        const wt = join(repo, `wt-${name}`);
        git(['worktree', 'add', '-q', '-b', `fix/${name}`, wt]);
        change(wt);
        git(['add', '-A'], wt);
        git(['commit', '-qm', name], wt);
      };
      branchCase('cafe', (wt) => {
        mkdirSync(join(wt, 'src'));
        writeFileSync(
          join(wt, 'src', 'café.ts'),
          'export const importantLogicHere = compute();\n',
        );
      });
      branchCase('delete', (wt) => unlinkSync(join(wt, 'lib.ts')));
      branchCase('rename', (wt) =>
        renameSync(join(wt, 'lib.ts'), join(wt, 'lib2.ts')),
      );
      branchCase('short', (wt) => writeFileSync(join(wt, 'x.ts'), 'x = 1;\n'));
      // Uncommitted code in a task that a live branch also works on stays open.
      const shared = (name) => {
        const wt = join(repo, `wt-${name}`);
        git(['worktree', 'add', '-q', '-b', `fix/${name}`, wt]);
        mkdirSync(join(wt, '.ptah', 'specs', 'T1'), { recursive: true });
        writeFileSync(join(wt, '.ptah', 'specs', 'T1', 'task.md'), `${name}\n`);
        return wt;
      };
      const quiet = shared('quiet');
      writeFileSync(
        join(quiet, 'work.ts'),
        'export const uncommittedWorkHere = 1;\n',
      );
      const oldTime = new Date(old);
      for (const f of ['work.ts', join('.ptah', 'specs', 'T1', 'task.md')])
        utimesSync(join(quiet, f), oldTime, oldTime);
      const busy = shared('busy');
      git(['add', '-A'], busy);
      git(['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'busy'], busy);
      writeFileSync(join(busy, 'busy.ts'), 'export const busyNow = 1;\n');
      git([
        'worktree',
        'add',
        '-q',
        '-b',
        'fix/lost',
        join(dir, 'repo', 'wt-lost'),
      ]);
      writeFileSync(
        join(dir, 'repo', 'wt-lost', 'b.txt'),
        'export const lostWork = true;\n',
      );
      git(['add', '.'], join(dir, 'repo', 'wt-lost'));
      git(['commit', '-qm', 'lost work'], join(dir, 'repo', 'wt-lost'));
      git([
        'worktree',
        'add',
        '-q',
        '-b',
        'fix/done',
        join(dir, 'repo', 'wt-done'),
      ]);
      // fix/rework: its change reached main in another commit (patch ids differ).
      git([
        'worktree',
        'add',
        '-q',
        '-b',
        'fix/rework',
        join(dir, 'repo', 'wt-rework'),
      ]);
      writeFileSync(
        join(dir, 'repo', 'wt-rework', 'c.txt'),
        'export const reworked = 1;\nexport const other = 2;\n',
      );
      git(['add', '.'], join(dir, 'repo', 'wt-rework'));
      git(['commit', '-qm', 'first form'], join(dir, 'repo', 'wt-rework'));
      writeFileSync(
        join(dir, 'repo', 'c.txt'),
        'export const reworked = 1;\n// reviewed\nexport const other = 2;\n',
      );
      // A worktree behind main whose uncommitted file equals main's later version.
      const behind = join(repo, 'wt-behind');
      git(['worktree', 'add', '-q', '-b', 'fix/behind', behind]);
      const mode = join(repo, 'wt-mode');
      git(['worktree', 'add', '-q', '-b', 'fix/mode', mode]);
      const link = join(repo, 'wt-link');
      git(['worktree', 'add', '-q', '-b', 'fix/link', link]);
      // Stage only c.txt: `add .` would record the nested worktrees as gitlinks.
      git(['add', 'c.txt']);
      git(['commit', '-qm', 'second form']);
      writeFileSync(join(dir, 'repo', 'notes.txt'), 'main checkout work\n');
      writeFileSync(
        join(behind, 'c.txt'),
        'export const reworked = 1;\n// reviewed\nexport const other = 2;\n',
      );
      const posix = process.platform !== 'win32';
      if (posix) {
        chmodSync(join(mode, 'lib.ts'), 0o755);
        symlinkSync('nowhere', join(link, 'link.ts'));
      }
      for (const [wt, f] of [
        [behind, 'c.txt'],
        [mode, 'lib.ts'],
      ])
        utimesSync(join(wt, f), new Date(old), new Date(old));
      git(['config', 'diff.noprefix', 'true']);
      git(['config', 'diff.mnemonicPrefix', 'true']);
      git(['config', 'core.quotePath', 'true']);
      // A stat-only change: git diff would refresh (write) this worktree's index.
      // 5 s ahead: a time in the same second as the checkout is not a stat change.
      const later = new Date(Date.now() + 5000);
      utimesSync(join(repo, 'wt-lost', 'b.txt'), later, later);
      utimesSync(join(repo, 'wt-quiet', 'a.txt'), later, later);
      const indexes = ['wt-lost', 'wt-quiet', 'wt-rework'].map((w) =>
        join(repo, '.git', 'worktrees', w, 'index'),
      );
      const before = indexes.map((f) => [
        readFileSync(f).toString('base64'),
        statSync(f).mtimeMs,
      ]);
      await assert.rejects(
        collectIsolated(
          { staleDays: 2, base: 'no-such-branch', showPaths: false },
          join(dir, 'repo'),
        ),
        /base branch "no-such-branch" not found/,
      );
      const report = await collectIsolated(
        { staleDays: 2, base: 'main', showPaths: false },
        join(dir, 'repo'),
      );
      assert.deepEqual(
        indexes.map((f) => [
          readFileSync(f).toString('base64'),
          statSync(f).mtimeMs,
        ]),
        before,
        'the check must not write any index',
      );
      const byBranch = Object.fromEntries(
        report.items.map((i) => [i.branch, i]),
      );
      assert.equal(byBranch['fix/lost'].state, 'no-owner');
      assert.equal(byBranch['fix/lost'].label, 'wt-lost');
      assert.equal(byBranch['fix/done'].state, 'nothing-open');
      assert.equal(byBranch['fix/rework'].state, 'likely-merged');
      assert.match(byBranch['fix/rework'].reason, /100% of 2 added lines/);
      for (const b of ['fix/cafe', 'fix/delete', 'fix/rename', 'fix/short'])
        assert.equal(
          byBranch[b].state,
          'no-owner',
          `${b}: ${byBranch[b].reason}`,
        );
      assert.match(
        byBranch['fix/delete'].reason,
        /1 removed lines that main still has/,
      );
      assert.equal(byBranch['fix/busy'].state, 'recent');
      assert.equal(
        byBranch['fix/behind'].state,
        'content-on-main',
        byBranch['fix/behind'].reason,
      );
      if (posix) {
        assert.equal(
          byBranch['fix/mode'].state,
          'no-owner',
          byBranch['fix/mode'].reason,
        );
        // A dangling symlink cannot be proved equal; its mtime is now, so it is recent work.
        assert.notEqual(byBranch['fix/link'].state, 'content-on-main');
        assert.ok(byBranch['fix/link'].dirtyStillDifferent > 0);
      }
      assert.equal(
        byBranch['fix/quiet'].state,
        'no-owner',
        byBranch['fix/quiet'].reason,
      );
      const mainCheckout = report.items.find(
        (i) => i.label === '(main checkout)',
      );
      assert.equal(mainCheckout.dirty, 1);
      // No origin/main here: unpushed commits on the main checkout cannot be checked.
      assert.equal(mainCheckout.state, 'unknown');
      assert.match(mainCheckout.reason, /origin\/main not found/);
      assert.match(mainCheckout.reason, /1 uncommitted files/);
      assert.ok(report.ms < 30_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'collect: without origin/<base> the main checkout is unknown, never nothing-open',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-work-'));
    try {
      const repo = join(dir, 'repo');
      gitIn(dir, ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      gitIn(repo, ['add', '.']);
      gitIn(repo, ['commit', '-qm', 'init']);
      const opts = { staleDays: 2, base: 'main', showPaths: false };
      const mainOf = (r) => r.items.find((i) => i.label === '(main checkout)');
      const missing = mainOf(await collectIsolated(opts, repo));
      assert.equal(missing.state, 'unknown', missing.reason);
      assert.match(missing.reason, /origin\/main not found/);
      gitIn(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      assert.equal(
        mainOf(await collectIsolated(opts, repo)).state,
        'nothing-open',
      );
      writeFileSync(join(repo, 'b.txt'), 'export const unpushedWork = 1;\n');
      gitIn(repo, ['add', 'b.txt']);
      gitIn(repo, ['commit', '-qm', 'unpushed']);
      const ahead = mainOf(await collectIsolated(opts, repo));
      assert.equal(ahead.ahead, 1);
      assert.notEqual(ahead.state, 'nothing-open');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'collect: a local branch named origin/<base> never stands in for the remote ref',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-work-'));
    try {
      const repo = join(dir, 'repo');
      gitIn(dir, ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      gitIn(repo, ['add', '.']);
      gitIn(repo, ['commit', '-qm', 'init']);
      writeFileSync(join(repo, 'b.txt'), 'export const unpushedWork = 1;\n');
      gitIn(repo, ['add', 'b.txt']);
      gitIn(repo, ['commit', '-qm', 'unpushed']);
      // A stray local branch "origin/main" at the same commit as main; no remote ref exists.
      gitIn(repo, ['update-ref', 'refs/heads/origin/main', 'HEAD']);
      const opts = { staleDays: 2, base: 'main', showPaths: false };
      const report = await collectIsolated(opts, repo);
      const mainCheckout = report.items.find(
        (i) => i.label === '(main checkout)',
      );
      assert.equal(mainCheckout.state, 'unknown', mainCheckout.reason);
      assert.match(mainCheckout.reason, /origin\/main not found/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'collect: a stray local origin/<base> branch beside the remote ref hides no unpushed commit',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-work-'));
    try {
      const repo = join(dir, 'repo');
      gitIn(dir, ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      gitIn(repo, ['add', '.']);
      gitIn(repo, ['commit', '-qm', 'init']);
      gitIn(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      writeFileSync(join(repo, 'b.txt'), 'export const unpushedWork = 1;\n');
      gitIn(repo, ['add', 'b.txt']);
      gitIn(repo, ['commit', '-qm', 'unpushed']);
      // The stray branch is at HEAD, the real remote ref one commit behind.
      gitIn(repo, ['update-ref', 'refs/heads/origin/main', 'HEAD']);
      const opts = { staleDays: 2, base: 'main', showPaths: false };
      const onMain = (await collectIsolated(opts, repo)).items.find(
        (i) => i.label === '(main checkout)',
      );
      assert.equal(onMain.ahead, 1, onMain.reason);
      assert.notEqual(onMain.state, 'nothing-open');
      // No worktree holds main: the local base branch item is compared with the remote ref.
      gitIn(repo, ['switch', '-q', '-c', 'feature/x']);
      const baseItem = (await collectIsolated(opts, repo)).items.find(
        (i) => i.kind === 'branch' && i.branch === 'main',
      );
      assert.ok(baseItem, 'no item for the local base branch');
      assert.equal(baseItem.ahead, 1, baseItem.reason);
      assert.notEqual(baseItem.state, 'nothing-open');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'collect: a tag named <base> never stands in for the base branch',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-work-'));
    try {
      const repo = join(dir, 'repo');
      gitIn(dir, ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      gitIn(repo, ['add', '.']);
      gitIn(repo, ['commit', '-qm', 'init']);
      gitIn(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      gitIn(repo, ['switch', '-q', '-c', 'feature/y']);
      writeFileSync(join(repo, 'c.ts'), 'export const featureWorkHere = 1;\n');
      gitIn(repo, ['add', 'c.ts']);
      gitIn(repo, ['commit', '-qm', 'feature']);
      // A tag "main" at the feature tip: with the short name, main..feature/y counts 0.
      gitIn(repo, ['tag', 'main', 'HEAD']);
      gitIn(repo, ['switch', '-q', 'main']);
      const opts = { staleDays: 2, base: 'main', showPaths: false };
      const feature = (await collectIsolated(opts, repo)).items.find(
        (i) => i.branch === 'feature/y',
      );
      assert.ok(feature, 'no item for feature/y');
      assert.equal(feature.ahead, 1, feature.reason);
      assert.notEqual(feature.state, 'nothing-open');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'collect finds the main checkout of a separate git dir and skips a bare entry',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-work-'));
    try {
      const main = join(dir, 'main');
      gitIn(dir, [
        'init',
        '-q',
        '-b',
        'main',
        '--separate-git-dir',
        join(dir, 'gd'),
        main,
      ]);
      writeFileSync(join(main, '.gitignore'), 'wt-*\n');
      gitIn(main, ['add', '.']);
      gitIn(main, ['commit', '-qm', 'init']);
      gitIn(main, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      // A linked worktree whose path holds a newline (posix only): -z keeps it whole.
      const posix = process.platform !== 'win32';
      const linked = join(main, posix ? 'wt-a\nworktree /x' : 'wt-a');
      gitIn(main, ['worktree', 'add', '-q', '-b', 'fix/a', linked]);
      writeFileSync(join(linked, 'a.ts'), 'export const linkedWorkHere = 1;\n');
      gitIn(linked, ['add', '.']);
      gitIn(linked, ['commit', '-qm', 'a']);
      writeFileSync(join(main, 'notes.txt'), 'main checkout work\n');
      const opts = { staleDays: 2, base: 'main', showPaths: true };
      const report = await collectIsolated(opts, main);
      const byPath = Object.fromEntries(report.items.map((i) => [i.path, i]));
      assert.ok(
        byPath[main],
        `no item for the main checkout: ${Object.keys(byPath)}`,
      );
      assert.equal(byPath[main].dirty, 1);
      assert.notEqual(byPath[main].state, 'unknown', byPath[main].reason);
      assert.equal(byPath[join(dir, 'gd')], undefined);
      assert.ok(
        byPath[linked],
        `no item for the linked worktree: ${Object.keys(byPath)}`,
      );
      assert.equal(byPath[linked].branch, 'fix/a');
      assert.equal(byPath[linked].ahead, 1);
      const labels = await collectIsolated({ ...opts, showPaths: false }, main);
      assert.ok(labels.items.some((i) => i.label === '(main checkout)'));
      // From a linked worktree git names only the git dir: that entry reads unknown, and no
      // other worktree is taken for the main checkout.
      const fromLinked = await collectIsolated(opts, linked);
      const gdItem = fromLinked.items.find((i) => i.path === join(dir, 'gd'));
      assert.equal(gdItem?.state, 'unknown');
      const linkedLabels = await collectIsolated(
        { ...opts, showPaths: false },
        linked,
      );
      assert.ok(!linkedLabels.items.some((i) => i.label === '(main checkout)'));

      // A bare repository with linked worktrees: the bare entry is no work tree.
      const bare = join(dir, 'b.git');
      gitIn(dir, ['clone', '-q', '--bare', join(dir, 'gd'), bare]);
      const bw = join(dir, 'bw');
      gitIn(bare, ['worktree', 'add', '-q', '-b', 'fix/b', bw, 'main']);
      writeFileSync(join(bw, 'b.ts'), 'export const bareWorkHere = 1;\n');
      gitIn(bw, ['add', '.']);
      gitIn(bw, ['commit', '-qm', 'b']);
      const fromBare = await collectIsolated(opts, bw);
      const bareItems = Object.fromEntries(
        fromBare.items.map((i) => [i.path, i]),
      );
      assert.equal(bareItems[bare], undefined);
      assert.ok(
        bareItems[bw],
        `no item for the bare worktree: ${Object.keys(bareItems)}`,
      );
      assert.equal(bareItems[bw].ahead, 1);
      assert.notEqual(bareItems[bw].state, 'unknown', bareItems[bw].reason);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test(
  'collect: unpushed commits on a local base branch without a worktree stay open',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-work-'));
    try {
      const repo = join(dir, 'repo');
      gitIn(dir, ['init', '-q', '-b', 'main', repo]);
      writeFileSync(join(repo, 'a.txt'), 'a\n');
      gitIn(repo, ['add', '.']);
      gitIn(repo, ['commit', '-qm', 'init']);
      gitIn(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD']);
      writeFileSync(join(repo, 'b.txt'), 'export const unpushedOnMain = 1;\n');
      gitIn(repo, ['add', 'b.txt']);
      gitIn(repo, ['commit', '-qm', 'unpushed']);
      // No worktree holds main any more.
      gitIn(repo, ['switch', '-q', '-c', 'feature/x']);
      const opts = { staleDays: 2, base: 'main', showPaths: false };
      const baseOf = (r) =>
        r.items.find((i) => i.kind === 'branch' && i.branch === 'main');
      const ahead = baseOf(await collectIsolated(opts, repo));
      assert.ok(ahead, 'no item for the local base branch');
      assert.equal(ahead.ahead, 1);
      assert.ok(
        !['nothing-open', 'content-on-main', 'merged-pr'].includes(ahead.state),
        `${ahead.state}: ${ahead.reason}`,
      );
      gitIn(repo, ['update-ref', '-d', 'refs/remotes/origin/main']);
      const missing = baseOf(await collectIsolated(opts, repo));
      assert.equal(missing?.state, 'unknown');
      assert.match(missing.reason, /origin\/main not found/);
      gitIn(repo, ['update-ref', 'refs/remotes/origin/main', 'main']);
      const pushed = baseOf(await collectIsolated(opts, repo));
      assert.ok(!pushed || pushed.state === 'nothing-open', pushed?.reason);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
