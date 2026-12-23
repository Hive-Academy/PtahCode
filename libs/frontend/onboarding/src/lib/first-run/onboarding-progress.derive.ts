import type { OnboardingReadyStep } from '@ptah-extension/core';
import type { OnboardingReadyFlag } from './onboarding-flag.service';

function atLeastAsRecent(done: string, skip?: string): boolean {
  if (!skip) return true;
  const difference = Date.parse(done) - Date.parse(skip);
  if (difference !== 0) return difference > 0;
  // ISO storage also permits precision finer than JavaScript milliseconds.
  const fraction = (stamp: string) =>
    stamp.split('.')[1]?.slice(0, -1).replace(/0+$/, '') ?? '';
  return fraction(done) >= fraction(skip);
}

export function stripHistory(
  ready: OnboardingReadyFlag,
  step: OnboardingReadyStep,
  onHome: boolean,
): 'done' | 'skipped' | 'open' {
  const record = ready.steps?.[step];
  if (record?.doneAt && atLeastAsRecent(record.doneAt, record.skippedAt))
    return 'done';
  if (record?.skippedAt) return 'skipped';
  if (step === 'connect' && (ready.connectionAt || ready.claudeAt))
    return 'done';
  if (step === 'cli') {
    if (ready.settingsAt && atLeastAsRecent(ready.settingsAt, ready.skippedAt))
      return 'done';
    if (onHome && ready.skippedAt) return 'skipped';
  }
  return 'open';
}

export function isStepSettled(
  ready: OnboardingReadyFlag,
  step: OnboardingReadyStep,
): boolean {
  return (
    (step === 'cli' && !!ready.settingsAt) ||
    stripHistory(ready, step, false) !== 'open'
  );
}

export function firstRunTarget(
  ready: OnboardingReadyFlag,
  order: readonly OnboardingReadyStep[],
): OnboardingReadyStep | 'home' {
  if (
    Object.values(ready.steps ?? {}).some(
      (record) => record.doneAt || record.skippedAt,
    )
  ) {
    return order.find((step) => !isStepSettled(ready, step)) ?? 'home';
  }
  return ready.claudeAt || ready.connectionAt || ready.skippedAt
    ? 'home'
    : 'connect';
}
