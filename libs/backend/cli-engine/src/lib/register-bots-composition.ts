import { instanceCachingFactory, type DependencyContainer } from 'tsyringe';
import {
  BOTS_TOKENS,
  registerBotsServices,
  type BotApplicationService,
  type BotConversationService,
  type BotWorkspaceAuthorizationPort,
} from '@ptah-extension/bots';
import {
  BOT_TRANSCRIPT_READER_TOKEN,
  BotsRpcHandlers,
  type BotTranscriptReaderPort,
  registerBotAdapters,
  registerBotDraftAdapters,
  registerHarnessServices,
} from '@ptah-extension/rpc-handlers';
import {
  PLATFORM_TOKENS,
  type IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  TOKENS,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';

/** Called once after Thoth persistence registration, for both bootstrap modes. */
export function registerBotsComposition(
  container: DependencyContainer,
  logger: Logger,
  enableRpc: boolean,
): void {
  registerHarnessServices(container);
  // The same run source as `bots:message` below: a chat:continue on a bot
  // tab of this host records source and channel `cli`.
  registerBotAdapters(container, { source: 'cli' });
  registerBotsServices(container);
  // The review RPC refuses every decision here (only a desktop window may
  // decide a draft), and the MCP tool ports stay unbound.
  registerBotDraftAdapters(container);

  if (enableRpc) {
    // The shared RPC manifest calls register() once during Phase 4.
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
              source: 'cli',
              workspaceAuthorization: c.resolve<BotWorkspaceAuthorizationPort>(
                BOTS_TOKENS.WORKSPACE_AUTHORIZATION,
              ),
            },
          ),
      ),
    });
  }
}
