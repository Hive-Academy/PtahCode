import type { TerminalTurnPulse } from '@ptah-extension/chat-state';
import type { TabState } from '@ptah-extension/chat-types';

export function commandCenterSpokenSource(
  pulse: Pick<
    TerminalTurnPulse,
    'tabId' | 'sessionId' | 'finalAssistantMessageId' | 'lastAssistantMessage'
  >,
  tab: Pick<TabState, 'id' | 'claudeSessionId' | 'messages'> | undefined,
): string {
  const recap = pulse.lastAssistantMessage ?? '';
  const id = pulse.finalAssistantMessageId;
  if (!id || tab?.id !== pulse.tabId || tab.claudeSessionId !== pulse.sessionId)
    return recap;
  const root = tab.messages.find(
    (message) => message.id === id && message.role === 'assistant',
  )?.streamingState;
  if (!root) return recap;

  // Only direct text blocks belong to the reply. Tools and agents own their descendants.
  const blocks = root.type === 'message' ? root.children : [root];
  return (
    blocks
      .filter((block) => block.type === 'text' && block.content?.trim())
      .map((block) => block.content)
      .join('\n\n') || recap
  );
}
