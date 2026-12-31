import { Injectable, inject } from '@angular/core';
import { ClaudeRpcService } from '@ptah-extension/core';
import type {
  KnowledgeAddSourceParams,
  KnowledgeAddSourceResult,
  KnowledgeCancelPrepareResult,
  KnowledgeCommitSourceResult,
  KnowledgeCoverageResult,
  KnowledgeCreateBaseResult,
  KnowledgeDeleteSourceResult,
  KnowledgeDiscardImportedMemoriesResult,
  KnowledgeExportBaseResult,
  KnowledgeGetBindingParams,
  KnowledgeGetBindingResult,
  KnowledgeGetReviewResult,
  KnowledgeImportBaseResult,
  KnowledgeListBasesResult,
  KnowledgeListDecisionStatesParams,
  KnowledgeListDecisionStatesResult,
  KnowledgeListImportedMemoriesResult,
  KnowledgeSetDecisionStateParams,
  KnowledgeListSourcesResult,
  KnowledgePrepareSourceResult,
  KnowledgeSearchParams,
  KnowledgeSearchResult,
  KnowledgeSetBindingParams,
  KnowledgeSetBindingResult,
  KnowledgeSetReviewDecisionParams,
  KnowledgeSetReviewDecisionResult,
  MemoryRestoreQuarantinedResult,
} from '@ptah-extension/shared';

/**
 * Per-method timeout budget for `knowledge:*` calls.
 *
 * - `LIST_MS` — reads over bounded SQLite: bases, sources, review, binding,
 *   coverage, and the imported memories held for review (one capped page).
 * - `SHORT_MS` — small writes: createBase, addSource, setReviewDecision,
 *   setBinding, cancelPrepare, and accepting or discarding imported memories.
 *   Accepting only lifts the hold; the host queues the vectors for later.
 * - `SEARCH_MS` — hybrid retrieval, which embeds the query locally first.
 * - `PREPARE_MS` — `prepareSource` only STARTS the run and returns a `runId`;
 *   the work itself is reported on `knowledge:progress`. The generous budget
 *   covers the first stage's directory walk on a large folder, not the run.
 * - `COMMIT_MS` — embeds and stores everything kept. This one really is the
 *   whole job, and on a large source it is the longest call in the namespace.
 *   A tighter budget would time the UI out on work that is still succeeding.
 * - `DELETE_MS` — a cascade across five tables in one transaction.
 * - `EXPORT_DIALOG_MS` — the host opens a save dialog inside the call, so the
 *   clock also runs while the user picks a folder. A normal budget would report
 *   a failure for a dialog that is still open.
 * - `IMPORT_DIALOG_MS` — the same for the file dialog, plus the work after it:
 *   the host validates the file and splits every document into passages.
 */
const KNOWLEDGE_RPC_TIMEOUTS = {
  LIST_MS: 10_000,
  SHORT_MS: 8_000,
  SEARCH_MS: 20_000,
  PREPARE_MS: 30_000,
  COMMIT_MS: 600_000,
  DELETE_MS: 60_000,
  EXPORT_DIALOG_MS: 300_000,
  IMPORT_DIALOG_MS: 600_000,
} as const;

/**
 * Thin facade over the `knowledge:` RPC methods.
 *
 * Mirrors `MemoryRpcService`: every method returns the typed `result.data` on
 * success and throws with the RPC error string on failure, so a caller never
 * has to inspect the envelope. The state service above it turns those throws
 * into signals the template can render.
 *
 * A knowledge BASE is not a knowledge BOARD. The board (`corpus:*`) is a
 * workspace-scoped snapshot of session memories; a base is the user's own
 * documents and repositories, prepared locally. They share the Memory tab and
 * nothing else.
 */
@Injectable({ providedIn: 'root' })
export class KnowledgeRpcService {
  private readonly rpc = inject(ClaudeRpcService);

