/**
 * Session handoff chain RPC handler (TASK_2026_876, plan component 5).
 *
 * Method:
 *   - session:handoffChain - every session in the handoff chain that
 *     contains `sessionId`, root first, each with its metadata name.
 *
 * Every host serves the method (`requires: []`). The chain port and the
 * metadata store are optional injections, so a host without them answers
 * `{ sessions: [] }` instead of hiding the method. An empty chain is an empty
 * list, not an error. A metadata read that throws is logged and that entry's
 * label is `null`; the rest of the chain is still returned.
 */
import { injectable, inject } from 'tsyringe';
import { resolve } from 'node:path';
import { TOKENS, RpcUserError } from '@ptah-extension/vscode-core';
import type {
  Logger,
  RpcHandler,
  SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  type SessionMetadata,
  type SessionMetadataStore,
  type SessionLifecycleManager,
  type SessionTurnStateRegistry,
} from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  hasUndeliveredWakingCompletion,
  SessionChildRegistry,
  type AgentProcessManager,
  type ISessionHandoff,
  type ISessionHandoffChain,
} from '@ptah-extension/cli-agent-runtime';
import {
  PLATFORM_TOKENS,
  type LiveChatSessionResolver,
} from '@ptah-extension/platform-core';
import type {
  RpcMethodName,
  RpcMethodResult,
  SessionHandoffChainEntry,
  SessionHandoffChainParams,
  SessionHandoffChainResult,
} from '@ptah-extension/shared';
import {
  SessionHandoffChainParamsSchema,
  SessionHandoffStatusParamsSchema,
} from './session-handoff-rpc.schema';
import { CHAT_TOKENS } from '../chat/tokens';
import type { ChatStreamBroadcaster } from '../chat/streaming/chat-stream-broadcaster.service';

type HandoffStatusParams = { sessionId: string; tabId: string };
type WorkStatus = RpcMethodResult<'session:handoffWorkStatus'>;
type HandoffStatusResult = RpcMethodResult<'session:handoffStatus'>;
type WorkGroup = NonNullable<WorkStatus['work']>[number];
type WorkItem = NonNullable<WorkGroup['items']>[number];

function workItem(id: string, ...parts: (string | undefined)[]): WorkItem {
  const label =
    parts
      .map((part) => part?.trim().split(/[\r\n]/, 1)[0])
      .filter(Boolean)
      .join(': ') || id;
  const chars = Array.from(label);
  return {
    id,
    label: chars.length > 60 ? chars.slice(0, 59).join('') + '…' : label,
  };
}
type WorkSources = {
  lifecycle?: Pick<SessionLifecycleManager, 'find'>;
  turns?: Pick<SessionTurnStateRegistry, 'get'>;
  subagents?: Pick<
    SubagentRegistryService,
    'recheckBackground' | 'getRunningBySession' | 'getBackgroundAgents'
  >;
  stream?: Pick<ChatStreamBroadcaster, 'isStreaming'>;
  lanes?: Pick<AgentProcessManager, 'listTrackedAgents'>;
  runtime?: LiveChatSessionResolver;
  children?: Pick<SessionChildRegistry, 'childrenOf'>;
};

