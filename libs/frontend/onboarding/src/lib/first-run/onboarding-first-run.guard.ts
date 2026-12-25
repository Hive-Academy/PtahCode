import { inject } from '@angular/core';
import { Router, type CanActivateFn } from '@angular/router';
import { VSCodeService } from '@ptah-extension/core';
import { OnboardingFlagService } from './onboarding-flag.service';
import { OnboardingFirstRunTracker } from './onboarding-first-run.tracker';

import { firstRunTarget } from './onboarding-progress.derive';
import { READY_STEP_ORDER, STEP_URL } from '../ready/ready-steps';

/**
 * The chat route's first-run guard.
 *
 * On eligible Electron boots, choose the first unsettled step in the active
 * order, respecting the original landing rules for legacy records. The tracker
 * commits shownAt only when this redirect lands.
 *
 * No readiness polling: the boot navigation already runs after the host is
 * connected.
 */
export const onboardingFirstRunGuard: CanActivateFn = () => {
  const host = inject(VSCodeService);
  if (!host.isElectron || host.isRemoteClient) return true;
  const flags = inject(OnboardingFlagService);
  if (!flags.isFirstRunEligible()) return true;

  const router = inject(Router);
  // An untracked redirect never commits `shownAt`, so every later visit to
  // chat would redirect again; without a navigation to track, let chat open.
  const navigationId = router.currentNavigation()?.id;
  if (navigationId === undefined) return true;
  inject(OnboardingFirstRunTracker).recordRedirect(navigationId);
  const target = firstRunTarget(flags.flag().ready ?? {}, READY_STEP_ORDER);
  return router.parseUrl(STEP_URL[target]);
};
