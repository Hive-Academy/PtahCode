import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { checkTrees } from './check-task-carrier-pr-gate.mjs';

const valid = '---\nstatus: backlog\ntitle: Example\n---\n';

// Write Git trees in an isolated repo without creating commits or needing
// a Git identity. Remove the working files before checking the snapshots.
function check(t, before, after) {
  const cwd = mkdtempSync(join(tmpdir(), 'task-carrier-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '--quiet');
  const specs = join(cwd, '.ptah', 'specs');
  function snapshot(files) {
    for (const [name, text] of Object.entries(files)) {
      const path = join(specs, name);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, text);
    }
    git('add', '-Af', '.');
    const tree = git('write-tree');
    rmSync(specs, { recursive: true, force: true });
    return tree;
  }
  return checkTrees(cwd, snapshot(before), snapshot(after));
}

test('accepts a valid new task and ignores files at the specs root', (t) => {
  assert.deepEqual(check(t, {}, { 'A/task.md': valid, 'index.md': '' }), {
    checked: 1,
    failures: [],
    warnings: [],
  });
});

test('rejects new folders with missing, malformed or invalid carriers', (t) => {
  const { failures } = check(
    t,
    {},
    {
      'A/docs/notes.md': '',
      'B/task.md': '# Notes',
      'C/task.md': valid.replace('backlog', 'unknown'),
    },
  );
  assert.equal(failures.length, 3);
  assert.match(failures[0], /A\/task.md.*missing task.md/);
  assert.match(failures[1], /B\/task.md.*no_frontmatter/);
  assert.match(failures[2], /C\/task.md.*invalid_status/);
});

test('warns only for changed folders with untouched pre-existing failures', (t) => {
  const base = { 'A/task.md': 'bad', 'B/a': '', 'C/a': '' };
  const result = check(t, base, { ...base, 'A/report': '', 'B/.keep': '' });
  assert.equal(result.checked, 2);
  assert.deepEqual(result.failures, []);
  assert.equal(result.warnings.length, 2);
  assert.match(result.warnings[0], /no_frontmatter.*pre-existing/);
  assert.match(result.warnings[1], /missing task.md.*pre-existing/);
});

test('editing a broken task without fixing it blocks', (t) => {
  const result = check(t, { 'A/task.md': 'bad' }, { 'A/task.md': 'still bad' });
  assert.match(result.failures[0], /no_frontmatter/);
});

test('deleting task.md blocks even with new files or only hidden files left', (t) => {
  const result = check(
    t,
    { 'A/task.md': valid, 'B/task.md': valid, 'B/.keep': '' },
    { 'A/report.md': '', 'B/.keep': '' },
  );
  assert.equal(result.failures.length, 2);
});

test('a new dotfile-only folder still needs task.md', (t) => {
  assert.match(check(t, {}, { 'A/.keep': '' }).failures[0], /missing task.md/);
});

test('skips removed folders and checks a rename at its destination', (t) => {
  const result = check(
    t,
    { 'old/a': '', 'gone/task.md': valid },
    { 'new/a': '' },
  );
  assert.equal(result.checked, 1);
  assert.match(result.failures[0], /new\/task.md.*missing task.md/);
});

test('included tasks with dangling links warn and pass', (t) => {
  const result = check(
    t,
    {},
    {
      'A/task.md': valid.replace('title:', 'depends_on: [missing]\ntitle:'),
    },
  );
  assert.deepEqual(result.failures, []);
  assert.match(result.warnings[0], /dangling_depends_on/);
});
