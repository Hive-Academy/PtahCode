import { randomUUID } from 'node:crypto';
import {
  providerSessionNotice,
  recordProviderUsage,
  type ProviderSessionTurnDependencies,
} from './provider-session-turn-stream';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import type {
  ProviderSession,
  ProviderSessionPermission,
} from '@ptah-extension/provider-session-contracts';
import type {
  FlatStreamEventUnion,
  IAgentAdapter,
  SessionEndCause,
  SessionId,
} from '@ptah-extension/shared';
import { ProviderSessionChatAdapterError } from './provider-session-chat-adapter-error';
import type {
  ProviderSessionChatPorts,
  ProviderSessionReleaseReason,
} from './provider-session-chat-ports';
import { providerSessionRuntimeErrorCode } from './provider-session-error-mapping';
import type { ProviderSessionChatSession as Session } from './provider-session-turn-stream';

/** An open in progress, keyed by its tab id (and its session id on resume). */
export interface ProviderSessionOpening {
  cancelled: boolean;
  readonly abort: AbortController;
  /** Published session during admission handover so Stop/close reach it. */
  session?: Session;
}

interface SessionControlsDependencies {
  readonly sessions: Map<SessionId, Session>;
  readonly opening: Map<string, ProviderSessionOpening>;
  readonly ports: Pick<
    ProviderSessionChatPorts,
    | 'release'
    | 'readSavedPermissionLevel'
    | 'setChildUserLevel'
    | 'notifyLevelChange'
    | 'publishNotice'
  >;
  readonly logger: Logger;
  acquire(session: Session): Promise<ProviderSession>;
  turnDependencies(): ProviderSessionTurnDependencies;
  onIdle(session: Session): void;
  /** Told when a closed tab ends a session this adapter still held. */
  ended?(session: Session, cause: SessionEndCause): void;
  onStop?(session: Session): void;
  session(id: SessionId): Session;
  /** The cached process while the pool still holds it (else forgotten). */
  current(session: Session): ProviderSession | undefined;
  failure(error: unknown, operation: string): ProviderSessionChatAdapterError;
  /**
   * Fail the held turns after the provider refused a permission level. True
   * when the user was told that a queued message was not sent.
   */
  onPermissionRefused?(session: Session, error: unknown): boolean;
  /** Fail the follow-ups and peer turns still queued for a closing session. */
  rejectQueued(session: Session): void;
}

/** From the lowest level to the highest. */
const PERMISSION_ORDER: readonly ProviderSessionPermission[] = [
  'plan',
  'ask',
  'auto-edit',
  'yolo',
];
const PERMISSION_LEVELS: ReadonlySet<string> = new Set(PERMISSION_ORDER);

const PERMISSION_REFUSED_NOTICE =
  'The new permission level was not applied, so this message was not sent. ' +
  'The chat can still use its previous level. Set the level again, or send the message again to continue.';

/** An unknown current level counts as the highest one. */
function isLower(
  next: ProviderSessionPermission,
  current: ProviderSessionPermission = 'yolo',
): boolean {
  return PERMISSION_ORDER.indexOf(next) < PERMISSION_ORDER.indexOf(current);
}

interface RequestedPermission {
  readonly level: ProviderSessionPermission;
  /** This change, or one still pending before it, lowers the level. */
  readonly lowers: boolean;
}

interface UnsavedUserLevel {
  readonly level: ProviderSessionPermission;
  refused: boolean;
}

function isProviderSessionPermission(
  level: string,
): level is ProviderSessionPermission {
  return PERMISSION_LEVELS.has(level);
}

/**
 * Session lifecycle and live controls of the provider-session chat. A user
 * Stop interrupts the turn and keeps the process (the host pool owns idle
 * close); only an explicit end or a closed tab releases the session to the pool.
 */
