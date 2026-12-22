/**
 * Electron composition of prepared knowledge bases (TASK_2026_2577_b7a3).
 *
 * Runs in phase 2, before the database opens and before any worker starts, so
 * everything here is lazy: the embedder is resolved on first use, and a model
 * that never loads makes knowledge unavailable instead of stopping the app.
 *
 * U8: the embedder is `PERSISTENCE_TOKENS.EMBEDDER`, the local utilityProcess
 * worker. `MEMORY_TOKENS.EMBEDDING_ROUTER` can route to a hosted provider and
 * must never be resolved here.
 *
 * Kept out of `phase-2-libraries.ts` because that module cannot be loaded
 * under Jest.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { DependencyContainer } from 'tsyringe';
import {
  SDK_TOKENS,
  type KnowledgePromptInjector,
  type SessionEndCallbackRegistry,
} from '@ptah-extension/agent-sdk';
import {
  KNOWLEDGE_CONTRACT_TOKENS,
  type IKnowledgeInjectionSink,
  type IKnowledgeProgressSink,
  type KnowledgeInjectedPayload,
  type KnowledgeProgressTick,
} from '@ptah-extension/knowledge-contracts';
import { toWireInjectedPayload } from '@ptah-extension/rpc-handlers';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import {
  KnowledgeDecisionGate,
  KnowledgeDecisionResolver,
  KnowledgeStore,
  KnowledgeStoreDecisionReader,
  KnowledgeVectorStoreAdapter,
  LocalKnowledgeEmbedderAdapter,
  SCOPE_DECISIONS_RELATIVE_PATH,
  ScopeDecisionsAdapter,
  StoreKnowledgeProjectBinding,
  localRerankerLookup,
  registerKnowledgeAbsent,
  registerKnowledgeServices,
  type KnowledgeDbProvider,
  type LocalEmbeddingSource,
  type ScopeDecisionsFileReader,
} from '@ptah-extension/knowledge-ingestion';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { KNOWLEDGE_COMPOSED } from './knowledge-composed';

/** The one method of the webview manager these sinks use. */
interface BroadcastSurface {
  broadcastMessage(type: string, payload: unknown): Promise<void>;
}

/**
 * Pushes knowledge progress and the "Knowledge used" announcement to the
 * renderer. The manager is resolved per push because it is bound after this
 * phase, and a push that fails is dropped: both messages describe something
 * that already happened, so a lost one must never fail the pipeline or a turn.
 */
class WebviewKnowledgeSinks
  implements IKnowledgeProgressSink, IKnowledgeInjectionSink
{
  constructor(
    private readonly container: DependencyContainer,
    private readonly logger: Logger,
  ) {}

  publish(payload: KnowledgeProgressTick | KnowledgeInjectedPayload): void {
    // A progress tick has no session; an injection always does. An injection
    // is redacted into its wire form first, like every knowledge payload: the
    // renderer reads `relativePath` and `anchor`, not the raw citation.
    const injected = 'sessionId' in payload;
    const type = injected
      ? MESSAGE_TYPES.KNOWLEDGE_INJECTED
      : MESSAGE_TYPES.KNOWLEDGE_PROGRESS;
    try {
      if (!this.container.isRegistered(TOKENS.WEBVIEW_MANAGER, true)) return;
      void this.container
        .resolve<BroadcastSurface>(TOKENS.WEBVIEW_MANAGER)
        .broadcastMessage(
          type,
          injected ? toWireInjectedPayload(payload) : payload,
        )
        .catch((error: unknown) => this.dropped(type, error));
    } catch (error: unknown) {
      this.dropped(type, error);
    }
  }

  private dropped(type: string, error: unknown): void {
    // The push only notifies about an event that already took effect.
    this.logger.warn('[Electron DI] Knowledge push dropped', {
      type,
      error: error instanceof Error ? error.name : 'unknown',
    });
  }
}

const scopeDecisionsFile: ScopeDecisionsFileReader = {
  async read(workspaceRoot) {
    try {
      return await readFile(
        join(workspaceRoot, SCOPE_DECISIONS_RELATIVE_PATH),
        'utf8',
      );
    } catch {
      // degradation-audit: optional-capability - most workspaces have no
      // decision record; null is the port's answer for that, and it withholds.
      return null;
    }
  },
};

