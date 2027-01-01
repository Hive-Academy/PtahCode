// node --test scripts/check-task-phase-status.test.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseTaskFile } from './check-task-carrier-pr-gate.mjs';
import {
  blobAt,
  changedTaskIds,
  phaseProblems,
  run,
  taskProblem,
  taskWarning,
} from './check-task-phase-status.mjs';

const task = (status) => `---\nstatus: ${status}\ntitle: Example\n---\n`;
const HDR = '| Phase | PR | State | Batches |\n|---|---|---|---|\n';
const table = (...states) =>
  `${HDR}${states.map((state, i) => `| PR ${i + 1} | #${i + 1} | ${state} | 3 |`).join('\n')}\n`;

test('a table whose rows are all merged, cancelled or dropped passes', () => {
  assert.deepEqual(
    phaseProblems(table('merged', '**Cancelled**', 'dropped')),
    [],
  );
  assert.deepEqual(
    phaseProblems(table('[merged](https://example.invalid/1)')),
    [],
  );
});

test('an open row fails and names the row and its state', () => {
  const [problem] = phaseProblems(table('merged', 'not started'));
  assert.match(problem, /"pr 2" is not started/);
  assert.match(phaseProblems(table(''))[0], /is empty/);
});

test('text, headings and other tables around the table have no effect', () => {
  const md = `# Notes\n\nPR 1 and PR 2 are planned.\n\n${table('merged')}\nMore text | with a pipe\n\n| Risk | Mitigation |\n|---|---|\n| a | b |\n`;
  assert.deepEqual(phaseProblems(md), []);
  assert.deepEqual(phaseProblems('# Notes\n\nNo table here.\n'), []);
});

test('a workflow-step table with no PR column is not a phase table', () => {
  assert.deepEqual(
    phaseProblems(
      '| Phase | Executor | State |\n|---|---|---|\n| plan | a | done |\n',
    ),
    [],
  );
});

test('a header with Phase and PR in another shape fails closed', () => {
  const headers = [
    'Phase | PR | State | Batches',
    '| Phase | PR | State |',
    '| Phase | PR | Status | Batches |',
    '| Phase | Pull request | State | Batches |',
    '| PR | Phase | State | Batches |',
    '> | Phase | PR | State | Batches |',
    '- | Phase | PR | State | Batches |',
    '  | Phase | PR | State | Batches |',
  ];
  for (const header of headers) {
    const md = `${header}\n|---|---|---|---|\n| A | #1 | open | 1 |\n`;
    assert.match(phaseProblems(md)[0], /not in the canonical form/, header);
  }
});

test('prose with the words phase and PR is not a header', () => {
  for (const line of [
    'Phase 1 | PR #12 is merged.',
    'The PR | state is unclear',
    'phase one | pr two | three',
    'Each phase ships as a PR | see the plan',
  ]) {
    assert.deepEqual(phaseProblems(`${line}\n\nmore text\n`), [], line);
  }
});

test('a header with the word phase and a PR column is reported, whatever else it holds', () => {
  const headers = [
    '| Delivery phase | PR | State | Batches |',
    '| Phases | PRs | Batches |',
    '| Phase | PR # | State | Batches |',
    '| Phase | PR link | State | Batches |',
    '| Phase | PR number | State | Batches |',
    '| Phase | PR (link) | State |',
    '| Phase | PR/branch | State |',
    '| Phase name | PR | Merged? |',
  ];
  for (const header of headers) {
    const md = `${header}\n|---|---|---|---|\n| A | #1 | open | 1 |\n`;
    assert.match(phaseProblems(md)[0], /not in the canonical form/, header);
  }
});

test('a table of PRs with no phase column is not a phase table', () => {
  // Before the redesign a PR plus State or Status header failed an in_review
  // task. A list of related PRs is no phase table, so it passes now.
  const headers = [
    '| # | PR | State | Batches |',
    '| Step | Pull requests | Status |',
    '| PR | State |',
    '| PR | Title | Status |',
  ];
  for (const header of headers) {
    const md = `${header}\n|---|---|---|---|\n| A | #1 | open | 1 |\n`;
    assert.deepEqual(phaseProblems(md), [], header);
  }
});

