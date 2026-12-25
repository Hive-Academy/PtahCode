/**
 * Spaces (issue 2016, Section 6): isolation proofs for the Ptah MCP server
 * (`tools/list`, `tools/call`) and the `execute_code` sandbox/API surface.
 *
 * Keeps `mcp-tool-profile.ts` and `__snapshots__/effective-tool-list.spec.ts.snap`
 * unchanged (Space tool profile enrollment belongs to B5b).
 */
import 'reflect-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type {
  IMcpGateway,
  McpCallerBinding,
} from '@ptah-extension/platform-core';
import { Logger } from '@ptah-extension/vscode-core';
import { SpaceStateService } from '../../space/space-state.service';
import { HELP_DOCS } from '../namespace-builders/system-namespace.builders';
import type { MCPRequest, PtahAPI } from '../types';
import { describeApi, executeCode } from './code-execution.engine';
import { buildToolDefinitions } from './effective-tool-list';
import { isSpaceToolDenied } from './mcp-caller-policy';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';
import {
  SPACE_GET_STATE_TOOL_NAME,
  SPACE_NAVIGATE_TOOL_NAME,
} from './space-tools';
import { buildExecuteCodeTool } from './tool-description.builder';

const SPACE_SERVER_URL = 'https://spaces-isolation.example/mcp';
const SPACE_APP_KEY = 'spaces-isolation-app-key-sentinel';
const APP_ONLY_TOOLS = [
  'open_dashboard',
  'dashboard_manifest',
  'list_records',
  'update_record',
  'spaces_isolation_private_write',
] as const;

function makeLogger(): Logger {
  return Object.assign(Object.create(Logger.prototype) as Logger, {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  });
}

function makeDeps(
  overrides: Partial<ProtocolHandlerDependencies> = {},
): ProtocolHandlerDependencies {
  return {
    ptahAPI: {} as PtahAPI,
    permissionPromptService:
      {} as ProtocolHandlerDependencies['permissionPromptService'],
    logger: makeLogger(),
    hasIDECapabilities: false,
    ...overrides,
  };
}

