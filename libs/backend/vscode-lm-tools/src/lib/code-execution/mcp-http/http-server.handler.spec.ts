/**
 * Unit tests for http-server.handler
 *
 * Uses a real http server on port 0 (OS-assigned) for lifecycle tests — mocking
 * Node's http module is brittle and hides wire-level bugs.
 */

import 'reflect-metadata';

import * as http from 'http';
import type { AddressInfo } from 'net';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ptahMcpServerUrl } from '@ptah-extension/cli-agent-runtime';
import { normalizeWorkspaceRoot } from '@ptah-extension/shared';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from '../mcp-core/protocol-dispatcher';
import { PassThrough } from 'node:stream';

import type { Logger } from '@ptah-extension/vscode-core';
import {
  NX_ENTRY_CANDIDATES,
  runCheck,
  type CheckProcess,
  type SpawnCheckProcess,
} from '../mcp-core/run-check.tool';
import { RunCheckArgsSchema } from '../mcp-core/wait-tools-args.schema';
import type {
  IStateStorage,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';

import {
  getConfiguredPort,
  getMcpPortCandidates,
  startHttpServer,
  stopHttpServer,
} from './http-server.handler';
import { McpCallerTokenRegistry } from './mcp-caller-token-registry';
import { McpNotificationHub } from './mcp-notification-hub';
import {
  MCP_AUTH_REQUIRED_MESSAGE,
  MCP_CREDENTIAL_INVALID_MESSAGE,
  MCP_CALLER_FORBIDDEN_MESSAGE,
  MCP_CONTENT_TYPE_MESSAGE,
  MCP_TOOL_DENIED_MESSAGE,
  type McpHttpAuthInput,
  type McpRequestAuth,
} from '../mcp-core/mcp-caller-auth.types';
import type { MCPRequest, MCPResponse } from '../types';
import { mcpAttachmentObserver } from './mcp-attachment-observer';

function createLogger(): jest.Mocked<Logger> {
  return {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as jest.Mocked<Logger>;
}

function createStateStorage(): jest.Mocked<IStateStorage> {
  return {
    get: jest.fn(),
    update: jest.fn().mockResolvedValue(undefined),
    keys: jest.fn(),
  } as unknown as jest.Mocked<IStateStorage>;
}

function createWorkspaceProvider(
  portValue: number | undefined,
): jest.Mocked<IWorkspaceProvider> {
  return {
    getConfiguration: jest.fn((_section, _key, fallback) =>
      portValue === undefined ? fallback : portValue,
    ),
  } as unknown as jest.Mocked<IWorkspaceProvider>;
}

/**
 * An `authenticate` that accepts every caller as privileged, token or not.
 *
 * A suite that tests URL parsing, JSON-RPC shape or connection handling needs
 * an accepted caller and nothing more. Before TASK_2026_2498 such a suite ran
 * with no registry and leaned on the untokened grace path; that path refuses
 * every request now, so the stub stands in for it. Auth itself is covered by
 * the `HTTP caller authentication` suite against a real registry.
 */
function acceptAnyCaller(input: McpHttpAuthInput): McpRequestAuth {
  const kind = input.agentId
    ? 'agent'
    : input.sessionId
      ? 'session'
      : input.workspaceRoot
        ? 'workspace'
        : 'home';
  return {
    ok: true,
    legacy: false,
    binding: {
      kind,
      capability: 'privileged',
      ...(input.agentId === undefined ? {} : { agentId: input.agentId }),
      ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
      ...(input.workspaceRoot === undefined
        ? {}
        : { workspaceRoot: input.workspaceRoot }),
    },
  };
}

// Helper: issue an HTTP request against a live server.
async function fetchPath(
  port: number,
  method: string,
  path: string,
  body?: string,
  headers?: http.OutgoingHttpHeaders,
): Promise<{
  status: number;
  body: string;
  headers: http.IncomingHttpHeaders;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: 'localhost',
        port,
        method,
        path,
        headers: {
          ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          ...headers,
        },
      },
      (res) => {
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode ?? 0,
            body: data,
            headers: res.headers,
          }),
        );
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('getConfiguredPort', () => {
  it('returns configured port when present', () => {
    const provider = createWorkspaceProvider(54321);
    expect(getConfiguredPort(provider)).toBe(54321);
  });

  it('falls back to 51820 default when configuration is missing', () => {
    const provider = createWorkspaceProvider(undefined);
    expect(getConfiguredPort(provider)).toBe(51820);
    expect(provider.getConfiguration).toHaveBeenCalledWith(
      'ptah',
      'mcpPort',
      51820,
    );
  });

  it('falls back to 51820 when getConfiguration returns null', () => {
    const provider = {
      getConfiguration: jest.fn(() => null),
    } as unknown as jest.Mocked<IWorkspaceProvider>;
    expect(getConfiguredPort(provider)).toBe(51820);
  });
});

describe('getMcpPortCandidates', () => {
  it('returns the configured port and next two valid ports', () => {
    expect(getMcpPortCandidates(51820)).toEqual([51820, 51821, 51822]);
  });

  it('does not overflow the valid TCP port range', () => {
    expect(getMcpPortCandidates(65535)).toEqual([65535]);
  });
});

describe('HTTP server lifecycle', () => {
  let logger: jest.Mocked<Logger>;
  let state: jest.Mocked<IStateStorage>;
  let server: http.Server | null = null;

  beforeEach(() => {
    logger = createLogger();
    state = createStateStorage();
    server = null;
  });

  afterEach(async () => {
    if (server) {
      await stopHttpServer(server, state, logger);
      server = null;
    }
  });

  it('starts on an OS-assigned port and records it in state storage', async () => {
    const result = await startHttpServer({
      port: 0,
      logger,
      workspaceState: state,
      onMCPRequest: jest.fn(),
    });
    server = result.server;

    expect(result.port).toBeGreaterThan(0);
    expect(state.update).toHaveBeenCalledWith('ptah.mcp.port', result.port);
    expect(logger.info).toHaveBeenCalledWith(
      expect.stringContaining(`http://localhost:${result.port}`),
      'CodeExecutionMCP',
    );
  });

  it('clears port state on stop', async () => {
    const result = await startHttpServer({
      port: 0,
      logger,
      workspaceState: state,
      onMCPRequest: jest.fn(),
    });
    await stopHttpServer(result.server, state, logger);
    server = null; // already stopped

    expect(state.update).toHaveBeenCalledWith('ptah.mcp.port', undefined);
    expect(logger.info).toHaveBeenCalledWith(
      'CodeExecutionMCP server stopped',
      'CodeExecutionMCP',
    );
  });

  it('stopHttpServer is a no-op when server is null', async () => {
    await expect(stopHttpServer(null, state, logger)).resolves.toBeUndefined();
    expect(state.update).not.toHaveBeenCalled();
  });

  it('retries on the next deterministic port when configured port is already in use', async () => {
    // Occupy a port first. An OS-assigned port has room for the next two candidates.
    const occupier = http.createServer();
    await new Promise<void>((resolve) =>
      occupier.listen(0, 'localhost', resolve),
    );
    const occupiedPort = (occupier.address() as AddressInfo).port;

    try {
      const result = await startHttpServer({
        port: occupiedPort,
        logger,
        workspaceState: state,
        onMCPRequest: jest.fn(),
      });
      server = result.server;

      expect(result.port).toBe(occupiedPort + 1);
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        `MCP port ${occupiedPort} (EADDRINUSE) unavailable; ` +
          `another running Ptah instance is most likely already listening there. ` +
          `Started on port ${occupiedPort + 1} instead.`,
      );
    } finally {
      await new Promise<void>((resolve) => occupier.close(() => resolve()));
    }
  });

  // TASK_2026_354: every candidate port is attempted against the SAME
  // `http.Server`. The success callback used to be handed to
  // `server.listen(port, host, cb)`, which registers a ONE-TIME 'listening'
  // listener — and "one-time" only consumes it when it fires. A candidate that
  // failed with EADDRINUSE left its listener attached, so the next candidate's
  // single 'listening' event reached both: the started line was logged, and
  // `ptah.mcp.port` written, once per ATTEMPTED port. That is the duplicate
  // pair at tmp/logs/log.log:551-552.
  it('logs the started line exactly once even after a port fallback', async () => {
    const occupier = http.createServer();
    await new Promise<void>((resolve) =>
      occupier.listen(0, 'localhost', resolve),
    );
    const occupiedPort = (occupier.address() as AddressInfo).port;

    try {
      const result = await startHttpServer({
        port: occupiedPort,
        logger,
        workspaceState: state,
        onMCPRequest: jest.fn(),
      });
      server = result.server;

      const startedLines = logger.info.mock.calls.filter(([message]) =>
        String(message).includes('CodeExecutionMCP server started'),
      );
      expect(startedLines).toHaveLength(1);
      expect(startedLines[0][0]).toBe(
        `CodeExecutionMCP server started on http://localhost:${result.port}`,
      );

      // The same leak wrote the port to workspace state twice.
      const portWrites = state.update.mock.calls.filter(
        ([key]) => key === 'ptah.mcp.port',
      );
      expect(portWrites).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => occupier.close(() => resolve()));
    }
  });

  it('tries no more than the configured port and next two ports after collisions', async () => {
    const first = http.createServer();
    await new Promise<void>((resolve) => first.listen(0, 'localhost', resolve));
    const basePort = (first.address() as AddressInfo).port;
    const second = http.createServer();
    const third = http.createServer();
    await new Promise<void>((resolve) =>
      second.listen(basePort + 1, 'localhost', resolve),
    );
    await new Promise<void>((resolve) =>
      third.listen(basePort + 2, 'localhost', resolve),
    );

    try {
      await expect(
        startHttpServer({
          port: basePort,
          logger,
          workspaceState: state,
          onMCPRequest: jest.fn(),
        }),
      ).rejects.toMatchObject({ code: 'EADDRINUSE' });
      // One warning per start, naming every port that was refused and the fact
      // that nothing was left to fall back to.
      expect(logger.warn).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        `MCP ports ${basePort} (EADDRINUSE), ${basePort + 1} (EADDRINUSE), ` +
          `${basePort + 2} (EADDRINUSE) unavailable; ` +
          `another running Ptah instance is most likely already listening there. ` +
          `No fallback port left - the MCP server did not start.`,
      );
      // The reader gets ASCII: a boot log piped through a legacy Windows
      // console renders typographic punctuation as mojibake.
      const [warning] = logger.warn.mock.calls[0];
      // eslint-disable-next-line no-control-regex
      expect(String(warning)).toMatch(/^[\x00-\x7F]*$/);
    } finally {
      await Promise.all(
        [first, second, third].map(
          (occupier) =>
            new Promise<void>((resolve) => occupier.close(() => resolve())),
        ),
      );
    }
  });
});

