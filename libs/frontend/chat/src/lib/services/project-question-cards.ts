import { InjectionToken, inject } from '@angular/core';
import { VSCodeService } from '@ptah-extension/core';
import type { ChatQuestionCards } from '@ptah-extension/shared';
import type { TabState } from '@ptah-extension/chat-types';

/**
 * Whether the project page (the surface that shows a New Project session's
 * questions) mounts in this host. This is the only place that decides it.
 * The default is the Electron desktop host, where the canvas hosts the page;
 * a host that mounts the page elsewhere overrides the token.
 */
export const PROJECT_PAGE_HOST_AVAILABLE = new InjectionToken<() => boolean>(
  'PROJECT_PAGE_HOST_AVAILABLE',
  {
    providedIn: 'root',
    factory: () => {
      const host = inject(VSCodeService);
      return () => host.isElectron === true;
    },
  },
);

/**
 * `questionCards` for a chat start or continue: `page` for a New Project
 * wizard tab when the page host is available, otherwise absent so the
 * classic question cards stay.
 */
export function questionCardsFor(
  tab: Pick<TabState, 'workflow'> | null | undefined,
  pageHostAvailable: boolean,
): ChatQuestionCards | undefined {
  return tab?.workflow === 'harness-new-project' && pageHostAvailable
    ? 'page'
    : undefined;
}
