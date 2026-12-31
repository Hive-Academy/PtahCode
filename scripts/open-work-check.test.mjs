import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
  liveWorktrees,
  parseArgs,
  parseFrontmatter,
  parseStatus,
  parseWorktrees,
  prForBranch,
  refineByLines,
  render,
  replacementFor,
  replacementInComment,
  taskIdOf,
  toJson,
} from './open-work-check.mjs';

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 1);
const base = {
  ahead: 0,
  dirty: 0,
  filesChanged: 0,
  filesStillDifferent: 0,
  dirtyStillDifferent: 0,
  pr: null,
  live: false,
  lastChangeMs: NOW - 5 * DAY,
  tasks: [],
};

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

test('parseWorktrees reads branch, detached and prunable entries', () => {
  const text =
    'worktree /r\nHEAD aaa\nbranch refs/heads/main\n\nworktree /r/w1\nHEAD bbb\ndetached\n\nworktree /r/w2\nHEAD ccc\nbranch refs/heads/fix/x\nprunable gitdir file points to non-existent location\n';
  const w = parseWorktrees(text);
  assert.equal(w.length, 3);
  assert.deepEqual(
    [w[0].branch, w[1].detached, w[2].branch, w[2].prunable],
    ['main', true, 'fix/x', true],
  );
});

test('parseStatus splits tracked and untracked files and skips rename sources', () => {
  const s = parseStatus(' M a.ts\0?? new file.ts\0R  b.ts\0old-b.ts\0');
  assert.deepEqual(s, {
    tracked: ['a.ts', 'b.ts'],
    untracked: ['new file.ts'],
  });
  assert.deepEqual(parseStatus(''), { tracked: [], untracked: [] });
});

test('parseFrontmatter reads scalars and ignores folded blocks', () => {
  const fm = parseFrontmatter(
    "---\nid: TASK_1\nstatus: in_progress\nupdated: '2026-12-01T00:00:00.000Z'\ndescription: >-\n  long\n---\nbody",
  );
  assert.deepEqual(fm, {
    id: 'TASK_1',
    status: 'in_progress',
    updated: '2026-12-01T00:00:00.000Z',
  });
  assert.deepEqual(parseFrontmatter('no frontmatter'), {});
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
        pr: { number: 7, state: 'MERGED' },
      },
      NOW,
      2,
    ).state,
    'merged-pr',
  );
});

test('classify: commits after a merge or uncommitted files keep the item open', () => {
  const merged = { number: 7, state: 'MERGED' };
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
  assert.equal(
    classify({ ...base, statusUnknown: true }, NOW, 2).state,
    'no-owner',
  );
  assert.match(
    classify({ ...open, lastChangeMs: 0 }, NOW, 2).reason,
    /unknown time/,
  );
});

test('addedLineShare counts long added code lines found on the base', () => {
  const patch = [
    '+++ b/src/a.ts',
    '@@ -1 +1,3 @@',
    '+export const alreadyOnMain = 1;',
    '+export const brandNewLine = 2;',
    '+}',
    '+++ b/.ptah/specs/T/task.md',
    '+status: in_progress and more text',
    '+++ /dev/null',
    '+ignored because the file was deleted',
  ].join('\n');
  const base = { 'src/a.ts': new Set(['export const alreadyOnMain = 1;']) };
  assert.deepEqual(
    addedLineShare(patch, (f) => base[f] ?? null),
    { added: 2, present: 1, newFiles: 0 },
  );
  const onlyNew = '+++ b/src/new.ts\n+export const onlyInBranch = 3;';
  assert.deepEqual(
    addedLineShare(onlyNew, () => null),
    { added: 1, present: 0, newFiles: 1 },
  );
});

test('refineByLines keeps an item open when it adds files the base lacks', () => {
  const item = { state: 'no-owner', reason: 'r' };
  const r = refineByLines(
    { ...item, lines: { added: 100, present: 95, newFiles: 2 } },
    'main',
  );
  assert.equal(r.state, undefined);
  assert.match(r.reason, /2 files that main does not have/);
});

