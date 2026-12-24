import type { OnboardingReadyStep } from '@ptah-extension/core';
import type { OnboardingReadyFlag } from './onboarding-flag.service';
import {
  firstRunTarget,
  isStepSettled,
  stripHistory,
} from './onboarding-progress.derive';

const date = '2026-01-01T10:00:00Z';
const later = '2026-01-01T10:00:01Z';
const done = { doneAt: date };
const skipped = { skippedAt: date };
const full: OnboardingReadyStep[] = ['connect', 'project', 'cli'];
const interim: OnboardingReadyStep[] = ['connect', 'cli'];

describe('onboarding progress', () => {
  it.each<[OnboardingReadyFlag, string, string]>([
    [{}, 'connect', 'connect'],
    [{ settingsAt: date }, 'connect', 'connect'],
    [{ connectionAt: date }, 'home', 'home'],
    [{ claudeAt: date }, 'home', 'home'],
    [{ skippedAt: date }, 'home', 'home'],
    [
      { skippedAt: date, steps: { connect: done, project: done } },
      'cli',
      'cli',
    ],
    [{ skippedAt: date, steps: { connect: skipped } }, 'project', 'cli'],
    [{ connectionAt: date, steps: { connect: done } }, 'project', 'cli'],
    [{ steps: { connect: done, project: skipped } }, 'cli', 'cli'],
    [
      { steps: { connect: done, project: skipped, cli: skipped } },
      'home',
      'home',
    ],
    [{ steps: { connect: done, cli: done } }, 'project', 'home'],
    [{ connectionAt: date, steps: { project: done } }, 'cli', 'cli'],
  ])(
    'resumes %j in both orders without mutation',
    (ready, complete, current) => {
      const initial = JSON.stringify(ready);
      for (let pass = 0; pass < 2; pass++) {
        expect(firstRunTarget(ready, full)).toBe(complete);
        expect(firstRunTarget(ready, interim)).toBe(current);
      }
      expect(JSON.stringify(ready)).toBe(initial);
    },
  );

  it('uses global skip only for CLI history on Home', () => {
    const ready = { skippedAt: later };
    expect(full.map((step) => isStepSettled(ready, step))).toEqual([
      false,
      false,
      false,
    ]);
    expect(stripHistory(ready, 'cli', true)).toBe('skipped');
    expect(stripHistory(ready, 'cli', false)).toBe('open');
    expect(stripHistory({ ...ready, settingsAt: date }, 'cli', true)).toBe(
      'skipped',
    );
    expect(isStepSettled({ ...ready, settingsAt: date }, 'cli')).toBe(true);
    expect(stripHistory({ ...ready, settingsAt: date }, 'cli', false)).toBe(
      'open',
    );
    expect(stripHistory({ ...ready, settingsAt: later }, 'cli', true)).toBe(
      'done',
    );
  });
  it.each([
    [date, later, 'skipped'],
    [later, date, 'done'],
    [date, date, 'done'],
    ['2026-01-01T10:00Z', date, 'done'],
    ['2026-01-01T10:00:00.0001Z', '2026-01-01T10:00:00.00011Z', 'skipped'],
  ])('resolves done %s and skip %s', (doneAt, skippedAt, result) => {
    expect(
      stripHistory(
        { steps: { project: { doneAt, skippedAt } } },
        'project',
        true,
      ),
    ).toBe(result);
  });
});
