/**
 * KnowledgeStateService — pane state tests.
 *
 * Stubs `KnowledgeRpcService` and `AppStateManager`. What the suite proves:
 *   - Reads fill the signals and select the first base.
 *   - A failure becomes an `error` signal with the host's own message; nothing
 *     here throws at the template.
 *   - A `knowledge:progress` push updates the tick, is dropped for another
 *     base, and opens the review when the run reaches the `review` stage.
 *   - Review decisions are optimistic and roll back on refusal.
 *   - `setBinding` sends the U8 acknowledgement only when enabling (U8).
 *   - Commit, delete, export and import produce receipts the user can check.
 */
import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { AppStateManager } from '@ptah-extension/core';
import { MESSAGE_TYPES } from '@ptah-extension/shared';
import { KnowledgeLibraryPaneComponent } from '../components/knowledge-library-pane.component';
import { KnowledgeRpcService } from './knowledge-rpc.service';
import {
  KnowledgeStateService,
  knowledgeStageLabel,
} from './knowledge-state.service';

const base = (id: string, name = `Base ${id}`) => ({
  id,
  name,
  description: null,
  sourceCount: 0,
  documentCount: 0,
  chunkCount: 0,
  conceptCount: 0,
  lastPreparedAt: null,
  createdAt: 1,
});

const source = (id: string, baseId = 'b1', importing = false) => ({
  id,
  baseId,
  kind: 'markdown-folder' as const,
  title: `Source ${id}`,
  rootPath: '/tmp/fixture/docs',
  imported: importing,
  importing,
  sourceUrl: null,
  capturedDate: '2026-01-02',
  revision: null,
  enabled: true,
  syncState: 'idle' as const,
  lastError: null,
  lastSyncedAt: null,
  documentCount: 0,
  chunkCount: 0,
});

const reviewDoc = (id: string, decision: 'keep' | 'exclude' | null = null) => ({
  id,
  relativePath: `docs/${id}.md`,
  title: `Doc ${id}`,
  qualityStatus: 'pass' as const,
  qualityReason: null,
  origin: 'user-authored' as const,
  language: 'en',
  chunkCount: 4,
  duplicateOfDocumentId: null,
  containmentRatio: null,
  redactedSecretCount: 0,
  hiddenCharacterCount: 0,
  decision,
  preview: 'A short extract.',
});

const memory = (id: string) => ({
  id,
  tier: 'core' as const,
  kind: 'preference' as const,
  subject: `Subject ${id}`,
  content: `Content ${id}`,
  request: null,
  investigated: null,
  learned: null,
  completed: null,
  nextSteps: null,
  concepts: [],
  files: [],
  passages: [`Content ${id}`],
});

const progressTick = (overrides: Record<string, unknown> = {}) => ({
  runId: 'r1',
  sourceId: 's1',
  baseId: 'b1',
  stage: 'extract' as const,
  done: 3,
  total: 10,
  current: 'docs/a.md',
  at: 1,
  ...overrides,
});

