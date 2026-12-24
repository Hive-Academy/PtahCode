import type { OnboardingReadyStep } from '@ptah-extension/core';

export type SetupStep = OnboardingReadyStep | 'home';
export const READY_STEP_ORDER: readonly OnboardingReadyStep[] = [
  'connect',
  'project',
  'cli',
];

export const STEP_URL: Readonly<Record<SetupStep, string>> = {
  connect: '/onboarding/ready',
  project: '/onboarding/ready/project',
  cli: '/onboarding/ready/settings?area=cli',
  home: '/onboarding',
};
