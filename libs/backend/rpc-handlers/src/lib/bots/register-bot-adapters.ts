import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  type SessionEndCallbackRegistry,
  type SessionHistoryRouter,
  type SessionIdResolvedCallbackRegistry,
  type SessionLifecycleManager,
  type SessionMetadataStore,
  type SessionTurnStateRegistry,
  type StopCallbackRegistry,
  type UnattendedSessionPolicyRegistry,
} from '@ptah-extension/agent-sdk';
import {
  AUTH_PROVIDERS_TOKENS,
  type ActiveProviderResolver,
  type WorkspaceProviderProfileResolver,
} from '@ptah-extension/auth-providers';
import {
  BOTS_TOKENS,
  type BotConversationService,
  type BotDelegationService,
  type BotCatalogPort,
  type BotTombstoneReader,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import {
  HARNESS_SYNC_TOKENS,
  type IHarnessSourceResolver,
} from '@ptah-extension/harness-sync';
import {
  MEMORY_CONTRACT_TOKENS,
  type IBotSessionAssociation,
} from '@ptah-extension/memory-contracts';
import {
  PERSISTENCE_TOKENS,
  type BotLivenessReader,
  type BotRepository,
  type BotRunRepository,
} from '@ptah-extension/persistence-sqlite';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import {
  SETTINGS_TOKENS,
  type ModelSettings,
} from '@ptah-extension/settings-core';
import type { IAgentAdapter } from '@ptah-extension/shared';
import {
  TOKENS,
  type Logger,
  type WebviewManager,
} from '@ptah-extension/vscode-core';
import type { ChatHistoryReadService } from '../chat/session/chat-history-read.service';
import type { ChatSessionService } from '../chat/session/chat-session.service';
import type { ChatStreamBroadcaster } from '../chat/streaming/chat-stream-broadcaster.service';
import { CHAT_TOKENS } from '../chat/tokens';
import type { BotConversationRpcSource } from '../handlers/bots-rpc.handlers';
import { BotCatalogAdapter } from './bot-catalog-adapter';
import { BotDelegationCallerAdapter } from './bot-delegation-caller.adapter';
import { stopDelegationsWhenCallerEnds } from './bot-delegation-caller-end';
import { BotRunAttendanceRegistry } from './bot-run-attendance.registry';
import {
  BOT_CHAT_COMMAND_ROUTER_TOKEN,
  BotChatCommandRouter,
} from './bot-chat-command.router';
import {
  BotSessionHostAdapter,
  type BotHostContextUsageReader,
} from './bot-session-host.adapter';
import {
  BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
  BotSessionOwnershipGuard,
} from './bot-session-ownership.guard';
import { BotSourceReader } from './bot-source-reader';
import {
  BOT_TRANSCRIPT_READER_TOKEN,
  BotTranscriptReader,
} from './bot-transcript-reader';
import type { BotHostSessionStatsReader } from './bot-turn-usage';
import { BotWorkspaceAuthorizer } from './bot-workspace-authorizer';
import { ChatSessionCallerCapProvider } from './chat-session-caller-cap.provider';
import { SqliteBotRunPolicyProvider } from './sqlite-bot-run-policy.provider';

export interface BotAdapterRegistrationOptions {
  /**
   * Run source of this host for bot turns its chat commands queue (default
   * `ui`, the desktop). Must match the `source` given to `BotsRpcHandlers`.
   */
  readonly source?: BotConversationRpcSource;
}

/** Registration is lazy; neither host needs persistence or catalogs at startup. */
export function registerBotAdapters(
  container: DependencyContainer,
  options: BotAdapterRegistrationOptions = {},
): void {
  container.register(BOTS_TOKENS.WORKSPACE_AUTHORIZATION, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotWorkspaceAuthorizer(
          c.resolve(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
        ),
    ),
  });
  container.register(BOTS_TOKENS.SOURCE_READER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotSourceReader(
          c.resolve(BOTS_TOKENS.WORKSPACE_AUTHORIZATION),
          c.resolve(TOKENS.LOGGER),
        ),
    ),
  });
  container.register(BOTS_TOKENS.CATALOG, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotCatalogAdapter({
          models: c.resolve(AUTH_PROVIDERS_TOKENS.SDK_PROVIDER_MODELS),
          secrets: c.resolve(TOKENS.AUTH_SECRETS_SERVICE),
          sources: c.resolve(HARNESS_SYNC_TOKENS.SOURCE_RESOLVER),
          config: c.resolve(TOKENS.CONFIG_MANAGER),
          logger: c.resolve(TOKENS.LOGGER),
        }),
    ),
  });
  container.register(SDK_TOKENS.BOT_RUN_POLICY_PROVIDER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new SqliteBotRunPolicyProvider(
          c.isRegistered(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, true)
            ? c.resolve<BotRunRepository>(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY)
            : null,
          c.isRegistered(PERSISTENCE_TOKENS.BOT_REPOSITORY, true)
            ? c.resolve<BotRepository & Partial<BotLivenessReader>>(
                PERSISTENCE_TOKENS.BOT_REPOSITORY,
              )
            : null,
        ),
    ),
  });
  // Host attendance of bot runs; replaces agent-sdk's unattended default. The
  // permission handler injects it optionally, once, when its singleton is
  // built, so this must be registered before SDK_PERMISSION_HANDLER is first
  // resolved (as BOT_RUN_POLICY_PROVIDER above).
  container.register(SDK_TOKENS.BOT_RUN_ATTENDANCE, {
    useFactory: instanceCachingFactory(() => new BotRunAttendanceRegistry()),
  });
  // Same registration rule as the two providers above: the permission handler
  // and the query options builder inject it when they are built. The lifecycle
  // manager depends on both, so it is resolved on use.
  container.register(SDK_TOKENS.CALLER_CAP_PROVIDER, {
    useFactory: instanceCachingFactory(
      (c) =>
        new ChatSessionCallerCapProvider({
          lifecycle: () =>
            c.resolve<SessionLifecycleManager>(
              SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
            ),
          metadata: () =>
            c.resolve<SessionMetadataStore>(
              SDK_TOKENS.SDK_SESSION_METADATA_STORE,
            ),
          unattendedPolicies: () =>
            c.resolve<UnattendedSessionPolicyRegistry>(
              SDK_TOKENS.SDK_UNATTENDED_SESSION_POLICY_REGISTRY,
            ),
          turnState: c.resolve<SessionTurnStateRegistry>(
            SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY,
          ),
          logger: c.resolve<Logger>(TOKENS.LOGGER),
        }),
    ),
  });
  // Built with the delegation service, so before the first delegated run: the
  // end of a caller is watched from then on.
  container.register(BOTS_TOKENS.DELEGATION_CALLER, {
    useFactory: instanceCachingFactory((c) => {
      stopDelegationsWhenCallerEnds({
        lifecycle: c.resolve<SessionLifecycleManager>(
          SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
        ),
        runs: c.resolve<BotRunRepository>(
          PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
        ),
        delegation: () =>
          c.resolve<BotDelegationService>(BOTS_TOKENS.DELEGATION),
        logger: c.resolve<Logger>(TOKENS.LOGGER),
      });
      return new BotDelegationCallerAdapter({
        callers: c.resolve<ChatSessionCallerCapProvider>(
          SDK_TOKENS.CALLER_CAP_PROVIDER,
        ),
        botPolicies: c.resolve<SqliteBotRunPolicyProvider>(
          SDK_TOKENS.BOT_RUN_POLICY_PROVIDER,
        ),
        webviews: c.isRegistered(TOKENS.WEBVIEW_MANAGER, true)
          ? c.resolve<WebviewManager>(TOKENS.WEBVIEW_MANAGER)
          : undefined,
      });
    }),
  });
  container.register(BOT_SESSION_OWNERSHIP_GUARD_TOKEN, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotSessionOwnershipGuard(
          c.isRegistered(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY, true)
            ? c.resolve<BotRunRepository>(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY)
            : null,
          c.isRegistered(MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION, true)
            ? c.resolve<IBotSessionAssociation>(
                MEMORY_CONTRACT_TOKENS.BOT_SESSION_ASSOCIATION,
              )
            : null,
          c.isRegistered(SDK_TOKENS.SDK_SESSION_METADATA_STORE, true)
            ? c.resolve<SessionMetadataStore>(
                SDK_TOKENS.SDK_SESSION_METADATA_STORE,
              )
            : null,
          c.isRegistered(PERSISTENCE_TOKENS.BOT_REPOSITORY, true)
            ? c.resolve<BotRepository & Partial<BotTombstoneReader>>(
                PERSISTENCE_TOKENS.BOT_REPOSITORY,
              )
            : null,
          c.isRegistered(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, true)
            ? c.resolve<SessionLifecycleManager>(
                SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
              )
            : null,
        ),
    ),
  });
  // Required by the chat handlers: each guarded chat method asks it first.
  container.register(BOT_CHAT_COMMAND_ROUTER_TOKEN, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotChatCommandRouter({
          ownership: c.resolve<BotSessionOwnershipGuard>(
            BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
          ),
          resolveConversation: () =>
            c.resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION),
          resolveHistory: () =>
            c.resolve<ChatHistoryReadService>(CHAT_TOKENS.HISTORY_READ),
          logger: c.resolve<Logger>(TOKENS.LOGGER),
          ...(options.source ? { source: options.source } : {}),
        }),
    ),
  });
  container.register(BOTS_TOKENS.SESSION_HOST, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotSessionHostAdapter({
          logger: c.resolve<Logger>(TOKENS.LOGGER),
          chatSession: c.resolve<ChatSessionService>(CHAT_TOKENS.SESSION),
          sdkAdapter: c.resolve<IAgentAdapter>(TOKENS.AGENT_ADAPTER),
          activeProvider: c.isRegistered(
            AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER,
            true,
          )
            ? c.resolve<ActiveProviderResolver>(
                AUTH_PROVIDERS_TOKENS.SDK_ACTIVE_PROVIDER_RESOLVER,
              )
            : undefined,
          workspaceProviderProfileResolver:
            c.resolve<WorkspaceProviderProfileResolver>(
              AUTH_PROVIDERS_TOKENS.SDK_WORKSPACE_PROVIDER_PROFILE_RESOLVER,
            ),
          modelSettings: c.resolve<ModelSettings>(
            SETTINGS_TOKENS.MODEL_SETTINGS,
          ),
          catalog: c.isRegistered(BOTS_TOKENS.CATALOG, true)
            ? c.resolve<BotCatalogPort>(BOTS_TOKENS.CATALOG)
            : undefined,
          harnessSources: c.isRegistered(
            HARNESS_SYNC_TOKENS.SOURCE_RESOLVER,
            true,
          )
            ? c.resolve<IHarnessSourceResolver>(
                HARNESS_SYNC_TOKENS.SOURCE_RESOLVER,
              )
            : undefined,
          streamBroadcaster: c.isRegistered(
            CHAT_TOKENS.STREAM_BROADCASTER,
            true,
          )
            ? c.resolve<ChatStreamBroadcaster>(CHAT_TOKENS.STREAM_BROADCASTER)
            : undefined,
          sessionIdResolvedEvents: c.isRegistered(
            SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
            true,
          )
            ? c.resolve<SessionIdResolvedCallbackRegistry>(
                SDK_TOKENS.SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY,
              )
            : undefined,
          sessionEndEvents: c.isRegistered(
            SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY,
            true,
          )
            ? c.resolve<SessionEndCallbackRegistry>(
                SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY,
              )
            : undefined,
          // Required: bot runs settle only on turn ends it recorded.
          turnStateRegistry: c.resolve<SessionTurnStateRegistry>(
            SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY,
          ),
          sessionLifecycle: c.isRegistered(
            SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
            true,
          )
            ? c.resolve<SessionLifecycleManager>(
                SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
              )
            : undefined,
          contextUsagePort: c.isRegistered(
            SDK_TOKENS.SDK_CONTEXT_USAGE_PORT,
            true,
          )
            ? c.resolve<BotHostContextUsageReader>(
                SDK_TOKENS.SDK_CONTEXT_USAGE_PORT,
              )
            : undefined,
          sessionStats: c.isRegistered(SDK_TOKENS.SDK_SESSION_STATS_OWNER, true)
            ? c.resolve<BotHostSessionStatsReader>(
                SDK_TOKENS.SDK_SESSION_STATS_OWNER,
              )
            : undefined,
          stopEvents: c.isRegistered(
            SDK_TOKENS.SDK_STOP_CALLBACK_REGISTRY,
            true,
          )
            ? c.resolve<StopCallbackRegistry>(
                SDK_TOKENS.SDK_STOP_CALLBACK_REGISTRY,
              )
            : undefined,
          historyRouter: c.isRegistered(SDK_TOKENS.SESSION_HISTORY_ROUTER, true)
            ? c.resolve<SessionHistoryRouter>(SDK_TOKENS.SESSION_HISTORY_ROUTER)
            : undefined,
          runRepository: c.isRegistered(
            PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
            true,
          )
            ? c.resolve<BotRunRepository>(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY)
            : undefined,
          attendance: c.resolve<BotRunAttendanceRegistry>(
            SDK_TOKENS.BOT_RUN_ATTENDANCE,
          ),
        }),
    ),
  });
  container.register(BOT_TRANSCRIPT_READER_TOKEN, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotTranscriptReader({
          workspaceAuthorization: c.resolve<BotWorkspaceAuthorizationPort>(
            BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
          ),
          botRepository: c.isRegistered(PERSISTENCE_TOKENS.BOT_REPOSITORY, true)
            ? c.resolve<BotRepository>(PERSISTENCE_TOKENS.BOT_REPOSITORY)
            : null,
          runRepository: c.isRegistered(
            PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY,
            true,
          )
            ? c.resolve<BotRunRepository>(PERSISTENCE_TOKENS.BOT_RUN_REPOSITORY)
            : null,
          historyRead: c.isRegistered(CHAT_TOKENS.HISTORY_READ, true)
            ? c.resolve<ChatHistoryReadService>(CHAT_TOKENS.HISTORY_READ)
            : null,
          logger: c.resolve<Logger>(TOKENS.LOGGER),
        }),
    ),
  });
}
