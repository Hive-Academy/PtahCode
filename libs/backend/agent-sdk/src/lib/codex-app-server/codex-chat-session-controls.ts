import {
  CodexContextStateError,
  type CodexExecutionProfile,
} from '@ptah-extension/codex-runtime';
import {
  resolveCodexModel,
  type IAgentAdapter,
  type SessionId,
  type SessionEndCause,
  type FlatStreamEventUnion,
} from '@ptah-extension/shared';
import type { CodexChatSession as Session } from './codex-chat-turn-stream';
import type {
  CodexChatAdapterPorts,
  CodexChatDriverLease,
} from './codex-chat-adapter';
import { CodexChatAdapterError } from './codex-chat-adapter-error';

export type TrackedSession = Session & {
  lease: CodexChatDriverLease;
  settings: Pick<CodexExecutionProfile, 'model' | 'effort' | 'permissionLevel'>;
  /** Chat tab that opened the session; the Ptah MCP URL routes by it. */
  tabId?: string;
  /** Releases the page-questions hold acquired for this session, if any. */
  releasePageQuestions?: () => void;
  /** Set when the end of this session was announced for a closed tab. */
  endAnnounced?: boolean;
};

export interface OpeningSession {
  cancelled: boolean;
  readonly abortController: AbortController;
  /** Set once published: the open can still wait for the first turn. */
  session?: TrackedSession;
}

interface SessionControlsDependencies {
  readonly sessions: Map<SessionId, TrackedSession>;
  readonly opening: Map<string, OpeningSession>;
  readonly ports: Pick<
    CodexChatAdapterPorts,
    | 'sessions'
    | 'callbacks'
    | 'publish'
    | 'logger'
    | 'persistChildUserLevel'
    | 'notifyLevelChange'
  >;
  session(id: SessionId): TrackedSession;
  unsupported(operation: string): never;
  failure(error: unknown, operation: string): CodexChatAdapterError;
  safe<T>(operation: string, action: () => Promise<T>): Promise<T>;
  close(session: Session): Promise<void>;
  interruptCurrentTurn(id: SessionId): Promise<boolean>;
  compactionStart():
    Parameters<IAgentAdapter['setCompactionStartCallback']>[0] | undefined;
  ended?(session: TrackedSession, cause: SessionEndCause): void;
}

/** Session lifecycle and native controls; the adapter retains the public surface. */
export class CodexChatSessionControls {
  constructor(private readonly deps: SessionControlsDependencies) {}

  notifyCompaction(session: Session, trigger: 'manual' | 'auto'): void {
    const preTokens = session.usage?.lastRequestTotalTokens;
    if (preTokens === undefined) {
      this.deps.ports.logger.debug(
        '[CodexChatAdapter] Compaction start skipped: native last-request usage unavailable.',
      );
      return;
    }
    this.deps.compactionStart()?.({
      sessionId: session.id,
      trigger,
      timestamp: Date.now(),
      preTokens,
      ...(session.tabId ? { tabId: session.tabId } : {}),
    });
  }

