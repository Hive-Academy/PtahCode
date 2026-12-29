/**
 * The MCP import store (issue #1503): the workspace a scan belongs to, what
 * stays on screen during a re-scan, per-server outcomes, and the pure
 * selection bound.
 *
 * The import RPC accepts at most `MCP_IMPORT_MAX_SERVERS` ids, so the section
 * must never build a larger request. `addWithinLimit` is the one place that
 * decides, for both a single tick and "select all".
 */

import { TestBed } from '@angular/core/testing';
import { ClaudeRpcService, WorkspaceScopeService } from '@ptah-extension/core';
import {
  MCP_IMPORT_BLOCKER_COPY,
  MCP_IMPORT_CALL_FAILURE_COPY,
  MCP_IMPORT_ENTRY_CHANGED_COPY,
  MCP_IMPORT_ENTRY_FAILURE_COPY,
  MCP_IMPORT_MAX_SERVERS,
  type McpImportCandidate,
  type McpImportScanResult,
} from '@ptah-extension/shared';

import { CapabilityTogglesStore } from './capability-toggles.store';
import { MarketplaceInventoryStore } from './marketplace-inventory.store';
import {
  addWithinLimit,
  importNeedsApproval,
  McpImportStore,
} from './mcp-import.store';

interface RpcReply {
  readonly success: boolean;
  readonly data?: unknown;
  readonly error?: string;
}

const row = (key: string): McpImportCandidate => ({
  id: `claude:/tmp/.claude.json#${key}`,
  serverKey: key,
  provider: 'claude',
  sourceId: 'claude:/tmp/.claude.json',
  configPath: '/tmp/.claude.json',
  transport: 'stdio',
  display: { command: 'node', envNames: [], headerNames: [] },
  state: 'new',
  duplicatesOf: [],
  blockers: [],
  selectable: true,
});

const scanOf = (...keys: string[]): McpImportScanResult => ({
  sources: [
    {
      id: 'claude:/tmp/.claude.json',
      provider: 'claude',
      configPath: '/tmp/.claude.json',
      status: 'ok',
      serverCount: keys.length,
    },
  ],
  servers: keys.map(row),
  empty: false,
});

