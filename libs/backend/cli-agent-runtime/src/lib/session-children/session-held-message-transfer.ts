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
const NOTICE_MAX_PREVIEWS = 10;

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
function previewOfHeld(message: HeldPeerMessage): string {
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

/** One notice for all held messages lost for the same reason. */
export function lostHeldMessagesNotice(
  childSessionId: string,
  messages: readonly HeldPeerMessage[],
  reason: string,
): string {
  const previews = messages
    .slice(0, NOTICE_MAX_PREVIEWS)
    .map((message) => `"${previewOfHeld(message)}"`);
  const more = messages.length - previews.length;
  if (more > 0) previews.push(`and ${more} more`);
  return `${messages.length} held message(s) to child session ${childSessionId} not delivered, because ${reason}: ${previews.join('; ')}. Send again what is still needed.`;
}

/**
 * Replay the messages claimed earlier, then those held since, in FIFO order.
 * Call it only after the successor prompt is accepted.
 *
 * Accepted gap: a send that passed its checks before the handoff, and whose
 * content is still being built, can be queued on the predecessor after this
 * claim. It then runs there, or it is reported as dropped with the record.
 */
export async function transferHeldPeerMessages(
  adapter: IAgentAdapter,
  predecessorId: SessionId,
  successorId: SessionId,
  log: (message: string) => void,
  claimed: readonly HeldPeerMessage[] = [],
  onAllQueued?: () => void,
): Promise<readonly UndeliveredHeldMessage[]> {
  let heldSince: readonly HeldPeerMessage[] = [];
  try {
    heldSince = adapter.claimHeldPeerMessages(predecessorId);
  } catch (error: unknown) {
    // degradation-audit: reported - logged; the earlier claimed messages must still reach the started successor.
    log(
      `held peer messages of ${predecessorId} not claimed for ${successorId}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return replayHeldPeerMessages(
    adapter,
    [...claimed, ...heldSince],
    successorId,
    log,
    onAllQueued,
  );
}

/**
 * Send claimed messages to a session in order. A failed replay does not stop
 * later messages; every failure is returned.
 *
 * Each message takes its FIFO slot before the next is sent, but the replay
 * does not wait for a turn to run. `onAllQueued` runs once every message
 * holds its slot (or failed): from then on a new message queues behind them.
 */
export async function replayHeldPeerMessages(
  adapter: IAgentAdapter,
  held: readonly HeldPeerMessage[],
  targetId: SessionId,
  log: (message: string) => void,
  onAllQueued?: () => void,
): Promise<readonly UndeliveredHeldMessage[]> {
  const undelivered: UndeliveredHeldMessage[] = [];
  const admissions: Promise<void>[] = [];
  for (const [index, message] of held.entries()) {
    const fail = (error: unknown): void => {
      undelivered.push({ index: index + 1, preview: previewOfHeld(message) });
      log(
        `held peer message ${index + 1}/${held.length} to ${targetId} not delivered: ${error instanceof Error ? error.message : String(error)}`,
      );
    };
    let queued!: () => void;
    const slot = new Promise<void>((resolve) => (queued = resolve));
    // degradation-audit: reported - a failed replay is logged and returned to the caller for the parent.
    const sent = Promise.resolve()
      .then(() =>
        adapter.sendMessageToSession(targetId, message.content, {
          origin: message.origin,
          files: message.files ? [...message.files] : undefined,
          images: message.images,
          renderAtDelivery: message.renderAtDelivery,
          onQueued: queued,
        }),
      )
      .catch(fail)
      .finally(queued);
    admissions.push(sent);
    await slot;
  }
  try {
    onAllQueued?.();
  } catch (error: unknown) {
    // degradation-audit: reported - the callback only ends a send refusal; logged.
    log(
      `replay callback failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  await Promise.all(admissions);
  return undelivered.sort((a, b) => a.index - b.index);
}
