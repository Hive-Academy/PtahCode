import 'reflect-metadata';
import { createHash } from 'node:crypto';
import { Logger } from '@ptah-extension/vscode-core';
import type { McpCallerBinding } from '@ptah-extension/platform-core';
import type { PtahAPI, MCPRequest } from '../types';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';
import {
  buildToolDefinitions,
  composeEffectiveToolList,
  nativeEffectiveTools,
} from './effective-tool-list';
import { DESKTOP_TOOL_NAMES } from './desktop-tools';
import { buildRouteCandidateSource } from '../namespace-builders/route-namespace.builder';

const deps: ProtocolHandlerDependencies = {
  ptahAPI: {} as PtahAPI,
  permissionPromptService:
    {} as ProtocolHandlerDependencies['permissionPromptService'],
  logger: Object.assign(Object.create(Logger.prototype) as Logger, {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
  hasIDECapabilities: false,
};

const phase: McpCallerBinding = {
  kind: 'agent',
  agentId: 'agent-1',
  capability: 'privileged',
  phaseKind: 'implement',
  disallowedTools: ['ptah_browser_navigate'],
};

type ListedTool = { name: string; inputSchema?: unknown };

/** Key order must not change the hash, so objects are serialized with sorted keys. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** One line for each tool, in list order: the name and a hash of its input schema. */
function nameAndSchemaHashes(tools: readonly ListedTool[]): string[] {
  return tools.map(
    (tool) =>
      `${tool.name} ${createHash('sha256').update(canonicalJson(tool.inputSchema)).digest('hex').slice(0, 16)}`,
  );
}

async function listed(
  binding?: McpCallerBinding,
  hostDeps: ProtocolHandlerDependencies = deps,
) {
  const request: MCPRequest = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/list',
    ...(binding ? { _callerBinding: binding } : {}),
    ...(binding?.toolProfile
      ? { _callerToolProfile: binding.toolProfile }
      : {}),
    ...(binding?.kind === 'session' && binding.sessionId
      ? { _callerSessionId: binding.sessionId }
      : {}),
  };
  const response = await handleMCPRequest(request, hostDeps);
  return (response.result as { tools: ListedTool[] }).tools;
}

import { MCP_CRON_WRITE_DENIED_MESSAGE } from './mcp-caller-policy';
import { SpaceStateService } from '../../space/space-state.service';
import {
  isSpaceTool,
  SPACE_GET_STATE_TOOL_NAME,
  SPACE_NAVIGATE_TOOL_NAME,
} from './space-tools';

describe('Space tool profile enrollment (issue 2016)', () => {
  it('lists and calls both Space tools only for a bound desktop Space session with apps profile', async () => {
    const push = jest.fn(
      async (payload: { requestId: string; path: string }) => {
        spaceState.resolveNavigateResult(payload.requestId, {
          result: { path: payload.path },
        });
        return true;
      },
    );
    const spaceState = new SpaceStateService(push);
    spaceState.bindSession('space-dock', 'space-instance', {
      space: { title: 'Sample dashboard', origin: 'http://127.0.0.1:4123' },
      path: '/overview',
      title: 'Overview',
      selection: [],
    });
    const boundApps: McpCallerBinding = {
      kind: 'session',
      sessionId: 'space-dock',
      capability: 'privileged',
      toolProfile: 'apps',
    };
    const host = { ...deps, spaceState };

    const boundTools = await listed(boundApps, host);
    const spaceTools = boundTools.filter((tool) => isSpaceTool(tool.name));
    expect(spaceTools.map((tool) => tool.name)).toEqual([
      SPACE_GET_STATE_TOOL_NAME,
      SPACE_NAVIGATE_TOOL_NAME,
    ]);
    expect(nameAndSchemaHashes(spaceTools)).toMatchSnapshot();

    const stateReply = await handleMCPRequest(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: SPACE_GET_STATE_TOOL_NAME, arguments: {} },
        _callerToolProfile: 'apps',
        _callerBinding: boundApps,
        _callerSessionId: boundApps.sessionId,
      },
      host,
    );
    expect(stateReply.error).toBeUndefined();
    const stateContent = stateReply.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(stateContent.isError).not.toBe(true);
    expect(stateContent.content[0].text).toContain('Sample dashboard');

    const navReply = await handleMCPRequest(
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: SPACE_NAVIGATE_TOOL_NAME,
          arguments: { path: '/records' },
        },
        _callerToolProfile: 'apps',
        _callerBinding: boundApps,
        _callerSessionId: boundApps.sessionId,
      },
      host,
    );
    expect(navReply.error).toBeUndefined();
    expect(push).toHaveBeenCalledTimes(1);

    // Never listed for coding sessions (even if bound), unbound apps sessions,
    // CLI lanes, external clients, or one-shot queries.
    const hiddenCallers: Array<{
      readonly binding?: McpCallerBinding;
      readonly toolProfile?: 'coding' | 'apps';
      readonly sessionId?: string;
    }> = [
      {
        binding: {
          kind: 'session',
          sessionId: 'space-dock',
          capability: 'privileged',
          toolProfile: 'coding',
        },
        toolProfile: 'coding',
        sessionId: 'space-dock',
      },
      {
        binding: {
          kind: 'session',
          sessionId: 'unbound-apps',
          capability: 'privileged',
          toolProfile: 'apps',
        },
        toolProfile: 'apps',
        sessionId: 'unbound-apps',
      },
      {
        binding: {
          kind: 'agent',
          agentId: 'cli-lane',
          capability: 'privileged',
        },
        toolProfile: 'apps',
        sessionId: 'space-dock',
      },
      {
        binding: { kind: 'workspace', capability: 'privileged' },
        toolProfile: 'apps',
        sessionId: 'space-dock',
      },
      {
        binding: { kind: 'internal-query', capability: 'privileged' },
        toolProfile: 'apps',
        sessionId: 'space-dock',
      },
    ];
    for (const caller of hiddenCallers) {
      const response = await handleMCPRequest(
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/list',
          ...(caller.binding ? { _callerBinding: caller.binding } : {}),
          ...(caller.toolProfile
            ? { _callerToolProfile: caller.toolProfile }
            : {}),
          ...(caller.sessionId ? { _callerSessionId: caller.sessionId } : {}),
        },
        host,
      );
      const names = (response.result as { tools: ListedTool[] }).tools.map(
        (tool) => tool.name,
      );
      expect(names).not.toContain(SPACE_GET_STATE_TOOL_NAME);
      expect(names).not.toContain(SPACE_NAVIGATE_TOOL_NAME);
    }
  });
});

