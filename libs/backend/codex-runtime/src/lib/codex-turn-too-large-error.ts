/**
 * A turn whose input or complete request exceeds its size limit. Raised before any
 * write, so the shared process stays up and the message can be shown as is.
 */
export class CodexTurnTooLargeError extends Error {
  constructor(
    readonly reason: 'images' | 'text' | 'frame',
    readonly limitBytes: number,
  ) {
    const megabytes = Math.floor(limitBytes / (1024 * 1024));
    super(
      reason === 'images'
        ? `The attached images are too large to send in one turn (about ${megabytes} MB in total). Send fewer or smaller images.`
        : reason === 'frame'
          ? `The complete turn is too large to send (about ${megabytes} MB maximum). Shorten the message, reduce attachments or simplify the output schema.`
          : `The message is too large to send in one turn (about ${megabytes} MB). Send a shorter message.`,
    );
    this.name = 'CodexTurnTooLargeError';
  }
}
