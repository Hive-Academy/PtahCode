import { inject, injectable } from 'tsyringe';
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

@injectable()
export class UserLaneSubmissionRecorder {
  private readonly tabs = new Map<string, TabSubmissions>();

  constructor(
    @inject(LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY, { isOptional: true })
    private readonly registry?: UserLanePinRegistry,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace?: Pick<IWorkspaceProvider, 'getConfiguration'>,
    @inject(TOKENS.LOGGER, { isOptional: true })
    private readonly logger?: Pick<Logger, 'warn'>,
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
  ): { undo(): void } | undefined {
    if (params.origin === 'generated') return;
    return this.note({
      tabId: params.tabId,
      sessionId: params.sessionId,
      clientMessageId: params.clientMessageId,
      text: params.authoredText ?? fallbackText,
    });
  }

  note(
    message: UserLaneMessage & { readonly clientMessageId?: string },
  ): { undo(): void } | undefined {
    if (!this.registry || !message.tabId) return;
    try {
      const { clientMessageId, tabId, sessionId } = message;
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
      if (clientMessageId && tab.messageIds.has(clientMessageId)) return;
      const configured = this.workspace?.getConfiguration<
        Parameters<typeof userLaneInventory>[0]
      >('ptah', 'ptahCliAgents', []);
      const handle = this.registry.noteUserMessage(
        {
          ...message,
          sessionId: tab.sessionId,
          nativeSessionId: message.nativeSessionId ?? tab.nativeSessionId,
        },
        userLaneInventory(configured ?? []),
      );
      if (clientMessageId) tab.messageIds.add(clientMessageId);
      const ids = tab.messageIds;
      return {
        undo: () => {
          if (clientMessageId) ids.delete(clientMessageId);
          try {
            handle.undo();
          } catch {
            // A recording failure must never change the chat result.
          }
        },
      };
    } catch (error: unknown) {
      // degradation-audit: reported - the warning states the error name only. The
      // previous turn loses its lanes, so a failed record cannot authorize a pin.
      this.clear(message.tabId);
      this.logger?.warn('[chat] user-named lanes could not be recorded', {
        errorName: error instanceof Error ? error.name : typeof error,
      });
      return undefined;
    }
  }

  bind(
    tabId: string,
    sessionId: string,
    nativeSessionId?: string,
    resume = false,
  ): void {
    if (!this.registry) return;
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
    } catch {
      this.clear(tabId);
    }
  }

  clear(id: string): void {
    try {
      this.registry?.clearSession(id);
    } catch {
      // Closing a tab is independent of recording.
    }
    for (const [tabId, tab] of this.tabs) {
      if (id === tabId || id === tab.sessionId || id === tab.nativeSessionId)
        this.tabs.delete(tabId);
    }
  }
}
