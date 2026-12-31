/**
 * Composes the engine of remote chat turns from the services of a running
 * worker: the SDK admission owns the process, the chat session service opens
 * the exact turn, and the permission handler settles its prompts.
 *
 * Nothing composes this in production yet. The worker keeps protocol profile 1
 * until a caller passes `createRemoteEngine` as `ServeOptions.remoteEngine`.
 */
import { createHash } from 'node:crypto';
import type {
  RemoteAdmissionWiring,
  RemoteQueryBinding,
  SdkAgentAdapter,
  SdkPermissionHandler,
} from '@ptah-extension/agent-sdk';
import type { SessionId } from '@ptah-extension/shared';
import type {
  Card,
  Catalog,
  Picked,
  Scope,
} from '@ptah-extension/worker-protocol';
import type {
  EnginePort,
  WorkspaceRegistry,
} from '@ptah-extension/worker-runtime';
import type { DependencyContainer } from 'tsyringe';
import type { HostEngine } from './work-watch';

export type ComposeEngine = (
  prepare: EnginePort['prepare'],
  recover: EnginePort['recover'],
) => EnginePort;
/** The real models of one workspace. A client can pick only from these. */
export type Models = (scope: Scope) => Promise<Catalog>;

export const composeEngine: ComposeEngine = (prepare, recover) => ({
  prepare,
  recover,
});

/** The part of the chat session service that opens a worker turn. */
export interface WorkerTurnOpener {
  openWorkerTurn(params: {
    readonly tabId: string;
    readonly sessionId: SessionId | null;
    readonly workspacePath: string;
    readonly settings: Picked;
    readonly binding: RemoteQueryBinding;
    readonly signal: AbortSignal;
  }): Promise<void>;
}

/** This machine's own model and permission choices, read again on each call. */
export interface WorkerDefaults {
  workerTurnCatalog(
    workspacePath: string,
  ): Promise<Pick<Catalog, 'defaultModel'> & { readonly models: unknown }>;
  effectivePermissionLevel(): Picked['mode'];
}

export interface RemoteEngineDeps {
  readonly chat: WorkerTurnOpener;
  readonly defaults: WorkerDefaults;
  readonly sdk: Pick<
    SdkAgentAdapter,
    'sendMessageToSession' | 'setSessionPermissionLevel' | 'interruptSession'
  >;
  readonly permissions: Pick<
    SdkPermissionHandler,
    'openRemotePrompts' | 'cleanupPendingPermissions'
  >;
  readonly spawner: RemoteAdmissionWiring['spawner'];
  readonly registry: Pick<WorkspaceRegistry, 'list'>;
  /** Receives fixed text and an error name, never an error message. */
  readonly log: (line: string) => void;
  /** The process table. Only tests replace it. */
  readonly host?: RemoteAdmissionWiring['host'];
}

/** What a running worker gives to the composition. */
export interface RemoteEngineHost {
  readonly container: Pick<DependencyContainer, 'resolve'>;
  readonly registry: RemoteEngineDeps['registry'];
  readonly log: RemoteEngineDeps['log'];
}
export type ComposeHostEngine = (
  host: RemoteEngineHost,
) => HostEngine | Promise<HostEngine>;

/**
 * A safe integer that changes with the catalog and equals itself after a
 * restart, so a client keeps a pick that is still valid. It is no counter.
 */
function revisionOf(content: unknown): number {
  const digest = createHash('sha256').update(JSON.stringify(content));
  return parseInt(digest.digest('hex').slice(0, 12), 16);
}