/**
 * Binds the knowledge ports: absent by default, real when this host has a
 * SQLite connection. Binds `KNOWLEDGE_COMPOSED` only for the real services; the
 * RPC host profile keeps `knowledge:*` off without it. Returns a disposer for
 * the session-end subscription.
 *
 * The progress and injection sinks push to the renderer through the webview
 * manager, so the library pane shows progress and the "Knowledge used" strip
 * fills.
 */
export function registerKnowledgeComposition(
  container: DependencyContainer,
  logger: Logger,
): () => void {
  registerKnowledgeAbsent(container);
  if (!container.isRegistered(PERSISTENCE_TOKENS.SQLITE_CONNECTION, true)) {
    logger.info('[Electron DI] Knowledge is absent: no SQLite connection');
    return () => undefined;
  }

  const connection = container.resolve<KnowledgeDbProvider>(
    PERSISTENCE_TOKENS.SQLITE_CONNECTION,
  );
  const localModel = (): LocalEmbeddingSource =>
    container.resolve<LocalEmbeddingSource>(PERSISTENCE_TOKENS.EMBEDDER);
  const embedder = new LocalKnowledgeEmbedderAdapter(localModel);
  const vectors = new KnowledgeVectorStoreAdapter(connection, embedder, logger);

  const sinks = new WebviewKnowledgeSinks(container, logger);
  registerKnowledgeServices(container, {
    progress: sinks,
    connection,
    decisionsReader: scopeDecisionsFile,
    embedder,
    vectors,
    vectorSearch: vectors,
    reranker: localRerankerLookup(localModel),
    logger,
  });

  const gate = new KnowledgeDecisionGate();
  container.registerInstance(
    KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_GATE,
    gate,
  );
  // Built from the instances bound above, so the RPC surface and the injector
  // read decisions through the same adapter.
  container.registerInstance(
    KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_RESOLVER,
    new KnowledgeDecisionResolver(
      gate,
      container.resolve(ScopeDecisionsAdapter),
      container.resolve(KnowledgeStoreDecisionReader),
    ),
  );
  container.registerInstance(
    KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_INJECTION_SINK,
    sinks,
  );
  container.registerInstance(
    KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_PROJECT_BINDING,
    new StoreKnowledgeProjectBinding(container.resolve(KnowledgeStore)),
  );

  logger.info('[Electron DI] Knowledge services registered');
  // Before the session-end subscription: the services above are all bound, so
  // a failure of that cleanup hook must not turn the library off.
  container.registerInstance(KNOWLEDGE_COMPOSED, true);
  try {
    return forgetInjectionsOnSessionEnd(container, logger);
  } catch (error) {
    logger.warn('[Electron DI] Knowledge session-end hook skipped', {
      error: error instanceof Error ? error.message : String(error),
    });
    return () => undefined;
  }
}

/**
 * Composes knowledge for boot. A throw is not fatal: it is logged, the marker
 * stays unbound, and the RPC host profile leaves `knowledge:*` off for the run.
 */
export function composeKnowledgeForBoot(
  container: DependencyContainer,
  logger: Logger,
): void {
  try {
    registerKnowledgeComposition(container, logger);
  } catch (error) {
    logger.warn('[Electron DI] Knowledge registration skipped (non-fatal)', {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/** Without this, the injector keeps an ended session's dedupe state. */
function forgetInjectionsOnSessionEnd(
  container: DependencyContainer,
  logger: Logger,
): () => void {
  const token = SDK_TOKENS.SDK_SESSION_END_CALLBACK_REGISTRY;
  if (!container.isRegistered(token, true)) {
    logger.warn('[Electron DI] Knowledge has no session-end registry');
    return () => undefined;
  }
  return container
    .resolve<SessionEndCallbackRegistry>(token)
    .register(({ sessionId }) => {
      const injectorToken = SDK_TOKENS.SDK_KNOWLEDGE_PROMPT_INJECTOR;
      if (!container.isRegistered(injectorToken, true)) return;
      container
        .resolve<KnowledgePromptInjector | undefined>(injectorToken)
        ?.forgetSession(sessionId);
    });
}