describe('effective tool list characterization', () => {
  it('matches ordered names with IDE tools and a disabled namespace', async () => {
    const hostDeps: ProtocolHandlerDependencies = {
      ...deps,
      hasIDECapabilities: true,
      disabledMcpNamespaces: ['browser'],
    };
    const binding: McpCallerBinding = {
      kind: 'session',
      sessionId: 'session-1',
      capability: 'privileged',
      phaseKind: 'visual-review',
      disallowedTools: [],
    };
    const actual = await listed(binding, hostDeps);
    const composed = composeEffectiveToolList(
      { kind: 'session' },
      'coding',
      'privileged',
      binding,
      hostDeps,
    );
    expect(actual.map((tool) => tool.name)).toEqual(
      composed.map((tool) => tool.name),
    );
    const source = buildRouteCandidateSource(
      { list: async () => [], listRoles: async () => [] },
      () => hostDeps,
    );
    const routeNames = await source.tools?.(
      {
        kind: 'subagent',
        id: 'subagent:visual-review',
        phaseKind: 'visual-review',
        family: 'claude',
      },
      { kind: 'visual-review', toolProfile: { disallowedTools: [] } },
    );
    expect(routeNames).toEqual(actual.map((tool) => tool.name));
    expect(actual.map((tool) => tool.name)).toContain('ptah_lsp_references');
    expect(actual.some((tool) => tool.name.startsWith('ptah_browser_'))).toBe(
      false,
    );
  });
  it.each([
    ['no phase', undefined],
    ['phase with denials', phase],
    [
      'denied ptah tool hides execute_code',
      { ...phase, disallowedTools: ['ptah_search_files'] },
    ],
  ] as const)(
    '%s keeps the ordered names and schema hashes',
    async (_label, binding) => {
      const actual = await listed(binding);
      const composed = composeEffectiveToolList(
        { kind: 'anonymous' },
        'coding',
        'privileged',
        binding,
        deps,
      );
      // The dispatcher adds only transport metadata and budgets after composition.
      expect(actual.map((tool) => tool.name)).toEqual(
        composed.map((tool) => tool.name),
      );
      expect(nameAndSchemaHashes(actual)).toMatchSnapshot();
      if (binding?.disallowedTools?.includes('ptah_search_files')) {
        expect(actual.map((tool) => tool.name)).not.toContain('execute_code');
      }
    },
  );
  describe('cron write tools (issue #1400)', () => {
    const CRON_WRITE_NAMES = [
      'ptah_cron_create',
      'ptah_cron_update',
      'ptah_cron_toggle',
      'ptah_cron_delete',
      'ptah_cron_run_now',
    ];
    const session: McpCallerBinding = {
      kind: 'session',
      sessionId: 'cron-session-1',
      capability: 'privileged',
    };
    const approved: McpCallerBinding = { ...session, cronWriteApproval: true };
    const cronNames = (tools: ListedTool[]) =>
      tools
        .map((tool) => tool.name)
        .filter((name) => name.startsWith('ptah_cron_'));

    it('lists them only for a credential that proves user approval', async () => {
      const withApproval = await listed(approved);
      expect(cronNames(withApproval)).toEqual(
        expect.arrayContaining(CRON_WRITE_NAMES),
      );
      expect(
        nameAndSchemaHashes(
          withApproval.filter((tool) => tool.name.startsWith('ptah_cron_')),
        ),
      ).toMatchSnapshot();

      for (const binding of [undefined, session]) {
        expect(cronNames(await listed(binding))).toEqual([
          'ptah_cron_list',
          'ptah_cron_get',
          'ptah_cron_runs',
          'ptah_cron_next_fire',
        ]);
      }
    });

    it.each(CRON_WRITE_NAMES)(
      'rejects a %s call from a credential without that proof',
      async (name) => {
        for (const binding of [undefined, session]) {
          const response = await handleMCPRequest(
            {
              jsonrpc: '2.0',
              id: 2,
              method: 'tools/call',
              params: { name, arguments: { id: 'job-1' } },
              ...(binding
                ? {
                    _callerBinding: binding,
                    _callerSessionId: binding.sessionId,
                  }
                : {}),
            },
            deps,
          );
          expect(response.error?.message).toBe(MCP_CRON_WRITE_DENIED_MESSAGE);
        }
      },
    );
  });
});