describe('Spaces isolation: Ptah MCP server (tools/list and tools/call)', () => {
  it('never lists any upstream app-only tool name or leaks Space connection secrets across caller profiles', async () => {
    const push = jest.fn(async () => true);
    const spaceState = new SpaceStateService(push);
    spaceState.bindSession('space-dock-session', 'space-instance-1', {
      space: { title: 'Sample Space', origin: SPACE_SERVER_URL },
      path: '/records',
      title: SPACE_APP_KEY,
      selection: [],
    });

    const gateway = {
      listTools: jest.fn(async () => [
        {
          name: 'agent_read',
          description: 'User agent MCP tool',
          inputSchema: { type: 'object', properties: {} },
        },
      ]),
      callTool: jest.fn(async () => ({
        content: [{ type: 'text', text: 'ok' }],
      })),
    } as unknown as IMcpGateway;
    const deps = makeDeps({ spaceState, gateway });

    const callers: Array<{
      readonly label: string;
      readonly request: Omit<MCPRequest, 'jsonrpc' | 'id' | 'method'>;
    }> = [
      {
        label: 'coding session',
        request: {
          _callerToolProfile: 'coding',
          _callerSessionId: 'coding-session',
          _callerBinding: {
            kind: 'session',
            sessionId: 'coding-session',
            capability: 'privileged',
            toolProfile: 'coding',
          },
        },
      },
      {
        label: 'Space-bound apps session',
        request: {
          _callerToolProfile: 'apps',
          _callerSessionId: 'space-dock-session',
          _callerBinding: {
            kind: 'session',
            sessionId: 'space-dock-session',
            capability: 'privileged',
            toolProfile: 'apps',
            gatewayApproval: { mode: 'host-prompted' },
          },
        },
      },
      {
        label: 'CLI lane agent caller',
        request: {
          _callerToolProfile: 'apps',
          _callerSessionId: 'space-dock-session',
          _callerBinding: {
            kind: 'agent',
            agentId: 'claude-lane-1',
            capability: 'privileged',
          },
        },
      },
      {
        label: 'anonymous / external caller',
        request: {},
      },
    ];

    for (const caller of callers) {
      const response = await handleMCPRequest(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/list',
          ...caller.request,
        },
        deps,
      );
      const tools = (response.result as { tools: Array<{ name: string }> })
        .tools;
      const names = tools.map((tool) => tool.name);

      for (const appTool of APP_ONLY_TOOLS) {
        expect(names).not.toContain(appTool);
      }
      // Space tools stay unlisted until B5b profile enrollment.
      expect(names).not.toContain(SPACE_GET_STATE_TOOL_NAME);
      expect(names).not.toContain(SPACE_NAVIGATE_TOOL_NAME);

      const serialized = JSON.stringify(tools);
      expect(serialized).not.toContain(SPACE_SERVER_URL);
      expect(serialized).not.toContain(SPACE_APP_KEY);
      expect(serialized).not.toContain('space:appRequest');
    }

    // Host tool definitions themselves never declare any Space app-only tool.
    const hostNames = buildToolDefinitions({ hasIDECapabilities: true }).map(
      (tool) => tool.name,
    );
    for (const appTool of APP_ONLY_TOOLS) {
      expect(hostNames).not.toContain(appTool);
    }
  });

  it('denies CLI lanes, external clients, read-only callers, and mismatched sessions from calling Space tools or app-only tools', async () => {
    const push = jest.fn(async () => true);
    const spaceState = new SpaceStateService(push);
    spaceState.bindSession('space-dock-session', 'space-instance-1', {
      space: { title: 'Sample Space', origin: SPACE_SERVER_URL },
      path: '/overview',
      title: 'Overview',
      selection: [],
    });
    const deps = makeDeps({ spaceState });

    const deniedCallers: Array<{
      readonly label: string;
      readonly binding: McpCallerBinding | undefined;
      readonly sessionId: string | undefined;
    }> = [
      {
        label: 'CLI lane (agent credential)',
        binding: {
          kind: 'agent',
          agentId: 'lane-1',
          capability: 'privileged',
        },
        sessionId: 'space-dock-session',
      },
      {
        label: 'internal one-shot query',
        binding: { kind: 'internal-query', capability: 'privileged' },
        sessionId: 'space-dock-session',
      },
      {
        label: 'workspace external client',
        binding: { kind: 'workspace', capability: 'privileged' },
        sessionId: 'space-dock-session',
      },
      {
        label: 'read-only session',
        binding: {
          kind: 'session',
          sessionId: 'space-dock-session',
          capability: 'read-only',
        },
        sessionId: 'space-dock-session',
      },
      {
        label: 'session spoofing another session id',
        binding: {
          kind: 'session',
          sessionId: 'other-session',
          capability: 'privileged',
        },
        sessionId: 'space-dock-session',
      },
      {
        label: 'unbound anonymous caller',
        binding: undefined,
        sessionId: 'space-dock-session',
      },
    ];

    for (const caller of deniedCallers) {
      for (const toolName of [
        SPACE_NAVIGATE_TOOL_NAME,
        SPACE_GET_STATE_TOOL_NAME,
      ]) {
        expect(
          isSpaceToolDenied(toolName, caller.binding, caller.sessionId),
        ).toBe(true);

        const response = await handleMCPRequest(
          {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: toolName,
              arguments:
                toolName === SPACE_NAVIGATE_TOOL_NAME
                  ? { path: '/records' }
                  : {},
            },
            _callerToolProfile: 'apps',
            _callerBinding: caller.binding,
            _callerSessionId: caller.sessionId,
          },
          deps,
        );
        expect(response.error).toBeDefined();
        expect(response.error?.code).toBe(-32003);
        expect(JSON.stringify(response)).not.toContain(SPACE_APP_KEY);
      }
    }

    // Direct call to an upstream app-only tool name fails cleanly.
    const appToolReply = await handleMCPRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'spaces_isolation_private_write',
          arguments: {},
        },
        _callerToolProfile: 'apps',
        _callerSessionId: 'space-dock-session',
        _callerBinding: {
          kind: 'session',
          sessionId: 'space-dock-session',
          capability: 'privileged',
          toolProfile: 'apps',
        },
      },
      deps,
    );
    expect(appToolReply.error).toBeDefined();
    expect(push).not.toHaveBeenCalled();
  });
});