export class ProviderSessionSessionControls {
  private readonly permissionChanges = new WeakMap<Session, Promise<void>>();
  /** The last permission level the user requested, until it is answered. */
  private readonly requestedPermissions = new WeakMap<
    Session,
    RequestedPermission
  >();
  /** The last level the user chose, until it is stored or refused. */
  private readonly unsavedUserLevels = new WeakMap<Session, UnsavedUserLevel>();
  /** The last permission change, if the process refused it. */
  private readonly refusedPermissions = new WeakMap<
    Session,
    { readonly error: unknown; readonly lowers: boolean }
  >();
  /** The turn that ran when the process refused a lower level. */
  private readonly oldPermissionTurns = new WeakMap<Session, string>();
  /** What the last process said about its model, for a chat without one. */
  private readonly effortSupport = new WeakMap<
    Session,
    { model: string | undefined; supported: boolean }
  >();

  constructor(private readonly deps: SessionControlsDependencies) {}

  owns(id: SessionId): boolean {
    const opening = this.deps.opening.get(id);
    if (opening?.session) return this.deps.sessions.has(opening.session.id);
    return this.deps.sessions.has(id) || Boolean(opening);
  }
  isSessionActive(id: SessionId): boolean {
    const opening = this.deps.opening.get(id);
    if (opening?.session) return this.deps.sessions.has(opening.session.id);
    return this.deps.sessions.has(id) || opening?.cancelled === false;
  }
  canSendFollowUp(id: SessionId): boolean {
    const session = this.deps.sessions.get(id);
    return !!session && !session.busy && !session.closing;
  }
  getSessionToken(id: SessionId): string | null {
    return this.deps.sessions.get(id)?.token ?? null;
  }

  endSession(id: SessionId): void {
    // An open in flight releases what it got itself once cancelled.
    const opening = this.deps.opening.get(id);
    if (opening && !opening.session) {
      this.cancelOpening(id);
      if (!this.deps.sessions.has(id)) return;
    }
    const session = opening?.session ?? this.deps.sessions.get(id);
    const closing = session
      ? this.close(session, 'tab-closed')
      : this.releaseUnowned(id);
    void closing.catch((error: unknown) => {
      this.deps.failure(error, 'cleanup');
    });
  }
  /** Explicit teardown for commands that must finish closing before returning. */
  async closeSession(id: SessionId): Promise<void> {
    const opening = this.deps.opening.get(id);
    if (opening && !opening.session) this.cancelOpening(id);
    const session = opening?.session ?? this.deps.sessions.get(id);
    if (session) await this.close(session, 'tab-closed');
  }
  /** Each turn is its own stream; the session outlives it. */
  async endSessionIfTokenMatches(): Promise<boolean> {
    return false;
  }

  /**
   * A session this adapter holds no record for, but the host may still hold a
   * process for: one only a history read opened (`load`). Its tab closing
   * gives that process back now instead of after the pool's idle close; the
   * host release is a no-op when nothing is live.
   */
  private releaseUnowned(id: SessionId): Promise<void> {
    return this.deps.ports.release(id, 'tab-closed').catch((error: unknown) => {
      throw this.deps.failure(error, 'release');
    });
  }

  /** Remove the record and give the session back to the pool, once. */
  close(session: Session, reason: ProviderSessionReleaseReason): Promise<void> {
    if (session.closing) return session.closing;
    // Withdraw open cards while the session is still owned: the router's
    // cancel fan-out picks the provider-session presentation by `owns()`.
    session.approvals.dispose();
    if (this.deps.sessions.get(session.id) === session)
      this.deps.sessions.delete(session.id);
    const releaseLimit = session.releaseChildLimit;
    session.releaseChildLimit = undefined;
    releaseLimit?.();
    session.abort.abort();
    this.deps.rejectQueued(session);
    session.live = undefined;
    session.closing = this.deps.ports
      .release(session.id, reason)
      .catch((error: unknown) => {
        throw this.deps.failure(error, 'release');
      });
    return session.closing;
  }

