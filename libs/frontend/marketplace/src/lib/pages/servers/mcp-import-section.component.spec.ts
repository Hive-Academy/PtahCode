/**
 * McpImportSectionComponent (issue #1503) — the Marketplace Import section.
 *
 * Built on the REAL `McpImportStore` and the real installed inventory with an
 * RPC spy, so the params the host receives are the ones production sends.
 * The list is the feature's contract: source, transport, duplicate and blocker
 * per found server, already-imported rows hidden on re-scan, and an import that
 * names ids and a scope (never a config).
 */

import { signal } from '@angular/core';
import { TestBed, type ComponentFixture } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import {
  ClaudeRpcService,
  CommandDiscoveryFacade,
  PluginCatalogService,
  WorkspaceScopeService,
} from '@ptah-extension/core';
import { TabManagerService } from '@ptah-extension/chat-state';
import {
  MCP_IMPORT_CALL_FAILURE_COPY,
  MCP_IMPORT_MAX_SERVERS,
  type McpImportCandidate,
  type McpImportScanResult,
  type McpImportServersResult,
} from '@ptah-extension/shared';

import { MarketplaceInventoryStore } from '../../data/marketplace-inventory.store';
import { CapabilityTogglesStore } from '../../data/capability-toggles.store';
import { McpImportSectionComponent } from './mcp-import-section.component';

function ok<T>(data: T) {
  return { success: true, data, error: undefined, isSuccess: () => true };
}

function failed(error: string) {
  return { success: false, data: undefined, error, isSuccess: () => false };
}

interface RpcCall {
  readonly method: string;
  readonly params: unknown;
}

const candidate = (
  overrides: Partial<McpImportCandidate> = {},
): McpImportCandidate => ({
  id: 'claude:/home/me/.claude.json#acme',
  serverKey: 'acme',
  provider: 'claude',
  sourceId: 'claude:/home/me/.claude.json',
  configPath: '/home/me/.claude.json',
  transport: 'stdio',
  config: { type: 'stdio', command: 'npx', env: { ACME_TOKEN: '' } },
  state: 'new',
  duplicatesOf: [],
  blockers: [],
  selectable: true,
  ...overrides,
});

const scanResult = (servers: McpImportCandidate[]): McpImportScanResult => ({
  sources: [
    {
      id: 'claude:/home/me/.claude.json',
      provider: 'claude',
      configPath: '/home/me/.claude.json',
      status: 'ok',
      serverCount: servers.length,
    },
  ],
  servers,
  empty: false,
});

