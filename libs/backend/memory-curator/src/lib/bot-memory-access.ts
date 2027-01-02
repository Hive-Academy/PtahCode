/**
 * BotMemoryAccess — the bot-required memory path (`IBotMemoryAccess`).
 *
 * Every method runs the same entry check before any statement or worker
 * call: the access must be admitted (`OWNER_CONTEXT_MISSING`), ownership must
 * be wired and the database open (`MEMORY_UNAVAILABLE`), and the principal
 * (plus a different partition owner) must be live (`OWNER_NOT_LIVE`). The
 * search service performs no liveness check, so async reads check liveness
 * again after their await: a bot tombstoned on another connection while a
 * worker reply or a rerank was pending gets a refusal, not the result.
 *
 * Every delegate receives `access.partition`, which is authoritative over any
 * root in the request.
 */
import { inject, injectable } from 'tsyringe';
import {
  MEMORY_CONTRACT_TOKENS,
  MemoryOwnershipError,
  assertAdmitted,
  type AdmittedBotAccess,
  type IBotMemoryAccess,
  type MemoryHitPage,
  type MemoryListPage,
  type QuarantineRestoreSelector,
} from '@ptah-extension/memory-contracts';
import {
  PLATFORM_TOKENS,
  type MemoryWriteRequest,
  type MemoryWriteResult,
} from '@ptah-extension/platform-core';
import { MEMORY_TOKENS } from './di/tokens';
import { botCacheKeyPrincipal, queueScopeFromAccess } from './memory-partition';
import type {
  MemGetObservationsRequest,
  MemGetObservationsResponse,
  MemSearchIndexFilter,
  MemSearchIndexResponse,
  MemTimelineRequest,
  MemTimelineResponse,
  MemorySearchService,
} from './memory-search.service';
import type { MemoryStore } from './memory.store';
import type { MemoryWriterAdapter } from './memory-writer.adapter';
import type { MemoryOwnerLiveness } from './memory-owner-liveness';
import {
  memoryId,
  type ChunkInsert,
  type Memory,
  type MemoryChunk,
} from './memory.types';

/** Binds the port's payload types to the memory-curator types. */
export interface BotMemoryAccessPayloads {
  readonly searchIndexFilter: MemSearchIndexFilter;
  readonly searchIndexResponse: MemSearchIndexResponse;
  readonly timelineRequest: MemTimelineRequest;
  readonly timelineResponse: MemTimelineResponse;
  readonly getObservationsRequest: MemGetObservationsRequest;
  readonly getObservationsResponse: MemGetObservationsResponse;
  readonly memory: Memory;
  readonly chunk: MemoryChunk;
  readonly chunkInsert: Omit<ChunkInsert, 'memoryId'>;
}

export type BotMemorySearch = Pick<
  MemorySearchService,
  'search' | 'searchIndex' | 'timeline' | 'getObservations'
>;

export type BotMemoryStore = Pick<
  MemoryStore,
  | 'listSnapshot'
  | 'listAll'
  | 'getPartitionRevision'
  | 'getById'
  | 'getChunksAsync'
  | 'setPinned'
  | 'forget'
  | 'restoreQuarantined'
  | 'appendChunks'
  | 'recordUse'
>;

export type BotMemoryWriter = Pick<MemoryWriterAdapter, 'upsertOwned'>;

export type BotMemoryLiveness = Pick<
  MemoryOwnerLiveness,
  'isLive' | 'assertAvailable'
>;

@injectable()
export class BotMemoryAccess implements IBotMemoryAccess<BotMemoryAccessPayloads> {
  constructor(
    @inject(MEMORY_TOKENS.MEMORY_SEARCH)
    private readonly searchService: BotMemorySearch,
    @inject(MEMORY_TOKENS.MEMORY_STORE)
    private readonly store: BotMemoryStore,
    @inject(PLATFORM_TOKENS.MEMORY_WRITER)
    private readonly writer: BotMemoryWriter,
    @inject(MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS)
    private readonly liveness: BotMemoryLiveness,
  ) {}

  async search(
    access: AdmittedBotAccess,
    query: string,
    topK?: number,
  ): Promise<MemoryHitPage> {
    this.enter(access);
    const page = await this.searchService.search(
      query,
      topK,
      { kind: 'workspace', root: access.partition.root },
      access.partition,
      botCacheKeyPrincipal(access),
    );
    this.assertLive(access);
    return page;
  }

