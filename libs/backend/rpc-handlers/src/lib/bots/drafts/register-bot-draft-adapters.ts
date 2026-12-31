import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  type SessionMetadataStore,
  type SessionLifecycleManager,
} from '@ptah-extension/agent-sdk';
import {
  BOTS_TOKENS,
  BOT_DRAFT_TOKENS,
  BotDraftService,
  type BotApplicationService,
  type BotCatalogPort,
  type BotDraftBotsPort,
  type BotDraftDesktopControlPort,
  type BotDraftRepositoryPort,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import { SessionChildRegistry } from '@ptah-extension/cli-agent-runtime';
import {
  MEMORY_CONTRACT_TOKENS,
  type IMemoryOwnerResolver,
} from '@ptah-extension/memory-contracts';
import {
  PERSISTENCE_TOKENS,
  type BotRepository,
} from '@ptah-extension/persistence-sqlite';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  TOKENS,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import {
  BOT_DRAFT_SESSION_LOOKUP_TOKEN,
  BOT_DRAFT_TOOLS_TOKEN,
  BOT_SESSION_PROBE_TOKEN,
  type BotDraftSessionLookup,
} from '@ptah-extension/vscode-lm-tools';
import {
  BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
  type BotSessionOwnershipGuard,
} from '../bot-session-ownership.guard';
import { BotDraftDesktopControlAdapter } from './bot-draft-desktop-control.adapter';
import { BotDraftSessionLookupAdapter } from './bot-draft-session-lookup';
import { BotDraftSessionProbe } from './bot-draft-session-probe';
import { BotDraftToolsAdapter } from './bot-draft-tools.adapter';
import {
  BotDraftsBotsAdapter,
  type BotDraftsBotsAdapterDeps,
} from './bot-drafts-bots.adapter';
import { BotDraftsRpcHandlers } from './bot-drafts-rpc.handlers';

const BOT_DRAFT_DELETE_SUBSCRIPTION_TOKEN = Symbol.for(
  'PtahBotDraftDeleteSubscription',
);

class BotDraftDeleteSubscription {
  private unsubscribe?: () => void;
  private disposed = false;

  attach(unsubscribe: () => void): void {
    if (this.disposed) {
      unsubscribe();
      return;
    }
    this.unsubscribe = unsubscribe;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
}

/**
 * Registers lazy bot-draft adapters, the service and the RPC handlers. It does
 * not bind the MCP tool ports (see `registerBotDraftToolBindings`). Neither
 * persistence nor session metadata is resolved until first use.
 */
export function registerBotDraftAdapters(
  container: DependencyContainer,
  options: Pick<BotDraftsBotsAdapterDeps, 'onBotChanged'> = {},
): void {
  container.register(BOT_DRAFT_TOKENS.DESKTOP_CONTROL, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotDraftDesktopControlAdapter(
          c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
        ),
    ),
  });

  container.register(BOT_DRAFT_TOKENS.BOTS_PORT, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotDraftsBotsAdapter({
          application: c.resolve<BotApplicationService>(
            BOTS_TOKENS.APPLICATION,
          ),
          catalog: c.resolve<BotCatalogPort>(BOTS_TOKENS.CATALOG),
          workspaceAuthorization: c.resolve<BotWorkspaceAuthorizationPort>(
            BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
          ),
          workspace: c.resolve<IWorkspaceProvider>(
            PLATFORM_TOKENS.WORKSPACE_PROVIDER,
          ),
          botRepository: c.resolve<BotRepository>(
            PERSISTENCE_TOKENS.BOT_REPOSITORY,
          ),
          draftRepository: c.resolve<BotDraftRepositoryPort>(
            PERSISTENCE_TOKENS.BOT_DRAFT_REPOSITORY,
          ),
          onBotChanged: options.onBotChanged,
          logger: c.isRegistered(TOKENS.LOGGER, true)
            ? c.resolve<Logger>(TOKENS.LOGGER)
            : undefined,
        }),
    ),
  });

  container.register(BOT_DRAFT_TOKENS.SERVICE, {
    useFactory: instanceCachingFactory((c) => {
      const notifier = c.isRegistered(BOT_DRAFT_TOKENS.CHANGE_NOTIFIER, true)
        ? c.resolve<(draftId: string) => void>(BOT_DRAFT_TOKENS.CHANGE_NOTIFIER)
        : undefined;
      const logger = c.isRegistered(TOKENS.LOGGER, true)
        ? c.resolve<Logger>(TOKENS.LOGGER)
        : undefined;
      const service = new BotDraftService({
        repository: c.resolve<BotDraftRepositoryPort>(
          PERSISTENCE_TOKENS.BOT_DRAFT_REPOSITORY,
        ),
        bots: c.resolve<BotDraftBotsPort>(BOT_DRAFT_TOKENS.BOTS_PORT),
        desktopControl: c.resolve<BotDraftDesktopControlPort>(
          BOT_DRAFT_TOKENS.DESKTOP_CONTROL,
        ),
        onChanged: notifier
          ? (ids) => {
              for (const id of ids) {
                notifier(id);
              }
            }
          : undefined,
        logger,
      });

      if (c.isRegistered(SDK_TOKENS.SDK_SESSION_METADATA_STORE, true)) {
        const store = c.resolve<SessionMetadataStore>(
          SDK_TOKENS.SDK_SESSION_METADATA_STORE,
        );
        c.registerSingleton(
          BOT_DRAFT_DELETE_SUBSCRIPTION_TOKEN,
          BotDraftDeleteSubscription,
        );
        const subscription = c.resolve<BotDraftDeleteSubscription>(
          BOT_DRAFT_DELETE_SUBSCRIPTION_TOKEN,
        );
        let disposed = false;
        const unsubscribe = store.onMetadataChanged(({ sessionId, kind }) => {
          if (disposed || kind !== 'deleted') return;
          try {
            void service.expireSession(sessionId).catch((error: unknown) => {
              logger?.warn(
                '[BotDrafts] Failed to expire drafts for deleted session',
                {
                  sessionId,
                  error: error instanceof Error ? error.message : String(error),
                },
              );
            });
          } catch (error: unknown) {
            logger?.warn(
              '[BotDrafts] Failed to expire drafts for deleted session',
              {
                sessionId,
                error: error instanceof Error ? error.message : String(error),
              },
            );
          }
        });
        subscription.attach(() => {
          disposed = true;
          unsubscribe();
        });
      } else {
        logger?.warn(
          'Bot drafts: session store not registered; deleted sessions will not expire their drafts early.',
        );
      }

      return service;
    }),
  });

  container.register(BotDraftsRpcHandlers, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotDraftsRpcHandlers(
          c.resolve<RpcHandler>(TOKENS.RPC_HANDLER),
          () => c.resolve<BotDraftService>(BOT_DRAFT_TOKENS.SERVICE),
          c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
          c.resolve<Logger>(TOKENS.LOGGER),
        ),
    ),
  });
}

