import {
  CARRY_OVER_VISIBLE_TURNS_LIMITS,
  stripSpokenBlock,
} from '@ptah-extension/shared';
import type {
  ChatCarryOverParams,
  ExecutionChatMessage,
  ExecutionNode,
} from '@ptah-extension/shared';

export type CarryOverVisibleTurns = NonNullable<
  ChatCarryOverParams['visibleTurns']
>;

/** Blocks the host or the renderer adds to a prompt; the transcript hides them. */
const INJECTED_BLOCK = /<system-reminder>[\s\S]*?(?:<\/system-reminder>|$)/g;

/**
 * The prose the tab shows, oldest first, for a chat the host cannot read.
 * User text and the main agent's text only: no thinking, tool input, tool
 * output, subagent text or injected block. Drops the oldest turns first.
 * `isDelivered` is the delivery tracking: a prompt it does not know as
 * delivered is left out, unless an answer follows it (a lost acknowledgement).
 */
export function visibleTurnsOf(
  messages: readonly ExecutionChatMessage[] | undefined,
  isDelivered: (messageId: string) => boolean,
): CarryOverVisibleTurns {
  const { maxTurns, maxCharsPerTurn, maxTotalChars } =
    CARRY_OVER_VISIBLE_TURNS_LIMITS;
  const turns: { role: 'user' | 'assistant'; text: string }[] = [];
  let total = 0;
  let answered = false;
  for (let i = (messages?.length ?? 0) - 1; i >= 0; i--) {
    if (turns.length === maxTurns) break;
    const message = messages?.[i];
    if (!message || message.role === 'system' || isLocalNotice(message)) {
      continue;
    }
    const refused =
      message.role === 'user' && !answered && !isDelivered(message.id);
    answered = message.role === 'assistant';
    if (refused) continue;
    const text = proseOf(message).slice(0, maxCharsPerTurn);
    if (!text) continue;
    if (total + text.length > maxTotalChars) break;
    total += text.length;
    turns.push({ role: message.role, text });
  }
  return turns.reverse();
}

/** Text the renderer wrote itself, such as a send failure: no provider said it. */
function isLocalNotice(message: ExecutionChatMessage): boolean {
  return (
    message.role === 'assistant' &&
    !message.streamingState &&
    !message.sessionId
  );
}

function proseOf(message: ExecutionChatMessage): string {
  const raw = message.rawContent ?? '';
  if (message.role === 'user') return raw.replace(INJECTED_BLOCK, '').trim();
  const parts: string[] = [];
  if (message.streamingState) collectText(message.streamingState, parts);
  else parts.push(raw);
  return stripSpokenBlock(parts.join('\n\n'))
    .replace(INJECTED_BLOCK, '')
    .trim();
}

/** Text of the main thread: agent, tool, thinking and system nodes are not entered. */
function collectText(node: ExecutionNode, parts: string[]): void {
  if (node.type !== 'message' && node.type !== 'text') return;
  if (node.content) parts.push(node.content);
  for (const child of node.children ?? []) collectText(child, parts);
}