  async searchIndex(
    access: AdmittedBotAccess,
    filter: MemSearchIndexFilter,
  ): Promise<MemSearchIndexResponse> {
    this.enter(access);
    const response = await this.searchService.searchIndex(
      { ...filter, workspaceRoot: access.partition.root },
      access.partition,
      botCacheKeyPrincipal(access),
    );
    this.assertLive(access);
    return response;
  }

  async timeline(
    access: AdmittedBotAccess,
    request: MemTimelineRequest,
  ): Promise<MemTimelineResponse> {
    this.enter(access);
    return this.searchService.timeline(
      { ...request, workspaceRoot: access.partition.root },
      access.partition,
    );
  }

  async getObservations(
    access: AdmittedBotAccess,
    request: MemGetObservationsRequest,
  ): Promise<MemGetObservationsResponse> {
    this.enter(access);
    return this.searchService.getObservations(
      request,
      access.partition,
      queueScopeFromAccess(access),
    );
  }

  async listSnapshot(
    access: AdmittedBotAccess,
    limit: number,
  ): Promise<MemoryListPage> {
    this.enter(access);
    const page = await this.store.listSnapshot(
      access.partition.root,
      limit,
      access.partition,
    );
    this.assertLive(access);
    return page;
  }

  listAll(
    access: AdmittedBotAccess,
    tier?: string,
    limit?: number,
    offset?: number,
  ): MemoryListPage {
    this.enter(access);
    return this.store.listAll(
      access.partition.root,
      tier,
      limit,
      offset,
      access.partition,
    );
  }

  getRevision(access: AdmittedBotAccess): number {
    this.enter(access);
    return this.store.getPartitionRevision(access.partition, 'exact');
  }

  getById(access: AdmittedBotAccess, id: string): Memory | null {
    this.enter(access);
    return this.store.getById(memoryId(id), access.partition);
  }

  async getChunks(
    access: AdmittedBotAccess,
    id: string,
  ): Promise<readonly MemoryChunk[]> {
    this.enter(access);
    const chunks = await this.store.getChunksAsync(
      memoryId(id),
      access.partition,
    );
    this.assertLive(access);
    return chunks;
  }

  setPinned(access: AdmittedBotAccess, id: string, pinned: boolean): boolean {
    this.enter(access);
    return this.store.setPinned(memoryId(id), pinned, access);
  }

  forget(access: AdmittedBotAccess, id: string): void {
    this.enter(access);
    this.store.forget(memoryId(id), access);
  }

  restoreQuarantined(
    access: AdmittedBotAccess,
    selector: QuarantineRestoreSelector,
  ): { readonly restored: number } {
    this.enter(access);
    return this.store.restoreQuarantined(
      selector,
      access.partition.root,
      access,
    );
  }

  // Writes are not re-checked after their await: the store checks liveness
  // inside the write transaction, and a write that has committed must not
  // be reported as refused.
  async appendChunks(
    access: AdmittedBotAccess,
    id: string,
    chunks: readonly Omit<ChunkInsert, 'memoryId'>[],
  ): Promise<'appended' | 'ineligible'> {
    this.enter(access);
    return this.store.appendChunks(
      memoryId(id),
      chunks,
      { workspaceRoot: access.partition.root },
      access,
    );
  }

  recordUse(access: AdmittedBotAccess, memoryIds: readonly string[]): void {
    this.enter(access);
    // The store's partition predicate makes a foreign id a no-op.
    this.store.recordUse(memoryIds, access);
  }

  async upsertOwned(
    access: AdmittedBotAccess,
    req: MemoryWriteRequest,
  ): Promise<MemoryWriteResult> {
    this.enter(access);
    return this.writer.upsertOwned(
      access.partition,
      access.principalBotId,
      req,
    );
  }

  /** Admission, availability, liveness — in that order, before any I/O. */
  private enter(access: unknown): asserts access is AdmittedBotAccess {
    assertAdmitted(access);
    this.liveness.assertAvailable();
    this.assertLive(access);
  }

  /** The principal and a different partition owner must both be live. */
  private assertLive(access: AdmittedBotAccess): void {
    const bots = [access.principalBotId];
    const partition = access.partition;
    if (
      partition.kind === 'owned' &&
      partition.ownerBotId !== access.principalBotId
    ) {
      bots.push(partition.ownerBotId);
    }
    for (const botId of bots) {
      if (!this.liveness.isLive(botId)) {
        throw new MemoryOwnershipError(
          'OWNER_NOT_LIVE',
          'The bot that owns this memory operation is no longer live',
        );
      }
    }
  }
}