/** Shared by the advisory and the slash route, before a query can be replaced. */
export function readHandoffWorkStatus(
  { tabId, sessionId }: HandoffStatusParams,
  sources: WorkSources,
): WorkStatus {
  try {
    const owners = [...new Set([sessionId, tabId])];
    const record = sources.lifecycle?.find(tabId);
    const bySession = sources.lifecycle?.find(sessionId);
    if (
      record !== bySession ||
      (record && (record.tabId !== tabId || record.realSessionId !== sessionId))
    ) {
      return { state: 'unknown' };
    }

    const work: WorkGroup[] = [];
    const add = (kind: WorkGroup['kind'], entries: readonly WorkItem[]) => {
      const unique = new Map(entries.map((item) => [item.id, item]));
      if (unique.size)
        work.push({
          kind,
          ids: [...unique.keys()],
          items: [...unique.values()],
        });
    };
    const turn = sources.turns?.get(sessionId);
    const descriptions = new Map(
      turn?.backgroundTasks.map((task) => [task.id, task.description]),
    );
    if (sources.subagents) {
      const registry = sources.subagents;
      for (const id of owners) registry.recheckBackground(id);
      add(
        'subagent',
        owners
          .flatMap((id) => [
            ...registry.getRunningBySession(id),
            ...registry.getBackgroundAgents(id),
          ])
          .map((agent) =>
            workItem(
              agent.toolCallId,
              agent.agentType,
              descriptions.get(agent.taskId ?? agent.agentId) ||
                agent.teammateName,
            ),
          ),
      );
    }
    const lanes = sources.lanes?.listTrackedAgents();
    add(
      'lane',
      (lanes ?? [])
        .filter(
          (lane) =>
            (lane.status === 'starting' || lane.status === 'running') &&
            !!lane.parentSessionId &&
            owners.includes(lane.parentSessionId),
        )
        .map((lane) =>
          workItem(
            lane.agentId,
            lane.ptahCliName || lane.displayName || lane.role || lane.cli,
            lane.task,
          ),
        ),
    );
    add(
      'child',
      (sources.children?.childrenOf(owners) ?? [])
        .filter(
          (child) =>
            !child.terminalStatus || hasUndeliveredWakingCompletion(child),
        )
        .map((child) => workItem(child.childSessionId, child.label)),
    );

    let queryQuiet: boolean;
    if (record?.query) {
      const hold = record.activityHold;
      const turnOpen = hold && 'isTurnOpen' in hold && hold.isTurnOpen === true;
      if (
        record.turnInFlight ||
        record.messageQueue.length ||
        record.awaitingEcho ||
        record.promotingFollowUpId ||
        turnOpen ||
        turn?.phase === 'generating'
      ) {
        add('turn', [workItem('current turn')]);
      }
      add(
        'background-task',
        turn?.backgroundTasks.map((task) =>
          workItem(task.id, task.description),
        ) ?? [],
      );
      const liveWork = hold?.readLiveWork?.({ includeWakeups: false });
      const knownIds = new Set(work.flatMap((group) => group.ids));
      add(
        'sdk-work',
        (liveWork ?? [])
          .filter((id) => !knownIds.has(id))
          .map((id) =>
            workItem(id, descriptions.get(id) || `background tool ${id}`),
          ),
      );
      const attached = owners.some((id) => sources.stream?.isStreaming(id));
      queryQuiet =
        attached &&
        !record.ending &&
        !record.abortController.signal.aborted &&
        (turn?.phase === 'idle' || turn?.phase === 'sleeping') &&
        liveWork !== undefined;
    } else {
      // Native sessions do not create an SDK query. A resumed tab can also
      // have no query while its tracked lanes and children are still live.
      const resolved = sources.runtime?.resolve(tabId);
      if (
        resolved?.kind === 'ambiguous' ||
        (resolved?.kind === 'resolved' &&
          (resolved.session.sessionId !== sessionId ||
            (resolved.session.tabId ?? resolved.session.sessionId) !== tabId))
      ) {
        return { state: 'unknown' };
      }
      const native =
        resolved?.kind === 'resolved' &&
        resolved.session.runtime !== 'claude-sdk';
      if (native && turn?.phase === 'generating') {
        add('turn', [workItem('current turn')]);
      }
      queryQuiet = !record?.ending && (!!sources.lifecycle || native);
    }
    if (work.length) return { state: 'busy', work };
    return {
      state: queryQuiet && sources.subagents && lanes ? 'quiet' : 'unknown',
    };
  } catch {
    return { state: 'unknown' };
  }
}
const UNAVAILABLE: HandoffStatusResult = {
  state: 'unavailable',
  successorSessionId: null,
};

const LOG_PREFIX = '[SessionHandoffChain]';

const EMPTY: SessionHandoffChainResult = { sessions: [] };

