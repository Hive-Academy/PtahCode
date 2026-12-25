import { classifyReviewStageStop, parseStopResetIso } from './review-stop-cause';

const iso = '2026-12-02T18:00:00.000Z';
it.each([
  [`status-failed: usage-limit (resets at ${iso})`, 'usage-limit', iso],
  ['status-failed: usage-limit', 'usage-limit', null],
  [`status-failed: auth (resets at ${iso})`, 'auth', iso],
  ['status-failed: auth', 'auth', null],
  ['status-failed: usage-limit (resets at not-a-date)', 'usage-limit', null],
  ['status-failed: no-deliverable', 'output-missing', null],
  ['status-failed: missing agent', 'lane-failed', null],
  ['status-failed: future', 'lane-failed', null],
  ['timeout', 'timeout', null], ['cancelled', 'other', null], ['aborted', 'other', null],
  ['deadline', 'deadline', null], ['no-confirmed-room', 'no-room', null],
  ['budget', 'budget', null], ['review-capacity', 'review-capacity', null], ['operator-reserve', 'operator-reserve', null],
  ['lane-settings-unavailable', 'other', null], ['output-missing', 'output-missing', null],
  ['output-invalid: detail', 'output-invalid', null], ['source-mutated', 'source-mutated', null],
  ['lane-failed: x; Error; Review lane is at its limit', 'usage-limit', null],
  ['lane-failed: x; Error; Review lane unavailable', 'lane-failed', null],
  ['lane-failed: x; Error; Review lane cancelled', 'other', null], ['lane-failed: x', 'lane-failed', null],
  ['Ran without a limit check', null, null],
  [`Ran without a limit check; status-failed: usage-limit (resets at ${iso})`, 'usage-limit', iso],
  ['Review lane failed', 'other', null],
])('classifies %s', (input, cause, resetAt) => {
  expect(classifyReviewStageStop(input)).toEqual({ cause, resetAt, limitCheckSkipped: input.startsWith('Ran without a limit check') });
});
it('handles null and invalid reset', () => {
  expect(classifyReviewStageStop(null)).toBeUndefined();
  expect(parseStopResetIso('x (resets at 2026-02-30T00:00:00.000Z)')).toBeNull();
});
