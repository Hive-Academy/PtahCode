import { Injectable, signal } from '@angular/core';
import type { PeerSessionSendResult } from '@ptah-extension/shared';

/**
 * The draft state of one peer-send dialog: whether it is open, the chosen
 * target, the message and the last outcome.
 *
 * A host that renders `ptah-peer-session-send` in more than one place (the
 * chat composer moves it between the status line, the card strip and the
 * folded bar as the viewport and the fold change) provides this class once,
 * at its own level. Each instance of the component then reads and writes the
 * same signals, so an open dialog and its draft survive the move. Without a
 * provider the component creates its own state.
 */
@Injectable()
export class PeerSessionSendState {
  readonly isOpen = signal(false);
  readonly selectedSessionId = signal<string | null>(null);
  readonly message = signal('');
  readonly lastResult = signal<PeerSessionSendResult | null>(null);
  readonly sendError = signal<string | null>(null);

  /**
   * True while keyboard focus is inside the open dialog. A host move destroys
   * one control and creates another on this state, and the browser drops focus
   * with the removed node, so the next control reads this flag to take focus
   * back. Plain field: nothing renders from it.
   */
  focusInDialog = false;

  /**
   * True when the dialog was opened from the keyboard (Enter or Space on the
   * trigger). Only then does the dialog take focus on open and give it back to
   * the trigger on close; a pointer or touch open never moves focus, so a
   * phone does not open its keyboard unasked.
   */
  openedByKeyboard = false;

  /**
   * True after a close that took focus out of the dialog. The control that
   * shows the trigger next (this one, or its replacement after a fold) takes
   * focus back to the trigger, and clears the flag.
   */
  focusTriggerPending = false;
}