describe('HTTP request handling', () => {
  let logger: jest.Mocked<Logger>;
  let state: jest.Mocked<IStateStorage>;
  let server: http.Server | null = null;
  let port = 0;
  let onMCPRequest: jest.Mock<Promise<MCPResponse>, [MCPRequest]>;

  it('records successful initialize by URL agent id and bound port', async () => {
    const waiting = mcpAttachmentObserver.waitFor('lane-a', port, 1000);
    await fetchPath(
      port,
      'POST',
      '/agent/lane-a',
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
    );
    expect(await waiting).toMatchObject({
      agentId: 'lane-a',
      port,
      method: 'initialize',
    });
    expect(mcpAttachmentObserver.get('lane-b', port)).toBeUndefined();
    await fetchPath(
      port,
      'POST',
      '/agent/bad%2Fid',
      JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'initialize' }),
    );
    expect(mcpAttachmentObserver.get('bad/id', port)).toBeUndefined();
    await fetchPath(
      port,
      'POST',
      '/agent/lane-b',
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call' }),
    );
    expect(mcpAttachmentObserver.get('lane-b', port)).toBeUndefined();
    onMCPRequest.mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: 3,
      error: { code: -1, message: 'bad' },
    });
    await fetchPath(
      port,
      'POST',
      '/agent/lane-b',
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'initialize' }),
    );
    expect(mcpAttachmentObserver.get('lane-b', port)).toBeUndefined();
    mcpAttachmentObserver.clear();
  });

  beforeEach(async () => {
    logger = createLogger();
    state = createStateStorage();
    onMCPRequest = jest.fn(async (req: MCPRequest) => ({
      jsonrpc: '2.0' as const,
      id: req.id,
      result: { echoed: req.method },
    }));
    const result = await startHttpServer({
      port: 0,
      logger,
      workspaceState: state,
      onMCPRequest,
      authenticate: acceptAnyCaller,
    });
    server = result.server;
    port = result.port;
  });

  afterEach(async () => {
    if (server) {
      await stopHttpServer(server, state, logger);
      server = null;
    }
  });

  it('rejects OPTIONS with 403 and sets no CORS headers', async () => {
    const { status, body, headers } = await fetchPath(port, 'OPTIONS', '/');
    expect(status).toBe(403);
    expect(body).toBe('');
    expect(headers['access-control-allow-origin']).toBeUndefined();
    expect(headers['access-control-allow-methods']).toBeUndefined();
    expect(headers['access-control-allow-headers']).toBeUndefined();
  });

  it('responds 200 with status ok on GET /health', async () => {
    const { status, body } = await fetchPath(port, 'GET', '/health');
    expect(status).toBe(200);
    expect(JSON.parse(body)).toEqual({ status: 'ok' });
  });

  it('responds 200 with status ok on GET / root probe', async () => {
    const { status, body } = await fetchPath(port, 'GET', '/');
    expect(status).toBe(200);
    expect(JSON.parse(body)).toEqual({ status: 'ok' });
  });

  it('returns 405 Method Not Allowed for non-POST, non-GET methods', async () => {
    const { status, body } = await fetchPath(port, 'PUT', '/');
    expect(status).toBe(405);
    expect(JSON.parse(body)).toEqual({ error: 'Method not allowed' });
  });

  it('routes POST requests through onMCPRequest handler', async () => {
    const { status, body } = await fetchPath(
      port,
      'POST',
      '/',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 42,
        method: 'tools/list',
      }),
    );
    expect(status).toBe(200);
    expect(onMCPRequest).toHaveBeenCalledWith(
      expect.objectContaining({ id: 42, method: 'tools/list' }),
    );
    const parsed = JSON.parse(body) as MCPResponse;
    expect(parsed.id).toBe(42);
    expect(parsed.result).toEqual({ echoed: 'tools/list' });
  });

  it('returns 202 with no body for a JSON-RPC notification (no id field)', async () => {
    const { status, body } = await fetchPath(
      port,
      'POST',
      '/',
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized',
      }),
    );
    expect(status).toBe(202);
    expect(body).toBe('');
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('returns 202 with no body for a batch of only notifications and responses', async () => {
    const { status, body } = await fetchPath(
      port,
      'POST',
      '/',
      JSON.stringify([
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        {
          jsonrpc: '2.0',
          method: 'notifications/cancelled',
          params: { requestId: 3 },
        },
        { jsonrpc: '2.0', id: 'srv-1', result: {} },
        {
          jsonrpc: '2.0',
          id: 'srv-2',
          error: { code: -32601, message: 'nope' },
        },
      ]),
    );
    expect(status).toBe(202);
    expect(body).toBe('');
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('returns 202 with no body for a single JSON-RPC response', async () => {
    const { status, body } = await fetchPath(
      port,
      'POST',
      '/',
      JSON.stringify({ jsonrpc: '2.0', id: 'srv-1', result: { ok: true } }),
    );
    expect(status).toBe(202);
    expect(body).toBe('');
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('keeps 400 Invalid Request for a mixed batch and an empty batch', async () => {
    for (const batch of [
      [
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 7, method: 'tools/list' },
      ],
      [],
    ]) {
      const { status, body } = await fetchPath(
        port,
        'POST',
        '/',
        JSON.stringify(batch),
      );
      expect(status).toBe(400);
      expect(JSON.parse(body)).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      });
    }
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('dispatches a body with an id and a method as a request, not a response', async () => {
    const { status } = await fetchPath(
      port,
      'POST',
      '/',
      JSON.stringify({ jsonrpc: '2.0', id: 'srv-1', method: 'x', result: {} }),
    );
    // Has an id and a method: a request. Its stray `result` passes through
    // the envelope, so it is dispatched like any request.
    expect(status).toBe(200);
  });

  it('stamps _callerSessionId from /session/{id} URL onto request', async () => {
    await fetchPath(
      port,
      'POST',
      '/session/tab-abc',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
      }),
    );
    expect(onMCPRequest).toHaveBeenCalledWith(
      expect.objectContaining({ _callerSessionId: 'tab-abc' }),
    );
  });

  it('URL-decodes session IDs with special characters', async () => {
    await fetchPath(
      port,
      'POST',
      '/session/tab%20one',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
      }),
    );
    expect(onMCPRequest).toHaveBeenCalledWith(
      expect.objectContaining({ _callerSessionId: 'tab one' }),
    );
  });

  it('returns 400 parse error for malformed JSON', async () => {
    const { status, body } = await fetchPath(port, 'POST', '/', '{not json');
    expect(status).toBe(400);
    const parsed = JSON.parse(body) as MCPResponse;
    expect(parsed.error).toBeDefined();
    expect(parsed.error?.code).toBe(-32700);
    expect(parsed.error?.message).toBe('Parse error');
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it.each([
    ['a JSON scalar', '42'],
    ['a missing method', JSON.stringify({ jsonrpc: '2.0', id: 1 })],
    [
      'a non-string method',
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 7 }),
    ],
    [
      'the wrong JSON-RPC version',
      JSON.stringify({ jsonrpc: '1.0', id: 1, method: 'tools/list' }),
    ],
  ])(
    'returns a fixed Invalid Request response for %s',
    async (_case, input) => {
      const { status, body } = await fetchPath(port, 'POST', '/', input);

      expect(status).toBe(400);
      expect(JSON.parse(body)).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request' },
      });
      expect(onMCPRequest).not.toHaveBeenCalled();
    },
  );

  it('does not stamp _callerSessionId when URL path has no /session/ prefix', async () => {
    await fetchPath(
      port,
      'POST',
      '/other/path',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
      }),
    );
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerSessionId).toBeUndefined();
  });

  // -------------------------------------------------------------------------
  // Caller-workspace URL grammar (TASK_2026_364, Batch A).
  //
  // The accepted grammar is CLOSED. Exactly four shapes parse:
  //   /                               → anonymous (neither field stamped)
  //   /session/{id}                   → session only
  //   /workspace/{root}               → workspace only
  //   /session/{id}/workspace/{root}  → both — the ONLY combined order
  // An optional terminal /profile/{name} may follow these shapes (TASK_2026_595).
  // Invalid trailing path segments still leave the workspace unset.
  // -------------------------------------------------------------------------

  const toolsCallBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
  });

  it.each([
    ['/session/s1/profile/apps', 's1', undefined, undefined, 'apps'],
    [
      '/agent/a1/workspace/D%3A%5Cx/profile/apps',
      undefined,
      'a1',
      'D:\\x',
      'apps',
    ],
    ['/workspace/w/profile/apps/', undefined, undefined, 'w', 'apps'],
    ['/workspace/w/profile/apps?x=1', undefined, undefined, 'w', 'apps'],
    ['/profile/apps', undefined, undefined, undefined, 'apps'],
    ['/profile/%61pps', undefined, undefined, undefined, 'apps'],
    ['/profile/admin', undefined, undefined, undefined, 'admin'],
    ['/profile/apps/session/s1', undefined, undefined, undefined, undefined],
    ['/session/profile/apps', 'profile', undefined, undefined, undefined],
    ['/workspace/w/profile', undefined, undefined, undefined, undefined],
  ])(
    'parses the closed profile grammar: %s',
    async (url, session, agent, workspace, profile) => {
      await fetchPath(port, 'POST', url as string, toolsCallBody);
      const call = onMCPRequest.mock.calls[0][0];
      expect(call._callerSessionId).toBe(session);
      expect(call._callerAgentId).toBe(agent);
      expect(call._callerWorkspaceRoot).toBe(workspace);
      expect(call._callerToolProfile).toBe(profile);
    },
  );

  it('drops a forged body profile when the URL carries none', async () => {
    await fetchPath(
      port,
      'POST',
      '/session/s1',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        _callerToolProfile: 'apps',
      }),
    );
    expect(onMCPRequest.mock.calls[0][0]._callerToolProfile).toBeUndefined();
  });

  it.each(['/profile/%ZZ', '/profile/%E0%A4', '/session/s1/profile/%E0%A4'])(
    'returns a parse error for an invalid profile escape: %s',
    async (url) => {
      const response = await fetchPath(port, 'POST', url, toolsCallBody);
      expect(response.status).toBe(400);
      expect((JSON.parse(response.body) as MCPResponse).error?.code).toBe(
        -32700,
      );
      expect(onMCPRequest).not.toHaveBeenCalled();
    },
  );

  it('stamps _callerWorkspaceRoot from /workspace/{root} and leaves the session unset', async () => {
    await fetchPath(port, 'POST', '/workspace/ws-plain', toolsCallBody);
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerWorkspaceRoot).toBe('ws-plain');
    expect(call._callerSessionId).toBeUndefined();
  });

  it('round-trips an encodeURIComponent-encoded Windows workspace root exactly', async () => {
    const windowsRoot = 'D:\\projects\\ptah-extension';
    await fetchPath(
      port,
      'POST',
      `/workspace/${encodeURIComponent(windowsRoot)}`,
      toolsCallBody,
    );
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerWorkspaceRoot).toBe(windowsRoot);
  });

  it('stamps both fields from /session/{id}/workspace/{root} — the only combined order', async () => {
    const windowsRoot = 'D:\\projects\\ptah-extension';
    await fetchPath(
      port,
      'POST',
      `/session/tab-abc/workspace/${encodeURIComponent(windowsRoot)}`,
      toolsCallBody,
    );
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerSessionId).toBe('tab-abc');
    expect(call._callerWorkspaceRoot).toBe(windowsRoot);
  });

  it('does not stamp _callerWorkspaceRoot from a session-only URL', async () => {
    await fetchPath(port, 'POST', '/session/tab-abc', toolsCallBody);
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerSessionId).toBe('tab-abc');
    expect(call._callerWorkspaceRoot).toBeUndefined();
  });

  it('REJECTS the reversed order /workspace/{root}/session/{id} entirely', async () => {
    // Neither field parses: the session segment is not leading and the
    // workspace segment is not terminal. Half-parsing this shape would
    // attribute the call to a workspace while dropping the session silently.
    await fetchPath(
      port,
      'POST',
      '/workspace/ws-x/session/tab-abc',
      toolsCallBody,
    );
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerSessionId).toBeUndefined();
    expect(call._callerWorkspaceRoot).toBeUndefined();
  });

  it('REJECTS a workspace segment behind an unknown prefix', async () => {
    await fetchPath(port, 'POST', '/other/workspace/ws-x', toolsCallBody);
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerWorkspaceRoot).toBeUndefined();
  });

  it('REJECTS trailing path segments after the workspace root', async () => {
    await fetchPath(port, 'POST', '/workspace/ws-x/extra', toolsCallBody);
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerWorkspaceRoot).toBeUndefined();
  });

  it('accepts a trailing slash and a query string after the workspace root', async () => {
    await fetchPath(port, 'POST', '/workspace/ws-x/?probe=1', toolsCallBody);
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerWorkspaceRoot).toBe('ws-x');
  });

  // --- /agent/{id} — spawned-agent identity (TASK_2026_402) ----------------

  it('stamps both fields from /agent/{id}/workspace/{root} — the only combined order', async () => {
    const windowsRoot = 'D:\\projects\\ptah-extension';
    await fetchPath(
      port,
      'POST',
      `/agent/agent-abc/workspace/${encodeURIComponent(windowsRoot)}`,
      toolsCallBody,
    );
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerAgentId).toBe('agent-abc');
    expect(call._callerWorkspaceRoot).toBe(windowsRoot);
    // A spawned agent carries no session id — the two leading kinds are
    // mutually exclusive.
    expect(call._callerSessionId).toBeUndefined();
  });

  it('stamps _callerAgentId from an agent-only URL', async () => {
    await fetchPath(port, 'POST', '/agent/agent-abc', toolsCallBody);
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerAgentId).toBe('agent-abc');
    expect(call._callerWorkspaceRoot).toBeUndefined();
  });

  it('URL-decodes an agent id containing encoded separators', async () => {
    await fetchPath(
      port,
      'POST',
      `/agent/${encodeURIComponent('a/b?c')}/workspace/ws-x`,
      toolsCallBody,
    );
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerAgentId).toBe('a/b?c');
    expect(call._callerWorkspaceRoot).toBe('ws-x');
  });

  it('does not stamp _callerAgentId when the URL carries no /agent/ prefix', async () => {
    await fetchPath(port, 'POST', '/workspace/ws-x', toolsCallBody);
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerAgentId).toBeUndefined();
  });

  it('REJECTS the reversed order /workspace/{root}/agent/{id} entirely', async () => {
    // Neither field parses: the agent segment is not leading and the workspace
    // segment is not terminal. Half-parsing this shape would hand
    // `ptah_agent_report` an identity the URL grammar never sanctioned.
    await fetchPath(
      port,
      'POST',
      '/workspace/ws-x/agent/agent-abc',
      toolsCallBody,
    );
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerAgentId).toBeUndefined();
    expect(call._callerWorkspaceRoot).toBeUndefined();
  });

  it('REJECTS an agent segment behind an unknown prefix', async () => {
    await fetchPath(port, 'POST', '/other/agent/agent-abc', toolsCallBody);
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerAgentId).toBeUndefined();
  });

  it('REJECTS /agent/{id}/session/{id} — the session segment must lead', async () => {
    await fetchPath(
      port,
      'POST',
      '/agent/agent-abc/session/tab-x',
      toolsCallBody,
    );
    const call = onMCPRequest.mock.calls[0][0];
    expect(call._callerAgentId).toBe('agent-abc');
    expect(call._callerSessionId).toBeUndefined();
    expect(call._callerWorkspaceRoot).toBeUndefined();
  });
});

