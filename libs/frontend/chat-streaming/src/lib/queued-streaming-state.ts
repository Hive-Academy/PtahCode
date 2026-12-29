import { InjectionToken, type Signal } from '@angular/core';
import type { StreamingState } from '@ptah-extension/chat-types';

/**
 * Read access to the newest streaming state of a tab, also while the chat
 * layer holds its updates back because nobody can see that tab (another
 * surface such as the Command Center, another tab, a hidden window). Live
 * voice reads it to hear the opening block while the tools still run.
 *
 * Optional on purpose: a host that does not provide it reads the state that
 * the tab holds, which is what it had before.
 */
export interface QueuedStreamingState {
  /** Changes whenever an update was held back. */
  readonly queuedRevision: Signal<number>;
  /** The state queued for the tab, or `undefined` when none is queued. */
  queuedState(tabId: string): StreamingState | undefined;
}

export const QUEUED_STREAMING_STATE = new InjectionToken<QueuedStreamingState>(
  'QUEUED_STREAMING_STATE',
);
