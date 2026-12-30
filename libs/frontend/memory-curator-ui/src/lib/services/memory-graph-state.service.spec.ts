import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { AppStateManager } from '@ptah-extension/core';
import type { MemoryGraphResult } from '@ptah-extension/shared';
import { FALLBACK_GRAPH_PALETTE } from '../components/graph/graph-palette';
import { clique } from '../components/graph/grouping/grouping.fixtures';
import { buildGraphModel } from '../components/graph/model/build-graph-model';
import { MemoryGraphStateService } from './memory-graph-state.service';
import { MemoryRpcService } from './memory-rpc.service';

const node = (id: string) => ({
  id,
  subject: id,
  preview: '',
  tier: 'core' as const,
  kind: 'fact' as const,
  salience: 0.5,
  hits: 0,
  pinned: false,
  sessionId: null,
  workspaceRoot: '/ws',
  createdAt: 1,
  lastUsedAt: 1,
});
const result: MemoryGraphResult = {
  nodes: [node('a'), node('b')],
  edges: [
    { source: 'a', target: 'b', kind: 'semantic', weight: 0.6 },
    { source: 'a', target: 'b', kind: 'subject', weight: 1 },
  ],
  totalMatching: 3,
  capped: true,
  semanticAvailable: false,
  edgeCap: 900,
};

