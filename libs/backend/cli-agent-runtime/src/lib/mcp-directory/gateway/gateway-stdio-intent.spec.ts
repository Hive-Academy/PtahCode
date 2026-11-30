/**
 * End to end from a workspace-scoped install to the first `tools/list`: the
 * real `McpInstallService.install` (what `ptah_harness_install_mcp_server` and
 * the `mcp:install` RPC both call) over a temp `mcp-installed.json`, the real
 * capability policy model (`listDeclarations` -> `mcpRows` ->
 * `toEffectiveSet`), a real `GatewayServerSources` and a real `McpGateway`.
 * Only the stdio process is faked.
 *
 * Regression: a workspace-scoped intent row carries scope `workspace`, so
 * `defaultEnabled` gave it the repository-only default (OFF). The policy
 * denied the server and the gateway dropped it silently, so it was never
 * listed or spawned.
 *
 * The first group installs as the MARKETPLACE does (`provenance: 'user'`).
 * The second group installs as an AGENT does (#1506) and proves the process
 * starts only after the user allows the command.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { gatewayScopeFromBinding } from '@ptah-extension/platform-core';
import {
  HARNESS_DEFAULT_MCP_TARGETS,
  mcpStdioApprovalFingerprint,
  type EffectiveCapabilitySet,
  type McpServerConfig,
} from '@ptah-extension/shared';
import {
  McpIntentStore,
  isMcpIntentServable,
} from '@ptah-extension/harness-sync';
import {
  EMPTY_CATALOG,
  mcpRows,
  toEffectiveSet,
} from '../../capabilities/capability-policy-model';
import { McpInstallService } from '../mcp-install.service';
import { McpGateway } from './mcp-gateway.service';
import { GatewayServerSources } from './server-sources';
import type {
  StdioClientOptions,
  StdioUpstreamClient,
} from './stdio-server-host';

describe('workspace-scoped stdio install through the gateway', () => {
  let home: string;
  let root: string;
  let intentPath: string;

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'gw-stdio-home-'));
    root = mkdtempSync(join(tmpdir(), 'gw-stdio-ws-'));
    mkdirSync(join(root, '.ptah'));
    mkdirSync(join(home, '.ptah'));
    intentPath = join(home, '.ptah', 'mcp-installed.json');
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  const config: McpServerConfig = {
    type: 'stdio',
    command: 'node',
    args: ['server.js', 'D:/projects/PtahCode', 'log.txt'],
  };

  function fakeHost(): {
    createClient: jest.Mock<StdioUpstreamClient, [StdioClientOptions]>;
    dispose: jest.Mock<Promise<void>, []>;
    listTools: jest.Mock;
  } {
    const listTools = jest.fn(async () => [
      { name: 'echo', description: 'echo', inputSchema: { type: 'object' } },
    ]);
    const createClient = jest.fn(
      (_options: StdioClientOptions) =>
        ({
          connect: jest.fn(async () => undefined),
          listTools,
          callTool: jest.fn(async () => ({ content: [] })),
          close: jest.fn(async () => undefined),
          stderrTail: () => [],
          running: true,
        }) as unknown as StdioUpstreamClient,
    );
    return {
      createClient,
      dispose: jest.fn(async () => undefined),
      listTools,
    };
  }

  /** The resolver's policy path without its I/O: declarations -> rows -> set. */
  function policyFrom(installer: McpInstallService) {
    return {
      resolve: async (cwd: string): Promise<EffectiveCapabilitySet> => {
        const inventory = await installer.listDeclarations(cwd);
        const mcp = mcpRows(inventory, [], [], {}, new Set());
        return toEffectiveSet({
          ctx: {
            physicalRoot: cwd,
            policyKey: cwd,
            wsKey: cwd,
            stateRoot: cwd,
          },
          reasons: [],
          mcp,
          plugins: [],
          skills: [],
          catalog: EMPTY_CATALOG,
          pluginPolicy: null,
        });
      },
    };
  }

  it.each([
    'explicit Claude target',
    'legacy Claude and VS Code intent',
    'fresh default install',
  ] as const)(
    'serves the workspace connector for a %s',
    async (source) => {
      const store = new McpIntentStore(intentPath);
      const options = {
        homeDir: home,
        mainCheckoutRoot: () => null,
        provenance: 'user' as const,
      };
      const installer = new McpInstallService(null, store, options);
      const targets = {
        'explicit Claude target': ['claude'],
        'legacy Claude and VS Code intent': ['claude', 'vscode'],
        'fresh default install': HARNESS_DEFAULT_MCP_TARGETS,
      } as const;
      const results = await installer.install(
        'stdiocheck',
        'stdiocheck',
        config,
        [...targets[source]],
        root,
        'workspace',
      );
      expect(results.every((result) => result.success)).toBe(true);

      const file = JSON.parse(readFileSync(intentPath, 'utf-8'));
      expect(file.version).toBe(2);
      expect(file.servers.stdiocheck.global).toBeUndefined();
      const buckets = Object.values(file.servers.stdiocheck.workspaces);
      expect(buckets).toEqual([{ root, targets: targets[source], config }]);

      const intents = source === 'legacy Claude and VS Code intent'
        ? new McpIntentStore(intentPath)
        : store;
      const capabilities = policyFrom(new McpInstallService(null, intents, options));
      const policy = await capabilities.resolve(root);
      expect(policy.status).toBe('verified');
      expect(policy.deniedMcpServers).not.toContain('stdiocheck');

      const sources = new GatewayServerSources({
        intents,
        capabilities,
        ...options,
        claudeConfigDir: join(home, '.claude'),
        env: {},
      });
      const host = fakeHost();
      const gateway = new McpGateway({ sources, capabilities, stdioHost: host });
      try {
        const tools = await gateway.listTools(gatewayScopeFromBinding({
          kind: 'session',
          capability: 'privileged',
          workspaceRoot: root,
          gatewayApproval: {
            mode: 'per-call-callback',
            prompt: async () => true,
          },
        }));
        expect(host.createClient).toHaveBeenCalledTimes(1);
        expect(host.createClient.mock.calls[0][0].spec.cwd).toBe(root);
        expect(host.listTools).toHaveBeenCalledTimes(1);
        expect(tools.map((tool) => tool.name)).toEqual(['stdiocheck__echo']);
      } finally {
        await gateway.dispose();
      }
    },
  );

  describe('an agent-recorded stdio command (#1506)', () => {
    const agentOptions = {
      homeDir: '',
      mainCheckoutRoot: () => null,
      provenance: 'agent' as const,
    };

    /** The real stack over one intent store, with a fake stdio process. */
    function stack(store: McpIntentStore) {
      const options = { ...agentOptions, homeDir: home };
      const installer = new McpInstallService(null, store, options);
      const capabilities = policyFrom(
        new McpInstallService(null, store, options),
      );
      const sources = new GatewayServerSources({
        intents: store,
        capabilities,
        homeDir: home,
        mainCheckoutRoot: () => null,
        claudeConfigDir: join(home, '.claude'),
        env: {},
      });
      const host = fakeHost();
      const gateway = new McpGateway({ sources, capabilities, stdioHost: host });
      return { installer, sources, host, gateway };
    }

    const listTools = (gateway: McpGateway) =>
      gateway.listTools(
        gatewayScopeFromBinding({
          kind: 'session',
          capability: 'privileged',
          workspaceRoot: root,
          gatewayApproval: {
            mode: 'per-call-callback',
            prompt: async () => true,
          },
        }),
      );

    const installByAgent = (
      installer: McpInstallService,
      serverConfig: McpServerConfig = config,
    ) =>
      installer.install(
        'stdiocheck',
        'stdiocheck',
        serverConfig,
        ['claude'],
        root,
        'workspace',
      );

    it('is recorded as pending, served to nobody and never spawned', async () => {
      const store = new McpIntentStore(intentPath);
      const { installer, host, gateway } = stack(store);
      try {
        const results = await installByAgent(installer);
        // The intent IS saved; it is the spawn that waits.
        expect(results.every((result) => result.success)).toBe(true);
        expect(results.every((result) => result.awaitingApproval)).toBe(true);
        expect(store.approvalOf('stdiocheck', 'workspace', root)).toEqual({
          state: 'pending',
          fingerprint: mcpStdioApprovalFingerprint(config),
          requestedAt: expect.any(String),
        });

        expect(await listTools(gateway)).toEqual([]);
        expect(host.createClient).not.toHaveBeenCalled();
      } finally {
        await gateway.dispose();
      }
    });

    it('is served and spawned once the user allows it', async () => {
      const store = new McpIntentStore(intentPath);
      const { installer, sources, host, gateway } = stack(store);
      try {
        await installByAgent(installer);
        expect(await listTools(gateway)).toEqual([]);

        installer.setStdioApproval('stdiocheck', {
          scope: 'workspace',
          workspaceRoot: root,
          decision: 'approved',
          expectedFingerprint: mcpStdioApprovalFingerprint(config),
          expectedRequestedAt: store.approvalOf(
            'stdiocheck',
            'workspace',
            root,
          )?.requestedAt,
        });
        sources.invalidate();

        const tools = await listTools(gateway);
        expect(tools.map((tool) => tool.name)).toEqual(['stdiocheck__echo']);
        expect(host.createClient).toHaveBeenCalledTimes(1);
      } finally {
        await gateway.dispose();
      }
    });

    it('stays blocked after a deny, and a re-install cannot clear it', async () => {
      const store = new McpIntentStore(intentPath);
      const { installer, sources, host, gateway } = stack(store);
      try {
        await installByAgent(installer);
        installer.setStdioApproval('stdiocheck', {
          scope: 'workspace',
          workspaceRoot: root,
          decision: 'denied',
          expectedFingerprint: mcpStdioApprovalFingerprint(config),
          expectedRequestedAt: store.approvalOf(
            'stdiocheck',
            'workspace',
            root,
          )?.requestedAt,
        });

        // The same command again: the deny stands, so nothing is spawned.
        await installByAgent(installer);
        sources.invalidate();
        expect(await listTools(gateway)).toEqual([]);
        expect(host.createClient).not.toHaveBeenCalled();
        expect(
          store.approvalOf('stdiocheck', 'workspace', root)?.state,
        ).toBe('denied');
      } finally {
        await gateway.dispose();
      }
    });

    it('needs a new approval when the agent changes the arguments', async () => {
      const store = new McpIntentStore(intentPath);
      const first = stack(store);
      try {
        await installByAgent(first.installer);
        first.installer.setStdioApproval('stdiocheck', {
          scope: 'workspace',
          workspaceRoot: root,
          decision: 'approved',
          expectedFingerprint: mcpStdioApprovalFingerprint(config),
          expectedRequestedAt: store.approvalOf(
            'stdiocheck',
            'workspace',
            root,
          )?.requestedAt,
        });
        first.sources.invalidate();
        expect((await listTools(first.gateway)).length).toBe(1);

        await installByAgent(first.installer, {
          ...config,
          args: ['other.js'],
        } as McpServerConfig);
        expect(
          store.approvalOf('stdiocheck', 'workspace', root)?.state,
        ).toBe('pending');
      } finally {
        await first.gateway.dispose();
      }

      // A fresh stack, as a new session would resolve it: the changed command
      // is pending again, so it is served to nobody.
      const second = stack(new McpIntentStore(intentPath));
      try {
        expect(await listTools(second.gateway)).toEqual([]);
        expect(second.host.createClient).not.toHaveBeenCalled();
      } finally {
        await second.gateway.dispose();
      }
    });

    it('serves an agent-recorded REMOTE server with no approval', async () => {
      const store = new McpIntentStore(intentPath);
      const { installer } = stack(store);
      const results = await installByAgent(installer, {
        type: 'http',
        url: 'https://example.test/mcp',
      });
      expect(results.every((result) => result.awaitingApproval)).toBe(false);
      expect(store.approvalOf('stdiocheck', 'workspace', root)).toBeUndefined();
      expect(
        store.listFor(root).every((intent) => isMcpIntentServable(intent)),
      ).toBe(true);
    });
  });
});
