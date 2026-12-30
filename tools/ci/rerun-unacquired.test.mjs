import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  decideRerun,
  hasNewerRun,
  isSameFinishedAttempt,
} from './rerun-unacquired.mjs';

const NOT_ACQUIRED =
  'The job was not acquired by Runner of type hosted even after multiple attempts';
const SUPERSEDED =
  'Canceling since a higher priority waiting request for ci-1 exists';

const passed = { id: 1, name: 'checks', conclusion: 'success' };
const macos = {
  id: 2,
  name: 'git-real-git (macos-latest)',
  conclusion: 'cancelled',
};
const windows = {
  id: 3,
  name: 'git-real-git (windows-latest)',
  conclusion: 'cancelled',
};
const gate = { id: 4, name: 'main', conclusion: 'failure' };
const broken = { id: 5, name: 'typecheck', conclusion: 'failure' };

const annotations = (message) => [{ message }];

const decide = (overrides) =>
  decideRerun({
    runId: 10,
    runAttempt: 1,
    maxAttempts: 4,
    runHeadSha: 'aaa',
    currentHeadShas: ['aaa'],
    jobs: [passed, macos],
    annotationsByJobId: { 2: annotations(NOT_ACQUIRED) },
    gateJobNames: ['main'],
    ...overrides,
  });

test('reruns when only a macOS job was not acquired', () => {
  assert.equal(decide({}).rerun, true);
});

test('reruns when a gate job failed beside an unacquired job', () => {
  assert.equal(decide({ jobs: [passed, macos, gate] }).rerun, true);
});

test('does not rerun a superseded cancel', () => {
  const result = decide({ annotationsByJobId: { 2: annotations(SUPERSEDED) } });
  assert.equal(result.rerun, false);
});

test('does not rerun a run that a person cancelled', () => {
  const jobs = [passed, macos, { ...windows }];
  const annotationsByJobId = {
    2: annotations(NOT_ACQUIRED),
    3: annotations('The run was canceled by @someone.'),
  };
  const result = decide({ jobs, annotationsByJobId });
  assert.equal(result.rerun, false);
  assert.match(result.reason, /cancelled by a person or a newer run/);
});

test('does not rerun a run that a newer push replaced', () => {
  const jobs = [passed, macos, { ...windows }];
  const annotationsByJobId = {
    2: annotations(NOT_ACQUIRED),
    3: annotations(SUPERSEDED),
  };
  const result = decide({ jobs, annotationsByJobId });
  assert.equal(result.rerun, false);
  assert.match(result.reason, /cancelled by a person or a newer run/);
});

test('does not rerun a job with both a not-acquired and a person cancel', () => {
  const annotationsByJobId = {
    2: [
      { message: NOT_ACQUIRED },
      { message: 'The run was canceled by @someone.' },
    ],
  };
  assert.equal(decide({ annotationsByJobId }).rerun, false);
});

test('does not rerun a cancel without an annotation', () => {
  assert.equal(decide({ annotationsByJobId: {} }).rerun, false);
});

test('does not rerun a real failure beside an unacquired job', () => {
  assert.equal(decide({ jobs: [macos, broken] }).rerun, false);
});

test('does not rerun a timed out or unstarted job', () => {
  for (const conclusion of ['timed_out', 'startup_failure']) {
    const jobs = [macos, { id: 6, name: 'main', conclusion }];
    assert.equal(decide({ jobs }).rerun, false);
  }
});

test('does not rerun a gate failure on its own', () => {
  assert.equal(decide({ jobs: [passed, gate] }).rerun, false);
});

test('does not rerun an older head', () => {
  assert.equal(decide({ currentHeadShas: ['bbb'] }).rerun, false);
});

test('does not rerun without an open pull request', () => {
  assert.equal(decide({ currentHeadShas: [] }).rerun, false);
});

test('does not rerun at the attempt limit', () => {
  assert.equal(decide({ runAttempt: 4 }).rerun, false);
});

test('does not rerun when all jobs passed', () => {
  assert.equal(decide({ jobs: [passed] }).rerun, false);
});

test('reruns two unacquired jobs', () => {
  const result = decide({
    jobs: [passed, macos, windows],
    annotationsByJobId: {
      2: annotations(NOT_ACQUIRED),
      3: annotations(NOT_ACQUIRED),
    },
  });
  assert.equal(result.rerun, true);
});

test('does not rerun an annotated job that had a runner assigned', () => {
  const jobs = [passed, { ...macos, runner_id: 7 }];
  assert.equal(decide({ jobs }).rerun, false);
});

test('reruns an unacquired job reported with runner_id 0', () => {
  const jobs = [passed, { ...macos, runner_id: 0 }];
  assert.equal(decide({ jobs }).rerun, true);
});

test('does not rerun beside an action_required job', () => {
  const jobs = [macos, { ...broken, conclusion: 'action_required' }];
  assert.equal(decide({ jobs }).rerun, false);
});

test('reruns beside a neutral job, which counts as passed', () => {
  const jobs = [macos, { ...broken, conclusion: 'neutral' }];
  assert.equal(decide({ jobs }).rerun, true);
});

test('does not rerun beside an unfinished job', () => {
  const jobs = [macos, { ...broken, conclusion: null }];
  assert.equal(decide({ jobs }).rerun, false);
});

test('reruns when the gate job itself was not acquired', () => {
  const jobs = [passed, { ...gate, conclusion: 'cancelled' }];
  const annotationsByJobId = { 4: annotations(NOT_ACQUIRED) };
  assert.equal(decide({ jobs, annotationsByJobId }).rerun, true);
});

test('finds a newer run by a higher id', () => {
  assert.equal(hasNewerRun(10, [{ id: 10 }, { id: 11 }]), true);
});

test('accepts only the examined attempt once it finished', () => {
  const run = { run_attempt: 2, status: 'completed' };
  assert.equal(isSameFinishedAttempt(run, 2), true);
  assert.equal(isSameFinishedAttempt(run, 1), false);
  assert.equal(
    isSameFinishedAttempt({ run_attempt: 2, status: 'in_progress' }, 2),
    false,
  );
});

test('finds no newer run among the same and older ids', () => {
  assert.equal(hasNewerRun(10, [{ id: 9 }, { id: 10 }]), false);
  assert.equal(hasNewerRun(10, []), false);
});