/**
 * Task 10.1 regression: a caller that drops the connection before the reply
 * aborts `request._abortSignal`, which stops `run_check` (tree kill). A
 * completed reply never aborts.
 */
describe('request abort on early close', () => {
  class FakeProcess extends EventEmitter {
    readonly stdout = new PassThrough();
    readonly stderr = new PassThrough();
    readonly pid = 5150;
  }

  let server: http.Server | null = null;
  let root: string;
  const logger = createLogger();
  const state = createStateStorage();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'ptah-http-abort-'));
  });

  afterEach(async () => {
    await stopHttpServer(server, state, logger);
    server = null;
    rmSync(root, { recursive: true, force: true });
  });

  async function serve(
    onMCPRequest: (request: MCPRequest) => Promise<MCPResponse>,
  ): Promise<number> {
    const result = await startHttpServer({
      port: 0,
      logger,
      workspaceState: state,
      onMCPRequest,
      authenticate: acceptAnyCaller,
    });
    server = result.server;
    return (server.address() as AddressInfo).port;
  }

  /** POST a tools/call and destroy the socket once `ready` resolves. */
  function postThenDrop(port: number, ready: Promise<void>): void {
    const req = http.request({
      host: 'localhost',
      port,
      method: 'POST',
      path: '/',
      headers: { 'Content-Type': 'application/json' },
    });
    req.on('error', () => undefined);
    req.end(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {},
      }),
    );
    void ready.then(() => req.destroy());
  }

  async function until(check: () => boolean): Promise<void> {
    const deadline = Date.now() + 5_000;
    while (!check() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(check()).toBe(true);
  }

  it('kills the run_check tree when the connection closes mid-run', async () => {
    const entry = join(root, ...NX_ENTRY_CANDIDATES[0]);
    mkdirSync(join(entry, '..'), { recursive: true });
    writeFileSync(entry, '');
    const child = new FakeProcess();
    let spawned!: () => void;
    const spawnedPromise = new Promise<void>((r) => (spawned = r));
    const killTree = jest.fn(async () => {
      child.stdout.end();
      child.stderr.end();
      setImmediate(() => child.emit('close', null, 'SIGTERM'));
    });
    let verdict: string | undefined;

    const port = await serve(async (request) => {
      const outcome = await runCheck(
        RunCheckArgsSchema.parse({ project: 'app', targets: ['test'] }),
        {
          workspaceRoot: root,
          spawnProcess: (() => {
            setImmediate(spawned);
            return child as unknown as CheckProcess;
          }) as unknown as SpawnCheckProcess,
          killTree,
          signal: request._abortSignal,
        },
      );
      verdict = outcome.structured.verdict;
      return { jsonrpc: '2.0', id: request.id, result: {} };
    });
    postThenDrop(port, spawnedPromise);

    await until(() => verdict !== undefined);
    expect(killTree).toHaveBeenCalledWith(5150);
    expect(verdict).toBe('cancelled');
  });

  it('does not abort a request whose reply was written', async () => {
    let seen: AbortSignal | undefined;
    const port = await serve(async (request) => {
      seen = request._abortSignal;
      return { jsonrpc: '2.0', id: request.id, result: {} };
    });
    const res = await fetchPath(
      port,
      'POST',
      '/',
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    );
    expect(res.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(seen).toBeInstanceOf(AbortSignal);
    expect(seen?.aborted).toBe(false);
  });

  it('never takes the signal from the request body', async () => {
    let seen: unknown;
    const port = await serve(async (request) => {
      seen = request._abortSignal;
      return { jsonrpc: '2.0', id: request.id, result: {} };
    });
    await fetchPath(
      port,
      'POST',
      '/',
      JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/list',
        _abortSignal: { aborted: true },
      }),
    );
    expect(seen).toBeInstanceOf(AbortSignal);
    expect((seen as AbortSignal).aborted).toBe(false);
  });
});