  async interruptCurrentTurn(id: SessionId): Promise<boolean> {
    const session = this.deps.session(id);
    const turnId = session.turnId;
    if (!turnId) {
      // Opening or re-acquiring: interrupt as soon as the receipt arrives.
      session.pendingInterrupt = session.busy;
      return session.pendingInterrupt;
    }
    const live = session.live;
    if (!live) return false;
    try {
      return await live.interrupt(turnId);
    } catch (error) {
      throw this.deps.failure(error, 'interrupt');
    }
  }

  async interruptSession(
    ...[id, requested, options]: Parameters<IAgentAdapter['interruptSession']>
  ): Promise<void> {
    const opening = this.deps.opening.get(id);
    if (opening && !opening.session) {
      opening.cancelled = true;
      opening.abort.abort();
      return;
    }
    const session = opening?.session ?? this.deps.sessions.get(id);
    if (!session) {
      if (requested === 'tab-close') await this.releaseUnowned(id);
      return;
    }
    // While another view shows the session, a closed tab is a plain interrupt.
    const cause =
      requested === 'tab-close' && options?.stillDisplayed
        ? undefined
        : requested;
    if (session.busy && !session.stopRequested) {
      session.stopRequested = true;
      this.deps.onStop?.(session);
      const turnId = session.turnId;
      let accepted: boolean;
      try {
        accepted = await this.interruptCurrentTurn(session.id);
      } catch (error) {
        // A refused interrupt leaves a turn nobody can stop: drop the process.
        await this.closeFor(session, 'broken', cause);
        throw error;
      }
      // A refusal counts only while that turn still runs: a Stop that races
      // the turn's end is answered `false` with nothing left to stop.
      if (!accepted && this.stillRunning(session, turnId)) {
        this.deps.logger.warn(
          '[ProviderSessionChatAdapter] turn interrupt was refused; releasing the session.',
          { sessionId: session.id },
        );
        await this.closeFor(session, 'broken', cause);
        return;
      }
    }
    if (cause === 'parent-stop' || cause === 'tab-close')
      await this.closeFor(session, 'session-ended', cause);
  }

  /** Close for an interrupt; a closed tab is always released as one. */
  private async closeFor(
    session: Session,
    reason: ProviderSessionReleaseReason,
    cause?: SessionEndCause,
  ): Promise<void> {
    if (cause !== 'tab-close') return this.close(session, reason);
    const held = this.deps.sessions.get(session.id) === session;
    const closing = this.close(session, 'tab-closed');
    // Before the wait: the session can resume while the host releases it.
    if (held) this.deps.ended?.(session, cause);
    await closing;
  }

  async executeSlashCommand(
    ...[id, command]: Parameters<IAgentAdapter['executeSlashCommand']>
  ): Promise<AsyncIterable<FlatStreamEventUnion>> {
    const session = this.deps.session(id);
    if (command.trim() === '/compact') {
      if (session.prepared.seed.profile !== 'pi')
        throw new ProviderSessionChatAdapterError(
          'unsupported-option',
          'compact',
          { option: '/compact' },
        );
      if (session.busy)
        throw new ProviderSessionChatAdapterError('busy', 'compact');
      session.busy = true;
      let started = false;
      try {
        const live = await this.deps.acquire(session);
        if (!live.compact)
          throw new ProviderSessionChatAdapterError(
            'unsupported-option',
            'compact',
            { option: '/compact' },
          );
        const messageId = randomUUID();
        const base = { messageId, sessionId: id, trigger: 'manual' as const };
        const preTokens = session.lastRequestTokens;
        // A compaction_complete resets the transcript. Use a closed notice for
        // progress until the renderer has a non-destructive failure boundary.
        await this.deps.ports.publishNotice(
          id,
          providerSessionNotice(id, 'compact', 'Compacting conversation.'),
        );
        started = true;
        const startTime = Date.now();
        await live.compact({
          admitted: (turnId) => {
            session.turnId = turnId;
            if (session.pendingInterrupt) {
              session.pendingInterrupt = false;
              void live
                .interrupt(turnId)
                .catch(() => {
                  this.deps.logger.warn('PROVIDER_COMPACT_INTERRUPT_FAILED');
                  return this.close(session, 'broken');
                })
                .catch(() => {
                  this.deps.logger.warn('PROVIDER_COMPACT_RELEASE_FAILED');
                });
            }
          },
          usage: (turnId, usage) =>
            recordProviderUsage(
              session,
              live,
              turnId,
              usage,
              startTime,
              this.deps.turnDependencies(),
            ),
        });
        session.lastRequestTokens = undefined;
        started = false;
        await this.deps.ports.publishNotice(id, [
          {
            ...base,
            id: messageId + ':end',
            timestamp: Date.now(),
            eventType: 'compaction_complete',
            preTokens,
          },
        ]);
      } catch (error) {
        if (started)
          await this.deps.ports.publishNotice(
            id,
            providerSessionNotice(
              id,
              'compact',
              session.stopRequested
                ? 'Compaction stopped.'
                : 'Compaction failed.',
            ),
          );
        throw this.deps.failure(error, 'compact');
      } finally {
        session.turnId = undefined;
        session.pendingInterrupt = false;
        session.stopRequested = false;
        session.busy = false;
        this.deps.onIdle(session);
      }
      return (async function* () {
        /* Compaction emits standalone events. */
      })();
    }
    throw new ProviderSessionChatAdapterError(
      'unsupported-option',
      'slashCommand',
      {
        option: command.split(/\s+/, 1)[0] || 'slash command',
      },
    );
  }

