import type { TerminalTurnPulse } from '@ptah-extension/chat-state';
import type { TabState } from '@ptah-extension/chat-types';
import { TURN_RECAP_MAX_CHARS } from '@ptah-extension/shared';

/** A reply source resolved for voice: the text to use, and whether it is the stripped recap cut to its character cap rather than the full reply. */
export interface CommandCenterSpokenSource {
  readonly text: string;
  readonly truncated: boolean;
}

export function commandCenterSpokenSource(
  pulse: Pick<
    TerminalTurnPulse,
    'tabId' | 'sessionId' | 'finalAssistantMessageId' | 'lastAssistantMessage'
  >,
  tab: Pick<TabState, 'id' | 'claudeSessionId' | 'messages'> | undefined,
): CommandCenterSpokenSource {
  const recap = pulse.lastAssistantMessage ?? '';
  // The recap is always cut to this cap server-side, so a recap at (or over)
  // the cap may have lost its tail mid-sentence or mid-word.
  const truncated = recap.length >= TURN_RECAP_MAX_CHARS;
  const id = pulse.finalAssistantMessageId;
  if (!id || tab?.id !== pulse.tabId || tab.claudeSessionId !== pulse.sessionId)
    return { text: recap, truncated };
  const root = tab.messages.find(
    (message) => message.id === id && message.role === 'assistant',
  )?.streamingState;
  if (!root) return { text: recap, truncated };

  // Only direct text blocks belong to the reply. Tools and agents own their descendants.
  const blocks = root.type === 'message' ? root.children : [root];
  const full = blocks
    .filter((block) => block.type === 'text' && block.content?.trim())
    .map((block) => block.content)
    .join('\n\n');
  return full ? { text: full, truncated: false } : { text: recap, truncated };
}
