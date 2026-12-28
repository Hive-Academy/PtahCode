/**
 * Spaces (issue 2016, Section 6): RPC boundary isolation proof.
 *
 * Proves through the real `RpcHandler` + `SpaceRpcHandlers` stack that:
 * 1. No `space:*` RPC result, log line, or Sentry capture contains an app key.
 * 2. `space:appRequest` refuses tools without `"app"` visibility and refuses
 *    tools belonging to another Space connection.
 */
import 'reflect-metadata';
import type { ISpaceHost } from '@ptah-extension/platform-core';
import type {
  SpaceAppRequestParams,
  SpaceConnection,
} from '@ptah-extension/shared';
import { isAppVisibleTool } from '@ptah-extension/shared/mcp-apps-contracts';
import {
  RpcHandler,
  type Logger,
  type SentryService,
} from '@ptah-extension/vscode-core';
import { runWithRpcSource } from '../remote-access';
import { SpaceRpcHandlers } from './space-rpc.handlers';

const KEY_A = 'spaces-isolation-app-key-alpha-91f2';
const KEY_B = 'spaces-isolation-app-key-beta-84c7';
const CONN_A = '6f1c2f0e-3a55-4b7e-9d55-0f3f5c1a2b3c';
const CONN_B = '9a2d4e1f-7b66-4c8d-8e11-2a5b7c9d0e1f';
const INSTANCE_A = '2b4e8d1a-6c99-4e11-8a22-1c4f9a2b3c4d';
const INSTANCE_B = '3c5f9e2b-7d00-4f22-9b33-2d5a0b3c4d5e';
const SPACE_A = `${CONN_A}:open_alpha`;

interface ToolSpec {
  readonly name: string;
  readonly _meta?: { readonly ui?: { readonly visibility?: unknown } };
}

