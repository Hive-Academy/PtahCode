import { randomUUID } from 'node:crypto';
import { SlashCommandInterceptor } from '@ptah-extension/agent-sdk';
import {
  BotDomainError,
  type BotConversationService,
} from '@ptah-extension/bots';
import {
  SessionId,
  type BotConversation,
  type ChatAbortParams,
  type ChatAbortResult,
  type ChatCarryOverCheckParams,
  type ChatCarryOverParams,
  type ChatContinueParams,
  type ChatContinueResult,
  type ChatQueuedListParams,
  type ChatQueuedListResult,
  type ChatQueuedSteerParams,
  type ChatQueuedSteerResult,
  type ChatQueuedWithdrawParams,
  type ChatQueuedWithdrawResult,
  type ChatResumeParams,
  type ChatResumeResult,
  type ChatStartParams,
  parseRpcUserErrorCode,
  type BotRun,
  type BotRunChannel,
  type RpcMethodName,
  type RpcMethodRegistry,
  type RpcUserErrorCode,
} from '@ptah-extension/shared';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import type { ChatHistoryReadService } from '../chat/session/chat-history-read.service';
import type { BotConversationRpcSource } from '../handlers/bots-rpc.handlers';
import type { GuardSource } from '../remote-access/rpc-caller-context';
import {
  BOT_SESSION_OWNED_MESSAGE,
  type BotOwnershipCheckIds,
  type BotOwnershipInspection,
  type BotSessionOwnershipGuard,
} from './bot-session-ownership.guard';

export const BOT_CHAT_COMMAND_ROUTER_TOKEN = Symbol.for(
  'PtahBotChatCommandRouter',
);

/**
 * How a session- or tab-scoped RPC method treats a bot session.
 *
 * - `routed`: the router answers it from the bot conversation service.
 * - `read`: read only; the handler runs unchanged for a bot session.
 * - `refused`: refused for a bot session (`BOT_SESSION_OWNED`).
 * - `unchanged`: the handler keeps its own rule; it starts no bot turn and
 *   changes no bot identity (input still passes the send-seam admission, I4).
 * - `no-op`: renderer bookkeeping only; the bot keeps working.
 */
export type BotMethodClass =
  'routed' | 'read' | 'refused' | 'unchanged' | 'no-op';

type SessionOrTabKey = 'sessionId' | 'tabId';
type TakesSessionOrTab<P> = P extends unknown
  ? [Extract<keyof P, SessionOrTabKey>] extends [never]
    ? false
    : true
  : never;

/** Every registered RPC method whose params carry a `sessionId` or `tabId`. */
export type BotSessionScopedRpcMethod = {
  [K in RpcMethodName]: true extends TakesSessionOrTab<
    RpcMethodRegistry[K]['params']
  >
    ? K
    : never;
}[RpcMethodName];

/**
 * Class of each session- or tab-scoped RPC method (G25 command table). The
 * type requires every method of {@link BotSessionScopedRpcMethod}, so a new
 * method without a class fails the type check; the spec checks it again
 * against the shared registry at run time.
 */