describe('KnowledgeStateService', () => {
  let service: KnowledgeStateService;
  let rpc: {
    listBases: jest.Mock;
    createBase: jest.Mock;
    addSource: jest.Mock;
    listSources: jest.Mock;
    prepareSource: jest.Mock;
    cancelPrepare: jest.Mock;
    getReview: jest.Mock;
    setReviewDecision: jest.Mock;
    commitSource: jest.Mock;
    deleteSource: jest.Mock;
    getBinding: jest.Mock;
    setBinding: jest.Mock;
    listDecisionStates: jest.Mock;
    setDecisionState: jest.Mock;
    search: jest.Mock;
    coverage: jest.Mock;
    exportBase: jest.Mock;
    importBase: jest.Mock;
    listImportedMemories: jest.Mock;
    acceptImportedMemories: jest.Mock;
    discardImportedMemories: jest.Mock;
  };
  const workspaceInfo = signal<{ path: string } | null>({
    path: '/tmp/fixture/project',
  });
  const AREAS = ['tenancy-model', 'authentication', 'billing-model'] as const;

  beforeEach(() => {
    rpc = {
      listBases: jest.fn().mockResolvedValue({ bases: [] }),
      createBase: jest.fn(),
      addSource: jest.fn(),
      listSources: jest.fn().mockResolvedValue({ sources: [] }),
      prepareSource: jest.fn().mockResolvedValue({ runId: 'r1', startedAt: 1 }),
      cancelPrepare: jest
        .fn()
        .mockResolvedValue({ cancelled: false, stage: null }),
      getReview: jest.fn(),
      setReviewDecision: jest
        .fn()
        .mockResolvedValue({ affectedDocumentCount: 1 }),
      commitSource: jest.fn(),
      deleteSource: jest.fn(),
      getBinding: jest.fn().mockResolvedValue({
        baseId: null,
        enabled: false,
        disclosureAckAt: null,
        decisionBranch: null,
      }),
      setBinding: jest.fn(),
      listDecisionStates: jest
        .fn()
        .mockResolvedValue({ areas: AREAS, states: [] }),
      setDecisionState: jest
        .fn()
        .mockResolvedValue({ areas: AREAS, states: [] }),
      search: jest.fn(),
      coverage: jest.fn(),
      exportBase: jest.fn(),
      importBase: jest.fn(),
      listImportedMemories: jest
        .fn()
        .mockResolvedValue({ items: [], total: 0 }),
      acceptImportedMemories: jest.fn(),
      discardImportedMemories: jest.fn(),
    };
    workspaceInfo.set({ path: '/tmp/fixture/project' });

    TestBed.configureTestingModule({
      providers: [
        KnowledgeStateService,
        { provide: KnowledgeRpcService, useValue: rpc },
        { provide: AppStateManager, useValue: { workspaceInfo } },
      ],
    });
    service = TestBed.inject(KnowledgeStateService);
  });

  // -------------------------------------------------------------------------
  // Bases and sources
  // -------------------------------------------------------------------------

  it('refreshBases() fills the list and selects the first base', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });

    await service.refreshBases();

    expect(service.basesState()).toBe('ready');
    expect(service.bases()).toHaveLength(2);
    expect(service.selectedBaseId()).toBe('b1');
    expect(service.selectedBase()?.name).toBe('Base b1');
    expect(service.sources()).toHaveLength(1);
  });

  it('refreshBases() keeps an existing selection', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
    await service.refreshBases();
    await service.selectBase('b2');

    await service.refreshBases();

    expect(service.selectedBaseId()).toBe('b2');
  });

  it('refreshBases() drops a selection the host no longer lists', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    await service.refreshBases();
    rpc.listBases.mockResolvedValue({ bases: [base('b2')] });

    await service.refreshBases();

    // The stale id is cleared, then the first remaining base is selected.
    expect(service.selectedBaseId()).toBe('b2');
  });

  it('refreshBases() reports a failure instead of throwing', async () => {
    rpc.listBases.mockRejectedValue(new Error('knowledge:listBases exploded'));

    await service.refreshBases();

    expect(service.basesState()).toBe('error');
    expect(service.error()).toBe('knowledge:listBases exploded');
  });

  it('createBase() refuses an empty name without calling the host', async () => {
    await service.createBase('   ');

    expect(rpc.createBase).not.toHaveBeenCalled();
    expect(service.error()).toBe('A knowledge base needs a name.');
  });

  it('createBase() appends the new base and selects it', async () => {
    rpc.createBase.mockResolvedValue({ base: base('b9', 'Handbook') });
    rpc.listBases.mockResolvedValue({ bases: [base('b9', 'Handbook')] });

    await service.createBase('  Handbook  ', '  Public  ');

    expect(rpc.createBase).toHaveBeenCalledWith('Handbook', 'Public');
    expect(service.selectedBaseId()).toBe('b9');
    expect(service.bases().map((b) => b.id)).toEqual(['b9']);
  });

  it('addSource() refuses without a selected base', async () => {
    await service.addSource({
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath: '/tmp/fixture/docs',
      capturedDate: '2026-01-02',
    });

    expect(rpc.addSource).not.toHaveBeenCalled();
    expect(service.error()).toBe('Choose a knowledge base first.');
  });

  it('addSource() trims and forwards the folder', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    await service.refreshBases();
    rpc.addSource.mockResolvedValue({ source: source('s1') });

    await service.addSource({
      kind: 'local-repo',
      title: '  App  ',
      rootPath: '  /tmp/fixture/app  ',
      capturedDate: '2026-01-02',
    });

    expect(rpc.addSource).toHaveBeenCalledWith({
      baseId: 'b1',
      kind: 'local-repo',
      title: 'App',
      rootPath: '/tmp/fixture/app',
      capturedDate: '2026-01-02',
    });
    expect(service.sources()).toHaveLength(1);
  });

  it('addSource() refuses an empty folder', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    await service.refreshBases();

    await service.addSource({
      kind: 'markdown-folder',
      title: 'Docs',
      rootPath: '   ',
      capturedDate: '2026-01-02',
    });

    expect(rpc.addSource).not.toHaveBeenCalled();
    expect(service.error()).toBe('A source needs a name and a folder.');
  });

  // -------------------------------------------------------------------------
  // Progress pushes
  // -------------------------------------------------------------------------

  it('handles a knowledge:progress push into the tick and its label', () => {
    service.handleMessage({
      type: MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
      payload: progressTick(),
    });

    expect(service.progress()?.done).toBe(3);
    expect(service.progressLabel()).toBe('Reading text — 3 of 10');
  });

  it('says the stage without counts while the total is unknown', () => {
    service.handleMessage({
      type: MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
      payload: progressTick({ stage: 'discover', total: null }),
    });

    expect(service.progressLabel()).toBe('Finding files…');
  });

  it('drops a progress push for another base', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    await service.refreshBases();

    service.handleMessage({
      type: MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
      payload: progressTick({ baseId: 'other' }),
    });

    expect(service.progress()).toBeNull();
  });

  it('ignores an unrelated message type and an empty payload', () => {
    service.handleMessage({
      type: 'indexing:progress',
      payload: progressTick(),
    });
    service.handleMessage({ type: MESSAGE_TYPES.KNOWLEDGE_PROGRESS });

    expect(service.progress()).toBeNull();
  });

  it('opens the review when the run reaches the review stage', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    await service.refreshBases();
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 1,
      flaggedCount: 2,
      pendingChunkCount: 0,
    });

    service.handleMessage({
      type: MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
      payload: progressTick({ stage: 'review' }),
    });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(rpc.getReview).toHaveBeenCalledWith('s1');
    expect(service.reviewSourceId()).toBe('s1');
    expect(service.reviewFlaggedCount()).toBe(2);
    // The bar is cleared: the run is waiting for the user, not working.
    expect(service.progress()).toBeNull();
  });

  describe('a source that an import still runs', () => {
    const settle = async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    };
    const reviewReached = () =>
      service.handleMessage({
        type: MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
        payload: progressTick({ stage: 'review' }),
      });

    it('does not open the review for an importing source', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
      rpc.listSources.mockResolvedValue({
        sources: [source('s1', 'b1', true)],
      });
      await service.refreshBases();

      reviewReached();
      await settle();

      expect(rpc.getReview).not.toHaveBeenCalled();
      expect(service.reviewSourceId()).toBeNull();
      expect(service.progress()).toBeNull();
    });

    it('does not open it with no base selected either', async () => {
      rpc.listBases.mockResolvedValue({ bases: [] });
      rpc.listSources.mockResolvedValue({
        sources: [source('s1', 'b1', true)],
      });
      await service.refreshBases();

      reviewReached();
      await settle();

      expect(rpc.getReview).not.toHaveBeenCalled();
      expect(service.reviewSourceId()).toBeNull();
    });

    it('still opens the review for a source that is not importing', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
      rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
      await service.refreshBases();
      rpc.getReview.mockResolvedValue({
        sourceId: 's1',
        syncState: 'review',
        documents: [reviewDoc('d1')],
        rejectedCount: 0,
        flaggedCount: 0,
        pendingChunkCount: 0,
      });

      reviewReached();
      await settle();

      expect(rpc.getReview).toHaveBeenCalledWith('s1');
      expect(service.reviewSourceId()).toBe('s1');
    });

    it('opens the review when the read of the sources fails', async () => {
      rpc.listBases.mockResolvedValue({ bases: [] });
      rpc.listSources.mockRejectedValue(new Error('offline'));
      await service.refreshBases();
      rpc.getReview.mockResolvedValue({
        sourceId: 's1',
        syncState: 'review',
        documents: [reviewDoc('d1')],
        rejectedCount: 0,
        flaggedCount: 0,
        pendingChunkCount: 0,
      });

      reviewReached();
      await settle();

      expect(rpc.getReview).toHaveBeenCalledWith('s1');
      expect(service.reviewSourceId()).toBe('s1');
    });

    it('shows no error for a review that failed after another base was chosen', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
      rpc.listSources.mockImplementation((baseId: string) =>
        Promise.resolve({
          sources: [source(baseId === 'b1' ? 's1' : 's2', baseId)],
        }),
      );
      await service.refreshBases();
      let failReview: () => void = () => undefined;
      rpc.getReview.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            failReview = () => reject(new Error('The review is gone'));
          }),
      );

      const opening = service.openReview('s1', 'b1');
      await service.selectBase('b2');
      failReview();
      await opening;

      expect(service.selectedBaseId()).toBe('b2');
      expect(service.error()).toBeNull();
      expect(service.reviewState()).not.toBe('error');
      expect(service.reviewSourceId()).toBeNull();
      expect(service.reviewDocuments()).toEqual([]);
    });

    it('opens the review of a source that is missing from the list', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
      rpc.listSources.mockRejectedValue(new Error('offline'));
      await service.refreshBases();
      expect(service.selectedBaseId()).toBe('b1');
      rpc.getReview.mockResolvedValue({
        sourceId: 's1',
        syncState: 'review',
        documents: [reviewDoc('d1')],
        rejectedCount: 0,
        flaggedCount: 0,
        pendingChunkCount: 0,
      });

      reviewReached();
      await settle();

      expect(rpc.getReview).toHaveBeenCalledWith('s1');
      expect(service.reviewSourceId()).toBe('s1');
      expect(service.reviewState()).toBe('ready');
    });

    it('does not open a review under a base chosen while it was read', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
      let releaseFirst: () => void = () => undefined;
      let hold = false;
      rpc.listSources.mockImplementation((baseId: string) => {
        if (baseId === 'b1' && hold) {
          hold = false;
          return new Promise((resolve) => {
            releaseFirst = () => resolve({ sources: [source('s1', 'b1')] });
          });
        }
        return Promise.resolve({
          sources: [source(baseId === 'b1' ? 's1' : 's2', baseId)],
        });
      });
      await service.refreshBases();
      expect(service.selectedBaseId()).toBe('b1');
      hold = true;

      reviewReached();
      await settle();
      await service.selectBase('b2');
      releaseFirst();
      await settle();

      expect(service.selectedBaseId()).toBe('b2');
      expect(rpc.getReview).not.toHaveBeenCalled();
      expect(service.reviewSourceId()).toBeNull();
    });

    it('drops a review that is read after another base was chosen', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
      // Choosing b2 closes the review, so the review number or the base
      // comparison can drop this late read. The spec "opened again after b2
      // was chosen" is the one that tests the base comparison alone.
      rpc.listSources.mockImplementation((baseId: string) =>
        Promise.resolve({
          sources:
            baseId === 'b1'
              ? [source('s1', 'b1')]
              : [source('s1', 'b2'), source('s2', 'b2')],
        }),
      );
      await service.refreshBases();
      let releaseReview: () => void = () => undefined;
      rpc.getReview.mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseReview = () =>
              resolve({
                sourceId: 's1',
                syncState: 'review',
                documents: [reviewDoc('d1')],
                rejectedCount: 0,
                flaggedCount: 0,
                pendingChunkCount: 0,
              });
          }),
      );

      const opening = service.openReview('s1', 'b1');
      await service.selectBase('b2');
      releaseReview();
      await opening;

      expect(service.selectedBaseId()).toBe('b2');
      expect(service.reviewSourceId()).toBeNull();
      expect(service.reviewState()).not.toBe('ready');
      expect(service.reviewDocuments()).toEqual([]);
    });

    it('drops a review of b1 that was opened again after b2 was chosen', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
      // s1 stays in the list of b2, and the review still points at s1, so
      // only the base comparison can drop the late read.
      rpc.listSources.mockImplementation((baseId: string) =>
        Promise.resolve({
          sources:
            baseId === 'b1'
              ? [source('s1', 'b1')]
              : [source('s1', 'b2'), source('s2', 'b2')],
        }),
      );
      await service.refreshBases();
      const releases: Array<() => void> = [];
      rpc.getReview.mockImplementation(
        () =>
          new Promise((resolve) => {
            releases.push(() =>
              resolve({
                sourceId: 's1',
                syncState: 'review',
                documents: [reviewDoc('d1')],
                rejectedCount: 0,
                flaggedCount: 0,
                pendingChunkCount: 0,
              }),
            );
          }),
      );

      const first = service.openReview('s1', 'b1');
      await service.selectBase('b2');
      const again = service.openReview('s1', 'b1');
      releases.forEach((release) => release());
      await Promise.all([first, again]);

      expect(service.selectedBaseId()).toBe('b2');
      expect(service.reviewSourceId()).toBeNull();
      expect(service.reviewState()).not.toBe('ready');
      expect(service.reviewDocuments()).toEqual([]);
    });

    it('keeps the review of s2 when the first read of s1 ends late', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
      rpc.listSources.mockImplementation((baseId: string) =>
        Promise.resolve({
          sources: [source(baseId === 'b1' ? 's1' : 's2', baseId)],
        }),
      );
      await service.refreshBases();
      const releases: Record<string, () => void> = {};
      rpc.getReview.mockImplementation(
        (sourceId: string) =>
          new Promise((resolve) => {
            releases[sourceId] = () =>
              resolve({
                sourceId,
                syncState: 'review',
                documents: [reviewDoc(`doc-of-${sourceId}`)],
                rejectedCount: 0,
                flaggedCount: 0,
                pendingChunkCount: 0,
              });
          }),
      );

      const first = service.openReview('s1');
      await service.selectBase('b2');
      const second = service.openReview('s2');
      releases['s1']();
      await first;

      expect(service.reviewSourceId()).toBe('s2');
      expect(service.reviewState()).toBe('loading');
      expect(service.reviewDocuments()).toEqual([]);

      releases['s2']();
      await second;
      expect(service.reviewState()).toBe('ready');
      expect(service.reviewDocuments().map((d) => d.id)).toEqual(['doc-of-s2']);
    });

    it('drops a review that is read after the user closed it', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
      rpc.listSources.mockResolvedValue({ sources: [source('s1', 'b1')] });
      await service.refreshBases();
      let releaseReview: () => void = () => undefined;
      rpc.getReview.mockImplementation(
        () =>
          new Promise((resolve) => {
            releaseReview = () =>
              resolve({
                sourceId: 's1',
                syncState: 'review',
                documents: [reviewDoc('d1')],
                rejectedCount: 0,
                flaggedCount: 0,
                pendingChunkCount: 0,
              });
          }),
      );

      const opening = service.openReview('s1', 'b1');
      service.closeReview();
      releaseReview();
      await opening;

      expect(service.reviewSourceId()).toBeNull();
      expect(service.reviewState()).not.toBe('ready');
      expect(service.reviewDocuments()).toEqual([]);
    });
  });

  // -------------------------------------------------------------------------
  // Prepare and cancel
  // -------------------------------------------------------------------------

  it('prepareSource() forwards restart and clears the busy flag', async () => {
    await service.prepareSource('s1', true);

    expect(rpc.prepareSource).toHaveBeenCalledWith('s1', true);
    expect(service.busySourceId()).toBeNull();
  });

  it('prepareSource() reports a refusal', async () => {
    rpc.prepareSource.mockRejectedValue(new Error('Folder is unreadable'));

    await service.prepareSource('s1');

    expect(service.error()).toBe('Folder is unreadable');
    expect(service.busySourceId()).toBeNull();
  });

  it('cancelPrepare() stays quiet when nothing was in flight', async () => {
    await service.cancelPrepare('s1');

    expect(service.error()).toBeNull();
  });

  it('cancelPrepare() says where a real run stopped', async () => {
    rpc.cancelPrepare.mockResolvedValue({ cancelled: true, stage: 'chunk' });

    await service.cancelPrepare('s1');

    expect(service.error()).toBe(
      'Preparation stopped after splitting into passages.',
    );
  });

  // -------------------------------------------------------------------------
  // Review decisions
  // -------------------------------------------------------------------------

  it('setDecision() updates the row optimistically and counts the split', async () => {
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1'), reviewDoc('d2')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.openReview('s1');

    await service.setDecision('d1', 'exclude', '  Draft page  ');

    expect(rpc.setReviewDecision).toHaveBeenCalledWith({
      sourceId: 's1',
      documentId: 'd1',
      decision: 'exclude',
      reason: 'Draft page',
    });
    expect(service.excludedCount()).toBe(1);
    expect(service.keptCount()).toBe(1);
  });

  it('setDecision() rolls the row back when the host refuses', async () => {
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.openReview('s1');
    rpc.setReviewDecision.mockRejectedValue(new Error('Source is locked'));

    await service.setDecision('d1', 'exclude');

    expect(service.reviewDocuments()[0].decision).toBeNull();
    expect(service.error()).toBe('Source is locked');
  });

  it('setDecision() does nothing with no open review', async () => {
    await service.setDecision('d1', 'exclude');

    expect(rpc.setReviewDecision).not.toHaveBeenCalled();
  });

  it('openReview() reports a failure', async () => {
    rpc.getReview.mockRejectedValue(new Error('No prepared run'));

    await service.openReview('s1');

    expect(service.reviewState()).toBe('error');
    expect(service.error()).toBe('No prepared run');
  });

  describe('a review that another read replaced', () => {
    const reads: Array<{
      readonly succeed: (documentId: string) => void;
      readonly fail: (message: string) => void;
    }> = [];
    const shownDocuments = () => service.reviewDocuments().map((d) => d.id);
    const openReady = async (sourceId: string) => {
      const opening = service.openReview(sourceId, 'b1');
      reads[reads.length - 1].succeed(`doc-of-${sourceId}`);
      await opening;
    };

    beforeEach(async () => {
      reads.length = 0;
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
      rpc.listSources.mockImplementation((baseId: string) =>
        Promise.resolve({
          sources:
            baseId === 'b1'
              ? [source('s1'), source('s2')]
              : [source('s3', 'b2')],
        }),
      );
      rpc.getReview.mockImplementation(
        (sourceId: string) =>
          new Promise((resolve, reject) => {
            reads.push({
              succeed: (documentId) =>
                resolve({
                  sourceId,
                  syncState: 'review',
                  documents: [reviewDoc(documentId)],
                  rejectedCount: 0,
                  flaggedCount: 0,
                  pendingChunkCount: 0,
                }),
              fail: (message) => reject(new Error(message)),
            });
          }),
      );
      await service.refreshBases();
    });

    const storeButton = async () => {
      const fixture = TestBed.createComponent(KnowledgeLibraryPaneComponent);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const button = (
        fixture.nativeElement as HTMLElement
      ).querySelector<HTMLButtonElement>('[data-testid="knowledge-commit"]');
      if (button === null) throw new Error('Store button missing');
      return button;
    };

    it('shows no documents of s2 while s1 loads, and Store is off', async () => {
      await openReady('s2');
      expect(service.keptCount()).toBe(1);

      const opening = service.openReview('s1', 'b1');

      expect(service.reviewSourceId()).toBe('s1');
      expect(service.reviewState()).toBe('loading');
      expect(shownDocuments()).toEqual([]);
      expect(service.keptCount()).toBe(0);
      expect((await storeButton()).disabled).toBe(true);
      reads[1].succeed('doc-of-s1');
      await opening;
      expect(shownDocuments()).toEqual(['doc-of-s1']);
    });

    it('shows no documents of s2 after the read of s1 failed, and Store is off', async () => {
      await openReady('s2');

      const opening = service.openReview('s1', 'b1');
      reads[1].fail('The read timed out');
      await opening;

      expect(service.reviewSourceId()).toBe('s1');
      expect(service.reviewState()).toBe('error');
      expect(service.error()).toBe('The read timed out');
      expect(shownDocuments()).toEqual([]);
      expect(service.keptCount()).toBe(0);
      expect((await storeButton()).disabled).toBe(true);
    });

    it('ignores an older read of the same source that fails later', async () => {
      const older = service.openReview('s1', 'b1');
      service.closeReview();
      const newer = service.openReview('s1', 'b1');
      reads[1].succeed('d1');
      await newer;
      reads[0].fail('The older read failed');
      await older;

      expect(service.reviewState()).toBe('ready');
      expect(service.error()).toBeNull();
      expect(shownDocuments()).toEqual(['d1']);
    });

    it('keeps a verdict when an older read of the same source ends later', async () => {
      const older = service.openReview('s1', 'b1');
      service.closeReview();
      const newer = service.openReview('s1', 'b1');
      reads[1].succeed('d1');
      await newer;
      await service.setDecision('d1', 'exclude');
      reads[0].succeed('d1');
      await older;

      expect(service.reviewDocuments()[0].decision).toBe('exclude');
    });

    it('closes a review for a base that is not selected when its read fails', async () => {
      await service.selectBase('b2');

      const opening = service.openReview('s1', 'b1');
      reads[0].fail('The read timed out');
      await opening;

      expect(service.reviewState()).toBe('idle');
      expect(service.reviewSourceId()).toBeNull();
    });

    it('closes a review of b1 that was opened again after b2 was chosen when both reads fail', async () => {
      const first = service.openReview('s1', 'b1');
      await service.selectBase('b2');
      const again = service.openReview('s1', 'b1');
      reads.forEach((read) => read.fail('The read timed out'));
      await Promise.all([first, again]);

      expect(service.selectedBaseId()).toBe('b2');
      expect(service.reviewState()).toBe('idle');
      expect(service.reviewSourceId()).toBeNull();
    });

    it('keeps the documents of s2 when a verdict on s1 is refused late', async () => {
      await openReady('s1');
      let refuse: () => void = () => undefined;
      rpc.setReviewDecision.mockReturnValue(
        new Promise((_resolve, reject) => {
          refuse = () => reject(new Error('Source is locked'));
        }),
      );

      const deciding = service.setDecision('doc-of-s1', 'exclude');
      await openReady('s2');
      refuse();
      await deciding;

      expect(service.reviewSourceId()).toBe('s2');
      expect(shownDocuments()).toEqual(['doc-of-s2']);
      // The verdict was lost, so the user still has to hear about it.
      expect(service.error()).toBe('Source is locked');
    });

    it('keeps the refusal of a verdict on s1 when the read of s2 ends after it', async () => {
      await openReady('s1');
      rpc.setReviewDecision.mockRejectedValue(new Error('Source is locked'));

      const deciding = service.setDecision('doc-of-s1', 'exclude');
      const opening = service.openReview('s2', 'b1');
      await deciding;
      expect(service.error()).toBe('Source is locked');
      reads[reads.length - 1].succeed('doc-of-s2');
      await opening;

      expect(service.reviewState()).toBe('ready');
      expect(shownDocuments()).toEqual(['doc-of-s2']);
      expect(service.error()).toBe('Source is locked');
    });

    it('keeps the failure of storing s1 when the read of s2 ends after it', async () => {
      await openReady('s1');
      rpc.commitSource.mockRejectedValue(new Error('Storing failed'));

      const storing = service.commitSource();
      await storing;
      const opening = service.openReview('s2', 'b1');
      expect(service.error()).toBe('Storing failed');
      reads[reads.length - 1].succeed('doc-of-s2');
      await opening;

      expect(service.reviewState()).toBe('ready');
      expect(service.error()).toBe('Storing failed');
    });

    it('keeps the message of another action when a read that failed earlier is replaced', async () => {
      const failing = service.openReview('s1', 'b1');
      reads[0].fail('The read timed out');
      await failing;
      expect(service.error()).toBe('The read timed out');

      // Another action replaces the message, then the next read succeeds.
      rpc.deleteSource.mockRejectedValue(new Error('Delete failed'));
      await service.deleteSource('s2');
      expect(service.error()).toBe('Delete failed');
      await openReady('s1');

      expect(service.reviewState()).toBe('ready');
      expect(service.error()).toBe('Delete failed');
    });

    it('keeps the review of s2 open when storing s1 ends late', async () => {
      await openReady('s1');
      let stored: () => void = () => undefined;
      rpc.commitSource.mockReturnValue(
        new Promise((resolve) => {
          stored = () =>
            resolve({
              storedDocumentCount: 1,
              storedChunkCount: 4,
              conceptCount: 1,
              excludedDocumentCount: 0,
            });
        }),
      );

      const storing = service.commitSource();
      await openReady('s2');
      stored();
      await storing;

      expect(service.commitReceipt()?.sourceTitle).toBe('Source s1');
      expect(service.reviewSourceId()).toBe('s2');
      expect(shownDocuments()).toEqual(['doc-of-s2']);
    });

    // Nothing closes the review here, so only the base comparison can drop it.
    it('shows no error for a failed review of a base that is not selected', async () => {
      await service.selectBase('b2');

      const opening = service.openReview('s1', 'b1');
      reads[0].fail('The read timed out');
      await opening;

      expect(service.reviewState()).not.toBe('error');
      expect(service.error()).toBeNull();
    });

    // The base stays selected here, so only the review number can drop it.
    it('shows no error for a review that failed after the user closed it', async () => {
      const opening = service.openReview('s1', 'b1');
      service.closeReview();
      reads[0].fail('The read timed out');
      await opening;

      expect(service.reviewState()).toBe('idle');
      expect(service.error()).toBeNull();
    });

    it('keeps the review of s2 when the read of s1 fails late', async () => {
      const first = service.openReview('s1', 'b1');
      await openReady('s2');
      reads[0].fail('The read timed out');
      await first;

      expect(service.reviewState()).toBe('ready');
      expect(service.error()).toBeNull();
      expect(shownDocuments()).toEqual(['doc-of-s2']);
    });

    it('clears the error of a failed read when the next one succeeds', async () => {
      const failing = service.openReview('s1', 'b1');
      reads[0].fail('The read timed out');
      await failing;
      expect(service.error()).toBe('The read timed out');

      await openReady('s1');

      expect(service.reviewState()).toBe('ready');
      expect(service.error()).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Commit and delete receipts
  // -------------------------------------------------------------------------

  it('commitSource() records what was stored and closes the review', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    await service.refreshBases();
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.openReview('s1');
    rpc.commitSource.mockResolvedValue({
      storedDocumentCount: 4,
      storedChunkCount: 52,
      conceptCount: 7,
      excludedDocumentCount: 1,
    });

    await service.commitSource();

    expect(service.commitReceipt()).toEqual({
      sourceTitle: 'Source s1',
      storedDocumentCount: 4,
      storedChunkCount: 52,
      conceptCount: 7,
      excludedDocumentCount: 1,
    });
    expect(service.reviewSourceId()).toBeNull();
  });

  it('commitSource() clears the progress bar it leaves behind', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    await service.refreshBases();
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.openReview('s1');
    // Storing runs the embed stage, which pushes its own ticks.
    service.handleMessage({
      type: MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
      payload: progressTick({ stage: 'embed', done: 30, total: 52 }),
    });
    expect(service.progressLabel()).not.toBeNull();
    rpc.commitSource.mockResolvedValue({
      storedDocumentCount: 4,
      storedChunkCount: 52,
      conceptCount: 7,
      excludedDocumentCount: 1,
    });

    await service.commitSource();

    expect(service.progressLabel()).toBeNull();
  });

  it('keptCount() counts what the host will store, not every non-excluded doc', async () => {
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [
        reviewDoc('kept'),
        { ...reviewDoc('damaged'), qualityStatus: 'rejected' as const },
        {
          ...reviewDoc('rescued', 'keep'),
          qualityStatus: 'rejected' as const,
        },
        reviewDoc('dropped', 'exclude'),
      ],
      rejectedCount: 2,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });

    await service.openReview('s1');

    // `kept` and `rescued`: a rejected document without a verdict stays out,
    // the same rule `KnowledgePipeline.keptDocuments` applies.
    expect(service.keptCount()).toBe(2);
    expect(service.excludedCount()).toBe(1);
  });

  it('refreshSources() ignores a response that arrives under a newer base', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
    let releaseFirst: (value: { sources: unknown[] }) => void = () => undefined;
    rpc.listSources
      .mockImplementationOnce(
        () => new Promise((resolve) => (releaseFirst = resolve)),
      )
      .mockResolvedValueOnce({ sources: [source('s-of-b2')] });

    const stale = service.selectBase('b1');
    await service.selectBase('b2');
    releaseFirst({ sources: [source('s-of-b1')] });
    await stale;

    expect(service.selectedBaseId()).toBe('b2');
    expect(service.sources().map((s) => s.id)).toEqual(['s-of-b2']);
  });

  describe('a background run that does not finish well', () => {
    afterEach(() => jest.useRealTimers());

    async function openWithRunning() {
      jest.useFakeTimers();
      service.startWatching(); // the pane is open
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
      rpc.listSources.mockResolvedValueOnce({
        sources: [{ ...source('s1'), syncState: 'running' as const }],
      });
      await service.refreshBases();
      service.handleMessage({
        type: MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
        payload: progressTick(),
      });
      expect(service.sources()[0].syncState).toBe('running');
    }

    it('shows the failed state and its cause, and clears the progress bar', async () => {
      await openWithRunning();
      rpc.listSources.mockResolvedValue({
        sources: [
          {
            ...source('s1'),
            syncState: 'error' as const,
            lastError: 'Source preparation failed',
          },
        ],
      });

      await jest.advanceTimersByTimeAsync(1500);

      expect(service.sources()[0].syncState).toBe('error');
      expect(service.progress()).toBeNull();
      expect(service.error()).toBe(
        'Preparing "Source s1" failed: Source preparation failed.',
      );
    });

    it('shows the review state after a cancelled or stopped run', async () => {
      await openWithRunning();
      rpc.listSources.mockResolvedValue({
        sources: [{ ...source('s1'), syncState: 'review' as const }],
      });

      await jest.advanceTimersByTimeAsync(1500);

      expect(service.sources()[0].syncState).toBe('review');
      expect(service.progress()).toBeNull();
      expect(service.error()).toBeNull();
    });

    it('keeps reading while a base is imported, then shows its review', async () => {
      await openWithRunning();
      const importing = {
        ...source('s1'),
        syncState: 'running' as const,
        imported: true,
        importing: true,
      };
      rpc.listSources.mockResolvedValue({ sources: [importing] });
      const reads = rpc.listSources.mock.calls.length;
      await jest.advanceTimersByTimeAsync(3000);
      expect(rpc.listSources.mock.calls.length).toBe(reads + 2);
      expect(service.sources()).toEqual([importing]);

      const done = {
        ...importing,
        syncState: 'review' as const,
        importing: false,
      };
      rpc.listSources.mockResolvedValue({ sources: [done] });
      await jest.advanceTimersByTimeAsync(1500);
      expect(service.sources()).toEqual([done]);

      await jest.advanceTimersByTimeAsync(10_000);
      expect(rpc.listSources.mock.calls.length).toBe(reads + 3);
      expect(service.error()).toBeNull();
    });

    it('stops reading when the pane closes, and survives one failed read', async () => {
      await openWithRunning();
      rpc.listSources.mockRejectedValueOnce(new Error('host busy'));
      await jest.advanceTimersByTimeAsync(1500);
      expect(service.sourcesState()).toBe('error');

      // The failed read did not freeze the watch: it asks again.
      rpc.listSources.mockResolvedValue({
        sources: [{ ...source('s1'), syncState: 'running' as const }],
      });
      await jest.advanceTimersByTimeAsync(1500);
      expect(service.sourcesState()).toBe('ready');

      service.stopWatching();
      const reads = rpc.listSources.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10_000);
      expect(rpc.listSources.mock.calls.length).toBe(reads);
    });

    it('does not re-arm from a read that was in flight when the pane closed', async () => {
      await openWithRunning();
      let release: (value: { sources: unknown[] }) => void = () => undefined;
      rpc.listSources.mockImplementationOnce(
        () => new Promise((resolve) => (release = resolve)),
      );
      await jest.advanceTimersByTimeAsync(1500);

      service.stopWatching();
      release({ sources: [{ ...source('s1'), syncState: 'running' }] });
      await jest.advanceTimersByTimeAsync(0);
      const reads = rpc.listSources.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10_000);

      expect(rpc.listSources.mock.calls.length).toBe(reads);
    });

    it('reads the sources again when the pane reopens on a kept selection', async () => {
      await openWithRunning();
      service.stopWatching();
      service.startWatching();
      rpc.listSources.mockResolvedValue({
        sources: [
          {
            ...source('s1'),
            syncState: 'error' as const,
            lastError: 'Source preparation failed',
          },
        ],
      });

      await service.refreshBases();

      expect(service.sources()[0].syncState).toBe('error');
      expect(service.error()).toContain('failed');
    });

    it('keeps the watch and the rows of a reopened pane when an older read ends late', async () => {
      await openWithRunning();
      let releaseOld: (value: { sources: unknown[] }) => void = () => undefined;
      rpc.listSources.mockImplementationOnce(
        () => new Promise((resolve) => (releaseOld = resolve)),
      );
      await jest.advanceTimersByTimeAsync(1500); // poll A is now in flight

      service.stopWatching(); // pane closes
      service.startWatching(); // and opens again
      rpc.listSources.mockResolvedValue({
        sources: [{ ...source('s1'), syncState: 'running' as const }],
      });
      await service.refreshSources(); // pane reopens: read B arms the watch

      // The old read ends late with OLDER rows: they must not replace B's.
      releaseOld({ sources: [{ ...source('s1'), syncState: 'idle' }] });
      await jest.advanceTimersByTimeAsync(0);
      expect(service.sources()[0].syncState).toBe('running');
      expect(service.sourcesState()).toBe('ready');
      const reads = rpc.listSources.mock.calls.length;
      await jest.advanceTimersByTimeAsync(1500);

      expect(rpc.listSources.mock.calls.length).toBe(reads + 1);
      service.stopWatching();
    });

    it('drops a read that ends after a newer one in the same pane', async () => {
      await openWithRunning();
      let releaseSlow: (value: { sources: unknown[] }) => void = () =>
        undefined;
      rpc.listSources.mockImplementationOnce(
        () => new Promise((resolve) => (releaseSlow = resolve)),
      );
      const slow = service.refreshSources(); // older, slow
      rpc.listSources.mockResolvedValue({
        sources: [{ ...source('s1'), syncState: 'running' as const }],
      });
      await service.refreshSources(); // newer, fast: arms the watch

      releaseSlow({ sources: [{ ...source('s1'), syncState: 'idle' }] });
      await slow;
      expect(service.sources()[0].syncState).toBe('running');
      const reads = rpc.listSources.mock.calls.length;
      await jest.advanceTimersByTimeAsync(1500);

      expect(rpc.listSources.mock.calls.length).toBe(reads + 1);
      service.stopWatching();
    });

    it('shows a failed poll once, and never replaces a message on screen', async () => {
      await openWithRunning();
      service.dismissError();
      rpc.listSources.mockRejectedValue(new Error('first poll failed'));
      await jest.advanceTimersByTimeAsync(1500);
      expect(service.error()).toBe('first poll failed');

      // The user dismisses it: the next failed poll does not bring it back.
      service.dismissError();
      await jest.advanceTimersByTimeAsync(1500);
      expect(service.error()).toBeNull();
      service.stopWatching();
    });

    it('does not poll when the pane closes while the base list is loading', async () => {
      await openWithRunning();
      service.stopWatching();
      service.startWatching(); // a new pane starts a delayed base read
      let releaseBases: (value: { bases: unknown[] }) => void = () => undefined;
      rpc.listBases.mockImplementationOnce(
        () => new Promise((resolve) => (releaseBases = resolve)),
      );
      rpc.listSources.mockResolvedValue({
        sources: [{ ...source('s1'), syncState: 'running' as const }],
      });
      const loading = service.refreshBases();

      service.stopWatching(); // closes before the list arrives
      releaseBases({ bases: [base('b1')] });
      await loading;
      const reads = rpc.listSources.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10_000);

      expect(rpc.listSources.mock.calls.length).toBe(reads);
    });

    it('does not poll for a base list read made without a library pane', async () => {
      jest.useFakeTimers();
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
      rpc.listSources.mockResolvedValue({
        sources: [{ ...source('s1'), syncState: 'running' as const }],
      });

      await service.refreshBases(); // for example the base selector
      const reads = rpc.listSources.mock.calls.length;
      await jest.advanceTimersByTimeAsync(10_000);

      expect(rpc.listSources.mock.calls.length).toBe(reads);
    });

    it('reloads the base totals when a watched run ends', async () => {
      await openWithRunning();
      rpc.listSources.mockResolvedValue({
        sources: [{ ...source('s1'), syncState: 'review' as const }],
      });
      const bases = rpc.listBases.mock.calls.length;

      await jest.advanceTimersByTimeAsync(1500);

      expect(rpc.listBases.mock.calls.length).toBe(bases + 1);
      service.stopWatching();
    });

    it('keeps reading while a source runs and stops when none does', async () => {
      await openWithRunning();
      rpc.listSources
        .mockResolvedValueOnce({
          sources: [{ ...source('s1'), syncState: 'running' as const }],
        })
        .mockResolvedValue({
          sources: [{ ...source('s1'), syncState: 'ready' as const }],
        });

      await jest.advanceTimersByTimeAsync(1500);
      expect(service.sources()[0].syncState).toBe('running');
      await jest.advanceTimersByTimeAsync(1500);
      expect(service.sources()[0].syncState).toBe('ready');
      const reads = rpc.listSources.mock.calls.length;

      await jest.advanceTimersByTimeAsync(10_000);
      expect(rpc.listSources.mock.calls.length).toBe(reads);
    });
  });

  it('setDecision() refreshes the excluded totals after the verdict is saved', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.refreshBases();
    await service.openReview('s1');
    const sourceReads = rpc.listSources.mock.calls.length;
    const baseReads = rpc.listBases.mock.calls.length;

    await service.setDecision('d1', 'exclude');
    await Promise.resolve();

    expect(rpc.listSources.mock.calls.length).toBe(sourceReads + 1);
    expect(rpc.listBases.mock.calls.length).toBe(baseReads + 1);
  });

  it('setDecision() reads nothing again when the host refuses the verdict', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.refreshBases();
    await service.openReview('s1');
    const sourceReads = rpc.listSources.mock.calls.length;
    rpc.setReviewDecision.mockRejectedValue(new Error('refused'));

    await service.setDecision('d1', 'exclude');

    expect(rpc.listSources.mock.calls.length).toBe(sourceReads);
    expect(service.reviewDocuments()[0].decision).toBeNull();
  });

  it('an older base read that ends late does not hide a base created since', async () => {
    let releaseOld: (value: { bases: unknown[] }) => void = () => undefined;
    rpc.listBases.mockImplementationOnce(
      () => new Promise((resolve) => (releaseOld = resolve)),
    );
    const older = service.refreshBases(); // read starts before the base exists
    rpc.createBase.mockResolvedValue({ base: base('b-new') });
    rpc.listBases.mockResolvedValue({ bases: [base('b-new')] });
    rpc.listSources.mockResolvedValue({ sources: [] });
    await service.createBase('New');

    releaseOld({ bases: [base('b1')] });
    await older;

    expect(service.bases().map((b) => b.id)).toEqual(['b-new']);
    expect(service.selectedBaseId()).toBe('b-new');
  });

  it('an older base read that fails late does not mark the fresh list as an error', async () => {
    let failOld: (error: Error) => void = () => undefined;
    rpc.listBases.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (failOld = reject)),
    );
    const older = service.refreshBases();
    rpc.createBase.mockResolvedValue({ base: base('b-new') });
    rpc.listBases.mockResolvedValue({ bases: [base('b-new')] });
    rpc.listSources.mockResolvedValue({ sources: [] });
    await service.createBase('New');

    failOld(new Error('old read failed'));
    await older;

    expect(service.error()).toBeNull();
    expect(service.basesState()).toBe('ready');
    expect(service.bases().map((b) => b.id)).toEqual(['b-new']);
  });

  it('a base read that a failing totals read replaced does not stay loading', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.refreshBases();
    await service.openReview('s1');
    let failOld: (error: Error) => void = () => undefined;
    rpc.listBases.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (failOld = reject)),
    );
    const older = service.refreshBases();
    rpc.listBases.mockRejectedValue(new Error('host busy'));

    await service.setDecision('d1', 'exclude');
    await Promise.resolve();
    await Promise.resolve();
    failOld(new Error('old read failed'));
    await older;

    expect(service.basesState()).toBe('ready');
    expect(service.error()).toBe('host busy');
    expect(service.bases().map((b) => b.id)).toEqual(['b1']);
  });

  it('an older totals read does not bring back older totals', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1'), reviewDoc('d2')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.refreshBases();
    await service.openReview('s1');
    const newer = { ...base('b1'), documentCount: 2, excludedDocumentCount: 2 };
    const older = { ...base('b1'), documentCount: 2, excludedDocumentCount: 1 };
    const releases: ((value: { bases: unknown[] }) => void)[] = [];
    rpc.listBases.mockImplementation(
      () => new Promise((resolve) => releases.push(resolve)),
    );

    await service.setDecision('d1', 'exclude');
    await service.setDecision('d2', 'exclude');
    releases[1]({ bases: [newer] }); // the later read answers first
    await Promise.resolve();
    releases[0]({ bases: [older] }); // the earlier read answers last
    await Promise.resolve();
    await Promise.resolve();

    expect(service.bases()[0].excludedDocumentCount).toBe(2);
  });

  it('shows an error when the totals read fails after a saved verdict', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.refreshBases();
    await service.openReview('s1');
    rpc.listBases.mockRejectedValue(new Error('host busy'));

    await service.setDecision('d1', 'exclude');
    await Promise.resolve();
    await Promise.resolve();

    expect(service.error()).toBe('host busy');
  });

  describe('base list reads that overlap', () => {
    async function openReviewWithOneBase() {
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
      rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
      rpc.getReview.mockResolvedValue({
        sourceId: 's1',
        syncState: 'review',
        documents: [reviewDoc('d1'), reviewDoc('d2')],
        rejectedCount: 0,
        flaggedCount: 0,
        pendingChunkCount: 0,
      });
      await service.refreshBases();
      await service.openReview('s1');
    }

    it('an older explicit read that ends first does not end the loading of a newer one', async () => {
      const releases: ((value: { bases: unknown[] }) => void)[] = [];
      rpc.listBases.mockImplementation(
        () => new Promise((resolve) => releases.push(resolve)),
      );
      rpc.listSources.mockResolvedValue({ sources: [] });

      const first = service.refreshBases();
      const second = service.refreshBases();
      releases[0]({ bases: [] });
      await first;

      expect(service.basesState()).toBe('loading');

      releases[1]({ bases: [] });
      await second;
      expect(service.basesState()).toBe('ready');
    });

    it('a totals read that replaced an explicit read ends its loading state', async () => {
      await openReviewWithOneBase();
      // The explicit read never answers.
      rpc.listBases.mockImplementationOnce(() => new Promise(() => undefined));
      void service.refreshBases();
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });

      await service.setDecision('d1', 'exclude');
      await Promise.resolve();
      await Promise.resolve();

      expect(service.basesState()).toBe('ready');
    });

    it('an older totals read that fails after a newer one succeeded stays silent', async () => {
      await openReviewWithOneBase();
      const settle: {
        resolve: (value: { bases: unknown[] }) => void;
        reject: (error: Error) => void;
      }[] = [];
      rpc.listBases.mockImplementation(
        () =>
          new Promise((resolve, reject) => settle.push({ resolve, reject })),
      );

      await service.setDecision('d1', 'exclude');
      await service.setDecision('d2', 'exclude');
      settle[1].resolve({ bases: [base('b1')] });
      await Promise.resolve();
      settle[0].reject(new Error('old totals failed'));
      await Promise.resolve();
      await Promise.resolve();

      expect(service.error()).toBeNull();
    });

    it('createBase() reads the list again so a base of the dropped read is not lost', async () => {
      let releaseOld: (value: { bases: unknown[] }) => void = () => undefined;
      rpc.listBases.mockImplementationOnce(
        () => new Promise((resolve) => (releaseOld = resolve)),
      );
      const older = service.refreshBases();
      rpc.createBase.mockResolvedValue({ base: base('b-new') });
      rpc.listBases.mockResolvedValue({
        bases: [base('b-old'), base('b-new')],
      });
      rpc.listSources.mockResolvedValue({ sources: [] });

      await service.createBase('New');
      releaseOld({ bases: [base('b-old')] });
      await older;
      await Promise.resolve();
      await Promise.resolve();

      expect(service.bases().map((b) => b.id)).toEqual(['b-old', 'b-new']);
      expect(service.selectedBaseId()).toBe('b-new');
    });

    it('selectBase() clears the rows of the base that was shown at once', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
      rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
      await service.refreshBases();
      expect(service.sources().map((x) => x.id)).toEqual(['s1']);
      rpc.listSources.mockImplementationOnce(
        () => new Promise(() => undefined),
      );

      void service.selectBase('b2');

      expect(service.selectedBaseId()).toBe('b2');
      expect(service.sources()).toEqual([]);
    });

    it('selectBase() leaves no rows of the old base after a failed read', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b2')] });
      rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
      await service.refreshBases();
      rpc.listSources.mockRejectedValueOnce(new Error('host busy'));

      await service.selectBase('b2');

      expect(service.sources()).toEqual([]);
      expect(service.sourcesState()).toBe('error');
    });

    it('createBase() does not list a base twice when a read already holds it', async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b-new')] });
      rpc.listSources.mockResolvedValue({ sources: [] });
      rpc.createBase.mockResolvedValue({ base: base('b-new') });
      await service.refreshBases();

      await service.createBase('New');

      expect(service.bases().map((b) => b.id)).toEqual(['b-new']);
    });

    it('a totals read that lacks the selected base drops the selection', async () => {
      await openReviewWithOneBase();
      expect(service.selectedBaseId()).toBe('b1');
      rpc.listBases.mockResolvedValue({ bases: [] });

      await service.setDecision('d1', 'exclude');
      await Promise.resolve();
      await Promise.resolve();

      expect(service.selectedBaseId()).toBeNull();
      expect(service.sources()).toEqual([]);
    });
  });

  it('deleteSource() records the whole cascade as a receipt', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    await service.refreshBases();
    rpc.deleteSource.mockResolvedValue({
      documentCount: 3,
      chunkCount: 40,
      conceptCount: 2,
      linkCount: 6,
      vectorCount: 40,
    });

    await service.deleteSource('s1');

    expect(service.deletionReceipt()).toEqual({
      sourceTitle: 'Source s1',
      documentCount: 3,
      chunkCount: 40,
      conceptCount: 2,
      linkCount: 6,
      vectorCount: 40,
    });
  });

  it('deleteSource() closes an open review of that source', async () => {
    rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
    rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
    await service.refreshBases();
    rpc.getReview.mockResolvedValue({
      sourceId: 's1',
      syncState: 'review',
      documents: [reviewDoc('d1')],
      rejectedCount: 0,
      flaggedCount: 0,
      pendingChunkCount: 0,
    });
    await service.openReview('s1');
    rpc.deleteSource.mockResolvedValue({
      documentCount: 1,
      chunkCount: 4,
      conceptCount: 0,
      linkCount: 0,
      vectorCount: 4,
    });

    await service.deleteSource('s1');

    expect(service.reviewSourceId()).toBeNull();
  });

  // -------------------------------------------------------------------------
  // Export and import
  // -------------------------------------------------------------------------

  describe('export and import', () => {
    const saved = {
      saved: true,
      failed: false,
      fileName: 'handbook.json',
      sourceCount: 1,
      documentCount: 4,
      memoryCount: 0,
      byteSize: 2048,
    };
    const imported = {
      imported: true,
      base: base('b2', 'Handbook (2)'),
      sourceCount: 2,
      documentCount: 9,
      droppedLinkCount: 3,
      renamed: true,
      memoriesImported: 0,
      memoryDuplicateCount: 0,
    };

    beforeEach(async () => {
      rpc.listBases.mockResolvedValue({ bases: [base('b1')] });
      rpc.listSources.mockResolvedValue({ sources: [source('s1')] });
      await service.refreshBases();
    });

    it('exportBase() exports the selected base and records what was written', async () => {
      rpc.exportBase.mockResolvedValue(saved);

      await service.exportBase();

      expect(rpc.exportBase).toHaveBeenCalledWith('b1');
      expect(service.exportReceipt()).toEqual({
        fileName: 'handbook.json',
        sourceCount: 1,
        documentCount: 4,
        memoryCount: 0,
      });
      expect(service.exportBusy()).toBe(false);
    });

    it('exportBase() refuses without a selected base', async () => {
      rpc.listBases.mockResolvedValue({ bases: [] });
      await service.refreshBases();

      await service.exportBase();

      expect(rpc.exportBase).not.toHaveBeenCalled();
      expect(service.error()).toBe('Choose a knowledge base first.');
    });

    it('opens one dialog at a time', async () => {
      let close: (value: typeof saved) => void = () => undefined;
      rpc.exportBase.mockReturnValue(
        new Promise<typeof saved>((resolve) => {
          close = resolve;
        }),
      );

      const first = service.exportBase();
      expect(service.exportBusy()).toBe(true);
      await service.exportBase();
      await service.importBase();

      expect(rpc.exportBase).toHaveBeenCalledTimes(1);
      expect(rpc.importBase).not.toHaveBeenCalled();
      close(saved);
      await first;
      expect(service.exportBusy()).toBe(false);
    });

    it('a cancelled dialog leaves no receipt, no error and the same base', async () => {
      rpc.exportBase.mockResolvedValue({
        ...saved,
        saved: false,
        fileName: null,
      });
      rpc.importBase.mockResolvedValue({
        ...imported,
        imported: false,
        base: null,
      });

      await service.exportBase();
      await service.importBase();

      expect(service.exportReceipt()).toBeNull();
      expect(service.importReceipt()).toBeNull();
      expect(service.error()).toBeNull();
      expect(service.selectedBaseId()).toBe('b1');
      expect(service.importBusy()).toBe(false);
    });

    it('a failed write sets the error and leaves no receipt', async () => {
      rpc.exportBase.mockResolvedValue({
        ...saved,
        saved: false,
        failed: true,
        fileName: null,
      });

      await service.exportBase();

      expect(service.error()).toBe(
        'The file could not be saved. Check the folder and the free space, then try again.',
      );
      expect(service.exportReceipt()).toBeNull();
      expect(service.exportBusy()).toBe(false);
    });

    it('importBase() lists and selects the new base and loads its sources', async () => {
      rpc.importBase.mockResolvedValue(imported);
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), imported.base] });
      rpc.listSources.mockResolvedValue({ sources: [source('s9', 'b2')] });

      await service.importBase();

      expect(service.bases().map((entry) => entry.id)).toEqual(['b1', 'b2']);
      expect(service.selectedBaseId()).toBe('b2');
      expect(rpc.listSources).toHaveBeenLastCalledWith('b2');
      expect(service.sources().map((entry) => entry.id)).toEqual(['s9']);
      expect(service.importReceipt()).toEqual({
        baseName: 'Handbook (2)',
        sourceCount: 2,
        documentCount: 9,
        droppedLinkCount: 3,
        renamed: true,
        memoriesImported: 0,
        memoryDuplicateCount: 0,
        memoryImportIncomplete: false,
      });
      expect(rpc.listImportedMemories).not.toHaveBeenCalled();
      expect(service.importBusy()).toBe(false);
    });

    it('exports memories only when asked, for this project and for one file', async () => {
      rpc.exportBase.mockResolvedValue({ ...saved, memoryCount: 7 });
      expect(service.includeMemories()).toBe(false);
      service.setIncludeMemories(true);

      await service.exportBase();

      expect(rpc.exportBase).toHaveBeenCalledWith('b1', {
        includeMemories: true,
        workspaceRoot: '/tmp/fixture/project',
      });
      expect(service.exportReceipt()?.memoryCount).toBe(7);
      expect(service.includeMemories()).toBe(false);
    });

    it('keeps the memory choice when the save dialog is closed', async () => {
      rpc.exportBase.mockResolvedValue({ ...saved, saved: false });
      service.setIncludeMemories(true);

      await service.exportBase();

      expect(service.includeMemories()).toBe(true);
    });

    it('withdraws the memory choice when the project changes', () => {
      service.setIncludeMemories(true);

      workspaceInfo.set({ path: '/tmp/fixture/other' });

      expect(service.includeMemories()).toBe(false);
    });

    it('loads the held memories after an import and accepts none', async () => {
      rpc.importBase.mockResolvedValue({
        ...imported,
        memoriesImported: 2,
        memoryDuplicateCount: 1,
      });
      rpc.listImportedMemories.mockResolvedValue({
        items: [memory('m1'), memory('m2')],
        total: 2,
      });

      await service.importBase();

      expect(rpc.importBase).toHaveBeenCalledWith('/tmp/fixture/project');
      expect(rpc.listImportedMemories).toHaveBeenLastCalledWith(
        '/tmp/fixture/project',
      );
      expect(service.importReceipt()).toMatchObject({
        memoriesImported: 2,
        memoryDuplicateCount: 1,
      });
      expect(service.importedMemories().map((m) => m.id)).toEqual(['m1', 'm2']);
      expect(service.importedMemoriesTotal()).toBe(2);
      expect(rpc.acceptImportedMemories).not.toHaveBeenCalled();
    });

    it.each([0, 1])(
      'keeps the new base and refreshes review when memory import stops after %i writes',
      async (count) => {
        rpc.importBase.mockResolvedValue({
          ...imported,
          memoriesImported: count,
          memoryDuplicateCount: 2,
          memoryImportIncomplete: true,
        });
        rpc.listBases.mockResolvedValue({ bases: [base('b1'), imported.base] });
        rpc.listImportedMemories.mockResolvedValue({
          items: count ? [memory('m1')] : [],
          total: count,
        });

        await service.importBase();

        expect(rpc.importBase).toHaveBeenCalledTimes(1);
        expect(service.selectedBaseId()).toBe('b2');
        expect(service.importReceipt()).toMatchObject({
          baseName: 'Handbook (2)',
          memoriesImported: count,
          memoryDuplicateCount: 2,
          memoryImportIncomplete: true,
        });
        expect(rpc.listImportedMemories).toHaveBeenCalledWith(
          '/tmp/fixture/project',
        );
        expect(service.importedMemoriesTotal()).toBe(count);
        expect(rpc.acceptImportedMemories).not.toHaveBeenCalled();
        expect(service.error()).toBeNull();
        expect(service.importBusy()).toBe(false);
      },
    );

    it('shows what a half-finished import left behind, with its error', async () => {
      rpc.importBase.mockRejectedValue(
        new Error('The memories were not stored'),
      );
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), imported.base] });
      rpc.listImportedMemories.mockResolvedValue({
        items: [memory('m1')],
        total: 1,
      });

      await service.importBase();
      await Promise.resolve();

      expect(service.error()).toBe('The memories were not stored');
      expect(service.bases().map((entry) => entry.id)).toEqual(['b1', 'b2']);
      expect(service.importedMemoriesTotal()).toBe(1);
    });

    it('reports a failure of either one and ends the busy state', async () => {
      rpc.exportBase.mockRejectedValue(new Error('The disk is full'));
      await service.exportBase();
      expect(service.error()).toBe('The disk is full');
      expect(service.exportBusy()).toBe(false);

      rpc.importBase.mockRejectedValue(new Error('  '));
      await service.importBase();
      expect(service.error()).toBe('The knowledge base was not imported.');
      expect(service.importBusy()).toBe(false);
      expect(service.selectedBaseId()).toBe('b1');
    });

    it('reports an import that names no base', async () => {
      rpc.importBase.mockResolvedValue({ ...imported, base: null });

      await service.importBase();

      expect(service.importReceipt()).toBeNull();
      expect(service.error()).toBe(
        'The host did not return the imported base.',
      );
    });

    it('drops the import receipt once a source is stored', async () => {
      rpc.importBase.mockResolvedValue(imported);
      rpc.listBases.mockResolvedValue({ bases: [base('b1'), imported.base] });
      await service.importBase();
      rpc.getReview.mockResolvedValue({
        sourceId: 's1',
        syncState: 'review',
        documents: [reviewDoc('d1')],
        rejectedCount: 0,
        flaggedCount: 0,
        pendingChunkCount: 0,
      });
      await service.openReview('s1');
      rpc.commitSource.mockResolvedValue({
        storedDocumentCount: 1,
        storedChunkCount: 4,
        conceptCount: 1,
        excludedDocumentCount: 0,
      });

      await service.commitSource();

      expect(service.importReceipt()).toBeNull();
      expect(service.commitReceipt()).not.toBeNull();
    });

    describe('when the user moved on before it ended', () => {
      const flush = () => new Promise((resolve) => setTimeout(resolve));

      function hold(call: jest.Mock) {
        let succeed: (value: unknown) => void = () => undefined;
        let fail: (error: Error) => void = () => undefined;
        call.mockReturnValue(
          new Promise((resolve, reject) => {
            succeed = resolve;
            fail = reject;
          }),
        );
        return {
          succeed: (value: unknown) => succeed(value),
          fail: (message: string) => fail(new Error(message)),
        };
      }

      const openReview = async () => {
        rpc.getReview.mockResolvedValue({
          sourceId: 's1',
          syncState: 'review',
          documents: [reviewDoc('d1')],
          rejectedCount: 0,
          flaggedCount: 0,
          pendingChunkCount: 0,
        });
        await service.openReview('s1');
      };

      beforeEach(async () => {
        rpc.listBases.mockResolvedValue({ bases: [base('b1'), base('b3')] });
        await service.refreshBases();
      });

      it('an import lists its base but keeps the chosen base and its review', async () => {
        const call = hold(rpc.importBase);
        const importing = service.importBase();
        await service.selectBase('b3');
        await openReview();
        rpc.listBases.mockResolvedValue({
          bases: [base('b1'), imported.base, base('b3')],
        });
        rpc.listImportedMemories.mockResolvedValue({
          items: [memory('m1')],
          total: 1,
        });

        call.succeed({ ...imported, memoriesImported: 1 });
        await importing;
        await flush();

        expect(service.selectedBaseId()).toBe('b3');
        expect(service.reviewSourceId()).toBe('s1');
        expect(service.importReceipt()).toBeNull();
        expect(service.error()).toBeNull();
        expect(service.bases().map((entry) => entry.id)).toEqual([
          'b1',
          'b2',
          'b3',
        ]);
        expect(service.importedMemoriesTotal()).toBe(1);
        expect(service.importBusy()).toBe(false);
      });

      it('a choice that returns to the first base still counts', async () => {
        const call = hold(rpc.importBase);
        const importing = service.importBase();
        await service.selectBase('b3');
        await service.selectBase('b1');

        call.succeed(imported);
        await importing;

        expect(service.selectedBaseId()).toBe('b1');
        expect(service.importReceipt()).toBeNull();
      });

      it('an import in another project adopts nothing', async () => {
        const call = hold(rpc.importBase);
        const importing = service.importBase();
        workspaceInfo.set({ path: '/tmp/fixture/other' });

        call.succeed(imported);
        await importing;

        expect(service.selectedBaseId()).toBe('b1');
        expect(service.importReceipt()).toBeNull();
      });

      it('a failed import shows no error but still reads what it left', async () => {
        const call = hold(rpc.importBase);
        const importing = service.importBase();
        await service.selectBase('b3');
        rpc.listBases.mockResolvedValue({
          bases: [base('b1'), imported.base, base('b3')],
        });

        call.fail('The memories were not stored');
        await importing;
        await flush();

        expect(service.error()).toBeNull();
        expect(service.bases().map((entry) => entry.id)).toContain('b2');
        expect(rpc.listImportedMemories).toHaveBeenCalled();
      });

      it('an export shows no error, whichever way it failed', async () => {
        const first = hold(rpc.exportBase);
        const rejected = service.exportBase();
        await service.selectBase('b3');
        first.fail('The disk is full');
        await rejected;
        expect(service.error()).toBeNull();

        const second = hold(rpc.exportBase);
        const unsaved = service.exportBase();
        await service.selectBase('b1');
        second.succeed({ ...saved, saved: false, failed: true });
        await unsaved;
        expect(service.error()).toBeNull();
        expect(service.exportBusy()).toBe(false);
      });

      it('an export shows no receipt under the other base', async () => {
        const call = hold(rpc.exportBase);
        service.setIncludeMemories(true);
        const exporting = service.exportBase();
        await service.selectBase('b3');

        call.succeed(saved);
        await exporting;

        expect(service.exportReceipt()).toBeNull();
        // The choice was for the file that was written, so it still ends.
        expect(service.includeMemories()).toBe(false);
      });

      it('choosing the same base again is not moving on', async () => {
        const call = hold(rpc.exportBase);
        const exporting = service.exportBase();
        await service.selectBase('b1');

        call.succeed(saved);
        await exporting;

        expect(service.exportReceipt()?.fileName).toBe('handbook.json');
      });

      it('a base the pane selects by itself is not a choice of the user', async () => {
        rpc.listBases.mockResolvedValue({ bases: [] });
        await service.refreshBases();
        expect(service.selectedBaseId()).toBeNull();
        const call = hold(rpc.importBase);
        const importing = service.importBase();
        rpc.listBases.mockResolvedValue({ bases: [base('b1'), imported.base] });
        await service.refreshBases();
        expect(service.selectedBaseId()).toBe('b1');

        call.succeed(imported);
        await importing;

        expect(service.selectedBaseId()).toBe('b2');
        expect(service.importReceipt()?.baseName).toBe('Handbook (2)');
      });
    });

    it('dismissReceipts() clears both receipts', async () => {
      rpc.exportBase.mockResolvedValue(saved);
      await service.exportBase();
      service.dismissReceipts();
      expect(service.exportReceipt()).toBeNull();

      rpc.importBase.mockResolvedValue(imported);
      await service.importBase();
      service.dismissReceipts();
      expect(service.importReceipt()).toBeNull();
    });
  });

  // -------------------------------------------------------------------------
  // Imported memories
  // -------------------------------------------------------------------------

  describe('imported memories', () => {
    const held = (...ids: string[]) => ({
      items: ids.map(memory),
      total: ids.length,
    });
    const listed = () => service.importedMemories().map((m) => m.id);

    beforeEach(async () => {
      rpc.listImportedMemories.mockResolvedValue(held('m1', 'm2', 'm3'));
      await service.refreshImportedMemories();
    });

    it('accepts one, reports it and reads the list again', async () => {
      rpc.acceptImportedMemories.mockResolvedValue({ restored: 1 });
      rpc.listImportedMemories.mockResolvedValue(held('m2', 'm3'));

      const done = service.acceptImportedMemories(['m1']);
      expect(service.memoryAction()).toEqual({
        kind: 'accept',
        memoryId: 'm1',
      });
      // One action at a time.
      await service.discardImportedMemory('m2');
      await done;

      expect(rpc.acceptImportedMemories).toHaveBeenCalledWith(
        ['m1'],
        '/tmp/fixture/project',
      );
      expect(rpc.discardImportedMemories).not.toHaveBeenCalled();
      expect(listed()).toEqual(['m2', 'm3']);
      expect(service.memoryReviewReceipt()).toEqual({
        kind: 'accept',
        count: 1,
      });
      expect(service.memoryAction()).toBeNull();
    });

    it('accepts all the listed ids only, not the ones beyond the cap', async () => {
      rpc.listImportedMemories.mockResolvedValue({
        ...held('m1', 'm2'),
        total: 9,
      });
      await service.refreshImportedMemories();
      rpc.acceptImportedMemories.mockResolvedValue({ restored: 2 });

      const done = service.acceptAllImportedMemories();
      expect(service.memoryAction()).toEqual({
        kind: 'accept',
        memoryId: null,
      });
      await done;

      expect(rpc.acceptImportedMemories).toHaveBeenCalledWith(
        ['m1', 'm2'],
        '/tmp/fixture/project',
      );
    });

    it('says so when the host accepted fewer than asked', async () => {
      rpc.acceptImportedMemories.mockResolvedValue({ restored: 2 });

      await service.acceptAllImportedMemories();

      expect(service.memoryReviewReceipt()?.count).toBe(2);
      expect(service.error()).toContain('Accepted 2 of 3');
    });

    it('keeps the rows and shows the message when accepting fails', async () => {
      rpc.acceptImportedMemories.mockRejectedValue(
        new Error('Store is locked'),
      );

      await service.acceptImportedMemories(['m1']);

      expect(service.error()).toBe('Store is locked');
      expect(listed()).toEqual(['m1', 'm2', 'm3']);
      expect(service.memoryReviewReceipt()).toBeNull();
      expect(service.memoryAction()).toBeNull();
    });

    it('an accepted row leaves the screen even when the next read fails', async () => {
      rpc.acceptImportedMemories.mockResolvedValue({ restored: 1 });
      rpc.listImportedMemories.mockRejectedValue(new Error('Read failed'));

      await service.acceptImportedMemories(['m1']);

      expect(listed()).toEqual(['m2', 'm3']);
      expect(service.importedMemoriesTotal()).toBe(2);
      expect(service.error()).toBe('Read failed');
    });

    it('shows the memories of the open project only, and reloads on a switch', async () => {
      rpc.listImportedMemories.mockResolvedValue(held('m9'));
      workspaceInfo.set({ path: '/tmp/fixture/other' });

      // At once, so no action can reach a memory of the old project.
      expect(listed()).toEqual([]);
      expect(service.importedMemoriesTotal()).toBe(0);

      TestBed.tick();
      await Promise.resolve();
      expect(rpc.listImportedMemories).toHaveBeenLastCalledWith(
        '/tmp/fixture/other',
      );
      expect(listed()).toEqual(['m9']);
    });

    it('drops a late list of the project the user left', async () => {
      let answer: (value: ReturnType<typeof held>) => void = () => undefined;
      rpc.listImportedMemories.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const old = service.refreshImportedMemories();
      workspaceInfo.set({ path: '/tmp/fixture/other' });
      answer(held('m1'));
      await old;

      expect(listed()).toEqual([]);
    });

    it('uses the unscoped memories when no workspace is open', async () => {
      workspaceInfo.set(null);
      await service.refreshImportedMemories();
      rpc.acceptImportedMemories.mockResolvedValue({ restored: 1 });
      rpc.importBase.mockRejectedValue(new Error('refused'));

      await service.acceptImportedMemories(['m1']);
      await service.importBase();

      expect(rpc.listImportedMemories).toHaveBeenLastCalledWith(null);
      expect(rpc.acceptImportedMemories).toHaveBeenCalledWith(['m1'], null);
      expect(rpc.importBase).toHaveBeenCalledWith(null);
    });

    it('an older read cannot bring back an accepted row', async () => {
      let answer: (value: ReturnType<typeof held>) => void = () => undefined;
      rpc.listImportedMemories.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const old = service.refreshImportedMemories();
      rpc.acceptImportedMemories.mockResolvedValue({ restored: 1 });
      rpc.listImportedMemories.mockResolvedValue(held('m2', 'm3'));
      await service.acceptImportedMemories(['m1']);

      answer(held('m1', 'm2', 'm3'));
      await old;

      expect(listed()).toEqual(['m2', 'm3']);
    });

    it('discards one, and never an id that is not held for review', async () => {
      rpc.discardImportedMemories.mockResolvedValue({ discarded: 1 });
      rpc.listImportedMemories.mockResolvedValue(held('m1', 'm3'));
      await service.discardImportedMemory('active-memory');
      expect(rpc.discardImportedMemories).not.toHaveBeenCalled();

      await service.discardImportedMemory('m2');

      expect(rpc.discardImportedMemories).toHaveBeenCalledTimes(1);
      expect(rpc.discardImportedMemories).toHaveBeenCalledWith(
        ['m2'],
        '/tmp/fixture/project',
      );
      expect(listed()).toEqual(['m1', 'm3']);
      expect(service.memoryReviewReceipt()).toEqual({
        kind: 'discard',
        count: 1,
      });
      expect(service.error()).toBeNull();
    });

    it('does not count a discard of a row that was accepted elsewhere', async () => {
      rpc.discardImportedMemories.mockResolvedValue({ discarded: 0 });
      // The row leaves the list even when the next read fails.
      rpc.listImportedMemories.mockRejectedValue(new Error('Read failed'));

      await service.discardImportedMemory('m1');

      expect(service.memoryReviewReceipt()).toBeNull();
      expect(service.error()).toBe(
        'Discarded 0 of 1. The rest are no longer held for review.',
      );
      expect(listed()).toEqual(['m2', 'm3']);
      expect(service.importedMemoriesTotal()).toBe(2);
      expect(service.memoryAction()).toBeNull();
    });

    it('an older read cannot bring back a discarded row', async () => {
      let answer: (value: ReturnType<typeof held>) => void = () => undefined;
      rpc.listImportedMemories.mockReturnValueOnce(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const old = service.refreshImportedMemories();
      rpc.discardImportedMemories.mockResolvedValue({ discarded: 1 });
      rpc.listImportedMemories.mockResolvedValue(held('m2', 'm3'));
      await service.discardImportedMemory('m1');

      answer(held('m1', 'm2', 'm3'));
      await old;

      expect(listed()).toEqual(['m2', 'm3']);
    });

    it('discards all the listed ids in one call', async () => {
      rpc.discardImportedMemories.mockResolvedValue({ discarded: 3 });
      rpc.listImportedMemories.mockResolvedValue(held());

      const done = service.discardAllImportedMemories();
      expect(service.memoryAction()).toEqual({
        kind: 'discard',
        memoryId: null,
      });
      await done;

      expect(rpc.discardImportedMemories).toHaveBeenCalledTimes(1);
      expect(rpc.discardImportedMemories).toHaveBeenCalledWith(
        ['m1', 'm2', 'm3'],
        '/tmp/fixture/project',
      );
      expect(service.memoryReviewReceipt()).toEqual({
        kind: 'discard',
        count: 3,
      });
      expect(service.error()).toBeNull();
      expect(listed()).toEqual([]);
    });

    it('discard all calls nothing for an empty list', async () => {
      rpc.listImportedMemories.mockResolvedValue(held());
      await service.refreshImportedMemories();

      await service.discardAllImportedMemories();

      expect(rpc.discardImportedMemories).not.toHaveBeenCalled();
      expect(service.memoryAction()).toBeNull();
    });

    describe('more memories than one call may carry', () => {
      const ids = Array.from({ length: 501 }, (_, index) => `m${index}`);

      beforeEach(async () => {
        rpc.listImportedMemories.mockResolvedValue(held(...ids));
        await service.refreshImportedMemories();
      });

      it('discard all sends them in parts and adds up the results', async () => {
        rpc.discardImportedMemories
          .mockResolvedValueOnce({ discarded: 499 })
          .mockResolvedValueOnce({ discarded: 1 });
        rpc.listImportedMemories.mockResolvedValue(held());

        await service.discardAllImportedMemories();

        expect(rpc.discardImportedMemories.mock.calls).toEqual([
          [ids.slice(0, 500), '/tmp/fixture/project'],
          [['m500'], '/tmp/fixture/project'],
        ]);
        expect(service.memoryReviewReceipt()?.count).toBe(500);
        expect(service.error()).toContain('Discarded 500 of 501');
      });

      it('keeps the scope of the first part when the project changes', async () => {
        rpc.discardImportedMemories
          .mockImplementationOnce(async () => {
            workspaceInfo.set({ path: '/tmp/fixture/other' });
            return { discarded: 500 };
          })
          .mockResolvedValueOnce({ discarded: 1 });

        await service.discardAllImportedMemories();

        expect(rpc.discardImportedMemories).toHaveBeenLastCalledWith(
          ['m500'],
          '/tmp/fixture/project',
        );
      });

      it('discard all stops at the first failure and reports both parts', async () => {
        rpc.discardImportedMemories
          .mockResolvedValueOnce({ discarded: 500 })
          .mockRejectedValueOnce(new Error('Store is locked'));
        rpc.listImportedMemories.mockRejectedValue(new Error('Read failed'));

        await service.discardAllImportedMemories();

        expect(service.memoryReviewReceipt()?.count).toBe(500);
        expect(service.error()).toBe('Store is locked');
        expect(listed()).toEqual(['m500']);
      });
    });

    it('reports a list that cannot be read', async () => {
      rpc.listImportedMemories.mockRejectedValue(new Error('Read failed'));

      await service.refreshImportedMemories();

      expect(service.error()).toBe('Read failed');
    });
  });

  // -------------------------------------------------------------------------
  // Binding (U8)
  // -------------------------------------------------------------------------

  it('refreshBinding() treats no bound base as a state, not an error', async () => {
    await service.refreshBinding();

    expect(rpc.getBinding).toHaveBeenCalledWith({
      workspaceRoot: '/tmp/fixture/project',
    });
    expect(service.boundBaseId()).toBeNull();
    expect(service.bindingEnabled()).toBe(false);
    expect(service.error()).toBeNull();
  });

  describe('binding reads and writes that overlap', () => {
    const deferred = <T>() => {
      let resolve: (value: T) => void = () => undefined;
      let reject: (reason: unknown) => void = () => undefined;
      const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      return { promise, resolve, reject };
    };
    type Binding = {
      baseId: string | null;
      enabled: boolean;
      disclosureAckAt: number | null;
      decisionBranch: 'open' | 'product-accepted' | null;
    };
    const bindingOf = (
      baseId: string | null,
      enabled: boolean,
      decisionBranch: Binding['decisionBranch'] = null,
    ): Binding => ({ baseId, enabled, disclosureAckAt: 5, decisionBranch });
    const written = (
      enabled: boolean,
      decisionBranch: Binding['decisionBranch'] = null,
    ) => ({ enabled, disclosureAckAt: 5, decisionBranch });

    it('an older read that ends after a write does not undo it, and is read again', async () => {
      const read = deferred<Binding>();
      rpc.getBinding
        .mockReturnValueOnce(read.promise)
        .mockResolvedValue(bindingOf('b1', true, 'product-accepted'));
      rpc.setBinding.mockResolvedValue(written(true, 'product-accepted'));

      const pending = service.refreshBinding();
      await service.setBinding('b1', true, true);
      // The read began before the write, so it holds the setting from before.
      read.resolve(bindingOf(null, false));
      await pending;

      expect(service.boundBaseId()).toBe('b1');
      expect(service.bindingEnabled()).toBe(true);
      expect(service.decisionBranch()).toBe('product-accepted');
      // A write result describes one base only, so a read after it settles it.
      expect(rpc.getBinding).toHaveBeenCalledTimes(2);
    });

    it('the read after a write shows what the write result did not say', async () => {
      // The write turns b2 off, but b1 is still on in this project.
      const read = deferred<Binding>();
      rpc.getBinding
        .mockReturnValueOnce(read.promise)
        .mockResolvedValue(bindingOf('b1', true));
      rpc.setBinding.mockResolvedValue(written(false));

      const pending = service.refreshBinding();
      await service.setBinding('b2', false);
      read.resolve(bindingOf(null, false));
      await pending;

      expect(service.boundBaseId()).toBe('b1');
      expect(service.bindingEnabled()).toBe(true);
    });

    it('an older read that ends after a decision write does not undo it', async () => {
      const read = deferred<Binding>();
      rpc.getBinding
        .mockReturnValueOnce(read.promise)
        .mockResolvedValue(bindingOf(null, false, 'product-accepted'));
      rpc.setBinding.mockResolvedValue(written(false, 'product-accepted'));

      const pending = service.refreshBinding();
      await service.setDecisionBranch('b1', 'product-accepted');
      read.resolve(bindingOf(null, false, null));
      await pending;

      expect(service.decisionBranch()).toBe('product-accepted');
    });

    it('an older read that fails after a write shows no error', async () => {
      const read = deferred<Binding>();
      rpc.getBinding
        .mockReturnValueOnce(read.promise)
        .mockResolvedValue(bindingOf('b1', true));
      rpc.setBinding.mockResolvedValue(written(true));

      const pending = service.refreshBinding();
      await service.setBinding('b1', true, true);
      read.reject(new Error('read failed late'));
      await pending;

      expect(service.error()).toBeNull();
      expect(service.bindingEnabled()).toBe(true);
    });

    it('a read that began before a failed write still lands', async () => {
      const read = deferred<Binding>();
      rpc.getBinding.mockReturnValue(read.promise);
      rpc.setBinding.mockRejectedValue(new Error('refused'));

      const pending = service.refreshBinding();
      await service.setBinding('b1', true, false);
      read.resolve(bindingOf('b2', true, 'open'));
      await pending;

      // The write changed nothing on the host, so the read is the newest truth.
      expect(service.boundBaseId()).toBe('b2');
      expect(service.error()).toBe('refused');
    });

    it('an older read that ends after a newer read does not replace it', async () => {
      const first = deferred<Binding>();
      const second = deferred<Binding>();
      rpc.getBinding
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);

      const older = service.refreshBinding();
      const newer = service.refreshBinding();
      second.resolve(bindingOf('b2', true));
      await newer;
      first.resolve(bindingOf(null, false));
      await older;

      expect(service.boundBaseId()).toBe('b2');
    });

    it('an older read that fails after a newer read shows no error', async () => {
      const first = deferred<Binding>();
      const second = deferred<Binding>();
      rpc.getBinding
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise);

      const older = service.refreshBinding();
      const newer = service.refreshBinding();
      second.resolve(bindingOf('b2', true));
      await newer;
      first.reject(new Error('old failure'));
      await older;

      expect(service.error()).toBeNull();
      expect(service.boundBaseId()).toBe('b2');
    });

    it('an older write that ends after a newer write does not replace it, and the screen reads the host', async () => {
      const first = deferred<ReturnType<typeof written>>();
      rpc.setBinding
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(written(true));
      rpc.getBinding.mockResolvedValue(bindingOf('b2', true));

      const older = service.setBinding('b1', false);
      await service.setBinding('b2', true, true);
      first.resolve(written(false));
      await older;
      // The older answer is not shown. A read shows what the host holds.
      expect(service.boundBaseId()).toBe('b2');
      expect(rpc.getBinding).toHaveBeenCalledTimes(1);
      await Promise.resolve();
      await Promise.resolve();

      expect(service.boundBaseId()).toBe('b2');
      expect(service.bindingEnabled()).toBe(true);
    });

    it('reads again when the newer write fails after an older one reached the host', async () => {
      // A is on. The user turns A off, then asks for B before that answer comes
      // back. The host turns A off and refuses B, so neither base is on.
      rpc.getBinding.mockResolvedValue(bindingOf('a', true));
      await service.refreshBinding();
      const first = deferred<ReturnType<typeof written>>();
      rpc.setBinding
        .mockReturnValueOnce(first.promise)
        .mockRejectedValueOnce(new Error('Acknowledge the disclosure'));
      rpc.getBinding.mockResolvedValue(bindingOf(null, false));

      const older = service.setBinding('a', false);
      await service.setBinding('b', true, false);
      first.resolve(written(false));
      await older;
      await Promise.resolve();

      expect(service.error()).toBe('Acknowledge the disclosure');
      expect(service.bindingEnabled()).toBe(false);
      expect(service.boundBaseId()).toBeNull();
    });

    it('reads again when the newest answer comes back after an older one', async () => {
      // A is on. The user enables B, then turns A off before B's answer comes
      // back. The host ends with B on. B answers first, then A.
      rpc.getBinding.mockResolvedValue(bindingOf('a', true));
      await service.refreshBinding();
      const enableB = deferred<ReturnType<typeof written>>();
      const disableA = deferred<ReturnType<typeof written>>();
      rpc.setBinding
        .mockReturnValueOnce(enableB.promise)
        .mockReturnValueOnce(disableA.promise);
      rpc.getBinding.mockResolvedValue(bindingOf('b', true));

      const first = service.setBinding('b', true, true);
      const second = service.setBinding('a', false);
      enableB.resolve(written(true));
      await first;
      disableA.resolve(written(false));
      await second;
      await Promise.resolve();
      await Promise.resolve();

      expect(service.boundBaseId()).toBe('b');
      expect(service.bindingEnabled()).toBe(true);
    });

    it('a failed read does not replace the error of a write that failed after it began', async () => {
      const read = deferred<ReturnType<typeof bindingOf>>();
      rpc.getBinding.mockReturnValueOnce(read.promise);
      rpc.setBinding.mockRejectedValueOnce(
        new Error('Acknowledge the disclosure'),
      );

      const refreshing = service.refreshBinding();
      await service.setBinding('b', true, false);
      read.reject(new Error('timeout'));
      await refreshing;

      expect(service.error()).toBe('Acknowledge the disclosure');
    });

    it('keeps the error of a failed write when the read that follows it fails', async () => {
      // The older write reached the host. The newer one fails. The screen then
      // reads the host, and that read fails too.
      const first = deferred<ReturnType<typeof written>>();
      rpc.setBinding
        .mockReturnValueOnce(first.promise)
        .mockRejectedValueOnce(new Error('Acknowledge the disclosure'));
      rpc.getBinding.mockRejectedValue(new Error('timeout'));

      const older = service.setBinding('a', false);
      await service.setBinding('b', true, false);
      first.resolve(written(false));
      await older;
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(rpc.getBinding).toHaveBeenCalledTimes(1);
      expect(service.error()).toBe('Acknowledge the disclosure');
    });

    it('an older write that fails after a newer write shows no error', async () => {
      const first = deferred<ReturnType<typeof written>>();
      rpc.setBinding
        .mockReturnValueOnce(first.promise)
        .mockResolvedValueOnce(written(true));

      const older = service.setBinding('b1', true, true);
      await service.setBinding('b2', true, true);
      first.reject(new Error('old write failed'));
      await older;

      expect(service.error()).toBeNull();
      expect(service.boundBaseId()).toBe('b2');
    });

    it('a write that fails in a project the user left shows no error', async () => {
      const write = deferred<ReturnType<typeof written>>();
      rpc.setBinding.mockReturnValueOnce(write.promise);

      const pending = service.setBinding('b1', true, true);
      workspaceInfo.set({ path: '/tmp/fixture/other' });
      write.reject(new Error('failed in the old project'));
      await pending;

      expect(service.error()).toBeNull();
    });

    it('a decision write after a project switch uses nothing of the old project', async () => {
      rpc.getBinding.mockResolvedValue(bindingOf('a', true));
      await service.refreshBinding();
      expect(service.boundBaseId()).toBe('a');

      workspaceInfo.set({ path: '/tmp/fixture/other' });
      TestBed.tick();
      rpc.setBinding.mockResolvedValue(written(false, 'product-accepted'));
      await service.setDecisionBranch('b', 'product-accepted');

      // The base and the enabled flag of the first project are gone, so the
      // write neither enables it nor sends an acknowledgement.
      expect(rpc.setBinding).toHaveBeenCalledWith({
        baseId: 'b',
        workspaceRoot: '/tmp/fixture/other',
        enabled: false,
        decisionBranch: 'product-accepted',
      });
    });

    it('a read that began after a write is not read again', async () => {
      rpc.setBinding.mockResolvedValue(written(true));
      rpc.getBinding.mockResolvedValue(bindingOf('b1', true, 'open'));

      await service.setBinding('b1', true, true);
      await service.refreshBinding();

      expect(service.decisionBranch()).toBe('open');
      expect(rpc.getBinding).toHaveBeenCalledTimes(1);
    });
  });

  it('refreshBinding() sends a null root when no workspace is open', async () => {
    workspaceInfo.set(null);

    await service.refreshBinding();

    expect(rpc.getBinding).toHaveBeenCalledWith({ workspaceRoot: null });
  });

  it('setBinding() sends the U8 acknowledgement when enabling', async () => {
    rpc.setBinding.mockResolvedValue({
      enabled: true,
      disclosureAckAt: 10,
      decisionBranch: null,
    });

    await service.setBinding('b1', true, true);

    expect(rpc.setBinding).toHaveBeenCalledWith({
      baseId: 'b1',
      workspaceRoot: '/tmp/fixture/project',
      enabled: true,
      disclosureAcknowledged: true,
    });
    expect(service.boundBaseId()).toBe('b1');
    expect(service.bindingEnabled()).toBe(true);
  });

  it('setBinding() omits the acknowledgement when turning a base off', async () => {
    rpc.setBinding.mockResolvedValue({
      enabled: false,
      disclosureAckAt: 10,
      decisionBranch: null,
    });

    await service.setBinding('b1', false);

    expect(rpc.setBinding).toHaveBeenCalledWith({
      baseId: 'b1',
      workspaceRoot: '/tmp/fixture/project',
      enabled: false,
    });
    expect(service.boundBaseId()).toBeNull();
  });

  it('reads the decision state the project is in', async () => {
    rpc.getBinding.mockResolvedValue({
      baseId: 'b1',
      enabled: true,
      disclosureAckAt: 10,
      decisionBranch: 'class-accepted',
    });

    await service.refreshBinding();

    expect(service.decisionBranch()).toBe('class-accepted');
  });

  it('reads an unset decision state as null, not as open', async () => {
    await service.refreshBinding();

    // null means the gate falls back to the workspace record; 'open' would
    // claim the user chose the narrowest branch.
    expect(service.decisionBranch()).toBeNull();
  });

  it('setDecisionBranch() records the state without turning a base on', async () => {
    rpc.setBinding.mockResolvedValue({
      enabled: false,
      disclosureAckAt: null,
      decisionBranch: 'proposed',
    });

    await service.setDecisionBranch('b1', 'proposed');

    expect(rpc.setBinding).toHaveBeenCalledWith({
      baseId: 'b1',
      workspaceRoot: '/tmp/fixture/project',
      enabled: false,
      decisionBranch: 'proposed',
    });
    expect(service.decisionBranch()).toBe('proposed');
    expect(service.bindingEnabled()).toBe(false);
  });

  it('setDecisionBranch() keeps an enabled base on', async () => {
    rpc.getBinding.mockResolvedValue({
      baseId: 'b1',
      enabled: true,
      disclosureAckAt: 10,
      decisionBranch: null,
    });
    await service.refreshBinding();
    rpc.setBinding.mockResolvedValue({
      enabled: true,
      disclosureAckAt: 10,
      decisionBranch: 'product-accepted',
    });

    await service.setDecisionBranch('b1', 'product-accepted');

    expect(rpc.setBinding).toHaveBeenCalledWith({
      baseId: 'b1',
      workspaceRoot: '/tmp/fixture/project',
      enabled: true,
      disclosureAcknowledged: true,
      decisionBranch: 'product-accepted',
    });
    expect(service.bindingEnabled()).toBe(true);
    expect(service.boundBaseId()).toBe('b1');
  });

  it('setDecisionBranch() writes against the base that is ON, not the one shown', async () => {
    // The gate reads the ENABLED binding row. A decision written against the
    // base the picker happens to show would be inert, and would report that
    // base as off for the project while another one is still on.
    rpc.getBinding.mockResolvedValue({
      baseId: 'b1',
      enabled: true,
      disclosureAckAt: 10,
      decisionBranch: null,
    });
    await service.refreshBinding();
    rpc.setBinding.mockResolvedValue({
      enabled: true,
      disclosureAckAt: 10,
      decisionBranch: 'class-accepted',
    });

    await service.setDecisionBranch('b2', 'class-accepted');

    expect(rpc.setBinding).toHaveBeenCalledWith({
      baseId: 'b1',
      workspaceRoot: '/tmp/fixture/project',
      enabled: true,
      disclosureAcknowledged: true,
      decisionBranch: 'class-accepted',
    });
    expect(service.bindingEnabled()).toBe(true);
    expect(service.boundBaseId()).toBe('b1');
  });

  it('a write that enabled nothing does not report another base as off', async () => {
    rpc.getBinding.mockResolvedValue({
      baseId: 'b1',
      enabled: true,
      disclosureAckAt: 10,
      decisionBranch: null,
    });
    await service.refreshBinding();
    rpc.setBinding.mockResolvedValue({
      enabled: false,
      disclosureAckAt: null,
      decisionBranch: null,
    });

    await service.setBinding('b2', false);

    expect(service.bindingEnabled()).toBe(true);
    expect(service.boundBaseId()).toBe('b1');
  });

  it('setDecisionBranch() reports a failure', async () => {
    rpc.setBinding.mockRejectedValue(new Error('Unknown knowledge base'));

    await service.setDecisionBranch('b1', 'open');

    expect(service.error()).toBe('Unknown knowledge base');
  });

  it('hasWorkspace() follows the open folder', async () => {
    expect(service.hasWorkspace()).toBe(true);

    workspaceInfo.set(null);

    expect(service.hasWorkspace()).toBe(false);
  });

  it('setBinding() reports a host refusal of an unacknowledged enable', async () => {
    rpc.setBinding.mockRejectedValue(
      new Error('The disclosure must be acknowledged first.'),
    );

    await service.setBinding('b1', true);

    expect(service.error()).toBe('The disclosure must be acknowledged first.');
    expect(service.bindingEnabled()).toBe(false);
  });

  // -------------------------------------------------------------------------
  // Dismissals and labels
  // -------------------------------------------------------------------------

  it('dismissError() and dismissReceipts() clear the banners', async () => {
    rpc.listBases.mockRejectedValue(new Error('boom'));
    await service.refreshBases();
    expect(service.error()).toBe('boom');

    service.dismissError();
    service.dismissReceipts();

    expect(service.error()).toBeNull();
    expect(service.commitReceipt()).toBeNull();
    expect(service.deletionReceipt()).toBeNull();
  });

  it('falls back to a plain sentence when the host gives no message', async () => {
    rpc.listBases.mockRejectedValue(new Error('   '));

    await service.refreshBases();

    expect(service.error()).toBe('The knowledge bases could not be read.');
  });

  it.each([
    ['discover', 'Finding files'],
    ['extract', 'Reading text'],
    ['quality', 'Checking quality'],
    ['dedup', 'Removing duplicates'],
    ['chunk', 'Splitting into passages'],
    ['classify', 'Classifying passages'],
    ['review', 'Waiting for your review'],
    ['embed', 'Building the local index'],
    ['link', 'Linking documents to code'],
  ])('names the %s stage in plain words', (stage, label) => {
    expect(knowledgeStageLabel(stage)).toBe(label);
  });

  it('passes an unknown stage through unchanged', () => {
    expect(knowledgeStageLabel('future-stage')).toBe('future-stage');
  });

  describe('the per-area decision states', () => {
    it('reads them for the open project', async () => {
      rpc.listDecisionStates.mockResolvedValue({
        areas: AREAS,
        states: [
          {
            area: 'authentication',
            branch: 'product-accepted',
            choice: 'Auth0',
            className: null,
            updatedAt: 5,
          },
        ],
      });

      await service.refreshDecisionStates();

      expect(rpc.listDecisionStates).toHaveBeenCalledWith({
        workspaceRoot: '/tmp/fixture/project',
      });
      expect(service.decisionAreas()).toEqual(AREAS);
      expect(service.decisionStateFor('authentication')?.choice).toBe('Auth0');
      // An area with no row is absent, not `open`: absent means "fall back to
      // the decision record", which is a different fact.
      expect(service.decisionStateFor('billing-model')).toBeNull();
    });

    it('asks for nothing when no project is open', async () => {
      // U11 keys the states on the workspace root, so there is nothing to
      // read without one. Silent, not an error.
      workspaceInfo.set(null);

      await service.refreshDecisionStates();

      expect(rpc.listDecisionStates).not.toHaveBeenCalled();
      expect(service.decisionAreas()).toEqual([]);
    });

    it('sends the product with the branch', async () => {
      // The gate licenses vendors from the product, so a branch sent without
      // one would move `product-accepted` no further than `open`.
      await service.setDecisionState({
        area: 'authentication',
        branch: 'product-accepted',
        choice: 'Auth0',
      });

      expect(rpc.setDecisionState).toHaveBeenCalledWith({
        workspaceRoot: '/tmp/fixture/project',
        area: 'authentication',
        branch: 'product-accepted',
        choice: 'Auth0',
        className: null,
      });
    });

    it('clears a state with a null branch', async () => {
      await service.setDecisionState({
        area: 'authentication',
        branch: null,
      });

      expect(rpc.setDecisionState).toHaveBeenCalledWith({
        workspaceRoot: '/tmp/fixture/project',
        area: 'authentication',
        branch: null,
        choice: null,
        className: null,
      });
    });

    it('adopts the list the host returns after a write', async () => {
      rpc.setDecisionState.mockResolvedValue({
        areas: AREAS,
        states: [
          {
            area: 'billing-model',
            branch: 'class-accepted',
            choice: null,
            className: 'payment processor',
            updatedAt: 7,
          },
        ],
      });

      await service.setDecisionState({
        area: 'billing-model',
        branch: 'class-accepted',
        className: 'payment processor',
      });

      expect(service.decisionStateFor('billing-model')?.className).toBe(
        'payment processor',
      );
    });

    it('reports a failure instead of leaving a stale state on screen', async () => {
      rpc.setDecisionState.mockRejectedValue(new Error('disk is full'));

      await service.setDecisionState({
        area: 'authentication',
        branch: 'open',
      });

      expect(service.error()).toContain('disk is full');
    });

    it('drops a response that lands under a newer project', async () => {
      // The states are keyed on the root; a slower earlier answer must not
      // describe the project the user has since left.
      let release: (value: unknown) => void = () => undefined;
      rpc.listDecisionStates.mockReturnValue(
        new Promise((resolve) => {
          release = resolve;
        }),
      );
      const pending = service.refreshDecisionStates();
      workspaceInfo.set({ path: '/tmp/fixture/other' });
      release({
        areas: AREAS,
        states: [
          {
            area: 'authentication',
            branch: 'product-accepted',
            choice: 'Auth0',
            className: null,
            updatedAt: 5,
          },
        ],
      });
      await pending;

      expect(service.decisionStateFor('authentication')).toBeNull();
    });
  });

  describe('switching the project', () => {
    const ROOT_A = '/tmp/fixture/project';
    const ROOT_B = '/tmp/fixture/other';
    const boundTo = (baseId: string) => ({
      baseId,
      enabled: true,
      disclosureAckAt: 7,
      decisionBranch: 'proposed',
    });
    const decidedOn = (choice: string) => ({
      areas: AREAS,
      states: [
        {
          area: 'authentication',
          branch: 'product-accepted',
          choice,
          className: null,
          updatedAt: 5,
        },
      ],
    });
    function deferred() {
      let resolve: (value: unknown) => void = () => undefined;
      let reject: (error: Error) => void = () => undefined;
      const promise = new Promise((onResolve, onReject) => {
        resolve = onResolve;
        reject = onReject;
      });
      return { promise, resolve, reject };
    }
    const settle = () => new Promise((resolve) => setTimeout(resolve));

    it('clears the old project at once and loads the new one', async () => {
      rpc.getBinding.mockResolvedValue(boundTo('b1'));
      rpc.listDecisionStates.mockResolvedValue(decidedOn('Auth0'));
      await service.refreshBinding();
      await service.refreshDecisionStates();
      expect(service.boundBaseId()).toBe('b1');

      rpc.getBinding.mockResolvedValue(boundTo('b2'));
      rpc.listDecisionStates.mockResolvedValue(decidedOn('Okta'));
      workspaceInfo.set({ path: ROOT_B });

      // Before any effect or response: nothing of project A is left.
      expect(service.boundBaseId()).toBeNull();
      expect(service.bindingEnabled()).toBe(false);
      expect(service.disclosureAckAt()).toBeNull();
      expect(service.decisionBranch()).toBeNull();
      expect(service.decisionAreas()).toEqual([]);
      expect(service.decisionStates()).toEqual([]);

      TestBed.tick();
      await settle();

      expect(rpc.getBinding).toHaveBeenLastCalledWith({
        workspaceRoot: ROOT_B,
      });
      expect(rpc.listDecisionStates).toHaveBeenLastCalledWith({
        workspaceRoot: ROOT_B,
      });
      expect(service.boundBaseId()).toBe('b2');
      expect(service.decisionStateFor('authentication')?.choice).toBe('Okta');
    });

    it('loads the project when a folder is opened from none', async () => {
      workspaceInfo.set(null);
      TestBed.tick();
      await service.refreshBinding();
      await service.refreshDecisionStates();
      expect(rpc.listDecisionStates).not.toHaveBeenCalled();

      workspaceInfo.set({ path: ROOT_A });
      TestBed.tick();
      await settle();

      expect(rpc.getBinding).toHaveBeenLastCalledWith({
        workspaceRoot: ROOT_A,
      });
      expect(service.decisionAreas()).toEqual(AREAS);
    });

    it('drops a late binding of the old project', async () => {
      const late = deferred();
      rpc.getBinding.mockReturnValueOnce(late.promise);
      const pending = service.refreshBinding();
      rpc.getBinding.mockResolvedValue(boundTo('b2'));
      workspaceInfo.set({ path: ROOT_B });
      TestBed.tick();
      await settle();

      late.resolve(boundTo('b1'));
      await pending;

      expect(service.boundBaseId()).toBe('b2');
    });

    it('drops a late read failure of the old project', async () => {
      const late = deferred();
      rpc.getBinding.mockReturnValueOnce(late.promise);
      const pending = service.refreshBinding();
      workspaceInfo.set({ path: ROOT_B });

      late.reject(new Error('project A is unreadable'));
      await pending;

      expect(service.error()).toBeNull();
    });

    it.each(['setBinding', 'setDecisionBranch'] as const)(
      'does not apply a late %s() answer to the new project',
      async (method) => {
        const late = deferred();
        rpc.setBinding.mockReturnValue(late.promise);
        const pending =
          method === 'setBinding'
            ? service.setBinding('b1', true, true)
            : service.setDecisionBranch('b1', 'proposed');
        workspaceInfo.set({ path: ROOT_B });

        late.resolve(boundTo('b1'));
        await pending;

        expect(service.boundBaseId()).toBeNull();
        expect(service.decisionBranch()).toBeNull();
      },
    );

    it('calls nothing on a switch until a view has asked', async () => {
      // The service is built at startup on hosts that have no knowledge.
      TestBed.tick();
      workspaceInfo.set({ path: ROOT_B });
      TestBed.tick();
      await settle();

      expect(rpc.getBinding).not.toHaveBeenCalled();
      expect(rpc.listDecisionStates).not.toHaveBeenCalled();
    });

    it('keeps the state when the same folder is announced again', async () => {
      rpc.getBinding.mockResolvedValue(boundTo('b1'));
      await service.refreshBinding();
      workspaceInfo.set({ path: ROOT_A });
      TestBed.tick();
      await settle();

      expect(service.boundBaseId()).toBe('b1');
      expect(rpc.getBinding).toHaveBeenCalledTimes(1);
    });
  });
});