@injectable()
export class SessionHandoffChainRpcHandlers {
  /** RPC methods owned by this handler (manifest coverage invariant). */
  static readonly METHODS = [
    'session:handoffChain',
    'session:handoffStatus',
    'session:handoffWorkStatus',
  ] as const satisfies readonly RpcMethodName[];

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    /** Registered by cli-agent-runtime. Absent: every call answers `[]`. */
    @inject(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF_CHAIN, {
      isOptional: true,
    })
    private readonly chain?: ISessionHandoffChain,
    /** Absent: every label is `null` and the single-store read is used. */
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE, { isOptional: true })
    private readonly metadataStore?: SessionMetadataStore,
    @inject(CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF, { isOptional: true })
    private readonly handoff?: ISessionHandoff,
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, { isOptional: true })
    private readonly lifecycle?: SessionLifecycleManager,
    @inject(SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY, { isOptional: true })
    private readonly turns?: SessionTurnStateRegistry,
    @inject(TOKENS.SUBAGENT_REGISTRY_SERVICE, { isOptional: true })
    private readonly subagents?: SubagentRegistryService,
    @inject(CHAT_TOKENS.STREAM_BROADCASTER, { isOptional: true })
    private readonly stream?: ChatStreamBroadcaster,
    @inject(TOKENS.AGENT_PROCESS_MANAGER, { isOptional: true })
    private readonly lanes?: Pick<AgentProcessManager, 'listTrackedAgents'>,
    @inject(PLATFORM_TOKENS.LIVE_CHAT_SESSION_RESOLVER, { isOptional: true })
    private readonly runtime?: LiveChatSessionResolver,
    @inject(SessionChildRegistry, { isOptional: true })
    private readonly children?: SessionChildRegistry,
  ) {}

  register(): void {
    this.rpcHandler.registerMethod<
      SessionHandoffChainParams,
      SessionHandoffChainResult
    >('session:handoffChain', (params) => this.handoffChain(params));
    this.rpcHandler.registerMethod<HandoffStatusParams, HandoffStatusResult>(
      'session:handoffStatus',
      (params) => this.handoffStatus(params),
    );
    this.rpcHandler.registerMethod<HandoffStatusParams, WorkStatus>(
      'session:handoffWorkStatus',
      async (params) => this.handoffWorkStatus(params),
    );

    this.logger.debug('Session handoff chain RPC handlers registered', {
      methods: [...SessionHandoffChainRpcHandlers.METHODS],
    });
  }

  private handoffWorkStatus(params: unknown): WorkStatus {
    const parsed = SessionHandoffStatusParamsSchema.safeParse(params);
    if (!parsed.success) {
      throw new RpcUserError(
        'Invalid session:handoffWorkStatus params',
        'INVALID_PARAMS',
      );
    }
    return readHandoffWorkStatus(parsed.data, {
      lifecycle: this.lifecycle,
      turns: this.turns,
      subagents: this.subagents,
      stream: this.stream,
      lanes: this.lanes,
      runtime: this.runtime,
      children: this.children,
    });
  }

  private async handoffStatus(params: unknown): Promise<HandoffStatusResult> {
    const parsed = SessionHandoffStatusParamsSchema.safeParse(params);
    if (!parsed.success) {
      throw new RpcUserError(
        'Invalid session:handoffStatus params (sessionId, tabId)',
        'INVALID_PARAMS',
      );
    }

    const { sessionId, tabId } = parsed.data;
    const metadata = await this.loadMetadata(sessionId);
    const workspaceId = metadata?.workspaceId?.trim();
    const workspaceRoot = workspaceId ? resolve(workspaceId) : undefined;
    if (!workspaceRoot || !this.handoff) return UNAVAILABLE;

    try {
      return await this.handoff.status({
        sessionId,
        tabId,
        workspaceRoot,
      });
    } catch (error: unknown) {
      this.logger.error(
        `${LOG_PREFIX} status read failed for ${sessionId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return UNAVAILABLE;
    }
  }

  private async handoffChain(
    params: unknown,
  ): Promise<SessionHandoffChainResult> {
    const parsed = SessionHandoffChainParamsSchema.safeParse(params);
    if (!parsed.success) {
      throw new RpcUserError(
        'Invalid session:handoffChain params (sessionId)',
        'INVALID_PARAMS',
      );
    }
    const chain = this.chain;
    if (!chain) return EMPTY;

    const { sessionId } = parsed.data;
    const requested = await this.loadMetadata(sessionId);
    const workspacePath = requested?.workspaceId || undefined;

    let ids: readonly string[];
    try {
      ids = await chain.read(sessionId, workspacePath);
    } catch (error: unknown) {
      // The port documents `read` as never throwing; keep the RPC total.
      this.logger.error(
        `${LOG_PREFIX} chain read failed`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return EMPTY;
    }
    if (ids.length === 0) return EMPTY;

    const sessions = await Promise.all(
      ids.map(async (id): Promise<SessionHandoffChainEntry> => {
        const metadata =
          id === sessionId ? requested : await this.loadMetadata(id);
        return { sessionId: id, label: metadata?.name || null };
      }),
    );
    return { sessions };
  }

  /** One metadata row, or `null` when it is missing or the read throws. */
  private async loadMetadata(
    sessionId: string,
  ): Promise<SessionMetadata | null> {
    if (!this.metadataStore) return null;
    try {
      return await this.metadataStore.get(sessionId);
    } catch (error: unknown) {
      this.logger.error(
        `${LOG_PREFIX} metadata read failed for ${sessionId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return null;
    }
  }
}
