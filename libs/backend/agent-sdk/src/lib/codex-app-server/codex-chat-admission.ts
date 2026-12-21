import type { Logger } from '@ptah-extension/vscode-core';
import { CodexChatAdapterError } from './codex-chat-adapter-error';

/** The turn/start receipt is the boundary between admission and stream delivery. */
export interface CodexChatAdmission {
  readonly queuedFollowUp?: true;
  accepted(): void;
  ended(): void;
  rejected(error: unknown): void;
}

/** Begin a guarded first turn and return its stream only after native admission. */
export async function startUntilAdmitted<T>(
  start: (admission: CodexChatAdmission) => AsyncIterable<T>,
): Promise<AsyncIterable<T>> {
  let accept!: () => void;
  let reject!: (error: unknown) => void;
  const admitted = new Promise<void>((resolve, refuse) => {
    accept = resolve;
    reject = refuse;
  });
  const iterator = start({
    accepted: accept,
    rejected: reject,
    ended: () => reject(new CodexChatAdapterError('cancelled', 'turn')),
  })[Symbol.asyncIterator]();
  const first = iterator.next();
  void first.then((result) => {
    if (result.done) reject(new CodexChatAdapterError('unavailable', 'turn'));
  }, reject);
  await admitted;
  let pending = true;
  return {
    [Symbol.asyncIterator]() {
      return {
        next() {
          if (!pending) return iterator.next();
          pending = false;
          return first;
        },
        return: iterator.return?.bind(iterator),
      };
    },
  };
}

export function publishUntilAdmitted(
  publish: (admission: CodexChatAdmission) => Promise<void>,
  logger: Logger,
): Promise<void> {
  let admitted = false;
  let ended = false;
  let decided = false;
  let resolveAdmission: () => void = () => undefined;
  let rejectAdmission: (error: unknown) => void = () => undefined;
  const admissionResult = new Promise<void>((resolve, reject) => {
    resolveAdmission = resolve;
    rejectAdmission = reject;
  });
  const admission: CodexChatAdmission = {
    accepted: () => {
      if (decided) return;
      decided = true;
      admitted = true;
      resolveAdmission();
    },
    ended: () => {
      if (decided) return;
      decided = true;
      ended = true;
      // The broadcaster must detach before chat:continue checks isStreaming.
    },
    rejected: (error) => {
      if (decided) return;
      decided = true;
      rejectAdmission(error);
    },
  };

  // Observe the entire publisher even after admission. Its finally block owns
  // iterator.return(), and a late publisher rejection must not be unhandled.
  void Promise.resolve()
    .then(() => publish(admission))
    .then(
      () => {
        if (ended) {
          resolveAdmission();
          return;
        }
        if (!decided)
          admission.rejected(
            new CodexChatAdapterError('runtime-failed', 'publish'),
          );
      },
      (error: unknown) => {
        if (ended) {
          rejectAdmission(error);
          return;
        }
        if (!admitted) {
          admission.rejected(error);
          return;
        }
        logger.error(
          '[CodexChatAdapter] Follow-up publisher failed after admission.',
          error instanceof Error ? error : new Error(String(error)),
        );
      },
    );
  return admissionResult;
}
