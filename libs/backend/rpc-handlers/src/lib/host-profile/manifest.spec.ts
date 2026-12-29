jest.mock('@ptah-extension/workspace-intelligence', () =>
  require('../../test-utils/heavy-module-mocks').workspaceIntelligenceMock(),
);

jest.mock('@ptah-extension/memory-curator', () => ({
  ...jest.requireActual('@ptah-extension/memory-curator'),
  deriveWorkspaceFingerprint: jest.fn(),
}));

import 'reflect-metadata';
import {
  MACHINES_RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_METHOD_NAMES,
  REMOTE_ACCESS_RPC_PREFIX,
  PROVIDER_ACCOUNT_RPC_METHOD_NAMES,
  RPC_METHOD_NAMES,
} from '@ptah-extension/shared';
import { RPC_HANDLER_MANIFEST, assertManifestInvariants } from './manifest';
import type { HostCapabilities } from './capabilities';
import { capabilities, type HostProfile } from './host-profile';
import { deriveRpcSurface } from './register-rpc-surface';
import { ProviderAccountRpcHandlers } from '../handlers/provider-account-rpc.handlers';

function surfaceFor(
  caps: HostCapabilities,
  host: HostProfile['host'] = 'electron',
) {
  return deriveRpcSurface({
    host,
    platform: host === 'electron' || host === 'vscode' ? host : 'cli',
    capabilities: caps,
    hostHandlers: {},
    wiring: {
      worktree: false,
      persistCliSession: false,
      sdkSessionIdLookup: false,
      sessionMetadataEvents: false,
    },
    assertOnDrift: false,
  });
}

describe('provider account RPC manifest (TASK_2026_712 D30)', () => {
  const accountMethods: string[] = [
    ...PROVIDER_ACCOUNT_RPC_METHOD_NAMES,
  ].sort();

  it('gates exactly the account methods behind providerAccounts', () => {
    const entry = RPC_HANDLER_MANIFEST.find(
      (candidate) => candidate.key === 'providerAccounts',
    );
    expect(entry?.requires).toEqual(['providerAccounts']);
    expect(entry?.handler).toBe(ProviderAccountRpcHandlers);
    expect([...(entry?.methods ?? [])].sort()).toEqual(accountMethods);
  });

  it('keeps every account method in the RPC registry', () => {
    expect(RPC_METHOD_NAMES).toEqual(expect.arrayContaining(accountMethods));
  });

  it('serves the account methods only when providerAccounts is on', () => {
    const off = surfaceFor(capabilities({}));
    expect(off.excluded).toEqual(expect.arrayContaining(accountMethods));
    expect(off.registered.filter((m) => accountMethods.includes(m))).toEqual(
      [],
    );

    const on = surfaceFor(capabilities({ providerAccounts: true }));
    expect(on.registered).toEqual(expect.arrayContaining(accountMethods));
    expect(on.excluded.filter((m) => accountMethods.includes(m))).toEqual([]);
  });
});

it('assigns Pi settings to one opt-in host handler', () => {
  expect(
    RPC_HANDLER_MANIFEST.filter((entry) =>
      entry.methods.some((method) => method === 'provider:piSettings'),
    ),
  ).toEqual([
    {
      key: 'host.piSettings',
      methods: ['provider:piSettings'],
      requires: ['piSettings'],
    },
  ]);
  expect(surfaceFor(capabilities({})).excluded).toContain(
    'provider:piSettings',
  );
  expect(surfaceFor(capabilities({ piSettings: true })).registered).toContain(
    'provider:piSettings',
  );
});

describe('remote machines RPC manifest', () => {
  const methods = [...MACHINES_RPC_METHOD_NAMES].sort();

  it('gates exactly the shared machine methods behind remoteMachines', () => {
    const entry = RPC_HANDLER_MANIFEST.find(
      (candidate) => candidate.key === 'host.remoteMachines',
    );
    expect(entry?.requires).toEqual(['remoteMachines']);
    expect(entry?.methods).toEqual(MACHINES_RPC_METHOD_NAMES);
    expect(
      RPC_METHOD_NAMES.filter((method) =>
        method.startsWith('machines:'),
      ).sort(),
    ).toEqual(methods);
  });

  it('serves every machine method with remoteMachines enabled on Electron', () => {
    const { registered, excluded } = surfaceFor(
      capabilities({ remoteMachines: true }),
    );
    expect(
      registered.filter((method) => method.startsWith('machines:')),
    ).toEqual(methods);
    expect(excluded.filter((method) => method.startsWith('machines:'))).toEqual(
      [],
    );
  });

  it.each(['cli', 'tui'] as const)(
    'excludes every machine method on %s with remoteMachines disabled',
    (host) => {
      const { registered, excluded } = surfaceFor(
        capabilities({ remoteMachines: false }),
        host,
      );
      expect(
        registered.filter((method) => method.startsWith('machines:')),
      ).toEqual([]);
      expect(
        excluded.filter((method) => method.startsWith('machines:')),
      ).toEqual(methods);
    },
  );
});

describe('remote browser administration RPC manifest', () => {
  const methods = [...REMOTE_ACCESS_RPC_METHOD_NAMES].sort();
  const isAdmin = (method: string) =>
    method.startsWith(REMOTE_ACCESS_RPC_PREFIX);

  it('gates the entire admin namespace behind the host capability', () => {
    expect(
      RPC_HANDLER_MANIFEST.find((entry) => entry.key === 'host.remoteAccess'),
    ).toEqual({
      key: 'host.remoteAccess',
      methods: REMOTE_ACCESS_RPC_METHOD_NAMES,
      requires: ['remoteAccess'],
    });
    expect(RPC_METHOD_NAMES.filter(isAdmin).sort()).toEqual(methods);
    const surface = surfaceFor(capabilities({ remoteAccess: true }));
    expect(surface.registered.filter(isAdmin)).toEqual(methods);
  });

  it.each(['electron', 'vscode', 'cli', 'tui', 'worker'] as const)(
    'leaves all admin methods unregistered by default on %s',
    (host) => {
      const surface = surfaceFor(capabilities({}), host);
      expect(surface.registered.filter(isAdmin)).toEqual([]);
      expect(surface.excluded.filter(isAdmin)).toEqual(methods);
    },
  );
});

const generationMethods = [
  'enhancedPrompts:cancel',
  'enhancedPrompts:getRunState',
  'wizard:get-generation-run-state',
];

describe('generation RPC manifest', () => {
  it('claims every registry method exactly once', () => {
    expect(() => assertManifestInvariants(RPC_METHOD_NAMES)).not.toThrow();
  });

  it.each(['vscode', 'electron', 'cli', 'tui'] as const)(
    '%s serves all generation methods alongside its existing methods',
    (host) => {
      const profile: HostProfile = {
        host,
        platform:
          host === 'vscode'
            ? 'vscode'
            : host === 'electron'
              ? 'electron'
              : 'cli',
        capabilities: capabilities({}),
        hostHandlers: {},
        wiring: {
          worktree: false,
          persistCliSession: false,
          sdkSessionIdLookup: false,
          sessionMetadataEvents: false,
        },
        assertOnDrift: false,
      };
      const registered = deriveRpcSurface(profile).registered;
      expect(registered).toEqual(
        expect.arrayContaining([
          'enhancedPrompts:runWizard',
          'wizard:submit-selection',
          ...generationMethods,
        ]),
      );
      expect(RPC_HANDLER_MANIFEST.flatMap((entry) => entry.methods)).toEqual(
        expect.arrayContaining(generationMethods),
      );
    },
  );
});