function createTwoConnectionHarness() {
  const keys = new Map<string, string>([
    [CONN_A, KEY_A],
    [CONN_B, KEY_B],
  ]);
  const connections = new Map<string, SpaceConnection>([
    [
      CONN_A,
      {
        id: CONN_A,
        name: 'Alpha Space',
        serverUrl: 'https://alpha.example/mcp',
        createdAt: 1,
        keyState: 'set',
      },
    ],
    [
      CONN_B,
      {
        id: CONN_B,
        name: 'Beta Space',
        serverUrl: 'https://beta.example/mcp',
        createdAt: 2,
        keyState: 'set',
      },
    ],
  ]);
  const toolsByConnection = new Map<string, Map<string, ToolSpec>>([
    [
      CONN_A,
      new Map<string, ToolSpec>([
        [
          'open_alpha',
          { name: 'open_alpha', _meta: { ui: { visibility: ['app'] } } },
        ],
        [
          'alpha_write',
          { name: 'alpha_write', _meta: { ui: { visibility: ['app'] } } },
        ],
        ['alpha_default_visible', { name: 'alpha_default_visible' }],
        [
          'alpha_model_only',
          {
            name: 'alpha_model_only',
            _meta: { ui: { visibility: ['model'] } },
          },
        ],
        [
          'alpha_hidden',
          { name: 'alpha_hidden', _meta: { ui: { visibility: [] } } },
        ],
        [
          'alpha_malformed_vis',
          { name: 'alpha_malformed_vis', _meta: { ui: { visibility: 'app' } } },
        ],
      ]),
    ],
    [
      CONN_B,
      new Map<string, ToolSpec>([
        [
          'open_beta',
          { name: 'open_beta', _meta: { ui: { visibility: ['app'] } } },
        ],
        [
          'beta_only_write',
          { name: 'beta_only_write', _meta: { ui: { visibility: ['app'] } } },
        ],
      ]),
    ],
  ]);
  const instanceToConnection = new Map<string, string>([
    [INSTANCE_A, CONN_A],
    [INSTANCE_B, CONN_B],
  ]);
  const executedUpstreamCalls: Array<{
    readonly connectionId: string;
    readonly name: string;
  }> = [];

  const host: ISpaceHost = {
    listConnections: jest.fn(async () => [...connections.values()]),
    saveConnection: jest.fn(async (params) => {
      if (params.connectionId) {
        const existing = connections.get(params.connectionId);
        if (!existing) {
          return {
            ok: false as const,
            reason: 'not-found' as const,
            message: 'Missing',
          };
        }
        if (params.key) keys.set(existing.id, params.key);
        const updated: SpaceConnection = {
          ...existing,
          ...(params.name ? { name: params.name } : {}),
          keyState: keys.has(existing.id) ? 'set' : 'missing',
        };
        connections.set(existing.id, updated);
        return { ok: true as const, connection: updated };
      }
      const created: SpaceConnection = {
        id: '4d6a0f3c-8e11-4033-8c44-3e6b1c4d5e6f',
        name: params.name ?? 'App',
        serverUrl: params.serverUrl ?? 'https://app.example/mcp',
        createdAt: 3,
        keyState: params.key ? 'set' : 'missing',
      };
      if (params.key) keys.set(created.id, params.key);
      connections.set(created.id, created);
      return { ok: true as const, connection: created };
    }),
    removeConnection: jest.fn(async (connectionId) => {
      keys.delete(connectionId);
      connections.delete(connectionId);
      return { ok: true as const, warning: null };
    }),
    listSpaces: jest.fn(async () => ({
      spaces: [
        {
          spaceId: SPACE_A,
          connectionId: CONN_A,
          connectionName: 'Alpha Space',
          host: 'aaaaaaaaaaaaaaaaaaaaaaaaaa',
          spaceKey: 'bbbbbbbbbbbbbbbb',
          launchToolName: 'open_alpha',
          manifestToolName: 'alpha_manifest',
          resourceUri: 'ui://alpha/dashboard',
          manifest: null,
          manifestWarning: null,
          lastPath: '/overview',
          state: 'connected' as const,
        },
      ],
      connections: [{ connectionId: CONN_A, state: 'connected' as const }],
    })),
    openSpace: jest.fn(async () => ({
      ok: true as const,
      instanceId: INSTANCE_A,
      spaceId: SPACE_A,
      host: 'aaaaaaaaaaaaaaaaaaaaaaaaaa',
      spaceKey: 'bbbbbbbbbbbbbbbb',
      documentUrl:
        'ptah-space://aaaaaaaaaaaaaaaaaaaaaaaaaa/s/bbbbbbbbbbbbbbbb/index.html',
      serverOrigin: 'https://alpha.example',
      path: '/overview',
      manifest: null,
      manifestWarning: null,
      launchResult: { content: [] },
      toolInfo: { name: 'open_alpha' },
    })),
    appRequest: jest.fn(async (params: SpaceAppRequestParams) => {
      const connectionId = instanceToConnection.get(params.instanceId);
      if (!connectionId) {
        return {
          ok: false as const,
          error: {
            code: -32002,
            message: 'App server unreachable',
            data: { reason: 'session-expired' },
          },
        };
      }
      if (
        params.connectionId !== undefined &&
        params.connectionId !== connectionId
      ) {
        return {
          ok: false as const,
          error: { code: -32602, message: 'Invalid params' },
        };
      }
      if (params.method === 'tools/call') {
        const tool = toolsByConnection
          .get(connectionId)
          ?.get(params.params.name);
        if (!tool) {
          return {
            ok: false as const,
            error: { code: -32602, message: 'Unknown tool' },
          };
        }
        if (!isAppVisibleTool(tool)) {
          return {
            ok: false as const,
            error: {
              code: -32602,
              message: 'Tool is not available to the app',
            },
          };
        }
        executedUpstreamCalls.push({ connectionId, name: params.params.name });
        return {
          ok: true as const,
          result: { content: [{ type: 'text', text: 'ok' }] },
        };
      }
      return { ok: true as const, result: { contents: [] } };
    }),
    closeSpace: jest.fn(async () => ({ closed: true })),
    bindSession: jest.fn(async () => ({ ok: true })),
    resolveNavigateResult: jest.fn(async () => ({ ok: true })),
    reportSpaceState: jest.fn(async () => ({ ok: true })),
  };

  const logger = {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
  const captureException = jest.fn();
  const rpc = new RpcHandler(
    logger as unknown as Logger,
    { captureException } as unknown as SentryService,
    undefined,
  );
  new SpaceRpcHandlers(rpc, host).register();

  const call = (method: string, params: unknown) =>
    runWithRpcSource({ kind: 'desktop', windowId: 1 }, () =>
      rpc.handleMessage({ method, params, correlationId: 'iso-1' }),
    );

  const diagnosticBlob = () =>
    JSON.stringify([
      logger.debug.mock.calls,
      logger.info.mock.calls,
      logger.warn.mock.calls,
      logger.error.mock.calls,
      captureException.mock.calls,
    ]);

  return {
    call,
    host,
    executedUpstreamCalls,
    diagnosticBlob,
    captureException,
  };
}

describe('Spaces isolation: RPC handlers', () => {
  it('never returns an app key in any space:* RPC result, log, or Sentry event', async () => {
    const { call, diagnosticBlob, captureException } =
      createTwoConnectionHarness();

    const invocations: Array<[string, unknown]> = [
      ['space:listConnections', {}],
      [
        'space:saveConnection',
        { name: 'Gamma', serverUrl: 'https://gamma.example/mcp', key: KEY_A },
      ],
      ['space:saveConnection', { connectionId: CONN_A, key: KEY_A }],
      ['space:list', {}],
      ['space:open', { spaceId: SPACE_A, path: '/overview' }],
      [
        'space:appRequest',
        {
          instanceId: INSTANCE_A,
          method: 'tools/call',
          params: { name: 'alpha_write', arguments: {} },
        },
      ],
      ['space:reportState', { spaceId: SPACE_A, path: '/records' }],
      ['space:bindSession', { sessionId: CONN_A, spaceInstanceId: INSTANCE_A }],
      [
        'space:navigateResult',
        { requestId: INSTANCE_A, result: { path: '/records' } },
      ],
      ['space:close', { instanceId: INSTANCE_A }],
      ['space:removeConnection', { connectionId: CONN_B }],
    ];

    const calledMethods = new Set(invocations.map(([method]) => method));
    expect([...calledMethods].sort()).toEqual(
      [...SpaceRpcHandlers.METHODS].sort(),
    );

    const responses = [];
    for (const [method, params] of invocations) {
      responses.push(await call(method, params));
    }

    expect(responses.every((res) => res.success)).toBe(true);
    const combined = JSON.stringify(responses) + diagnosticBlob();
    expect(combined).not.toContain(KEY_A);
    expect(combined).not.toContain(KEY_B);
    expect(captureException).not.toHaveBeenCalled();
  });

  it('refuses space:appRequest for tools without "app" visibility and for tools of another connection', async () => {
    const { call, executedUpstreamCalls } = createTwoConnectionHarness();

    // Tools without "app" visibility on connection A are refused.
    for (const toolName of [
      'alpha_model_only',
      'alpha_hidden',
      'alpha_malformed_vis',
    ]) {
      const reply = await call('space:appRequest', {
        instanceId: INSTANCE_A,
        method: 'tools/call',
        params: { name: toolName },
      });
      expect(reply).toMatchObject({
        success: true,
        data: {
          ok: false,
          error: { code: -32602, message: 'Tool is not available to the app' },
        },
      });
    }

    // Tool belonging only to connection B is refused when called via connection A's instance.
    const crossTool = await call('space:appRequest', {
      instanceId: INSTANCE_A,
      method: 'tools/call',
      params: { name: 'beta_only_write' },
    });
    expect(crossTool).toMatchObject({
      success: true,
      data: {
        ok: false,
        error: { code: -32602, message: 'Unknown tool' },
      },
    });

    // Explicit mismatched connectionId is refused even for an app-visible tool.
    const mismatchedConn = await call('space:appRequest', {
      instanceId: INSTANCE_A,
      connectionId: CONN_B,
      method: 'tools/call',
      params: { name: 'alpha_write' },
    });
    expect(mismatchedConn).toMatchObject({
      success: true,
      data: {
        ok: false,
        error: { code: -32602, message: 'Invalid params' },
      },
    });

    // Non-proxy MCP methods (e.g. tools/list) are rejected at the Zod RPC schema boundary.
    const disallowedMethod = await call('space:appRequest', {
      instanceId: INSTANCE_A,
      method: 'tools/list',
      params: {},
    });
    expect(disallowedMethod).toMatchObject({
      success: false,
      errorCode: 'INVALID_PARAMS',
    });

    expect(executedUpstreamCalls).toEqual([]);

    // Positive controls: explicit ["app"] and omitted visibility (default ["model", "app"]) succeed on their own connection.
    for (const allowedTool of ['alpha_write', 'alpha_default_visible']) {
      const ok = await call('space:appRequest', {
        instanceId: INSTANCE_A,
        connectionId: CONN_A,
        method: 'tools/call',
        params: { name: allowedTool },
      });
      expect(ok).toMatchObject({
        success: true,
        data: { ok: true },
      });
    }
    expect(executedUpstreamCalls).toEqual([
      { connectionId: CONN_A, name: 'alpha_write' },
      { connectionId: CONN_A, name: 'alpha_default_visible' },
    ]);
  });
});
