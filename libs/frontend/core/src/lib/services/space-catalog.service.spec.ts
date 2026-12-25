import { TestBed } from '@angular/core/testing';
import type {
  SpaceConnection,
  SpaceListItem,
  SpaceManifestSnapshot,
} from '@ptah-extension/shared';
import { ClaudeRpcService, RpcResult } from './claude-rpc.service';
import {
  extractSpaceCount,
  extractSpaceIconName,
  isDevelopmentSpaceUrl,
  resolveSpaceLocalizedTitle,
  SpaceCatalogService,
} from './space-catalog.service';
import { VSCodeService } from './vscode.service';

const SAMPLE_MANIFEST: SpaceManifestSnapshot = {
  version: 1,
  title: { en: 'Sample dashboard', ar: 'لوحة نموذجية' },
  home: '/overview',
  menu: [
    {
      id: 'main',
      label: { en: 'Main' },
      items: [
        {
          id: 'overview',
          path: '/overview',
          label: { en: 'Overview' },
          icon: 'layout-dashboard',
        },
        {
          id: 'records',
          path: '/records',
          label: { en: 'Records' },
          icon: 'list',
          count: 2,
        },
      ],
    },
  ],
};

function makeSpaceItem(overrides: Partial<SpaceListItem> = {}): SpaceListItem {
  return {
    spaceId: 'conn-1:open_dashboard',
    connectionId: 'conn-1',
    connectionName: 'Sample',
    host: 'a'.repeat(26),
    spaceKey: 'b'.repeat(16),
    launchToolName: 'open_dashboard',
    manifestToolName: 'dashboard_manifest',
    resourceUri: 'ui://sample/dashboard',
    manifest: SAMPLE_MANIFEST,
    manifestWarning: null,
    lastPath: null,
    state: 'connected',
    ...overrides,
  };
}

describe('SpaceCatalogService helpers', () => {
  it('identifies loopback HTTP development URLs only', () => {
    expect(isDevelopmentSpaceUrl('http://127.0.0.1:4123/mcp')).toBe(true);
    expect(isDevelopmentSpaceUrl('http://localhost:8080/mcp')).toBe(true);
    expect(isDevelopmentSpaceUrl('http://[::1]:3000/mcp')).toBe(true);
    expect(isDevelopmentSpaceUrl('https://127.0.0.1:4123/mcp')).toBe(false);
    expect(isDevelopmentSpaceUrl('https://app.example.com/mcp')).toBe(false);
    expect(isDevelopmentSpaceUrl('not-a-url')).toBe(false);
  });

  it('resolves localized titles with exact -> language -> en -> first -> fallback order', () => {
    expect(
      resolveSpaceLocalizedTitle(SAMPLE_MANIFEST, 'Fallback', 'ar-EG'),
    ).toBe('لوحة نموذجية');
    expect(resolveSpaceLocalizedTitle(SAMPLE_MANIFEST, 'Fallback', 'fr')).toBe(
      'Sample dashboard',
    );
    expect(resolveSpaceLocalizedTitle(null, 'Fallback', 'en')).toBe('Fallback');
    expect(resolveSpaceLocalizedTitle(null, '', 'en')).toBe('Space');
  });

  it('extracts home item icon or first menu icon', () => {
    expect(extractSpaceIconName(SAMPLE_MANIFEST)).toBe('layout-dashboard');
    expect(extractSpaceIconName(null)).toBeUndefined();
  });

  it('handles explicit zero, missing counts, and offline state correctly', () => {
    expect(extractSpaceCount(SAMPLE_MANIFEST, 'connected')).toBe(2);
    expect(extractSpaceCount(SAMPLE_MANIFEST, 'offline')).toBeUndefined();

    const zeroManifest: SpaceManifestSnapshot = {
      ...SAMPLE_MANIFEST,
      menu: [
        {
          id: 'main',
          label: { en: 'Main' },
          items: [
            {
              id: 'records',
              path: '/records',
              label: { en: 'Records' },
              count: 0,
            },
          ],
        },
      ],
    };
    expect(extractSpaceCount(zeroManifest, 'connected')).toBe(0);
    expect(extractSpaceCount(zeroManifest, 'offline')).toBeUndefined();

    const noCountManifest: SpaceManifestSnapshot = {
      ...SAMPLE_MANIFEST,
      menu: [
        {
          id: 'main',
          label: { en: 'Main' },
          items: [
            { id: 'overview', path: '/overview', label: { en: 'Overview' } },
          ],
        },
      ],
    };
    expect(extractSpaceCount(noCountManifest, 'connected')).toBeUndefined();
  });
});

