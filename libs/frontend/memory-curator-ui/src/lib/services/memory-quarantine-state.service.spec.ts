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

  function rows(from: number, count: number): QuarantinedMemoryWire[] {
    return Array.from({ length: count }, (_, i) => row(`r${from + i}`, '/ws'));
  }

  it('appends the next page at the offset of the rows already read', async () => {
    const size = QUARANTINE_PAGE_SIZE;
    listQuarantined.mockResolvedValueOnce({ items: rows(0, size), total: 300 });
    listQuarantined.mockResolvedValueOnce({
      items: rows(size, size),
      total: 300,
    });
    listQuarantined.mockResolvedValueOnce({
      items: rows(2 * size, size),
      total: 300,
    });
    await service.load();
    expect(service.hasMore()).toBe(true);
    await service.loadMore();
    await service.loadMore();
    expect(listQuarantined.mock.calls.map((c) => c[0].offset)).toEqual([
      0,
      size,
      2 * size,
    ]);
    expect(service.items()).toHaveLength(3 * size);
  });

  it('re-reads from the start when a page repeats only some rows', async () => {
    // One memory was quarantined after page 1: every later offset moved by
    // one, so page 2 repeats the last row of page 1 and the total grew.
    listQuarantined.mockResolvedValueOnce({ items: rows(0, 50), total: 60 });
    listQuarantined.mockResolvedValueOnce({ items: rows(49, 11), total: 61 });
    listQuarantined.mockResolvedValueOnce({ items: rows(0, 61), total: 61 });
    await service.load();
    await service.loadMore();
    expect(listQuarantined.mock.calls[2][0]).toMatchObject({
      offset: 0,
      limit: 100,
    });
    expect(service.items()).toHaveLength(61);
    expect(service.hasMore()).toBe(false);
  });

  it('re-reads from the start when a page repeats rows, and keeps Load more', async () => {
    const size = QUARANTINE_PAGE_SIZE;
    // Burst of new quarantines: page 2 repeats page 1 exactly.
    listQuarantined.mockResolvedValueOnce({ items: rows(0, size), total: 170 });
    listQuarantined.mockResolvedValueOnce({ items: rows(0, size), total: 170 });
    // The re-read covers the loaded rows plus one page: 100 fresh rows.
    listQuarantined.mockResolvedValueOnce({
      items: rows(10, 2 * size),
      total: 170,
    });
    await service.load();
    await service.loadMore();
    expect(listQuarantined.mock.calls[2][0]).toMatchObject({
      offset: 0,
      limit: 2 * size,
    });
    expect(service.items()).toHaveLength(2 * size);
    expect(service.hasMore()).toBe(true);
    expect(service.error()).toBeNull();
  });

  it('starts again from offset zero when the total shrinks while paging', async () => {
    const size = QUARANTINE_PAGE_SIZE;
    listQuarantined.mockResolvedValueOnce({
      items: rows(0, size),
      total: size + 1,
    });
    await service.load();
    service.toggle('r49');
    // Another client restored two of the loaded rows: the next page is empty.
    listQuarantined.mockResolvedValueOnce({ items: [], total: size - 1 });
    listQuarantined.mockResolvedValueOnce({
      items: rows(2, size - 1),
      total: size - 1,
    });
    await service.loadMore();
    expect(listQuarantined.mock.calls[2][0]).toMatchObject({ offset: 0 });
    expect(service.items()).toHaveLength(size - 1);
    expect(service.items().length).toBeLessThanOrEqual(service.total());
    expect(service.hasMore()).toBe(false);
    expect([...service.selected()]).toEqual(['r49']);
  });

  it('reads a range of more than 500 rows in requests of at most 500 and keeps its ticks', async () => {
    const all = rows(0, 620);
    listQuarantined.mockImplementation(
      async (req: { offset: number; limit: number }) => ({
        items: all.slice(req.offset, req.offset + req.limit),
        total: all.length,
      }),
    );
    restoreQuarantined.mockImplementation(async (p: { ids: string[] }) => {
      for (const id of p.ids) {
        all.splice(
          all.findIndex((r) => r.id === id),
          1,
        );
      }
      return { restored: p.ids.length };
    });
    await service.load();
    for (let i = 0; i < 11; i++) await service.loadMore();
    expect(service.items()).toHaveLength(600);
    service.toggle('r590');
    listQuarantined.mockClear();
    await service.restoreOne('r0');
    const calls = listQuarantined.mock.calls.map((c) => c[0]);
    expect(calls.every((c) => c.limit <= 500)).toBe(true);
    expect(calls.map((c) => c.offset)).toEqual([0, 500]);
    expect(service.items()).toHaveLength(600);
    expect([...service.selected()]).toEqual(['r590']);
  });

  it('keeps ticks on later pages and re-reads the loaded rows after a restore', async () => {
    const total = QUARANTINE_PAGE_SIZE * 2;
    listQuarantined.mockResolvedValueOnce({
      items: rows(0, QUARANTINE_PAGE_SIZE),
      total,
    });
    listQuarantined.mockResolvedValueOnce({
      items: rows(QUARANTINE_PAGE_SIZE, QUARANTINE_PAGE_SIZE),
      total,
    });
    await service.load();
    await service.loadMore();
    service.toggle('r0');
    service.toggle(`r${QUARANTINE_PAGE_SIZE + 5}`);
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    // The re-read returns every loaded row except the restored r0.
    listQuarantined.mockResolvedValueOnce({
      items: rows(1, QUARANTINE_PAGE_SIZE * 2 - 1),
      total: total - 1,
    });
    await service.restoreOne('r0');
    expect(listQuarantined.mock.calls[2][0]).toMatchObject({
      offset: 0,
      limit: QUARANTINE_PAGE_SIZE * 2,
    });
    expect(service.items()).toHaveLength(QUARANTINE_PAGE_SIZE * 2 - 1);
    expect([...service.selected()]).toEqual([`r${QUARANTINE_PAGE_SIZE + 5}`]);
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
    // A call that failed in the renderer may have committed in the host.
    expect(refresh).toHaveBeenCalledTimes(1);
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
    listQuarantined.mockResolvedValue({ items: [row('a', '/ws')], total: 1 });
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    await service.load();
    service.toggle('a');
    await service.restoreOne('a');
    // A message exists to clear.
    expect(service.notice()).toBe('Restored 1 memory.');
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

  it('keeps the rows, the ticks and the restore result when the re-read fails', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    listQuarantined.mockRejectedValueOnce(new Error('raw'));
    restoreQuarantined.mockResolvedValue({ restored: 1 });
    await service.load();
    service.toggle('b');
    await service.restoreOne('a');
    expect(service.notice()).toBe('Restored 1 memory.');
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
    expect(service.items().map((i) => i.id)).toEqual(['a', 'b']);
    expect(service.status()).toBe('ready');
    expect([...service.selected()]).toEqual(['b']);
  });

  it('shows the restore failure when every call failed', async () => {
    listQuarantined.mockResolvedValue({ items: [row('a', '/ws')], total: 1 });
    restoreQuarantined.mockRejectedValue(new Error('raw'));
    await service.load();
    await service.restoreOne('a');
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreFailed);
    expect(service.items().map((i) => i.id)).toEqual(['a']);
  });

  it('does not touch a pending read of the new scope when an old restore ends', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    let finishRestore: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (finishRestore = resolve)),
    );
    await service.load();
    const restoring = service.restoreOne('a');
    scope.set('all');
    let resolveNew: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (resolveNew = resolve)),
    );
    const switched = service.load();
    listQuarantined.mockClear();
    // The old restore ends while the new read is still pending.
    finishRestore({ restored: 1 });
    await restoring;
    expect(listQuarantined).not.toHaveBeenCalled();
    expect(service.status()).toBe('loading');
    expect(service.notice()).toBeNull();
    expect(service.error()).toBeNull();
    // The new read still lands, and one silent re-read follows it, because
    // its answer may predate the restore.
    listQuarantined.mockResolvedValue({
      items: [row('z', '/other')],
      total: 1,
    });
    resolveNew({ items: [row('z', '/other')], total: 1 });
    await switched;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.status()).toBe('ready');
    expect(service.items().map((i) => i.id)).toEqual(['z']);
    expect(listQuarantined).toHaveBeenCalledTimes(1);
    expect(listQuarantined.mock.calls[0][0]).toMatchObject({ offset: 0 });
    expect(service.notice()).toBeNull();
    expect(service.error()).toBeNull();
  });

  it('re-reads silently when an old restore ends after the new read has settled', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    let finishRestore: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (finishRestore = resolve)),
    );
    await service.load();
    const restoring = service.restoreOne('a');
    scope.set('all');
    // The new scope lists a row that the old restore is about to restore.
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('z', '/ws')],
      total: 2,
    });
    await service.load();
    listQuarantined.mockResolvedValueOnce({
      items: [row('z', '/ws')],
      total: 1,
    });
    finishRestore({ restored: 1 });
    await restoring;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.items().map((i) => i.id)).toEqual(['z']);
    expect(service.notice()).toBeNull();
    expect(service.error()).toBeNull();
  });

  it('re-reads once when a purge ended during an old restore that restored nothing', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    let finishRestore: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (finishRestore = resolve)),
    );
    await service.load();
    const restoring = service.restoreOne('a');
    scope.set('all');
    // The new scope settles with a row that the purge is about to delete.
    listQuarantined.mockResolvedValueOnce({
      items: [row('d', '/ws'), row('z', '/ws')],
      total: 2,
    });
    await service.load();
    // The purge ends: reread() leaves the re-read to the running restore.
    listQuarantined.mockClear();
    await service.reread();
    expect(listQuarantined).not.toHaveBeenCalled();
    listQuarantined.mockResolvedValue({
      items: [row('z', '/ws')],
      total: 1,
    });
    // The old restore answers with nothing restored.
    finishRestore({ restored: 0 });
    await restoring;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listQuarantined).toHaveBeenCalledTimes(1);
    expect(service.items().map((i) => i.id)).toEqual(['z']);
    expect(service.notice()).toBeNull();
    expect(service.error()).toBeNull();
  });

  it('shows a load failure when the re-read after an old restore fails, and a later read clears it', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    let finishRestore: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (finishRestore = resolve)),
    );
    await service.load();
    const restoring = service.restoreOne('a');
    scope.set('all');
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('z', '/ws')],
      total: 2,
    });
    await service.load();
    listQuarantined.mockRejectedValueOnce(new Error('host down'));
    finishRestore({ restored: 1 });
    await restoring;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
    // No message about the old restore in the new scope.
    expect(service.notice()).toBeNull();
    expect(service.items().map((i) => i.id)).toEqual(['a', 'z']);
    // A later read that works clears the failure.
    listQuarantined.mockResolvedValueOnce({
      items: [row('z', '/ws')],
      total: 1,
    });
    await service.reread();
    expect(service.error()).toBeNull();
    expect(service.items().map((i) => i.id)).toEqual(['z']);
  });

  it('shows a load failure when the re-read after a pending load fails', async () => {
    let resolveLoad: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (resolveLoad = resolve)),
    );
    const loading = service.load();
    await service.reread();
    listQuarantined.mockRejectedValueOnce(new Error('host down'));
    resolveLoad({ items: [row('a', '/ws'), row('b', '/ws')], total: 2 });
    await loading;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.status()).toBe('ready');
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
    expect(service.items().map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('stays silent when the context changes again before a background re-read fails', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    let finishRestore: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (finishRestore = resolve)),
    );
    await service.load();
    const restoring = service.restoreOne('a');
    scope.set('all');
    listQuarantined.mockResolvedValueOnce({
      items: [row('z', '/ws')],
      total: 1,
    });
    await service.load();
    // The background re-read of the old restore starts, then the scope changes
    // again and the old read fails late.
    let failRead: (e: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((_resolve, reject) => (failRead = reject)),
    );
    finishRestore({ restored: 1 });
    await restoring;
    scope.set('workspace');
    listQuarantined.mockResolvedValueOnce({
      items: [row('w', '/ws')],
      total: 1,
    });
    await service.load();
    failRead(new Error('host down'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.error()).toBeNull();
    expect(service.notice()).toBeNull();
    expect(service.items().map((i) => i.id)).toEqual(['w']);
  });

  it('re-reads once after a pending load when a purge ends meanwhile', async () => {
    let resolveLoad: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (resolveLoad = resolve)),
    );
    const loading = service.load();
    await service.reread();
    expect(listQuarantined).toHaveBeenCalledTimes(1);
    listQuarantined.mockResolvedValueOnce({
      items: [row('b', '/ws')],
      total: 1,
    });
    resolveLoad({ items: [row('a', '/ws'), row('b', '/ws')], total: 2 });
    await loading;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listQuarantined).toHaveBeenCalledTimes(2);
    expect(service.items().map((i) => i.id)).toEqual(['b']);
  });

  it('clears an earlier load failure after a re-read that works, and keeps a restore failure', async () => {
    const size = QUARANTINE_PAGE_SIZE;
    listQuarantined.mockResolvedValueOnce({ items: rows(0, size), total: 80 });
    await service.load();
    listQuarantined.mockRejectedValueOnce(new Error('raw'));
    await service.loadMore();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
    // Another client restored a row: the next try goes through the re-read.
    listQuarantined.mockResolvedValueOnce({ items: [], total: 79 });
    listQuarantined.mockResolvedValueOnce({
      items: rows(1, size + 10),
      total: 79,
    });
    await service.loadMore();
    expect(service.error()).toBeNull();
  });

  it('does not start Load more while a re-read runs', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: rows(0, QUARANTINE_PAGE_SIZE),
      total: 200,
    });
    await service.load();
    let resolveRead: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (resolveRead = resolve)),
    );
    const reading = service.reread();
    expect(service.rereading()).toBe(true);
    listQuarantined.mockClear();
    await service.loadMore();
    expect(listQuarantined).not.toHaveBeenCalled();
    resolveRead({ items: rows(0, QUARANTINE_PAGE_SIZE), total: 200 });
    await reading;
    expect(service.rereading()).toBe(false);
  });

  it('leaves a failed load to its own message, also when a newer load replaced it', async () => {
    // A failed first load leaves the list in the error state.
    listQuarantined.mockRejectedValueOnce(new Error('raw'));
    await service.load();
    expect(service.status()).toBe('error');
    // A purge ends: reread() loads again, and that read fails late, after the
    // user switched scope and a newer load started.
    let failOld: (e: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((_, reject) => (failOld = reject)),
    );
    const purged = service.reread();
    scope.set('all');
    let resolveNew: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (resolveNew = resolve)),
    );
    const switched = service.load();
    failOld(new Error('late'));
    await purged;
    resolveNew({ items: [row('z', '/ws')], total: 1 });
    await switched;
    expect(service.error()).toBeNull();
    expect(service.items().map((i) => i.id)).toEqual(['z']);
  });

  it('keeps the no-workspace message when a purge re-reads', async () => {
    workspace.set(null);
    await service.load();
    await service.reread();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.noWorkspace);
  });

  it('drops a range read when the scope switched between two of its requests', async () => {
    const all = rows(0, 620);
    listQuarantined.mockImplementation(
      async (req: { offset: number; limit: number }) => ({
        items: all.slice(req.offset, req.offset + req.limit),
        total: all.length,
      }),
    );
    await service.load();
    for (let i = 0; i < 11; i++) await service.loadMore();
    let releaseSecond: (v: unknown) => void = () => undefined;
    listQuarantined.mockReset();
    listQuarantined.mockResolvedValueOnce({
      items: all.slice(0, 500),
      total: 620,
    });
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (releaseSecond = resolve)),
    );
    const reading = service.reread();
    await new Promise((resolve) => setTimeout(resolve, 0));
    scope.set('all');
    listQuarantined.mockResolvedValueOnce({
      items: [row('z', '/other')],
      total: 1,
    });
    await service.load();
    releaseSecond({ items: all.slice(500, 600), total: 620 });
    await reading;
    expect(service.items().map((i) => i.id)).toEqual(['z']);
  });

  it('shows a failed in-place re-read of a purge and keeps the rows and ticks', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    await service.load();
    service.toggle('b');
    listQuarantined.mockRejectedValueOnce(new Error('raw'));
    await service.reread();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
    expect(service.items().map((i) => i.id)).toEqual(['a', 'b']);
    expect(service.status()).toBe('ready');
    expect([...service.selected()]).toEqual(['b']);
  });

  it('keeps ticks and the restore result when a purge re-reads in place', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    restoreQuarantined.mockRejectedValue(new Error('raw'));
    await service.load();
    service.toggle('b');
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    await service.restoreOne('a');
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreFailed);
    listQuarantined.mockResolvedValueOnce({
      items: [row('b', '/ws')],
      total: 1,
    });
    await service.reread();
    // The re-read does not clear the earlier restore result or the ticks.
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreFailed);
    expect([...service.selected()]).toEqual(['b']);
    expect(service.items().map((i) => i.id)).toEqual(['b']);
  });

  it('lets a purge read take over while the restore reads the list', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    restoreQuarantined.mockResolvedValueOnce({ restored: 1 });
    await service.load();
    // The restore's own read is pending and would publish rows that were read
    // before the purge.
    let finishStale: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (finishStale = resolve)),
    );
    const restoring = service.restoreOne('a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listQuarantined).toHaveBeenCalledTimes(2);
    // The purge ends now and deletes row b; its read runs at once.
    listQuarantined.mockResolvedValueOnce({
      items: [row('c', '/ws')],
      total: 1,
    });
    await service.reread();
    expect(service.items().map((i) => i.id)).toEqual(['c']);
    // The restore's older read answers late and is dropped.
    finishStale({ items: [row('b', '/ws'), row('c', '/ws')], total: 2 });
    await restoring;
    expect(service.items().map((i) => i.id)).toEqual(['c']);
    expect(service.notice()).toBe(quarantineRestoredMessage(1, 1, 0));
    expect(service.error()).toBeNull();
  });

  it('ends the restore after the purge read that replaced its read', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    restoreQuarantined.mockResolvedValueOnce({ restored: 1 });
    await service.load();
    let answerRestoreRead: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (answerRestoreRead = resolve)),
    );
    const restoring = service.restoreOne('a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    let answerPurgeRead: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (answerPurgeRead = resolve)),
    );
    const purging = service.reread();
    // The older read answers first. The restore must not end yet, or the panel
    // recovers focus from a list that the purge read is about to change.
    answerRestoreRead({ items: [row('b', '/ws')], total: 1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.restoring()).toBe(true);
    answerPurgeRead({ items: [row('c', '/ws')], total: 1 });
    await purging;
    await restoring;
    expect(service.restoring()).toBe(false);
    expect(service.items().map((i) => i.id)).toEqual(['c']);
    expect(service.notice()).toBe(quarantineRestoredMessage(1, 1, 0));
  });

  /** Races a promise with a short timer: 'hung' when it does not settle. */
  async function settledOrHung(p: Promise<unknown>): Promise<string> {
    return Promise.race([
      p.then(() => 'settled'),
      new Promise<string>((resolve) => setTimeout(() => resolve('hung'), 30)),
    ]);
  }

  async function startRestoreWithPendingRead(): Promise<{
    restoring: Promise<boolean>;
    answerRestoreRead: (v: unknown) => void;
    rejectRestoreRead: (e: unknown) => void;
  }> {
    let answerRestoreRead: (v: unknown) => void = () => undefined;
    let rejectRestoreRead: (e: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          answerRestoreRead = resolve;
          rejectRestoreRead = reject;
        }),
    );
    const restoring = service.restoreOne('a');
    await new Promise((resolve) => setTimeout(resolve, 0));
    return { restoring, answerRestoreRead, rejectRestoreRead };
  }

  it('ends the restore after the newest of three overlapping reads, although the middle one never answers', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    restoreQuarantined.mockResolvedValueOnce({ restored: 1 });
    await service.load();
    const first = await startRestoreWithPendingRead();
    // The second read (a purge) never answers.
    listQuarantined.mockImplementationOnce(() => new Promise(() => undefined));
    void service.reread();
    first.answerRestoreRead({ items: [row('b', '/ws')], total: 1 });
    expect(await settledOrHung(first.restoring)).toBe('hung');
    // The restore waits now. A third read replaces the second one and ends.
    let answerThird: (v: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (answerThird = resolve)),
    );
    void service.reread();
    answerThird({ items: [row('c', '/ws')], total: 1 });
    expect(await settledOrHung(first.restoring)).toBe('settled');
    expect(service.restoring()).toBe(false);
    expect(service.items().map((i) => i.id)).toEqual(['c']);
  });

  it('does not hold a restore when a load of a new context takes over the list', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), row('b', '/ws')],
      total: 2,
    });
    restoreQuarantined.mockResolvedValueOnce({ restored: 1 });
    await service.load();
    const first = await startRestoreWithPendingRead();
    // A purge read replaces the restore's read and never answers.
    listQuarantined.mockImplementationOnce(() => new Promise(() => undefined));
    void service.reread();
    first.answerRestoreRead({ items: [row('b', '/ws')], total: 1 });
    expect(await settledOrHung(first.restoring)).toBe('hung');
    // The scope changes: a load owns the list now and ends the wait.
    workspace.set({ path: '/other' });
    listQuarantined.mockResolvedValueOnce({
      items: [row('z', '/other')],
      total: 1,
    });
    await service.load();
    expect(await settledOrHung(first.restoring)).toBe('settled');
    expect(service.restoring()).toBe(false);
    // The restore belongs to the old context: it shows nothing.
    expect(service.notice()).toBeNull();
    expect(service.items().map((i) => i.id)).toEqual(['z']);
  });

  it('shows both failures when every restore call failed and the read that replaced the restore read failed', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    restoreQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.load();
    const first = await startRestoreWithPendingRead();
    let failPurgeRead: (e: unknown) => void = () => undefined;
    listQuarantined.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          failPurgeRead = reject;
        }),
    );
    const purging = service.reread();
    first.answerRestoreRead({ items: [row('a', '/ws')], total: 1 });
    failPurgeRead(new Error('down'));
    await purging;
    await first.restoring;
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreAndLoadFailed);
  });

  it('shows both failures when every restore call failed and the own read of the restore failed', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    restoreQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.load();
    const first = await startRestoreWithPendingRead();
    first.rejectRestoreRead(new Error('down'));
    await first.restoring;
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreAndLoadFailed);
  });

  it('shows only the restore failure when every call failed and the read works', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    restoreQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.load();
    const first = await startRestoreWithPendingRead();
    first.answerRestoreRead({ items: [row('a', '/ws')], total: 1 });
    await first.restoring;
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreFailed);
  });

  it('shows both failures when the read that replaced the restore read fails before the restore read answers', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    restoreQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.load();
    const first = await startRestoreWithPendingRead();
    listQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.reread();
    first.answerRestoreRead({ items: [row('a', '/ws')], total: 1 });
    await first.restoring;
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreAndLoadFailed);
  });

  it('keeps only the restore failure after a failed next page is retried', async () => {
    const size = QUARANTINE_PAGE_SIZE;
    listQuarantined.mockResolvedValueOnce({ items: rows(0, size), total: 300 });
    restoreQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.load();
    listQuarantined.mockResolvedValueOnce({ items: rows(0, size), total: 300 });
    await service.restoreOne('r0');
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreFailed);
    listQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.loadMore();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreAndLoadFailed);
    listQuarantined.mockResolvedValueOnce({
      items: rows(size, size),
      total: 300,
    });
    await service.loadMore();
    expect(service.items()).toHaveLength(2 * size);
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreFailed);
  });

  it('goes back to the restore failure alone when a later read works', async () => {
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    restoreQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.load();
    const first = await startRestoreWithPendingRead();
    first.rejectRestoreRead(new Error('down'));
    await first.restoring;
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreAndLoadFailed);
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws')],
      total: 1,
    });
    await service.reread();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreFailed);
  });

  it('drops a completed range when the workspace changes before publication', async () => {
    listQuarantined.mockResolvedValue({ items: [row('a', '/ws')], total: 1 });
    await service.load();
    const reading = service.refreshInPlace();
    // Let readRange finish, then replace the list before its caller resumes.
    await Promise.resolve();
    workspace.set({ path: '/other' });
    listQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.load();
    expect(await reading).toBe('stale');
    expect(service.items()).toEqual([]);
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
  });

  it('keeps a failed refresh visible after an append until the list is read again', async () => {
    const size = QUARANTINE_PAGE_SIZE;
    const total = size + 1;
    listQuarantined.mockResolvedValueOnce({ items: rows(0, size), total });
    await service.load();
    listQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.reread();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);

    listQuarantined.mockResolvedValueOnce({ items: rows(size, 1), total });
    await service.loadMore();
    expect(service.items()).toHaveLength(total);
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);

    listQuarantined.mockResolvedValueOnce({ items: rows(0, total), total });
    await service.reread();
    expect(service.error()).toBeNull();
  });

  it('keeps the combined failure when only a next page loads', async () => {
    const size = QUARANTINE_PAGE_SIZE;
    listQuarantined.mockResolvedValueOnce({
      items: [row('a', '/ws'), ...rows(1, size - 1)],
      total: 300,
    });
    restoreQuarantined.mockRejectedValueOnce(new Error('down'));
    await service.load();
    const first = await startRestoreWithPendingRead();
    first.rejectRestoreRead(new Error('down'));
    await first.restoring;
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreAndLoadFailed);
    listQuarantined.mockResolvedValueOnce({
      items: rows(size, size),
      total: 300,
    });
    await service.loadMore();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.restoreAndLoadFailed);
  });

  it.each([0, 1, 2, 3, 4, 5, 6])(
    'reads for a purge that ends %i microtasks after the restore read answered',
    async (ticks) => {
      listQuarantined.mockResolvedValueOnce({
        items: [row('a', '/ws'), row('b', '/ws')],
        total: 2,
      });
      restoreQuarantined.mockResolvedValueOnce({ restored: 1 });
      await service.load();
      let answerRestoreRead: (v: unknown) => void = () => undefined;
      listQuarantined.mockImplementationOnce(
        () => new Promise((resolve) => (answerRestoreRead = resolve)),
      );
      const restoring = service.restoreOne('a');
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(listQuarantined).toHaveBeenCalledTimes(2);
      answerRestoreRead({ items: [row('b', '/ws')], total: 1 });
      for (let i = 0; i < ticks; i++) await Promise.resolve();
      // The purge ends at this point of the restore's ending, and deletes b.
      listQuarantined.mockResolvedValueOnce({ items: [], total: 0 });
      await service.reread();
      await restoring;
      expect(listQuarantined).toHaveBeenCalledTimes(3);
      expect(service.items()).toEqual([]);
    },
  );

  it('leaves the re-read to a running restore', async () => {
    listQuarantined.mockResolvedValue({ items: [row('a', '/ws')], total: 1 });
    let finishRestore: (v: unknown) => void = () => undefined;
    restoreQuarantined.mockImplementationOnce(
      () => new Promise((resolve) => (finishRestore = resolve)),
    );
    await service.load();
    const restoring = service.restoreOne('a');
    listQuarantined.mockClear();
    await service.reread();
    expect(listQuarantined).not.toHaveBeenCalled();
    finishRestore({ restored: 1 });
    await restoring;
    expect(listQuarantined).toHaveBeenCalledTimes(1);
  });

  it('keeps the rows and shows the error when Load more fails, and allows a retry', async () => {
    const size = QUARANTINE_PAGE_SIZE;
    listQuarantined.mockResolvedValueOnce({ items: rows(0, size), total: 80 });
    await service.load();
    listQuarantined.mockRejectedValueOnce(new Error('raw'));
    await service.loadMore();
    expect(service.error()).toBe(QUARANTINE_MESSAGES.loadFailed);
    expect(service.items()).toHaveLength(size);
    expect(service.hasMore()).toBe(true);
    listQuarantined.mockResolvedValueOnce({
      items: rows(size, 30),
      total: 80,
    });
    await service.loadMore();
    expect(service.items()).toHaveLength(80);
    expect(service.error()).toBeNull();
  });

  it('sends rows without a workspace with an explicit null, and splits more than 500 ids', async () => {
    scope.set('all');
    const many = Array.from({ length: 520 }, (_, i) => row(`m${i}`, '/ws'));
    listQuarantined.mockResolvedValue({
      items: [row('n', null), ...many.slice(0, 49)],
      total: 50,
    });
    restoreQuarantined.mockImplementation(async (p: { ids: string[] }) => ({
      restored: p.ids.length,
    }));
    await service.load();
    await service.restoreOne('n');
    expect(restoreQuarantined).toHaveBeenCalledWith({
      workspaceRoot: null,
      ids: ['n'],
    });
    // Chunking: drive the private list with 520 ticked rows of one workspace.
    service['_items'].set(many);
    service.toggleAll();
    restoreQuarantined.mockClear();
    await service.restoreSelected();
    expect(restoreQuarantined.mock.calls.map((c) => c[0].ids.length)).toEqual([
      500, 20,
    ]);
  });

  it('names rows that failed and rows that changed separately', () => {
    expect(quarantineRestoredMessage(2, 5, 1)).toBe(
      'Restored 2 of 5 memories. 1 could not be restored and 2 changed since the list was loaded. Try again, or open their workspace.',
    );
  });

  it('describes partial and empty restores honestly', () => {
    expect(quarantineRestoredMessage(2, 2)).toBe('Restored 2 memories.');
    expect(quarantineRestoredMessage(1, 3)).toContain('Restored 1 of 3');
    expect(quarantineRestoredMessage(0, 1)).toContain('Nothing was restored');
    expect(quarantineRestoredMessage(1, 3, 2)).toContain('2 could not be');
  });
});