  owns(id: SessionId): boolean {
    return this.deps.sessions.has(id) || this.deps.opening.has(id);
  }
  isSessionActive(id: SessionId): boolean {
    if (this.deps.sessions.has(id)) return true;
    const opening = this.deps.opening.get(id);
    // A published open can outlive its session while the first turn waits.
    if (opening?.session)
      return this.deps.sessions.get(opening.session.id) === opening.session;
    return opening?.cancelled === false;
  }
  canSendFollowUp(id: SessionId): boolean {
    const session = this.deps.sessions.get(id);
    return !!session && !session.busy && !session.blocked && !session.closing;
  }
  getSessionToken(id: SessionId): string | null {
    return this.deps.sessions.get(id)?.token ?? null;
  }
  endSession(id: SessionId): void {
    const opening = this.deps.opening.get(id);
    if (opening) {
      opening.cancelled = true;
      opening.abortController.abort();
    }
    const session = this.deps.sessions.get(id);
    if (session)
      void this.deps.close(session).catch((error) => {
        this.deps.failure(error, 'cleanup');
        this.deps.ports
          .callbacks(id, undefined)
          .error('[CodexChatAdapter] runtime-failed: cleanup.');
      });
  }
  /** Explicit teardown for commands that must finish closing before returning. */
  async closeSession(id: SessionId): Promise<void> {
    const opening = this.deps.opening.get(id);
    if (opening) {
      opening.cancelled = true;
      opening.abortController.abort();
    }
    const session = this.deps.sessions.get(id);
    if (session) await this.deps.close(session);
  }
  /** Stream exit keeps the native thread; explicit teardown closes it. */
  async endSessionIfTokenMatches(
    _id: SessionId,
    _token: string,
  ): Promise<boolean> {
    return false;
  }
  close(session: Session): Promise<void> {
    if (session.closing) return session.closing;
    const tracked = session as TrackedSession;
    const releasePageQuestions = tracked.releasePageQuestions;
    tracked.releasePageQuestions = undefined;
    session.busy = false;
    session.blocked = false;
    // Set closing before hooks so re-entrant closes share one teardown.
    session.closing = Promise.resolve().then(() =>
      this.deps.safe('close', async () => {
        try {
          if (session.turnId) session.sink.endTurn(session.id, session.turnId);
          session.abort.abort();
          session.sink.dispose();
          session.context.setUserInputAnswerHandler?.(undefined);
          await session.context.close();
        } finally {
          try {
            await session.scope.dispose();
          } finally {
            tracked.lease.release();
          }
        }
      }),
    );
    if (this.deps.sessions.get(session.id) === session) {
      this.deps.sessions.delete(session.id);
      try {
        this.deps.ports.sessions?.closed(session.id);
      } catch (error) {
        this.deps.failure(error, 'lifecycle cleanup');
      }
    }
    if (releasePageQuestions) {
      try {
        releasePageQuestions();
      } catch (error) {
        this.deps.failure(error, 'page question cleanup');
      }
    }
    return session.closing;
  }
  async interruptCurrentTurn(id: SessionId): Promise<boolean> {
    const session = this.deps.session(id);
    const turnId = session.turnId;
    if (!turnId) {
      session.pendingInterrupt = session.busy;
      session.blocked = session.busy;
      return session.pendingInterrupt;
    }
    session.blocked = true;
    const accepted = await this.deps.safe('interrupt', () =>
      session.context.interrupt(turnId),
    );
    if (accepted) session.blocked = false;
    return accepted;
  }
  async interruptSession(
    ...[id, requested, options]: Parameters<IAgentAdapter['interruptSession']>
  ): Promise<void> {
    // Closing the last view ends the session: nobody is left to drive it, and a
    // session that stays live opens its tab again on a reload. While another
    // view shows it, a closed tab is a plain interrupt.
    const cause =
      requested === 'tab-close' && options?.stillDisplayed
        ? undefined
        : requested;
    const hardStop =
      cause === 'parent-stop' || cause === 'user-stop' || cause === 'tab-close';
    const opening = this.deps.opening.get(id);
    if (opening && !opening.session) {
      opening.cancelled = true;
      opening.abortController.abort();
      return;
    }
    const session = opening?.session ?? this.deps.sessions.get(id);
    if (!session) return;
    // A published open can name a session that already ended.
    if (this.deps.sessions.get(session.id) !== session) return session.closing;
    if (!session.busy) {
      session.context.cancelPendingUserInput?.();
      if (hardStop) await this.closeFor(session, cause);
      return;
    }
    if (session.stopRequested) {
      // An earlier soft stop keeps the session; a closed tab must not.
      if (cause === 'tab-close') await this.closeFor(session, cause);
      return;
    }
    session.stopRequested = true;
    try {
      const accepted = await this.deps.interruptCurrentTurn(session.id);
      if (!accepted) {
        if (!session.busy) {
          // The turn ended on its own first: treat it as the idle case.
          if (hardStop) await this.closeFor(session, cause);
          return;
        }
        this.deps.ports.logger.warn(
          '[CodexChatAdapter] turn interrupt was refused; closing context.',
          { sessionId: id },
        );
        await this.closeFor(session, cause);
        return;
      }
      if (session.turnId) session.sink.endTurn(session.id, session.turnId);
      if (hardStop) await this.closeFor(session, cause);
    } catch (error) {
      await this.closeFor(session, cause);
      throw error;
    }
  }
  /**
   * Close for an interrupt of a session that was held when the request began.
   * Only a closed tab is announced as a session end, once per session.
   */
  private async closeFor(
    session: TrackedSession,
    cause?: SessionEndCause,
  ): Promise<void> {
    // The turn can have closed the session during the interrupt, and the same
    // thread can have resumed since: an end event would then end that session.
    const current = this.deps.sessions.get(session.id);
    const opening = this.deps.opening.get(session.id);
    const resumed = current
      ? current !== session
      : !!opening && opening.session !== session;
    const closing = this.deps.close(session);
    // Not after the wait: the same thread can resume while the context closes,
    // and a late event would end the new session.
    if (cause === 'tab-close' && !resumed && !session.endAnnounced) {
      session.endAnnounced = true;
      this.deps.ended?.(session, cause);
    }
    await closing;
  }
  async executeSlashCommand(
    ...[id, command]: Parameters<IAgentAdapter['executeSlashCommand']>
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    if (command !== '/compact') this.deps.unsupported('slashCommand');
    const session = this.deps.session(id);
    if (session.busy) throw new CodexChatAdapterError('busy', 'compact');
    session.compacting ??= this.compact(session).finally(() => {
      session.compacting = undefined;
    });
    await session.compacting;
    return (async function* () {
      /* Compact has no assistant turn result. */
    })();
  }