describe('MemoryGraphStateService', () => {
  const workspaceInfo = signal<{ path: string } | null>({ path: '/ws' });
  let service: MemoryGraphStateService;
  let graph: jest.Mock;
  beforeEach(() => {
    workspaceInfo.set({ path: '/ws' });
    jest.useFakeTimers();
    graph = jest.fn().mockResolvedValue(result);
    TestBed.configureTestingModule({
      providers: [
        MemoryGraphStateService,
        { provide: MemoryRpcService, useValue: { graph } },
        { provide: AppStateManager, useValue: { workspaceInfo } },
      ],
    });
    service = TestBed.inject(MemoryGraphStateService);
  });
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });
  it('keeps the latest response and the last good result on failure', async () => {
    let resolveFirst: (value: MemoryGraphResult) => void = () => {
      throw new Error('unassigned');
    };
    graph
      .mockImplementationOnce(
        () =>
          new Promise<MemoryGraphResult>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new Error('secret'));
    const first = service.refresh();
    await service.refresh();
    resolveFirst({ ...result, nodes: [] });
    await first;
    expect(service.nodes()).toHaveLength(2);
    await service.refresh();
    expect(service.nodes()).toHaveLength(2);
    expect(service.error()).toBeTruthy();
    expect(service.error()).not.toContain('secret');
  });
  it.each([
    [
      'hide semantic',
      { edgeKinds: ['subject'] as const },
      ['subject'],
      { semantic: 0, subject: 1, session: 0 },
    ],
    [
      'raise threshold',
      { minSimilarity: 0.75 },
      ['subject'],
      { semantic: 0, subject: 1, session: 0 },
    ],
    [
      'restore both',
      { minSimilarity: 0.5 },
      ['semantic', 'subject'],
      { semantic: 1, subject: 1, session: 0 },
    ],
    [
      'hide all',
      { edgeKinds: [] as const },
      [],
      { semantic: 0, subject: 1, session: 0 },
    ],
  ])('%s without RPC', async (_name, patch, kinds, expectedCounts) => {
    await service.refresh();
    service.patchFilters(patch);
    expect(service.edges().map((edge) => edge.kind)).toEqual(kinds);
    expect(service.edgeCounts()).toEqual(expectedCounts);
    expect(graph).toHaveBeenCalledTimes(1);
  });
  it('keeps disabled non-zero kind count after threshold while dropping visible total', async () => {
    graph.mockResolvedValueOnce({
      ...result,
      edges: [
        { source: 'a', target: 'b', kind: 'semantic', weight: 0.8 },
        { source: 'a', target: 'b', kind: 'subject', weight: 1 },
        { source: 'a', target: 'b', kind: 'session', weight: 1 },
      ],
    });
    await service.refresh();
    service.patchFilters({
      minSimilarity: 0.75,
      edgeKinds: ['semantic', 'subject'],
    });
    expect(service.edgeCounts()).toEqual({
      semantic: 1,
      subject: 1,
      session: 1,
    });
    expect(service.edges()).toHaveLength(2);
  });
  it('counts active non-default filters and session panel open state', () => {
    expect(service.activeFilterCount()).toBe(0);
    service.patchFilters({
      pinnedOnly: true,
      minSimilarity: 0.8,
      sessionId: 's1',
    });
    expect(service.activeFilterCount()).toBe(3);
    service.resetFilters();
    expect(service.activeFilterCount()).toBe(0);
    expect(service.filtersOpen()).toBeNull();
    service.setFiltersOpen(true);
    expect(service.filtersOpen()).toBe(true);
  });
  it('resetFilters() forgets the Created preset together with its range', () => {
    service.patchFilters({
      createdFrom: 1,
      createdTo: 2,
      createdPreset: 'custom',
    });
    service.resetFilters();
    expect(service.filters().createdPreset).toBeUndefined();
    expect(service.filters().createdFrom).toBeNull();
  });

  it('skips duplicate RPC in showUpToMax when already at max', async () => {
    await service.refresh();
    await service.showUpToMax();
    await service.showUpToMax();
    expect(graph).toHaveBeenCalledTimes(2);
  });
  it('keeps the session choices after a session filter is applied', async () => {
    const inSession = (id: string, sessionId: string) => ({
      ...node(id),
      sessionId,
    });
    graph
      .mockResolvedValueOnce({
        ...result,
        nodes: [inSession('a', 's1'), inSession('b', 's2'), node('c')],
      })
      .mockResolvedValueOnce({ ...result, nodes: [inSession('a', 's1')] })
      .mockResolvedValueOnce({ ...result, nodes: [inSession('b', 's2')] });
    await service.refresh();
    expect(service.sessions()).toEqual(['s1', 's2']);
    service.patchFilters({ sessionId: 's1' });
    await service.refresh();
    expect(service.nodes()).toHaveLength(1);
    expect(service.sessions()).toEqual(['s1', 's2']);
    service.patchFilters({ sessionId: null });
    await service.refresh();
    expect(service.sessions()).toEqual(['s2']);
  });
  it('refreshes the session choices when other filters change', async () => {
    const inSession = (id: string, sessionId: string) => ({
      ...node(id),
      sessionId,
    });
    graph
      .mockResolvedValueOnce({
        ...result,
        nodes: [inSession('a', 's1'), inSession('b', 's2')],
      })
      .mockResolvedValueOnce({ ...result, nodes: [inSession('a', 's1')] })
      .mockResolvedValueOnce({ ...result, nodes: [inSession('a', 's1')] })
      .mockResolvedValueOnce({
        ...result,
        nodes: [inSession('a', 's1'), inSession('d', 's3')],
      });
    await service.refresh();
    service.patchFilters({ sessionId: 's1' });
    await service.refresh();
    expect(graph).toHaveBeenCalledTimes(2);
    service.patchFilters({ pinnedOnly: true });
    await service.refresh();
    expect(graph).toHaveBeenCalledTimes(4);
    expect(graph.mock.calls[2][0]).toMatchObject({ sessionId: 's1' });
    expect(graph.mock.calls[3][0]).toMatchObject({ pinnedOnly: true });
    expect(graph.mock.calls[3][0]).not.toHaveProperty('sessionId');
    expect(service.nodes()).toHaveLength(1);
    expect(service.sessions()).toEqual(['s1', 's3']);
  });
  it('keeps the selected session when the choices request fails', async () => {
    graph
      .mockResolvedValueOnce({ ...result, nodes: [] })
      .mockRejectedValueOnce(new Error('secret'));
    service.patchFilters({ sessionId: 's1' });
    await service.refresh();
    expect(service.sessions()).toEqual(['s1']);
    expect(service.error()).toBeNull();
  });
  it('removes a session choice when its last node is removed', async () => {
    graph.mockResolvedValueOnce({
      ...result,
      nodes: [
        { ...node('a'), sessionId: 's1' },
        { ...node('b'), sessionId: 's2' },
        { ...node('c'), sessionId: 's2' },
      ],
    });
    await service.refresh();
    service.removeNodes(['b']);
    expect(service.sessions()).toEqual(['s1', 's2']);
    service.removeNodes(['a']);
    expect(service.sessions()).toEqual(['s2']);
  });
  it('clears the old graph when a refresh with new filters fails', async () => {
    graph
      .mockResolvedValueOnce(result)
      .mockRejectedValueOnce(new Error('secret'))
      .mockRejectedValueOnce(new Error('secret'));
    await service.refresh();
    service.select('a');
    await service.refresh();
    expect(service.nodes()).toHaveLength(2);
    expect(service.selectedIds()).toEqual(['a']);
    service.patchFilters({ pinnedOnly: true });
    await service.refresh();
    expect(service.nodes()).toHaveLength(0);
    expect(service.selectedIds()).toEqual([]);
    expect(service.error()).toBeTruthy();
  });
  it('drops the session choices when a refresh with new filters fails', async () => {
    const inSession = (id: string, sessionId: string) => ({
      ...node(id),
      sessionId,
    });
    graph
      .mockResolvedValueOnce({
        ...result,
        nodes: [inSession('a', 's1'), inSession('b', 's2')],
      })
      .mockRejectedValueOnce(new Error('secret'))
      .mockRejectedValueOnce(new Error('secret'));
    await service.refresh();
    service.patchFilters({ sessionId: 's1' });
    await service.refresh();
    expect(service.nodes()).toHaveLength(0);
    expect(service.sessions()).toEqual(['s1', 's2']);
    service.patchFilters({ pinnedOnly: true });
    await service.refresh();
    expect(service.sessions()).toEqual(['s1']);
  });
  it('removes selected ids that a new result does not contain', async () => {
    graph
      .mockResolvedValueOnce(result)
      .mockResolvedValueOnce({ ...result, nodes: [node('b')], edges: [] });
    await service.refresh();
    service.select('a');
    service.select('b', true);
    service.patchFilters({ pinnedOnly: true });
    await service.refresh();
    expect(service.selectedIds()).toEqual(['b']);
    expect(service.selectedNodes().map((n) => n.id)).toEqual(['b']);
  });
  it('debounces server filters and sends explicit scope', async () => {
    service.patchFilters({ scope: 'all' });
    service.patchFilters({ pinnedOnly: true });
    jest.advanceTimersByTime(249);
    expect(graph).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(graph).toHaveBeenCalledTimes(1);
    expect(graph.mock.calls[0][0]).toMatchObject({
      scope: 'all',
      pinnedOnly: true,
      minSimilarity: 0.5,
    });
    expect(graph.mock.calls[0][0]).not.toHaveProperty('workspaceRoot');
  });
  it('selects in order, removes and patches nodes', async () => {
    await service.refresh();
    service.select('b');
    service.select('a', true);
    service.select('b', true);
    expect(service.selectedIds()).toEqual(['b', 'a']);
    service.patchNode('a', { pinned: true });
    expect(service.selectedNodes()[1].pinned).toBe(true);
    service.removeNodes(['b']);
    expect(service.selectedIds()).toEqual(['a']);
    expect(service.nodes().map((item) => item.id)).toEqual(['a']);
  });
  it('opens the group of a selected memory in the collapsed view', async () => {
    await service.refresh();
    service.patchView({ groupBy: 'kind', collapse: true });
    expect(service.openGroupId()).toBeNull();
    service.select('a');
    const groupId = service.groupAssignment()?.byNode.get('a');
    expect(groupId).toBeDefined();
    expect(service.openGroupId()).toBe(groupId);
    service.patchView({ collapse: false });
    service.select('b');
    expect(service.openGroupId()).toBeNull();
  });
  describe('topic groups', () => {
    const billing = ['a1', 'a2', 'a3', 'a4'];
    const search = ['b1', 'b2', 'b3', 'b4'];
    const topicResult = (
      ...topics: readonly (readonly string[])[]
    ): MemoryGraphResult => ({
      ...result,
      nodes: topics.flat().map(node),
      edges: topics.flatMap((ids) => clique(ids)),
    });
    /** Runs the effects and lets the lazy topic code arrive. */
    const settle = async (): Promise<void> => {
      TestBed.flushEffects();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      TestBed.flushEffects();
    };
    const members = (): (readonly string[])[] | undefined =>
      service
        .groupAssignment()
        ?.groups.map((group) => group.nodeIds)
        .sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const layoutKey = (collapse = false): string => {
      const assignment = service.groupAssignment();
      return buildGraphModel(
        service.nodes(),
        service.edges(),
        service.view(),
        FALLBACK_GRAPH_PALETTE,
        assignment && {
          assignment,
          collapse,
          openGroupId: service.openGroupId(),
        },
      ).layoutKey;
    };
    beforeEach(async () => {
      graph.mockResolvedValue(topicResult(billing, search));
      service.patchView({ groupBy: 'topic' });
      await service.refresh();
      await settle();
      expect(members()).toEqual([billing, search]);
    });

    it('keeps the same groups and layout key when a memory is pinned', async () => {
      const assignment = service.groupAssignment();
      const key = layoutKey();
      service.patchNode('a1', { pinned: true });
      expect(service.groupAssignment()).toBe(assignment);
      expect(layoutKey()).toBe(key);
      await settle();
      expect(service.groupAssignment()).toBe(assignment);
      expect(service.groupsPending()).toBe(false);
    });

    it('keeps the groups when a reload brings the same memories', async () => {
      const assignment = service.groupAssignment();
      graph.mockResolvedValue(topicResult(billing, search));
      await service.refresh();
      expect(service.groupAssignment()).toBe(assignment);
    });

    it('keeps the other groups while the topics are found again after a forget', async () => {
      const key = layoutKey();
      service.removeNodes(['a2']);
      expect(members()).toEqual([['a1', 'a3', 'a4'], search]);
      expect(service.groupAssignment()?.byNode.has('a2')).toBe(false);
      expect(service.groupAssignment()?.loaded).toBe(7);
      expect(service.groupsPending()).toBe(false);
      expect(layoutKey()).toBe(key);
      await settle();
      expect(members()).toEqual([['a1', 'a3', 'a4'], search]);
      expect(layoutKey()).toBe(key);
    });

    it('drops a group that the forget emptied', () => {
      service.removeNodes(billing);
      expect(members()).toEqual([search]);
    });

    it('keeps the group open when the memory that gave the group its id is forgotten', async () => {
      service.patchView({ collapse: true });
      service.openGroup(service.groupAssignment()?.byNode.get('a1') ?? null);
      const key = layoutKey(true);
      service.removeNodes(['a1']);
      await settle();
      expect(members()).toEqual([['a2', 'a3', 'a4'], search]);
      expect(service.openGroupId()).toBe(
        service.groupAssignment()?.byNode.get('a2'),
      );
      expect(layoutKey(true)).toBe(key);
    });

    it('does not show old groups for another set of memories', async () => {
      // `a1` to `a4` are in both results, but now in another topic.
      const other = [...billing, 'c1', 'c2'];
      graph.mockResolvedValue(topicResult(other));
      await service.refresh();
      expect(service.groupAssignment()).toBeNull();
      expect(service.groupsPending()).toBe(true);
      await settle();
      expect(members()).toEqual([other]);
    });

    it('ignores the late topics of an older set of memories', async () => {
      const other = [...billing, 'c1', 'c2'];
      graph.mockResolvedValue(topicResult(other));
      service.removeNodes(['a1']);
      // The request for the seven memories starts here and ends after the new load.
      TestBed.flushEffects();
      await service.refresh();
      for (let i = 0; i < 10; i++) await Promise.resolve();
      expect(service.groupAssignment()).toBeNull();
      await settle();
      expect(members()).toEqual([other]);
    });
  });
  it('deselects one id and clears selection when the workspace changes', async () => {
    await service.refresh();
    service.select('a');
    service.select('b', true);
    service.deselect('a');
    expect(service.selectedIds()).toEqual(['b']);
    workspaceInfo.set({ path: '/other' });
    TestBed.flushEffects();
    expect(service.selectedIds()).toEqual([]);
  });
  it('clears old result and selection when no workspace is open', async () => {
    await service.refresh();
    service.select('a');
    workspaceInfo.set(null);
    await service.refresh();
    expect(service.result()).toBeNull();
    expect(service.selectedIds()).toEqual([]);
    expect(service.error()).toBe('No workspace is open.');
  });
  it('exposes cap and semantic availability and resets filters', async () => {
    await service.refresh();
    expect(service.capped()).toBe(true);
    expect(service.totalMatching()).toBe(3);
    expect(service.semanticAvailable()).toBe(false);
    service.patchFilters({ minSimilarity: 0.9 });
    expect(service.isDefaultFilters()).toBe(false);
    service.resetFilters();
    expect(service.isDefaultFilters()).toBe(true);
  });
  it('keys filtersOpen overrides by workspace path and defaults missing entries to null', () => {
    expect(service.filtersOpen()).toBeNull();
    service.setFiltersOpen(true);
    expect(service.filtersOpen()).toBe(true);

    workspaceInfo.set({ path: '/other' });
    expect(service.filtersOpen()).toBeNull();

    service.setFiltersOpen(false);
    expect(service.filtersOpen()).toBe(false);

    workspaceInfo.set({ path: '/ws' });
    expect(service.filtersOpen()).toBe(true);

    workspaceInfo.set(null);
    expect(service.filtersOpen()).toBeNull();
  });
});
