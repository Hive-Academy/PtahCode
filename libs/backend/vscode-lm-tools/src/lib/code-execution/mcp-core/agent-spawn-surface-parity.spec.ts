// tool-description.builder reads the language registry (Batch 24c) from the
// workspace-intelligence barrel, whose DI services need the reflect polyfill.
import 'reflect-metadata';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AgentSpawnArgsSchema } from './agent-spawn-args.schema';
import { buildAgentSpawnTool } from './tool-description.builder';
import { getToolResultBudget } from './tool-result-budget';
import { RunCheckArgsSchema } from './wait-tools-args.schema';
import { buildRunCheckTool } from './run-check.tool';
import { buildRunCheckWaitTool } from './run-check-wait.tool';
import {
  buildMcpAgentSpawnTool,
  buildMcpMvpTools,
  buildMcpRunCheckTool,
} from '../mcp-stdio/tool-builders';
import { AgentToolDispatcher } from '../mcp-stdio/agent-tool.dispatcher';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';
import type { Logger } from '@ptah-extension/vscode-core';
import { ExternalCompletionOutbox } from '@ptah-extension/cli-agent-runtime';
import type { ExternalOwnerKey } from '@ptah-extension/shared';
import { prepareCompletion } from './completion-delivery';
import type { MCPRequest, MCPResponse, PtahAPI } from '../types';

function quietLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function spawnMock(): jest.Mock {
  return jest.fn().mockResolvedValue({
    agentId: 'a-1',
    cli: 'codex',
    status: 'running',
    startedAt: '2026-10-03T00:00:00.000Z',
  });
}

function isError(response: MCPResponse | null): boolean {
  return (
    (response?.result as { isError?: boolean } | undefined)?.isError === true
  );
}

/** Spawn through the HTTP surface; returns the request PtahAPI received. */
async function spawnOverHttp(
  args: Record<string, unknown>,
): Promise<{ spawn: jest.Mock; response: MCPResponse | null }> {
  const spawn = spawnMock();
  const deps: ProtocolHandlerDependencies = {
    ptahAPI: { agent: { spawn } } as unknown as PtahAPI,
    permissionPromptService:
      {} as ProtocolHandlerDependencies['permissionPromptService'],
    logger: quietLogger(),
  };
  const request: MCPRequest = {
    jsonrpc: '2.0',
    id: 'parity',
    method: 'tools/call',
    params: { name: 'ptah_agent_spawn', arguments: args },
  };
  return { spawn, response: await handleMCPRequest(request, deps) };
}

/** Spawn through the stdio surface; returns the request PtahAPI received. */
async function spawnOverStdio(
  args: Record<string, unknown>,
): Promise<{ spawn: jest.Mock; response: MCPResponse | null }> {
  const spawn = spawnMock();
  const dispatcher = new AgentToolDispatcher(
    { agent: { spawn } } as unknown as PtahAPI,
    quietLogger(),
  );
  const request: MCPRequest = {
    jsonrpc: '2.0',
    id: 'parity',
    method: 'tools/call',
  };
  return {
    spawn,
    response: await dispatcher.dispatch('agent_spawn', request, args),
  };
}

