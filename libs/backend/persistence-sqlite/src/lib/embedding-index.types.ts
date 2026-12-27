import type { Space } from './embedder/embedder.interface';

export const LOCAL_INDEX_SCOPE = '*';
/**
 * Vector namespace kinds.
 *
 * `'knowledge'` was added by TASK_2026_2577_b7a3. Widening this union leaves
 * every pre-existing binary `kind === 'memory'` test compiling and silently
 * wrong, so each one that knowledge can reach was converted to an exhaustive
 * switch with an `assertNeverIndexKind` default. Add a fourth kind only
 * together with the same audit.
 */
export type IndexKind = 'memory' | 'code' | 'knowledge';

/** Makes an unhandled `IndexKind` a compile error instead of a silent fallthrough. */
export function assertNeverIndexKind(kind: never): never {
  throw new RangeError(`Unhandled IndexKind: ${String(kind)}`);
}

/** The two kinds the workspace vector maintenance paths cover. */
export type WorkspaceIndexKind = Exclude<IndexKind, 'knowledge'>;

/**
 * Fails closed at the boundary of a workspace vector path.
 *
 * Those paths were written as binary `memory | code` branches, so a knowledge
 * kind would silently take the code branch: it would be counted as code
 * coverage, rooted as a code root, or read through `code_vector_keys`. Knowledge
 * has its own store, embedding pass and coverage scan, so it must never enter
 * them. Throwing here converts a silent wrong answer into a loud one.
 */
export function assertWorkspaceIndexKind(
  kind: IndexKind,
  site: string,
): asserts kind is WorkspaceIndexKind {
  if (kind === 'knowledge') {
    throw new RangeError(
      `${site} covers memory and code namespaces only; knowledge has its own index`,
    );
  }
}

/**
 * Registry table set per kind. Memory and code share `embedding_index_meta`
 * (migration 0098). Knowledge has its own parallel registry (migration 0104)
 * because D16-REVISED forbids rebuilding the shared one: its `namespace_id`
 * values name the existing vector tables, so a renumbered id would orphan
 * every memory and code vector.
 *
 * The two `AUTOINCREMENT` sequences therefore collide on value — knowledge
 * `namespace_id` 1 and memory `namespace_id` 1 both exist. That is safe only
 * because the vector table base name differs per kind, which is why
 * `VECTOR_BASE_TABLE_BY_KIND` must stay exhaustive.
 */
export interface IndexRegistryTables {
  readonly meta: string;
  readonly jobs: string;
  readonly dirty: string;
}

const SHARED_REGISTRY: IndexRegistryTables = Object.freeze({
  meta: 'embedding_index_meta',
  jobs: 'embedding_index_jobs',
  dirty: 'embedding_index_dirty',
});

export const INDEX_REGISTRY_BY_KIND: Readonly<
  Record<IndexKind, IndexRegistryTables>
> = Object.freeze({
  memory: SHARED_REGISTRY,
  code: SHARED_REGISTRY,
  knowledge: Object.freeze({
    meta: 'knowledge_index_meta',
    jobs: 'knowledge_index_jobs',
    dirty: 'knowledge_index_dirty',
  }),
});

/**
 * Vector table base name per kind. Exhaustive by type, not by ternary: the
 * previous binary ternary gave every non-memory kind the CODE base name, so a
 * knowledge namespace would have been written into `code_symbols_vec_<id>`
 * with no error.
 */
export const VECTOR_BASE_TABLE_BY_KIND: Readonly<Record<IndexKind, string>> =
  Object.freeze({
    memory: 'memory_chunks_vec',
    code: 'code_symbols_vec',
    knowledge: 'knowledge_chunks_vec',
  });

/** Source table whose row deletions must clear the vector, per kind. */
export const VECTOR_DELETE_SOURCE_BY_KIND: Readonly<
  Record<Exclude<IndexKind, 'code'>, string>
> = Object.freeze({
  memory: 'memory_chunks',
  knowledge: 'knowledge_chunk',
});
export type Route = Readonly<{
  namespaceId: number;
  generation: number;
  dim: number;
  selectionRevision: number;
}>;

export interface VectorIndexHandle extends Route {
  readonly kind: IndexKind;
  readonly space: Space;
  readonly table: string;
}

export interface IndexProgress {
  readonly stage: string;
  readonly cursor: string | null;
  readonly completed: number;
  readonly total: number;
  readonly errorCode?: string | null;
}

export interface IndexJob extends IndexProgress {
  readonly generation: number;
  readonly selectionRevision: number;
  readonly sequence: number;
  readonly leaseOwner: string | null;
  readonly leaseExpiry: number | null;
  readonly updatedAt: number;
}

export interface IndexLease extends Route {
  readonly scope: string;
  readonly owner: string;
  readonly sequence: number;
}

export interface DirtyKey {
  readonly sourceKey: string;
  readonly sourceRevision: string;
}
