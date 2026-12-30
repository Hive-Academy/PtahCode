/**
 * Chat RPC Handlers — thin facade.
 *
 * Registers the `chat:*` / `agent:backgroundList` RPC methods and delegates
 * each call to one of the extracted chat sub-services (except
 * `chat:pending-questions`, which is a direct read of the SDK permission
 * handler's live registry and has no session-service counterpart, and
 * `chat:agent-sessions`, a direct read of the optional session spawner's live
 * child sessions):
 *
 *   - `ChatSdkContextService`     — MCP-running probe + prompt/plugin resolution.
 *   - `ChatPtahCliService`        — Ptah CLI dispatch + the two private session maps.
 *   - `ChatStreamBroadcaster`     — webview event loop + background-agent subscription.
 *   - `ChatSessionService`        — SDK orchestration for the six chat methods.
 *   - `ChatCarryOverService`      — `chat:carry-over-check` / `chat:carry-over`.
 *
 * The METHODS tuple is the manifest's source of truth for this namespace, so
 * `SHARED_HANDLERS` coverage + runtime disjoint-ness keep working.
 *
 * Error handling: each `ChatSessionService` method already wraps its body in
 * try/catch and returns a result-shaped failure (`{ success: false, error }`)
 * after capturing the error to Sentry directly. The `runRpc` helper here adds
 * an outer try/catch + entry/exit debug logs so any unexpected
 * throw (re-thrown error or new bug) still gets logged and captured.
 *
 * `registerChatServices(container)` from `@ptah-extension/rpc-handlers` MUST
 * be invoked BEFORE `registerAllRpcHandlers(container)` resolves this class —
 * registration order is documented in `../chat/di.ts`.
 */

import { isAbsolute } from 'node:path';
import { injectable, inject } from 'tsyringe';
import {
  Logger,
  RpcHandler,
  RpcUserError,
  TOKENS,
  type WebviewManager,
} from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import {
  PLATFORM_TOKENS,
  isPathWithinRoots,
  type ISessionAttachmentGuard,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import { currentRpcSource } from '../remote-access';
import {
  ModelNotAvailableError,
  SDK_TOKENS,
  SlashCommandInterceptor,
  type SdkPermissionHandler,
} from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  type ISessionSpawner,
  type SessionChildStartupSnapshot,
  type SessionChildStartupUpdate,
} from '@ptah-extension/cli-agent-runtime';
import type {
  ChatStartParams,
  ChatStartResult,
  ChatContinueParams,
  ChatContinueResult,
  ChatAbortParams,
  ChatAbortResult,
  ChatTabClosedParams,
  ChatTabClosedResult,
  ChatPendingQuestionsParams,
  ChatPendingQuestionsResult,
  ChatRunningAgentsParams,
  ChatRunningAgentsResult,
  ChatAgentSessionsParams,
  ChatAgentSessionsResult,
  ChatCancelQueuedStartParams,
  ChatCancelQueuedStartResult,
  ChatDismissFailedStartParams,
  ChatDismissFailedStartResult,
  ChatResumeParams,
  ChatResumeResult,
  ChatHistoryPageParams,
  ChatHistoryPageResult,
  ChatSetStreamViewportParams,
  ChatSetStreamViewportResult,
  ChatCarryOverCheckParams,
  ChatCarryOverCheckResult,
  ChatCarryOverParams,
  ChatCarryOverResult,
  ChatQueuedListParams,
  ChatQueuedListResult,
  ChatQueuedWithdrawParams,
  ChatQueuedWithdrawResult,
  ChatQueuedSteerParams,
  ChatQueuedSteerResult,
  RpcMethodName,
} from '@ptah-extension/shared';
import {
  HistoryCursorInvalidError,
  HistoryCursorStaleError,
  MESSAGE_TYPES,
  SessionId,
} from '@ptah-extension/shared';

