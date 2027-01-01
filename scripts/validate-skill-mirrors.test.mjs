// Tests for the skill-mirror drift gate (scripts/validate-skill-mirrors.mjs).
//
//   node scripts/verify.mjs --exec --task mirror-test -- node --test scripts/validate-skill-mirrors.test.mjs
//
// The validator runs its work at import time and exports nothing, so each test
// runs it as a subprocess against a fixture tree instead of importing it. That
// keeps the shipped gate untouched: these tests exercise the real file.
//
// The allowlist in the validator names three real paths. A fixture must contain
// every one of them, drifted, or the stale-entry guard fails the run for a
// reason the test did not intend.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const VALIDATOR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'validate-skill-mirrors.mjs');

const ALLOWLISTED = [
  'ptah-core/skills/agent-lanes/SKILL.md',
  'ptah-core/skills/session-handoff/SKILL.md',
  'ptah-core/skills/ptah-surface-authoring/references/ptah-ui.md',
];

function write(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
}

/**
 * Build a fixture whose every allowlisted file differs between the plugin and
 * its mirror, so the gate's own allowlist is the only thing keeping it green.
 */
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mirror-gate-'));
  fs.mkdirSync(path.join(root, '.claude/commands'), { recursive: true });
  for (const relative of ALLOWLISTED) {
    const [, , skill] = relative.split('/');
    const inSkill = relative.split('/').slice(3).join('/');
    write(path.join(root, 'plugins', relative), 'shipped\n');
    write(path.join(root, '.claude/skills', skill, inSkill), 'drifted\n');
    // Give each allowlisted skill a second, matching file: a skill that is all
    // drift would not prove the gate still compares the rest.
    write(path.join(root, 'plugins/ptah-core/skills', skill, 'AGENTS.md'), 'same\n');
    write(path.join(root, '.claude/skills', skill, 'AGENTS.md'), 'same\n');
  }
  return root;
}

function run(root) {
  const result = spawnSync(process.execPath, [VALIDATOR], { cwd: root, encoding: 'utf8' });
  return { code: result.status, out: result.stdout ?? '', err: result.stderr ?? '' };
}

test('a listed drift passes and is reported as known', (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const { code, out, err } = run(root);
  assert.equal(code, 0, `expected exit 0, got ${code}. stderr: ${err}`);
  assert.equal(err, '');
  for (const relative of ALLOWLISTED) {
    assert.match(out, new RegExp(`Known drift: plugins/${relative.replace(/[.]/g, '[.]')}`));
  }
});

test('a new drift fails the gate', (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  write(path.join(root, 'plugins/ptah-core/skills/orchestration/SKILL.md'), 'shipped\n');
  write(path.join(root, '.claude/skills/orchestration/SKILL.md'), 'drifted\n');

  const { code, err } = run(root);
  assert.equal(code, 1);
  assert.match(err, /Skill bytes differ: plugins\/ptah-core\/skills\/orchestration\/SKILL\.md/);
  // The listed three must not be blamed for the new one.
  assert.doesNotMatch(err, /agent-lanes|session-handoff|ptah-ui/);
});

test('a listed file that no longer drifts fails, so the entry gets removed', (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  write(path.join(root, '.claude/skills/agent-lanes/SKILL.md'), 'shipped\n');

  const { code, err } = run(root);
  assert.equal(code, 1);
  assert.match(err, /Files now match\. Delete the allowlist entry for plugins\/ptah-core\/skills\/agent-lanes\/SKILL\.md/);
});

test('an allowlisted file the tree no longer has fails as a stale entry', (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.rmSync(path.join(root, 'plugins/ptah-core/skills/session-handoff'), { recursive: true });
  fs.rmSync(path.join(root, '.claude/skills/session-handoff'), { recursive: true });

  const { code, err } = run(root);
  assert.equal(code, 1);
  assert.match(err, /Remove stale allowlist entry: plugins\/ptah-core\/skills\/session-handoff\/SKILL\.md/);
});

test('a missing or extra mirror file fails even inside an allowlisted skill', (t) => {
  const root = fixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  fs.rmSync(path.join(root, '.claude/skills/agent-lanes/AGENTS.md'));
  write(path.join(root, '.claude/skills/session-handoff/EXTRA.md'), 'extra\n');

  const { code, err } = run(root);
  assert.equal(code, 1);
  assert.match(err, /Missing mirror file: \.claude\/skills\/agent-lanes\/AGENTS\.md/);
  assert.match(err, /Extra mirror file: \.claude\/skills\/session-handoff\/EXTRA\.md/);
});

/** The fixture as a git repository that ignores OS files, like this repository. */
function gitFixture() {
  const root = fixture();
  const init = spawnSync('git', ['init', '--quiet'], { cwd: root, encoding: 'utf8' });
  assert.equal(init.status, 0, init.stderr);
  write(path.join(root, '.gitignore'), '.DS_Store\nThumbs.db\n');
  return root;
}

test('git-ignored OS files in a skill or its mirror do not fail the gate', (t) => {
  const root = gitFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(path.join(root, 'plugins/ptah-core/skills/agent-lanes/.DS_Store'), 'x\n');
  write(path.join(root, '.claude/skills/agent-lanes/Thumbs.db'), 'x\n');
  write(path.join(root, '.claude/skills/.DS_Store'), 'x\n');

  const { code, err } = run(root);
  assert.equal(code, 0, `expected exit 0, got ${code}. stderr: ${err}`);
  assert.equal(err, '');
});

test('a new file that git does not ignore still fails the gate', (t) => {
  const root = gitFixture();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(path.join(root, '.claude/skills/agent-lanes/EXTRA.md'), 'extra\n');

  const { code, err } = run(root);
  assert.equal(code, 1);
  assert.match(err, /Extra mirror file: \.claude\/skills\/agent-lanes\/EXTRA\.md/);
});
