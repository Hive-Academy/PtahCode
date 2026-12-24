import { inject, injectable } from 'tsyringe';
import {
  SDK_TOKENS,
  type DelegateFirstService,
  type SessionRef,
} from '@ptah-extension/agent-sdk';
import {
  LANE_ROUTING_TOKENS,
  userLaneInventory,
  type UserLaneMessage,
  type UserLanePinRegistry,
} from '@ptah-extension/lane-routing';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';

interface TabSubmissions {
  sessionId?: string;
  nativeSessionId?: string;
  readonly messageIds: Set<string>;
}

const MAX_PENDING_FOLLOW_UPS = 256;

export interface UserLaneSubmission {
  accept?(): void;
  undo(): void;
}

/** A deferred reset. Overlapping calls with one follow-up id share it. */
interface PendingFollowUp {
  readonly accept: () => void;
  readonly undo: () => void;
  owners: number;
}

@injectable()
export class UserLaneSubmissionRecorder {
  private readonly tabs = new Map<string, TabSubmissions>();
  private readonly pendingFollowUps = new Map<string, PendingFollowUp>();

  constructor(
    @inject(LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY, { isOptional: true })
    private readonly registry?: UserLanePinRegistry,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace?: Pick<IWorkspaceProvider, 'getConfiguration'>,
    @inject(TOKENS.LOGGER, { isOptional: true })
    private readonly logger?: Pick<Logger, 'warn'>,
    @inject(SDK_TOKENS.SDK_DELEGATE_FIRST_SERVICE, { isOptional: true })
    private readonly delegateFirst?: Pick<
      DelegateFirstService,
      'noteUserMessage'
    > &
      Partial<Pick<DelegateFirstService, 'captureUserMessage'>>,
  ) {}

  noteChat(
    params: {
      tabId: string;
      sessionId?: string;
      prompt?: string;
      authoredText?: string;
      origin?: 'generated';
      clientMessageId?: string;
    },
    fallbackText = params.prompt ?? '',
    deferToQueue = false,
  ): UserLaneSubmission | undefined {
    if (params.origin === 'generated') return;
    return this.note(
      {
        tabId: params.tabId,
        sessionId: params.sessionId,
        clientMessageId: params.clientMessageId,
        text: params.authoredText ?? fallbackText,
      },
      deferToQueue,
    );
  }

  note(
    message: UserLaneMessage & { readonly clientMessageId?: string },
    deferToQueue = false,
  ): UserLaneSubmission | undefined {
    if ((!this.registry && !this.delegateFirst) || !message.tabId) return;
    const { clientMessageId, tabId, sessionId } = message;
    const pendingKey =
      deferToQueue && sessionId && clientMessageId
        ? followUpKey(sessionId, clientMessageId)
        : undefined;
    const shared =
      pendingKey !== undefined
        ? this.pendingFollowUps.get(pendingKey)
        : undefined;
    if (shared) return joinFollowUp(shared);
    let tab = this.tabs.get(tabId);
    if (
      tab &&
      sessionId &&
      tab.sessionId &&
      sessionId !== tab.sessionId &&
      sessionId !== tab.nativeSessionId
    ) {
      this.clear(tabId);
      tab = undefined;
    }
    if (!tab) {
      tab = { sessionId, messageIds: new Set() };
      this.tabs.set(tabId, tab);
    }
    tab.sessionId ??= sessionId;
    const { messageIds } = tab;
    if (clientMessageId && messageIds.has(clientMessageId)) return;

    const pin = this.recordPin(message, tab);
    if (!pin && !this.delegateFirst) {
      this.tabs.delete(tabId);
      return;
    }
    if (clientMessageId) messageIds.add(clientMessageId);
    const ref = { tabId, sessionId };
    const reset =
      pendingKey !== undefined ? this.captureUserMessage(ref) : undefined;
    let open = true;
    const accept = () => {
      if (!open) return;
      open = false;
      try {
        if (reset) reset();
        else this.delegateFirst?.noteUserMessage(ref);
      } catch (error: unknown) {
        // degradation-audit: reported - a reset failure must not change the send or queue result.
        this.reportResetFailure(error);
      }
    };
    const undo = () => {
      if (!open) return;
      open = false;
      if (
        pendingKey !== undefined &&
        this.pendingFollowUps.get(pendingKey)?.accept === accept
      )
        this.pendingFollowUps.delete(pendingKey);
      if (clientMessageId) messageIds.delete(clientMessageId);
      try {
        pin?.undo();
      } catch (error: unknown) {
        // degradation-audit: reported - an undo failure must not change the send result.
        this.logger?.warn('[chat] user-named lane record could not be undone', {
          errorName: error instanceof Error ? error.name : typeof error,
        });
      }
    };
    if (pendingKey === undefined) return { accept, undo };

    const pending: PendingFollowUp = { accept, undo, owners: 0 };
    this.pendingFollowUps.set(pendingKey, pending);
    if (this.pendingFollowUps.size > MAX_PENDING_FOLLOW_UPS) {
      const oldest = this.pendingFollowUps.keys().next().value;
      if (oldest !== undefined) this.pendingFollowUps.delete(oldest);
    }
    return joinFollowUp(pending);
  }