  async setSessionPermissionLevel(
    ...[id, level, source = 'user']: Parameters<
      IAgentAdapter['setSessionPermissionLevel']
    >
  ): Promise<void> {
    // SDK aliases (default/acceptEdits/bypassPermissions) have no provider mode.
    if (!isProviderSessionPermission(level))
      throw new ProviderSessionChatAdapterError(
        'unsupported-option',
        'permission',
        {
          option: 'permission',
        },
      );
    const permission = level;
    const session = this.deps.session(id);
    const requested = this.notePermissionRequest(session, permission);
    const { lowers } = requested;
    const unsaved: UnsavedUserLevel | undefined =
      source === 'user' ? { level: permission, refused: false } : undefined;
    if (unsaved) this.unsavedUserLevels.set(session, unsaved);
    await this.changePermission(session, async () => {
      try {
        await this.apply(session, 'permission', (live) =>
          live.setPermission(permission),
        );
        this.refusedPermissions.delete(session);
        this.oldPermissionTurns.delete(session);
        session.settings = { ...session.settings, permission };
      } catch (error) {
        if (unsaved) {
          unsaved.refused = true;
          if (this.unsavedUserLevels.get(session) === unsaved)
            this.unsavedUserLevels.delete(session);
        }
        if (lowers && session.turnId)
          this.oldPermissionTurns.set(session, session.turnId);
        const starting = session.busy && session.turnId === undefined;
        const told = this.deps.onPermissionRefused?.(session, error) === true;
        // The user already knows, and no other turn waits for this change.
        if (told && !starting) this.refusedPermissions.delete(session);
        else
          this.refusedPermissions.set(session, {
            error,
            lowers:
              lowers || this.refusedPermissions.get(session)?.lowers === true,
          });
        throw error;
      } finally {
        if (this.requestedPermissions.get(session) === requested)
          this.requestedPermissions.delete(session);
      }
    });
    this.deps.ports.notifyLevelChange?.(session.id, permission, source);
    if (source !== 'user') return;
    try {
      await this.deps.ports.setChildUserLevel?.(session.id, permission);
    } catch (error) {
      // degradation-audit: reported - the live level applies; only its persistence failed.
      this.deps.logger.warn(
        'Could not store the child permission level of the user.',
        {
          sessionId: session.id,
          error: error instanceof Error ? error.message : String(error),
        },
      );
    } finally {
      if (this.unsavedUserLevels.get(session) === unsaved)
        this.unsavedUserLevels.delete(session);
    }
  }

