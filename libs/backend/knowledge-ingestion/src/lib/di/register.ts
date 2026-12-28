/**
 * Container registration for knowledge (TASK_2026_2577_b7a3).
 *
 * There are deliberately TWO entry points, and the split is the whole point of
 * this file:
 *
 *  - {@link registerKnowledgeAbsent} binds every port to its "nothing here"
 *    implementation. It is safe on any host, takes no database and no model,
 *    and is what a host runs while knowledge is off. Without it the tokens are
 *    unbound, and an unbound token throws at resolve time inside a surface that
 *    has nothing to do with knowledge.
 *  - {@link registerKnowledgeServices} binds the real store, pipeline and
 *    search. It REQUIRES the caller to hand in a local embedder and vector
 *    sink; it never reaches for one itself.
 *
 * That requirement is a U8 guard expressed in the type system rather than in a
 * comment. Hosts bind more than one thing that can embed — on Electron,
 * `PERSISTENCE_TOKENS.EMBEDDER` is the local utilityProcess worker, while
 * `MEMORY_TOKENS.EMBEDDING_ROUTER` can route to a hosted provider — and other
 * hosts need not make the same choices. A registration that reached into the
 * container for "the embedder" would be guessing, and a wrong guess sends the
 * user's own documents to a hosted provider, exactly what U8 forbids. By taking
 * the embedder as an argument, this module cannot make that mistake, and the
 * host has to state which embedder it means.
 */
import type { DependencyContainer } from 'tsyringe';
import {
  KNOWLEDGE_CONTRACT_TOKENS,
  KNOWLEDGE_SEARCH_TOKEN,
  NullKnowledgeDecisionGate,
  NullKnowledgeInjectionSink,
  NullKnowledgeProjectBinding,
  NullKnowledgeSearch,
  type IKnowledgeDecisionResolver,
  type IKnowledgeProgressSink,
} from '@ptah-extension/knowledge-contracts';
import { KnowledgeStoreDecisionReader } from '../retrieval/store-decision-reader';
import { KnowledgeStore, type KnowledgeDbProvider } from '../store/knowledge.store';
import { KnowledgePipeline } from '../pipeline/knowledge-pipeline';
import { FsKnowledgeSourceReader } from '../pipeline/fs-source-reader';
import {
  KnowledgeSearchService,
  type KnowledgeVectorSearch,
} from '../retrieval/knowledge-search.service';
import {
  ScopeDecisionsAdapter,
  type ScopeDecisionsFileReader,
} from '../retrieval/scope-decisions.adapter';
import type {
  KnowledgeVectorSink,
  LocalKnowledgeEmbedder,
} from '../pipeline/knowledge-pipeline';

/**
 * Binds every knowledge port to its absent form.
 *
 * Idempotent and dependency-free, so a host can call it unconditionally during
 * composition and later overwrite individual tokens with
 * {@link registerKnowledgeServices}.
 */
export function registerKnowledgeAbsent(container: DependencyContainer): void {
  container.register(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_SEARCH, {
    useClass: NullKnowledgeSearch,
  });
  // The same symbol under its named alias, which is how `rpc-handlers` and
  // `vscode-lm-tools` spell it. `Symbol.for` interns, so these are one binding.
  container.register(KNOWLEDGE_SEARCH_TOKEN, {
    useClass: NullKnowledgeSearch,
  });
  container.register(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_PROJECT_BINDING, {
    useClass: NullKnowledgeProjectBinding,
  });
  container.register(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_GATE, {
    useClass: NullKnowledgeDecisionGate,
  });
  container.register(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_INJECTION_SINK, {
    useClass: NullKnowledgeInjectionSink,
  });
}

export interface KnowledgeRegistration {
  /** Supplies the SQLite handle the knowledge tables live in. */
  readonly connection: KnowledgeDbProvider;
  /** Reads `tech-decisions` records off disk for {@link ScopeDecisionsAdapter}. */
  readonly decisionsReader: ScopeDecisionsFileReader;
  /**
   * The LOCAL embedder. U8: preparation and embedding never leave the machine,
   * so this must be an in-process model and never the provider router.
   */
  readonly embedder: LocalKnowledgeEmbedder;
  /** Writes and queries the knowledge vector index. */
  readonly vectors: KnowledgeVectorSink;
  /** Runs the knowledge KNN for retrieval. */
  readonly vectorSearch: KnowledgeVectorSearch;
  readonly logger: { debug(m: string, meta?: unknown): void; warn(m: string, meta?: unknown): void };
  readonly progress?: IKnowledgeProgressSink;
  /** Reads the `tech-decisions` record. Absent leaves the branch at `open`. */
  readonly decisions?: IKnowledgeDecisionResolver;
  /**
   * Reranker lookup. Absent means retrieval reports `not-reranked`, and host
   * injection then withholds every result — the documented fail-closed path,
   * not a degraded one.
   */
  readonly reranker?: KnowledgeSearchService extends never
    ? never
    : ConstructorParameters<typeof KnowledgeSearchService>[0]['reranker'];
}

/**
 * Binds the real knowledge services over a supplied database and local model.
 *
 * Call {@link registerKnowledgeAbsent} first: anything this function does not
 * override keeps its absent binding, so a partially wired host degrades to
 * "no knowledge" instead of to an unbound token.
 */
export function registerKnowledgeServices(
  container: DependencyContainer,
  deps: KnowledgeRegistration,
): void {
  const store = new KnowledgeStore(deps.connection);
  const reader = new FsKnowledgeSourceReader();
  const pipeline = new KnowledgePipeline({
    store,
    reader,
    embedder: deps.embedder,
    vectors: deps.vectors,
    ...(deps.progress ? { progress: deps.progress } : {}),
  });
  const search = new KnowledgeSearchService({
    // Read per search: hosts register services before they open the database,
    // and the connection's `db` throws until then.
    get db() {
      return deps.connection.db;
    },
    vectors: deps.vectorSearch,
    logger: deps.logger,
    ...(deps.reranker ? { reranker: deps.reranker } : {}),
  });

  // The decision adapter is the ONE reader of the `tech-decisions` record
  // (U12): a second parser for the old format is explicitly out of scope, so
  // everything that needs a decision branch resolves this instance.
  container.registerInstance(
    ScopeDecisionsAdapter,
    new ScopeDecisionsAdapter(deps.decisionsReader, deps.logger),
  );
  container.registerInstance(KnowledgeStore, store);
  // The one production reader of the per-area decision states. Registered
  // unconditionally: a host that composes its own resolver still needs
  // something to read the Setup Hub control out of the store.
  container.registerInstance(
    KnowledgeStoreDecisionReader,
    new KnowledgeStoreDecisionReader(store),
  );
  container.registerInstance(FsKnowledgeSourceReader, reader);
  container.registerInstance(KnowledgePipeline, pipeline);
  container.registerInstance(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_SEARCH, search);
  container.registerInstance(KNOWLEDGE_SEARCH_TOKEN, search);
  if (deps.decisions) {
    container.registerInstance(
      KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_RESOLVER,
      deps.decisions,
    );
  }
}
