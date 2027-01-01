import { Injectable, signal } from '@angular/core';
import { validCommandCenterOrigin } from '@ptah-extension/chat-state';
import type { TabState } from '@ptah-extension/chat-types';
import { delegateFirstProviderSupported } from '@ptah-extension/shared';

const STORAGE_KEY = 'ptah.voice.delegateFirstHint.dismissed';

type HintTab = Pick<
  TabState,
  | 'delegateFirst'
  | 'commandCenterOrigin'
  | 'agentOrigin'
  | 'isChildSession'
  | 'bot'
>;

/**
 * The one-time offer of the Delegate first switch that shows when live voice
 * runs in a chat. It never changes a setting by itself. Once the user turns the
 * switch on from the hint or dismisses it, it does not come back.
 */
@Injectable({ providedIn: 'root' })
export class DelegateFirstHintService {
  private readonly dismissedFlag = signal(readFlag());

  /**
   * True when the hint shows: an ordinary chat tab, Delegate first still off,
   * a provider that has the switch, and no earlier dismissal.
   */
  offerFor(
    tab: HintTab | null | undefined,
    providerId: string | null,
  ): boolean {
    if (!tab || this.dismissedFlag()) return false;
    if (validCommandCenterOrigin(tab.commandCenterOrigin)) return false;
    if (tab.agentOrigin != null || tab.isChildSession === true) return false;
    // A bot controls its own settings, and its composer hides the switch.
    if (tab.bot) return false;
    if (tab.delegateFirst === true) return false;
    return delegateFirstProviderSupported(providerId);
  }

  dismiss(): void {
    this.dismissedFlag.set(true);
    try {
      localStorage.setItem(STORAGE_KEY, 'true');
    } catch {
      // degradation-audit: reported - the hint stays hidden for this session.
      console.warn('[DelegateFirstHintService] could not save dismissal');
    }
  }
}

function readFlag(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    // degradation-audit: reported - offer the hint when dismissal is unknown.
    console.warn('[DelegateFirstHintService] could not read dismissal');
    return false;
  }
}
