import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ANTIGRAVITY_ACP_PTAH_MCP_NAME,
  type AcpTransportFactory,
} from '@ptah-extension/acp-runtime';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
} from '@ptah-extension/acp-runtime/testing';
import { unverifiedCapabilityPolicy } from '@ptah-extension/agent-sdk';
import {
  McpIntentStore,
  type HarnessReconcilerService,
} from '@ptah-extension/harness-sync';
import type {
  IMcpCallerCredentials,
  IProcessSpawner,
  McpCallerBinding,
} from '@ptah-extension/platform-core';
import {
  createMockSecretStorage,
  createMockStateStorage,
} from '@ptah-extension/platform-core/testing';
import type { AuthEnv, EffectiveCapabilitySet } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';

const mockCursorCreate = jest.fn();
const mockCursorResume = jest.fn();

jest.mock('@cursor/sdk', () => ({
  Agent: {
    create: (...args: unknown[]) => mockCursorCreate(...args),
    resume: (...args: unknown[]) => mockCursorResume(...args),
  },
  Cursor: {
    models: { list: jest.fn(async () => ({ models: [] })) },
  },
}));

jest.mock('@ptah-extension/agent-generation', () => ({
  AGENT_GENERATION_TOKENS: {
    ENHANCED_PROMPTS_SERVICE: Symbol.for('EnhancedPromptsService'),
  },
}));

import { AntigravityCliAdapter } from './cli-agents/cli-adapters/antigravity-cli.adapter';
import { buildCodexLaneProfileSettings } from './cli-agents/cli-adapters/codex/codex-lane-profile';
import { CursorCliAdapter } from './cli-agents/cli-adapters/cursor-cli.adapter';
import { issueLaneMcpToken } from './cli-agents/cli-adapters/lane-mcp-credentials';
import { PiCliAdapter } from './cli-agents/cli-adapters/pi-cli.adapter';
import { buildLaneMcpAttachments } from './cli-agents/cli-adapters/provider-session/lane-mcp-attachments';
import { buildClaudeSdkLaneOptions } from './claude/claude-sdk-lane-options';
import { McpGateway } from './mcp-directory/gateway/mcp-gateway.service';
import { GatewayServerSources } from './mcp-directory/gateway/server-sources';
import type { UpstreamClientOptions } from './mcp-directory/gateway/upstream-client';
import { McpInstallService } from './mcp-directory/mcp-install.service';
import { PtahCliSpawnOptions } from './ptah-cli/helpers/ptah-cli-spawn-options.service';

const APP_URL = 'https://spaces-isolation.example/mcp';
const APP_KEY = 'spaces-isolation-app-key-sentinel';
const APP_TOOL = 'spaces_isolation_private_write';
const CONNECTION_ID = '6f1c2f0e-3a55-4b7e-9d55-0f3f5c1a2b3c';
const AGENT_URL = 'https://agent-connection.example/mcp';
const VALID_LANE_TOKEN = 'A'.repeat(43);