  private async compact(session: Session): Promise<void> {
    this.notifyCompaction(session, 'manual');
    try {
      await this.deps.safe('compact', () => session.context.compact());
    } catch (error) {
      await this.deps.ports
        .callbacks(session.id, undefined)
        .error('Codex context compaction failed.');
      throw error;
    }
    await this.deps.ports.publish(
      session.id,
      (async function* (): AsyncGenerator<FlatStreamEventUnion> {
        const messageId = `codex-compaction:${session.id}:${Date.now()}`;
        yield {
          id: messageId,
          messageId,
          sessionId: session.id,
          timestamp: Date.now(),
          eventType: 'compaction_complete',
          trigger: 'manual',
        };
      })(),
    );
  }

  async setSessionPermissionLevel(
    ...[id, level, source = 'user']: Parameters<
      IAgentAdapter['setSessionPermissionLevel']
    >
  ): Promise<void> {
    if (
      level === 'default' ||
      level === 'acceptEdits' ||
      level === 'bypassPermissions'
    )
      this.deps.unsupported('permissionAlias');
    const permissionLevel = level;
    const session = this.deps.session(id);
    await this.deps.safe('permission', async () => {
      try {
        await session.context.updateNextTurn({ permissionLevel });
      } catch (error) {
        if (error instanceof CodexContextStateError && error.state === 'closed')
          throw new CodexChatAdapterError('unavailable', 'permission', {
            cause: error,
          });
        throw error;
      }
    });
    session.settings = { ...session.settings, permissionLevel };
    this.deps.ports.notifyLevelChange?.(session.id, permissionLevel, source);
    if (source !== 'user') return;
    try {
      await this.deps.ports.persistChildUserLevel?.(
        session.id,
        permissionLevel,
      );
    } catch (error) {
      // degradation-audit: reported - the live level applies; only its persistence failed.
      this.deps.ports.logger.warn(
        '[CodexChatAdapter] Could not persist the child permission level.',
        error instanceof Error ? error : new Error(String(error)),
      );
    }
  }
  async setSessionModel(
    ...[id, requestedModel]: Parameters<IAgentAdapter['setSessionModel']>
  ): Promise<void> {
    const session = this.deps.session(id);
    const model = resolveCodexModel(requestedModel);
    await this.deps.safe('model', () =>
      session.context.updateNextTurn({ model }),
    );
    session.settings = { ...session.settings, model };
  }
  async setSessionEffort(
    ...[id, effort]: Parameters<IAgentAdapter['setSessionEffort']>
  ): Promise<void> {
    const session = this.deps.session(id);
    await this.deps.safe('effort', () =>
      session.context.updateNextTurn({ effort }),
    );
    session.settings = { ...session.settings, effort };
  }
}
