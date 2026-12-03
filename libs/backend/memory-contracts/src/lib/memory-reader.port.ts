export interface MemoryHit {
  readonly memoryId: string;
  readonly subject: string | null;
  readonly content: string;
  readonly chunkText: string;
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
 * Ordinary (non-bot) path: always the unowned partition. Owned rows are never
 * visible here. Bot reads go through `IBotMemoryAccess` only.
 */
export interface IMemoryReader {
  search(
    query: string,
    topK?: number,
    workspaceRoot?: string,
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
  ): MemoryListPage;
}