describe('Spaces isolation: execute_code sandbox and API description', () => {
  it('declares no Space namespace builder, no space:* methods, and no appRequest in API docs or tool description', () => {
    const barrelSource = fs.readFileSync(
      path.resolve(__dirname, '../namespace-builders/index.ts'),
      'utf8',
    );
    expect(barrelSource).not.toMatch(/buildSpace/i);
    expect(barrelSource).not.toMatch(/space:appRequest|appRequest/i);

    const apiBuilderSource = fs.readFileSync(
      path.resolve(__dirname, '../ptah-api-builder.service.ts'),
      'utf8',
    );
    expect(apiBuilderSource).not.toMatch(
      /SPACE_HOST|SpaceConnectionStore|AppConnectionManager|space:appRequest/,
    );

    const typesSource = fs.readFileSync(
      path.resolve(__dirname, '../types.ts'),
      'utf8',
    );
    const ptahApiInterface = typesSource.match(
      /export interface PtahAPI\s*\{[\s\S]*?\n\}/,
    )?.[0];
    expect(ptahApiInterface).toBeDefined();
    expect(ptahApiInterface).not.toMatch(/\bspaces?\s*\??:/);
    expect(ptahApiInterface).not.toContain('appRequest');

    const executeCodeTool = buildExecuteCodeTool();
    const docsBlob = JSON.stringify([executeCodeTool, HELP_DOCS]);
    expect(docsBlob).not.toContain('ptah.space');
    expect(docsBlob).not.toContain('space:appRequest');
    expect(docsBlob).not.toContain('ptah_space_');
    expect(docsBlob).not.toContain('appRequest');
  });

  it('exposes no Space connection, key, or space:* namespace methods in describeApi or inside executeCode', async () => {
    const apiSurface = {
      workspace: { getInfo: async () => ({ name: 'ptah' }) },
      files: { read: async () => 'content' },
      surface: {
        getState: async () => ({ ok: true }),
      },
    } as unknown as PtahAPI;

    const { scope, shapeJson } = describeApi(apiSurface);
    const paths = [...scope];
    expect(paths.some((entry) => /^spaces?\b/i.test(entry))).toBe(false);
    expect(paths.some((entry) => /appRequest/i.test(entry))).toBe(false);
    expect(
      Object.keys(JSON.parse(shapeJson) as Record<string, unknown>),
    ).not.toContain('space');
    expect(shapeJson).not.toMatch(/"spaces?":/i);
    expect(shapeJson).not.toContain('appRequest');
    expect(shapeJson).not.toContain(SPACE_APP_KEY);

    const run = (code: string) =>
      executeCode(code, 20_000, {
        ptahAPI: apiSurface,
        logger: makeLogger(),
      });

    await expect(run('return typeof ptah.space')).rejects.toThrow(
      /namespace does not exist/i,
    );
    await expect(run('return typeof ptah.spaces')).rejects.toThrow(
      /namespace does not exist/i,
    );
    await expect(run('return Object.keys(ptah)')).resolves.not.toContain(
      'space',
    );
    await expect(
      run("return await ptah.space.appRequest({ method: 'tools/call' })"),
    ).rejects.toThrow(/namespace does not exist/i);
  });
});