  /** Record a requested level, and if it or one still pending lowers the level. */
  private notePermissionRequest(
    session: Session,
    level: ProviderSessionPermission,
  ): RequestedPermission {
    const pending = this.requestedPermissions.get(session);
    const current =
      session.settings.permission ??
      session.inheritedPermission ??
      session.live?.getPermission?.();
    const lowers =
      isLower(level, current) ||
      (pending !== undefined &&
        (pending.lowers || isLower(level, pending.level)));
    const requested: RequestedPermission = { level, lowers };
    this.requestedPermissions.set(session, requested);
    return requested;
  }

  /**
   * Applies the level a resume restored to a retained session and its process.
   * The stored record does not have a user level that is still being applied or
   * stored, so a lower one wins over the restored level.
   */
  applyRestoredPermission(
    session: Session,
    restored: ProviderSessionPermission,
  ): Promise<void> {
    const unsaved = this.unsavedUserLevels.get(session);
    const requested = this.notePermissionRequest(session, restored);
    return this.changePermission(session, async () => {
      const permission =
        unsaved && !unsaved.refused && isLower(unsaved.level, restored)
          ? unsaved.level
          : restored;
      session.settings = { ...session.settings, permission };
      const live = this.deps.current(session);
      if (!live) return;
      try {
        await live.setPermission(permission);
      } catch (error) {
        const failure = this.deps.failure(error, 'permission');
        if (session.busy) {
          // A running turn must not go on at the old level: drop the process.
          await this.close(session, 'broken');
          throw failure;
        }
        // A later attach must apply the restored level before it can reuse a process.
        session.live = undefined;
        session.approvals.cancelAll('superseded');
        throw failure;
      }
    }).finally(() => {
      if (this.requestedPermissions.get(session) === requested)
        this.requestedPermissions.delete(session);
    });
  }

  refreshInheritedPermission(session: Session): Promise<void> {
    return this.changePermission(session, async () => {
      if (session.settings.permission !== undefined) return;
      let permission: ProviderSessionPermission = 'ask';
      try {
        permission =
          this.deps.ports.readSavedPermissionLevel?.(
            session.prepared.seed.workspacePath,
          ) ?? 'ask';
      } catch {
        this.deps.logger.warn(
          'Could not read the saved provider-session permission level. Using ask.',
          { sessionId: session.id },
        );
      }
      if (session.inheritedPermission === permission) return;
      session.inheritedPermission = permission;
      const live = this.deps.current(session);
      if (!live) return;
      try {
        await live.setPermission(permission);
      } catch (error) {
        // A later attach must apply the new level before it can reuse a process.
        session.live = undefined;
        session.approvals.cancelAll('superseded');
        const failure = this.deps.failure(error, 'permission');
        if (providerSessionRuntimeErrorCode(error) !== 'process-exited')
          throw failure;
        await this.deps.ports.release(session.id, 'broken');
      }
    });
  }

  changePermission(
    session: Session,
    change: () => Promise<void>,
  ): Promise<void> {
    // Attaching, refreshing, and toggling can target the same session.
    const previous = this.permissionChanges.get(session) ?? Promise.resolve();
    const pending = previous
      .catch(() => {
        // degradation-audit: reported - the earlier caller receives its own rejection.
      })
      .then(change);
    this.permissionChanges.set(session, pending);
    const settled = () => {
      if (this.permissionChanges.get(session) === pending)
        this.permissionChanges.delete(session);
    };
    pending.then(settled, settled);
    return pending;
  }

  /** The last change that the provider has not answered yet. */
  pendingChange(session: Session): Promise<void> | undefined {
    return this.permissionChanges.get(session);
  }

  /** No message may join a turn that still has a level the user lowered. */
  turnKeepsOldPermission(session: Session): boolean {
    return (
      this.refusedPermissions.get(session)?.lowers === true ||
      (session.turnId !== undefined &&
        this.oldPermissionTurns.get(session) === session.turnId)
    );
  }