describe('HTTP caller authentication', () => {
  let server: http.Server | null = null;
  let port = 0;
  const logger = createLogger();
  const state = createStateStorage();
  let onMCPRequest: jest.Mock<Promise<MCPResponse>, [MCPRequest]>;
  const credentialLogger = {
    debug(): void {
      return undefined;
    },
    info(): void {
      return undefined;
    },
    warn(): void {
      return undefined;
    },
    error(): void {
      return undefined;
    },
  };
  const jsonBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 9,
    method: 'initialize',
  });

  beforeEach(() => {
    onMCPRequest = jest.fn(async (request: MCPRequest) => ({
      jsonrpc: '2.0' as const,
      id: request.id,
      result: { method: request.method },
    }));
  });

  afterEach(async () => {
    if (server) {
      await stopHttpServer(server, state, logger);
      server = null;
    }
  });

  async function listen(
    authenticate?: (input: McpHttpAuthInput) => McpRequestAuth,
  ): Promise<void> {
    const result = await startHttpServer({
      port: 0,
      logger,
      workspaceState: state,
      onMCPRequest,
      ...(authenticate === undefined ? {} : { authenticate }),
    });
    server = result.server;
    port = result.port;
  }

  function seenRequest(): MCPRequest {
    const request = onMCPRequest.mock.calls[0]?.[0];
    if (request === undefined) {
      throw new Error('expected an MCP request');
    }
    return request;
  }

  it('rejects a non-loopback Host with an empty 403 and no CORS', async () => {
    await listen();
    const { status, body, headers } = await fetchPath(
      port,
      'POST',
      '/',
      jsonBody,
      { host: 'evil.example' },
    );
    expect(status).toBe(403);
    expect(body).toBe('');
    expect(headers['access-control-allow-origin']).toBeUndefined();
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('rejects a loopback Host that names a different port', async () => {
    await listen();
    const { status, body } = await fetchPath(port, 'POST', '/', jsonBody, {
      host: '127.0.0.1:1',
    });
    expect(status).toBe(403);
    expect(body).toBe('');
  });

  it('rejects a present Origin with an empty 403 and no CORS', async () => {
    await listen();
    const { status, body, headers } = await fetchPath(
      port,
      'POST',
      '/',
      jsonBody,
      { origin: 'http://evil.example' },
    );
    expect(status).toBe(403);
    expect(body).toBe('');
    expect(headers['access-control-allow-origin']).toBeUndefined();
    expect(headers['access-control-allow-methods']).toBeUndefined();
  });

  it('rejects OPTIONS with an empty 403', async () => {
    await listen();
    const { status, body, headers } = await fetchPath(port, 'OPTIONS', '/');
    expect(status).toBe(403);
    expect(body).toBe('');
    expect(headers['access-control-allow-origin']).toBeUndefined();
  });

  it('rejects a non-json content type with 415', async () => {
    await listen();
    const { status, body } = await fetchPath(port, 'POST', '/', jsonBody, {
      'content-type': 'text/plain',
    });
    expect(status).toBe(415);
    expect(JSON.parse(body)).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32001, message: MCP_CONTENT_TYPE_MESSAGE },
    });
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('accepts application/json with a charset for a tokened caller', async () => {
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    const token = registry.issue(
      { kind: 'session', sessionId: 'tab-1', capability: 'privileged' },
      'tab-1',
      60_000,
    );
    await listen((input) => registry.authorize(input));
    const { status } = await fetchPath(
      port,
      'POST',
      '/session/tab-1',
      jsonBody,
      {
        'content-type': 'application/json; charset=utf-8',
        authorization: `Bearer ${token}`,
      },
    );
    expect(status).toBe(200);
    expect(seenRequest()._callerCapability).toBe('privileged');
  });

  it('returns 401 for an unknown, expired, or revoked token', async () => {
    const clock = { now: 5_000 };
    const registry = new McpCallerTokenRegistry({
      logger: credentialLogger,
      now: () => clock.now,
    });
    const live = registry.issue(
      { kind: 'agent', agentId: 'lane-a', capability: 'privileged' },
      'lane-a',
      60_000,
    );
    const expired = registry.issue(
      { kind: 'agent', agentId: 'lane-a', capability: 'privileged' },
      'lane-old',
      -1,
    );
    const laneReport = registry.issue(
      { kind: 'agent', agentId: 'lane-report', capability: 'lane-report' },
      'lane-report',
      60_000,
    );
    registry.revokeSubject('lane-report');
    registry.revokeSubject('lane-a');
    await listen((input) => registry.authorize(input));

    for (const token of ['c'.repeat(43), expired, live, laneReport]) {
      const { status, body } = await fetchPath(
        port,
        'POST',
        '/agent/lane-a',
        jsonBody,
        { authorization: `Bearer ${token}` },
      );
      expect(status).toBe(401);
      expect(body).not.toContain(token);
      expect(body).toContain('unknown, expired or was revoked');
      expect(JSON.parse(body)).toEqual({
        jsonrpc: '2.0',
        id: null,
        error: { code: -32001, message: MCP_CREDENTIAL_INVALID_MESSAGE },
      });
    }
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('returns 403 when a valid token is presented on another identity', async () => {
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    const token = registry.issue(
      { kind: 'agent', agentId: 'lane-a', capability: 'privileged' },
      'lane-a',
      60_000,
    );
    await listen((input) => registry.authorize(input));
    const { status, body } = await fetchPath(
      port,
      'POST',
      '/agent/other',
      jsonBody,
      { authorization: `Bearer ${token}` },
    );
    expect(status).toBe(403);
    expect(body).not.toContain(token);
    const attempt = mcpAttachmentObserver.getAttempt('other', port);
    expect(attempt).toMatchObject({
      agentId: 'other',
      port,
      reason: 'forbidden',
      method: 'POST',
    });
    expect(Object.keys(attempt ?? {})).toEqual([
      'agentId',
      'port',
      'reason',
      'method',
      'time',
    ]);
    expect(JSON.stringify(attempt)).not.toContain(token);
    expect(JSON.parse(body)).toEqual({
      jsonrpc: '2.0',
      id: null,
      error: { code: -32003, message: MCP_CALLER_FORBIDDEN_MESSAGE },
    });
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it.each(['/projects/x y/', 'D:\\projects\\x y'])(
    'accepts a workspace-bound session URL and rejects the session-only URL: %s',
    async (workspaceRoot) => {
      const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
      const token = registry.issue(
        {
          kind: 'session',
          sessionId: 'tab-abc',
          workspaceRoot,
          capability: 'privileged',
        },
        'fake-test-session',
        60_000,
      );
      await listen((input) => registry.authorize(input));
      const headers = { authorization: `Bearer ${token}` };
      const accepted = await fetchPath(
        port,
        'POST',
        `/session/tab-abc/workspace/${encodeURIComponent(workspaceRoot)}`,
        jsonBody,
        headers,
      );
      expect(accepted.status).toBe(200);
      expect(seenRequest()._callerWorkspaceRoot).toBe(workspaceRoot);
      const rejected = await fetchPath(
        port,
        'POST',
        '/session/tab-abc',
        jsonBody,
        headers,
      );
      expect(rejected.status).toBe(403);
      expect(JSON.parse(rejected.body).error.code).toBe(-32003);
      expect(onMCPRequest).toHaveBeenCalledTimes(1);
    },
  );

  it('returns 403 when a lane-report token names another agent', async () => {
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    const token = registry.issue(
      { kind: 'agent', agentId: 'lane-a', capability: 'lane-report' },
      'lane-a',
      60_000,
    );
    await listen((input) => registry.authorize(input));
    const reportBody = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'ptah_agent_report', arguments: { message: 'report' } },
    });
    const { status, body } = await fetchPath(
      port,
      'POST',
      '/agent/lane-b',
      reportBody,
      { authorization: `Bearer ${token}` },
    );
    expect(status).toBe(403);
    expect(JSON.parse(body).error.code).toBe(-32003);
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  describe('a declared root must equal the root of the credential', () => {
    const boundRoot = '/ws-a';
    const otherRoot = '/ws-b';
    const cases = [
      {
        kind: 'workspace' as const,
        binding: {},
        path: (root: string) => `/workspace/${encodeURIComponent(root)}`,
      },
      {
        kind: 'internal-query' as const,
        binding: {},
        path: (root: string) => `/workspace/${encodeURIComponent(root)}`,
      },
      {
        kind: 'session' as const,
        binding: { sessionId: 'tab-a' },
        path: (root: string) =>
          `/session/tab-a/workspace/${encodeURIComponent(root)}`,
      },
      {
        kind: 'agent' as const,
        binding: { agentId: 'lane-a' },
        path: (root: string) =>
          `/agent/lane-a/workspace/${encodeURIComponent(root)}`,
      },
    ];

    it.each(cases)(
      'refuses a $kind credential on a URL that declares another root',
      async ({ kind, binding, path }) => {
        const registry = new McpCallerTokenRegistry({
          logger: credentialLogger,
        });
        const token = registry.issue(
          {
            kind,
            ...binding,
            workspaceRoot: boundRoot,
            capability: 'read-only',
          },
          `bound-${kind}`,
          60_000,
        );
        await listen((input) => registry.authorize(input));
        const headers = { authorization: `Bearer ${token}` };

        const refused = await fetchPath(
          port,
          'POST',
          path(otherRoot),
          jsonBody,
          headers,
        );
        expect(refused.status).toBe(403);
        expect(JSON.parse(refused.body).error.code).toBe(-32003);
        expect(onMCPRequest).not.toHaveBeenCalled();

        const accepted = await fetchPath(
          port,
          'POST',
          path(boundRoot),
          jsonBody,
          headers,
        );
        expect(accepted.status).toBe(200);
        expect(seenRequest()._callerWorkspaceRoot).toBe(boundRoot);
      },
    );

    it.each(cases)(
      'refuses a $kind credential on a URL that declares no root',
      async ({ kind, binding }) => {
        const registry = new McpCallerTokenRegistry({
          logger: credentialLogger,
        });
        const token = registry.issue(
          {
            kind,
            ...binding,
            workspaceRoot: boundRoot,
            capability: 'read-only',
          },
          `rootless-${kind}`,
          60_000,
        );
        await listen((input) => registry.authorize(input));
        const rootless =
          kind === 'session'
            ? '/session/tab-a'
            : kind === 'agent'
              ? '/agent/lane-a'
              : '/';
        const { status } = await fetchPath(port, 'POST', rootless, jsonBody, {
          authorization: `Bearer ${token}`,
        });
        expect(status).toBe(403);
        expect(onMCPRequest).not.toHaveBeenCalled();
      },
    );

    it('refuses a credential without a root on a URL that declares one', async () => {
      const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
      const token = registry.issue(
        { kind: 'agent', agentId: 'lane-a', capability: 'lane-report' },
        'rootless-lane',
        60_000,
      );
      await listen((input) => registry.authorize(input));
      const { status } = await fetchPath(
        port,
        'POST',
        `/agent/lane-a/workspace/${encodeURIComponent(otherRoot)}`,
        jsonBody,
        { authorization: `Bearer ${token}` },
      );
      expect(status).toBe(403);
      expect(onMCPRequest).not.toHaveBeenCalled();
    });

    it('refuses a URL that declares a root without a credential', async () => {
      const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
      await listen((input) => registry.authorize(input));
      const { status } = await fetchPath(
        port,
        'POST',
        `/workspace/${encodeURIComponent(otherRoot)}`,
        jsonBody,
      );
      expect(status).toBe(401);
      expect(onMCPRequest).not.toHaveBeenCalled();
    });
  });

  it('attributes a nested spawn from the generated authenticated lane URL only to that lane', async () => {
    const laneId = 'nested-lane';
    const ancestor = join(tmpdir(), 'workspace-a');
    const parentFolder = join(tmpdir(), 'workspace-b');
    const workspace = join(parentFolder, 'sub');
    const worktree = join(workspace, '.claude-worktrees', 'lane');
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    const token = registry.issue(
      {
        kind: 'agent',
        agentId: laneId,
        workspaceRoot: worktree,
        capability: 'privileged',
      },
      laneId,
      60_000,
    );
    const recordBypass = jest.fn();
    const spawn = jest.fn(async () => ({
      agentId: 'new-lane',
      cli: 'codex',
      status: 'running',
      startedAt: new Date().toISOString(),
    }));
    const deps: ProtocolHandlerDependencies = {
      ptahAPI: {
        agent: { spawn, list: async () => [] },
        route: { readSpawnRoutingPolicy: () => 'advise', recordBypass },
      } as unknown as ProtocolHandlerDependencies['ptahAPI'],
      permissionPromptService:
        {} as ProtocolHandlerDependencies['permissionPromptService'],
      logger,
      workspaceProvider: {
        getWorkspaceFolders: () => [ancestor, parentFolder, workspace],
      },
      getSessionWorkspace: () => ancestor,
    };
    onMCPRequest.mockImplementation(async (request) => {
      expect(request._callerSessionId).toBeUndefined();
      return (
        (await handleMCPRequest(request, deps)) ?? fail('Expected a response')
      );
    });
    await listen((input) => registry.authorize(input));
    const url = new URL(ptahMcpServerUrl(port, worktree, laneId));
    const reply = await fetchPath(
      port,
      'POST',
      url.pathname,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'ptah_agent_spawn',
          arguments: { task: 'nested spawn', cli: 'codex' },
        },
      }),
      { authorization: `Bearer ${token}` },
    );

    expect(reply.status).toBe(200);
    expect(JSON.parse(reply.body).result?.isError).not.toBe(true);
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({ parentSessionId: laneId }),
      undefined,
    );
    expect(recordBypass).toHaveBeenCalledTimes(1);
    expect(recordBypass).toHaveBeenCalledWith(
      expect.objectContaining({
        eventId: 'new-lane',
        sessionId: laneId,
        workspaceRoot: normalizeWorkspaceRoot(workspace),
        kind: 'pinned',
      }),
    );
  });

  it('strips /auth/{token} and stamps the session from the remaining path', async () => {
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    const token = registry.issue(
      { kind: 'session', sessionId: 'tab-1', capability: 'read-only' },
      'tab-1',
      60_000,
    );
    await listen((input) => registry.authorize(input));
    const { status } = await fetchPath(
      port,
      'POST',
      `/auth/${token}/session/tab-1`,
      jsonBody,
    );
    expect(status).toBe(200);
    const request = seenRequest();
    expect(request._callerSessionId).toBe('tab-1');
    expect(request._callerCapability).toBe('read-only');
    expect(request._callerBinding).toMatchObject({
      kind: 'session',
      sessionId: 'tab-1',
      capability: 'read-only',
    });
  });

  it('does not authenticate a token that is only in the query string', async () => {
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    const token = registry.issue(
      { kind: 'session', sessionId: 'tab-1', capability: 'privileged' },
      'tab-1',
      60_000,
    );
    await listen((input) => registry.authorize(input));
    const { status, body } = await fetchPath(
      port,
      'POST',
      `/session/tab-1?token=${token}`,
      jsonBody,
    );
    expect(status).toBe(401);
    expect(JSON.parse(body).error.message).toBe(MCP_AUTH_REQUIRED_MESSAGE);
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  // TASK_2026_2498: the one-release grace path that accepted an untokened POST
  // as read-only is closed. Every HTTP caller must present a token now.
  it('refuses an untokened caller on every URL shape', async () => {
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    await listen((input) => registry.authorize(input));
    for (const path of [
      '/',
      '/agent/lane-a',
      '/profile/admin',
      '/session/s1',
    ]) {
      const { status, body } = await fetchPath(port, 'POST', path, jsonBody);
      expect(status).toBe(401);
      expect(JSON.parse(body).error.message).toBe(MCP_AUTH_REQUIRED_MESSAGE);
    }
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('refuses every request when the server was started with no registry', async () => {
    await listen();
    const { status, body } = await fetchPath(
      port,
      'POST',
      '/agent/lane-a',
      jsonBody,
    );
    expect(status).toBe(401);
    expect(JSON.parse(body).error.message).toBe(MCP_AUTH_REQUIRED_MESSAGE);
    expect(onMCPRequest).not.toHaveBeenCalled();
  });

  it('maps a tool-permission JSON-RPC error to HTTP 403 and echoes the id', async () => {
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    const token = registry.issue(
      { kind: 'session', sessionId: 'tab-1', capability: 'privileged' },
      'tab-1',
      60_000,
    );
    await listen((input) => registry.authorize(input));
    onMCPRequest.mockResolvedValue({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32003, message: MCP_TOOL_DENIED_MESSAGE },
    });
    const { status, body } = await fetchPath(
      port,
      'POST',
      '/session/tab-1',
      jsonBody,
      {
        authorization: `Bearer ${token}`,
      },
    );
    expect(status).toBe(403);
    expect(JSON.parse(body)).toEqual({
      jsonrpc: '2.0',
      id: 7,
      error: { code: -32003, message: MCP_TOOL_DENIED_MESSAGE },
    });
  });

  it('records authenticated session events only for the bound identity and served sentinel catalog', async () => {
    const workspaceRoot = '/Projects/Ptah/';
    const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
    const token = registry.issue(
      {
        kind: 'session',
        sessionId: 'tab-a',
        workspaceRoot,
        toolProfile: 'coding',
        capability: 'privileged',
      },
      'tab-a',
      60_000,
    );
    await listen((input) => registry.authorize(input));
    const path = `/session/tab-a/workspace/${encodeURIComponent(workspaceRoot)}/profile/coding`;
    const headers = { authorization: `Bearer ${token}` };
    const key = {
      port,
      sessionId: 'tab-a',
      workspaceRoot,
      toolProfile: 'coding' as const,
    };
    const post = (
      method: string,
      extra: Record<string, unknown> = {},
      url = path,
    ) =>
      fetchPath(
        port,
        'POST',
        url,
        JSON.stringify({
          jsonrpc: '2.0',
          id: 9,
          method,
          ...extra,
        }),
        headers,
      );

    const wrong = await post('initialize', {}, path.replace('tab-a', 'tab-b'));
    expect(wrong.status).toBe(403);
    expect(mcpAttachmentObserver.getSessionEvidence(key)).toBeUndefined();

    const initialized = await post('initialize', {
      _callerSessionId: 'tab-b',
      _callerWorkspaceRoot: '/forged',
      _callerToolProfile: 'apps',
    });
    expect(initialized.status).toBe(200);
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.initializedAt,
    ).toBeDefined();
    expect(
      mcpAttachmentObserver.getSessionEvidence({ ...key, sessionId: 'tab-b' }),
    ).toBeUndefined();
    expect(
      mcpAttachmentObserver.getSessionEvidence({
        ...key,
        workspaceRoot: '/forged',
      }),
    ).toBeUndefined();
    expect(
      mcpAttachmentObserver.getSessionEvidence({ ...key, toolProfile: 'apps' }),
    ).toBeUndefined();

    onMCPRequest.mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: 9,
      result: {
        tools: [{ name: 'ptah_task_list' }],
      },
    });
    expect((await post('tools/list')).status).toBe(200);
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.catalogServedAt,
    ).toBeUndefined();

    onMCPRequest.mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return {
        jsonrpc: '2.0',
        id: 9,
        result: {
          tools: [{ name: 'ptah_grep' }],
        },
      };
    });
    expect((await post('tools/list')).status).toBe(200);
    const catalogEvidence = mcpAttachmentObserver.getSessionEvidence(key);
    expect(catalogEvidence?.catalogRequestedAt).toBeDefined();
    expect(catalogEvidence?.catalogServedAt).toBeGreaterThan(
      catalogEvidence?.catalogRequestedAt ?? 0,
    );
    expect(
      mcpAttachmentObserver.getSessionEvidence({
        ...key,
        credentialSubject: 'tab-a',
      })?.catalogRequestedAt,
    ).toBe(catalogEvidence?.catalogRequestedAt);

    onMCPRequest.mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: 9,
      result: {
        content: [{ type: 'text', text: 'private output' }],
      },
    });
    expect(
      (await post('tools/call', { params: { name: 'ptah_grep' } })).status,
    ).toBe(200);
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.lastToolCall?.outcome,
    ).toBe('success');
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.lastToolCall?.category,
    ).toBe('ptah');
    expect(
      JSON.stringify(mcpAttachmentObserver.getSessionEvidence(key)),
    ).not.toContain('private output');

    onMCPRequest.mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: 9,
      result: {
        isError: true,
        content: [],
      },
    });
    expect(
      (await post('tools/call', { params: { name: 'ptah_grep' } })).status,
    ).toBe(200);
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.lastToolCall?.outcome,
    ).toBe('error');

    onMCPRequest.mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: 9,
      result: { content: [] },
    });
    expect(
      (
        await post('tools/call', {
          params: { name: 'ptah_parity_fixture__parity_echo' },
        })
      ).status,
    ).toBe(200);
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.lastToolCall?.category,
    ).toBe('gateway');

    onMCPRequest.mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: 9,
      result: { content: [] },
    });
    expect(
      (
        await post('tools/call', {
          params: { name: 'ptah_parity_fixture_parity_echo' },
        })
      ).status,
    ).toBe(200);
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.lastToolCall?.category,
    ).toBe('other');

    onMCPRequest.mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: 9,
      result: { content: [] },
    });
    expect(
      (await post('tools/call', { params: { name: 'unrelated_tool' } })).status,
    ).toBe(200);
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.lastToolCall?.category,
    ).toBe('other');

    onMCPRequest.mockResolvedValueOnce({
      jsonrpc: '2.0',
      id: 9,
      error: { code: -32003, message: MCP_TOOL_DENIED_MESSAGE },
    });
    expect(
      (await post('tools/call', { params: { name: 'ptah_agent_spawn' } }))
        .status,
    ).toBe(403);
    expect(
      mcpAttachmentObserver.getSessionEvidence(key)?.lastToolCall?.outcome,
    ).toBe('denied');
    expect(
      mcpAttachmentObserver.getSessionEvidence({ ...key, port: port + 1 }),
    ).toBeUndefined();
  });

  describe('catalog readiness is published only after the reply finishes', () => {
    const sentinelCatalog = { tools: [{ name: 'ptah_grep' }] };

    /** POST tools/list with a credential and drop the socket mid-listing. */
    function postToolsListThenDrop(
      path: string,
      token: string,
      listing: Promise<void>,
    ): void {
      const req = http.request({
        host: 'localhost',
        port,
        method: 'POST',
        path,
        headers: {
          'Content-Type': 'application/json',
          authorization: `Bearer ${token}`,
        },
      });
      req.on('error', () => undefined);
      req.end(JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/list' }));
      void listing.then(() => req.destroy());
    }

    /** Hold tools/list open until the server sees the caller close, then reply. */
    function replyAfterCallerCloses(): {
      listing: Promise<void>;
      served: Promise<void>;
    } {
      let listingStarted!: () => void;
      let replied!: () => void;
      const listing = new Promise<void>(
        (resolve) => (listingStarted = resolve),
      );
      const served = new Promise<void>((resolve) => (replied = resolve));
      onMCPRequest.mockImplementationOnce(async (request) => {
        const signal = request._abortSignal;
        if (signal === undefined) throw new Error('expected an abort signal');
        const closed = new Promise((resolve) =>
          signal.addEventListener('abort', resolve),
        );
        listingStarted();
        await closed;
        setImmediate(replied);
        return { jsonrpc: '2.0', id: 9, result: sentinelCatalog };
      });
      return { listing, served };
    }

    beforeEach(() => mcpAttachmentObserver.clear());
    afterAll(() => mcpAttachmentObserver.clear());

    it('releases the lane waiter for the bound agent after a normal reply', async () => {
      const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
      const token = registry.issue(
        { kind: 'agent', agentId: 'lane-a', capability: 'privileged' },
        'lane-a',
        60_000,
      );
      await listen((input) => registry.authorize(input));
      const waiting = mcpAttachmentObserver.waitForCatalog(
        'lane-a',
        port,
        1000,
      );
      onMCPRequest.mockResolvedValueOnce({
        jsonrpc: '2.0',
        id: 9,
        result: sentinelCatalog,
      });
      const listed = await fetchPath(
        port,
        'POST',
        '/agent/lane-a',
        JSON.stringify({
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/list',
        }),
        { authorization: `Bearer ${token}` },
      );
      expect(listed.status).toBe(200);
      expect(await waiting).toMatchObject({
        agentId: 'lane-a',
        port,
        method: 'tools/list',
      });
    });

    it('does not release the lane waiter when the caller closes before the reply', async () => {
      const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
      const token = registry.issue(
        { kind: 'agent', agentId: 'lane-a', capability: 'privileged' },
        'lane-a',
        60_000,
      );
      await listen((input) => registry.authorize(input));
      const { listing, served } = replyAfterCallerCloses();
      postToolsListThenDrop('/agent/lane-a', token, listing);
      await served;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        await mcpAttachmentObserver.waitForCatalog('lane-a', port, 50),
      ).toBeUndefined();
    });

    it('does not record main-chat catalog evidence when the caller closes before the reply', async () => {
      const workspaceRoot = '/Projects/Ptah/';
      const registry = new McpCallerTokenRegistry({ logger: credentialLogger });
      const token = registry.issue(
        {
          kind: 'session',
          sessionId: 'tab-a',
          workspaceRoot,
          toolProfile: 'coding',
          capability: 'privileged',
        },
        'tab-a',
        60_000,
      );
      await listen((input) => registry.authorize(input));
      const path = `/session/tab-a/workspace/${encodeURIComponent(workspaceRoot)}/profile/coding`;
      const key = {
        port,
        sessionId: 'tab-a',
        workspaceRoot,
        toolProfile: 'coding' as const,
      };
      const { listing, served } = replyAfterCallerCloses();
      postToolsListThenDrop(path, token, listing);
      await served;
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(
        mcpAttachmentObserver.getSessionEvidence(key)?.catalogServedAt,
      ).toBeUndefined();

      onMCPRequest.mockResolvedValueOnce({
        jsonrpc: '2.0',
        id: 9,
        result: sentinelCatalog,
      });
      const listed = await fetchPath(
        port,
        'POST',
        path,
        JSON.stringify({
          jsonrpc: '2.0',
          id: 9,
          method: 'tools/list',
        }),
        { authorization: `Bearer ${token}` },
      );
      expect(listed.status).toBe(200);
      const evidence = mcpAttachmentObserver.getSessionEvidence(key);
      expect(evidence?.catalogServedAt).toBeDefined();
      expect(evidence?.catalogServedAt).toBeGreaterThanOrEqual(
        evidence?.catalogRequestedAt ?? Infinity,
      );
    });
  });
});