import { CHAT_TOKENS } from '../chat/tokens';
import type { ChatPtahCliService } from '../chat/ptah-cli/chat-ptah-cli.service';
import type { ChatStreamBroadcaster } from '../chat/streaming/chat-stream-broadcaster.service';
import type { ChatStreamDeliveryCoordinator } from '../chat/streaming/chat-stream-delivery-coordinator.service';
import type { ChatSessionService } from '../chat/session/chat-session.service';
import type { ChatHistoryReadService } from '../chat/session/chat-history-read.service';
import type { ChatCarryOverService } from '../chat/session/chat-carry-over.service';
import type { ChatFollowUpQueueService } from '../chat/follow-up/chat-follow-up-queue.service';
import { hasStopIntent } from '../chat/session/chat-stop-intent';
import {
  BOT_CHAT_COMMAND_ROUTER_TOKEN,
  type BotChatCommandRouter,
} from '../bots/bot-chat-command.router';
import {
  ChatStartParamsSchema,
  ChatContinueParamsSchema,
  ChatResumeParamsSchema,
  ChatHistoryPageParamsSchema,
  ChatAbortParamsSchema,
  ChatTabClosedParamsSchema,
  ChatPendingQuestionsParamsSchema,
  ChatSetStreamViewportParamsSchema,
  ChatCarryOverCheckParamsSchema,
  ChatCarryOverParamsSchema,
  ChatQueuedListParamsSchema,
  ChatQueuedItemParamsSchema,
} from './chat-rpc.schema';

/** Type of the RPC handler callback used by every `rpcHandler.registerMethod`. */
type RpcHandlerFn<TParams, TResp> = (params: TParams) => Promise<TResp>;

function isFailedRpcResult(
  value: unknown,
): value is { success: false; cancelled?: unknown; errorCode?: unknown } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'success' in value &&
    value.success === false
  );
}

function isWorkspacePath(value: unknown): value is string {
  return (
    typeof value === 'string' && !value.includes('\0') && isAbsolute(value)
  );
}

/**
 * RPC handlers for chat operations (SDK-based).
 *
 * Owns RPC registration + light orchestration only; SDK lifecycle, streaming,
 * Ptah-CLI dispatch, subagent-context injection, and slash-command routing
 * live in the chat sub-services registered via `registerChatServices(container)`.
 */
@injectable()
export class ChatRpcHandlers {
  static readonly METHODS = [
    'chat:start',
    'chat:continue',
    'chat:setStreamViewport',
    'chat:resume',
    'chat:history-page',
    'chat:abort',
    'chat:tab-closed',
    'chat:pending-questions',
    'chat:running-agents',
    'chat:agent-sessions',
    'chat:cancel-queued-start',
    'chat:dismiss-failed-start',
    'agent:backgroundList',
    'chat:carry-over-check',
    'chat:carry-over',
    'chat:queued-list',
    'chat:queued-withdraw',
    'chat:queued-steer',
  ] as const satisfies readonly RpcMethodName[];

