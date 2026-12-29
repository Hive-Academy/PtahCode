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
      // A paired remote client also reports `isElectron`, but it cannot read
      // the project file (`harness:get-project-state` is host-only), so it
      // keeps the classic cards.
      return () => host.isElectron === true && host.isRemoteClient !== true;
    },
  },
);

/**
 * True for a New Project wizard tab whose questions and progress show on the
 * project page: the tab runs the wizard and the host mounts the page. Every
 * consumer (question cards, tool-line collapse, page mount) uses this one
 * decision, so a host without the page keeps the classic cards and tool lines.
 */
export function usesProjectPage(
  tab: Pick<TabState, 'workflow'> | null | undefined,
  pageHostAvailable: boolean,
): boolean {
  return tab?.workflow === 'harness-new-project' && pageHostAvailable;
}

/**
 * `questionCards` for a chat start or continue: `page` for a New Project
 * wizard tab when the page host is available, `cards` for a wizard tab without
 * it (the session may have stored `page` on the desktop), otherwise absent.
 */
export function questionCardsFor(
  tab: Pick<TabState, 'workflow'> | null | undefined,
  pageHostAvailable: boolean,
): ChatQuestionCards | undefined {
  if (tab?.workflow !== 'harness-new-project') return undefined;
  return usesProjectPage(tab, pageHostAvailable) ? 'page' : 'cards';
}
