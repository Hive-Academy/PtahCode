import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import {
  BOTS_TOKENS,
  registerBotsServices,
  type BotApplicationService,
  type BotConversationService,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  BOT_TRANSCRIPT_READER_TOKEN,
  BotsRpcHandlers,
  type BotTranscriptReaderPort,
  createBotChangedBroadcaster,
  createBotConversationChangedBroadcaster,
  registerBotAdapters,
  registerBotDraftAdapters,
  registerBotDraftToolBindings,
} from '@ptah-extension/rpc-handlers';
import { registerBotDraftNotification } from './register-bot-draft-notification';
import {
  TOKENS,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';

/** Domain registration is lazy, including when persistence failed to initialize. */
export function registerBotsComposition(
  container: DependencyContainer,
  logger: Logger,
): void {
  registerBotAdapters(container);
  // Tells the renderer that a bot was changed. Both writers report here: the
  // bots RPC (also for a remote client) and the accept step of a bot draft.
  const onBotChanged = createBotChangedBroadcaster(container);
  // Each conversation change is pushed to the host renderer
  // (`bots:conversation-changed`). The bot tabs of the chat consume this push
  // and the bot push above; they do not poll.
  registerBotsServices(container, {
    onConversationChanged: createBotConversationChangedBroadcaster(container),
  });
  // The draft store, service and review RPC, then the push that tells the
  // renderer a draft changed, then the five MCP tools. The tools are bound
  // only here, in the desktop host, because only the desktop window can show
  // the review card. The CLI host leaves them unbound.
  registerBotDraftNotification(container);
  registerBotDraftAdapters(container, { onBotChanged });
  registerBotDraftToolBindings(container);
  container.register(BotsRpcHandlers, {
    useFactory: instanceCachingFactory(
      (c) =>
        new BotsRpcHandlers(
          c.resolve<RpcHandler>(TOKENS.RPC_HANDLER),
          () => c.resolve<BotApplicationService>(BOTS_TOKENS.APPLICATION),
          c.resolve<IWorkspaceProvider>(PLATFORM_TOKENS.WORKSPACE_PROVIDER),
          logger,
          {
            resolveConversation: () =>
              c.resolve<BotConversationService>(BOTS_TOKENS.CONVERSATION),
            resolveTranscript: () =>
              c.resolve<BotTranscriptReaderPort>(BOT_TRANSCRIPT_READER_TOKEN),
            source: 'ui',
            workspaceAuthorization: c.resolve<BotWorkspaceAuthorizationPort>(
              BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
            ),
            onBotChanged,
          },
        ),
    ),
  });
  // The shared RPC manifest registers methods during runtime wiring.
}