  private unsubscribeStartup?: () => void;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(CHAT_TOKENS.PTAH_CLI)
    private readonly ptahCli: ChatPtahCliService,
    @inject(CHAT_TOKENS.STREAM_BROADCASTER)
    private readonly streamBroadcaster: ChatStreamBroadcaster,
    @inject(CHAT_TOKENS.SESSION)
    private readonly session: ChatSessionService,
    @inject(CHAT_TOKENS.HISTORY_READ)
    private readonly historyRead: ChatHistoryReadService,
    @inject(PLATFORM_TOKENS.SESSION_ATTACHMENT_GUARD)
    private readonly attachmentGuard: ISessionAttachmentGuard,
    @inject(SDK_TOKENS.SDK_PERMISSION_HANDLER)
    private readonly permissionHandler: SdkPermissionHandler,
    @inject(CHAT_TOKENS.CARRY_OVER)
    private readonly carryOver: Pick<
      ChatCarryOverService,
      'check' | 'carryOver'
    >,
    /**
     * Optional: a host that never registers the spawner has no child sessions,
     * so `chat:agent-sessions` answers an empty list there (TASK_2026_584).
     */
    @inject(CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER, { isOptional: true })
    private readonly sessionSpawner: ISessionSpawner | null = null,
    @inject(CHAT_TOKENS.STREAM_DELIVERY_COORDINATOR, { isOptional: true })
    private readonly streamDelivery: ChatStreamDeliveryCoordinator | null = null,
    /**
     * Backend-owned follow-up queue (TASK_2026_884). Without it the
     * `chat:queued-*` methods answer an empty list, `false` and `UNSUPPORTED`.
     */
    @inject(CHAT_TOKENS.FOLLOW_UP_QUEUE, { isOptional: true })
    private readonly followUpQueue: Pick<
      ChatFollowUpQueueService,
      | 'list'
      | 'receipt'
      | 'receiptErrorCode'
      | 'isCommitted'
      | 'abandonPending'
      | 'withdraw'
      | 'steer'
    > | null = null,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER, { isOptional: true })
    private readonly workspace:
      | Pick<IWorkspaceProvider, 'getWorkspaceFolders' | 'getWorkspaceRoot'>
      | undefined,
    @inject(TOKENS.WEBVIEW_MANAGER, { isOptional: true })
    private readonly webviewManager:
      Pick<WebviewManager, 'broadcastMessage'> | undefined,
    // Required: a composition or a direct construction without the router
    // fails, so no chat RPC on a bot session bypasses the command table.
    @inject(BOT_CHAT_COMMAND_ROUTER_TOKEN)
    private readonly botRouter: Pick<BotChatCommandRouter, 'route'>,
  ) {}

  /**
   * Detect clear stop/cancel intent in a user message.
   *
   * Static delegate to the free `hasStopIntent` function in
   * `../chat/session/chat-stop-intent.ts`. Preserved as `static` so any
   * external callers / Sentry breadcrumbs that reference
   * `ChatRpcHandlers.hasStopIntent` keep working after the cleanup pass.
   */
  static hasStopIntent(message: string): boolean {
    return hasStopIntent(message);
  }

  /**
   * Get the resolved SDK session UUID for a Ptah CLI session.
   * Used by persistCliSessionReference to set sdkSessionId on CliSessionReference.
   */
  getPtahCliSdkSessionId(tabId: string): string | undefined {
    return this.ptahCli.getSdkSessionId(tabId);
  }

  /**
   * Track a Ptah CLI session by its real session ID.
   * Called when SESSION_ID_RESOLVED is received for a Ptah CLI session.
   */
  trackPtahCliSession(tabId: string, realSessionId: string): void {
    this.ptahCli.trackSession(tabId, realSessionId);
  }

  /**
   * Shared error funnel — mirrors the C7d harness facade.
   *
   * Logs `RPC: {method} called` on entry and the resolved outcome on exit.
   * On exception, logs the error, captures it in Sentry under
   * `errorSource: ChatRpcHandlers.{tag}`, and re-throws.
   *
   * The session service already result-shapes its own failures (returning
   * `{ success: false, error }`) and captures Sentry directly via
   * `SentryService`, so on the happy + result-shaped paths this wrapper only
   * adds the entry/exit debug logs. Truly unexpected throws (e.g. a
   * re-thrown rejection inside a future delegate) hit the catch.
   */
  private runRpc<TParams, TResp>(
    method: RpcMethodName,
    tag: string,
    fn: RpcHandlerFn<TParams, TResp>,
  ): RpcHandlerFn<TParams, TResp> {
    return async (params) => {
      this.logger.debug(`RPC: ${method} called`);
      try {
        const result = await fn(params);
        if (isFailedRpcResult(result)) {
          if (result.cancelled === true) {
            this.logger.debug(`RPC: ${method} cancelled`);
          } else {
            const code =
              typeof result.errorCode === 'string'
                ? ` (${result.errorCode})`
                : '';
            this.logger.debug(`RPC: ${method} failed${code}`);
          }
        } else {
          this.logger.debug(`RPC: ${method} success`);
        }
        return result;
      } catch (error) {
        if (error instanceof RpcUserError) {
          this.logger.debug(
            `RPC: ${method} returned user error (${error.errorCode})`,
          );
          throw error;
        }
        if (error instanceof ModelNotAvailableError) {
          this.logger.debug(
            `RPC: ${method} model not available (${error.requestedModel})`,
          );
          throw new RpcUserError(error.message, 'MODEL_NOT_AVAILABLE');
        }
        const err = error instanceof Error ? error : new Error(String(error));
        this.logger.error(`RPC: ${method} failed`, err);
        this.sentryService.captureException(err, {
          errorSource: `ChatRpcHandlers.${tag}`,
        });
        throw error;
      }
    };
  }

  /** Sugar: `runRpc` + `rpcHandler.registerMethod` combined. */
  private wire<TParams, TResp>(
    method: RpcMethodName,
    tag: string,
    fn: RpcHandlerFn<TParams, TResp>,
  ): void {
    this.rpcHandler.registerMethod<TParams, TResp>(
      method,
      this.runRpc(method, tag, fn),
    );
  }

  private assertSpaceTurn(params: ChatStartParams | ChatContinueParams): void {
    if (params.spaceTurn === undefined) return;
    if (currentRpcSource().kind !== 'desktop') {
      throw new RpcUserError(
        'Space chat is available in the desktop app only.',
        'REMOTE_FORBIDDEN',
      );
    }
    if (
      params.surfaceMode !== true ||
      params.mcpToolProfile !== 'apps' ||
      ('ptahCliId' in params && params.ptahCliId)
    ) {
      throw new RpcUserError('Invalid Space chat request.', 'INVALID_PARAMS');
    }
    if (
      params.prompt &&
      SlashCommandInterceptor.isSlashCommand(params.prompt)
    ) {
      throw new RpcUserError(
        'Slash commands are unavailable in Space chat.',
        'INVALID_PARAMS',
      );
    }
  }

  /** Register all chat RPC methods. */
  register(): void {
    this.wire<ChatStartParams, ChatStartResult>(
      'chat:start',
      'registerChatStart',
      async (params) => {
        ChatStartParamsSchema.parse(params);
        this.assertSpaceTurn(params);
        const admission = await this.botRouter.route(
          'chat:start',
          { tabId: params.tabId },
          params,
          currentRpcSource(),
        );
        if (admission.kind === 'ordinary' && admission.degradedFreshStart) {
          this.logger.warn(
            '[ChatRpcHandlers] Bot ownership stores unavailable during chat:start; proceeding with degraded fresh ordinary start',
            {
              tabId: params.tabId,
              reason: admission.degradedFreshStart.reason,
            },
          );
        }
        return this.session.startSession(params);
      },
    );
    this.wire<ChatContinueParams, ChatContinueResult>(
      'chat:continue',
      'registerChatContinue',
      async (params) => {
        ChatContinueParamsSchema.parse(params);
        this.assertSpaceTurn(params);
        const routed = await this.botRouter.route(
          'chat:continue',
          {
            sessionId: params.sessionId,
            tabId: params.tabId,
          },
          params,
          currentRpcSource(),
        );
        if (routed.kind === 'handled') return routed.result;
        return this.session.continueSession(params);
      },
    );
    this.wire<ChatSetStreamViewportParams, ChatSetStreamViewportResult>(
      'chat:setStreamViewport',
      'registerChatSetStreamViewport',
      async (params) => {
        ChatSetStreamViewportParamsSchema.parse(params);
        // A host without the coordinator remains a v1-compatible host. A v2
        // frontend must not wait for snapshots when it receives this answer.
        if (!this.streamDelivery) return { acceptedProtocolVersion: 1 };
        await this.streamDelivery.updateViewport(params);
        return { acceptedProtocolVersion: 2 };
      },
    );
    this.wire<ChatResumeParams, ChatResumeResult>(
      'chat:resume',
      'registerChatResume',
      async (params) => {
        ChatResumeParamsSchema.parse(params);
        const routed = await this.botRouter.route(
          'chat:resume',
          {
            sessionId: params.sessionId,
            tabId: params.tabId,
          },
          params,
          currentRpcSource(),
        );
        if (routed.kind === 'handled') return routed.result;
        // Contention backstop: when a session is attached to a messaging
        // binding the gateway bridge is the SOLE legitimate driver of its
        // JSONL, so a stale webview tab must not resume it concurrently. The
        // guard is a platform-core port: in the Electron host it is the
        // gateway's AttachedSessionRegistry; in the VS Code host (gateway
        // absent) it is a no-op null-object that always returns `false`, so
        // this check never blocks there. The bridge's own resume path
        // (gateway-chat-bridge → IAgentAdapter.resumeSession) does NOT route
        // through `chat:resume`, so it is unaffected. The frontend already
        // renders attached tabs read-only; this is the enforcement backstop.
        if (this.attachmentGuard.isAttached(params.sessionId)) {
          throw new RpcUserError(
            'This session is currently driven by a messaging binding and is read-only in the app. Detach it from the binding to resume it here.',
            'SESSION_ATTACHED_TO_GATEWAY',
          );
        }
        return this.session.resumeSession(params);
      },
    );
    this.wire<ChatHistoryPageParams, ChatHistoryPageResult>(
      'chat:history-page',
      'registerChatHistoryPage',
      async (params) => {
        ChatHistoryPageParamsSchema.parse(params);
        try {
          return await this.historyRead.readPage(params);
        } catch (error: unknown) {
          if (error instanceof HistoryCursorStaleError) {
            throw new RpcUserError(
              'Session history changed',
              'HISTORY_CURSOR_STALE',
            );
          }
          if (error instanceof HistoryCursorInvalidError) {
            throw new RpcUserError('Invalid history cursor', 'INVALID_PARAMS');
          }
          throw error;
        }
      },
    );
    this.wire<ChatAbortParams, ChatAbortResult>(
      'chat:abort',
      'registerChatAbort',
      async (params) => {
        ChatAbortParamsSchema.parse(params);
        const routed = await this.botRouter.route(
          'chat:abort',
          {
            sessionId: params.sessionId,
            tabId: params.tabId,
          },
          params,
          currentRpcSource(),
        );
        if (routed.kind === 'handled') return routed.result;
        return this.session.abortSession(params);
      },
    );
    this.wire<ChatTabClosedParams, ChatTabClosedResult>(
      'chat:tab-closed',
      'registerChatTabClosed',
      (params) => {
        ChatTabClosedParamsSchema.parse(params);
        return this.session.noteTabClosed(params);
      },
    );
    this.wire<ChatPendingQuestionsParams, ChatPendingQuestionsResult>(
      'chat:pending-questions',
      'registerChatPendingQuestions',
      async (params) => {
        ChatPendingQuestionsParamsSchema.parse(params);
        // Reload recovery: the webview lost the rendered AskUserQuestion
        // prompt but the SDK call is still parked on it. Replay whatever the
        // permission handler is still holding for this session so the user
        // can answer instead of waiting out the idle timeout.
        try {
          return {
            success: true,
            questions: this.permissionHandler.listPendingQuestions(
              params.sessionId,
            ),
          };
        } catch (error: unknown) {
          const err = error instanceof Error ? error : new Error(String(error));
          this.logger.error('RPC: chat:pending-questions lookup failed', err);
          return { success: false, questions: [], error: err.message };
        }
      },
    );
    this.wire<ChatRunningAgentsParams, ChatRunningAgentsResult>(
      'chat:running-agents',
      'registerChatRunningAgents',
      (params) => this.session.getRunningAgents(params),
    );
    this.wire<ChatAgentSessionsParams, ChatAgentSessionsResult>(
      'chat:agent-sessions',
      'registerChatAgentSessions',
      async (params) => {
        // Late tab adoption (TASK_2026_584): a (re)loaded webview asks which
        // child sessions are still live, optionally for one workspace root.
        // Absent params mean "every live child"; anything present that is
        // not an object is a malformed request, never an unfiltered read.
        if (
          params !== undefined &&
          (typeof params !== 'object' ||
            params === null ||
            Array.isArray(params))
        ) {
          throw new RpcUserError('params must be an object', 'INVALID_PARAMS');
        }
        const workspaceRoot = params?.workspaceRoot;
        if (workspaceRoot !== undefined && !isWorkspacePath(workspaceRoot)) {
          throw new RpcUserError('Invalid workspaceRoot', 'INVALID_PARAMS');
        }
        if (!this.sessionSpawner) return { sessions: [] };
        if (
          workspaceRoot &&
          this.workspace &&
          !this.isOpenWorkspacePath(workspaceRoot)
        ) {
          return { sessions: [] };
        }
        const startup: SessionChildStartupSnapshot | undefined =
          workspaceRoot && this.workspace
            ? this.sessionSpawner.listStartup?.(workspaceRoot)
            : undefined;
        return {
          sessions: [...this.sessionSpawner.listUiDescriptors(workspaceRoot)],
          ...(startup && { startup }),
        };
      },
    );
    this.wire<ChatCancelQueuedStartParams, ChatCancelQueuedStartResult>(
      'chat:cancel-queued-start',
      'registerCancelQueuedStart',
      async (params) => {
        if (
          !params ||
          typeof params !== 'object' ||
          Array.isArray(params) ||
          !isWorkspacePath(params.workspaceRoot) ||
          typeof params.childSessionId !== 'string' ||
          !SessionId.safeParse(params.childSessionId)
        ) {
          throw new RpcUserError(
            'Invalid queued start cancellation request',
            'INVALID_PARAMS',
          );
        }
        const activeRoot = this.workspace?.getWorkspaceRoot();
        const { workspaceRoot, childSessionId } = params;
        if (
          !activeRoot ||
          !this.isOpenWorkspacePath(workspaceRoot) ||
          !isPathWithinRoots(workspaceRoot, [activeRoot]) ||
          !isPathWithinRoots(activeRoot, [workspaceRoot])
        ) {
          return { kind: 'unavailable' };
        }
        return (
          this.sessionSpawner?.cancelQueuedStart?.(
            workspaceRoot,
            childSessionId,
          ) ?? { kind: 'unavailable' }
        );
      },
    );
    this.wire<ChatDismissFailedStartParams, ChatDismissFailedStartResult>(
      'chat:dismiss-failed-start',
      'registerDismissFailedStart',
      async (params) => {
        if (
          !params ||
          typeof params !== 'object' ||
          Array.isArray(params) ||
          !isWorkspacePath(params.workspaceRoot) ||
          typeof params.childSessionId !== 'string' ||
          !SessionId.safeParse(params.childSessionId)
        ) {
          throw new RpcUserError(
            'Invalid failed start dismissal request',
            'INVALID_PARAMS',
          );
        }
        const activeRoot = this.workspace?.getWorkspaceRoot();
        const { workspaceRoot, childSessionId } = params;
        if (
          !activeRoot ||
          !this.isOpenWorkspacePath(workspaceRoot) ||
          !isPathWithinRoots(workspaceRoot, [activeRoot]) ||
          !isPathWithinRoots(activeRoot, [workspaceRoot])
        ) {
          return { kind: 'unavailable' };
        }
        return (
          this.sessionSpawner?.dismissFailedStart?.(
            workspaceRoot,
            childSessionId,
          ) ?? { kind: 'unavailable' }
        );
      },
    );
    this.unsubscribeStartup ??= this.webviewManager
      ? this.sessionSpawner?.onStartupChanged?.((update) =>
          this.publishStartupUpdate(update),
        )
      : undefined;
    this.wire<
      { sessionId?: string },
      {
        agents: Array<{
          toolCallId: string;
          agentId: string;
          agentType: string;
          status: string;
          startedAt: number;
        }>;
      }
    >('agent:backgroundList', 'registerBackgroundAgentHandlers', (params) =>
      this.session.listBackgroundAgents(params),
    );
    // Both carry-over methods answer every host refusal as a result. Only a
    // malformed request is an RPC error, with fixed text: the zod issues
    // would echo the rejected values back to the caller.
    this.wire<ChatCarryOverCheckParams, ChatCarryOverCheckResult>(
      'chat:carry-over-check',
      'registerChatCarryOverCheck',
      async (params) => {
        if (!ChatCarryOverCheckParamsSchema.safeParse(params).success) {
          throw new RpcUserError(
            'Invalid carry-over request',
            'INVALID_PARAMS',
          );
        }
        await this.botRouter.route(
          'chat:carry-over-check',
          { sessionId: params.sessionId },
          params,
          currentRpcSource(),
        );
        return this.carryOver.check(params);
      },
    );
    this.wire<ChatCarryOverParams, ChatCarryOverResult>(
      'chat:carry-over',
      'registerChatCarryOver',
      async (params) => {
        if (!ChatCarryOverParamsSchema.safeParse(params).success) {
          throw new RpcUserError(
            'Invalid carry-over request',
            'INVALID_PARAMS',
          );
        }
        await this.botRouter.route(
          'chat:carry-over',
          {
            sessionId: params.sessionId,
            tabId: params.tabId,
          },
          params,
          currentRpcSource(),
        );
        return this.carryOver.carryOver(params);
      },
    );
    this.registerFollowUpQueue();

    this.logger.debug('Chat RPC handlers registered', {
      methods: [
        'chat:start',
        'chat:continue',
        'chat:setStreamViewport',
        'chat:resume',
        'chat:history-page',
        'chat:abort',
        'chat:tab-closed',
        'chat:pending-questions',
        'chat:running-agents',
        'chat:agent-sessions',
        'chat:cancel-queued-start',
        'chat:dismiss-failed-start',
        'agent:backgroundList',
        'agent:backgroundStop',
        'chat:carry-over-check',
        'chat:carry-over',
        'chat:queued-list',
        'chat:queued-withdraw',
        'chat:queued-steer',
      ],
    });
  }

  dispose(): void {
    this.unsubscribeStartup?.();
    this.unsubscribeStartup = undefined;
  }

  private isOpenWorkspacePath(workspaceRoot: string): boolean {
    return isPathWithinRoots(
      workspaceRoot,
      this.workspace?.getWorkspaceFolders() ?? [],
    );
  }

  private publishStartupUpdate(update: SessionChildStartupUpdate): void {
    const workspaceRoot =
      update.kind === 'changed'
        ? update.row.workspaceRoot
        : update.workspaceRoot;
    if (!this.isOpenWorkspacePath(workspaceRoot)) return;
    void this.webviewManager
      ?.broadcastMessage(MESSAGE_TYPES.AGENT_SESSION_STARTUP_CHANGED, update)
      .catch((error: unknown) =>
        this.logger.warn('Failed to deliver session startup update', { error }),
      );
  }

  /**
   * `chat:queued-*` (TASK_2026_884): the held follow-ups of one tab's session.
   * The coordinator refuses a tab that does not own the session; a provider
   * without the optional queue operations answers empty / false / UNSUPPORTED.
   */
  private registerFollowUpQueue(): void {
    this.wire<ChatQueuedListParams, ChatQueuedListResult>(
      'chat:queued-list',
      'registerChatQueuedList',
      async (params) => {
        ChatQueuedListParamsSchema.parse(params);
        const routed = await this.botRouter.route(
          'chat:queued-list',
          {
            sessionId: params.sessionId,
            tabId: params.tabId,
          },
          params,
          currentRpcSource(),
        );
        if (routed.kind === 'handled') return routed.result;
        if (!this.followUpQueue) return { items: [] };
        if (params.abandonPending && params.clientMessageId) {
          this.followUpQueue.abandonPending(
            params.sessionId,
            params.tabId,
            params.clientMessageId,
          );
        }
        return {
          items: params.clientMessageId
            ? []
            : this.followUpQueue.list(params.sessionId, params.tabId),
          ...(params.clientMessageId
            ? {
                receipt: this.followUpQueue.receipt(
                  params.sessionId,
                  params.tabId,
                  params.clientMessageId,
                ),
              }
            : {}),
          ...(params.clientMessageId
            ? {
                receiptErrorCode: this.followUpQueue.receiptErrorCode(
                  params.sessionId,
                  params.tabId,
                  params.clientMessageId,
                ),
              }
            : {}),
          ...(params.clientMessageId
            ? {
                receiptCommitted:
                  this.followUpQueue.receipt(
                    params.sessionId,
                    params.tabId,
                    params.clientMessageId,
                  ) === 'pending' &&
                  this.followUpQueue.isCommitted(
                    params.sessionId,
                    params.clientMessageId,
                  ),
              }
            : {}),
        };
      },
    );
    this.wire<ChatQueuedWithdrawParams, ChatQueuedWithdrawResult>(
      'chat:queued-withdraw',
      'registerChatQueuedWithdraw',
      async (params) => {
        ChatQueuedItemParamsSchema.parse(params);
        const routed = await this.botRouter.route(
          'chat:queued-withdraw',
          {
            sessionId: params.sessionId,
            tabId: params.tabId,
          },
          params,
          currentRpcSource(),
        );
        if (routed.kind === 'handled') return routed.result;
        if (!this.followUpQueue) return { withdrawn: false };
        return {
          withdrawn: await this.followUpQueue.withdraw(
            params.sessionId,
            params.tabId,
            params.clientMessageId,
          ),
        };
      },
    );
    this.wire<ChatQueuedSteerParams, ChatQueuedSteerResult>(
      'chat:queued-steer',
      'registerChatQueuedSteer',
      async (params) => {
        ChatQueuedItemParamsSchema.parse(params);
        const routed = await this.botRouter.route(
          'chat:queued-steer',
          {
            sessionId: params.sessionId,
            tabId: params.tabId,
          },
          params,
          currentRpcSource(),
        );
        if (routed.kind === 'handled') return routed.result;
        if (!this.followUpQueue) return { ok: false, code: 'UNSUPPORTED' };
        return this.followUpQueue.steer(
          params.sessionId,
          params.tabId,
          params.clientMessageId,
        );
      },
    );
  }
}
