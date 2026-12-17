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
    ).toEqual({ text: 'first\n\nlast', truncated: false });
  });

  it('falls back for private output, user messages and missing tabs', () => {
    expect(commandCenterSpokenSource(pulse, tab(privateBlocks))).toEqual({
      text: 'preview',
      truncated: false,
    });
    const other = tab([text('user text')]);
    expect(
      commandCenterSpokenSource(pulse, {
        ...other,
        messages: [{ ...other.messages[0], role: 'user' }],
      }),
    ).toEqual({ text: 'preview', truncated: false });
    expect(
      commandCenterSpokenSource(
        { ...pulse, lastAssistantMessage: null },
        undefined,
      ),
    ).toEqual({ text: '', truncated: false });
  });

  it('flags a recap at the character cap as truncated, even as a fallback', () => {
    const cutRecap = 'x'.repeat(280);
    expect(
      commandCenterSpokenSource(
        { ...pulse, lastAssistantMessage: cutRecap },
        undefined,
      ),
    ).toEqual({ text: cutRecap, truncated: true });
    expect(
      commandCenterSpokenSource(
        { ...pulse, lastAssistantMessage: cutRecap },
        tab(privateBlocks),
      ),
    ).toEqual({ text: cutRecap, truncated: true });
  });

  it('does not flag a short recap, or a resolved full reply, as truncated', () => {
    expect(
      commandCenterSpokenSource(
        { ...pulse, lastAssistantMessage: 'short preview' },
        undefined,
      ),
    ).toEqual({ text: 'short preview', truncated: false });
    expect(
      commandCenterSpokenSource(
        { ...pulse, lastAssistantMessage: 'x'.repeat(280) },
        tab([text('full reply text')]),
      ),
    ).toEqual({ text: 'full reply text', truncated: false });
  });
});
