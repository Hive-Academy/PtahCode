import { inject } from '@angular/core';
import {
  NavigationCancel,
  NavigationCancellationCode,
  NavigationEnd,
  NavigationError,
  NavigationSkipped,
  RedirectCommand,
  Router,
  type CanActivateFn,
} from '@angular/router';
import {
  AppStateManager,
  resolveReadyLink,
  type PendingSettingsTab,
} from '@ptah-extension/core';

export const readyLinkGuard: CanActivateFn = (route) => {
  const link = resolveReadyLink(route.queryParams);
  if (link.destination === 'cli') return true;

  const router = inject(Router);
  const appState = inject(AppStateManager);
  const request: PendingSettingsTab = {
    tab: link.tab,
    ...(link.drawer ? { drawer: link.drawer } : {}),
  };
  appState.requestSettingsTab(request, { step: 'cli', focusKey: 'cli-tools' });

  let navigationId = router.getCurrentNavigation()?.id;
  const subscription = router.events.subscribe((event) => {
    // Redirects get a new id, even when skipped before NavigationStart.
    if (
      'id' in event &&
      router.getCurrentNavigation()?.extras.info === request
    ) {
      navigationId = event.id;
    }
    if (!('id' in event) || event.id !== navigationId) return;
    if (
      event instanceof NavigationCancel &&
      event.code === NavigationCancellationCode.Redirect
    )
      return;
    if (
      event instanceof NavigationCancel ||
      event instanceof NavigationError ||
      event instanceof NavigationSkipped
    ) {
      appState.cancelSettingsTabRequest(request);
      subscription.unsubscribe();
    } else if (event instanceof NavigationEnd) {
      subscription.unsubscribe();
    }
  });

  return new RedirectCommand(router.createUrlTree(['/settings']), {
    replaceUrl: true,
    info: request,
  });
};
