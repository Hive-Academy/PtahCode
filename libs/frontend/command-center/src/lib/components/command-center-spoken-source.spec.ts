import {
  createExecutionChatMessage,
  createExecutionNode,
  TabId,
  SessionId,
} from '@ptah-extension/shared';
import { commandCenterSpokenSource } from './command-center-spoken-source';

describe('commandCenterSpokenSource', () => {
  const sessionId = SessionId.create();
  const tabId = TabId.create();
  const pulse = {
    tabId,
    sessionId,
    finalAssistantMessageId: 'reply',
    lastAssistantMessage: 'preview',
  };
  const text = (content: string) =>
    createExecutionNode({ id: content, type: 'text', content });
  const privateBlocks = (['agent', 'tool', 'thinking'] as const).map((type) =>
    createExecutionNode({
      id: type,
      type,
      content: 'private',
      children: [text('nested')],
    }),
  );
  const tab = (children: ReturnType<typeof createExecutionNode>[]) => ({
    id: tabId,
    claudeSessionId: sessionId,
    messages: [
      createExecutionChatMessage({
        id: 'reply',
        role: 'assistant',
        streamingState: createExecutionNode({
          id: 'reply',
          type: 'message',
          children,
        }),
      }),
    ],
  });

  it('joins only root reply blocks in order with blank lines', () => {
    expect(
      commandCenterSpokenSource(
        pulse,
        tab([text('first'), ...privateBlocks, text('  '), text('last')]),
      ),
    ).toBe('first\n\nlast');
  });

  it('falls back for private output, user messages and missing tabs', () => {
    expect(commandCenterSpokenSource(pulse, tab(privateBlocks))).toBe(
      'preview',
    );
    const other = tab([text('user text')]);
    expect(
      commandCenterSpokenSource(pulse, {
        ...other,
        messages: [{ ...other.messages[0], role: 'user' }],
      }),
    ).toBe('preview');
    expect(
      commandCenterSpokenSource(
        { ...pulse, lastAssistantMessage: null },
        undefined,
      ),
    ).toBe('');
  });
});