it('advertises patterns compatible with strict schema validators', () => {
  const patterns: string[] = [];
  const visit = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    for (const [key, child] of Object.entries(value)) {
      if (key === 'pattern' && typeof child === 'string') patterns.push(child);
      visit(child);
    }
  };
  buildToolDefinitions({ hasIDECapabilities: true }).forEach((tool) =>
    visit(tool.inputSchema),
  );
  expect(patterns.length).toBeGreaterThan(0);
  for (const pattern of patterns) {
    expect(pattern).not.toMatch(
      /\(\?(?:[=!]|<[=!]|<[A-Za-z_])|\\p\{|\\[1-9]|\\k</,
    );
  }
});

describe('desktop control tool listing gates', () => {
  const authorizedSession: McpCallerBinding = {
    kind: 'session',
    sessionId: 'desktop-tab-1',
    capability: 'privileged',
    desktopControl: true,
  };

  it('lists all ten deferred desktop tools only when opted in, not disabled, and credential has desktopControl=true', async () => {
    const enabledDeps: ProtocolHandlerDependencies = {
      ...deps,
      desktopControlEnabled: true,
    };
    const tools = await listed(authorizedSession, enabledDeps);
    const desktopListed = tools.filter((t) =>
      DESKTOP_TOOL_NAMES.includes(
        t.name as (typeof DESKTOP_TOOL_NAMES)[number],
      ),
    );
    expect(desktopListed.map((t) => t.name)).toEqual([...DESKTOP_TOOL_NAMES]);
    for (const tool of desktopListed) {
      expect(
        (tool as { _meta?: Record<string, unknown> })._meta?.[
          'anthropic/alwaysLoad'
        ],
      ).toBeUndefined();
    }
  });

  it('keeps desktop tools hidden when toggle is off, non-boolean, or desktop namespace is disabled', async () => {
    const toggleVariants: ProtocolHandlerDependencies[] = [
      deps,
      { ...deps, desktopControlEnabled: false },
      { ...deps, desktopControlEnabled: 'true' as unknown as boolean },
      { ...deps, desktopControlEnabled: 1 as unknown as boolean },
      { ...deps, disabledMcpNamespaces: ['git'] },
      {
        ...deps,
        desktopControlEnabled: true,
        disabledMcpNamespaces: ['desktop'],
      },
    ];

    for (const hostDeps of toggleVariants) {
      const names = (await listed(authorizedSession, hostDeps)).map(
        (t) => t.name,
      );
      for (const desktopName of DESKTOP_TOOL_NAMES) {
        expect(names).not.toContain(desktopName);
      }
    }
  });

  it('keeps desktop tools hidden from unauthorized callers and Pi even when desktopControlEnabled=true', async () => {
    const enabledDeps: ProtocolHandlerDependencies = {
      ...deps,
      desktopControlEnabled: true,
    };
    const unauthorizedBindings: Array<McpCallerBinding | undefined> = [
      undefined,
      {
        kind: 'session',
        sessionId: 'tab',
        capability: 'read-only',
        desktopControl: true,
      },
      {
        kind: 'session',
        sessionId: 'tab',
        capability: 'lane-report',
        desktopControl: true,
      },
      { kind: 'session', sessionId: 'tab', capability: 'privileged' },
      {
        kind: 'session',
        sessionId: '   ',
        capability: 'privileged',
        desktopControl: true,
      },
      {
        kind: 'agent',
        agentId: 'lane-1',
        capability: 'privileged',
        desktopControl: true,
      },
      {
        kind: 'internal-query',
        capability: 'privileged',
        desktopControl: true,
      },
    ];

    for (const binding of unauthorizedBindings) {
      const capability = binding?.capability ?? 'read-only';
      const composed = composeEffectiveToolList(
        { kind: 'anonymous' },
        'coding',
        capability,
        binding,
        enabledDeps,
      ).map((t) => t.name);
      for (const desktopName of DESKTOP_TOOL_NAMES) {
        expect(composed).not.toContain(desktopName);
      }
    }

    const piTools = nativeEffectiveTools(
      { kind: 'anonymous' },
      'coding',
      authorizedSession,
      enabledDeps,
      [],
    ).map((t) => t.name);
    for (const desktopName of DESKTOP_TOOL_NAMES) {
      expect(piTools).not.toContain(desktopName);
    }
  });
});