export const BOT_CHAT_METHOD_CLASSES = {
  'chat:continue': 'routed',
  'chat:resume': 'routed',
  'chat:abort': 'routed',
  'chat:queued-list': 'routed',
  'chat:queued-steer': 'routed',
  'chat:queued-withdraw': 'routed',
  'chat:start': 'refused',
  'chat:carry-over': 'refused',
  'chat:carry-over-check': 'refused',
  'session:forkSession': 'refused',
  'session:rewindFiles': 'refused',
  'session:rename': 'refused',
  'config:model-switch': 'refused',
  'config:autopilot-toggle': 'refused',
  'config:effort-set': 'refused',
  'peerSession:send': 'refused',
  'session:delete': 'unchanged',
  'chat:tab-closed': 'no-op',
  'chat:history-page': 'read',
  'chat:pending-questions': 'read',
  'chat:running-agents': 'read',
  'chat:subagent-query': 'read',
  'agent:backgroundList': 'read',
  'config:autopilot-get': 'read',
  'session:load': 'read',
  'session:status': 'read',
  'session:validate': 'read',
  'session:cli-sessions': 'read',
  'session:cli-output-page': 'read',
  'session:getOrganization': 'read',
  'session:handoffChain': 'read',
  'session:handoffStatus': 'read',
  'session:handoffWorkStatus': 'read',
  'subagent:history-page': 'read',
  'artifacts:list': 'read',
  'autocomplete:commands': 'read',
  'git:turnChangeSets': 'read',
  'knowledge:getBinding': 'read',
  'knowledge:listDecisionStates': 'read',
  'knowledge:search': 'read',
  'memory:graph': 'read',
  'plugins:get-config': 'read',
  'harness:get-proposal': 'read',
  'usage:getDimensionTotals': 'read',
  'chat:dismiss-resumable-subagents': 'unchanged',
  'session:addPrLink': 'unchanged',
  'session:removePrLink': 'unchanged',
  'session:linkTask': 'unchanged',
  'session:unlinkTask': 'unchanged',
  'session:setOrganization': 'unchanged',
  'knowledge:setBinding': 'unchanged',
  'knowledge:setDecisionState': 'unchanged',
  'memory:runNow': 'unchanged',
  'space:bindSession': 'unchanged',
  'subagent:background': 'refused',
  'subagent:send-message': 'unchanged',
  'subagent:stop': 'unchanged',
  'displayWindow:action': 'unchanged',
  'displayWindow:publishState': 'unchanged',
  'gitWindow:setMode': 'unchanged',
  'agent:e2eSeedPermission': 'unchanged',
  'machines:permission.respond': 'unchanged',
  'machines:session.attach': 'unchanged',
  'machines:session.continue': 'unchanged',
  'machines:session.detach': 'unchanged',
  'machines:session.replay': 'unchanged',
  'machines:session.stop': 'unchanged',
} as const satisfies Record<BotSessionScopedRpcMethod, BotMethodClass>;

/** Chat methods whose handler asks the router before it runs. */
export interface BotRoutedParams {
  'chat:start': ChatStartParams;
  'chat:continue': ChatContinueParams;
  'chat:resume': ChatResumeParams;
  'chat:abort': ChatAbortParams;
  'chat:queued-list': ChatQueuedListParams;
  'chat:queued-steer': ChatQueuedSteerParams;
  'chat:queued-withdraw': ChatQueuedWithdrawParams;
  'chat:carry-over-check': ChatCarryOverCheckParams;
  'chat:carry-over': ChatCarryOverParams;
}

/** Result the router makes for a bot session; `never` = always refused. */
export interface BotRoutedResults {
  'chat:start': never;
  'chat:continue': ChatContinueResult;
  'chat:resume': ChatResumeResult;
  'chat:abort': ChatAbortResult;
  'chat:queued-list': ChatQueuedListResult;
  'chat:queued-steer': ChatQueuedSteerResult;
  'chat:queued-withdraw': ChatQueuedWithdrawResult;
  'chat:carry-over-check': never;
  'chat:carry-over': never;
}

export type BotRoutedMethod = keyof BotRoutedParams;

export type BotChatRouteResult<M extends BotRoutedMethod> =
  | {
      readonly kind: 'ordinary';
      /** `chat:start` only: bot stores were down; a fresh tab is allowed. */
      readonly degradedFreshStart?: { readonly reason?: string };
    }
  | { readonly kind: 'handled'; readonly result: BotRoutedResults[M] };

type BotRoutedRequest = {
  [M in BotRoutedMethod]: {
    readonly method: M;
    readonly params: BotRoutedParams[M];
  };
}[BotRoutedMethod];

/** The bot conversation operations the router calls. */
export type BotChatConversationPort = Pick<
  BotConversationService,
  'message' | 'stop' | 'status' | 'rollover' | 'withdraw' | 'promoteToSteer'
>;