  public async listBases(): Promise<KnowledgeListBasesResult> {
    const result = await this.rpc.call(
      'knowledge:listBases',
      {},
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.LIST_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:listBases failed');
  }

  public async createBase(
    name: string,
    description?: string,
  ): Promise<KnowledgeCreateBaseResult> {
    const result = await this.rpc.call(
      'knowledge:createBase',
      { name, ...(description ? { description } : {}) },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.SHORT_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:createBase failed');
  }

  public async addSource(
    params: KnowledgeAddSourceParams,
  ): Promise<KnowledgeAddSourceResult> {
    const result = await this.rpc.call('knowledge:addSource', params, {
      timeout: KNOWLEDGE_RPC_TIMEOUTS.SHORT_MS,
    });
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:addSource failed');
  }

  public async listSources(
    baseId: string,
  ): Promise<KnowledgeListSourcesResult> {
    const result = await this.rpc.call(
      'knowledge:listSources',
      { baseId },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.LIST_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:listSources failed');
  }

  public async prepareSource(
    sourceId: string,
    restart = false,
  ): Promise<KnowledgePrepareSourceResult> {
    const result = await this.rpc.call(
      'knowledge:prepareSource',
      { sourceId, ...(restart ? { restart: true } : {}) },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.PREPARE_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:prepareSource failed');
  }

  public async cancelPrepare(
    sourceId: string,
  ): Promise<KnowledgeCancelPrepareResult> {
    const result = await this.rpc.call(
      'knowledge:cancelPrepare',
      { sourceId },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.SHORT_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:cancelPrepare failed');
  }

  public async getReview(sourceId: string): Promise<KnowledgeGetReviewResult> {
    const result = await this.rpc.call(
      'knowledge:getReview',
      { sourceId },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.LIST_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:getReview failed');
  }

  public async setReviewDecision(
    params: KnowledgeSetReviewDecisionParams,
  ): Promise<KnowledgeSetReviewDecisionResult> {
    const result = await this.rpc.call('knowledge:setReviewDecision', params, {
      timeout: KNOWLEDGE_RPC_TIMEOUTS.SHORT_MS,
    });
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:setReviewDecision failed');
  }

  public async commitSource(
    sourceId: string,
  ): Promise<KnowledgeCommitSourceResult> {
    const result = await this.rpc.call(
      'knowledge:commitSource',
      { sourceId },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.COMMIT_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:commitSource failed');
  }

  public async deleteSource(
    sourceId: string,
  ): Promise<KnowledgeDeleteSourceResult> {
    const result = await this.rpc.call(
      'knowledge:deleteSource',
      { sourceId },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.DELETE_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:deleteSource failed');
  }

  public async getBinding(
    params: KnowledgeGetBindingParams = {},
  ): Promise<KnowledgeGetBindingResult> {
    const result = await this.rpc.call('knowledge:getBinding', params, {
      timeout: KNOWLEDGE_RPC_TIMEOUTS.LIST_MS,
    });
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:getBinding failed');
  }

  public async setBinding(
    params: KnowledgeSetBindingParams,
  ): Promise<KnowledgeSetBindingResult> {
    const result = await this.rpc.call('knowledge:setBinding', params, {
      timeout: KNOWLEDGE_RPC_TIMEOUTS.SHORT_MS,
    });
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:setBinding failed');
  }

  public async listDecisionStates(
    params: KnowledgeListDecisionStatesParams = {},
  ): Promise<KnowledgeListDecisionStatesResult> {
    const result = await this.rpc.call('knowledge:listDecisionStates', params, {
      timeout: KNOWLEDGE_RPC_TIMEOUTS.LIST_MS,
    });
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:listDecisionStates failed');
  }

  /** `branch: null` clears the area's state; it does not set it to `open`. */
  public async setDecisionState(
    params: KnowledgeSetDecisionStateParams,
  ): Promise<KnowledgeListDecisionStatesResult> {
    const result = await this.rpc.call('knowledge:setDecisionState', params, {
      timeout: KNOWLEDGE_RPC_TIMEOUTS.SHORT_MS,
    });
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:setDecisionState failed');
  }

  public async search(
    params: KnowledgeSearchParams,
  ): Promise<KnowledgeSearchResult> {
    const result = await this.rpc.call('knowledge:search', params, {
      timeout: KNOWLEDGE_RPC_TIMEOUTS.SEARCH_MS,
    });
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:search failed');
  }

  public async coverage(baseId: string): Promise<KnowledgeCoverageResult> {
    const result = await this.rpc.call(
      'knowledge:coverage',
      { baseId },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.LIST_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:coverage failed');
  }

  /** The host opens the save dialog; `failed` tells a write error from a closed dialog. */
  public async exportBase(
    baseId: string,
    options: {
      readonly includeMemories?: boolean;
      readonly workspaceRoot?: string | null;
    } = {},
  ): Promise<KnowledgeExportBaseResult> {
    const { includeMemories, workspaceRoot } = options;
    const result = await this.rpc.call(
      'knowledge:exportBase',
      {
        baseId,
        ...(includeMemories !== undefined ? { includeMemories } : {}),
        // `null` is a scope of its own (the unscoped memories), so it is sent.
        ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.EXPORT_DIALOG_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:exportBase failed');
  }

  /**
   * The host opens the file dialog; `imported: false` means the user closed it.
   * Memories in the file are held for review in `workspaceRoot`.
   */
  public async importBase(
    workspaceRoot: string | null,
  ): Promise<KnowledgeImportBaseResult> {
    const result = await this.rpc.call(
      'knowledge:importBase',
      { workspaceRoot },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.IMPORT_DIALOG_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:importBase failed');
  }

  /** The memories held for review in one workspace, with their full text. */
  public async listImportedMemories(
    workspaceRoot: string | null,
  ): Promise<KnowledgeListImportedMemoriesResult> {
    const result = await this.rpc.call(
      'knowledge:listImportedMemories',
      { workspaceRoot },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.LIST_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:listImportedMemories failed');
  }

  /** Makes held memories active in the workspace they are held in. */
  public async acceptImportedMemories(
    ids: readonly string[],
    workspaceRoot: string | null,
  ): Promise<MemoryRestoreQuarantinedResult> {
    const result = await this.rpc.call(
      'memory:restoreQuarantined',
      { workspaceRoot, ids },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.SHORT_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'memory:restoreQuarantined failed');
  }

  /**
   * Deletes the given memories that are still held for review in the workspace.
   * The host takes 1 to 500 ids and leaves any memory accepted since alone, so
   * `discarded` can be lower than `ids.length`.
   */
  public async discardImportedMemories(
    ids: readonly string[],
    workspaceRoot: string | null,
  ): Promise<KnowledgeDiscardImportedMemoriesResult> {
    const result = await this.rpc.call(
      'knowledge:discardImportedMemories',
      { workspaceRoot, ids },
      { timeout: KNOWLEDGE_RPC_TIMEOUTS.SHORT_MS },
    );
    if (result.isSuccess() && result.data) return result.data;
    throw new Error(result.error || 'knowledge:discardImportedMemories failed');
  }
}
