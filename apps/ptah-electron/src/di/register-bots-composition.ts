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
  createBotConversationChangedBroadcaster,
  registerBotAdapters,
  registerBotDraftAdapters,
} from '@ptah-extension/rpc-handlers';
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
  // Each conversation change is pushed to the host renderer
  // (`bots:conversation-changed`); the bot panel no longer polls.
  registerBotsServices(container, {
    onConversationChanged: createBotConversationChangedBroadcaster(container),
  });
  // The draft store, service and review RPC. The MCP tool ports stay unbound
  // here on purpose: until a later change binds them, no agent can create a
  // draft, so nothing waits for a review that the UI cannot show yet.
  registerBotDraftAdapters(container);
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
          },
        ),
    ),
  });
  // The shared RPC manifest registers methods during runtime wiring.
}
