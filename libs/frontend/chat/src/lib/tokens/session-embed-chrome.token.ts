import { InjectionToken } from '@angular/core';

/**
 * How much session chrome a hosted chat view renders. `'bare'` hides the
 * session header and the "This session" inspector, because the host page
 * brings its own. `'rail'` is a superset of `'bare'` for the Command Center
 * rail: it hides the same chrome and also renders the transcript with rail
 * density (clamped assistant prose, flattened nested execution cards).
 * Absent or `'full'` keeps the default chrome.
 */
export type SessionEmbedChrome = 'full' | 'bare' | 'rail';

export const SESSION_EMBED_CHROME = new InjectionToken<SessionEmbedChrome>(
  'SESSION_EMBED_CHROME',
);

/** True for every chrome variant that hides the session chrome (`'bare'`, `'rail'`). */
export function isBareChrome(chrome: SessionEmbedChrome): boolean {
  return chrome !== 'full';
}