describe('agent spawn surface parity', () => {
  it('advertises exactly the keys the shared schema accepts', () => {
    const advertised = Object.keys(
      buildAgentSpawnTool().inputSchema.properties,
    ).sort();
    const accepted = Object.keys(AgentSpawnArgsSchema.shape).sort();

    expect(advertised).toEqual(accepted);
  });

  it('gives spawn each transport its own name and wait guidance', () => {
    const http = buildAgentSpawnTool();
    const stdio = buildMcpAgentSpawnTool();

    expect(http.name).toBe('ptah_agent_spawn');
    expect(stdio.name).toBe('agent_spawn');
    expect(stdio.inputSchema).toEqual(http.inputSchema);
    expect(stdio._meta).toEqual({
      ...http._meta,
      'anthropic/maxResultSizeChars': getToolResultBudget(http.name).chars,
    });
    expect(http.description).toContain('ptah_agent_status');
    // 'agent_wait' also catches 'ptah_agent_wait' as a substring.
    expect(http.description).not.toContain('agent_wait');
    expect(http.description).toContain('ptah_agent_read');
    expect(stdio.description).toContain('agent_status');
    expect(stdio.description).not.toContain('agent_wait');
    expect(stdio.description).toContain('agent_read');
    expect(stdio.description).not.toContain('ptah_agent_read');
  });

  it('requires only task on both surfaces', () => {
    expect(buildAgentSpawnTool().inputSchema.required).toEqual(['task']);
    expect(buildMcpAgentSpawnTool().inputSchema.required).toEqual(['task']);
    expect(AgentSpawnArgsSchema.safeParse({ task: 't' }).success).toBe(true);
  });

  it('advertises effort as a string on both surfaces', () => {
    for (const tool of [buildAgentSpawnTool(), buildMcpAgentSpawnTool()]) {
      const effort = (
        tool.inputSchema.properties as Record<string, { type?: string }>
      )['effort'];
      expect(effort?.type).toBe('string');
    }
  });

  it('forwards the same SpawnAgentRequest from HTTP and stdio, effort included', async () => {
    const args = {
      task: 'Review the diff',
      cli: 'codex',
      pinReason: 'test parity pin',
      role: 'code-logic-reviewer',
      effort: 'high',
      model: 'm-1',
      deliverables: ['review.md'],
    };

    const http = await spawnOverHttp(args);
    const stdio = await spawnOverStdio(args);

    expect(isError(http.response)).toBe(false);
    expect(isError(stdio.response)).toBe(false);
    expect(http.spawn).toHaveBeenCalledTimes(1);
    expect(stdio.spawn).toHaveBeenCalledTimes(1);
    const fromHttp = http.spawn.mock.calls[0][0];
    const fromStdio = stdio.spawn.mock.calls[0][0];
    expect(fromHttp.effort).toBe('high');
    expect(fromStdio).toEqual(fromHttp);
  });

  it('passes an effort the CLI may not take through unchanged (the policy decides)', async () => {
    const http = await spawnOverHttp({ task: 't', effort: 'ultra' });
    const stdio = await spawnOverStdio({ task: 't', effort: 'ultra' });

    expect(http.spawn.mock.calls[0][0].effort).toBe('ultra');
    expect(stdio.spawn.mock.calls[0][0].effort).toBe('ultra');
  });

  it('leaves effort undefined on both surfaces when it is omitted', async () => {
    const http = await spawnOverHttp({ task: 't' });
    const stdio = await spawnOverStdio({ task: 't' });

    expect(http.spawn.mock.calls[0][0].effort).toBeUndefined();
    expect(stdio.spawn.mock.calls[0][0].effort).toBeUndefined();
  });

  it.each([
    ['a number', 3],
    ['an empty string', ''],
    ['an over-long string', 'x'.repeat(33)],
    ['an object', { level: 'high' }],
  ])(
    'rejects effort as %s on both surfaces without spawning',
    async (_label, effort) => {
      const http = await spawnOverHttp({ task: 't', effort });
      const stdio = await spawnOverStdio({ task: 't', effort });

      expect(isError(http.response)).toBe(true);
      expect(isError(stdio.response)).toBe(true);
      expect(http.spawn).not.toHaveBeenCalled();
      expect(stdio.spawn).not.toHaveBeenCalled();
    },
  );

  // TASK_2026_712 Batch 34b: a validated account selection reaches the
  // SpawnAgentRequest on both transports instead of being dropped.
  it.each([
    ['ambient', { kind: 'ambient' }],
    ['omitted', { kind: 'omitted' }],
    ['named', { kind: 'named', profileId: 'profile-0001' }],
  ])(
    'forwards a %s accountSelection for a claude lane from HTTP and stdio',
    async (_label, accountSelection) => {
      const args = { task: 't', cli: 'claude', pinReason: 'test parity pin', accountSelection };

      const http = await spawnOverHttp(args);
      const stdio = await spawnOverStdio(args);

      expect(isError(http.response)).toBe(false);
      expect(isError(stdio.response)).toBe(false);
      const fromHttp = http.spawn.mock.calls[0][0];
      const fromStdio = stdio.spawn.mock.calls[0][0];
      expect(fromHttp.accountSelection).toEqual(accountSelection);
      expect(fromStdio).toEqual(fromHttp);
    },
  );

  // #1732 G5c: a gemini-api lane must not run silently on the agy sign-in.
  it.each(['antigravity-cli', 'gemini-api'])(
    'forwards nativeConnectionId %s for an antigravity lane from HTTP and stdio',
    async (nativeConnectionId) => {
      const args = { task: 't', cli: 'antigravity', pinReason: 'test parity pin', nativeConnectionId };

      const http = await spawnOverHttp(args);
      const stdio = await spawnOverStdio(args);

      expect(isError(http.response)).toBe(false);
      expect(isError(stdio.response)).toBe(false);
      const fromHttp = http.spawn.mock.calls[0][0];
      const fromStdio = stdio.spawn.mock.calls[0][0];
      expect(fromHttp.nativeConnectionId).toBe(nativeConnectionId);
      expect(fromStdio).toEqual(fromHttp);
    },
  );

  it('refuses gemini-api on a non-antigravity lane on both surfaces without spawning', async () => {
    const args = { task: 't', cli: 'codex', pinReason: 'test parity pin', nativeConnectionId: 'gemini-api' };

    const http = await spawnOverHttp(args);
    const stdio = await spawnOverStdio(args);

    expect(isError(http.response)).toBe(true);
    expect(isError(stdio.response)).toBe(true);
    expect(http.spawn).not.toHaveBeenCalled();
    expect(stdio.spawn).not.toHaveBeenCalled();
  });

  it('leaves accountSelection undefined on both surfaces when it is absent', async () => {
    const http = await spawnOverHttp({ task: 't', cli: 'claude', pinReason: 'test parity pin' });
    const stdio = await spawnOverStdio({ task: 't', cli: 'claude', pinReason: 'test parity pin' });

    expect(http.spawn.mock.calls[0][0].accountSelection).toBeUndefined();
    expect(stdio.spawn.mock.calls[0][0].accountSelection).toBeUndefined();
  });

  it.each([
    [
      'a named claude selection on resume',
      {
        cli: 'claude',
        resume_session_id: 's-1',
        accountSelection: { kind: 'named', profileId: 'profile-0001' },
      },
    ],
    [
      'a selection on another CLI',
      { cli: 'codex', pinReason: 'test parity pin', accountSelection: { kind: 'ambient' } },
    ],
    [
      'a named selection on another CLI',
      {
        cli: 'codex',
        pinReason: 'test parity pin',
        accountSelection: { kind: 'named', profileId: 'profile-0001' },
      },
    ],
    [
      'a selection on an auto-detected lane',
      { accountSelection: { kind: 'ambient' } },
    ],
    [
      'a selection on a Ptah CLI agent',
      { ptahCliId: 'p-1', pinReason: 'test parity pin', accountSelection: { kind: 'ambient' } },
    ],
  ])('refuses %s on both surfaces without spawning', async (_label, fields) => {
    const http = await spawnOverHttp({ task: 't', ...fields });
    const stdio = await spawnOverStdio({ task: 't', ...fields });

    expect(isError(http.response)).toBe(true);
    expect(isError(stdio.response)).toBe(true);
    expect(http.spawn).not.toHaveBeenCalled();
    expect(stdio.spawn).not.toHaveBeenCalled();
  });
});

