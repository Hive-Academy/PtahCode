import {
  ErrorHandler,
  provideBrowserGlobalErrorListeners,
  provideZonelessChangeDetection,
  provideZoneChangeDetection,
  type ApplicationConfig,
} from '@angular/core';
import {
  ClaudeRpcService,
  ClockService,
  MESSAGE_HANDLERS,
  provideMessageRouter,
  provideVSCodeService,
} from '@ptah-extension/core';
import { providePtahTitleTooltips, PTAH_CLOCK } from '@ptah-extension/ui';
import { DisplayWindowStateHandler } from '@ptah-extension/chat';
import { OPEN_IN_REMEMBERS_TARGET } from '@ptah-extension/git-ui/open-in';
import { provideMarkdownRendering } from '@ptah-extension/markdown';
import { useZoneChangeDetectionFallback } from '../zone-change-detection';

// The bootstrap component, re-exported so `main.ts` lazy-imports one module.
export { DisplayWindowComponent } from '@ptah-extension/chat';

/** The `index.html` element the main app boots into. */
const MAIN_ROOT_SELECTOR = 'ptah-root';
/** `DisplayWindowComponent`'s selector. */
const DISPLAY_WINDOW_SELECTOR = 'ptah-display-window';

/**
 * Replaces the shared `index.html`'s `<ptah-root>` with the
 * `<ptah-display-window>` host element, so both windows load one HTML file
 * (and its CSP meta and theme boot script) unchanged.
 */
export function mountDisplayWindowHost(doc: Document): void {
  if (doc.querySelector(DISPLAY_WINDOW_SELECTOR) !== null) return;
  const host = doc.createElement(DISPLAY_WINDOW_SELECTOR);
  const mainRoot = doc.querySelector(MAIN_ROOT_SELECTOR);
  if (mainRoot !== null) {
    mainRoot.replaceWith(host);
  } else {
    doc.body.appendChild(host);
  }
}

class DisplayWindowErrorHandler implements ErrorHandler {
  public handleError(error: unknown): void {
    console.error('[DisplayWindow] Angular error:', error);
  }
}

/**
 * The detached Display window's application config (TASK_2026_853_3401, D4).
 *
 * Only the RPC client, the message router and the snapshot handler. The child
 * has no `ElectronLayoutService`, no chat or streaming stores, no router and
 * never calls `setState`. What it may call over IPC is decided in the main
 * process by `DISPLAY_WINDOW_ALLOWED_METHODS` (`apps/ptah-electron/src/ipc/ipc-bridge.ts`).
 * `DisplayWindowSync` is the main window's side and must not be provided here.
 */
export const displayWindowConfig: ApplicationConfig = {
  providers: [
    { provide: PTAH_CLOCK, useExisting: ClockService },
    provideBrowserGlobalErrorListeners(),
    providePtahTitleTooltips(),
    useZoneChangeDetectionFallback() ? provideZoneChangeDetection() : provideZonelessChangeDetection(),
    { provide: ErrorHandler, useClass: DisplayWindowErrorHandler },
    provideVSCodeService(),
    provideMessageRouter(),
    // `settings:get` / `settings:set` are not in this window's IPC allowlist,
    // so the file viewer's "Open in" button does not remember the editor here.
    { provide: OPEN_IN_REMEMBERS_TARGET, useValue: false },
    // The panel's markdown file viewer and markdown surfaces inject
    // `MarkdownService`. Without it the whole Display window fails with NG0201.
    // `provideMarkdownFileLinks()` stays main-window only: its handler,
    // `FileLinkRouterService`, drives the main window's dock.
    provideMarkdownRendering({ extensions: 'full' }),
    { provide: MESSAGE_HANDLERS, useExisting: ClaudeRpcService, multi: true },
    {
      provide: MESSAGE_HANDLERS,
      useExisting: DisplayWindowStateHandler,
      multi: true,
    },
  ],
};
