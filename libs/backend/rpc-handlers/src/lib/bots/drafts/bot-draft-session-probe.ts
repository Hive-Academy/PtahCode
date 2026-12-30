import type { IMemoryOwnerResolver } from '@ptah-extension/memory-contracts';
import type { BotSessionProbe } from '@ptah-extension/vscode-lm-tools';
import type { BotSessionOwnershipGuard } from '../bot-session-ownership.guard';

const MAX_ANCESTOR_DEPTH = 8;

export interface BotDraftSessionProbeDeps {
  readonly resolveOwnershipGuard: () => Pick<
    BotSessionOwnershipGuard,
    'assertNotBotOwned'
  > | null;
  readonly resolveMemoryOwnerResolver: () => Pick<
    IMemoryOwnerResolver,
    'resolveForSession'
  > | null;
  readonly getParentSessionId: (
    sessionId: string,
  ) => string | null | undefined | Promise<string | null | undefined>;
}

function isBotSessionOwnedError(error: unknown): boolean {
  if (error === null || typeof error !== 'object') return false;
  const candidate = error as { errorCode?: unknown; code?: unknown };
  return (
    candidate.errorCode === 'BOT_SESSION_OWNED' ||
    candidate.code === 'BOT_SESSION_OWNED'
  );
}

/**
 * Fail-closed probe that checks whether `sessionId` or any ancestor (up to depth 8)
 * is owned by a bot conversation.
 */
export class BotDraftSessionProbe implements BotSessionProbe {
  constructor(private readonly deps: BotDraftSessionProbeDeps) {}

  async isBotOrBotChild(sessionId: string): Promise<boolean> {
    const trimmed = sessionId.trim();
    if (trimmed.length === 0) return true;

    const ownershipGuard = this.deps.resolveOwnershipGuard();
    const memoryOwnerResolver = this.deps.resolveMemoryOwnerResolver();
    if (!ownershipGuard || !memoryOwnerResolver) {
      throw new Error('Bot session probe dependencies are unavailable.');
    }

    const visited = new Set<string>([trimmed]);
    let current = trimmed;

    for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
      try {
        await ownershipGuard.assertNotBotOwned({ sessionId: current });
      } catch (error: unknown) {
        if (isBotSessionOwnedError(error)) {
          return true;
        }
        throw error;
      }

      const resolution = memoryOwnerResolver.resolveForSession(current, null);
      if (resolution.kind === 'bot') {
        return true;
      }

      const rawParent = await this.deps.getParentSessionId(current);
      const parent =
        typeof rawParent === 'string' && rawParent.trim().length > 0
          ? rawParent.trim()
          : null;
      if (parent === null) {
        return false;
      }
      if (visited.has(parent)) {
        return true;
      }
      visited.add(parent);
      current = parent;
    }

    return true;
  }
}