test('the canonical header may differ in case and marks', () => {
  const md =
    '| **phase** | `PR` | STATE | Batches |\n|---|---|---|---|\n| A | #1 | Merged | 1 |\n';
  assert.deepEqual(phaseProblems(md), []);
});

test('a header with no separator, a table with no rows, a short or long row fail', () => {
  assert.match(
    phaseProblems('| Phase | PR | State | Batches |\n')[0],
    /separator/,
  );
  assert.match(phaseProblems(HDR)[0], /no rows/);
  assert.match(
    phaseProblems(`${HDR}| A | #1 | merged |\n`)[0],
    /must have 4 cells/,
  );
  assert.match(
    phaseProblems(`${HDR}| A | #1 | open | 1 | 2 |\n`)[0],
    /must have 4 cells/,
  );
});

test('a row must end with a pipe, as well as start with one', () => {
  const open = `${HDR}| PR 1 | #1 | merged | 3\n`;
  assert.match(phaseProblems(open)[0], /must start and end with a pipe/);
  for (const md of both(`${HDR}| PR 1 | #1 | open | 3\n`)) {
    assert.match(phaseProblems(md).join('\n'), /start and end with a pipe/);
  }
  assert.deepEqual(phaseProblems(`${HDR}| PR 1 | #1 | merged | 3 |\n`), []);
  assert.deepEqual(phaseProblems(`${HDR}| PR 1 | #1 | merged | 3 |  \n`), []);
});

test('an escaped pipe stays inside its cell', () => {
  assert.deepEqual(phaseProblems(`${HDR}| A \\| B | #1 | merged | 1 |\n`), []);
});

test('a row without outer pipes, or text, right below the table fails', () => {
  assert.match(
    phaseProblems(`${table('merged')}B | #2 | open | 1\n`)[0],
    /blank line must follow/,
  );
  assert.match(
    phaseProblems(`${table('merged')}continued note\n`)[0],
    /blank line must follow/,
  );
  assert.deepEqual(phaseProblems(`${table('merged')}\nnote\n`), []);
});

test('every phase table is checked, not only the first', () => {
  const md = `${table('merged')}\n## Second\n\n${table('open')}`;
  assert.equal(phaseProblems(md).length, 1);
});

test('a CRLF file and a byte order mark are read', () => {
  const md = `\uFEFF${table('merged', 'open')}`.replace(/\n/g, '\r\n');
  assert.match(phaseProblems(md)[0], /is open/);
});

const both = (md) => [md, md.replace(/\n/g, '\r\n')];

test('an open table is reported whatever stands around it: fences, lists, quotes', () => {
  const open = table('open');
  const fences = [
    '```sh\nx\n```\n',
    '~~~\nx\n~~~\n',
    '```sh\nx\n',
    '- ```sh\n  x\n  ```\n',
    '- ```sh\n  x\n',
    '- a\n  - ```sh\n    x\n    ```\n',
    '10. ```sh\n    x\n    ```\n',
    '1. a\n   - ~~~\n     x\n     ~~~\n',
    '- ```\n',
    '```inline``` text\n',
  ];
  const cases = [];
  for (const fence of fences) {
    cases.push(fence + '\n' + open); // before
    cases.push(open + '\n' + fence); // after
    cases.push(fence + '\n' + open + '\n' + fence); // between
  }
  for (const md of cases.flatMap(both)) {
    const problems = phaseProblems(md);
    assert.equal(problems.length, 1, md);
    assert.match(problems[0], /is open/, md);
  }
  // A quoted table, and a setext heading over a separator, are read like the
  // others: the first is reported, the second is prose.
  const quoted =
    '> | Phase | PR | State | Batches |\n> |---|---|---|---|\n> | A | #1 | open | 1 |\n';
  for (const md of both(quoted)) {
    assert.match(phaseProblems(md)[0], /not in the canonical form/);
  }
  assert.deepEqual(phaseProblems('Phase 1 | PR #12 is merged\n---\n'), []);
  // A phase table inside a fence counts too: do not put an example in context.md.
  for (const md of both('```md\n' + open + '```\n')) {
    assert.match(phaseProblems(md).join('\n'), /is open/);
  }
  // The same surroundings with a merged table pass.
  for (const fence of fences) {
    const md = fence + '\n' + table('merged') + '\n' + fence;
    for (const text of both(md)) assert.deepEqual(phaseProblems(text), [], md);
  }
});