describe('SpaceCatalogService', () => {
  function setup(
    options: {
      isElectron?: boolean;
      isRemoteClient?: boolean;
      callImpl?: jest.Mock;
    } = {},
  ) {
    const rpcCall =
      options.callImpl ?? jest.fn(async () => new RpcResult(true, {}));
    TestBed.configureTestingModule({
      providers: [
        SpaceCatalogService,
        { provide: ClaudeRpcService, useValue: { call: rpcCall } },
        {
          provide: VSCodeService,
          useValue: {
            isElectron: options.isElectron ?? true,
            isRemoteClient: options.isRemoteClient ?? false,
          },
        },
      ],
    });
    return {
      service: TestBed.inject(SpaceCatalogService),
      rpcCall,
    };
  }

  afterEach(() => TestBed.resetTestingModule());

  it('loads connections and spaces on desktop Electron and marks loopback dev servers', async () => {
    const connections: SpaceConnection[] = [
      {
        id: 'conn-1',
        name: 'Sample',
        serverUrl: 'http://127.0.0.1:4123/mcp',
        createdAt: 1,
        keyState: 'set',
      },
    ];
    const rpcCall = jest.fn(async (method: string) => {
      if (method === 'space:listConnections') {
        return new RpcResult(true, { connections });
      }
      if (method === 'space:list') {
        return new RpcResult(true, {
          spaces: [makeSpaceItem()],
          connections: [{ connectionId: 'conn-1', state: 'connected' }],
        });
      }
      return new RpcResult(false, undefined, 'unexpected');
    });

    const { service } = setup({ callImpl: rpcCall });
    await service.refresh('en');

    expect(service.connections()).toEqual(connections);
    expect(service.spaces()).toEqual([
      expect.objectContaining({
        spaceId: 'conn-1:open_dashboard',
        title: 'Sample dashboard',
        iconName: 'layout-dashboard',
        count: 2,
        isDevelopment: true,
        state: 'connected',
      }),
    ]);
  });

  it('refuses RPCs on VS Code and remote browser clients', async () => {
    const vscode = setup({ isElectron: false, isRemoteClient: false });
    await vscode.service.refresh('en');
    expect(vscode.rpcCall).not.toHaveBeenCalled();
    expect(vscode.service.spaces()).toEqual([]);
    TestBed.resetTestingModule();

    const remote = setup({ isElectron: true, isRemoteClient: true });
    await remote.service.refresh('en');
    expect(remote.rpcCall).not.toHaveBeenCalled();
    expect(remote.service.spaces()).toEqual([]);
  });

  it('refreshes immediately after saveConnection and removeConnection succeed', async () => {
    let stored: SpaceConnection[] = [];
    const rpcCall = jest.fn(async (method: string) => {
      if (method === 'space:saveConnection') {
        const created: SpaceConnection = {
          id: 'conn-1',
          name: 'Sample',
          serverUrl: 'https://app.example.com/mcp',
          createdAt: 1,
          keyState: 'set',
        };
        stored = [created];
        return new RpcResult(true, { ok: true, connection: created });
      }
      if (method === 'space:removeConnection') {
        stored = [];
        return new RpcResult(true, { ok: true, warning: null });
      }
      if (method === 'space:listConnections') {
        return new RpcResult(true, { connections: stored });
      }
      if (method === 'space:list') {
        return new RpcResult(true, {
          spaces: stored.length ? [makeSpaceItem()] : [],
          connections: [],
        });
      }
      return new RpcResult(false, undefined, 'unexpected');
    });

    const { service } = setup({ callImpl: rpcCall });
    const saved = await service.saveConnection({
      name: 'Sample',
      serverUrl: 'https://app.example.com/mcp',
      key: 'secret-key',
    });
    expect(saved.ok).toBe(true);
    // Connection is applied locally without waiting for discovery.
    expect(service.connections()).toHaveLength(1);
    // Flush background discovery refresh.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(service.spaces()).toHaveLength(1);
    expect(service.spaces()[0].isDevelopment).toBe(false);

    const removed = await service.removeConnection('conn-1');
    expect(removed).toEqual({ ok: true, warning: null });
    // Removal prunes cached connections and spaces immediately without blocking on discovery.
    expect(service.connections()).toEqual([]);
    expect(service.spaces()).toEqual([]);
  });

  it('prunes removed connection spaces even when space:list discovery fails', async () => {
    const connA: SpaceConnection = {
      id: 'conn-1',
      name: 'Alpha',
      serverUrl: 'https://alpha.example.com/mcp',
      createdAt: 1,
      keyState: 'set',
    };
    const connB: SpaceConnection = {
      id: 'conn-2',
      name: 'Beta',
      serverUrl: 'https://beta.example.com/mcp',
      createdAt: 2,
      keyState: 'set',
    };
    let connections: SpaceConnection[] = [connA, connB];
    let failList = false;
    const rpcCall = jest.fn(async (method: string) => {
      if (method === 'space:listConnections') {
        return new RpcResult(true, { connections });
      }
      if (method === 'space:list') {
        if (failList) return new RpcResult(false, undefined, 'offline');
        return new RpcResult(true, {
          spaces: [
            makeSpaceItem({ spaceId: 'sp-a', connectionId: 'conn-1' }),
            makeSpaceItem({ spaceId: 'sp-b', connectionId: 'conn-2' }),
          ],
          connections: [],
        });
      }
      return new RpcResult(false, undefined, 'unexpected');
    });

    const { service } = setup({ callImpl: rpcCall });
    await service.refresh('en');
    expect(service.spaces().map((s) => s.spaceId)).toEqual(['sp-a', 'sp-b']);

    connections = [connA];
    failList = true;
    await service.refresh('en');
    expect(service.spaces().map((s) => s.spaceId)).toEqual(['sp-a']);
  });
});
