// Proves that the content-manifest gate leaves out git-ignored files and still
// sees a new file that git does not ignore (the preflight fails on a developer
// machine, and CI passes on a clean checkout, when it does not).
//
//   node --test scripts/git-ignored.test.mjs
//
// Each test builds a throwaway git repository in a temp folder and runs the
// real generator there. Nothing in this repository is read or changed.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';

const scripts = path.dirname(fileURLToPath(import.meta.url));
const { createIgnoredPredicate } = createRequire(import.meta.url)(
  './git-ignored.cjs',
);

function write(file, body = 'x\n') {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

function git(root, ...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, `git ${args.join(' ')}: ${result.stderr}`);
}

/** A repository that ignores OS files and a build-output folder. */
function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-ignored-'));
  git(root, 'init', '--quiet');
  write(
    path.join(root, '.gitignore'),
    '.DS_Store\nThumbs.db\nplugins/cache/\n',
  );
  write(path.join(root, 'plugins/ptah-core/skills/a/SKILL.md'), 'a\n');
  return root;
}

test('git-ignored files and folders are reported, others are not', (t) => {
  const root = repo();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(path.join(root, 'plugins/.DS_Store'));
  write(path.join(root, 'plugins/ptah-core/skills/a/Thumbs.db'));
  write(path.join(root, 'plugins/cache/deep/file.md'));
  write(path.join(root, 'plugins/ptah-core/skills/a/new.md'));

  const isIgnored = createIgnoredPredicate(root, ['plugins']);
  assert.equal(isIgnored('plugins/.DS_Store'), true);
  assert.equal(isIgnored('plugins/ptah-core/skills/a/Thumbs.db'), true);
  assert.equal(isIgnored('plugins/cache'), true);
  assert.equal(isIgnored('plugins/cache/deep'), true);
  assert.equal(isIgnored('plugins/cache/deep/file.md'), true);
  // Not ignored, even though untracked: a new file must still be seen.
  assert.equal(isIgnored('plugins/ptah-core/skills/a/new.md'), false);
  assert.equal(isIgnored('plugins/ptah-core/skills/a/SKILL.md'), false);
});

test('a tracked file is never reported, even when an ignore rule matches it', (t) => {
  const root = repo();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(path.join(root, 'plugins/ptah-core/Thumbs.db'));
  git(root, 'add', '-f', 'plugins/ptah-core/Thumbs.db');

  assert.equal(
    createIgnoredPredicate(root, ['plugins'])('plugins/ptah-core/Thumbs.db'),
    false,
  );
});

test('outside a git repository nothing is left out', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'no-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(path.join(root, 'plugins/.DS_Store'));

  assert.equal(
    createIgnoredPredicate(root, ['plugins'])('plugins/.DS_Store'),
    false,
  );
});

/** Run the real generator inside a copy of the repository layout. */
function generate(root) {
  fs.mkdirSync(path.join(root, 'scripts'), { recursive: true });
  for (const name of ['generate-content-manifest.js', 'git-ignored.cjs']) {
    fs.copyFileSync(path.join(scripts, name), path.join(root, 'scripts', name));
  }
  fs.mkdirSync(
    path.join(root, 'libs/backend/agent-generation/templates/agents'),
    { recursive: true },
  );
  const result = spawnSync(
    process.execPath,
    ['scripts/generate-content-manifest.js'],
    { cwd: root, encoding: 'utf8' },
  );
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(
    fs.readFileSync(path.join(root, 'content-manifest.json'), 'utf8'),
  );
}

test('the manifest ignores OS files, and lists a new file that git does not ignore', (t) => {
  const root = repo();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const clean = generate(root);
  assert.deepEqual(clean.plugins.files, ['ptah-core/skills/a/SKILL.md']);

  write(path.join(root, 'plugins/.DS_Store'));
  write(path.join(root, 'plugins/ptah-core/skills/a/Thumbs.db'));
  write(path.join(root, 'plugins/cache/deep/file.md'));
  const withIgnored = generate(root);
  assert.deepEqual(withIgnored.plugins.files, clean.plugins.files);
  assert.equal(withIgnored.contentHash, clean.contentHash);

  write(path.join(root, 'plugins/ptah-core/skills/a/new.md'));
  const withNew = generate(root);
  assert.deepEqual(withNew.plugins.files, [
    'ptah-core/skills/a/SKILL.md',
    'ptah-core/skills/a/new.md',
  ]);
  assert.notEqual(withNew.contentHash, clean.contentHash);
});

test('OS files under a re-included folder are left out, with the real .gitignore', (t) => {
  // The real rules re-include `.claude/skills/**`, which wins over the
  // `.DS_Store` rule there. Use the real file in a throwaway repository.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'git-ignored-real-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, 'init', '--quiet');
  fs.copyFileSync(
    path.join(scripts, '..', '.gitignore'),
    path.join(root, '.gitignore'),
  );
  write(path.join(root, '.claude/skills/a/SKILL.md'), 'a\n');
  write(path.join(root, '.claude/skills/a/.DS_Store'));
  write(path.join(root, '.claude/skills/Thumbs.db'));
  write(path.join(root, 'plugins/ptah-core/skills/a/.DS_Store'));
  write(path.join(root, '.claude/skills/a/new.md'));

  const isIgnored = createIgnoredPredicate(root, ['plugins', '.claude/skills']);
  assert.equal(isIgnored('.claude/skills/a/.DS_Store'), true);
  assert.equal(isIgnored('.claude/skills/Thumbs.db'), true);
  assert.equal(isIgnored('plugins/ptah-core/skills/a/.DS_Store'), true);
  assert.equal(isIgnored('.claude/skills/a/new.md'), false);
  assert.equal(isIgnored('.claude/skills/a/SKILL.md'), false);
});

test('a folder named like an OS file, with tracked files inside, stays visible', (t) => {
  const root = repo();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(path.join(root, 'plugins/ptah-core/Thumbs.db/inner.md'));
  git(root, 'add', '-f', 'plugins/ptah-core/Thumbs.db/inner.md');

  const isIgnored = createIgnoredPredicate(root, ['plugins']);
  // The walk asks about the folder itself first.
  assert.equal(isIgnored('plugins/ptah-core/Thumbs.db'), false);
  assert.equal(isIgnored('plugins/ptah-core/Thumbs.db/inner.md'), false);
});

test(
  'when the untracked listing fails, a tracked OS file is not hidden',
  { skip: process.platform === 'win32' },
  (t) => {
    // A fake git makes the plain `--others` listing fail and lets every other call through.
    const root = repo();
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'fake-git-'));
    t.after(() => {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    });
    write(path.join(root, 'plugins/ptah-core/Thumbs.db'));
    git(root, 'add', '-f', 'plugins/ptah-core/Thumbs.db');
    const realGit = spawnSync('which', ['git'], {
      encoding: 'utf8',
    }).stdout.trim();
    write(
      path.join(bin, 'git'),
      `#!/bin/sh\ncase " $* " in *" --ignored "*) ;; *" --others "*) exit 1;; esac\nexec "${realGit}" "$@"\n`,
    );
    fs.chmodSync(path.join(bin, 'git'), 0o755);

    const saved = process.env.PATH;
    process.env.PATH = `${bin}${path.delimiter}${saved}`;
    try {
      const isIgnored = createIgnoredPredicate(root, ['plugins']);
      assert.equal(isIgnored('plugins/ptah-core/Thumbs.db'), false);
    } finally {
      process.env.PATH = saved;
    }
  },
);
