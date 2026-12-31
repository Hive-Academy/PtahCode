import type { ChatIPC, ChatReply } from '@ptah-extension/shared';

/**
 * Answers `machines:chat` while no profile 2 chat connection is bound to the
 * machines service: every valid call is refused and nothing reaches a worker.
 */
export function unavailableChat({ call }: ChatIPC): ChatReply {
  return {
    method: call.method,
    response: {
      ok: false,
      error: { code: 'UNSUPPORTED', reason: 'Remote chat is unavailable.' },
    },
  };
}