  /** The attached process has the level of the session and its model. */
  noteAttached(session: Session, live: ProviderSession): void {
    // A refused lower level stays: the new process has the old, higher level.
    if (!this.refusedPermissions.get(session)?.lowers)
      this.refusedPermissions.delete(session);
    this.effortSupport.set(session, {
      model: session.settings.model,
      supported: live.capabilities().setEffort !== false,
    });
  }

  /**
   * Wait for changes queued while a replacement process was attaching. A turn
   * must not start in the old mode after one of them was refused. A refusal
   * stops one turn, with a notice, so it cannot block the chat for good.
   */
  async waitForPermissionChanges(session: Session): Promise<void> {
    for (;;) {
      const pending = this.permissionChanges.get(session);
      if (!pending) break;
      await pending.catch(() => {
        // degradation-audit: reported - the change caller receives its own rejection.
      });
      if (this.permissionChanges.get(session) === pending) break;
    }
    const refused = this.refusedPermissions.get(session);
    if (!refused) return;
    this.refusedPermissions.delete(session);
    void this.deps.ports
      .publishNotice(
        session.id,
        providerSessionNotice(
          session.id,
          'permission',
          PERMISSION_REFUSED_NOTICE,
        ),
      )
      .catch(() => {
        // degradation-audit: reported - the notice is best effort; the refused
        // turn also rejects with the error.
        this.deps.logger.warn('PROVIDER_PERMISSION_NOTICE_FAILED');
      });
    throw refused.error;
  }

  /** Hold a turn only for a lower level; a higher one applies when it can. */
  async waitForLowerPermission(session: Session): Promise<void> {
    if (
      this.requestedPermissions.get(session)?.lowers ||
      this.refusedPermissions.get(session)?.lowers
    )
      await this.waitForPermissionChanges(session);
  }

  async setSessionModel(
    ...[id, model]: Parameters<IAgentAdapter['setSessionModel']>
  ): Promise<void> {
    const session = this.deps.session(id);
    if (session.live && !session.live.capabilities().setModel)
      throw new ProviderSessionChatAdapterError('unsupported-option', 'model', {
        option: 'model',
      });
    await this.apply(session, 'model', (live) => live.setModel(model));
    session.settings = { ...session.settings, model };
  }
  async setSessionEffort(
    ...[id, effort]: Parameters<IAgentAdapter['setSessionEffort']>
  ): Promise<void> {
    const session = this.deps.session(id);
    if (session.prepared.seed.profile !== 'pi') {
      await this.apply(session, 'effort', (live) => live.setEffort(effort));
      session.settings = { ...session.settings, effort };
      return;
    }
    await this.changePermission(session, async () => {
      // Without a process, the next one gets the saved effort when it starts.
      const live = this.deps.current(session);
      const known = this.effortSupport.get(session);
      const refused = live
        ? !live.capabilities().setEffort
        : effort !== undefined &&
          known?.supported === false &&
          known.model === session.settings.model;
      if (refused)
        throw new RpcUserError(
          'Reasoning effort is not available for this model.',
          'PROVIDER_SESSION_UNSUPPORTED_OPTION',
        );
      await this.apply(session, 'effort', (live) => live.setEffort(effort));
      session.settings = { ...session.settings, effort };
    });
  }

  private stillRunning(session: Session, turnId: string | undefined): boolean {
    if (!session.busy || session.closing) return false;
    // No receipt yet: the interrupt is held until it lands.
    if (turnId === undefined) return session.turnId === undefined;
    return session.turnId === turnId && session.live?.isTurnRunning() === true;
  }

  /** A broken or pool-closed session keeps the setting for its next acquire. */
  private async apply(
    session: Session,
    operation: string,
    action: (live: ProviderSession) => Promise<unknown>,
  ): Promise<void> {
    const live = this.deps.current(session);
    if (!live) return;
    try {
      await action(live);
    } catch (error) {
      throw this.deps.failure(error, operation);
    }
  }

  private cancelOpening(id: SessionId): void {
    const opening = this.deps.opening.get(id);
    if (!opening) return;
    opening.cancelled = true;
    opening.abort.abort();
  }
}
