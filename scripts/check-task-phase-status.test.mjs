// node --test scripts/check-task-phase-status.test.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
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

test('a header with a PR column and a state column, or a phase column, is reported', () => {
  const headers = [
    '| Delivery phase | PR | State | Batches |',
    '| # | PR | State | Batches |',
    '| Step | Pull requests | Status |',
    '| Phases | PRs | Batches |',
    '| Phase | PR # | State | Batches |',
    '| Phase | PR link | State | Batches |',
    '| Phase | PR number | State | Batches |',
    '| Phase | PR (link) | State |',
    '| Phase | PR/branch | State |',
    '| Phase name | PR | Merged? |',
    '| PR | State |',
    '| PR | Title | Status |',
  ];
  for (const header of headers) {
    const md = `${header}\n|---|---|---|---|\n| A | #1 | open | 1 |\n`;
    assert.match(phaseProblems(md)[0], /not in the canonical form/, header);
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

test('a table in a closed fence is an example and is not read', () => {
  const md = `\`\`\`md\n${table('open')}\`\`\`\n\n~~~\n${table('open')}~~~\n`;
  assert.deepEqual(phaseProblems(md), []);
  const longer = `\`\`\`\`md\n\`\`\`\n${table('open')}\`\`\`\`\n`;
  assert.deepEqual(phaseProblems(longer), []);
});

test('an unclosed fence fails, before or after the table', () => {
  assert.deepEqual(phaseProblems(`\`\`\`\ncode\n\n${table('open')}`), [
    'a code fence is never closed',
  ]);
  assert.match(
    phaseProblems(`${table('merged')}\n\`\`\`\ncode\n`).join(),
    /never closed/,
  );
});

const LIST_FENCE = '- ```sh\n  x\n  ```\n\n';
const listFenceCases = {
  'a list fence before an open table': LIST_FENCE + table('open'),
  'a list fence before and after an open table':
    LIST_FENCE + table('open') + '\n' + LIST_FENCE,
  'a list fence before an open table, a bare fence after it':
    LIST_FENCE + table('open') + '\n```sh\ny\n```\n',
  'a numbered list fence before an open table':
    '1. ```sh\n   x\n   ```\n\n' + table('open'),
};

test('a fence in a list item is a fence: the open table after it is still read', () => {
  for (const [name, md] of Object.entries(listFenceCases)) {
    for (const text of [md, md.replace(/\n/g, '\r\n')]) {
      const problems = phaseProblems(text);
      assert.equal(problems.length, 1, name);
      assert.match(problems[0], /is open/, name);
    }
  }
  // A closed list fence before a merged table passes, and one after it too.
  const closed = LIST_FENCE + table('merged') + '\n' + LIST_FENCE;
  assert.deepEqual(phaseProblems(closed), []);
  assert.deepEqual(phaseProblems(closed.replace(/\n/g, '\r\n')), []);
  // A table inside a list fence is an example.
  assert.deepEqual(
    phaseProblems(
      '- ```md\n' +
        table('open')
          .trimEnd()
          .split('\n')
          .map((line) => `  ${line}\n`)
          .join('') +
        '  ```\n',
    ),
    [],
  );
});

const both = (md) => [md, md.replace(/\n/g, '\r\n')];

test('a list fence that ends by dedent, without a closer, is reported and the table after it is read', () => {
  const cases = [
    '- ```sh\n  x\n\n' + table('open'),
    // The probe: no closer, an open table, then another list fence.
    '- ```sh\n  x\n\n' + table('open') + '\n- ```sh\n  y\n  ```\n',
    '1. ```sh\n   x\n\n' + table('open') + '\n```sh\ny\n```\n',
  ];
  for (const md of cases.flatMap(both)) {
    const problems = phaseProblems(md);
    assert.match(problems.join('\n'), /without a closing fence/, md);
    assert.match(problems.join('\n'), /is open/, md);
  }
  // A list fence that reaches the end of the file is never closed.
  assert.match(phaseProblems('- ```sh\n  x\n  y\n').join(), /never closed/);
});

test('a nested or numbered list fence has its own closer, 4 or more spaces deep', () => {
  const later = '\n```sh\ny\n```\n';
  const open = [
    '- a\n  - ```sh\n    x\n    ```\n\n' + table('open') + later,
    '10. ```sh\n    x\n    ```\n\n' + table('open') + later,
    '1. a\n   - ```sh\n     x\n     ```\n\n' + table('open') + later,
    '- a\n  - ~~~\n    x\n    ~~~\n\n' + table('open') + later,
  ];
  for (const md of open.flatMap(both)) {
    const problems = phaseProblems(md);
    assert.equal(problems.length, 1, md);
    assert.match(problems[0], /is open/, md);
  }
  // The same fences before a merged table and no later fence pass.
  const merged = '- a\n  - ```sh\n    x\n    ```\n\n' + table('merged');
  for (const md of both(merged)) assert.deepEqual(phaseProblems(md), []);
});

test('only a real closer ends a fence: a list marker or a deep indent does not', () => {
  // `- ``` ` inside a plain fence is text.
  assert.deepEqual(
    phaseProblems('```sh\n- ```\n' + table('open') + '```\n'),
    [],
  );
  assert.match(
    phaseProblems('```sh\n- ```\nx\n```\n\n' + table('open'))[0],
    /is open/,
  );
  // A closer more than 3 spaces deeper than the content column is text.
  const deep = '- ```sh\n  x\n          ```\n  y\n  ```\n\n' + table('open');
  const problems = phaseProblems(deep);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /is open/);
});

test('a fence with a backtick in its info string is inline code, not a fence', () => {
  assert.match(
    phaseProblems(`\`\`\`inline\`\`\` text\n\n${table('open')}`)[0],
    /is open/,
  );
});

test('a closed fence directly below the table fails: a blank line must follow', () => {
  assert.match(
    phaseProblems(`${table('merged')}\`\`\`\ncode\n\`\`\`\n`)[0],
    /blank line/,
  );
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
