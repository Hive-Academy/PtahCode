// Tests for the home-path privacy guard (scripts/check-home-paths.mjs).
//
//   node scripts/verify.mjs --exec --task home-paths-test -- node --test scripts/check-home-paths.test.mjs
//
// Sample paths are built from parts so this file never holds a full home path.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  checkFiles,
  findHomePathHits,
  isAllowedSegment,
} from './check-home-paths.mjs';

const BS = String.fromCharCode(92);
const WIN = `C:${BS}Users${BS}`;
const WIN_JSON = `C:${BS}${BS}Users${BS}${BS}`;
const WIN_FWD = 'C:' + '/Users/';
const MAC = '/Us' + 'ers/';
const LINUX = '/ho' + 'me/';
const NAME = 'jane' + 'doe';

test('flags a real user segment in every path style', () => {
  const samples = [
    `${WIN}${NAME}${BS}proj`,
    `${WIN_FWD}${NAME}/proj`,
    `"${WIN_JSON}${NAME}${BS}${BS}proj"`,
    `cwd=${MAC}${NAME}/proj`,
    `/c${MAC}${NAME}/proj`,
    `at ${LINUX}${NAME}/proj`,
    `C--Users-${NAME}-proj`,
  ];
  for (const sample of samples) {
    const hits = findHomePathHits(sample);
    assert.equal(hits.length, 1, sample);
    assert.equal(hits[0].segment, NAME);
  }
});

test('allows neutral segments and placeholders', () => {
  const samples = [
    `${WIN}dev${BS}x`,
    `${WIN}<user>${BS}x`,
    `${WIN}%USERPROFILE%${BS}x`,
    `${WIN}$env:USERNAME${BS}x`,
    `${WIN}{name}${BS}x`,
    `${WIN}Public${BS}x`,
    `${WIN}Default${BS}x`,
    `${WIN}runneradmin${BS}x`,
    `${MAC}user/x`,
    `${LINUX}runner/x`,
    `${LINUX}.ptah/x`,
    'C--Users-dev-proj',
  ];
  for (const sample of samples) {
    assert.deepEqual(findHomePathHits(sample), [], sample);
  }
});

test('ignores paths that only contain the folder names as a part', () => {
  assert.deepEqual(findHomePathHits(`import x from 'src${MAC}${NAME}.ts'`), []);
  assert.deepEqual(findHomePathHits(`/app${LINUX}${NAME}/x`), []);
});

test('ignores REST routes whose user segment is a placeholder', () => {
  assert.deepEqual(findHomePathHits('"/users/:id": { GET: {} }'), []);
  assert.deepEqual(
    findHomePathHits('const r = await api.request("/users/:id", "GET");'),
    [],
  );
  assert.deepEqual(findHomePathHits('GET /users/{id}'), []);
  assert.deepEqual(findHomePathHits('GET /users/<id>'), []);
  assert.deepEqual(findHomePathHits('see /home_office/setup for details'), []);
});

test('flags lowercase real-name paths on every platform style', () => {
  for (const sample of [
    `/users/${NAME}/proj`,
    `/c/users/${NAME}/proj`,
    `/home/${NAME}/proj`,
    `${MAC.toUpperCase()}${NAME}/x`,
  ]) {
    const hits = findHomePathHits(sample);
    assert.equal(hits.length, 1, sample);
    assert.equal(hits[0].segment, NAME);
  }
});

test('the colon route parameter exemption covers only the /Users patterns', () => {
  assert.deepEqual(findHomePathHits('GET /users/:user_id'), []);
  assert.deepEqual(findHomePathHits('GET /c/users/:id'), []);
  for (const sample of [
    `HOME=${LINUX}:data/x`,
    `HOME=${LINUX}:id/x`,
    `C:${BS}Users${BS}:id${BS}x`,
    '/us' + 'ers/:',
    '/us' + 'ers/:1a',
  ]) {
    assert.equal(findHomePathHits(sample).length, 1, sample);
  }
});

test('a route parameter may carry a query string or fragment', () => {
  assert.deepEqual(findHomePathHits('GET /users/:id?x=1'), []);
  assert.deepEqual(findHomePathHits('GET /users/:id#a'), []);
  assert.equal(findHomePathHits('GET /us' + 'ers/' + NAME + '?x=1').length, 1);
  assert.equal(findHomePathHits('HOME=' + LINUX + ':x').length, 1);
});

test('a concrete lowercase /users route is flagged: write /users/:id', () => {
  assert.equal(findHomePathHits('GET /us' + 'ers/123').length, 1);
  assert.equal(findHomePathHits('GET /us' + 'ers/profile').length, 1);
  assert.deepEqual(findHomePathHits('GET /users/:id'), []);
});

test('still flags a real home path next to a REST route', () => {
  assert.deepEqual(
    findHomePathHits(`cwd=${MAC}${NAME}/proj and "/users/:id"`),
    [{ line: 1, segment: NAME }],
  );
});

test('Windows drive paths stay case-insensitive', () => {
  const lowerDrive = `c:${BS}users${BS}${NAME}${BS}proj`;
  const hits = findHomePathHits(lowerDrive);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].segment, NAME);
});

test('a Git Bash mounted drive path stays case-insensitive', () => {
  const lowerMount = `/c/users/${NAME}/proj`;
  const hits = findHomePathHits(lowerMount);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].segment, NAME);
});

test('reports the line number', () => {
  const hits = findHomePathHits(`one\ntwo ${WIN}${NAME}${BS}x\nthree`);
  assert.deepEqual(hits, [{ line: 2, segment: NAME }]);
});

test('isAllowedSegment is case-insensitive', () => {
  assert.equal(isAllowedSegment('DEV'), true);
  assert.equal(isAllowedSegment(NAME), false);
});

test('checkFiles skips binary and missing files and flags text files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'home-paths-'));
  try {
    const bad = path.join(dir, 'bad.txt');
    const binary = path.join(dir, 'bin.dat');
    fs.writeFileSync(bad, `${WIN}${NAME}${BS}x`);
    fs.writeFileSync(
      binary,
      Buffer.concat([Buffer.from([0]), Buffer.from(`${WIN}${NAME}${BS}x`)]),
    );
    const failures = checkFiles([bad, binary, path.join(dir, 'missing.txt')]);
    assert.equal(failures.length, 1);
    assert.equal(failures[0].file, bad);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the CLI fails on an unknown flag and on missing files', () => {
  const script = fileURLToPath(
    new URL('./check-home-paths.mjs', import.meta.url),
  );
  const unknownFlag = spawnSync(process.execPath, [script, '--al'], {
    encoding: 'utf8',
  });
  assert.equal(unknownFlag.status, 2);
  const noFiles = spawnSync(process.execPath, [script], { encoding: 'utf8' });
  assert.equal(noFiles.status, 2);
});