export async function buildRemoteEngine(
  deps: RemoteEngineDeps,
): Promise<HostEngine> {
  const { createRemoteAdmission, decideRemoteEdit } =
    await import('@ptah-extension/agent-sdk');
  const { CatalogSchema } = await import('@ptah-extension/worker-protocol');

  const report = (error: unknown): void =>
    deps.log(
      `[ptah-worker] remote engine error: ${error instanceof Error ? error.name : 'unknown'}`,
    );
  const pathOf = (workspaceId: string): string => {
    const workspace = deps.registry
      .list()
      .find((item) => item.workspaceId === workspaceId);
    if (!workspace) throw new Error('Unknown workspace');
    return workspace.path;
  };
  const models: Models = async ({ workspaceId }) => {
    const content = await deps.defaults.workerTurnCatalog(pathOf(workspaceId));
    return CatalogSchema.parse({ revision: revisionOf(content), ...content });
  };
  /** A turn of an old client names no settings: this machine's choices apply. */
  const legacySettings: HostEngine['legacySettings'] = async (workspaceId) => {
    const catalog = await models({ workspaceId });
    const model = catalog.models.find(({ id }) => id === catalog.defaultModel);
    if (!model) throw new Error('This worker has no usable default model');
    return {
      // Read last, so a change during the catalog read still applies.
      mode: deps.defaults.effectivePermissionLevel(),
      model: model.id,
      effort: model.defaultEffort,
      catalogRevision: catalog.revision,
    };
  };

  // The prompts of the open work items, so an overflow can settle its card.
  type Prompts = ReturnType<
    RemoteEngineDeps['permissions']['openRemotePrompts']
  >;
  interface OpenTurn {
    readonly prompts: Prompts;
    /** Questions that the host refused while it received them. */
    readonly refused: Set<Card['requestId']>;
  }
  const open = new Map<string, OpenTurn>();
  /** A late cleanup must not remove the prompts of a later turn on the tab. */
  const release = (tabId: string, turn: OpenTurn | undefined): void => {
    if (open.get(tabId) === turn) open.delete(tabId);
  };

  const admission = createRemoteAdmission({
    open: async (input, settings, binding, signal) => {
      const tab = input.tabId as string as SessionId;
      const turn = open.get(input.tabId);
      await deps.chat.openWorkerTurn({
        tabId: input.tabId,
        sessionId: input.sessionId as string as SessionId | null,
        workspacePath: pathOf(input.ref.workspaceId),
        settings,
        binding,
        signal,
      });
      return {
        send: (text) =>
          deps.sdk.sendMessageToSession(tab, text, {
            admission: 'require-idle',
          }),
        setMode: (mode) => deps.sdk.setSessionPermissionLevel(tab, mode),
        abort: async () => {
          try {
            await deps.sdk.interruptSession(tab, 'user-stop');
          } finally {
            // A natural end never calls `cancel`, so this also ends the entry.
            release(input.tabId, turn);
            // A query that ended by itself has no teardown left to run this.
            deps.permissions.cleanupPendingPermissions(tab);
          }
        },
      };
    },
    defaults: async (input) => {
      if (input.profile !== 1)
        throw new Error('This turn must name its settings');
      return legacySettings(input.ref.workspaceId);
    },
    prompts: (input, emit) => {
      const refused: OpenTurn['refused'] = new Set();
      const prompts = deps.permissions.openRemotePrompts(
        input,
        async (item) => {
          await emit(item);
          // A card that was not delivered ends alone, so the others stay open.
          if ('requestId' in item && refused.delete(item.requestId))
            throw new Error('The host refused this question');
        },
      );
      const turn: OpenTurn = { prompts, refused };
      open.set(input.tabId, turn);
      return {
        answer: (requestId, value, by) => prompts.answer(requestId, value, by),
        setQuestionWait: (ms) => prompts.setQuestionWait(ms),
        cancel: async (reason) => {
          await prompts.cancel(reason);
          release(input.tabId, turn);
        },
      };
    },
    decideEdit: decideRemoteEdit,
    spawner: deps.spawner,
    onError: report,
    ...(deps.host ? { host: deps.host } : {}),
  });

  return {
    port: composeEngine(
      (input, emit) => admission.prepare(input, emit),
      (owner) => admission.recover(owner),
    ),
    catalog: (workspaceId) => models({ workspaceId }),
    legacySettings,
    denyOverflow: (input, card) => {
      const { workId } = input.ref;
      const turn = open.get(input.tabId);
      if (!turn) return;
      if (card.kind === 'question') {
        // A question takes no denial. The host calls this while it receives
        // the card, so the delivery fails and only this question closes.
        turn.refused.add(card.requestId);
        return;
      }
      const reason = 'Too many prompts wait before the session has an ID.';
      // degradation-audit: reported - `report` logs the error name to the worker log.
      void turn.prompts
        .answer(
          card.requestId,
          { decision: 'deny', reason },
          { operationId: workId, actorKey: workId, displayName: 'Worker' },
        )
        .catch(report);
    },
  };
}

/** The composition for `ServeOptions.remoteEngine`. No production caller yet. */
export const createRemoteEngine: ComposeHostEngine = async ({
  container,
  registry,
  log,
}) => {
  const { SDK_TOKENS } = await import('@ptah-extension/agent-sdk');
  const { CHAT_TOKENS, ConfigRpcHandlers } =
    await import('@ptah-extension/rpc-handlers');
  return buildRemoteEngine({
    chat: container.resolve(CHAT_TOKENS.SESSION),
    defaults: container.resolve(ConfigRpcHandlers),
    sdk: container.resolve(SDK_TOKENS.SDK_AGENT_ADAPTER),
    permissions: container.resolve(SDK_TOKENS.SDK_PERMISSION_HANDLER),
    spawner: container.resolve(SDK_TOKENS.SDK_PROCESS_SPAWNER),
    registry,
    log,
  });
};