test('taskProblem gates only in_review, and shows the right form', () => {
  const open = table('merged', 'open');
  assert.match(
    taskProblem(task('in_review'), open),
    /Phase table form:\n\| Phase \| PR \| State \| Batches \|/,
  );
  for (const status of [
    'in_progress',
    'backlog',
    'done',
    'blocked',
    'cancelled',
  ]) {
    assert.equal(taskProblem(task(status), open), null, status);
  }
  assert.equal(taskProblem(task('in_review'), table('merged')), null);
  assert.equal(taskProblem(task('in_review'), '# Notes\n'), null);
});

test('a gated task with no context.md warns and does not fail', () => {
  assert.equal(taskProblem(task('in_review'), null), null);
  assert.match(taskWarning(task('in_review'), null), /no context\.md/);
  assert.equal(taskWarning(task('in_progress'), null), null);
  assert.equal(taskWarning(task('in_review'), '# Notes\n'), null);
});

test('status is read like the carrier gate reads it (parity with parseTaskFile)', () => {
  const open = table('open');
  const variants = [
    'status: in_review\ntitle: x',
    'Status: In_Review\ntitle: x',
    '"status": in_review\ntitle: x',
    'status : in_review\ntitle: x',
    'status: "in_review "\ntitle: x',
    'status: in_review # comment\ntitle: x',
    'status:\n  in_review # comment\ntitle: x',
    'status: >-\n  in_review\ntitle: x',
    '  status: in_review\n  title: x',
    '{status: in_review, title: x}',
    'status: in_progress\ntitle: x',
    'status: unknown\ntitle: x',
    'title: x',
  ];
  for (const front of variants) {
    const md = `---\n${front}\n---\n`;
    const parsed = parseTaskFile('task', md);
    const gated = parsed.kind === 'task' && parsed.task.status === 'in_review';
    assert.equal(taskProblem(md, open) !== null, gated, front);
  }
});

