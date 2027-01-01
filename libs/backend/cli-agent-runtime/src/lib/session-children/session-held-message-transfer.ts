import {
  parseLaneEnvelope,
  type HeldPeerMessage,
  type IAgentAdapter,
  type SessionId,
} from '@ptah-extension/shared';
import { noticesOfBatchHook } from '../cli-agents/parent-delivery/parent-notice-gate';

/** One held message that could not be replayed to the successor. */
export interface UndeliveredHeldMessage {
  /** 1-based queue position of the message among the held messages. */
  readonly index: number;
  /** Short whitespace-collapsed preview, with the file and image counts. */
  readonly preview: string;
}

const PREVIEW_MAX_CHARS = 80;

function previewOf(
  content: string,
  fileCount: number,
  imageCount: number,
): string {
  const collapsed = content.replace(/\s+/g, ' ').trim();
  const text =
    collapsed.length > PREVIEW_MAX_CHARS
      ? `${collapsed.slice(0, PREVIEW_MAX_CHARS)}...`
      : collapsed;
  const extras: string[] = [];
  if (fileCount > 0) extras.push(`${fileCount} file(s)`);
  if (imageCount > 0) extras.push(`${imageCount} image(s)`);
  return extras.length > 0 ? `${text} [${extras.join(', ')}]` : text;
}

/** A joined batch is queued with the text of its first notice; name them all. */
export function previewOfHeld(message: HeldPeerMessage): string {
  const notices = message.renderAtDelivery
    ? noticesOfBatchHook(message.renderAtDelivery)
    : undefined;
  if (notices && notices.length > 1) {
    const parts = notices.map(
      ({ label, text }) =>
        `${label}: ${previewOf(parseLaneEnvelope(text)?.body ?? text, 0, 0)}`,
    );
    return `${notices.length} notices: ${parts.join('; ')}`;
  }
  return previewOf(
    message.content,
    message.files?.length ?? 0,
    message.images?.length ?? 0,
  );
}

/**
 * Replay the messages claimed earlier, then those held since, in FIFO order.
 * Call it only after the successor prompt is accepted.
 */
export async function transferHeldPeerMessages(
  adapter: IAgentAdapter,
  predecessorId: SessionId,
  successorId: SessionId,
  log: (message: string) => void,
  claimed: readonly HeldPeerMessage[] = [],
): Promise<readonly UndeliveredHeldMessage[]> {
  return replayHeldPeerMessages(
    adapter,
    [...claimed, ...adapter.claimHeldPeerMessages(predecessorId)],
    successorId,
    log,
  );
}

/**
 * Send claimed messages to a session in order. A failed replay does not stop
 * later messages; every failure is returned.
 */
export async function replayHeldPeerMessages(
  adapter: IAgentAdapter,
  held: readonly HeldPeerMessage[],
  targetId: SessionId,
  log: (message: string) => void,
): Promise<readonly UndeliveredHeldMessage[]> {
  const undelivered: UndeliveredHeldMessage[] = [];
  for (const [index, message] of held.entries()) {
    try {
      await adapter.sendMessageToSession(targetId, message.content, {
        origin: message.origin,
        files: message.files ? [...message.files] : undefined,
        images: message.images,
        renderAtDelivery: message.renderAtDelivery,
      });
      // degradation-audit: reported - a failed replay is logged and returned to the caller for the parent.
    } catch (error: unknown) {
      undelivered.push({ index: index + 1, preview: previewOfHeld(message) });
      log(
        `held peer message ${index + 1}/${held.length} to ${targetId} not delivered: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  return undelivered;
}
