/**
 * A turn whose input does not fit in one outbound frame. Raised before any
 * write, so the shared process stays up and the message can be shown as is.
 */
export class CodexTurnTooLargeError extends Error {
  constructor(
    readonly reason: 'images' | 'text',
    readonly limitBytes: number,
  ) {
    const megabytes = Math.floor(limitBytes / (1024 * 1024));
    super(
      reason === 'images'
        ? `The attached images are too large to send in one turn (about ${megabytes} MB in total). Remove an image and send again.`
        : `The message is too large to send in one turn (about ${megabytes} MB). Shorten it and send again.`,
    );
    this.name = 'CodexTurnTooLargeError';
  }
}