describe('McpImportSectionComponent', () => {
  let fixture: ComponentFixture<McpImportSectionComponent>;
  let calls: RpcCall[];
  let scanPayload: McpImportScanResult;
  let scanError: string | null;
  let importPayload: McpImportServersResult;
  let importError: string | null;
  let capabilityReload: jest.Mock;
  /** When set, the next scans wait for it. */
  let scanGate: Promise<void> | null;

  beforeEach(() => {
    calls = [];
    capabilityReload = jest.fn();
    scanPayload = scanResult([candidate()]);
    scanError = null;
    scanGate = null;
    importPayload = {
      results: [
        {
          id: 'claude:/home/me/.claude.json#acme',
          serverKey: 'acme',
          status: 'imported',
        },
      ],
      imported: 1,
      updated: 0,
      unchanged: 0,
      failed: 0,
    };
    importError = null;

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        MarketplaceInventoryStore,
        {
          provide: ClaudeRpcService,
          useValue: {
            call: jest.fn((method: string, params?: unknown) => {
              calls.push({ method, params });
              switch (method) {
                case 'mcpDirectory:listInstalled':
                  return Promise.resolve(ok({ servers: [] }));
                case 'mcpDirectory:scanImportSources':
                  return (scanGate ?? Promise.resolve()).then(() =>
                    scanError === null ? ok(scanPayload) : failed(scanError),
                  );
                case 'mcpDirectory:importCliServers':
                  return Promise.resolve(
                    importError === null
                      ? ok(importPayload)
                      : failed(importError),
                  );
                default:
                  return Promise.resolve(failed(`unexpected ${method}`));
              }
            }),
          },
        },
        {
          provide: PluginCatalogService,
          useValue: {
            ensureLoaded: jest.fn(),
            refresh: jest.fn(),
            enabledPlugins: signal([]).asReadonly(),
            error: signal<string | null>(null).asReadonly(),
          },
        },
        {
          provide: CommandDiscoveryFacade,
          useValue: { clearCache: jest.fn() },
        },
        { provide: TabManagerService, useValue: { tabs: signal([]) } },
        {
          provide: CapabilityTogglesStore,
          useValue: { reload: capabilityReload },
        },
      ],
    });
    TestBed.inject(WorkspaceScopeService).switchTo('F:/workspace');
  });

  afterEach(() => {
    TestBed.resetTestingModule();
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 4; i += 1) {
      fixture.detectChanges();
      await fixture.whenStable();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    fixture.detectChanges();
  };

  const mount = async (): Promise<void> => {
    fixture = TestBed.createComponent(McpImportSectionComponent);
    await settle();
  };

  const scan = async (): Promise<void> => {
    const trigger = button('mcp-import-scan') ?? button('mcp-import-rescan');
    trigger?.click();
    await settle();
  };

  const root = (): HTMLElement => fixture.nativeElement as HTMLElement;
  const rows = (): HTMLElement[] =>
    Array.from(root().querySelectorAll('[data-testid="mcp-import-row"]'));
  const textsOf = (testId: string): string[] =>
    Array.from(root().querySelectorAll(`[data-testid="${testId}"]`)).map(
      (el) => el.textContent?.trim() ?? '',
    );
  const button = (testId: string): HTMLButtonElement | null =>
    root().querySelector<HTMLButtonElement>(`[data-testid="${testId}"]`);
  const checkbox = (index = 0): HTMLInputElement | null =>
    root().querySelectorAll<HTMLInputElement>(
      '[data-testid="mcp-import-check"]',
    )[index] ?? null;

  it('scans on request and lists source, transport, duplicate and blocker', async () => {
    scanPayload = scanResult([
      candidate({
        duplicatesOf: ['acme-other'],
      }),
      candidate({
        id: 'codex:/home/me/.codex/config.toml#blocked',
        serverKey: 'blocked',
        provider: 'codex',
        sourceId: 'codex:/home/me/.codex/config.toml',
        configPath: '/home/me/.codex/config.toml',
        transport: 'http',
        config: { type: 'http', url: 'https://blocked.example.com/mcp' },
        selectable: false,
        blockers: [
          {
            code: 'unset-env',
            message:
              'Uses environment variables that are not set on this computer.',
            variables: ['MISSING_TOKEN'],
          },
        ],
      }),
    ]);
    await mount();
    // Nothing is read before the user asks for it.
    expect(
      calls.some((call) => call.method === 'mcpDirectory:scanImportSources'),
    ).toBe(false);

    await scan();

    expect(rows()).toHaveLength(2);
    expect(textsOf('mcp-import-transport')).toEqual(['Local command', 'HTTP']);
    expect(textsOf('mcp-import-origin')).toEqual([
      'Claude Code · /home/me/.claude.json',
      'Codex · /home/me/.codex/config.toml',
    ]);
    expect(textsOf('mcp-import-duplicate')).toEqual([
      'Already in Ptah: acme-other',
    ]);
    expect(textsOf('mcp-import-blocker')).toEqual([
      'Uses environment variables that are not set on this computer.',
    ]);
    expect(textsOf('mcp-import-blocker-variables')).toEqual([
      '(MISSING_TOKEN)',
    ]);
    expect(checkbox(1)?.disabled).toBe(true);
  });

  it('hides already imported servers on re-scan until asked to show them', async () => {
    scanPayload = scanResult([
      candidate(),
      candidate({
        id: 'cursor:/home/me/.cursor/mcp.json#old',
        serverKey: 'old',
        provider: 'cursor',
        state: 'imported',
        selectable: false,
      }),
    ]);
    await mount();
    await scan();

    expect(rows()).toHaveLength(1);
    expect(rows()[0].getAttribute('data-server-key')).toBe('acme');

    button('mcp-import-show-all')?.click();
    await settle();
    expect(rows()).toHaveLength(2);
    expect(textsOf('mcp-import-state')).toEqual(['Already imported']);
  });

  it('imports the ticked ids in the chosen scope and reports the outcome', async () => {
    await mount();
    await scan();
    checkbox()?.click();
    await settle();

    button('mcp-import-import')?.click();
    await settle();

    const importCall = calls.find(
      (call) => call.method === 'mcpDirectory:importCliServers',
    );
    expect(importCall?.params).toEqual({
      ids: ['claude:/home/me/.claude.json#acme'],
      scope: 'workspace',
    });
    expect(textsOf('mcp-import-outcome')).toEqual(['1 imported']);
    // The capability snapshot is refreshed, or the new server has no toggle.
    expect(capabilityReload).toHaveBeenCalled();
  });

  it('forces the global scope when no folder is open', async () => {
    TestBed.inject(WorkspaceScopeService).switchTo(null);
    await mount();
    await scan();

    const workspaceRadio = root().querySelector<HTMLInputElement>(
      '[data-testid="mcp-import-scope-workspace"]',
    );
    expect(workspaceRadio?.disabled).toBe(true);
    expect(textsOf('mcp-import-scope-hint')).toEqual([
      MCP_IMPORT_CALL_FAILURE_COPY.noWorkspace,
    ]);
    expect(workspaceRadio?.getAttribute('aria-describedby')).toBe(
      'mcp-import-scope-hint',
    );
    checkbox()?.click();
    await settle();
    button('mcp-import-import')?.click();
    await settle();

    const importCall = calls.find(
      (call) => call.method === 'mcpDirectory:importCliServers',
    );
    expect(importCall?.params).toMatchObject({ scope: 'global' });
  });

  it('shows fixed copy when the scan fails, and retries', async () => {
    scanError = MCP_IMPORT_CALL_FAILURE_COPY.scanFailed;
    await mount();
    await scan();

    expect(textsOf('mcp-import-error-copy')).toEqual([
      MCP_IMPORT_CALL_FAILURE_COPY.scanFailed,
    ]);
    expect(rows()).toHaveLength(0);

    scanError = null;
    button('mcp-import-retry')?.click();
    await settle();
    expect(rows()).toHaveLength(1);
  });

  it('keeps the list and the outcome on screen while it re-scans', async () => {
    await mount();
    await scan();
    checkbox()?.click();
    await settle();

    let release: () => void = () => undefined;
    scanGate = new Promise((resolve) => (release = resolve));
    button('mcp-import-import')?.click();
    await settle();

    expect(root().querySelector('[data-testid="mcp-import-loading"]')).toBe(
      null,
    );
    expect(rows()).toHaveLength(1);
    expect(textsOf('mcp-import-outcome')).toEqual(['1 imported']);
    expect(button('mcp-import-rescan')?.getAttribute('aria-busy')).toBe('true');

    scanError = 'RPC timeout';
    release();
    await settle();
    expect(rows()).toHaveLength(1);
    expect(textsOf('mcp-import-outcome')).toEqual(['1 imported']);
    expect(textsOf('mcp-import-import-error')).toEqual([
      MCP_IMPORT_CALL_FAILURE_COPY.scanFailed,
    ]);
  });

  it('offers a new scan after the workspace changed during one', async () => {
    let release: () => void = () => undefined;
    scanGate = new Promise((resolve) => (release = resolve));
    await mount();
    await scan();
    expect(root().querySelector('[data-testid="mcp-import-loading"]')).not.toBe(
      null,
    );

    TestBed.inject(WorkspaceScopeService).switchTo('F:/other');
    release();
    await settle();

    expect(root().querySelector('[data-testid="mcp-import-loading"]')).toBe(
      null,
    );
    expect(button('mcp-import-scan')).not.toBe(null);
  });

  it('unticks the box of a server past the limit and says why', async () => {
    scanPayload = scanResult(
      Array.from({ length: MCP_IMPORT_MAX_SERVERS + 1 }, (_, index) =>
        candidate({ id: `id-${index}`, serverKey: `server-${index}` }),
      ),
    );
    await mount();
    await scan();
    button('mcp-import-select-all')?.click();
    await settle();
    const last = checkbox(MCP_IMPORT_MAX_SERVERS);
    expect(last?.checked).toBe(false);

    last?.click();
    await settle();

    expect(last?.checked).toBe(false);
    expect(button('mcp-import-import')?.textContent).toContain(
      `(${MCP_IMPORT_MAX_SERVERS})`,
    );
    expect(textsOf('mcp-import-limit')[0]).toContain(
      `up to ${MCP_IMPORT_MAX_SERVERS} servers`,
    );

    checkbox(0)?.click();
    await settle();
    expect(textsOf('mcp-import-limit')).toEqual(['']);
    last?.click();
    await settle();
    expect(last?.checked).toBe(true);
  });

  it('tells no files, no servers and nothing new apart', async () => {
    scanPayload = { sources: [], servers: [], empty: true };
    await mount();
    await scan();
    expect(textsOf('mcp-import-empty')).toEqual([
      'No MCP config files found for your CLIs.',
    ]);
    expect(button('mcp-import-import')).toBe(null);

    scanPayload = scanResult([]);
    await scan();
    expect(textsOf('mcp-import-empty')).toEqual([
      'No MCP servers found in the config files of your CLIs.',
    ]);

    scanPayload = scanResult([
      candidate({ state: 'imported', selectable: false }),
    ]);
    await scan();
    expect(textsOf('mcp-import-empty')).toEqual(['Nothing new to import.']);
  });

  it('lists the servers an import did not take', async () => {
    importPayload = {
      results: [
        {
          id: 'claude:/home/me/.claude.json#acme',
          serverKey: '',
          status: 'failed',
          error: 'Ptah could not save this server.',
        },
      ],
      imported: 0,
      updated: 0,
      unchanged: 0,
      failed: 1,
    };
    await mount();
    await scan();
    checkbox()?.click();
    await settle();
    button('mcp-import-import')?.click();
    await settle();

    expect(textsOf('mcp-import-outcome')).toEqual(['1 failed']);
    expect(textsOf('mcp-import-issue')).toEqual([
      'acme: Ptah could not save this server.',
    ]);
  });

  it('never renders a config value of a found server', async () => {
    const secret = 'SECRET_VALUE_123';
    scanPayload = scanResult([
      candidate({
        config: {
          type: 'stdio',
          command: `run-${secret}`,
          args: [`--token=${secret}`],
          env: { ACME_TOKEN: secret },
        },
      }),
      candidate({
        id: 'claude:/home/me/.claude.json#remote',
        serverKey: 'remote',
        transport: 'http',
        config: {
          type: 'http',
          url: `https://user:${secret}@example.com/mcp?key=${secret}`,
          headers: { Authorization: `Bearer ${secret}` },
        },
      }),
    ]);
    await mount();
    await scan();
    expect(rows()).toHaveLength(2);
    // The markup covers attributes such as a title as well as the text.
    expect(root().innerHTML).not.toContain(secret);

    checkbox()?.click();
    await settle();
    button('mcp-import-import')?.click();
    await settle();
    expect(textsOf('mcp-import-outcome')).toEqual(['1 imported']);
    expect(root().innerHTML).not.toContain(secret);
  });
});
