import { InjectionToken } from '@angular/core';

/**
 * Live voice in chat stays behind this flag until its mute, failure and privacy
 * work is complete. Only a local preview (`localStorage`) turns it on.
 */
export const CHAT_LIVE_VOICE = new InjectionToken<boolean>('CHAT_LIVE_VOICE', {
  providedIn: 'root',
  factory: () => {
    try {
      return localStorage.getItem('ptah.preview.chatLiveVoice') === '1';
    } catch {
      // degradation-audit: optional-capability - no storage means no preview
      return false;
    }
  },
});