describe('GET SSE notification stream', () => {
  let server: http.Server | null = null;
  let port = 0;
  let hub: McpNotificationHub | undefined;
  const logger = createLogger();
  const state = createStateStorage();
  const binding = {
    kind: 'agent' as const,
    agentId: 'lane-a',
    capability: 'privileged' as const,
  };
  const onMCPRequest = jest.fn(async (request: MCPRequest) => ({
    jsonrpc: '2.0' as const,
    id: request.id,
    result: {
      protocolVersion: '2024-11-05',
      capabilities: { tools: {} },
      serverInfo: { name: 'ptah', version: '1.0.0' },
    },
  }));
  const initializeBody = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
  });

  afterEach(async () => {
    hub?.closeAll();
    hub = undefined;
    if (server) {
      await stopHttpServer(server, state, logger);
      server = null;
    }
    onMCPRequest.mockClear();
  });

  async function listen(withHub: boolean): Promise<string> {
    const registry = new McpCallerTokenRegistry({ logger: createLogger() });
    const token = registry.issue(binding, 'lane-a', 60_000);
    hub = withHub
      ? new McpNotificationHub({ logger, debounceMs: 0 })
      : undefined;
    const result = await startHttpServer({
      port: 0,
      logger,
      workspaceState: state,
      onMCPRequest,
      authenticate: (input) => registry.authorize(input),
      ...(hub === undefined ? {} : { notificationHub: hub }),
    });
    server = result.server;
    port = result.port;
    return token;
  }

  /** Open a GET stream and resolve once the response headers arrive. */
  function openStream(
    path: string,
    headers: http.OutgoingHttpHeaders,
  ): Promise<{
    req: http.ClientRequest;
    res: http.IncomingMessage;
    nextData: () => Promise<string>;
  }> {
    return new Promise((resolve, reject) => {
      const req = http.request(
        { host: 'localhost', port, method: 'GET', path, headers },
        (res) => {
          const queue: string[] = [];
          let waiter: ((chunk: string) => void) | undefined;
          res.setEncoding('utf8');
          res.on('data', (chunk: string) => {
            if (waiter) {
              const w = waiter;
              waiter = undefined;
              w(chunk);
            } else queue.push(chunk);
          });
          resolve({
            req,
            res,
            nextData: () =>
              new Promise((r) => {
                const queued = queue.shift();
                if (queued !== undefined) r(queued);
                else waiter = r;
              }),
          });
        },
      );
      req.on('error', reject);
      req.end();
    });
  }

  async function waitFor(check: () => boolean): Promise<void> {
    for (let i = 0; i < 100 && !check(); i++) {
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(check()).toBe(true);
  }

  it('streams list_changed to an authenticated GET and releases it on close', async () => {
    const token = await listen(true);
    const { req, res, nextData } = await openStream('/agent/lane-a', {
      accept: 'text/event-stream',
      authorization: `Bearer ${token}`,
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/event-stream');
    expect(res.headers['mcp-session-id']).toBeUndefined();
    await waitFor(() => hub?.streamCount === 1);

    hub?.notifyToolsChanged();
    const frame = await nextData();
    expect(frame).toBe(
      'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
    );
    expect(onMCPRequest).not.toHaveBeenCalled();

    req.destroy();
    await waitFor(() => hub?.streamCount === 0);
    expect(hub?.keepAliveActive).toBe(false);
  });

  it('after initialize, 202s initialized and delivers list_changed on the GET stream', async () => {
    const token = await listen(true);
    const authorization = `Bearer ${token}`;
    const initialize = await fetchPath(
      port,
      'POST',
      '/agent/lane-a',
      initializeBody,
      {
        authorization,
      },
    );
    expect(initialize.status).toBe(200);
    expect(JSON.parse(initialize.body).result.capabilities.tools).toEqual({
      listChanged: true,
    });

    const initialized = await fetchPath(
      port,
      'POST',
      '/agent/lane-a',
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      { authorization },
    );
    expect(initialized.status).toBe(202);
    expect(initialized.body).toBe('');

    const { req, res, nextData } = await openStream('/agent/lane-a', {
      accept: 'text/event-stream',
      authorization,
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('text/event-stream');
    await waitFor(() => hub?.streamCount === 1);

    // HttpMcpServerService subscribes `gateway.onToolsChanged` to exactly
    // this call (http-mcp-server.service.ts; pinned in its spec).
    hub?.notifyToolsChanged();
    expect(await nextData()).toBe(
      'data: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
    );

    req.destroy();
    await waitFor(() => hub?.streamCount === 0);
  });

  it('answers an unauthenticated GET with 401 and opens no stream', async () => {
    await listen(true);
    for (const authorization of [undefined, `Bearer ${'c'.repeat(43)}`]) {
      const { status, headers } = await fetchPath(
        port,
        'GET',
        '/agent/lane-a',
        undefined,
        {
          accept: 'text/event-stream',
          ...(authorization === undefined ? {} : { authorization }),
        },
      );
      expect(status).toBe(401);
      expect(headers['content-type']).toBe('application/json');
    }
    expect(hub?.streamCount).toBe(0);
  });

  it('rejects a valid token on another identity with 403', async () => {
    const token = await listen(true);
    const { status } = await fetchPath(port, 'GET', '/agent/other', undefined, {
      accept: 'text/event-stream',
      authorization: `Bearer ${token}`,
    });
    expect(status).toBe(403);
    expect(hub?.streamCount).toBe(0);
  });

  it('keeps GET as 405 and the health probe when no hub is bound', async () => {
    const token = await listen(false);
    const sse = await fetchPath(port, 'GET', '/agent/lane-a', undefined, {
      accept: 'text/event-stream',
      authorization: `Bearer ${token}`,
    });
    expect(sse.status).toBe(405);
    const health = await fetchPath(port, 'GET', '/health', undefined, {
      accept: 'text/event-stream',
    });
    expect(health.status).toBe(200);
  });

  it('advertises tools.listChanged on initialize only when a hub is bound', async () => {
    const token = await listen(true);
    const withHub = await fetchPath(
      port,
      'POST',
      '/agent/lane-a',
      initializeBody,
      {
        authorization: `Bearer ${token}`,
      },
    );
    expect(JSON.parse(withHub.body).result.capabilities.tools).toEqual({
      listChanged: true,
    });

    hub?.closeAll();
    if (server) await stopHttpServer(server, state, logger);
    server = null;

    const bareToken = await listen(false);
    const bare = await fetchPath(
      port,
      'POST',
      '/agent/lane-a',
      initializeBody,
      {
        authorization: `Bearer ${bareToken}`,
      },
    );
    expect(JSON.parse(bare.body).result.capabilities.tools).toEqual({});
  });
});