it('uses the same completion ID block on HTTP and stdio surfaces', () => {
  const logger = quietLogger();
  const box = new ExternalCompletionOutbox(logger);
  const completedAt = '2026-11-17T10:20:30.000Z';
  const completionId = `lane:${completedAt}`;
  const httpOwner: ExternalOwnerKey = { transport: 'http', principal: 'a'.repeat(32), exclusive: true };
  const stdioOwner: ExternalOwnerKey = { ...httpOwner, transport: 'stdio' };
  for (const owner of [httpOwner, stdioOwner]) {
    box.record({ completionId, agentId: 'lane', owner, body: 'body', completedAt, recordedAt: Date.now() });
    const response: MCPResponse = { jsonrpc: '2.0', id: 1, result: { content: [] } };
    const prepared = prepareCompletion(response, 'tools/call', owner, box, owner.transport);
    expect(JSON.stringify(prepared.response)).toContain(JSON.stringify(`Completion ID: ${completionId}\nbody`));
    prepared.success();
  }
});

// ---------------------------------------------------------------------------
// Blocking checks (TASK_2026_597, Batch 34): ptah_run_check / run_check are
// served by both surfaces with one contract.
// ---------------------------------------------------------------------------

function textOf(response: MCPResponse | null): string {
  const content = (
    response?.result as { content?: Array<{ text?: string }> } | undefined
  )?.content;
  return content?.[0]?.text ?? '';
}

