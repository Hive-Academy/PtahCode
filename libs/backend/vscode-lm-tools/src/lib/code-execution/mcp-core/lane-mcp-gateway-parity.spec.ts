import 'reflect-metadata';
import type { Server } from 'node:http';
import { unverifiedCapabilityPolicy } from '@ptah-extension/agent-sdk';
import {
  McpGateway,
  ptahMcpServerUrl,
} from '@ptah-extension/cli-agent-runtime';
import type { McpCallerBinding } from '@ptah-extension/platform-core';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import { Logger } from '@ptah-extension/vscode-core';
import {
  startHttpServer,
  stopHttpServer,
} from '../mcp-http/http-server.handler';
import { McpCallerTokenRegistry } from '../mcp-http/mcp-caller-token-registry';
import type { MCPRequest, MCPResponse, MCPToolDefinition } from '../types';
import { ANTIGRAVITY_TOOL_DECLARATION_BUDGET } from './antigravity-tool-compaction';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';

const workspaceRoot = process.cwd();
const endpoint = 'https://parity-fixture.invalid/mcp';
const queryDocsName = 'context7__query_docs';
const grokQueryDocsName = 'context7_u_uquery_udocs';
const oversizedName = 'context7__oversized';
const result = { content: [{ type: 'text' as const, text: 'pong' }] };

function declarationSize({ name, description, inputSchema }: MCPToolDefinition) {
  return Buffer.byteLength(
    JSON.stringify({ name, description, parameters: inputSchema }),
    'utf8',
  );
}

function names(tools: readonly MCPToolDefinition[]) {
  return tools.map(({ name }) => name).sort();
}

