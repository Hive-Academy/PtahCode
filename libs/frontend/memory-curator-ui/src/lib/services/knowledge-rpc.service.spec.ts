/**
 * KnowledgeRpcService — RPC roundtrip tests.
 *
 * Stubs `ClaudeRpcService.call` to verify, for each of the
 * `knowledge:*` methods:
 *   1. The RPC name is the one the host registry declares.
 *   2. The parameters are forwarded unchanged, with a timeout option.
 *   3. `result.data` is returned on success.
 *   4. A failure throws with the RPC error string.
 *
 * Mirrors `memory-rpc.service.spec.ts`, including its `okResult` / `errResult`
 * factories, so both suites exercise the same `RpcResult.isSuccess` contract.
 */
import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService } from '@ptah-extension/core';
import { KNOWLEDGE_RPC_METHOD_NAMES } from '@ptah-extension/shared';
import { KnowledgeRpcService } from './knowledge-rpc.service';

describe('KnowledgeRpcService', () => {
  let service: KnowledgeRpcService;
  let rpcCall: jest.Mock;

  beforeEach(() => {
    rpcCall = jest.fn();
    TestBed.configureTestingModule({
      providers: [
        KnowledgeRpcService,
        {
          provide: ClaudeRpcService,
          useValue: { call: rpcCall as unknown as ClaudeRpcService['call'] },
        },
      ],
    });
    service = TestBed.inject(KnowledgeRpcService);
  });

  const okResult = <T>(data: T) => ({
    success: true,
    isSuccess: () => true,
    data,
  });
  const errResult = (error: string) => ({
    success: false,
    isSuccess: () => false,
    error,
  });

  const anyTimeout = expect.objectContaining({ timeout: expect.any(Number) });

  // -------------------------------------------------------------------------
  // Bases
  // -------------------------------------------------------------------------

  it('listBases() calls knowledge:listBases with no parameters', async () => {
    const payload = { bases: [] };
    rpcCall.mockResolvedValue(okResult(payload));

    expect(await service.listBases()).toEqual(payload);
    expect(rpcCall).toHaveBeenCalledWith('knowledge:listBases', {}, anyTimeout);
  });

  it('createBase() omits description when it is not given', async () => {
    rpcCall.mockResolvedValue(okResult({ base: { id: 'b1' } }));

    await service.createBase('Product docs');

    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:createBase',
      { name: 'Product docs' },
      anyTimeout,
    );
  });

  it('createBase() forwards the description when it is given', async () => {
    rpcCall.mockResolvedValue(okResult({ base: { id: 'b1' } }));

    await service.createBase('Product docs', 'Public handbook');

    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:createBase',
      { name: 'Product docs', description: 'Public handbook' },
      anyTimeout,
    );
  });

  // -------------------------------------------------------------------------
  // Sources
  // -------------------------------------------------------------------------

  it('addSource() forwards the parameter object unchanged', async () => {
    rpcCall.mockResolvedValue(okResult({ source: { id: 's1' } }));
    const params = {
      baseId: 'b1',
      kind: 'markdown-folder' as const,
      title: 'Handbook',
      rootPath: '/tmp/fixture/handbook',
      capturedDate: '2026-01-02',
    };

    await service.addSource(params);

    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:addSource',
      params,
      anyTimeout,
    );
  });

  it('listSources() calls knowledge:listSources with the base id', async () => {
    const payload = { sources: [] };
    rpcCall.mockResolvedValue(okResult(payload));

    expect(await service.listSources('b1')).toEqual(payload);
    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:listSources',
      { baseId: 'b1' },
      anyTimeout,
    );
  });

  it('prepareSource() omits restart by default and sends it when asked', async () => {
    rpcCall.mockResolvedValue(okResult({ runId: 'r1', startedAt: 1 }));

    await service.prepareSource('s1');
    expect(rpcCall).toHaveBeenLastCalledWith(
      'knowledge:prepareSource',
      { sourceId: 's1' },
      anyTimeout,
    );

    await service.prepareSource('s1', true);
    expect(rpcCall).toHaveBeenLastCalledWith(
      'knowledge:prepareSource',
      { sourceId: 's1', restart: true },
      anyTimeout,
    );
  });

  it('cancelPrepare() returns cancelled:false without throwing', async () => {
    // No run in flight is the normal state, not an error.
    rpcCall.mockResolvedValue(okResult({ cancelled: false, stage: null }));

    expect(await service.cancelPrepare('s1')).toEqual({
      cancelled: false,
      stage: null,
    });
  });

  it('deleteSource() uses a budget long enough for the cascade', async () => {
    rpcCall.mockResolvedValue(
      okResult({
        documentCount: 3,
        chunkCount: 40,
        conceptCount: 2,
        linkCount: 6,
        vectorCount: 40,
      }),
    );

    await service.deleteSource('s1');

    const [, , options] = rpcCall.mock.calls[0];
    expect(options.timeout).toBeGreaterThanOrEqual(60_000);
  });

  // -------------------------------------------------------------------------
  // Review and commit
  // -------------------------------------------------------------------------

  it('getReview() returns the review payload', async () => {
    const payload = {
      sourceId: 's1',
      syncState: 'review' as const,
      documents: [],
      rejectedCount: 0,
      flaggedCount: 1,
      pendingChunkCount: 12,
    };
    rpcCall.mockResolvedValue(okResult(payload));

    expect(await service.getReview('s1')).toEqual(payload);
    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:getReview',
      { sourceId: 's1' },
      anyTimeout,
    );
  });

  it('setReviewDecision() forwards a document-level exclusion with its reason', async () => {
    rpcCall.mockResolvedValue(okResult({ affectedDocumentCount: 1 }));
    const params = {
      sourceId: 's1',
      documentId: 'd9',
      decision: 'exclude' as const,
      reason: 'Draft page',
    };

    await service.setReviewDecision(params);

    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:setReviewDecision',
      params,
      anyTimeout,
    );
  });

  it('commitSource() gets the longest budget in the namespace', async () => {
    rpcCall.mockResolvedValue(
      okResult({
        storedDocumentCount: 4,
        storedChunkCount: 52,
        conceptCount: 7,
        excludedDocumentCount: 1,
      }),
    );

    await service.commitSource('s1');

    const [, , options] = rpcCall.mock.calls[0];
    // Commit embeds and stores everything kept, so the call really is the job.
    expect(options.timeout).toBeGreaterThanOrEqual(600_000);
  });

  // -------------------------------------------------------------------------
  // Binding, search, coverage
  // -------------------------------------------------------------------------

  it('getBinding() sends an empty object when no scope is given', async () => {
    rpcCall.mockResolvedValue(
      okResult({ baseId: null, enabled: false, disclosureAckAt: null }),
    );

    const result = await service.getBinding();

    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:getBinding',
      {},
      anyTimeout,
    );
    // baseId null means no base is on here: the normal state, never an error.
    expect(result.baseId).toBeNull();
  });

  it('getBinding() forwards the workspace scope when it is given', async () => {
    rpcCall.mockResolvedValue(
      okResult({ baseId: 'b1', enabled: true, disclosureAckAt: 10 }),
    );

    await service.getBinding({ workspaceRoot: '/tmp/fixture/project' });

    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:getBinding',
      { workspaceRoot: '/tmp/fixture/project' },
      anyTimeout,
    );
  });

  it('setBinding() forwards the U8 disclosure acknowledgement', async () => {
    rpcCall.mockResolvedValue(okResult({ enabled: true, disclosureAckAt: 10 }));
    const params = {
      baseId: 'b1',
      workspaceRoot: '/tmp/fixture/project',
      enabled: true,
      disclosureAcknowledged: true,
    };

    await service.setBinding(params);

    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:setBinding',
      params,
      anyTimeout,
    );
  });

  it('search() forwards the query parameters unchanged', async () => {
    const payload = {
      cards: [],
      branch: 'open' as const,
      outcome: 'ok' as const,
    };
    rpcCall.mockResolvedValue(okResult(payload));
    const params = { baseId: 'b1', query: 'webhook retries', limit: 5 };

    expect(await service.search(params)).toEqual(payload);
    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:search',
      params,
      anyTimeout,
    );
  });

  it('coverage() calls knowledge:coverage with the base id', async () => {
    const payload = { rows: [] };
    rpcCall.mockResolvedValue(okResult(payload));

    expect(await service.coverage('b1')).toEqual(payload);
    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:coverage',
      { baseId: 'b1' },
      anyTimeout,
    );
  });

  // -------------------------------------------------------------------------
  // Export and import
  // -------------------------------------------------------------------------

  it('exportBase() sends the base id and waits for the save dialog', async () => {
    const payload = {
      saved: true,
      failed: false,
      fileName: 'handbook.json',
      sourceCount: 1,
      documentCount: 4,
      memoryCount: 0,
      byteSize: 2048,
    };
    rpcCall.mockResolvedValue(okResult(payload));

    expect(await service.exportBase('b1')).toEqual(payload);
    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:exportBase',
      { baseId: 'b1' },
      { timeout: 300_000 },
    );
  });

  it('importBase() sends the receiving workspace and waits for the file dialog', async () => {
    const payload = {
      imported: false,
      base: null,
      sourceCount: 0,
      documentCount: 0,
      droppedLinkCount: 0,
      renamed: false,
      memoriesImported: 0,
      memoryDuplicateCount: 0,
    };
    rpcCall.mockResolvedValue(okResult(payload));

    expect(await service.importBase('/tmp/fixture/project')).toEqual(payload);
    expect(rpcCall).toHaveBeenCalledWith(
      'knowledge:importBase',
      { workspaceRoot: '/tmp/fixture/project' },
      { timeout: 600_000 },
    );
  });

  it.each([['/tmp/fixture/project'], [null]])(
    'exportBase() forwards the memory choice with the scope %s',
    async (workspaceRoot) => {
      rpcCall.mockResolvedValue(okResult({ saved: false, failed: false }));

      await service.exportBase('b1', { includeMemories: true, workspaceRoot });

      expect(rpcCall).toHaveBeenCalledWith(
        'knowledge:exportBase',
        { baseId: 'b1', includeMemories: true, workspaceRoot },
        { timeout: 300_000 },
      );
    },
  );

  it.each([['/tmp/fixture/project'], [null]])(
    'listImportedMemories() returns the memories held in the scope %s',
    async (workspaceRoot) => {
      const payload = { items: [], total: 0 };
      rpcCall.mockResolvedValue(okResult(payload));

      expect(await service.listImportedMemories(workspaceRoot)).toEqual(
        payload,
      );
      expect(rpcCall).toHaveBeenCalledWith(
        'knowledge:listImportedMemories',
        { workspaceRoot },
        { timeout: 10_000 },
      );
    },
  );

  it.each([['/tmp/fixture/project'], [null]])(
    'acceptImportedMemories() restores exactly the given ids in the scope %s',
    async (workspaceRoot) => {
      rpcCall.mockResolvedValue(okResult({ restored: 2 }));

      expect(
        await service.acceptImportedMemories(['m1', 'm2'], workspaceRoot),
      ).toEqual({ restored: 2 });
      expect(rpcCall).toHaveBeenCalledWith(
        'memory:restoreQuarantined',
        { workspaceRoot, ids: ['m1', 'm2'] },
        { timeout: 8_000 },
      );
    },
  );

  it.each([['/tmp/fixture/project'], [null]])(
    'discardImportedMemories() discards exactly the given ids in the scope %s',
    async (workspaceRoot) => {
      rpcCall.mockResolvedValue(okResult({ discarded: 1 }));

      expect(
        await service.discardImportedMemories(['m1', 'm2'], workspaceRoot),
      ).toEqual({ discarded: 1 });
      expect(rpcCall).toHaveBeenCalledTimes(1);
      expect(rpcCall).toHaveBeenCalledWith(
        'knowledge:discardImportedMemories',
        { workspaceRoot, ids: ['m1', 'm2'] },
        { timeout: 8_000 },
      );
    },
  );

  // -------------------------------------------------------------------------
  // Failure path and registry parity
  // -------------------------------------------------------------------------

  it.each([
    ['listBases', () => service.listBases()],
    ['createBase', () => service.createBase('n')],
    [
      'addSource',
      () =>
        service.addSource({
          baseId: 'b1',
          kind: 'markdown-folder',
          title: 't',
          rootPath: '/tmp/x',
          capturedDate: '2026-01-02',
        }),
    ],
    ['listSources', () => service.listSources('b1')],
    ['prepareSource', () => service.prepareSource('s1')],
    ['cancelPrepare', () => service.cancelPrepare('s1')],
    ['getReview', () => service.getReview('s1')],
    [
      'setReviewDecision',
      () => service.setReviewDecision({ sourceId: 's1', decision: 'keep' }),
    ],
    ['commitSource', () => service.commitSource('s1')],
    ['deleteSource', () => service.deleteSource('s1')],
    ['getBinding', () => service.getBinding()],
    ['setBinding', () => service.setBinding({ baseId: 'b1', enabled: false })],
    ['listDecisionStates', () => service.listDecisionStates()],
    [
      'setDecisionState',
      () => service.setDecisionState({ area: 'authentication', branch: null }),
    ],
    ['search', () => service.search({ baseId: 'b1', query: 'q' })],
    ['coverage', () => service.coverage('b1')],
    ['exportBase', () => service.exportBase('b1')],
    ['importBase', () => service.importBase(null)],
    ['listImportedMemories', () => service.listImportedMemories(null)],
    [
      'acceptImportedMemories',
      () => service.acceptImportedMemories(['m1'], null),
    ],
    [
      'discardImportedMemories',
      () => service.discardImportedMemories(['m1'], null),
    ],
  ])('%s() throws the RPC error string on failure', async (name, invoke) => {
    rpcCall.mockResolvedValue(errResult(`knowledge:${name} exploded`));

    await expect(invoke()).rejects.toThrow(`knowledge:${name} exploded`);
  });

  it('throws a named fallback when the host returns no error text', async () => {
    rpcCall.mockResolvedValue({ success: false, isSuccess: () => false });

    await expect(service.listBases()).rejects.toThrow(
      'knowledge:listBases failed',
    );
  });

  it('covers every method the host registry declares', async () => {
    rpcCall.mockResolvedValue(okResult({}));

    await service.listBases();
    await service.createBase('n');
    await service.addSource({
      baseId: 'b1',
      kind: 'markdown-folder',
      title: 't',
      rootPath: '/tmp/x',
      capturedDate: '2026-01-02',
    });
    await service.listSources('b1');
    await service.prepareSource('s1');
    await service.cancelPrepare('s1');
    await service.getReview('s1');
    await service.setReviewDecision({ sourceId: 's1', decision: 'keep' });
    await service.commitSource('s1');
    await service.deleteSource('s1');
    await service.getBinding();
    await service.setBinding({ baseId: 'b1', enabled: false });
    await service.listDecisionStates();
    await service.setDecisionState({ area: 'authentication', branch: null });
    await service.search({ baseId: 'b1', query: 'q' });
    await service.coverage('b1');
    await service.exportBase('b1');
    await service.importBase(null);
    await service.listImportedMemories(null);
    await service.discardImportedMemories(['m1'], null);

    const called = rpcCall.mock.calls.map(([method]) => method as string);
    expect([...called].sort()).toEqual([...KNOWLEDGE_RPC_METHOD_NAMES].sort());
  });
});