async function callOverHttp(
  name: string,
  args: Record<string, unknown>,
  ptahAPI: unknown,
  workspaceFolders: string[] = [],
  declaredRoot?: string,
): Promise<MCPResponse> {
  const deps: ProtocolHandlerDependencies = {
    ptahAPI: ptahAPI as PtahAPI,
    permissionPromptService:
      {} as ProtocolHandlerDependencies['permissionPromptService'],
    logger: quietLogger(),
    workspaceProvider: { getWorkspaceFolders: () => workspaceFolders },
  };
  return handleMCPRequest(
    {
      jsonrpc: '2.0',
      id: 'parity',
      method: 'tools/call',
      params: { name, arguments: args },
      ...(declaredRoot !== undefined
        ? { _callerWorkspaceRoot: declaredRoot }
        : {}),
    },
    deps,
  );
}

async function callOverStdio(
  name: string,
  args: Record<string, unknown>,
  ptahAPI: unknown,
  spoolRoot: string = tmpdir(),
): Promise<MCPResponse | null> {
  const dispatcher = new AgentToolDispatcher(
    ptahAPI as PtahAPI,
    quietLogger(),
    undefined,
    undefined,
    () => Date.now(),
    () => spoolRoot,
  );
  return dispatcher.dispatch(
    name,
    { jsonrpc: '2.0', id: 'parity', method: 'tools/call' },
    args,
  );
}