/**
 * Binds the three ports that make the `ptah_bot_*` MCP tools listable: the
 * session lookup, the bot-session probe and the tools adapter. Hosts call this
 * only when agents may propose bots. A host that does not call it leaves the
 * tokens unbound, so the tools are not listed and every direct call is refused.
 */
export function registerBotDraftToolBindings(
  container: DependencyContainer,
): void {
  container.register(BOT_DRAFT_SESSION_LOOKUP_TOKEN, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotDraftSessionLookupAdapter({
          resolveChildRegistry: () =>
            c.isRegistered(SessionChildRegistry, true)
              ? c.resolve(SessionChildRegistry)
              : null,
          resolveMetadataStore: () =>
            c.isRegistered(SDK_TOKENS.SDK_SESSION_METADATA_STORE, true)
              ? c.resolve<SessionMetadataStore>(
                  SDK_TOKENS.SDK_SESSION_METADATA_STORE,
                )
              : null,
        }),
    ),
  });

  container.register(BOT_SESSION_PROBE_TOKEN, {
    useFactory: instanceCachingFactory((c) => {
      const lookup = c.resolve<BotDraftSessionLookup>(
        BOT_DRAFT_SESSION_LOOKUP_TOKEN,
      );
      return new BotDraftSessionProbe({
        resolveOwnershipGuard: () =>
          c.isRegistered(BOT_SESSION_OWNERSHIP_GUARD_TOKEN, true)
            ? c.resolve<BotSessionOwnershipGuard>(
                BOT_SESSION_OWNERSHIP_GUARD_TOKEN,
              )
            : null,
        resolveMemoryOwnerResolver: () =>
          c.isRegistered(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER, true)
            ? c.resolve<IMemoryOwnerResolver>(
                MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_RESOLVER,
              )
            : null,
        getParentSessionId: (sessionId) => lookup.getParentSessionId(sessionId),
      });
    }),
  });

  container.register(BOT_DRAFT_TOOLS_TOKEN, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotDraftToolsAdapter(
          () => c.resolve<BotDraftService>(BOT_DRAFT_TOKENS.SERVICE),
          c.resolve<BotWorkspaceAuthorizationPort>(
            BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
          ),
          (id) =>
            c.isRegistered(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER, true)
              ? (c
                  .resolve<SessionLifecycleManager>(
                    SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER,
                  )
                  .find(id)?.realSessionId ?? null)
              : null,
        ),
    ),
  });
}

/** Resolves `BotDraftService` and expires any due drafts. */
export async function expireDueBotDrafts(
  container: DependencyContainer,
): Promise<number> {
  if (!container.isRegistered(BOT_DRAFT_TOKENS.SERVICE, true)) {
    return 0;
  }
  return container
    .resolve<BotDraftService>(BOT_DRAFT_TOKENS.SERVICE)
    .expireDue();
}
