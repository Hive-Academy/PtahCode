import {
  CARRY_OVER_VISIBLE_TURNS_LIMITS,
  createExecutionChatMessage,
  createExecutionNode,
  type ExecutionChatMessage,
} from '@ptah-extension/shared';
import { visibleTurnsOf as turnsOf } from './carry-over-visible-turns';

const { maxTurns, maxCharsPerTurn, maxTotalChars } =
  CARRY_OVER_VISIBLE_TURNS_LIMITS;

const visibleTurnsOf = (
  messages: readonly ExecutionChatMessage[] | undefined,
  undelivered: readonly string[] = [],
) => turnsOf(messages, (id) => !undelivered.includes(id));

function assistant(id: string, content: string): ExecutionChatMessage {
  return createExecutionChatMessage({
    id,
    role: 'assistant',
    streamingState: createExecutionNode({
      id: `${id}-m`,
      type: 'text',
      content,
    }),
  });
}

function user(id: string, rawContent: string): ExecutionChatMessage {
  return createExecutionChatMessage({ id, role: 'user', rawContent });
}

describe('visibleTurnsOf', () => {
  it('returns user and main-agent prose, oldest first', () => {
    const answer = createExecutionChatMessage({
      id: 'a1',
      role: 'assistant',
      streamingState: createExecutionNode({
        id: 'm1',
        type: 'message',
        children: [
          createExecutionNode({
            id: 't0',
            type: 'thinking',
            content: 'secret thought',
          }),
          createExecutionNode({
            id: 't1',
            type: 'text',
            content: 'First part.',
          }),
          createExecutionNode({
            id: 't2',
            type: 'tool',
            content: 'tool output',
            children: [
              createExecutionNode({
                id: 't3',
                type: 'text',
                content: 'nested',
              }),
            ],
          }),
          createExecutionNode({
            id: 't4',
            type: 'agent',
            children: [
              createExecutionNode({
                id: 't5',
                type: 'text',
                content: 'subagent',
              }),
            ],
          }),
          createExecutionNode({
            id: 't6',
            type: 'text',
            content: 'Second part.',
          }),
        ],
      }),
    });
    expect(visibleTurnsOf([user('u1', 'Question'), answer])).toEqual([
      { role: 'user', text: 'Question' },
      { role: 'assistant', text: 'First part.\n\nSecond part.' },
    ]);
  });

  it('drops injected blocks, system messages and empty turns', () => {
    expect(
      visibleTurnsOf([
        createExecutionChatMessage({
          id: 's1',
          role: 'system',
          rawContent: 'system text',
        }),
        user('u1', '<system-reminder>hidden</system-reminder>\nVisible'),
        user('u2', '<system-reminder>only hidden</system-reminder>'),
        user('u3', 'Open <system-reminder>never closed'),
      ]),
    ).toEqual([
      { role: 'user', text: 'Visible' },
      { role: 'user', text: 'Open' },
    ]);
  });

  it('leaves out a refused prompt and the renderer notice about it', () => {
    expect(
      visibleTurnsOf(
        [
          user('u1', 'First'),
          assistant('a1', 'Answer'),
          user('u2', 'Refused'),
          createExecutionChatMessage({
            id: 'n1',
            role: 'assistant',
            rawContent: 'Message delivery failed. Please retry.',
          }),
        ],
        ['u2'],
      ),
    ).toEqual([
      { role: 'user', text: 'First' },
      { role: 'assistant', text: 'Answer' },
    ]);
  });

  it('keeps a prompt that was answered though its acknowledgement was lost', () => {
    expect(
      visibleTurnsOf([user('u1', 'Asked'), assistant('a1', 'Answer')], ['u1']),
    ).toEqual([
      { role: 'user', text: 'Asked' },
      { role: 'assistant', text: 'Answer' },
    ]);
  });

  it('returns nothing for a tab without messages', () => {
    expect(visibleTurnsOf(undefined)).toEqual([]);
  });

  it('keeps the newest turns within the turn bound', () => {
    const many = Array.from({ length: maxTurns + 5 }, (_, i) =>
      user(`u${i}`, `m${i}`),
    );
    const turns = visibleTurnsOf(many);
    expect(turns).toHaveLength(maxTurns);
    expect(turns[0].text).toBe('m5');
    expect(turns[turns.length - 1].text).toBe(`m${maxTurns + 4}`);
  });

  it('cuts a long turn and stays within the total bound', () => {
    const long = 'x'.repeat(maxCharsPerTurn + 10);
    const turns = visibleTurnsOf(
      Array.from({ length: 12 }, (_, i) => user(`u${i}`, long)),
    );
    expect(turns[0].text).toHaveLength(maxCharsPerTurn);
    const total = turns.reduce((sum, turn) => sum + turn.text.length, 0);
    expect(total).toBeLessThanOrEqual(maxTotalChars);
    expect(turns).toHaveLength(10);
  });
});