describe('blocking wait surface parity', () => {
  it('ptah_run_check and stdio run_check serve the same definition under their own names', () => {
    const http = buildRunCheckTool();
    const stdio = buildMcpRunCheckTool();

    expect(http.name).toBe('ptah_run_check');
    expect(stdio.name).toBe('run_check');
    expect(stdio.inputSchema).toEqual(http.inputSchema);
    expect(stdio._meta).toEqual({
      ...http._meta,
      'anthropic/maxResultSizeChars': getToolResultBudget(http.name).chars,
    });
    expect(http.description).toContain('HTTP calls block at most 45 s');
    expect(stdio.description).not.toContain('HTTP');
  });

  it('advertises exactly the keys each shared schema accepts', () => {
    expect(
      Object.keys(buildRunCheckTool().inputSchema.properties).sort(),
    ).toEqual(Object.keys(RunCheckArgsSchema.shape).sort());
  });

  it('lists both tools on HTTP tools/list and on the stdio catalog', async () => {
    const deps: ProtocolHandlerDependencies = {
      ptahAPI: {} as PtahAPI,
      permissionPromptService:
        {} as ProtocolHandlerDependencies['permissionPromptService'],
      logger: quietLogger(),
    };
    const listed = await handleMCPRequest(
      { jsonrpc: '2.0', id: 'list', method: 'tools/list' },
      deps,
    );
    const httpNames = (
      listed.result as { tools: Array<{ name: string }> }
    ).tools.map((t) => t.name);
    const stdioNames = buildMcpMvpTools().map((t) => t.name);

    expect(httpNames).toEqual(
      expect.arrayContaining([
        'ptah_run_check',
        'ptah_run_check_wait',
      ]),
    );
    expect(stdioNames).toEqual(expect.arrayContaining(['run_check']));
    // The standalone blocking agent-wait tool was removed on both surfaces.
    expect(httpNames).not.toContain('ptah_agent_wait');
    expect(stdioNames).not.toContain('agent_wait');

    // Guard: no surviving tool's name, description or schema (on either
    // transport) still names the removed tool — not only its own entry.
    // `agent_wait` also matches `ptah_agent_wait` as a substring.
    const httpTools = (listed.result as { tools: unknown[] }).tools;
    const stdioTools = buildMcpMvpTools();
    for (const [surface, tools] of [
      ['http', httpTools],
      ['stdio', stdioTools],
    ] as const) {
      const offenders = tools
        .filter((tool) => JSON.stringify(tool).includes('agent_wait'))
        .map((tool) => (tool as { name: string }).name);
      expect({ surface, offenders }).toEqual({ surface, offenders: [] });
    }
  });

  it('drops both tools from HTTP tools/list when the agent namespace is off', async () => {
    const deps: ProtocolHandlerDependencies = {
      ptahAPI: {} as PtahAPI,
      permissionPromptService:
        {} as ProtocolHandlerDependencies['permissionPromptService'],
      logger: quietLogger(),
      disabledMcpNamespaces: ['agent'],
    };
    const listed = await handleMCPRequest(
      { jsonrpc: '2.0', id: 'list', method: 'tools/list' },
      deps,
    );
    const names = (
      listed.result as { tools: Array<{ name: string }> }
    ).tools.map((t) => t.name);

    expect(names).not.toContain('ptah_run_check');
    expect(names).not.toContain('ptah_run_check_wait');
  });

  it('keeps run_check_wait HTTP-only', () => {
    expect(buildRunCheckWaitTool().name).toBe('ptah_run_check_wait');
    expect(buildMcpMvpTools().map((tool) => tool.name)).not.toContain(
      'run_check_wait',
    );
  });

  it.each([
    [
      'a shell metacharacter in project',
      { project: 'app; rm -rf /', targets: ['test'] },
    ],
    ['a leading dash in project', { project: '--help', targets: ['test'] }],
    ['an unknown target', { project: 'app', targets: ['serve'] }],
    ['no targets', { project: 'app', targets: [] }],
    [
      'a workspace path argument',
      { project: 'app', targets: ['lint'], cwd: '/' },
    ],
  ])('rejects run_check with %s on both surfaces', async (_label, args) => {
    const http = await callOverHttp('ptah_run_check', args, {});
    const stdio = await callOverStdio('run_check', args, {});

    expect(isError(http)).toBe(true);
    expect(isError(stdio)).toBe(true);
    expect(textOf(http)).toMatch(/invalid ptah_run_check arguments/);
    expect(textOf(stdio)).toMatch(/Invalid arguments for run_check/);
  });

  it('runs the check in the caller workspace root on both surfaces (no Nx there: the same error, nothing spawned)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'ptah-run-check-parity-'));
    try {
      const args = { project: 'app', targets: ['lint'] };
      // HTTP: the caller declares its root in the MCP URL (S4-a review S1);
      // stdio: the launching process's working directory.
      const http = await callOverHttp('ptah_run_check', args, {}, [root], root);
      const stdio = await callOverStdio('run_check', args, {}, root);

      expect(isError(http)).toBe(true);
      expect(isError(stdio)).toBe(true);
      expect(textOf(http)).toContain('Nx was not found in this workspace');
      expect(textOf(http)).toContain(join(root, 'node_modules', 'nx'));
      expect(textOf(stdio)).toBe(textOf(http));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
