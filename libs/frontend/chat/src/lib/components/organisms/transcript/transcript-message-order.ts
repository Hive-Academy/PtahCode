import { findMessageStartEvent } from '@ptah-extension/chat-execution-tree';
import type { StreamingState } from '@ptah-extension/chat-types';
import type { ExecutionChatMessage } from '@ptah-extension/shared';
import { transcriptOrderKey } from './transcript-change-set-anchors';

/** Merge the live and settled lists, using the provider's order for consumed prompts. */
export function mergeTranscriptMessages(
  finalized: readonly ExecutionChatMessage[],
  streaming: readonly ExecutionChatMessage[],
  state: StreamingState | null | undefined,
): readonly ExecutionChatMessage[] {
  if (streaming.length === 0) return finalized;

  const merged: ExecutionChatMessage[] = [];
  let finalizedIndex = 0;
  let streamingIndex = 0;
  while (
    finalizedIndex < finalized.length &&
    streamingIndex < streaming.length
  ) {
    if (
      transcriptOrderKey(finalized[finalizedIndex]) <=
      transcriptOrderKey(streaming[streamingIndex])
    ) {
      merged.push(finalized[finalizedIndex++]);
    } else {
      merged.push(streaming[streamingIndex++]);
    }
  }
  while (finalizedIndex < finalized.length)
    merged.push(finalized[finalizedIndex++]);
  while (streamingIndex < streaming.length)
    merged.push(streaming[streamingIndex++]);

  if (!state || !Array.isArray(state.messageEventIds)) return merged;
  const starts = state.messageEventIds.map((id) =>
    findMessageStartEvent(state, id),
  );
  if (!starts.some((start) => start?.promptBoundary)) return merged;

  // The queue receipt and stream are delivered independently. Use the stream
  // positions for these bubbles even when their timestamps tie or arrive late.
  const prompts = new Map(
    finalized
      .filter((message) => message.role === 'user')
      .map((message) => [message.id, message]),
  );
  const assistants = new Map(streaming.map((message) => [message.id, message]));
  const ordered: ExecutionChatMessage[] = [];
  for (const start of starts) {
    if (!start || start.parentToolUseId) continue;
    const message = start.promptBoundary
      ? prompts.get(start.messageId)
      : assistants.get(start.id);
    if (message) ordered.push(message);
  }
  const reordered = new Set(ordered);
  let index = 0;
  return merged.map((message) =>
    reordered.has(message) ? ordered[index++] : message,
  );
}
