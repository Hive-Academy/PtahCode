/**
 * Spaces (issue 2016): controls on the session and the windows that a Space
 * frame shares with the shell (`implementation-plan.md` 3.3a and 3.3b).
 */
import type { Session, WebContents, WebFrameMain } from 'electron';
import { spaceOrigin } from '@ptah-extension/shared/mcp-apps-contracts';

const COOKIE_HEADERS = new Set(['cookie', 'set-cookie']);

/** Only the top frame of an app window may use the shared cookie jar. */
function isTopFrame(frame: WebFrameMain | null | undefined): boolean {
  try {
    return !!frame && frame.parent === null;
  } catch {
    // degradation-audit: optional-capability - a disposed frame gets no cookies.
    return false;
  }
}

function withoutCookies<T>(headers: Record<string, T>): Record<string, T> {
  return Object.fromEntries(
    Object.entries(headers).filter(
      ([name]) => !COOKIE_HEADERS.has(name.toLowerCase()),
    ),
  );
}

/**
 * Electron keeps one listener for each `webRequest` event, so this module owns
 * these two events of the session.
 */
export function installSpaceSessionHooks(session: Session): void {
  session.webRequest.onBeforeSendHeaders((details, callback) => {
    callback(
      isTopFrame(details.frame)
        ? {}
        : { requestHeaders: withoutCookies(details.requestHeaders) },
    );
  });
  session.webRequest.onHeadersReceived((details, callback) => {
    callback(
      isTopFrame(details.frame) || !details.responseHeaders
        ? {}
        : { responseHeaders: withoutCookies(details.responseHeaders) },
    );
  });
}

/** App frames need no direct peer connection. Call before the first load. */
export function applySpaceWebRtcPolicy(contents: WebContents): void {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
}

/**
 * Removes the stored data of one Space origin, for the removal of a connection.
 * `session.clearData` does not clear a custom-scheme origin; this call does
 * (measured in `space-containment.spec.ts`).
 */
export async function clearSpaceOriginData(
  session: Session,
  host: string,
): Promise<void> {
  await session.clearStorageData({ origin: spaceOrigin(host) });
}
