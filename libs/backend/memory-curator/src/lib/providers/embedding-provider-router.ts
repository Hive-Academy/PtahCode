import type { MemoryPartition } from '@ptah-extension/memory-contracts';
import type { IAuthSecretsService } from '@ptah-extension/vscode-core';
import {
  VectorIndexReader,
  isReranker,
  type IEmbedder,
  type IEmbeddingProvider,
  type IReranker,
  type IndexKind,
  type SqliteDatabase,
} from '@ptah-extension/persistence-sqlite';
import { partitionPredicate } from '../memory-partition';
import { localSpace } from '../scoped-vector-search';
import { remainingMs, withinBudget } from '../search-deadline';
import {
  authorize,
  selectedRoute,
  type Authorization,
} from './workspace-embedding-settings';
import { EmbeddingHttpError, type EmbeddingTransport } from './embedding-http';
import { createVoyageProvider } from './voyage';
import { createJinaProvider } from './jina';
import { createCohereProvider } from './cohere';
import { createOpenAICompatibleProvider } from './openai-compatible';

type Scope = MemoryPartition | string | undefined;
type Credentials = Pick<IAuthSecretsService, 'getProviderKey'>;
// The search host owns the timer outside its admission gate. Hosted HTTP always has its own deadline.
type LocalWaitOwner = 'router' | 'host';
type Failure = {
  revision: number;
  reason: 'rate-limited' | 'timeout' | 'invalid-response' | 'missing-key';
  until: number;
  count: number;
};
const routers = new WeakMap<IEmbedder, EmbeddingProviderRouter>();
// Electron supplies the same local singleton to its host-call gate and DI.
export function hostRouter(local: IEmbedder) {
  return routers.get(local);
}

