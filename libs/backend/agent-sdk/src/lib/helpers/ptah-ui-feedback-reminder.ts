import { inject, injectable } from 'tsyringe';
import type { Logger } from '@ptah-extension/vscode-core';
import { TOKENS } from '@ptah-extension/vscode-core';
import {
  compilePtahUiBlock,
  segmentPtahUi,
} from '@ptah-extension/shared/mcp-apps-contracts/surface';
import { SDK_TOKENS } from '../di/tokens';
import type { NextTurnReminderQueue } from './next-turn-reminder.queue';
import type {
  SdkAdapterEvents,
  SdkAdapterTurnEndedEvent,
} from './sdk-adapter-events.service';

/** Owner tag of the feedback line in the next-turn reminder queue. */
export const PTAH_UI_FEEDBACK_OWNER = 'ptah-ui-feedback';
const MAX_REASON_LENGTH = 120;
/** Any id outside the reserved `ptah.` prefix; the compiled surface is discarded. */
const CHECK_SURFACE_ID = 'ptah-ui-feedback';

/**
 * Tells the agent, with its next prompt, that a `ptah-ui` block of the reply
 * that just ended was not shown. It only queues one line: it never starts a
 * turn, and it reads assistant text only, never user text or tool output.
 */
@injectable()
export class PtahUiFeedbackReminder {
  private readonly unsubscribe: (() => void) | undefined;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Pick<Logger, 'warn'>,
    @inject(SDK_TOKENS.SDK_ADAPTER_EVENTS, { isOptional: true })
    events?: Pick<SdkAdapterEvents, 'onTurnEnded'>,
    @inject(SDK_TOKENS.SDK_NEXT_TURN_REMINDER_QUEUE, { isOptional: true })
    private readonly queue?: Pick<
      NextTurnReminderQueue,
      'put' | 'has' | 'discard'
    >,
  ) {
    this.unsubscribe = events?.onTurnEnded((event) => this.onTurnEnded(event));
  }

  dispose(): void {
    this.unsubscribe?.();
  }

  private onTurnEnded(event: SdkAdapterTurnEndedEvent): void {
    if (!this.queue) return;
    try {
      // An undrained line describes an older reply, not "your last reply".
      this.queue.discard(event.sessionId, PTAH_UI_FEEDBACK_OWNER);
      if (!event.lastAssistantMessage) return;
      const text = feedbackLine(event.lastAssistantMessage);
      // The queue holds one entry per session; another producer's entry stays.
      if (text === null || this.queue.has(event.sessionId)) return;
      this.queue.put(event.sessionId, text, PTAH_UI_FEEDBACK_OWNER);
    } catch (error: unknown) {
      // degradation-audit: reported - optional feedback cannot break a turn; the reply text is not logged.
      this.logger.warn(
        '[PtahUiFeedbackReminder] Block check failed, skipping',
        {
          errorType: error instanceof Error ? error.name : typeof error,
        },
      );
    }
  }
}

/** One line for the first invalid block of `reply`, or `null`. */
function feedbackLine(reply: string): string | null {
  for (const segment of segmentPtahUi(reply)) {
    if (segment.kind !== 'fence') continue;
    const result = compilePtahUiBlock(
      segment.body,
      segment.displayId ?? CHECK_SURFACE_ID,
    );
    if (result.ok) continue;
    const reason = withoutSource(result.reason);
    // The JSON reason already says it: do not repeat the sentence.
    const format = /not JSON/.test(reason)
      ? ''
      : ' ptah-ui is a line format, not JSON.';
    return `A ptah-ui block in your last reply was not shown: ${reason}.${format} Fix it or use plain text.`;
  }
  return null;
}

/** Parser reasons quote words of the block in backticks and end with the line number. */
function withoutSource(reason: string): string {
  return reason
    .replace(/`[^]*`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_REASON_LENGTH);
}