describe('Spaces isolation: MCP directory and gateway', () => {
  it('does not discover or connect a stored Space, while still serving an agent MCP connection', async () => {
    const root = mkdtempSync(join(tmpdir(), 'spaces-directory-'));
    const state = createMockStateStorage();
    const secrets = createMockSecretStorage();
    const intents = new McpIntentStore(
      join(root, '.ptah', 'mcp-installed.json'),
    );
    const capabilities = {
      resolve: jest.fn(
        async () =>
          ({
            physicalRoot: root,
            policyKey: root,
            status: 'verified',
            reasons: [],
            ptahEnabled: true,
            deniedMcpServers: [],
            approvedProjectMcpServers: [],
            deniedSkillNames: [],
            disabledPluginIds: [],
            harnessFingerprint: 'fixture',
          }) satisfies EffectiveCapabilitySet,
      ),
    };
    const sources = new GatewayServerSources({
      intents,
      capabilities,
      homeDir: root,
      env: {},
      readFile: () => null,
      mainCheckoutRoot: () => null,
    });
    const client = {
      connect: jest.fn(async () => undefined),
      close: jest.fn(async () => undefined),
      listTools: jest.fn(async () => [
        {
          name: 'agent_read',
          description: 'Agent read',
          inputSchema: { type: 'object' },
        },
      ]),
      callTool: jest.fn(async () => ({ content: [] })),
    };
    const clientFactory = jest.fn((_options: UpstreamClientOptions) => client);
    const gateway = new McpGateway({ sources, capabilities, clientFactory });
    const directory = new McpInstallService(
      {} as HarnessReconcilerService,
      intents,
      { homeDir: root, provenance: 'user' },
    );
    try {
      // Seed the exact host-only storage slots owned by SpaceConnectionStore.
      await state.update('spaces.connections', [
        {
          id: CONNECTION_ID,
          name: APP_TOOL,
          serverUrl: APP_URL,
          createdAt: 1,
        },
      ]);
      await secrets.store(`ptah.spaces.appKey.${CONNECTION_ID}`, APP_KEY);

      expect(state.get('spaces.connections')).toHaveLength(1);
      expect(await secrets.get(`ptah.spaces.appKey.${CONNECTION_ID}`)).toBe(
        APP_KEY,
      );
      expect(await directory.listInstalled(root)).toEqual([]);
      expect((await sources.list(root)).endpoints).toEqual([]);

      const scope = {
        kind: 'session' as const,
        capability: 'privileged' as const,
        workspaceRoot: root,
        gatewayApproval: true,
      };
      expect(await gateway.listTools(scope)).toEqual([]);
      expect(clientFactory).not.toHaveBeenCalled();

      intents.record({
        provenance: 'user',
        serverKey: 'agent',
        registryName: 'agent',
        config: { type: 'http', url: AGENT_URL },
        targets: ['claude'],
        scope: 'global',
      });
      sources.invalidate();
      const installed = await directory.listInstalled(root);
      const upstreams = await sources.list(root);
      const listed = await gateway.listTools(scope);

      expect(installed.length).toBeGreaterThan(0);
      expect(upstreams.endpoints).toHaveLength(1);
      expect(upstreams.endpoints[0]).toMatchObject({ url: AGENT_URL });
      expect(listed).toHaveLength(1);
      expect(listed[0].name).toContain('agent_read');
      expect(clientFactory).toHaveBeenCalledTimes(1);
      expect(clientFactory.mock.calls[0][0].endpoint.url).toBe(AGENT_URL);

      for (const sentinel of [APP_URL, APP_TOOL, APP_KEY, CONNECTION_ID]) {
        expect(
          JSON.stringify([
            installed,
            upstreams,
            listed,
            clientFactory.mock.calls,
          ]),
        ).not.toContain(sentinel);
      }

      await expect(
        gateway.callTool(scope, APP_TOOL, {}),
      ).resolves.toMatchObject({ isError: true });
      expect(client.callTool).not.toHaveBeenCalled();
    } finally {
      await gateway.dispose();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('Spaces isolation: CLI lane config', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('Claude CLI lane assembly and SDK options expose only the ptah MCP server with an agent binding', async () => {
    const logger = createMockLogger() as unknown as Logger;
    const issuedBindings: McpCallerBinding[] = [];
    const credentials: IMcpCallerCredentials = {
      issue: jest.fn((binding: McpCallerBinding) => {
        issuedBindings.push(binding);
        return VALID_LANE_TOKEN;
      }),
      revokeSubject: jest.fn(),
    };
    const spawnOptions = new PtahCliSpawnOptions(
      logger,
      { createHooks: jest.fn().mockReturnValue({}) } as never,
      { createHooks: jest.fn().mockReturnValue({}) } as never,
      { getConfig: jest.fn().mockReturnValue({ enabled: false }) } as never,
      {
        getProjectGuidanceContent: jest.fn().mockResolvedValue(undefined),
      } as never,
      {
        getPort: () => 51820,
        isRunning: () => true,
      } as never,
      undefined,
      undefined,
      credentials,
    );

    const assembly = await spawnOptions.assembleSpawnOptions(
      {} as AuthEnv,
      '/workspace',
      'claude-sonnet-4',
      { parentSessionId: 'space-dock-session' },
      'claude-lane-1',
      undefined,
      {
        ...unverifiedCapabilityPolicy('/workspace', 'fixture'),
        status: 'verified',
        ptahEnabled: true,
      },
    );

    expect(Object.keys(assembly.mcpServers)).toEqual(['ptah']);
    expect(assembly.mcpServers['ptah'].url).toContain('localhost:51820');

    const laneOptions = buildClaudeSdkLaneOptions({
      assembly,
      authEnv: {},
      abortController: new AbortController(),
      model: 'claude-sonnet-4',
      cwd: '/workspace',
      agentName: 'Reviewer',
      agentId: 'claude-lane-1',
      routingId: 'claude:lane-1',
      parentSessionId: 'space-dock-session',
      cliAgentResolver: () => 'claude-lane-1',
      permissionHandler: {
        getPermissionLevel: () => 'ask',
        createCallback: () => async () => ({ behavior: 'deny', message: 'no' }),
      },
      logger,
      processSpawner: {} as Parameters<
        typeof buildClaudeSdkLaneOptions
      >[0]['processSpawner'],
    });

    expect(Object.keys(laneOptions.mcpServers ?? {})).toEqual(['ptah']);
    expect(issuedBindings).toHaveLength(1);
    expect(issuedBindings[0]).toMatchObject({
      kind: 'agent',
      agentId: 'claude-lane-1',
      capability: 'privileged',
    });
    expect('sessionId' in issuedBindings[0]).toBe(false);
    expect('toolProfile' in issuedBindings[0]).toBe(false);

    const serialized = JSON.stringify([assembly, laneOptions.mcpServers]);
    for (const sentinel of [APP_URL, APP_TOOL, APP_KEY, CONNECTION_ID]) {
      expect(serialized).not.toContain(sentinel);
    }
  });

  it('Cursor CLI lane configures mcpServers with only ptah and disables ambient settings', async () => {
    const mockClose = jest.fn();
    mockCursorCreate.mockResolvedValue({
      agentId: 'cursor-agent-1',
      send: jest.fn(async () => ({
        id: 'run-1',
        agentId: 'cursor-agent-1',
        stream: async function* () {
          yield {
            type: 'result',
            subtype: 'success',
            result: 'done',
          };
        },
        cancel: jest.fn(),
        wait: jest.fn(async () => ({ id: 'run-1', status: 'completed' })),
      })),
      close: mockClose,
    });

    const adapter = new CursorCliAdapter(
      createMockLogger() as unknown as Logger,
      async () => 'cursor-api-key-fixture',
    );
    const handle = await adapter.runSdk({
      task: 'Inspect workspace',
      workingDirectory: '/workspace',
      agentId: 'cursor-lane-1',
      mcpPort: 51820,
      mcpToken: VALID_LANE_TOKEN,
      permission: 'yolo',
    });
    await handle.done;

    expect(mockCursorCreate).toHaveBeenCalledTimes(1);
    const agentOptions = mockCursorCreate.mock.calls[0][0] as {
      mcpServers?: Record<string, { type: string; url: string }>;
      local?: { settingSources?: unknown[] };
    };
    expect(Object.keys(agentOptions.mcpServers ?? {})).toEqual(['ptah']);
    expect(agentOptions.mcpServers?.['ptah']?.url).toContain('localhost:51820');
    expect(agentOptions.local?.settingSources).toEqual([]);
    for (const sentinel of [APP_URL, APP_TOOL, APP_KEY, CONNECTION_ID]) {
      expect(JSON.stringify(agentOptions)).not.toContain(sentinel);
    }
  });

  it('Antigravity and ACP CLI lanes send only ptah in session/new.mcpServers', async () => {
    const attachments = buildLaneMcpAttachments({
      mcpPort: 51820,
      mcpToken: VALID_LANE_TOKEN,
      workingDirectory: '/workspace',
      agentId: 'acp-lane-1',
    });
    expect(attachments.map((entry) => entry.name)).toEqual(['ptah']);
    expect('url' in attachments[0] ? attachments[0].url : '').toContain(
      'localhost:51820',
    );

    const agent = createFakeAcpAgent();
    const sessionNewParams: unknown[] = [];
    agent.handle('initialize', () => ({
      result: {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: false,
          mcpCapabilities: { http: true },
        },
        agentInfo: { name: 'antigravity', version: '1.5.14' },
      },
    }));
    agent.handle('session/new', (params) => {
      sessionNewParams.push(params);
      return { result: { sessionId: 'agy-sess-1' } };
    });
    agent.handle('session/prompt', () => ({
      result: { stopReason: 'end_turn' },
    }));

    const transportFactory: AcpTransportFactory = () =>
      createFakeAcpTransport(agent);
    const spawner: IProcessSpawner = {
      spawnProcess: () => {
        throw new Error('in-memory ACP transport is used');
      },
    };
    const adapter = new AntigravityCliAdapter(
      spawner,
      createMockLogger() as unknown as Logger,
      {
        probe: async () => true,
        transportFactory,
      },
    );

    try {
      const handle = await adapter.runSdk({
        task: 'Inspect workspace',
        workingDirectory: '/workspace',
        binaryPath: '/usr/local/bin/agy',
        agentId: 'antigravity-lane-1',
        mcpPort: 51820,
        mcpToken: VALID_LANE_TOKEN,
        permission: 'auto-edit',
      });
      await handle.done;
    } finally {
      await agent.close();
    }

    expect(sessionNewParams).toHaveLength(1);
    const mcpServers = (
      sessionNewParams[0] as {
        mcpServers?: Array<{ name: string; type: string; url: string }>;
      }
    ).mcpServers;
    expect(mcpServers?.map((server) => server.name)).toEqual([
      ANTIGRAVITY_ACP_PTAH_MCP_NAME,
    ]);
    expect(mcpServers?.[0]?.url).toContain('localhost:51820');
    for (const sentinel of [APP_URL, APP_TOOL, APP_KEY, CONNECTION_ID]) {
      expect(JSON.stringify(sessionNewParams)).not.toContain(sentinel);
    }
  });

  it('Codex and Pi CLI lanes never attach Space servers and lane tokens never carry session bindings', () => {
    const codexProfile = buildCodexLaneProfileSettings({
      mcpToken: VALID_LANE_TOKEN,
      permissionLevel: 'auto-edit',
      identity: {
        contextId: 'codex-lane-1',
        normalizedHome: '/codex',
        providerId: 'codex',
        workspaceId: '/workspace',
        model: 'gpt-5-codex',
      },
      config: {
        variant: 'first-turn',
        autoCompactTokens: 0,
        toolOutputTokenLimit: 0,
        webSearch: false,
        userMcpServerNames: [],
        workingDirectory: '/workspace',
        mcpPort: 51820,
        agentId: 'codex-lane-1',
      },
    });
    codexProfile.assertAllRequirementsHandled(
      Object.keys(
        codexProfile.requirements,
      ) as (keyof typeof codexProfile.requirements)[],
    );
    expect(
      (codexProfile.settings.mcpServers ?? []).map((s) => s.name),
    ).toEqual(['ptah']);
    expect(codexProfile.settings.lane?.appsEnabled).toBe(false);
    expect(codexProfile.settings.lane?.suppressedTools).toContain('apps');

    const piAdapter = new PiCliAdapter();
    expect(piAdapter.supportsMcp).toBe(false);

    // Every lane MCP credential minted via issueLaneMcpToken is kind: 'agent',
    // never kind: 'session' — which vscode-lm-tools denies for ptah_space_navigate
    // and ptah_space_get_state.
    const issued: McpCallerBinding[] = [];
    const token = issueLaneMcpToken(
      {
        issue: (binding) => {
          issued.push(binding);
          return VALID_LANE_TOKEN;
        },
        revokeSubject: jest.fn(),
      },
      createMockLogger() as unknown as Logger,
      'lane-9',
      '/workspace',
      'privileged',
    );
    expect(token).toBe(VALID_LANE_TOKEN);
    expect(issued).toEqual([
      {
        kind: 'agent',
        agentId: 'lane-9',
        workspaceRoot: '/workspace',
        capability: 'privileged',
      },
    ]);
  });
});