export interface BotChatCommandRouterDependencies {
  readonly ownership: Pick<
    BotSessionOwnershipGuard,
    'inspectOwnership' | 'assertCanStartOrdinaryChat'
  >;
  /** Request-time resolution: the bot stores are lazy in both hosts. */
  readonly resolveConversation: () => BotChatConversationPort;
  readonly resolveHistory: () => Pick<ChatHistoryReadService, 'readForResume'>;
  readonly logger: Pick<Logger, 'error'>;
  readonly newId?: () => string;
  /**
   * Run source of this host composition (default `ui`). The channel follows
   * `bots:message`: the CLI records `cli`; the desktop records `tab`, or
   * `voice` for a voice send.
   */
  readonly source?: BotConversationRpcSource;
}

type BotScope = {
  readonly botId: string;
  readonly workspaceRoot: string;
  readonly linkKind: 'direct' | 'delegation';
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ROLLOVER_COMMAND = '/rollover';
const POLICY_UNAVAILABLE_MESSAGE =
  'Bot session ownership could not be verified.';
const REMOTE_REFUSED_MESSAGE =
  'Bot conversations can be used on the host only.';
// Neutral on purpose: the run record cannot tell a refused start or send from
// a turn that was sent and ended before `message()` read it back.
const RUN_NOT_COMPLETED_MESSAGE = 'The bot message did not complete.';
const REQUEST_FAILED_MESSAGE = 'Bot request failed.';
/** Run states that mean the message ended without a turn the tab can wait on. */
const ENDED_AT_DISPATCH: ReadonlySet<BotRun['state']> = new Set([
  'failed',
  'stopped',
  'cancelled',
  'interrupted',
]);

/** The run was answered: by its own turn, or by the turn it was steered into. */
const ANSWERED: ReadonlySet<BotRun['state']> = new Set([
  'completed',
  'steered',
]);

function owned(message = BOT_SESSION_OWNED_MESSAGE): RpcUserError {
  return new RpcUserError(message, 'BOT_SESSION_OWNED');
}

function policyUnavailable(): RpcUserError {
  return new RpcUserError(POLICY_UNAVAILABLE_MESSAGE, 'BOT_POLICY_UNAVAILABLE');
}

function toSessionId(value: string | null | undefined): SessionId | undefined {
  return value && SessionId.validate(value) ? SessionId.from(value) : undefined;
}

/**
 * Chat command router for bot sessions (G25 command table).
 *
 * Each guarded chat handler asks `route` first. An ordinary session answers
 * `ordinary` and the handler runs as before. A bot session is answered from
 * the bot conversation service or refused. Identity comes only from the
 * backend stores through the ownership guard (I2); a store that cannot answer
 * fails closed with `BOT_POLICY_UNAVAILABLE` (I3). No path here starts a model
 * turn by itself: a send becomes a queued bot run that the pump dispatches (I1).
 */
export class BotChatCommandRouter {
  private readonly newId: () => string;
  private readonly source: BotConversationRpcSource;

  constructor(private readonly deps: BotChatCommandRouterDependencies) {
    this.newId = deps.newId ?? randomUUID;
    this.source = deps.source ?? 'ui';
  }

  async route<M extends BotRoutedMethod>(
    method: M,
    ids: BotOwnershipCheckIds,
    params: BotRoutedParams[M],
    source: GuardSource,
  ): Promise<BotChatRouteResult<M>> {
    // TypeScript cannot correlate `method` and `params` through the generic;
    // the pair is built once here and narrowed by `method` below.
    const request = { method, params } as BotRoutedRequest;
    return (await this.dispatch(request, ids, source)) as BotChatRouteResult<M>;
  }

  private async dispatch(
    request: BotRoutedRequest,
    ids: BotOwnershipCheckIds,
    source: GuardSource,
  ): Promise<BotChatRouteResult<BotRoutedMethod>> {
    if (request.method === 'chat:start') {
      const admission = await this.deps.ownership.assertCanStartOrdinaryChat({
        tabId: ids.tabId,
      });
      return admission.degradedFreshStart
        ? {
            kind: 'ordinary',
            degradedFreshStart: { reason: admission.reason },
          }
        : { kind: 'ordinary' };
    }

    const inspection = await this.deps.ownership.inspectOwnership(
      ids,
      request.method === 'chat:abort'
        ? { allowStartingOrdinaryTab: true }
        : undefined,
    );
    if (!inspection.owned) {
      if (inspection.unverified) throw policyUnavailable();
      return { kind: 'ordinary' };
    }

    // Routed commands stay host only until the phone phase (G25-5, Q3).
    if (source.kind === 'remote') {
      throw new RpcUserError(REMOTE_REFUSED_MESSAGE, 'REMOTE_FORBIDDEN');
    }
    if (BOT_CHAT_METHOD_CLASSES[request.method] === 'refused') {
      throw owned();
    }

    if (inspection.conflicting) throw owned();
    if (inspection.linkKind === 'unknown') {
      // Positive bot evidence without an active conversation link (e.g. a
      // bot's child session, or a stale tab whose link a rollover
      // superseded): nothing in a chat tab may drive it. Closing or resetting
      // such a tab only releases it and never reaches the bot service.
      if (
        request.method === 'chat:abort' &&
        this.isTabRelease(request.params)
      ) {
        return { kind: 'handled', result: { success: true } };
      }
      throw owned();
    }
    if (
      ids.tabId &&
      inspection.linkTabId &&
      ids.tabId.trim() !== inspection.linkTabId
    ) {
      // Only the bot tab of the link may drive it, never another tab.
      throw owned();
    }
    if (
      request.method === 'chat:abort' &&
      !this.isAbortRoutable(request.params)
    ) {
      // Carry-over, Spaces, command center, apps pages, workers and a
      // missing source never stop a bot run.
      throw owned('A bot conversation can only be stopped from its tab.');
    }

    const scope = this.resolveScope(inspection);
    const isWrite = this.isWrite(request);
    if (scope.linkKind === 'delegation' && isWrite) {
      // A delegated lane is controlled by the agent tools, never by the tab.
      throw owned();
    }

    try {
      return { kind: 'handled', result: await this.handle(request, scope) };
    } catch (error: unknown) {
      throw this.mapError(error, request.method);
    }
  }

  private resolveScope(inspection: BotOwnershipInspection): BotScope {
    if (!inspection.owned || inspection.linkKind === 'unknown') {
      throw policyUnavailable();
    }
    if (
      !inspection.botId ||
      !inspection.workspaceRoot ||
      !inspection.conversationId
    ) {
      throw policyUnavailable();
    }
    return {
      botId: inspection.botId,
      workspaceRoot: inspection.workspaceRoot,
      linkKind: inspection.linkKind,
    };
  }

  private isWrite(request: BotRoutedRequest): boolean {
    switch (request.method) {
      case 'chat:resume':
      case 'chat:queued-list':
        return false;
      case 'chat:abort':
        return !this.isTabRelease(request.params);
      default:
        return true;
    }
  }

  private isAbortRoutable(params: ChatAbortParams): boolean {
    return params.source === 'stop-button' || this.isTabRelease(params);
  }

  private isTabRelease(params: ChatAbortParams): boolean {
    return params.source === 'tab-close' || params.source === 'tab-reset';
  }

  private async handle(
    request: BotRoutedRequest,
    scope: BotScope,
  ): Promise<BotRoutedResults[BotRoutedMethod]> {
    const target = { botId: scope.botId, workspaceRoot: scope.workspaceRoot };
    switch (request.method) {
      case 'chat:continue':
        return this.handleContinue(request.params, target);
      case 'chat:resume':
        return this.handleResume(request.params, target);
      case 'chat:abort':
        return this.handleAbort(request.params, target);
      case 'chat:queued-list':
        return this.handleQueuedList(request.params, target);
      case 'chat:queued-steer':
        return this.handleQueuedSteer(request.params, target);
      case 'chat:queued-withdraw':
        return this.handleQueuedWithdraw(request.params, target);
      default:
        throw owned();
    }
  }

  private async handleContinue(
    params: ChatContinueParams,
    target: { botId: string; workspaceRoot: string },
  ): Promise<ChatContinueResult> {
    const prompt = params.prompt;
    if (SlashCommandInterceptor.isSlashCommand(prompt)) {
      if (prompt.trim() !== ROLLOVER_COMMAND) {
        throw new RpcUserError(
          'Only /rollover is available in a bot conversation.',
          'INVALID_PARAMS',
        );
      }
      const rolled = await this.deps.resolveConversation().rollover(target);
      return this.continueResult(rolled.conversation);
    }
    if (
      params.clientMessageId !== undefined &&
      !UUID_PATTERN.test(params.clientMessageId)
    ) {
      // A replacement id would turn each retry of the message into a new run.
      throw new RpcUserError(
        'The message id of a bot message must be a UUID.',
        'INVALID_PARAMS',
      );
    }
    const clientMessageId = params.clientMessageId ?? this.newId();
    // The bot service checks the files and images with the queued chat turn
    // bounds and keeps them with the run until the host accepts the turn.
    const sent = await this.deps.resolveConversation().message(
      {
        ...target,
        prompt,
        clientMessageId,
        mode: 'queue',
        ...(params.files?.length ? { files: params.files } : {}),
        ...(params.images?.length ? { images: params.images } : {}),
      },
      this.source,
      this.messageChannel(params.voice === true),
    );
    if (ENDED_AT_DISPATCH.has(sent.run.state)) {
      return this.notStartedResult(sent.run, sent.conversation);
    }
    if (ANSWERED.has(sent.run.state) && sent.conversation.activeRun === null) {
      // The retry of a message whose turn is over: nothing streams after this.
      return { ...this.continueResult(sent.conversation), settled: true };
    }
    const queued = sent.run.state === 'queued';
    return {
      ...this.continueResult(sent.conversation),
      queueState: queued ? 'queued' : 'admitted',
      ...(queued ? { queuedMessageId: sent.run.id } : {}),
    };
  }

  /** Same channel rule as `BotsRpcHandlers` for `bots:message`. */
  private messageChannel(voice: boolean): BotRunChannel {
    if (this.source === 'cli') return 'cli';
    return voice ? 'voice' : 'tab';
  }

  /**
   * The run ended at dispatch (host refused the start or send, or a stop won).
   * Only a fixed message and a known code cross RPC: `run.error` may hold a
   * raw host reason.
   */
  private notStartedResult(
    run: BotRun,
    conversation: BotConversation,
  ): ChatContinueResult {
    const errorCode: RpcUserErrorCode =
      parseRpcUserErrorCode(run.error) ??
      (run.state === 'failed'
        ? 'PROVIDER_SESSION_RUNTIME_FAILED'
        : 'SESSION_ENDED');
    const sessionId = toSessionId(conversation.activeLink?.sessionId);
    return {
      success: false,
      ...(sessionId ? { sessionId } : {}),
      error: RUN_NOT_COMPLETED_MESSAGE,
      errorCode,
    };
  }

  private continueResult(conversation: BotConversation): ChatContinueResult {
    const sessionId = toSessionId(conversation.activeLink?.sessionId);
    return { success: true, ...(sessionId ? { sessionId } : {}) };
  }

  /** History of the active link, read only: no activation and no turn. */
  private async handleResume(
    params: ChatResumeParams,
    target: { botId: string; workspaceRoot: string },
  ): Promise<ChatResumeResult> {
    const { conversation } = await this.deps
      .resolveConversation()
      .status(target);
    const sessionId = toSessionId(conversation?.activeLink?.sessionId);
    if (!sessionId) {
      return { success: true, events: [], stats: null, activated: false };
    }
    const history = await this.deps.resolveHistory().readForResume(sessionId, {
      includeBlockOwners: params.historyBlockOwners === true,
    });
    return {
      success: true,
      sessionId,
      events: history.events,
      stats: history.stats ?? null,
      activated: false,
    };
  }

  private async handleAbort(
    params: ChatAbortParams,
    target: { botId: string; workspaceRoot: string },
  ): Promise<ChatAbortResult> {
    // Closing or resetting the tab releases it; the bot keeps working.
    if (this.isTabRelease(params)) return { success: true };
    await this.deps.resolveConversation().stop(target);
    return { success: true };
  }

  private async handleQueuedList(
    params: ChatQueuedListParams,
    target: { botId: string; workspaceRoot: string },
  ): Promise<ChatQueuedListResult> {
    const { conversation } = await this.deps
      .resolveConversation()
      .status(target);
    const queued = conversation?.queued ?? [];
    if (params.clientMessageId) {
      const held = queued.some(
        (run) => run.clientMessageId === params.clientMessageId,
      );
      return { items: [], ...(held ? { receipt: 'queued' as const } : {}) };
    }
    // A bot tab names a held item by its run id.
    return {
      items: queued.map((run) => ({
        clientMessageId: run.id,
        content: run.prompt,
      })),
    };
  }

  private async handleQueuedSteer(
    params: ChatQueuedSteerParams,
    target: { botId: string; workspaceRoot: string },
  ): Promise<ChatQueuedSteerResult> {
    const runId = await this.resolveQueuedRunId(params.clientMessageId, target);
    if (!runId) return { ok: false, code: 'NOT_QUEUED' };
    const { promoted } = await this.deps
      .resolveConversation()
      .promoteToSteer({ ...target, runId });
    return promoted ? { ok: true } : { ok: false, code: 'NOT_QUEUED' };
  }

  private async handleQueuedWithdraw(
    params: ChatQueuedWithdrawParams,
    target: { botId: string; workspaceRoot: string },
  ): Promise<ChatQueuedWithdrawResult> {
    const runId = await this.resolveQueuedRunId(params.clientMessageId, target);
    if (!runId) return { withdrawn: false };
    const { withdrawn } = await this.deps
      .resolveConversation()
      .withdraw({ ...target, runId });
    return { withdrawn };
  }

  /**
   * Run id of a queued item of the target conversation only. The chat queue
   * names an item by the client message id it was sent with; the bot list
   * (`chat:queued-list`) names it by its run id. Both are accepted.
   * `undefined` when the conversation holds no such queued run.
   */
  private async resolveQueuedRunId(
    value: string,
    target: { botId: string; workspaceRoot: string },
  ): Promise<string | undefined> {
    if (!UUID_PATTERN.test(value)) {
      throw new RpcUserError(
        'A queued bot message is named by its run id or message id.',
        'BOT_RUN_REQUIRED',
      );
    }
    const { conversation } = await this.deps
      .resolveConversation()
      .status(target);
    const queued = conversation?.queued ?? [];
    const match =
      queued.find((run) => run.id === value) ??
      queued.find((run) => run.clientMessageId === value);
    return match?.id;
  }

  private mapError(error: unknown, method: BotRoutedMethod): Error {
    if (error instanceof RpcUserError) return error;
    if (error instanceof BotDomainError) {
      // Only fixed messages cross RPC: domain details may contain host paths.
      const message =
        error.code === 'PERSISTENCE_UNAVAILABLE'
          ? 'Bot storage is unavailable.'
          : error.code === 'PROVIDER_SESSION_UNAVAILABLE'
            ? 'Bot execution is unavailable.'
            : 'Bot request was refused.';
      return new RpcUserError(message, error.code);
    }
    // An unknown error (fs, parse or SQLite) can carry host paths or ids in
    // its message: log only references and send a fixed error. These are
    // storage or file failures, so the storage code fits better than policy.
    this.deps.logger.error('[BotChatCommandRouter] Bot chat command failed', {
      method,
      errorName: error instanceof Error ? error.name : typeof error,
    });
    return new RpcUserError(REQUEST_FAILED_MESSAGE, 'PERSISTENCE_UNAVAILABLE');
  }
}