  settleFollowUp(
    sessionId: string,
    clientMessageId: string,
    accepted: boolean,
  ): void {
    // The adapter reports the session id that was on the item when it was queued.
    const key = followUpKey(sessionId, clientMessageId);
    const pending = this.pendingFollowUps.get(key);
    this.pendingFollowUps.delete(key);
    if (accepted) pending?.accept();
  }

  private recordPin(
    message: UserLaneMessage,
    tab: TabSubmissions,
  ): { undo(): void } | undefined {
    if (!this.registry) return;
    try {
      const configured = this.workspace?.getConfiguration<
        Parameters<typeof userLaneInventory>[0]
      >('ptah', 'ptahCliAgents', []);
      return this.registry.noteUserMessage(
        {
          ...message,
          sessionId: tab.sessionId,
          nativeSessionId: message.nativeSessionId ?? tab.nativeSessionId,
        },
        userLaneInventory(configured ?? []),
      );
    } catch (error: unknown) {
      // degradation-audit: reported - the warning states the error name only. The
      // previous turn loses its lanes, so a failed record cannot authorize a pin.
      this.clearPins(message.tabId);
      this.logger?.warn('[chat] user-named lanes could not be recorded', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return undefined;
    }
  }

  private captureUserMessage(ref: SessionRef): (() => void) | undefined {
    try {
      return this.delegateFirst?.captureUserMessage?.(ref);
    } catch (error: unknown) {
      // degradation-audit: reported - fall back to resolving the message at acceptance.
      this.reportResetFailure(error);
      return undefined;
    }
  }

  private reportResetFailure(error: unknown): void {
    this.logger?.warn('[chat] delegate-first could not note a user message', {
      errorName: error instanceof Error ? error.name : typeof error,
    });
  }

  bind(
    tabId: string,
    sessionId: string,
    nativeSessionId?: string,
    resume = false,
  ): void {
    if (!this.registry && !this.delegateFirst) return;
    let tab = this.tabs.get(tabId);
    if (
      resume &&
      tab &&
      sessionId !== tab.sessionId &&
      sessionId !== tab.nativeSessionId &&
      sessionId !== tabId
    ) {
      this.clear(tabId);
      tab = undefined;
    }
    if (!tab) {
      if (resume)
        this.tabs.set(tabId, {
          sessionId,
          nativeSessionId,
          messageIds: new Set(),
        });
      return;
    }
    tab.sessionId = sessionId;
    tab.nativeSessionId = nativeSessionId ?? tab.nativeSessionId;
    try {
      this.registry?.setHostRouteSession(tabId, sessionId, tab.nativeSessionId);
    } catch (error: unknown) {
      // degradation-audit: reported - a failed pin binding cannot authorize a pin.
      this.clearPins(tabId);
      this.logger?.warn('[chat] user-named lane record could not be bound', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      if (!this.delegateFirst) this.tabs.delete(tabId);
    }
  }

  clear(id: string): void {
    this.clearPins(id);
    for (const [tabId, tab] of this.tabs) {
      if (id === tabId || id === tab.sessionId || id === tab.nativeSessionId)
        this.tabs.delete(tabId);
    }
  }

  private clearPins(id: string): void {
    try {
      this.registry?.clearSession(id);
    } catch (error: unknown) {
      // degradation-audit: reported - a pin cleanup failure must not prevent session cleanup.
      this.logger?.warn('[chat] user-named lane records could not be cleared', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
    }
  }
}

/** Each call undoes only its own part; the last one discards the reset. */
function joinFollowUp(pending: PendingFollowUp): UserLaneSubmission {
  let joined = true;
  pending.owners += 1;
  return {
    undo: () => {
      if (!joined) return;
      joined = false;
      pending.owners -= 1;
      if (pending.owners === 0) pending.undo();
    },
  };
}

function followUpKey(sessionId: string, clientMessageId: string): string {
  return JSON.stringify([sessionId, clientMessageId]);
}