export class EmbeddingProviderRouter {
  private readonly active = new Map<IEmbeddingProvider, Authorization>();
  private readonly failures = new Map<string, Failure>();
  private disposed = false;
  constructor(
    private readonly connection: { readonly db: SqliteDatabase },
    private readonly local: IEmbedder,
    private readonly credentials?: Credentials,
    private readonly transport?: EmbeddingTransport,
  ) {
    if (credentials) routers.set(local, this);
  }
  get enabled() {
    return !!this.credentials && !this.disposed;
  }
  invalidate(root?: string) {
    for (const [provider, auth] of this.active)
      if (!root || root === auth.root) {
        this.active.delete(provider);
        void provider.dispose();
      }
    if (root) this.failures.delete(root);
    else this.failures.clear();
  }
  dispose() {
    this.disposed = true;
    this.invalidate();
    routers.delete(this.local);
  }
  failure(auth: Authorization) {
    const failure = this.failures.get(auth.root);
    return failure?.revision === auth.revision ? failure : undefined;
  }
  current(auth: Authorization) {
    const live = authorize(this.connection.db, auth.requested);
    return (
      this.enabled &&
      live?.revision === auth.revision &&
      live.canonical === auth.canonical &&
      live.identity === auth.identity &&
      live.root === auth.root &&
      live.slot === auth.slot &&
      live.space.modelId === auth.space.modelId &&
      live.space.dim === auth.space.dim &&
      live.config.rerankModel === auth.config.rerankModel
    );
  }
  route(scope: Scope, kind: IndexKind) {
    const root = typeof scope === 'string' ? scope : scope?.root;
    return this.enabled ? selectedRoute(this.connection.db, root, kind) : null;
  }
  private async run<T>(
    auth: Authorization,
    deadline: number,
    valid: () => boolean,
    work: (provider: IEmbeddingProvider) => Promise<T>,
    publishingDocuments = false,
  ) {
    const check = (validateSources = true) => {
      if (
        !this.current(auth) ||
        (validateSources && !valid()) ||
        remainingMs(deadline) <= 0
      )
        throw new Error('Embedding permission expired');
    };
    check();
    const previous = this.failure(auth);
    if (previous && previous.until > Date.now())
      throw new Error('Provider paused');
    let missing = false;
    const options = {
      beforeDispatch: check,
      space: auth.space,
      endpoint: auth.config.endpoint,
      rerankModel: auth.config.rerankModel,
      transport: this.transport,
      apiKey: async () => {
        const key = await this.credentials?.getProviderKey(auth.slot);
        missing = !key && auth.hosted;
        return key;
      },
    };
    const provider =
      auth.config.providerId === 'openai-compat'
        ? createOpenAICompatibleProvider(options)
        : {
            voyage: createVoyageProvider,
            cohere: createCohereProvider,
            jina: createJinaProvider,
          }[auth.config.providerId](options);
    this.active.set(provider, auth);
    try {
      const result = await withinBudget(
        work(provider),
        remainingMs(deadline),
        'provider',
      );
      // Document rows are rechecked individually under the publication lock.
      check(!publishingDocuments);
      this.failures.delete(auth.root);
      return result;
    } catch (error) {
      // degradation-audit: reported - only classified failures leave the provider boundary.
      if (this.active.has(provider) && this.current(auth) && valid()) {
        const count = (previous?.count ?? 0) + 1;
        const http = error instanceof EmbeddingHttpError ? error : undefined;
        const pause =
          count >= 3 || missing || http?.status === 401 || http?.status === 403;
        this.failures.set(auth.root, {
          count,
          revision: auth.revision,
          until: pause
            ? Infinity
            : Date.now() +
              Math.min(
                300000,
                Math.max(1000 * 2 ** count, http?.retryAfterMs ?? 0),
              ),
          reason: missing
            ? 'missing-key'
            : http?.status === 429
              ? 'rate-limited'
              : remainingMs(deadline) < 2
                ? 'timeout'
                : 'invalid-response',
        });
      }
    } finally {
      this.active.delete(provider);
      await provider.dispose();
    }
    // Never forward the provider error or its cause across the host boundary.
    throw new Error('Provider unavailable');
  }
  documents(
    auth: Authorization,
    texts: readonly string[],
    valid: () => boolean,
  ) {
    const deadlineMs = performance.now() + 30000;
    return this.run(
      auth,
      deadlineMs,
      valid,
      (p) => p.embed(texts, { inputType: 'document', deadlineMs }),
      true,
    );
  }
  async query(
    scope: Scope,
    kind: IndexKind,
    text: string,
    deadline = performance.now() + 5000,
    localWait: LocalWaitOwner = 'router',
  ) {
    const db = this.connection.db;
    const root = typeof scope === 'string' ? scope : scope?.root;
    const auth = this.enabled && authorize(db, root);
    const route = auth && this.route(scope, kind);
    if (auth && route && remainingMs(deadline) > 1200) {
      try {
        const deadlineMs = deadline - 1200;
        const [vector] = await this.run(
          auth,
          deadlineMs,
          () => this.route(scope, kind)?.generation === route.generation,
          (p) => p.embed([text], { inputType: 'query', deadlineMs }),
        );
        return { route, vector, degraded: false };
      } catch {
        // degradation-audit: optional-capability - retry only against the local space below.
      }
    }
    const reader = new VectorIndexReader(db);
    const local = reader.lookup(localSpace(this.local), kind);
    if (!local || !reader.resolve(local) || remainingMs(deadline) <= 200)
      throw new Error('Local index unavailable');
    const localDeadline = localWait === 'host' ? undefined : deadline;
    const [vector] = await withinBudget(
      this.local.embed([text], {
        inputType: 'query',
        deadlineMs: localDeadline,
      }),
      remainingMs(localDeadline) - 200,
      'local query',
    );
    if (vector?.length !== local.dim || !reader.resolve(local))
      throw new Error('Invalid local vector');
    return { route: local, vector, degraded: !!auth };
  }
  reranker(scope: MemoryPartition, localWait: LocalWaitOwner = 'router') {
    const local = isReranker(this.local) ? this.local : null;
    const auth = this.enabled && authorize(this.connection.db, scope.root);
    if (!auth || !auth.config.rerankModel) return local;
    const attempt: IReranker & { degraded: boolean } = {
      degraded: false,
      rerank: async (
        query,
        candidates,
        topK,
        deadline = performance.now() + 5000,
      ) => {
        const valid = () => {
          const predicate = partitionPredicate(scope, 'search');
          const lookup = this.connection.db.prepare(
            `SELECT c.text FROM memory_chunks c JOIN memories m ON m.id=c.memory_id WHERE c.rowid=? AND c.owned=(m.owner_bot_id IS NOT NULL) AND m.quarantined_at IS NULL AND ${predicate.sql}`,
          );
          return (
            candidates.length <= 24 &&
            candidates.every(({ id, text }) => {
              const row = lookup.get(id, ...predicate.params) as
                { text: string } | undefined;
              return row?.text.slice(0, 512) === text;
            })
          );
        };
        if (remainingMs(deadline) > 1200) {
          try {
            return await this.run(auth, deadline - 1200, valid, (p) => {
              if (!isReranker(p)) throw new Error('Reranker unavailable');
              return p.rerank(query, candidates, topK, deadline - 1200);
            });
          } catch {
            // degradation-audit: optional-capability - local ranking uses the original candidate set and deadline.
          }
        }
        attempt.degraded = true;
        if (!local || remainingMs(deadline) <= 200)
          throw new Error('Local reranker unavailable');
        const localDeadline = localWait === 'host' ? undefined : deadline;
        return withinBudget(
          local.rerank(query, candidates, topK, localDeadline),
          remainingMs(localDeadline) - 200,
          'local ranking',
        );
      },
    };
    return attempt;
  }
}