// Build commits in an isolated repo.
function repo(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'task-phase-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '--quiet', '-b', 'main');
  git('config', 'user.email', 'fixture');
  git('config', 'user.name', 'Test');
  git('config', 'commit.gpgsign', 'false');
  const commit = (files) => {
    for (const [name, text] of Object.entries(files)) {
      const path = join(cwd, '.ptah', 'specs', name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    git('add', '-A');
    git('commit', '--quiet', '--allow-empty', '-m', 'snapshot');
    return git('rev-parse', 'HEAD');
  };
  return { cwd, git, commit };
}

const silent = (t) => {
  const out = { errors: [], logs: [] };
  t.mock.method(console, 'error', (...args) => out.errors.push(args.join(' ')));
  t.mock.method(console, 'warn', (...args) => out.logs.push(args.join(' ')));
  t.mock.method(console, 'log', (...args) => out.logs.push(args.join(' ')));
  return out;
};

test('run fails a changed in_review task with an open phase, and passes a closed one', (t) => {
  const out = silent(t);
  const { cwd, commit } = repo(t);
  const base = commit({});
  const head = commit({
    'A/task.md': task('in_review'),
    'A/context.md': table('merged', 'open'),
    'B/task.md': task('in_review'),
    'B/context.md': table('merged'),
    'C/task.md': task('in_progress'),
    'C/context.md': table('open'),
  });
  assert.equal(run(cwd, base, head), 1);
  assert.equal(out.errors.length, 1);
  assert.match(out.errors[0], /^FAIL \.ptah\/specs\/A\/task\.md/);
  assert.match(out.logs.at(-1), /3 checked, 1 failures/);
});

test('run skips task folders that the change did not touch', (t) => {
  const out = silent(t);
  const { cwd, commit } = repo(t);
  const base = commit({
    'Old/task.md': task('in_review'),
    'Old/context.md': table('open'),
  });
  const head = commit({ 'New/note.txt': 'x' });
  assert.deepEqual(changedTaskIds(cwd, base, head), []);
  assert.equal(run(cwd, base, head), 0);
  assert.match(out.logs.at(-1), /0 checked/);
});

test('run checks a task when only its context.md changed, and skips a deleted folder', (t) => {
  silent(t);
  const { cwd, git, commit } = repo(t);
  const first = commit({
    'A/task.md': task('in_review'),
    'Gone/task.md': task('in_review'),
    'Gone/context.md': table('open'),
  });
  const second = commit({ 'A/context.md': table('open') });
  assert.equal(run(cwd, first, second), 1);
  git('rm', '-r', '--quiet', '.ptah/specs/Gone');
  git('commit', '--quiet', '-m', 'delete');
  assert.equal(run(cwd, second, git('rev-parse', 'HEAD')), 0); // only a deletion
});

test('a task with no context.md only warns', (t) => {
  const out = silent(t);
  const { cwd, commit } = repo(t);
  const base = commit({});
  const head = commit({ 'A/task.md': task('in_review') });
  assert.equal(run(cwd, base, head), 0);
  assert.match(out.logs.at(-1), /1 warnings/);
});

test('the merged tree is checked: a base that opens a row fails, one that closes it passes', (t) => {
  silent(t);
  const { cwd, git, commit } = repo(t);
  const fork = commit({
    'A/task.md': task('in_progress'),
    'A/context.md': table('merged', 'merged'),
  });
  // The branch sets the task to in_review while every known row is merged.
  git('checkout', '--quiet', '-b', 'branch');
  const branch = commit({ 'A/task.md': task('in_review') });
  // Meanwhile main opens a new row. The two changes merge without a conflict.
  git('checkout', '--quiet', 'main');
  const main = commit({
    'A/context.md': table('merged', 'merged', 'not started'),
  });
  git('merge', '--quiet', '--no-ff', '-m', 'merge', 'branch');
  const merged = git('rev-parse', 'HEAD');
  assert.equal(run(cwd, main, branch), 0, 'the branch head alone looks fine');
  assert.equal(run(cwd, main, merged), 1, 'the merged tree has an open row');
  assert.ok(fork);
});

test('the merged tree passes when the base closes the row that the branch left open', (t) => {
  const out = silent(t);
  const { cwd, git, commit } = repo(t);
  commit({
    'A/task.md': task('in_progress'),
    'A/context.md': table('merged', 'in review'),
  });
  git('checkout', '--quiet', '-b', 'branch');
  const branch = commit({ 'A/task.md': task('in_review') });
  // Meanwhile main closes the open row. The two changes merge without a conflict.
  git('checkout', '--quiet', 'main');
  const main = commit({ 'A/context.md': table('merged', 'merged') });
  git('merge', '--quiet', '--no-ff', '-m', 'merge', 'branch');
  const merged = git('rev-parse', 'HEAD');
  assert.equal(
    run(cwd, main, branch),
    1,
    'the branch head alone has an open row',
  );
  assert.equal(
    run(cwd, main, merged),
    0,
    'the merged tree has every row closed',
  );
  assert.match(out.logs.at(-1), /1 checked, 0 failures/);
});

test('a rename of context.md or of the folder is seen at its source', (t) => {
  const out = silent(t);
  const { cwd, git, commit } = repo(t);
  const first = commit({
    'A/task.md': task('in_review'),
    'A/context.md': table('merged'),
    'F/task.md': task('in_review'),
    'F/context.md': table('open'),
  });
  // context.md moves to another name: the task has no context.md any more.
  git('mv', '.ptah/specs/A/context.md', '.ptah/specs/A/archive.md');
  git('commit', '--quiet', '-m', 'rename context');
  const second = git('rev-parse', 'HEAD');
  assert.deepEqual(changedTaskIds(cwd, first, second), ['A']);
  assert.equal(run(cwd, first, second), 0);
  assert.match(out.logs.join('\n'), /1 checked, 0 failures, 1 warnings/);
  // The whole folder moves: the new folder is checked and its open row fails.
  git('mv', '.ptah/specs/F', '.ptah/specs/G');
  git('commit', '--quiet', '-m', 'rename folder');
  const third = git('rev-parse', 'HEAD');
  assert.deepEqual(changedTaskIds(cwd, second, third), ['F', 'G']);
  assert.equal(run(cwd, second, third), 1);
  assert.match(out.errors.join('\n'), /G\/task\.md/);
});

test('git errors end with exit 1, never with a pass', (t) => {
  const out = silent(t);
  const { cwd, commit } = repo(t);
  const head = commit({
    'A/task.md': task('in_review'),
    'A/context.md': table('open'),
  });
  assert.equal(run(cwd, 'no-such-ref', head), 1);
  assert.equal(run(cwd, head, 'a'.repeat(40)), 1);
  assert.match(out.errors.join('\n'), /the check could not run/);
  assert.throws(() => blobAt(cwd, 'no-such-ref', '.ptah/specs/A/task.md'));
});

test('blobAt returns null for an absent path and the text for a present one', (t) => {
  const { cwd, commit } = repo(t);
  const head = commit({ 'A/task.md': task('backlog') });
  assert.equal(blobAt(cwd, head, '.ptah/specs/A/context.md'), null);
  assert.match(blobAt(cwd, head, '.ptah/specs/A/task.md'), /status: backlog/);
});

test('two commits with no common history end with exit 1', (t) => {
  const out = silent(t);
  const { cwd, git, commit } = repo(t);
  const one = commit({ 'A/task.md': task('backlog') });
  git('checkout', '--quiet', '--orphan', 'other');
  const two = commit({ 'B/task.md': task('backlog') });
  assert.equal(run(cwd, one, two), 1);
  assert.match(out.errors.join('\n'), /could not run/);
});

test('the script runs as its own Node process and uses the shared phase rule', (t) => {
  // A later move of libs/shared/src/lib/task-phase/task-phase-table.ts, or a
  // change that Node 24 cannot load, breaks this test and not only the CI step.
  const script = fileURLToPath(
    new URL('./check-task-phase-status.mjs', import.meta.url),
  );
  const { cwd, commit } = repo(t);
  const base = commit({ 'A/task.md': task('backlog') });
  const open = commit({
    'A/task.md': task('in_review'),
    'A/context.md': table('merged', 'not started'),
  });
  const closed = commit({
    'A/task.md': task('in_review'),
    'A/context.md': table('merged', 'dropped'),
  });
  const node = (head) =>
    spawnSync(process.execPath, [script, base, head], {
      cwd,
      encoding: 'utf8',
    });
  const failing = node(open);
  assert.equal(failing.status, 1, failing.stderr);
  assert.match(failing.stderr, /"pr 2" is not started/);
  const passing = node(closed);
  assert.equal(passing.status, 0, passing.stderr);
  assert.match(passing.stdout, /1 checked, 0 failures/);
});

test('a missing typescript package stops the script with a message and exit 1', (t) => {
  // The script compiles the shared phase rule with the repository's TypeScript.
  // Without it the script must fail loudly and never read "no phase table".
  const dir = mkdtempSync(join(tmpdir(), 'task-phase-preload-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const preload = join(dir, 'no-typescript.cjs');
  writeFileSync(
    preload,
    [
      "const Module = require('node:module');",
      'const resolve = Module._resolveFilename;',
      'Module._resolveFilename = function (request, parent, ...rest) {',
      "  if (request === 'typescript' && /check-task-phase-status\\.mjs$/.test(parent?.filename ?? '')) {",
      '    throw new Error("Cannot find module \'typescript\'");',
      '  }',
      '  return resolve.call(this, request, parent, ...rest);',
      '};',
    ].join('\n'),
  );
  const script = fileURLToPath(
    new URL('./check-task-phase-status.mjs', import.meta.url),
  );
  const result = spawnSync(process.execPath, ['--require', preload, script], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /typescript package is missing/);
  assert.doesNotMatch(result.stdout, /0 failures/);
});
