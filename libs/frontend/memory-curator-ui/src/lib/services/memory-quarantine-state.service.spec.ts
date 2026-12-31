import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import type { QuarantinedMemoryWire } from '@ptah-extension/shared';
import { AppStateManager } from '@ptah-extension/core';
import { MemoryRpcService } from './memory-rpc.service';
import { MemoryStateService } from './memory-state.service';
import {
  MemoryQuarantineStateService,
  QUARANTINE_MESSAGES,
  QUARANTINE_PAGE_SIZE,
  quarantineRestoredMessage,
} from './memory-quarantine-state.service';

function row(id: string, workspaceRoot: string | null): QuarantinedMemoryWire {
  return {
    id,
    workspaceRoot,
    subject: `subject ${id}`,
    kind: 'fact',
    tier: 'recall',
    reason: 'rule:r1',
    quarantinedAt: 1,
    excerpt: `excerpt ${id}`,
  };
}

describe('MemoryQuarantineStateService', () => {
  let service: MemoryQuarantineStateService;
  let listQuarantined: jest.Mock;
  let restoreQuarantined: jest.Mock;
  let refresh: jest.Mock;
  let loadStats: jest.Mock;
  let scope: ReturnType<typeof signal<'workspace' | 'all'>>;
  let workspace: ReturnType<typeof signal<{ path: string } | null>>;

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    listQuarantined = jest.fn();
    restoreQuarantined = jest.fn();
    refresh = jest.fn().mockResolvedValue(undefined);
    loadStats = jest.fn().mockResolvedValue(undefined);
    scope = signal<'workspace' | 'all'>('workspace');
    workspace = signal<{ path: string } | null>({ path: '/ws' });
    TestBed.configureTestingModule({
      providers: [
        MemoryQuarantineStateService,
        {
          provide: MemoryRpcService,
          useValue: { listQuarantined, restoreQuarantined },
        },
        {
          provide: MemoryStateService,
          useValue: { scopeFilter: scope, refresh, loadStats },
        },
        { provide: AppStateManager, useValue: { workspaceInfo: workspace } },
      ],
    });
    service = TestBed.inject(MemoryQuarantineStateService);
  });

  afterEach(() => jest.restoreAllMocks());

  it('lists the current workspace with the wire scope and a page size', async () => {
    listQuarantined.mockResolvedValue({ items: [row('a', '/ws')], total: 1 });
    await service.load();
    expect(listQuarantined).toHaveBeenCalledWith({
      scope: 'workspace',
      workspaceRoot: '/ws',
      limit: QUARANTINE_PAGE_SIZE,
      offset: 0,
    });
    expect(service.status()).toBe('ready');
    expect(service.items().map((i) => i.id)).toEqual(['a']);
  });

  it('asks for the all scope without a workspace root', async () => {
    scope.set('all');
    listQuarantined.mockResolvedValue({ items: [], total: 0 });
    await service.load();
    expect(listQuarantined.mock.calls[0][0]).toEqual({
      scope: 'all',
      limit: QUARANTINE_PAGE_SIZE,
      offset: 0,
    });
  });

  it('shows a fixed sentence and calls nothing when no workspace is open', async () => {
    workspace.set(null);
    await service.load();
    expect(listQuarantined).not.toHaveBeenCalled();
    expect(service.status()).toBe('error');
    expect(service.error()).toBe(QUARANTINE_MESSAGES.noWorkspace);
  });

  it('hides backend text when the list fails', async () => {
    listQuarantined.mockRejectedValue(new Error('SQLITE_BUSY backend detail'));
    await service.load();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
    expect(service.items()).toEqual([]);
  });

  it('drops a late answer of an older load', async () => {
    let resolveOld: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (resolveOld = resolve)),
    );
    listQuarantined.mockResolvedValueOnce({
      items: [row('new', '/ws')],
      total: 1,
    });
    const old = service.load();
    await service.load();
    resolveOld({ items: [row('old', '/ws')], total: 1 });
    await old;
    expect(service.items().map((i) => i.id)).toEqual(['new']);
  });

  it('appends the next page without duplicates', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 3,
    });
    listQuarantined.mockResolvedValueOnce({
      items: [row('b', '/ws'), row('c', '/ws')],
      total: 3,
    });
    await service.load();
    expect(service.hasMore()).toBe(true);
    await service.loadMore();
    expect(listQuarantined.mock.calls[1][0].offset).toBe(2);
    expect(service.items().map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(service.hasMore()).toBe(false);
  });

  it('restores the ticked rows, re-reads the list and refreshes the page data', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    listQuarantined.mockResolvedValueOnce({
      items: [row('b', '/ws')],
      total: 1,
    });
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    await service.load();
    service.toggle('a');
    await service.restoreSelected();
    expect(restoreQuarantined).toHaveBeenCalledWith({
      workspaceRoot: '/ws',
      ids: ['a'],
    });
    expect(service.items().map((i) => i.id)).toEqual(['b']);
    expect(service.selectedCount()).toBe(0);
    expect(service.notice()).toBe('Restored 1 memory.');
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(loadStats).toHaveBeenCalledTimes(1);
    expect(service.restoring()).toBe(false);
  });

  it('sends one restore per workspace in the all scope', async () => {
    scope.set('all');
    listQuarantined.mockResolvedValue({
      items: [row('a', '/one'), row('b', '/two'), row('c', '/one')],
      total: 3,
    });
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    await service.load();
    service.toggleAll();
    expect(service.allSelected()).toBe(true);
    await service.restoreSelected();
    expect(restoreQuarantined.mock.calls.map((c) => c[0])).toEqual([
      { workspaceRoot: '/one', ids: ['a', 'c'] },
      { workspaceRoot: '/two', ids: ['b'] },
    ]);
  });

  it('reports a failed restore with a fixed sentence and keeps the list fresh', async () => {
    listQuarantined.mockResolvedValue({ items: [row('a', '/ws')], total: 1 });
    restoreQuarantined.mockRejectedValue(new Error('raw backend detail'));
    await service.load();
    await service.restoreOne('a');
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreFailed);
    expect(service.notice()).toBeNull();
    expect(listQuarantined).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
    expect(service.restoring()).toBe(false);
  });

  it('keeps going after one workspace fails and reports the partial result', async () => {
    scope.set('all');
    listQuarantined.mockResolvedValue({
      items: [row('a', '/closed'), row('b', '/open'), row('c', '/open')],
      total: 3,
    });
    restoreQuarantined.mockImplementation(
      async (p: { workspaceRoot: string | null; ids: string[] }) => {
        if (p.workspaceRoot === '/closed') throw new Error('unauthorized');
        return { restored: p.ids.length };
      },
    );
    await service.load();
    service.toggleAll();
    await service.restoreSelected();
    expect(restoreQuarantined).toHaveBeenCalledTimes(2);
    expect(service.error()).toBeNull();
    expect(service.notice()).toBe(
      'Restored 2 of 3 memories. 1 could not be restored. Try again, or open their workspace.',
    );
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keeps the ticks of rows that are still listed after a restore', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws'), row('c', '/ws')],
      total: 3,
    });
    listQuarantined.mockResolvedValueOnce({
      items: [row('b', '/ws'), row('c', '/ws')],
      total: 2,
    });
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    await service.load();
    service.toggle('b');
    await service.restoreOne('a');
    expect([...service.selected()]).toEqual(['b']);
  });

  it('clears rows, ticks and messages when the request context changes', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    await service.load();
    service.toggle('a');
    let resolveNext: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (resolveNext = resolve)),
    );
    scope.set('all');
    const next = service.load();
    expect(service.items()).toEqual([]);
    expect(service.selectedCount()).toBe(0);
    expect(service.notice()).toBeNull();
    resolveNext({ items: [], total: 0 });
    await next;
  });

  it('stays silent when the scope changed during a restore', async () => {
    listQuarantined.mockResolvedValue({ items: [row('a', '/ws')], total: 1 });
    let finishRestore: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (finishRestore = resolve)),
    );
    await service.load();
    const restoring = service.restoreOne('a');
    scope.set('all');
    await service.load();
    finishRestore({ restored: 1 });
    expect(await restoring).toBe(true);
    expect(service.notice()).toBeNull();
    expect(service.error()).toBeNull();
  });

  it('keeps the list error when the reload after a restore fails', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    listQuarantined.mockRejectedValueOnce(new Error('raw'));
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    await service.load();
    await service.restoreOne('a');
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
    expect(service.notice()).toBeNull();
  });

  it('describes partial and empty restores honestly', () => {
    expect(quarantineRestoredMessage(2, 2)).toBe('Restored 2 memories.');
    expect(quarantineRestoredMessage(1, 3)).toContain('Restored 1 of 3');
    expect(quarantineRestoredMessage(0, 1)).toContain('Nothing was restored');
    expect(quarantineRestoredMessage(1, 3, 2)).toContain('2 could not be');
  });
});
