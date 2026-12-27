import type { StreamingState } from '@ptah-extension/chat-types';

/**
 * A steered Antigravity turn shows one assistant bubble per root, but its
 * pending stats are the total of the whole turn. Only the newest live bubble
 * may show them; every other provider keeps the stats on each live bubble.
 *
 * Reads the message ids: the id of a tree is the id of its start event, which
 * does not name the root.
 */
export function showsPendingStatsOnLastRootOnly(
  state: Pick<StreamingState, 'messageEventIds'> | null | undefined,
): boolean {
  return (
    state?.messageEventIds?.some((id) => id.includes(':steer-root:')) ?? false
  );
}
