import type { UnownedMemoryPartition } from './memory-owner';

/**
 * Reciprocal Rank Fusion smoothing constant used by MemorySearchService's
 * search(). Declared here — the port package both the search implementation
 * and its prompt-injection consumers already depend on — so there is one
 * source for the arithmetic that bounds `MemoryHit.score` below.
 *
 * RRF score = sum(weight / (RRF_SEARCH_K + rank)) over the contributing
 * lists, with per-source weights summing to 1. The maximum reachable score —
 * a hit ranked #1 in every contributing list — is therefore
 * 1 / (RRF_SEARCH_K + 1) ≈ 0.0385.
 */
export const RRF_SEARCH_K = 25;

/**
 * Smallest per-source weight MemorySearchService's search() ever assigns to a
 * single retrieval channel (BM25 or vector) when fusing results. The weight
 * split depends on query token count — short queries (<4 tokens) weight
 * 0.6/0.4, longer queries weight 0.3/0.7 — and 0.3 is the smallest value
 * either channel receives in either case. A hit ranked #1 in only the
 * lower-weighted channel therefore scores at least
 * MIN_SOURCE_WEIGHT / (RRF_SEARCH_K + 1) ≈ 0.0115, never the
 * 0.5 / (RRF_SEARCH_K + 1) an equal-weight split would suggest.
 */
export const MIN_SOURCE_WEIGHT = 0.3;

export interface MemoryHit {
  readonly memoryId: string;
  readonly subject: string | null;
  readonly content: string;
  readonly chunkText: string;
  /** Reciprocal Rank Fusion score; see `RRF_SEARCH_K` for its achievable range. */
  readonly score: number;
  readonly tier: string;
}

export interface MemoryHitPage {
  readonly hits: readonly MemoryHit[];
  readonly bm25Only: boolean;
}

export interface MemoryRecord {
  readonly id: string;
  readonly subject: string | null;
  readonly content: string;
  readonly tier: string;
  readonly kind: string;
  readonly salience: number;
  readonly createdAt: number;
}

export interface MemoryListPage {
  readonly memories: readonly MemoryRecord[];
  readonly total: number;
}

/**
 * Which memories a read covers. `all-workspaces` is always an explicit choice
 * of the caller; a missing workspace root never stands for it. `legacyRoot`
 * adds the rows stored under an open worktree folder (see
 * `UnownedMemoryPartition`).
 */
export type MemoryReadScope =
  | {
      readonly kind: 'workspace';
      readonly root: string;
      readonly legacyRoot?: string;
    }
  | { readonly kind: 'all-workspaces' };

/**
 * Scope for the memories of one workspace, or `null` when `root` is missing or
 * blank. The root is kept as given, because stored roots are matched against it.
 */
export function workspaceScope(
  root: string | undefined | null,
): MemoryReadScope | null {
  return root?.trim() ? { kind: 'workspace', root } : null;
}

/**
 * Ordinary (non-bot) path: always the unowned partition. Owned rows are never
 * visible here. Bot reads go through `IBotMemoryAccess` only.
 */
export interface IMemoryReader {
  search(
    query: string,
    topK: number | undefined,
    scope: MemoryReadScope,
  ): Promise<MemoryHitPage>;
}

/**
 * Ordinary (non-bot) path: always the unowned partition. Bot listings and
 * revisions go through `IBotMemoryAccess` only.
 */
export interface IMemoryLister {
  /** Host-backed session-start snapshot. Implementations without a worker may omit it. */
  listSnapshot?(workspaceRoot: string, limit: number): Promise<MemoryListPage>;
  /** Monotonic revision of writes on the owning SQLite connection, when available. */
  getRevision?(): number;
  listAll(
    workspaceRoot?: string,
    tier?: string,
    limit?: number,
    offset?: number,
    /** Replaces `workspaceRoot` when given. */
    partition?: UnownedMemoryPartition,
  ): MemoryListPage;
}