describe('authenticated CLI lane MCP gateway parity', () => {
  const logger = Object.assign(Object.create(Logger.prototype) as Logger, {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  });
  let workspaceState: ReturnType<typeof createMockStateStorage>;
  let registry: McpCallerTokenRegistry;
  let server: Server | null;
  let gateway: McpGateway | undefined;
  let port: number;

  const upstream = {
    connect: jest.fn(async () => undefined),
    close: jest.fn(async () => undefined),
    listTools: jest.fn(async () => [
      {
        name: 'query-docs',
        description: 'Return a fixture response.',
        inputSchema: { type: 'object', properties: { message: { type: 'string' } } },
        annotations: { readOnlyHint: true },
      },
      {
        name: 'oversized',
        description: 'Return a fixture response with a larger schema.',
        inputSchema: {
          type: 'object',
          properties: {
            message: {
              type: 'string',
              description: 'Upstream annotation. '.repeat(150),
            },
          },
        },
        annotations: { readOnlyHint: true },
      },
    ]),
    callTool: jest.fn(async (_name: string, _args: Record<string, unknown>, _signal?: AbortSignal) => result),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    workspaceState = createMockStateStorage();
    registry = new McpCallerTokenRegistry({ logger });
    gateway = undefined;
    server = null;
  });

  afterEach(async () => {
    try {
      await stopHttpServer(server, workspaceState, logger);
    } finally {
      await gateway?.dispose();
    }
  });

  async function listen(withGateway: boolean) {
    if (withGateway) {
      gateway = new McpGateway({
        logger,
        sources: {
          list: async () => ({
            endpoints: [{
              key: endpoint,
              serverName: 'context7',
              baseAlias: 'context7',
              origin: 'intent',
              authenticated: false,
              transport: 'http',
              url: endpoint,
              resolveHeaders: async () => ({}),
            }],
          }),
          invalidate: jest.fn(),
        },
        capabilities: {
          resolve: async (root) => ({
            ...unverifiedCapabilityPolicy(root, 'test fixture'),
            status: 'verified',
          }),
        },
        clientFactory: () => upstream,
      });
    }
    const deps: ProtocolHandlerDependencies = {
      ptahAPI: {} as ProtocolHandlerDependencies['ptahAPI'],
      permissionPromptService: {} as ProtocolHandlerDependencies['permissionPromptService'],
      gateway,
      logger,
      hasIDECapabilities: true,
    };
    ({ server, port } = await startHttpServer({
      port: 0,
      logger,
      workspaceState,
      authenticate: (input) => registry.authorize(input),
      onMCPRequest: (request) => handleMCPRequest(request, deps),
    }));
  }

  function caller(capability: McpCallerBinding['capability']) {
    const agentId = 'parity-lane';
    const token = registry.issue({ kind: 'agent', agentId, workspaceRoot, capability }, agentId, 60_000);
    const baseUrl = ptahMcpServerUrl(port, workspaceRoot, agentId);
    return async (
      cli: string | undefined,
      method: string,
      params?: MCPRequest['params'],
    ): Promise<MCPResponse> => {
      const url = new URL(baseUrl);
      if (cli) url.searchParams.set('cli', cli);
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      const json = (await response.json()) as MCPResponse;
      expect(response.status).toBe(200);
      expect(json.error).toBeUndefined();
      return json;
    };
  }

  async function list(request: ReturnType<typeof caller>, cli?: string) {
    const reply = await request(cli, 'tools/list');
    return (reply.result as { tools: MCPToolDefinition[] }).tools;
  }

  it('logs each oversized gateway declaration name and size only once across lists', async () => {
    const field = 'fixture-field-'.repeat(120);
    upstream.listTools.mockResolvedValueOnce([{
      name: 'oversized',
      description: 'Read a wide fixture.',
      inputSchema: { type: 'object', properties: { message: { type: 'string' }, [field]: { type: 'string' } } },
      annotations: { readOnlyHint: true },
    }]);
    await listen(true);
    const tools = await list(caller('privileged'), 'antigravity');
    expect(await list(caller('privileged'), 'antigravity')).toEqual(tools);
    const tool = tools.find(({ name }) => name === oversizedName);
    if (!tool) throw new Error('Antigravity list dropped the oversized tool');
    expect(declarationSize(tool)).toBeGreaterThan(ANTIGRAVITY_TOOL_DECLARATION_BUDGET);
    const warning = '[MCP] Antigravity tool declaration exceeds budget';
    expect(jest.mocked(logger.warn).mock.calls.filter(([message]) => message === warning)).toEqual([[
      warning,
      { name: oversizedName, bytes: declarationSize(tool) },
    ]]);
  });

  it('serves the same host and gateway inventory with compact Antigravity declarations', async () => {
    await listen(true);
    const request = caller('privileged');
    const plain = await list(request);
    const tagged = await list(request, 'antigravity');
    const grok = await list(request, 'grok');

    expect(names(tagged)).toEqual(names(plain));
    expect(names(grok)).toContain(grokQueryDocsName);
    expect(names(grok)).not.toContain(queryDocsName);
    expect(names(plain)).toEqual(expect.arrayContaining([
      'ptah_workspace_analyze',
      queryDocsName,
      oversizedName,
    ]));
    expect(plain.filter((tool) => tool.name.includes('__')).map((tool) => tool.name).sort())
      .toEqual([oversizedName, queryDocsName]);
    const oversized = plain.find(({ name }) => name === oversizedName);
    expect(oversized && declarationSize(oversized))
      .toBeGreaterThan(ANTIGRAVITY_TOOL_DECLARATION_BUDGET);
    expect(tagged.map((tool) => ({ name: tool.name, bytes: declarationSize(tool) }))
      .filter(({ bytes }) => bytes > ANTIGRAVITY_TOOL_DECLARATION_BUDGET)).toEqual([]);

    const args = { message: 'fixture request' };
    for (const cli of [undefined, 'antigravity', 'grok']) {
      const reply = await request(cli, 'tools/call', { name: cli === 'grok' ? grokQueryDocsName : queryDocsName, arguments: args });
      expect(reply.result).toEqual(result);
    }
    expect(upstream.callTool).toHaveBeenCalledTimes(3);
    expect(upstream.callTool.mock.calls.map(([name, input]) => [name, input])).toEqual([
      ['query-docs', args],
      ['query-docs', args],
      ['query-docs', args],
    ]);
  });

  it.each(['read-only', 'lane-report'] as const)('withholds gateway tools from a %s lane', async (capability) => {
    await listen(true);
    const request = caller(capability);
    for (const cli of [undefined, 'antigravity']) {
      const tools = await list(request, cli);
      expect(tools.length).toBeGreaterThan(0);
      expect(names(tools).every((name) => !name.includes('__'))).toBe(true);
    }
    expect(upstream.listTools).not.toHaveBeenCalled();
  });

  it('serves only host tools to either privileged caller when the gateway is absent', async () => {
    await listen(false);
    const request = caller('privileged');
    const plain = names(await list(request));
    expect(plain).toContain('ptah_workspace_analyze');
    expect(plain.every((name) => !name.includes('__'))).toBe(true);
    expect(names(await list(request, 'antigravity'))).toEqual(plain);
  });
});