describe('McpImportStore', () => {
  let store: McpImportStore;
  let scope: WorkspaceScopeService;
  /** Replies the test releases by hand, in call order. */
  let pending: { method: string; reply: (value: RpcReply) => void }[];

  const flush = async (): Promise<void> => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  };
  const answer = async (method: string, value: RpcReply): Promise<void> => {
    const index = pending.findIndex((call) => call.method === method);
    expect(index).toBeGreaterThanOrEqual(0);
    pending.splice(index, 1)[0].reply(value);
    await flush();
  };
  const scanWith = async (result: McpImportScanResult): Promise<void> => {
    void store.scan();
    await answer('mcpDirectory:scanImportSources', {
      success: true,
      data: result,
    });
  };

  beforeEach(() => {
    pending = [];
    TestBed.configureTestingModule({
      providers: [
        McpImportStore,
        {
          provide: ClaudeRpcService,
          useValue: {
            call: (method: string) =>
              new Promise<RpcReply>((reply) => pending.push({ method, reply })),
          },
        },
        {
          provide: MarketplaceInventoryStore,
          useValue: { reload: () => Promise.resolve() },
        },
        { provide: CapabilityTogglesStore, useValue: { reload: jest.fn() } },
      ],
    });
    scope = TestBed.inject(WorkspaceScopeService);
    scope.switchTo('/work/a');
    store = TestBed.inject(McpImportStore);
  });

  it('leaves loading when the workspace changes during a scan', async () => {
    void store.scan();
    expect(store.state()).toBe('loading');

    scope.switchTo('/work/b');
    await answer('mcpDirectory:scanImportSources', {
      success: true,
      data: scanOf('from-a'),
    });

    expect(store.state()).toBe('idle');
    expect(store.candidates()).toEqual([]);

    await scanWith(scanOf('from-b'));
    expect(store.candidates().map((c) => c.serverKey)).toEqual(['from-b']);
  });

  it('ignores a stale answer while the new workspace scan runs', async () => {
    void store.scan();
    scope.switchTo('/work/b');
    void store.scan();
    await answer('mcpDirectory:scanImportSources', {
      success: true,
      data: scanOf('from-a'),
    });
    expect(store.state()).toBe('loading');

    await answer('mcpDirectory:scanImportSources', {
      success: true,
      data: scanOf('from-b'),
    });
    expect(store.state()).toBe('ready');
    expect(store.candidates().map((c) => c.serverKey)).toEqual(['from-b']);
  });

  it('drops a list scanned for another workspace', async () => {
    await scanWith(scanOf('from-a'));
    store.toggle(row('from-a').id);

    scope.switchTo('/work/b');
    TestBed.tick();

    expect(store.state()).toBe('idle');
    expect(store.candidates()).toEqual([]);
    expect(store.selected().size).toBe(0);
  });

  it('keeps the list and the outcome when the re-scan after an import fails', async () => {
    await scanWith(scanOf('acme'));
    store.toggle(row('acme').id);
    void store.importSelected('workspace');
    await answer('mcpDirectory:importCliServers', {
      success: true,
      data: {
        results: [
          { id: row('acme').id, serverKey: 'acme', status: 'imported' },
        ],
        imported: 1,
        updated: 0,
        unchanged: 0,
        failed: 0,
      },
    });

    expect(store.state()).toBe('ready');
    expect(store.refreshing()).toBe(true);
    expect(store.candidates()).toHaveLength(1);
    expect(store.outcome()?.imported).toBe(1);

    await answer('mcpDirectory:scanImportSources', {
      success: false,
      error: 'RPC timeout: mcpDirectory:scanImportSources',
    });
    expect(store.state()).toBe('ready');
    expect(store.refreshing()).toBe(false);
    expect(store.importing()).toBe(false);
    expect(store.candidates()).toHaveLength(1);
    expect(store.outcome()?.imported).toBe(1);
    expect(store.error()).toBe(MCP_IMPORT_CALL_FAILURE_COPY.scanFailed);
  });

  it('selects only shown, unblocked, new servers with select all', async () => {
    await scanWith({
      ...scanOf(),
      servers: [
        row('fresh'),
        { ...row('changed'), state: 'changed', selectable: false },
        { ...row('imported'), state: 'imported', selectable: false },
        {
          ...row('blocked'),
          selectable: false,
          blockers: [
            {
              code: 'host-variable',
              message: MCP_IMPORT_BLOCKER_COPY['host-variable'],
            },
          ],
        },
      ],
    });

    store.selectAllVisible();
    expect([...store.selected()]).toEqual([row('fresh').id]);

    store.clearSelection();
    store.showAll.set(true);
    store.selectAllVisible();
    expect([...store.selected()]).toEqual([row('fresh').id]);

    // Neither can a single tick select a row the host does not offer.
    for (const key of ['changed', 'imported', 'blocked', 'unknown']) {
      store.toggle(row(key).id);
    }
    expect([...store.selected()]).toEqual([row('fresh').id]);
  });

  it('reads nothing until a scan is asked for, also after a workspace change', () => {
    TestBed.tick();
    scope.switchTo('/work/b');
    TestBed.tick();
    expect(store.state()).toBe('idle');
    expect(pending).toEqual([]);
  });

  it('names each server that was not imported, whatever its status', async () => {
    await scanWith(scanOf('broken', 'edited'));
    store.selectAllVisible();
    void store.importSelected('workspace');
    await answer('mcpDirectory:importCliServers', {
      success: true,
      data: {
        results: [
          { id: row('broken').id, serverKey: '', status: 'failed' },
          // Without copy of its own, the entry gets the fixed one.
          { id: row('edited').id, serverKey: '', status: 'changed' },
        ],
        imported: 0,
        updated: 0,
        unchanged: 0,
        failed: 1,
      },
    });

    expect(store.outcome()?.skipped).toBe(1);
    expect(
      store.outcome()?.issues.map(({ name, message }) => [name, message]),
    ).toEqual([
      ['broken', MCP_IMPORT_ENTRY_FAILURE_COPY],
      ['edited', MCP_IMPORT_ENTRY_CHANGED_COPY],
    ]);
    // Nothing was recorded, so nothing waits for approval.
    expect(store.outcome()?.waitsForApproval).toBe(false);
    // The failure keeps its tick for a retry; the changed server does not.
    expect([...store.selected()]).toEqual([row('broken').id]);
  });

  it('reports a failure without entries as a failed call and keeps the ticks', async () => {
    await scanWith(scanOf('acme'));
    store.toggle(row('acme').id);
    void store.importSelected('workspace');
    await answer('mcpDirectory:importCliServers', {
      success: true,
      data: { results: [], imported: 0, updated: 0, unchanged: 0, failed: 1 },
    });

    expect(store.error()).toBe(MCP_IMPORT_CALL_FAILURE_COPY.importFailed);
    expect(store.outcome()).toBeNull();
    expect(store.importing()).toBe(false);
    expect(store.selected().size).toBe(1);
  });
});

describe('importNeedsApproval', () => {
  const remote: McpImportCandidate = {
    ...row('remote'),
    transport: 'http',
    display: { url: 'https://example.com', envNames: [], headerNames: [] },
  };

  it.each([
    ['a local command', row('local'), true],
    ['a remote server without values', remote, false],
    [
      'a remote server with a header value',
      {
        ...remote,
        display: { ...remote.display, headerNames: ['Authorization'] },
      },
      true,
    ],
    [
      'a remote server with an environment value',
      { ...remote, display: { ...remote.display, envNames: ['TOKEN'] } },
      true,
    ],
  ])('%s', (_name, candidate, expected) => {
    expect(importNeedsApproval(candidate)).toBe(expected);
  });
});

describe('addWithinLimit', () => {
  it('adds every id below the limit', () => {
    expect(addWithinLimit(new Set(), ['a', 'b'], 3)).toEqual({
      next: new Set(['a', 'b']),
      capped: false,
    });
  });

  it('stops at the limit and reports what was left out', () => {
    expect(addWithinLimit(new Set(['a']), ['b', 'c', 'd'], 2)).toEqual({
      next: new Set(['a', 'b']),
      capped: true,
    });
  });

  it('does not count an id that is already selected', () => {
    expect(addWithinLimit(new Set(['a']), ['a', 'b'], 2)).toEqual({
      next: new Set(['a', 'b']),
      capped: false,
    });
  });

  it('defaults to the RPC limit', () => {
    const ids = Array.from(
      { length: MCP_IMPORT_MAX_SERVERS + 1 },
      (_, index) => `id-${index}`,
    );
    const { next, capped } = addWithinLimit(new Set(), ids);
    expect(next.size).toBe(MCP_IMPORT_MAX_SERVERS);
    expect(capped).toBe(true);
  });
});