test('doneElsewhere uses live branches, task states and closing comments', () => {
  const item = {
    state: 'no-owner',
    reason: 'r',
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
  assert.equal(doneElsewhere(item, done, null).state, 'likely-replaced');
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
  assert.deepEqual(
    doneElsewhere(
      { ...item, lines: { ...item.lines, newFiles: 1 } },
      done,
      null,
    ),
    {},
  );
  assert.match(
    doneElsewhere(item, new Map(), null, 42).reason,
    /names #42 as the replacement/,
  );
  assert.deepEqual(doneElsewhere({ ...item, state: 'owned' }, done, 'x'), {});
});

test('replacementInComment reads the replacing PR number', () => {
  assert.equal(replacementInComment('Superseded by #1956'), 1956);
  assert.equal(replacementInComment('Replaced by #2200.'), 2200);
  assert.equal(replacementInComment('closed in favour of #12'), 12);
  assert.equal(
    replacementInComment(
      'decided to remove the service from the app completely (#2200), so',
    ),
    2200,
  );
  assert.equal(replacementInComment('Thanks, closing.'), null);
  assert.equal(replacementInComment(''), null);
});

test('refineByLines separates likely merged, task files only and real work', () => {
  const item = { state: 'no-owner', reason: 'r' };
  assert.equal(
    refineByLines({ ...item, lines: { added: 100, present: 95 } }, 'main')
      .state,
    'likely-merged',
  );
  assert.equal(
    refineByLines(
      { ...item, lines: { added: 100, present: 95 }, untrackedCode: 1 },
      'main',
    ).state,
    undefined,
  );
  assert.equal(
    refineByLines({ ...item, lines: { added: 0, present: 0 } }, 'main').state,
    'no-code',
  );
  const real = refineByLines(
    { ...item, lines: { added: 10, present: 2 } },
    'main',
  );
  assert.equal(real.state, undefined);
  assert.match(real.reason, /20% of 10 added lines on main/);
  assert.deepEqual(
    refineByLines(
      { ...item, state: 'owned', lines: { added: 1, present: 1 } },
      'main',
    ),
    {},
  );
});

test('branchStem and replacementFor find a newer rework of the same branch', () => {
  assert.equal(branchStem('fix/a-pr-v2'), 'fix/a');
  assert.equal(branchStem('feat/memory-page-ux-3'), 'feat/memory-page-ux');
  assert.equal(branchStem('feat/x-local'), 'feat/x');
  const old = { state: 'no-owner', branch: 'fix/a', reason: 'r' };
  const prs = [{ number: 9, state: 'MERGED', headRefName: 'fix/a-v2' }];
  assert.equal(replacementFor(old, [], prs).state, 'likely-replaced');
  assert.match(replacementFor(old, [], prs).reason, /#9 \(fix\/a-v2\) merged/);
  assert.equal(
    replacementFor(old, [{ branch: 'fix/a-2', state: 'owned' }], []).state,
    'likely-replaced',
  );
  assert.deepEqual(
    replacementFor(old, [{ branch: 'fix/a-2', state: 'no-owner' }], []),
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
  const pub = render(report, { ...opts, public: true });
  assert.match(
    pub,
    /Open work without an owner: 1 worktrees or branches, 1 tasks/,
  );
  assert.doesNotMatch(pub, /fix\/a|TASK_1|claude-worktrees/);
});

test(
  'collect finds an old unowned worktree and ignores a merged one',
  { timeout: 60_000 },
  async () => {
    const dir = mkdtempSync(join(tmpdir(), 'open-work-'));
    try {
      const old = '2026-01-01T00:00:00Z';
      const env = {
        ...process.env,
        GIT_AUTHOR_DATE: old,
        GIT_COMMITTER_DATE: old,
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@example.invalid',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@example.invalid',
      };
      const git = (args, cwd = join(dir, 'repo')) =>
        execFileSync('git', args, { cwd, env, stdio: 'pipe' });
      execFileSync('git', ['init', '-q', '-b', 'main', join(dir, 'repo')], {
        env,
      });
      writeFileSync(join(dir, 'repo', 'a.txt'), 'a\n');
      git(['add', '.']);
      git(['commit', '-qm', 'init']);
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
      git(['add', '.']);
      git(['commit', '-qm', 'second form']);
      writeFileSync(join(dir, 'repo', 'notes.txt'), 'main checkout work\n');
      await assert.rejects(
        collect(
          { staleDays: 2, base: 'no-such-branch', showPaths: false },
          join(dir, 'repo'),
        ),
        /base branch "no-such-branch" not found/,
      );
      const report = await collect(
        { staleDays: 2, base: 'main', showPaths: false },
        join(dir, 'repo'),
      );
      const byBranch = Object.fromEntries(
        report.items.map((i) => [i.branch, i]),
      );
      assert.equal(byBranch['fix/lost'].state, 'no-owner');
      assert.equal(byBranch['fix/lost'].label, 'wt-lost');
      assert.equal(byBranch['fix/done'].state, 'nothing-open');
      assert.equal(byBranch['fix/rework'].state, 'likely-merged');
      assert.match(byBranch['fix/rework'].reason, /100% of 2 added lines/);
      const mainCheckout = report.items.find(
        (i) => i.label === '(main checkout)',
      );
      assert.equal(mainCheckout.dirty, 1);
      assert.equal(mainCheckout.state, 'recent');
      assert.ok(report.ms < 30_000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);
