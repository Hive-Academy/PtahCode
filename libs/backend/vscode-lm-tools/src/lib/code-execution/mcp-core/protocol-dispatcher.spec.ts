/**
 * protocol-handlers — unit specs.
 *
 * Covers JSON-RPC 2.0 routing surface exposed by `handleMCPRequest`:
 *   1. Handshake (`initialize`) response shape.
 *   2. `tools/list` namespace toggle + IDE capability gating.
 *   3. `tools/call` individual tool routing (success + validation failure).
 *   4. `tools/call` `approval_prompt` auto-allow in Electron mode (no
 *      WebviewManager).
 *   5. Unknown method / unknown tool rejection → -32601 / -32602.
 *   6. Uncaught exception → -32603 internal error envelope.
 *
 * These are pure protocol-level tests — no HTTP, no real code execution.
 * `PtahAPI` is shimmed via a partial stub that only populates namespaces
 * the tests touch. Unused namespaces remain unset; casting through
 * `unknown` bridges the gap (same pattern used by
 * `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.spec.ts`).
 *
 * Source-under-test:
 *   libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-handlers/protocol-handlers.ts
 */

import { buildUnavailableNamespace } from '../unavailable-namespace';
import 'reflect-metadata';
import * as spawnRoots from './validated-spawn-root';
import {
  DecisionGuard,
  DecisionModelConfig,
  LANE_ROUTING_TOKENS,
  RouteDecideService,
  UserLanePinRegistry,
  userLaneInventory,
} from '@ptah-extension/lane-routing';
import {
  createMockSecretStorage,
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { buildRouteNamespace } from '../namespace-builders/route-namespace.builder';
import { buildHarnessNamespace } from '../namespace-builders/harness-namespace.builder';

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { z } from 'zod';
import {
  reconcilePendingCompletionRead,
  wasTerminalReadAcknowledged,
  AgentProcessManager,
  CliDetectionService,
  ExternalCompletionOutbox,
  ExternalCompletionRecorder,
} from '@ptah-extension/cli-agent-runtime';
import { desktopApprovalGuard, Logger } from '@ptah-extension/vscode-core';
import type {
  AgentProcessInfo,
  SpawnAgentRequest,
} from '@ptah-extension/shared';
import {
  countTokens,
  countTokensPiecewise,
} from '@ptah-extension/tool-output-reducers';
import {
  handleMCPRequest,
  type ProtocolHandlerDependencies,
} from './protocol-dispatcher';
import { PermissionPromptService } from '../../permission/permission-prompt.service';
import {
  MCP_CALLER_FORBIDDEN_CODE,
  MCP_TOOL_DENIED_MESSAGE,
} from './mcp-caller-auth.types';
import {
  DEFAULT_TOOL_RESULT_BUDGET_CHARS,
  DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
  getToolResultBudget,
} from './tool-result-budget';
import {
  formatBrowserContent,
  formatLspDefinitions,
  formatLspReferences,
  formatSearchFiles,
  formatWebSearch,
} from './mcp-response-formatter';
import {
  buildBrowserScreenshotTool,
  buildSearchFilesTool,
} from './tool-description.builder';
import { buildServerInstructions } from './server-instructions';
import { APPS_ONLY_TOOL_NAMES } from './mcp-tool-profile';
import { isSpaceTool } from './space-tools';
import { getExecutionAbortSignal } from './code-execution.engine';
import {
  buildFilesNamespace,
  buildHelpMethod,
} from '../namespace-builders/system-namespace.builders';
import {
  getCallerToolProfile,
  getCallerAgentId,
  getCallerSessionId,
  getCallerWorkspaceRoot,
} from './mcp-request-context';
import type {
  LspLocationReport,
  MCPRequest,
  MCPResponse,
  PtahAPI,
  SymbolIndexEntry,
} from '../types';
import { buildCodeNamespace } from '../namespace-builders/code-namespace.builder';
import { buildAgentNamespace } from '../namespace-builders/agent-namespace.builder';
import { buildMemoryNamespace } from '../namespace-builders/memory-namespace.builder';
import { buildSessionOrganizationNamespace } from '../namespace-builders/session-organization-namespace.builder';
import { buildSessionNamespace } from '../namespace-builders/session-namespace.builder';
import type {
  ISessionHandoff,
  ISessionSpawner,
} from '@ptah-extension/cli-agent-runtime';
import {
  buildBrowserNamespace,
  type IBrowserCapabilities,
} from '../namespace-builders/browser-namespace.builder';
import {
  SYMBOL_INDEX_DEFAULT_LIMIT,
  SYMBOL_INDEX_MAX_LIMIT,
  pageSymbolIndex,
  type ParsedSymbolIndexQuery,
} from '../namespace-builders/symbol-index-query';
import {
  buildDependencyNamespace,
  type AnalysisNamespaceDependencies,
} from '../namespace-builders/analysis-namespace.builders';
import {
  buildIDENamespace,
  type IIDECapabilities,
} from '../namespace-builders/ide-namespace.builder';
import type { ICodeSymbolReader } from '@ptah-extension/memory-contracts';
import {
  IncompleteFileSearchError,
  collectBounded,
  createFailureTally,
  walkGlobMatches,
  withCoverageVerdict,
  type IFileSystemProvider,
  type IMcpGateway,
  type LanguageCoverage,
  type McpCallerBinding,
  type McpGatewayTool,
} from '@ptah-extension/platform-core';
import { Result } from '@ptah-extension/shared';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import {
  DependencyGraphService,
  type AstAnalysisService,
  type CodeSymbolIndexer,
  type FileSystemService,
} from '@ptah-extension/workspace-intelligence';
import {
  AgentMessageError,
  AgentRoleError,
  CliCommandLineTooLongError,
  type AgentRoleErrorCode,
} from '@ptah-extension/cli-agent-runtime';
import { AgentMessageControlIdentityError } from '../namespace-builders/agent-message-control-actor';
import { McpCallerTokenRegistry } from '../mcp-http/mcp-caller-token-registry';
import type {
  BackendMonitor,
  ClickParams,
  DesktopBackend,
  DesktopOperation,
  DesktopPlatform,
  DragParams,
  MovePointerParams,
  PressKeysParams,
  ScrollParams,
  SessionHandle,
  TypeTextParams,
} from '@ptah-extension/desktop-control-contracts';
import {
  DesktopControlService,
  DesktopGrantService,
  deriveMonitorId,
  formatUnsupportedReason,
  toSessionHandle,
} from '@ptah-extension/desktop-control';
import { buildDesktopNamespace } from '../namespace-builders/desktop-namespace.builder';
import { DESKTOP_TOOL_NAMES } from './desktop-tools';
import { BOT_DRAFT_TOOL_NAMES } from './bot-draft-tools';
import type {
  BotDraftCaller,
  BotDraftToolsPort,
  BotSessionProbe,
} from './bot-draft-tool-handlers';
import {
  BOT_DRAFT_PENDING_TOOL_MESSAGE,
  BOT_GET_DATA_NOTE,
  type BotDraftStatusToolResult,
  type BotGetToolResult,
  type BotListToolResult,
  type BotProposeToolResult,
} from '@ptah-extension/shared';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

interface MockLogger {
  debug: jest.Mock;
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
}

function createMockLogger(): MockLogger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}

/**
 * Build a minimal PtahAPI stub. Only the namespaces referenced in a given
 * test are wired with jest mocks; the rest are left undefined and cast
 * through `unknown` so TypeScript does not require us to populate the full
 * 15-namespace surface for each test.
 */
function buildPtahAPIStub(
  overrides: Partial<Record<keyof PtahAPI, unknown>> = {},
): PtahAPI {
  return overrides as unknown as PtahAPI;
}

function buildDeps(
  overrides: Partial<ProtocolHandlerDependencies> = {},
): ProtocolHandlerDependencies {
  return {
    ptahAPI: buildPtahAPIStub(),
    permissionPromptService:
      {} as ProtocolHandlerDependencies['permissionPromptService'],
    logger: asLogger(createMockLogger()),
    ...overrides,
  };
}

/** A clean graph coverage (verdict first), for stubs of the graph tools. */
const CLEAN_GRAPH_COVERAGE: LanguageCoverage = withCoverageVerdict({
  supportedLanguages: ['typescript', 'javascript'],
  census: 'complete',
  analyzed: 2,
  unchecked: 0,
  failed: 0,
  unsupported: 0,
  unrecognised: 0,
  nonSource: 0,
  excluded: null,
  omittedByCap: 0,
  resolution: {
    external: 0,
    unresolvedInternal: 0,
    truncatedImports: 0,
    edgeCapHit: false,
    context: 'complete',
  },
});

describe('terminal lane read acknowledgment', () => {
  const agent = {
    agentId: 'dispatcher-ack-lane',
    cli: 'codex',
    task: 'inspect',
    workingDirectory: 'D:\\workspace',
    status: 'completed',
    parentSessionId: 'dispatcher-parent',
    startedAt: '2026-09-21T10:00:00.000Z',
    completedAt: '2026-09-21T10:02:30.000Z',
  };
  const key = `${agent.agentId}:${agent.completedAt}`;

  it('read from a tab alias acknowledges the resolved parent transition', async () => {
    const aliasAgent = { ...agent, agentId: 'dispatcher-alias-lane' };
    const read = jest.fn().mockResolvedValue({
      agentId: aliasAgent.agentId,
      stdout: '',
      stderr: '',
      lineCount: 0,
      totalLines: 0,
      omittedLines: 0,
      stdoutTotalLines: 0,
      stderrTotalLines: 0,
      truncated: false,
    });
    const status = jest.fn().mockResolvedValue(aliasAgent);
    const resolveCallerParentId = jest
      .fn()
      .mockReturnValue('dispatcher-parent');
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: { read, status, resolveCallerParentId },
      }),
    });
    await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        _callerSessionId: 'tab-alias',
        params: {
          name: 'ptah_agent_read',
          arguments: { agentId: aliasAgent.agentId },
        },
      }),
      deps,
    );
    expect(resolveCallerParentId).toHaveBeenCalledWith('tab-alias');
    expect(
      wasTerminalReadAcknowledged(
        `${aliasAgent.agentId}:${aliasAgent.completedAt}`,
      ),
    ).toBe(true);
  });

  it('read from a different resolved parent does not acknowledge', async () => {
    const otherAgent = { ...agent, agentId: 'dispatcher-other-parent-lane' };
    const read = jest.fn().mockResolvedValue({
      agentId: otherAgent.agentId,
      stdout: '',
      stderr: '',
      lineCount: 0,
      totalLines: 0,
      omittedLines: 0,
      stdoutTotalLines: 0,
      stderrTotalLines: 0,
      truncated: false,
    });
    const status = jest.fn().mockResolvedValue(otherAgent);
    const resolveCallerParentId = jest
      .fn()
      .mockReturnValue('different-session');
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: { read, status, resolveCallerParentId },
      }),
    });
    await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        _callerSessionId: 'different-tab',
        params: {
          name: 'ptah_agent_read',
          arguments: { agentId: otherAgent.agentId },
        },
      }),
      deps,
    );
    expect(resolveCallerParentId).toHaveBeenCalledWith('different-tab');
    expect(
      wasTerminalReadAcknowledged(
        `${otherAgent.agentId}:${otherAgent.completedAt}`,
      ),
    ).toBe(false);
  });

  it('read on a terminal lane acknowledges its observed transition', async () => {
    const read = jest.fn().mockResolvedValue({
      agentId: agent.agentId,
      stdout: '',
      stderr: '',
      lineCount: 0,
      totalLines: 0,
      omittedLines: 0,
      stdoutTotalLines: 0,
      stderrTotalLines: 0,
      truncated: false,
    });
    const status = jest.fn().mockResolvedValue(agent);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: { read, status } as unknown as PtahAPI['agent'],
      }),
    });
    await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        _callerSessionId: 'dispatcher-parent',
        params: {
          name: 'ptah_agent_read',
          arguments: { agentId: agent.agentId },
        },
      }),
      deps,
    );
    expect(wasTerminalReadAcknowledged(key)).toBe(true);
  });

  it.each(['status', 'resolver', 'cancellation'] as const)(
    'read returns output when %s fails',
    async (failure) => {
      const info = { ...agent, agentId: `read-failure-${failure}` };
      const read = jest.fn().mockResolvedValue({
        agentId: info.agentId,
        stdout: 'output',
        stderr: '',
        lineCount: 1,
        totalLines: 1,
        omittedLines: 0,
        stdoutTotalLines: 1,
        stderrTotalLines: 0,
        truncated: false,
      });
      const status = jest
        .fn()
        .mockImplementation(() =>
          failure === 'status'
            ? Promise.reject(new Error('status failed'))
            : Promise.resolve(info),
        );
      const resolveCallerParentId = jest.fn().mockImplementation(() => {
        if (failure === 'resolver') throw new Error('resolver failed');
        return 'dispatcher-parent';
      });
      if (failure === 'cancellation')
        await reconcilePendingCompletionRead(
          `${info.agentId}:${info.completedAt}`,
          async () => {
            throw new Error('cancel failed');
          },
        );
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { read, status, resolveCallerParentId },
        }),
      });
      const response = await handleMCPRequest(
        makeRequest({
          method: 'tools/call',
          _callerSessionId: 'tab-alias',
          params: {
            name: 'ptah_agent_read',
            arguments: { agentId: info.agentId },
          },
        }),
        deps,
      );
      expect(response.result).toBeDefined();
      expect(JSON.stringify(response.result)).toContain('output');
    },
  );
});

describe('artifact publish dispatch scope', () => {
  it('publishes under the resolved tab id for a resumed SDK session', async () => {
    const publish = jest.fn().mockResolvedValue({
      id: 'abcdefghijklmnop',
      revision: 1,
      title: 'Report',
      sessionId: 'tab-a',
      viewerUrl: 'ptah-artifact://abcdefghijklmnop/index.html',
      createdAt: '2026-10-20T12:00:00.000Z',
      savedPath: '/trusted/workspace/artifacts/index.html',
    });
    const deps = buildDeps({
      artifactStore: { publish, list: jest.fn(), readBytes: jest.fn() },
      getSessionWorkspace: (id) =>
        id === 'sdk-a' ? '/trusted/workspace' : undefined,
      getSessionTabId: (id) => (id === 'sdk-a' ? 'tab-a' : undefined),
    });
    const response = await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        _callerSessionId: 'sdk-a',
        params: {
          name: 'ptah_artifact_publish',
          arguments: { title: 'Report', html: '<h1>ok</h1>' },
        },
      }),
      deps,
    );
    expect(response.result).toBeDefined();
    expect(publish).toHaveBeenCalledWith(
      { workspaceRoot: '/trusted/workspace', sessionId: 'tab-a' },
      { title: 'Report', html: '<h1>ok</h1>' },
    );
  });

  it.each(['codex-app-server', 'provider-session', 'claude-sdk'] as const)(
    'publishes a %s artifact with the host-resolved scope',
    async (runtime) => {
      const publish = jest.fn().mockResolvedValue({
        id: 'abcdefghijklmnop',
        revision: 1,
        title: 'Report',
        sessionId: 'native-tab',
        viewerUrl: 'ptah-artifact://abcdefghijklmnop/index.html',
        createdAt: '2026-10-20T12:00:00.000Z',
        savedPath: '/trusted/workspace/artifacts/index.html',
      });
      const deps = buildDeps({
        artifactStore: { publish, list: jest.fn(), readBytes: jest.fn() },
        liveChatSessions: {
          resolve: (id) =>
            id === 'native-session'
              ? {
                  kind: 'resolved',
                  session: {
                    runtime,
                    sessionId: id,
                    tabId: 'native-tab',
                    workspaceRoot: '/trusted/workspace',
                    cwd: '/trusted/workspace',
                  },
                }
              : { kind: 'unresolved' },
        },
      });
      await handleMCPRequest(
        makeRequest({
          method: 'tools/call',
          _callerSessionId: 'native-session',
          _callerWorkspaceRoot: '/untrusted/workspace',
          params: {
            name: 'ptah_artifact_publish',
            arguments: { title: 'Report', html: '<h1>ok</h1>' },
          },
        }),
        deps,
      );
      expect(publish).toHaveBeenCalledWith(
        { workspaceRoot: '/trusted/workspace', sessionId: 'native-tab' },
        { title: 'Report', html: '<h1>ok</h1>' },
      );
    },
  );

  it('takes identity from the transport and rejects agent-supplied scope', async () => {
    const publish = jest.fn().mockResolvedValue({
      id: 'abcdefghijklmnop',
      revision: 1,
      title: 'Report',
      sessionId: 'trusted-session',
      viewerUrl: 'ptah-artifact://abcdefghijklmnop/index.html',
      createdAt: '2026-10-20T12:00:00.000Z',
      savedPath: '/trusted/workspace/artifacts/index.html',
    });
    const notify = jest.fn().mockResolvedValue(undefined);
    const deps = buildDeps({
      artifactStore: { publish, list: jest.fn(), readBytes: jest.fn() },
      notifyArtifactPublished: notify,
      getSessionWorkspace: (id) =>
        id === 'trusted-session' ? '/trusted/workspace' : undefined,
    });
    const request = makeRequest({
      method: 'tools/call',
      _callerSessionId: 'trusted-session',
      params: {
        name: 'ptah_artifact_publish',
        arguments: { title: 'Report', html: '<h1>ok</h1>' },
      },
    });
    expect((await handleMCPRequest(request, deps)).result).toBeDefined();
    expect(publish).toHaveBeenCalledWith(
      { workspaceRoot: '/trusted/workspace', sessionId: 'trusted-session' },
      { title: 'Report', html: '<h1>ok</h1>' },
    );
    expect(notify).toHaveBeenCalledTimes(1);
    const spoofed = await handleMCPRequest(
      {
        ...request,
        params: {
          name: 'ptah_artifact_publish',
          arguments: { title: 'Report', html: 'x', sessionId: 'forged' },
        },
      },
      deps,
    );
    expect(spoofed.result).toMatchObject({ isError: true });
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('refuses an unknown caller session instead of using another workspace', async () => {
    const publish = jest.fn();
    const deps = buildDeps({
      artifactStore: { publish, list: jest.fn(), readBytes: jest.fn() },
      getSessionWorkspace: () => undefined,
    });
    const response = await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        _callerWorkspaceRoot: '/declared/workspace',
        _callerSessionId: 'unknown-session',
        params: {
          name: 'ptah_artifact_publish',
          arguments: { title: 'Report', html: '<h1>ok</h1>' },
        },
      }),
      deps,
    );
    expect(response.result).toMatchObject({ isError: true });
    expect(publish).not.toHaveBeenCalled();
  });
});

describe('project state dispatch scope', () => {
  const stateRequest = (
    args: unknown,
    overrides: Partial<MCPRequest> = {},
  ): MCPRequest =>
    makeRequest({
      method: 'tools/call',
      _callerSessionId: 'trusted-session',
      params: { name: 'ptah_project_state_update', arguments: args },
      ...overrides,
    });
  const stateFile = '/trusted/workspace/.ptah/project-state.json';

  it('writes into the caller session workspace and pushes with its tab id', async () => {
    const projectFs = createMockFileSystemProvider();
    const notify = jest.fn().mockResolvedValue(undefined);
    const deps = buildDeps({
      projectStateFileSystem: projectFs,
      notifyProjectStateChanged: notify,
      getSessionWorkspace: (id) =>
        id === 'trusted-session' ? '/trusted/workspace' : undefined,
      getSessionTabId: (id) => (id === 'trusted-session' ? 'tab-a' : undefined),
    });
    const response = await handleMCPRequest(
      stateRequest({
        baseRevision: 0,
        set: {
          stage: { index: 1, total: 4, label: 'Start' },
          status: 'working',
        },
      }),
      deps,
    );
    expect(response.result).not.toMatchObject({ isError: true });
    expect(projectFs.__state.files.has(stateFile)).toBe(true);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]).toEqual([
      'project-state:changed',
      expect.objectContaining({
        rootKey: '/trusted/workspace',
        tabId: 'tab-a',
        outcome: expect.objectContaining({ kind: 'ok' }),
      }),
    ]);
  });

  it('prefers the live session workspace over a workspace the transport declares', async () => {
    const projectFs = createMockFileSystemProvider();
    const deps = buildDeps({
      projectStateFileSystem: projectFs,
      liveChatSessions: {
        resolve: (id) =>
          id === 'trusted-session'
            ? {
                kind: 'resolved',
                session: {
                  runtime: 'claude-sdk',
                  sessionId: id,
                  tabId: 'tab-a',
                  workspaceRoot: '/trusted/workspace',
                  cwd: '/trusted/workspace',
                },
              }
            : { kind: 'unresolved' },
      },
    });
    await handleMCPRequest(
      stateRequest(
        {
          baseRevision: 0,
          set: {
            stage: { index: 1, total: 4, label: 'Start' },
            status: 'working',
          },
        },
        { _callerWorkspaceRoot: '/untrusted/workspace' },
      ),
      deps,
    );
    expect(projectFs.__state.files.has(stateFile)).toBe(true);
    expect(
      projectFs.__state.files.has(
        '/untrusted/workspace/.ptah/project-state.json',
      ),
    ).toBe(false);
  });

  it('refuses an unknown caller session instead of using another workspace', async () => {
    const projectFs = createMockFileSystemProvider();
    const deps = buildDeps({
      projectStateFileSystem: projectFs,
      getSessionWorkspace: () => undefined,
    });
    const response = await handleMCPRequest(
      stateRequest({}, { _callerWorkspaceRoot: '/declared/workspace' }),
      deps,
    );
    expect(response.result).toMatchObject({ isError: true });
    expect(projectFs.readFile).not.toHaveBeenCalled();
    expect(projectFs.writeFile).not.toHaveBeenCalled();
  });

  it('rejects an agent-supplied path', async () => {
    const projectFs = createMockFileSystemProvider();
    const deps = buildDeps({
      projectStateFileSystem: projectFs,
      getSessionWorkspace: () => '/trusted/workspace',
    });
    // Seed a real state file so an ignored `path` argument (a plain read) would succeed.
    const seed = await handleMCPRequest(
      stateRequest({
        baseRevision: 0,
        set: {
          stage: { index: 1, total: 4, label: 'Start' },
          status: 'working',
        },
      }),
      deps,
    );
    expect(seed.result).not.toMatchObject({ isError: true });
    projectFs.readFile.mockClear();
    projectFs.writeFile.mockClear();
    projectFs.writeFileExclusive.mockClear();

    const response = await handleMCPRequest(
      stateRequest({ path: '/etc/passwd' }),
      deps,
    );
    expect(response.result).toMatchObject({ isError: true });
    expect(JSON.stringify(response.result)).toContain('path');
    expect(projectFs.readFile).not.toHaveBeenCalled();
    expect(projectFs.writeFile).not.toHaveBeenCalled();
    expect(projectFs.writeFileExclusive).not.toHaveBeenCalled();
  });

  it('denies a read-only caller before the handler runs', async () => {
    const projectFs = createMockFileSystemProvider();
    const response = await handleMCPRequest(
      stateRequest({}, { _callerCapability: 'read-only' }),
      buildDeps({
        projectStateFileSystem: projectFs,
        getSessionWorkspace: () => '/trusted/workspace',
      }),
    );
    expect(response.error).toEqual({
      code: MCP_CALLER_FORBIDDEN_CODE,
      message: MCP_TOOL_DENIED_MESSAGE,
    });
    expect(projectFs.exists).not.toHaveBeenCalled();
  });
});

/** A qualified graph coverage: three Python files the graph cannot analyse. */
const QUALIFIED_GRAPH_COVERAGE: LanguageCoverage = withCoverageVerdict({
  ...CLEAN_GRAPH_COVERAGE,
  unsupported: 3,
  unsupportedByLanguage: { python: 3 },
});

/**
 * The Batch 23b members every stub of the graph tools needs: a graph-capable
 * query file (no unsupported-language answer), the answering graph's coverage
 * with the file in it, and discovery through `findFiles` (a stub that may
 * return workspace-relative paths, as `ptah.search.findFiles` did).
 */
function graphToolStubs(
  options: {
    findFiles?: jest.Mock;
    fileCoverage?: Record<string, unknown>;
  } = {},
): Record<string, unknown> {
  const findFiles = options.findFiles ?? jest.fn().mockResolvedValue([]);
  return {
    unsupportedGraphLanguage: jest.fn(() => undefined),
    discoverSourceFiles: jest.fn(async (root: string) => ({
      files: ((await findFiles()) as string[]).map((file) =>
        path.isAbsolute(file) ? file : path.join(root, file),
      ),
      truncated: false,
      limit: 50_000,
    })),
    getGraphCoverageForFile: jest.fn(async (file: string) => ({
      coverage: CLEAN_GRAPH_COVERAGE,
      nodePath: file,
      ...options.fileCoverage,
    })),
    getGraphCoverage: jest
      .fn()
      .mockResolvedValue({ coverage: CLEAN_GRAPH_COVERAGE }),
  };
}

function makeRequest(overrides: Partial<MCPRequest> = {}): MCPRequest {
  return {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Handshake (initialize)
// ---------------------------------------------------------------------------

describe('protocol-handlers › handshake (initialize)', () => {
  it('returns MCP 2024-11-05 protocol version + tools capability', async () => {
    const logger = createMockLogger();
    const deps = buildDeps({ logger: asLogger(logger) });
    const req = makeRequest({
      id: 'handshake-42',
      method: 'initialize',
      params: { clientInfo: { name: 'claude-code', version: '0.1.0' } },
    });

    const res = await handleMCPRequest(req, deps);

    expect(res.jsonrpc).toBe('2.0');
    expect(res.id).toBe('handshake-42');
    expect(res.error).toBeUndefined();
    const result = res.result as {
      protocolVersion: string;
      capabilities: { tools: Record<string, unknown> };
      serverInfo: { name: string; version: string };
      instructions: string;
    };
    expect(result.protocolVersion).toBe('2024-11-05');
    expect(result.capabilities.tools).toEqual({});
    expect(result.serverInfo).toEqual({ name: 'ptah', version: '1.0.0' });
    expect(result.instructions).toBe(buildServerInstructions());
    // Logger must record both the top-level MCP Request and the initialize hook.
    expect(logger.info).toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// tools/list — namespace gating & IDE capabilities
// ---------------------------------------------------------------------------

describe('protocol-handlers › tools/list', () => {
  function getToolNames(res: MCPResponse): string[] {
    const result = res.result as { tools: Array<{ name: string }> } | undefined;
    return (result?.tools ?? []).map((t) => t.name);
  }

  it('always includes the 7 always-on core tools', async () => {
    const deps = buildDeps();
    const res = await handleMCPRequest(
      makeRequest({ id: 'list-1', method: 'tools/list' }),
      deps,
    );
    const names = getToolNames(res);
    expect(names).toContain('ptah_artifact_publish');

    for (const core of [
      'ptah_workspace_analyze',
      'ptah_search_files',
      'ptah_get_diagnostics',
      'ptah_count_tokens',
      'ptah_web_search',
      'execute_code',
      'approval_prompt',
    ]) {
      expect(names).toContain(core);
    }
  });

  it('excludes IDE / LSP tools when hasIDECapabilities is false', async () => {
    const deps = buildDeps({ hasIDECapabilities: false });
    const names = getToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'list-2', method: 'tools/list' }),
        deps,
      ),
    );
    expect(names).not.toContain('ptah_lsp_references');
    expect(names).not.toContain('ptah_lsp_definitions');
    expect(names).not.toContain('ptah_get_dirty_files');
  });

  it('includes IDE / LSP tools when hasIDECapabilities is true and ide namespace not disabled', async () => {
    const deps = buildDeps({ hasIDECapabilities: true });
    const names = getToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'list-3', method: 'tools/list' }),
        deps,
      ),
    );
    expect(names).toContain('ptah_lsp_references');
    expect(names).toContain('ptah_lsp_definitions');
    expect(names).toContain('ptah_get_dirty_files');
  });

  it('filters out namespace-toggleable tools listed in disabledMcpNamespaces', async () => {
    const deps = buildDeps({
      hasIDECapabilities: true,
      disabledMcpNamespaces: [
        'agent',
        'git',
        'json',
        'browser',
        'harness',
        'ide',
      ],
    });
    const names = getToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'list-4', method: 'tools/list' }),
        deps,
      ),
    );

    // Toggled-off namespace tools should be absent.
    for (const gone of [
      'ptah_lsp_references',
      'ptah_agent_spawn',
      'ptah_git_worktree_list',
      'ptah_json_validate',
      'ptah_browser_navigate',
      'ptah_harness_search_skills',
    ]) {
      expect(names).not.toContain(gone);
    }
    // Always-on core tools must survive all toggles.
    expect(names).toContain('ptah_workspace_analyze');
    expect(names).toContain('execute_code');
    expect(names).toContain('approval_prompt');
  });
});

// ---------------------------------------------------------------------------
// Harness tools
//
// Two invariants: all six harness methods are reachable as MCP tools (an agent
// that finished a build had nowhere to send the result because proposeConfig
// was reachable only from execute_code), and a degraded search is reported as a
// TOOL ERROR rather than as data an agent could read as a valid empty answer.
// ---------------------------------------------------------------------------

describe('harness tools', () => {
  function harnessDeps(harness: Record<string, unknown>) {
    return buildDeps({ ptahAPI: buildPtahAPIStub({ harness }) });
  }

  function callTool(
    name: string,
    args: Record<string, unknown>,
    deps: ProtocolHandlerDependencies,
  ): Promise<MCPResponse> {
    return handleMCPRequest(
      makeRequest({
        id: `call-${name}`,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
      deps,
    );
  }

  function toolResult(res: MCPResponse): {
    isError?: boolean;
    text: string;
  } {
    const result = res.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    return { isError: result.isError, text: result.content[0].text };
  }

  describe('execute_code during a desktop grant', () => {
    let active = true;
    let release: () => void;
    beforeEach(() => {
      active = true;
      release = desktopApprovalGuard.bindGrantActivity(() => active);
    });
    afterEach(() => release());

    /** The real namespace on fakes: the guard sits in the namespace itself. */
    function realHarness() {
      const install = jest.fn(async () => []);
      const saveProposal = jest.fn(
        async (
          sessionId: string,
          configUpdates: Record<string, unknown>,
          isConfigComplete: boolean,
        ) => ({
          version: 1 as const,
          workspaceRoot: '/ws',
          sessionId,
          configUpdates,
          isConfigComplete,
          updatedAt: '2026-12-29T00:00:00Z',
          revisions: [
            {
              id: 'revision-1',
              configUpdates,
              isConfigComplete,
              updatedAt: '2026-12-29T00:00:00Z',
            },
          ],
        }),
      );
      const harness = buildHarnessNamespace({
        pluginLoader: {
          getEffectivePluginConfig: jest.fn(),
          discoverSkillsForPlugins: jest.fn(() => []),
        },
        mcpRegistry: { listServers: jest.fn() },
        mcpInstaller: { install },
        getWorkspaceRoot: () => '/ws',
        getPolicyWorkspaceRoot: () => '/ws',
        getCallerSdkSessionId: () => 'sdk-1',
        getProposingTurnStartedAt: () => ({ release: () => undefined }),
        saveProposal,
        broadcast: jest.fn(),
        logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn() },
      } as unknown as Parameters<typeof buildHarnessNamespace>[0]);
      return { harness, install, saveProposal };
    }

    const RUN_ALL =
      'var out = []; for (var call of [' +
      "() => ptah.harness.installMcpServer('io.github.owner/server', { type: 'stdio', command: 'npx' })," +
      "() => ptah.harness.createSkill('my-skill', 'd', 'body')," +
      "() => ptah.harness.proposeConfig({ name: 'X' })" +
      "]) { try { await call(); out.push('ran'); } catch (e) { out.push(e.message); } } return out.join('|');";

    it('refuses the harness approvals reached through the ptah API and calls no service', async () => {
      const { harness, install, saveProposal } = realHarness();
      const text = toolResult(
        await callTool(
          'execute_code',
          { code: RUN_ALL },
          harnessDeps(harness as unknown as Record<string, unknown>),
        ),
      ).text;
      expect(text.split('|')).toEqual([
        expect.stringContaining('An agent controls the desktop'),
        expect.stringContaining('An agent controls the desktop'),
        expect.stringContaining('An agent controls the desktop'),
      ]);
      expect(install).not.toHaveBeenCalled();
      expect(saveProposal).not.toHaveBeenCalled();
    });

    /** Each call of `code` runs; the reply lists `ran` or the error text. */
    const runEach = (calls: readonly string[]): string =>
      'var out = []; for (var call of [' +
      calls.map((call) => `() => ${call}`).join(',') +
      "]) { try { await call(); out.push('ran'); } catch (e) { out.push(e.message); } } return out.join('|');";

    it('refuses an API path without a class and runs a classified one', async () => {
      const extra = { run: jest.fn(async () => 'x') };
      const read = jest.fn(async () => 'text');
      const deps = buildDeps({
        ptahAPI: {
          ...buildPtahAPIStub(),
          files: { read, list: jest.fn(), readJson: jest.fn() },
          extra,
        } as unknown as PtahAPI,
      });
      const text = toolResult(
        await callTool(
          'execute_code',
          { code: runEach(['ptah.extra.run()', "ptah.files.read('a.ts')"]) },
          deps,
        ),
      ).text;
      expect(text.split('|')).toEqual([
        expect.stringContaining('An agent controls the desktop'),
        'ran',
      ]);
      expect(extra.run).not.toHaveBeenCalled();
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('checks a refused API path with the guard of its tool, action included', async () => {
      const control = jest.fn(async () => ({ ok: true }));
      const spawn = jest.fn(async () => ({ agentId: 'a1' }));
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { control, spawn } as unknown as PtahAPI['agent'],
        }),
      });
      const text = toolResult(
        await callTool(
          'execute_code',
          {
            code: runEach([
              "ptah.agent.control('a1', 'm1', 'cancel')",
              "ptah.agent.control('a1', 'm1', 'retry')",
              "ptah.agent.spawn({ task: 't' })",
            ]),
          },
          deps,
        ),
      ).text;
      expect(text.split('|')).toEqual([
        'ran',
        expect.stringContaining('An agent controls the desktop'),
        expect.stringContaining('An agent controls the desktop'),
      ]);
      expect(control).toHaveBeenCalledTimes(1);
      expect(control).toHaveBeenCalledWith('a1', 'm1', 'cancel');
      expect(spawn).not.toHaveBeenCalled();
    });

    it('runs an API path without a class when no grant is active', async () => {
      active = false;
      const extra = { run: jest.fn(async () => 'x') };
      const deps = buildDeps({
        ptahAPI: { ...buildPtahAPIStub(), extra } as unknown as PtahAPI,
      });
      const text = toolResult(
        await callTool(
          'execute_code',
          { code: runEach(['ptah.extra.run()']) },
          deps,
        ),
      ).text;
      expect(text).toBe('ran');
      expect(extra.run).toHaveBeenCalledTimes(1);
    });

    it('runs the same proposeConfig call as before when no grant is active', async () => {
      active = false;
      const { harness, saveProposal } = realHarness();
      const text = toolResult(
        await callTool(
          'execute_code',
          { code: "return await ptah.harness.proposeConfig({ name: 'X' });" },
          harnessDeps(harness as unknown as Record<string, unknown>),
        ),
      ).text;
      expect(text).toContain('Proposed 1 configuration field(s)');
      expect(saveProposal).toHaveBeenCalledTimes(1);
    });
  });

  it('lists all six harness methods as tools', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'list-harness', method: 'tools/list' }),
        buildDeps(),
      ),
    );

    for (const tool of [
      'ptah_harness_search_skills',
      'ptah_harness_create_skill',
      'ptah_harness_search_mcp_registry',
      'ptah_harness_list_installed_mcp',
      'ptah_harness_install_mcp_server',
      'ptah_harness_propose_config',
    ]) {
      expect(names).toContain(tool);
    }
  });

  it('flags a degraded skill search as a tool error instead of a clean empty list', async () => {
    const deps = harnessDeps({
      searchSkills: jest.fn(async () => ({
        skills: [],
        count: 0,
        status: 'degraded',
        sources: [
          {
            source: 'skills.sh',
            status: 'failed',
            count: 0,
            error: 'upstream 503',
          },
        ],
        offset: 0,
        limit: 50,
        hasMore: false,
      })),
    });

    const { isError, text } = toolResult(
      await callTool('ptah_harness_search_skills', { query: 'threejs' }, deps),
    );

    expect(isError).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ status: 'degraded' });
  });

  it('returns a genuinely empty skill search as a normal success', async () => {
    const deps = harnessDeps({
      searchSkills: jest.fn(async () => ({
        skills: [],
        count: 0,
        status: 'ok',
        sources: [{ source: 'skills.sh', status: 'ok', count: 0 }],
        offset: 0,
        limit: 50,
        hasMore: false,
      })),
    });

    const { isError } = toolResult(
      await callTool('ptah_harness_search_skills', { query: 'threejs' }, deps),
    );

    expect(isError).toBeUndefined();
  });

  it('forwards the paging window to searchSkills', async () => {
    const searchSkills = jest.fn(async () => ({
      skills: [],
      count: 0,
      status: 'ok',
      sources: [],
      offset: 25,
      limit: 5,
      hasMore: false,
    }));
    await callTool(
      'ptah_harness_search_skills',
      { query: 'react', limit: 5, offset: 25 },
      harnessDeps({ searchSkills }),
    );
    expect(searchSkills).toHaveBeenCalledWith('react', 5, 25);
  });

  it('forwards the scope to createSkill and rejects an unknown one', async () => {
    const createSkill = jest.fn(async () => ({
      status: 'pending-review',
      draftId: 'draft-1',
      skillId: 'house-style',
      scope: 'workspace',
      destination: 'this workspace',
      message: 'Skill draft saved.',
    }));
    const deps = harnessDeps({ createSkill });

    await callTool(
      'ptah_harness_create_skill',
      {
        name: 'House Style',
        description: 'd',
        content: 'c',
        scope: 'workspace',
      },
      deps,
    );
    expect(createSkill).toHaveBeenCalledWith(
      'House Style',
      'd',
      'c',
      undefined,
      'workspace',
    );

    const { isError } = toolResult(
      await callTool(
        'ptah_harness_create_skill',
        { name: 'x', description: 'd', content: 'c', scope: 'global' },
        deps,
      ),
    );
    expect(isError).toBe(true);
    expect(createSkill).toHaveBeenCalledTimes(1);

    await callTool(
      'ptah_harness_create_skill',
      {
        name: 'Safe Skill',
        description: 'd',
        content: 'c',
        proposedBy: { kind: 'user', sessionId: 'spoofed' },
        sessionId: 'spoofed',
      },
      deps,
    );
    expect(createSkill).toHaveBeenLastCalledWith(
      'Safe Skill',
      'd',
      'c',
      undefined,
      undefined,
    );
  });

  it('forwards the scope to installMcpServer', async () => {
    const installMcpServer = jest.fn(async () => ({
      serverName: 'io.github.owner/server',
      serverKey: 'server',
      scope: 'user',
      targets: ['codex'],
      recordedTargets: [],
      results: [],
      warnings: [],
    }));
    const deps = harnessDeps({ installMcpServer });
    const config = { type: 'stdio', command: 'npx' };

    const { isError } = toolResult(
      await callTool(
        'ptah_harness_install_mcp_server',
        {
          serverName: 'io.github.owner/server',
          config,
          targets: ['codex'],
          scope: 'user',
        },
        deps,
      ),
    );
    expect(isError).toBeFalsy();
    expect(installMcpServer).toHaveBeenCalledWith(
      'io.github.owner/server',
      config,
      undefined,
      ['codex'],
      'user',
    );

    await callTool(
      'ptah_harness_install_mcp_server',
      { serverName: 'io.github.owner/server', config },
      deps,
    );
    expect(installMcpServer).toHaveBeenLastCalledWith(
      'io.github.owner/server',
      config,
      undefined,
      undefined,
      undefined,
    );
  });

  it('flags a degraded registry search as a tool error', async () => {
    const deps = harnessDeps({
      searchMcpRegistry: jest.fn(async () => ({
        servers: [],
        count: 0,
        status: 'degraded',
        sources: [
          {
            source: 'official',
            status: 'failed',
            count: 0,
            error: 'registry 503',
          },
        ],
      })),
    });

    const { isError } = toolResult(
      await callTool(
        'ptah_harness_search_mcp_registry',
        { query: 'postgres' },
        deps,
      ),
    );

    expect(isError).toBe(true);
  });

  it('reports an absent harness namespace as an error, not as an empty result', async () => {
    const { isError, text } = toolResult(
      await callTool('ptah_harness_search_skills', { query: 'x' }, buildDeps()),
    );

    expect(isError).toBe(true);
    expect(JSON.parse(text)).toMatchObject({ status: 'error', skills: [] });
  });

  it('routes propose_config to the namespace and echoes the completion flag', async () => {
    const proposeConfig = jest.fn(async () => 'Configuration marked complete.');
    const deps = harnessDeps({ proposeConfig });

    const { isError, text } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: { name: 'My Harness' }, isConfigComplete: true },
        deps,
      ),
    );

    expect(isError).toBeUndefined();
    expect(proposeConfig).toHaveBeenCalledWith({ name: 'My Harness' }, true);
    expect(JSON.parse(text)).toMatchObject({
      ok: true,
      isConfigComplete: true,
    });
  });

  it('rejects propose_config without an object configUpdates', async () => {
    const proposeConfig = jest.fn();
    const deps = harnessDeps({ proposeConfig });

    const { isError } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: 'nope' },
        deps,
      ),
    );

    expect(isError).toBe(true);
    expect(proposeConfig).not.toHaveBeenCalled();
  });

  it('reports a proposal lock timeout as a retryable tool error', async () => {
    const error = Object.assign(new Error('private lock path'), {
      name: 'FileLockTimeoutError',
    });
    const deps = harnessDeps({
      proposeConfig: jest.fn().mockRejectedValue(error),
    });
    const { isError, text } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: { name: 'X' } },
        deps,
      ),
    );
    expect(isError).toBe(true);
    expect(text).toMatch(/lock timed out.*Retry/i);
    expect(text).not.toContain('private lock path');
  });

  it('reports an unresolved SDK session as a tool error', async () => {
    const error = Object.assign(
      new Error(
        'Harness proposal could not be saved: no SDK session is resolved.',
      ),
      { name: 'HarnessProposalNoSessionError' },
    );
    const deps = harnessDeps({
      proposeConfig: jest.fn().mockRejectedValue(error),
    });
    const { isError, text } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: { name: 'X' } },
        deps,
      ),
    );
    expect(isError).toBe(true);
    expect(text).toMatch(/no SDK session.*Retry/i);
  });

  it('reports an invalid configUpdates field path with correction guidance', async () => {
    const error = Object.assign(
      new Error('Invalid configUpdates: mcpServers.0.command: Required'),
      { name: 'HarnessConfigUpdatesError' },
    );
    const deps = harnessDeps({
      proposeConfig: jest.fn().mockRejectedValue(error),
    });
    const { isError, text } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: { mcpServers: [{}] } },
        deps,
      ),
    );
    expect(isError).toBe(true);
    expect(text).toContain('mcpServers.0.command: Required');
    expect(text).toMatch(/Correct configUpdates/i);
    expect(text).not.toMatch(/Retry if the session and storage/i);
  });

  it('reports when no workspace is available for a proposal', async () => {
    const error = Object.assign(new Error('private workspace path'), {
      code: 'HARNESS_PROPOSAL_NO_WORKSPACE',
    });
    const deps = harnessDeps({
      proposeConfig: jest.fn().mockRejectedValue(error),
    });
    const { isError, text } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: { name: 'X' } },
        deps,
      ),
    );
    expect(isError).toBe(true);
    expect(text).toContain('no workspace is available');
    expect(text).not.toContain('private workspace path');
  });

  it('asks the user to reopen a proposal workspace that is not open', async () => {
    const error = Object.assign(new Error('private workspace path'), {
      code: 'HARNESS_PROPOSAL_WORKSPACE_NOT_OPEN',
    });
    const deps = harnessDeps({
      proposeConfig: jest.fn().mockRejectedValue(error),
    });
    const { isError, text } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: { name: 'X' } },
        deps,
      ),
    );
    expect(isError).toBe(true);
    expect(text).toContain('workspace folder is not open in Ptah');
    expect(text).toContain(
      'Do not retry; ask the user to reopen the workspace.',
    );
    expect(text).not.toContain('private workspace path');
  });

  it('reports a file-system error code without exposing its path', async () => {
    const error = Object.assign(new Error('EACCES: denied C:\\secret\\path'), {
      code: 'EACCES',
    });
    const deps = harnessDeps({
      proposeConfig: jest.fn().mockRejectedValue(error),
    });
    const { isError, text } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: { name: 'X' } },
        deps,
      ),
    );
    expect(isError).toBe(true);
    expect(text).toContain('(EACCES)');
    expect(text).not.toContain('C:\\secret\\path');
    expect(text).not.toContain(error.message);
  });

  it('reports an invalid SDK session id without Zod issue details', async () => {
    const parsed = z.string().safeParse(1);
    if (parsed.success) throw new Error('Expected Zod validation to fail');
    const deps = harnessDeps({
      proposeConfig: jest.fn().mockRejectedValue(parsed.error),
    });
    const { isError, text } = toolResult(
      await callTool(
        'ptah_harness_propose_config',
        { configUpdates: { name: 'X' } },
        deps,
      ),
    );
    expect(isError).toBe(true);
    expect(text).toContain('invalid SDK session id');
    expect(text).not.toContain('invalid_type');
    expect(text).not.toContain('expected');
  });
});

// ---------------------------------------------------------------------------
// Task specs namespace (TASK_2026_179, step 17)
// ---------------------------------------------------------------------------

const TASK_TOOLS = [
  'ptah_task_create',
  'ptah_task_update',
  'ptah_task_get',
  'ptah_task_list',
  'ptah_task_check',
] as const;

/** Tool definitions from a `tools/list` response. */
function listedTools(res: MCPResponse): Array<{
  name: string;
  annotations?: { readOnlyHint?: boolean };
}> {
  return (
    res.result as {
      tools: Array<{ name: string; annotations?: { readOnlyHint?: boolean } }>;
    }
  ).tools;
}

function listedToolNames(res: MCPResponse): string[] {
  return listedTools(res).map((tool) => tool.name);
}

describe('tools/list — task specs are ALWAYS ON', () => {
  it('exposes all five task tools in the default (no-config) tool list', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'tasks-1', method: 'tools/list' }),
        buildDeps(),
      ),
    );
    for (const tool of TASK_TOOLS) {
      expect(names).toContain(tool);
    }
  });

  /**
   * The namespace must be un-disableable, not merely on-by-default.
   *
   * Disabling every toggleable namespace AND passing `'tasks'` (the name a user
   * would reach for) must still leave all five present. If someone later wraps
   * these builders in a `disabled.has('tasks')` guard, this is what catches it.
   */
  it('survives disabledMcpNamespaces, including an explicit "tasks" entry', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'tasks-2', method: 'tools/list' }),
        buildDeps({
          hasIDECapabilities: true,
          disabledMcpNamespaces: [
            'tasks',
            'task',
            'ide',
            'agent',
            'git',
            'json',
            'browser',
            'harness',
            'code',
          ],
        }),
      ),
    );
    for (const tool of TASK_TOOLS) {
      expect(names).toContain(tool);
    }
    // Sanity: the toggles really did take effect for toggleable namespaces,
    // otherwise the assertion above proves nothing.
    expect(names).not.toContain('ptah_browser_navigate');
    expect(names).not.toContain('ptah_agent_spawn');
  });

  /**
   * No prose-writing tool, ever.
   *
   * The contract splits ownership: the carrier is machine-owned metadata and
   * prose is agent-owned. A `set_section` tool would put agent narrative onto
   * the file the Tasks board mutates — which is precisely the lost-status bug
   * this task set exists to close. Asserting on the PATTERN rather than one
   * exact name means a differently-spelled section-writer also fails.
   */
  it('exposes no *set_section* tool on any configuration', async () => {
    for (const deps of [
      buildDeps(),
      buildDeps({ hasIDECapabilities: true }),
      buildDeps({ hasIDECapabilities: true, hasSqliteLayer: true }),
    ]) {
      const names = listedToolNames(
        await handleMCPRequest(
          makeRequest({ id: 'tasks-3', method: 'tools/list' }),
          deps,
        ),
      );
      expect(names.filter((name) => name.includes('set_section'))).toEqual([]);
    }
  });

  it('declares the read-only task tools as read-only', async () => {
    const response = await handleMCPRequest(
      makeRequest({ id: 'tasks-4', method: 'tools/list' }),
      buildDeps(),
    );
    const byName = new Map(
      listedTools(response).map((tool) => [tool.name, tool]),
    );
    for (const readOnly of [
      'ptah_task_get',
      'ptah_task_list',
      'ptah_task_check',
    ]) {
      expect(byName.get(readOnly)?.annotations?.readOnlyHint).toBe(true);
    }
    // The mutating pair must NOT claim to be read-only.
    for (const mutating of ['ptah_task_create', 'ptah_task_update']) {
      expect(byName.get(mutating)?.annotations?.readOnlyHint).toBeUndefined();
    }
  });
});

describe('tools/call — task specs routing', () => {
  interface TasksApiMock {
    create: jest.Mock;
    update: jest.Mock;
    get: jest.Mock;
    list: jest.Mock;
    check: jest.Mock;
  }

  function buildTasksApi(): {
    tasks: TasksApiMock;
    deps: ProtocolHandlerDependencies;
  } {
    const tasks = {
      create: jest.fn().mockResolvedValue({ ok: true, task: { id: 'A' } }),
      update: jest.fn().mockResolvedValue({ ok: true, task: { id: 'A' } }),
      get: jest.fn().mockResolvedValue({ ok: true, task: { id: 'A' } }),
      list: jest.fn().mockResolvedValue({ ok: true, tasks: [], count: 0 }),
      check: jest.fn().mockResolvedValue({ ok: true, healthy: true }),
    };
    return { tasks, deps: buildDeps({ ptahAPI: buildPtahAPIStub({ tasks }) }) };
  }

  it('routes each task tool to its namespace method with the raw args', async () => {
    const { tasks, deps } = buildTasksApi();

    await handleMCPRequest(
      makeRequest({
        id: 'call-1',
        method: 'tools/call',
        params: {
          name: 'ptah_task_create',
          arguments: { title: 'New', type: 'FEATURE' },
        },
      }),
      deps,
    );
    expect(tasks.create).toHaveBeenCalledWith({
      title: 'New',
      type: 'FEATURE',
    });

    await handleMCPRequest(
      makeRequest({
        id: 'call-2',
        method: 'tools/call',
        params: {
          name: 'ptah_task_update',
          arguments: { taskId: 'TASK_2026_179', status: 'done' },
        },
      }),
      deps,
    );
    expect(tasks.update).toHaveBeenCalledWith({
      taskId: 'TASK_2026_179',
      status: 'done',
    });

    await handleMCPRequest(
      makeRequest({
        id: 'call-3',
        method: 'tools/call',
        params: { name: 'ptah_task_check' },
      }),
      deps,
    );
    expect(tasks.check).toHaveBeenCalled();
  });

  it('passes the authenticated caller session to the task update namespace', async () => {
    const { tasks, deps } = buildTasksApi();
    const args = { taskId: 'TASK_2026_179', status: 'in_progress' };
    await handleMCPRequest(
      makeRequest({
        id: 'attributed-update',
        method: 'tools/call',
        _callerSessionId: 'sdk-caller',
        params: { name: 'ptah_task_update', arguments: args },
      }),
      deps,
    );
    expect(tasks.update).toHaveBeenCalledWith(args, 'sdk-caller');
  });

  // TASK_2026_2415: mirrors the ptah_task_update caller-session threading
  // above — ptah_task_create must link the new task to the calling session
  // the same way, via the same getCallerSessionId() source.
  it('passes the authenticated caller session to the task create namespace', async () => {
    const { tasks, deps } = buildTasksApi();
    const args = { title: 'New', type: 'FEATURE' };
    await handleMCPRequest(
      makeRequest({
        id: 'attributed-create',
        method: 'tools/call',
        _callerSessionId: 'sdk-caller',
        params: { name: 'ptah_task_create', arguments: args },
      }),
      deps,
    );
    expect(tasks.create).toHaveBeenCalledWith(args, 'sdk-caller');
  });

  it('omits the caller session argument from the task create namespace when unauthenticated', async () => {
    const { tasks, deps } = buildTasksApi();
    const args = { title: 'New', type: 'FEATURE' };
    await handleMCPRequest(
      makeRequest({
        id: 'anon-create',
        method: 'tools/call',
        params: { name: 'ptah_task_create', arguments: args },
      }),
      deps,
    );
    expect(tasks.create).toHaveBeenCalledWith(args);
  });

  // TASK_2026_559 Batch 15 r1 S1: the page is sized by the SAME test the
  // result budget applies, so the budget step never cuts inside a row.
  it('hands ptah_task_list the result-budget test so the page fits whole', async () => {
    const { tasks, deps } = buildTasksApi();

    await handleMCPRequest(
      makeRequest({
        id: 'call-list',
        method: 'tools/call',
        params: { name: 'ptah_task_list', arguments: { limit: 5 } },
      }),
      deps,
    );

    expect(tasks.list).toHaveBeenCalledTimes(1);
    const [args, options] = tasks.list.mock.calls[0] as [
      unknown,
      { fits?: (text: string) => boolean } | undefined,
    ];
    expect(args).toEqual({ limit: 5 });
    expect(typeof options?.fits).toBe('function');
    expect(options?.fits?.('{"ok":true}')).toBe(true);
    expect(options?.fits?.('x'.repeat(8_001))).toBe(false);
  });

  /**
   * A validation refusal is DATA, not a protocol error: the namespace returns
   * `{ ok: false, ... }` and the dispatcher passes it through as a successful
   * tool result. That is what lets the agent read the reason and correct
   * itself instead of only seeing "tool failed".
   */
  it('passes a typed namespace refusal through as tool result content', async () => {
    const { tasks, deps } = buildTasksApi();
    tasks.update.mockResolvedValue({
      ok: false,
      code: 'TASK_CONFLICT',
      error: 'changed on disk',
    });

    const response = await handleMCPRequest(
      makeRequest({
        id: 'call-4',
        method: 'tools/call',
        params: {
          name: 'ptah_task_update',
          arguments: { taskId: 'TASK_2026_179', status: 'done' },
        },
      }),
      deps,
    );

    const result = response.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(result.content[0].text)).toEqual({
      ok: false,
      code: 'TASK_CONFLICT',
      error: 'changed on disk',
    });
  });
});

// ---------------------------------------------------------------------------
// ptah_session_link_task (TASK_2026_580, D12)
// ---------------------------------------------------------------------------

describe('ptah_session_link_task', () => {
  const TOOL = 'ptah_session_link_task';
  const TASK_ID = 'TASK_2026_580_9f77';
  /** Tab id → SDK session id, as the lifecycle manager would map it. */
  const SDK_IDS = new Map([['tab-1', 'sdk-session-1']]);

  function linkDeps(
    options: {
      recorder?: { linkTask: jest.Mock } | null;
      logger?: MockLogger;
    } = {},
  ): { deps: ProtocolHandlerDependencies; linkTask: jest.Mock } {
    const linkTask = jest.fn();
    const recorder =
      options.recorder === null
        ? undefined
        : (options.recorder ?? { linkTask });
    const sessionOrganization = buildSessionOrganizationNamespace({
      // The real wiring: the caller comes from the request context only.
      resolveCallerSessionId: () => {
        const caller = getCallerSessionId();
        return caller ? SDK_IDS.get(caller) : undefined;
      },
      getRecorder: () => recorder,
      getWorkspaceRootHint: () => undefined,
    });
    return {
      linkTask: recorder?.linkTask ?? linkTask,
      deps: buildDeps({
        ptahAPI: buildPtahAPIStub({ sessionOrganization }),
        logger: asLogger(options.logger ?? createMockLogger()),
      }),
    };
  }

  async function call(
    deps: ProtocolHandlerDependencies,
    args: Record<string, unknown>,
    extra: Partial<MCPRequest> = {},
  ): Promise<{ text: string; isError?: boolean }> {
    const res = await handleMCPRequest(
      makeRequest({
        id: 'link-1',
        method: 'tools/call',
        params: { name: TOOL, arguments: args },
        ...extra,
      }),
      deps,
    );
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: result.content[0].text, isError: result.isError };
  }

  it('is always on: listed even with every namespace toggle disabled', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'link-list', method: 'tools/list' }),
        buildDeps({
          disabledMcpNamespaces: [
            'tasks',
            'session',
            'sessionOrganization',
            'agent',
            'git',
            'json',
            'browser',
            'harness',
            'code',
          ],
        }),
      ),
    );
    expect(names).toContain(TOOL);
    expect(names.indexOf(TOOL)).toBe(names.indexOf('ptah_task_check') + 1);
  });

  it('links the CALLER resolved from the request context, not from args', async () => {
    const { deps, linkTask } = linkDeps();

    const { text, isError } = await call(
      deps,
      { taskId: TASK_ID },
      { _callerSessionId: 'tab-1' },
    );

    expect(isError).toBeUndefined();
    expect(linkTask).toHaveBeenCalledWith({
      sessionId: 'sdk-session-1',
      taskId: TASK_ID,
      role: 'primary',
      source: 'agent',
    });
    expect(text).toContain('Link recorded for this session (sdk-session-1)');
    expect(text).toContain(`task ${TASK_ID}, role primary`);
    // A success means "handed to the recorder", never "the task exists".
    expect(text).toContain('not checked');
  });

  it('refuses a session id passed as an argument', async () => {
    const { deps, linkTask } = linkDeps();

    const { text, isError } = await call(
      deps,
      { taskId: TASK_ID, sessionId: 'someone-else' },
      { _callerSessionId: 'tab-1' },
    );

    expect(isError).toBeUndefined();
    expect(text).toMatch(/^Not linked \(invalid-args\): /);
    expect(linkTask).not.toHaveBeenCalled();
  });

  it('reports organization-unavailable when the host has no recorder', async () => {
    const { deps } = linkDeps({ recorder: null });

    const { text } = await call(
      deps,
      { taskId: TASK_ID },
      { _callerSessionId: 'tab-1' },
    );

    expect(text).toMatch(/^Not linked \(organization-unavailable\): /);
  });

  it('reports unattributed-caller without a caller session or for an unknown tab', async () => {
    const { deps, linkTask } = linkDeps();

    for (const extra of [{}, { _callerSessionId: 'tab-unknown' }]) {
      const { text } = await call(deps, { taskId: TASK_ID }, extra);
      expect(text).toMatch(/^Not linked \(unattributed-caller\): /);
    }
    expect(linkTask).not.toHaveBeenCalled();
  });

  it('logs a recorder failure and returns fixed text without its message', async () => {
    const logger = createMockLogger();
    const recorder = {
      linkTask: jest.fn(() => {
        throw new Error('SQLITE_BUSY at /home/user/.ptah/org.db');
      }),
    };
    const { deps } = linkDeps({ recorder, logger });

    const { text } = await call(
      deps,
      { taskId: TASK_ID },
      { _callerSessionId: 'tab-1' },
    );

    expect(text).toMatch(/^Not linked \(link-failed\): /);
    expect(text).not.toContain('org.db');
    expect(logger.warn).toHaveBeenCalledWith(
      '[MCP] ptah_session_link_task: the recorder threw',
      'CodeExecutionMCP',
      { message: 'SQLITE_BUSY at /home/user/.ptah/org.db' },
    );
  });
});

// ---------------------------------------------------------------------------
// tools/list — eager (_meta alwaysLoad) marking
// ---------------------------------------------------------------------------

describe('protocol-handlers › tools/list eager _meta marking', () => {
  function getTools(
    res: MCPResponse,
  ): Array<{ name: string; _meta?: Record<string, unknown> }> {
    const result = res.result as
      | { tools: Array<{ name: string; _meta?: Record<string, unknown> }> }
      | undefined;
    return result?.tools ?? [];
  }

  function isEager(
    tool: { _meta?: Record<string, unknown> } | undefined,
  ): boolean {
    return tool?._meta?.['anthropic/alwaysLoad'] === true;
  }

  async function listTools(
    overrides: Partial<ProtocolHandlerDependencies> = {},
  ): Promise<Array<{ name: string; _meta?: Record<string, unknown> }>> {
    return getTools(
      await handleMCPRequest(
        makeRequest({ id: 'eager', method: 'tools/list' }),
        buildDeps(overrides),
      ),
    );
  }

  it('marks the always-eager tools with _meta alwaysLoad === true', async () => {
    const tools = await listTools();
    for (const name of [
      'ptah_search_files',
      'ptah_ast_analyze',
      'ptah_context_enrich_file',
      'ptah_get_diagnostics',
      'ptah_workspace_analyze',
      'ptah_agent_list',
      'ptah_agent_spawn',
    ]) {
      expect(isEager(tools.find((t) => t.name === name))).toBe(true);
    }
  });

  it('keeps other agent and routing tools deferred', async () => {
    const tools = await listTools();
    for (const name of [
      'ptah_agent_stop',
      'ptah_agent_message',
      'ptah_agent_message_status',
      'ptah_route_decide',
      'ptah_outcome_report',
    ]) {
      expect(isEager(tools.find((tool) => tool.name === name))).toBe(false);
    }
    for (const name of [
      'ptah_agent_read',
      'ptah_agent_status',
      'ptah_session_handoff_ack',
    ]) {
      expect(isEager(tools.find((tool) => tool.name === name))).toBe(true);
    }
  });

  it('keeps execute_code available but deferred behind tool search', async () => {
    const tools = await listTools();
    const executeCode = tools.find((tool) => tool.name === 'execute_code');

    expect(executeCode).toBeDefined();
    expect(isEager(executeCode)).toBe(false);
    // Only the result-budget declaration (Task 2f.2), no alwaysLoad.
    expect(executeCode?._meta).toEqual({
      'anthropic/maxResultSizeChars': 8000,
    });
  });

  it('does NOT mark non-eager tools (e.g. a browser tool) with alwaysLoad', async () => {
    const tools = await listTools();
    const browser = tools.find((t) => t.name === 'ptah_browser_navigate');
    expect(browser).toBeDefined();
    expect(isEager(browser)).toBe(false);
    expect(browser?._meta).toEqual({ 'anthropic/maxResultSizeChars': 8000 });
  });

  it('marks IDE-only eager tools only when hasIDECapabilities is true', async () => {
    const withIde = await listTools({ hasIDECapabilities: true });
    for (const name of [
      'ptah_lsp_references',
      'ptah_lsp_definitions',
      'ptah_get_dirty_files',
    ]) {
      expect(isEager(withIde.find((t) => t.name === name))).toBe(true);
    }
  });

  it('does NOT mark IDE-only eager tools when hasIDECapabilities is false', async () => {
    const tools = await listTools({ hasIDECapabilities: false });
    expect(tools.find((t) => t.name === 'ptah_lsp_references')).toBeUndefined();
  });

  it('marks SQLite-only eager tools only when hasSqliteLayer is true', async () => {
    const withSqlite = await listTools({ hasSqliteLayer: true });
    for (const name of ['ptah_code_search_symbols', 'ptah_memory_search']) {
      expect(isEager(withSqlite.find((t) => t.name === name))).toBe(true);
    }
  });

  it('does NOT mark SQLite-only eager tools when hasSqliteLayer is falsy', async () => {
    const tools = await listTools();
    expect(
      isEager(tools.find((t) => t.name === 'ptah_code_search_symbols')),
    ).toBe(false);
    expect(isEager(tools.find((t) => t.name === 'ptah_memory_search'))).toBe(
      false,
    );
  });
});

// ---------------------------------------------------------------------------
// tools/call — individual tool routing
// ---------------------------------------------------------------------------

describe('protocol-handlers › tools/call individual tool routing', () => {
  it('routes ptah_search_files to ptahAPI.search.findFiles and wraps text content', async () => {
    const findFiles = jest.fn().mockResolvedValue(['a.ts', 'b.ts']);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        search: { findFiles } as unknown as PtahAPI['search'],
      }),
    });

    const res = await handleMCPRequest(
      makeRequest({
        id: 99,
        method: 'tools/call',
        params: {
          name: 'ptah_search_files',
          arguments: { pattern: '**/*.ts', limit: 10 },
        },
      }),
      deps,
    );

    // One more than the limit, to learn whether the result was capped.
    expect(findFiles).toHaveBeenCalledWith('**/*.ts', 11);
    const content = (
      res.result as { content: Array<{ type: string; text: string }> }
    ).content;
    expect(content).toHaveLength(1);
    expect(content[0].type).toBe('text');
    expect(content[0].text).toContain('a.ts');
    expect(content[0].text).toContain('b.ts');
  });

  // TASK_2026_559 Batch 20.2p: per-record JSON keys cost the promised saving.
  it('writes ptah_ast_analyze records as tables behind parse status, functions last', async () => {
    const analyze = jest.fn().mockResolvedValue({
      parseStatus: 'ok',
      errorNodeCount: 0,
      errorNodeCountCapped: false,
      // Lane H merge (24r): the namespace returns the full coverage, verdict
      // first; the dispatcher writes it compact (22c).
      coverage: withCoverageVerdict({
        supportedLanguages: ['typescript', 'javascript'],
        census: 'complete',
        analyzed: 1,
        unchecked: 0,
        failed: 0,
        unsupported: 0,
        unrecognised: 0,
        nonSource: 0,
        excluded: 0,
        omittedByCap: 0,
      }),
      file: 'src/a.ts',
      language: 'typescript',
      functions: [
        { name: 'load', parameters: ['id'], startLine: 1, endLine: 4 },
        { name: 'save', parameters: [], startLine: 6, endLine: 9 },
      ],
      classes: [],
      imports: [{ source: 'node:path', importedSymbols: ['join'] }],
      exports: [{ name: 'load', kind: 'function' }],
    });
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        ast: { analyze } as unknown as PtahAPI['ast'],
      }),
    });

    const res = await handleMCPRequest(
      makeRequest({
        id: 'ast-1',
        method: 'tools/call',
        params: { name: 'ptah_ast_analyze', arguments: { file: 'src/a.ts' } },
      }),
      deps,
    );

    expect(analyze).toHaveBeenCalledWith('src/a.ts', undefined);
    const content = (
      res.result as { content: Array<{ type: string; text: string }> }
    ).content;
    // TASK_2026_2299: a zero error count and a plain clean coverage are
    // dropped; classes, exports and imports come before functions.
    expect(content[0].text).toBe(
      '{"parseStatus":"ok","file":"src/a.ts","language":"typescript",' +
        '"classes":[],"exports":[["name","kind"],["load","function"]],' +
        '"imports":[["source","importedSymbols"],["node:path",["join"]]],' +
        '"functions":[["name","parameters","startLine","endLine"],["load",["id"],1,4],["save",[],6,9]]}',
    );
  });

  // TASK_2026_559 Batch 11: a capped search looked complete, and an empty
  // pattern reached the provider and came back as its thrown error.
  describe('ptah_search_files limit probe and argument validation', () => {
    const NOTICE_TAIL = 'narrow the pattern or raise limit)';

    async function searchFiles(
      args: Record<string, unknown>,
      findFiles: jest.Mock,
    ): Promise<{ text: string; isError: boolean | undefined }> {
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          search: { findFiles } as unknown as PtahAPI['search'],
        }),
      });
      const res = await handleMCPRequest(
        makeRequest({
          id: 'sf',
          method: 'tools/call',
          params: { name: 'ptah_search_files', arguments: args },
        }),
        deps,
      );
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      return { text: result.content[0].text, isError: result.isError };
    }

    const files = (n: number): string[] =>
      Array.from({ length: n }, (_, i) => `src/f${i}.ts`);

    it('shows the first `limit` files and a notice when more matched', async () => {
      const findFiles = jest.fn().mockResolvedValue(files(4));

      const { text, isError } = await searchFiles(
        { pattern: '**/*.ts', limit: 3 },
        findFiles,
      );

      expect(isError).toBeFalsy();
      expect(findFiles).toHaveBeenCalledWith('**/*.ts', 4);
      expect(text).toContain(
        'Found: more than 3 files (showing first 3; narrow the pattern or raise limit)',
      );
      expect(text).toContain('src/f2.ts');
      expect(text).not.toContain('src/f3.ts');
    });

    it('applies the default limit of 50 through the same probe', async () => {
      const findFiles = jest.fn().mockResolvedValue(files(51));

      const { text } = await searchFiles({ pattern: '**/*' }, findFiles);

      expect(findFiles).toHaveBeenCalledWith('**/*', 51);
      expect(text).toContain('(showing first 50; ' + NOTICE_TAIL);
      expect(text).toContain('src/f49.ts');
      expect(text).not.toContain('src/f50.ts');
    });

    it('adds no notice when exactly `limit` files matched', async () => {
      const findFiles = jest.fn().mockResolvedValue(files(3));

      const { text } = await searchFiles(
        { pattern: '*.ts', limit: 3 },
        findFiles,
      );

      expect(text).toContain('Found: 3 files');
      expect(text).not.toContain(NOTICE_TAIL);
    });

    it('adds no notice under the limit', async () => {
      const findFiles = jest.fn().mockResolvedValue(files(2));

      const { text } = await searchFiles(
        { pattern: '*.ts', limit: 10 },
        findFiles,
      );

      expect(text).toContain('Found: 2 files');
      expect(text).not.toContain(NOTICE_TAIL);
    });

    it('caps a provider that ignores the requested maximum', async () => {
      const findFiles = jest.fn().mockResolvedValue(files(9));

      const { text } = await searchFiles(
        { pattern: '*.ts', limit: 2 },
        findFiles,
      );

      expect(text).toContain('(showing first 2; ' + NOTICE_TAIL);
      expect(text).not.toContain('src/f2.ts');
    });

    it('treats a null limit as the default', async () => {
      const findFiles = jest.fn().mockResolvedValue([]);

      await searchFiles({ pattern: '*.ts', limit: null }, findFiles);

      expect(findFiles).toHaveBeenCalledWith('*.ts', 51);
    });

    it.each([
      ['a POSIX absolute pattern', '/opt/data/**'],
      ['a Windows absolute pattern', 'D:/data/**'],
      ['a parent segment', '../**/*.ts'],
      ['a parent segment in a brace list', '{..,src}/**/*.ts'],
    ])(
      'lists no file outside the workspace for %s',
      async (_label, pattern) => {
        const findFiles = jest.fn().mockResolvedValue([]);

        const { text, isError } = await searchFiles({ pattern }, findFiles);

        expect(isError).toBe(true);
        expect(text).toContain('pattern must');
        expect(findFiles).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['an empty string', ''],
      ['whitespace only', '   \t'],
      ['a number', 42],
      ['missing', undefined],
    ])(
      'returns a tool error without calling the provider when the pattern is %s',
      async (_label, pattern) => {
        const findFiles = jest.fn().mockResolvedValue([]);

        const { text, isError } = await searchFiles({ pattern }, findFiles);

        expect(isError).toBe(true);
        expect(text).toBe(
          'Error: "pattern" is required and must be a non-empty string.',
        );
        expect(findFiles).not.toHaveBeenCalled();
      },
    );

    it('passes escaped glob patterns byte-for-byte to the provider', async () => {
      const pattern = 'app/\\[id\\]/*.tsx';
      const findFiles = jest.fn().mockResolvedValue([]);
      await searchFiles({ pattern }, findFiles);
      expect(findFiles).toHaveBeenCalledWith(pattern, 51);
    });

    it.each([
      ['zero', 0],
      ['negative', -5],
      ['a fraction', 2.5],
      ['NaN', Number.NaN],
      ['a numeric string', '10'],
    ])(
      'returns a tool error without calling the provider when the limit is %s',
      async (_label, limit) => {
        const findFiles = jest.fn().mockResolvedValue([]);

        const { text, isError } = await searchFiles(
          { pattern: '*.ts', limit },
          findFiles,
        );

        expect(isError).toBe(true);
        expect(text).toBe(
          `Error: "limit" must be an integer from 1 to ${Number.MAX_SAFE_INTEGER} (omit it for the default 50).`,
        );
        expect(findFiles).not.toHaveBeenCalled();
      },
    );

    // TASK_2026_559 Batch 11b (r1 M1): discovery published `limit` as any
    // number, so 0, -1 and 2.5 passed the schema and failed the handler.
    it('advertises exactly the limits the handler accepts, and its default', async () => {
      const schema = buildSearchFilesTool().inputSchema.properties['limit'] as {
        type?: unknown;
        minimum?: unknown;
        maximum?: unknown;
        default?: unknown;
      };
      const schemaAccepts = (value: number): boolean =>
        (schema.type === 'integer'
          ? Number.isInteger(value)
          : schema.type === 'number') &&
        (typeof schema.minimum !== 'number' || value >= schema.minimum) &&
        (typeof schema.maximum !== 'number' || value <= schema.maximum);

      for (const limit of [
        1,
        2,
        50,
        10_000,
        Number.MAX_SAFE_INTEGER,
        Number.MAX_SAFE_INTEGER + 1,
        1e20,
        0,
        -1,
        -50,
        0.5,
        2.5,
      ]) {
        const findFiles = jest.fn().mockResolvedValue([]);
        const { isError } = await searchFiles(
          { pattern: '*.ts', limit },
          findFiles,
        );
        const handlerAccepts = !isError && findFiles.mock.calls.length === 1;
        expect({ limit, accepted: schemaAccepts(limit) }).toEqual({
          limit,
          accepted: handlerAccepts,
        });
      }

      const findFiles = jest.fn().mockResolvedValue([]);
      await searchFiles({ pattern: '*.ts' }, findFiles);
      expect(schema.default).toBe(50);
      expect(findFiles).toHaveBeenCalledWith(
        '*.ts',
        Number(schema.default) + 1,
      );
    });
  });

  it('builds the dependency graph from ABSOLUTE paths and resolves a relative query arg', async () => {
    const root = path.resolve('/ws');
    let built = false;
    const isBuilt = jest.fn(async () => built);
    // A small workspace: the build ends inside the bounded wait, so the first
    // call is answered.
    const buildGraph = jest.fn(async () => {
      built = true;
      return { nodeCount: 2 };
    });
    const getDependents = jest.fn().mockResolvedValue([]);
    const getInfo = jest.fn().mockResolvedValue({ path: root });
    const findFiles = jest.fn().mockResolvedValue(['src/a.ts', 'src/b.ts']);

    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        workspace: { getInfo } as unknown as PtahAPI['workspace'],
        dependencies: {
          ...graphToolStubs({ findFiles }),
          isBuilt,
          buildGraph,
          getDependents,
          reserveGraphBuild: jest.fn(() => 1),
          getGraphBuildState: jest.fn(() => ({
            generation: 1,
            building: false,
          })),
        } as unknown as PtahAPI['dependencies'],
      }),
    });

    await handleMCPRequest(
      makeRequest({
        id: 5,
        method: 'tools/call',
        params: {
          name: 'ptah_get_dependents',
          arguments: { file: 'src/a.ts' },
        },
      }),
      deps,
    );

    // Graph built with absolute file paths (relative findFiles results joined to root).
    expect(buildGraph).toHaveBeenCalledWith(
      [path.join(root, 'src/a.ts'), path.join(root, 'src/b.ts')],
      root,
      2,
      { yieldToForeground: true, generation: 1 },
    );
    // Relative query arg resolved to absolute before querying.
    expect(getDependents).toHaveBeenCalledWith(path.join(root, 'src/a.ts'));
  });

  it('passes an absolute dependency query arg through unchanged', async () => {
    const abs = path.resolve('/ws/src/a.ts');
    const getDependencies = jest.fn().mockResolvedValue([]);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        workspace: {
          getInfo: jest.fn().mockResolvedValue({ path: path.resolve('/ws') }),
        } as unknown as PtahAPI['workspace'],
        dependencies: {
          ...graphToolStubs(),
          isBuilt: jest.fn().mockResolvedValue(true),
          getDependencies,
        } as unknown as PtahAPI['dependencies'],
      }),
    });

    await handleMCPRequest(
      makeRequest({
        id: 6,
        method: 'tools/call',
        params: {
          name: 'ptah_get_dependencies',
          arguments: { file: abs },
        },
      }),
      deps,
    );

    expect(getDependencies).toHaveBeenCalledWith(abs, undefined);
  });

  // Batch 23b: discovery is bounded (census limit) and every discovered file
  // goes to the build, whose own fair parse cap (Batch 23a) chooses what it
  // parses; a truncated discovery passes its limit so the census says so.
  it.each([
    ['a complete discovery', false],
    ['a truncated discovery', true],
  ])(
    'builds from every file of %s and passes the discovered count',
    async (_label, truncated) => {
      const root = path.resolve('/ws');
      const discovered = Array.from({ length: 5_354 }, (_, i) =>
        path.join(root, `src/file-${String(i).padStart(4, '0')}.ts`),
      );
      const discoverSourceFiles = jest.fn().mockResolvedValue({
        files: discovered,
        truncated,
        limit: 50_000,
      });
      const buildGraph = jest.fn().mockResolvedValue({ nodeCount: 5_000 });
      await handleMCPRequest(
        makeRequest({
          id: 'b23b-discovery',
          method: 'tools/call',
          params: { name: 'ptah_get_dependents', arguments: { file: 'a.ts' } },
        }),
        buildDeps({
          ptahAPI: buildPtahAPIStub({
            workspace: {
              getInfo: jest.fn().mockResolvedValue({ path: root }),
            } as unknown as PtahAPI['workspace'],
            dependencies: {
              ...graphToolStubs(),
              discoverSourceFiles,
              isBuilt: jest.fn().mockResolvedValue(false),
              buildGraph,
              getDependents: jest.fn().mockResolvedValue([]),
              reserveGraphBuild: jest.fn(() => 1),
              getGraphBuildState: jest.fn(() => ({
                generation: 1,
                building: false,
              })),
            } as unknown as PtahAPI['dependencies'],
          }),
        }),
      );

      expect(discoverSourceFiles).toHaveBeenCalledWith(root);
      expect(buildGraph).toHaveBeenCalledWith(discovered, root, 5_354, {
        yieldToForeground: true,
        generation: 1,
        ...(truncated ? { censusLimit: 50_000 } : {}),
      });
    },
  );

  // r4 B1 (FB): a workspace root that does not exist answered every graph
  // tool with a clean, complete, empty graph. Real namespace and graph
  // service; discovery runs the adapters' bounded call.
  it.each([['ptah_get_dependents'], ['ptah_get_dependencies']])(
    '%s over a missing workspace root answers with an unknown census, never clean',
    async (toolName) => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-b23b-r4-'));
      const root = path.join(tempDir, 'nonexistent');
      try {
        const graph = new DependencyGraphService(
          {
            analyzeSource: jest.fn(async () =>
              Result.ok({
                imports: [],
                exports: [],
                functions: [],
                classes: [],
              }),
            ),
          } as unknown as AstAnalysisService,
          {
            readFile: jest.fn(async () => 'source'),
          } as unknown as FileSystemService,
          asLogger(createMockLogger()),
        );
        const findFiles = jest.fn(
          async (
            pattern: string,
            exclude: string[],
            maxResults: number,
            cwd: string,
          ) => {
            const tally = createFailureTally();
            const matches = await collectBounded(
              walkGlobMatches(pattern, {
                exclude,
                cwd,
                dot: true,
                onFailure: tally.onFailure,
              }),
              maxResults,
            );
            const failures = tally.failures();
            if (failures !== undefined) {
              throw new IncompleteFileSearchError(matches, failures);
            }
            return matches;
          },
        );
        const dependencies = buildDependencyNamespace({
          dependencyGraph: graph,
          workspaceProvider: { getWorkspaceRoot: () => root },
          fileSystemProvider: { findFiles } as unknown as IFileSystemProvider,
        } as unknown as AnalysisNamespaceDependencies);
        const res = await handleMCPRequest(
          makeRequest({
            id: `b23b-r4-missing-root-${toolName}`,
            method: 'tools/call',
            params: { name: toolName, arguments: { file: 'src/a.ts' } },
          }),
          buildDeps({
            ptahAPI: buildPtahAPIStub({
              workspace: {
                getInfo: jest.fn().mockResolvedValue({ path: root }),
              } as unknown as PtahAPI['workspace'],
              dependencies,
            }),
          }),
        );
        const body = JSON.parse(
          (res.result as { content: Array<{ text: string }> }).content[0].text,
        ) as Record<string, unknown>;

        expect(body).toMatchObject({
          count: 0,
          fileInGraph: false,
          coverage: { clean: false, census: 'unknown' },
        });
        expect((body['coverage'] as { reasons: string[] }).reasons[0]).toBe(
          'census?',
        );
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    },
  );

  // r3 B1 (FB): a discovery that could not read part of the tree builds a
  // graph whose census is unknown, never a clean complete one.
  it('builds with an unknown census when discovery reports unreadable paths', async () => {
    const root = path.resolve('/ws');
    const buildGraph = jest.fn().mockResolvedValue({ nodeCount: 1 });
    await handleMCPRequest(
      makeRequest({
        id: 'b23b-unreadable',
        method: 'tools/call',
        params: { name: 'ptah_get_dependents', arguments: { file: 'a.ts' } },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          workspace: {
            getInfo: jest.fn().mockResolvedValue({ path: root }),
          } as unknown as PtahAPI['workspace'],
          dependencies: {
            ...graphToolStubs(),
            discoverSourceFiles: jest.fn().mockResolvedValue({
              files: [path.join(root, 'a.ts')],
              truncated: false,
              limit: 50_000,
              unreadable: { paths: 2, byCode: { EIO: 1, EACCES: 1 } },
            }),
            isBuilt: jest.fn().mockResolvedValue(false),
            buildGraph,
            getDependents: jest.fn().mockResolvedValue([]),
            reserveGraphBuild: jest.fn(() => 1),
            getGraphBuildState: jest.fn(() => ({
              generation: 1,
              building: false,
            })),
          } as unknown as PtahAPI['dependencies'],
        }),
      }),
    );

    expect(buildGraph).toHaveBeenCalledWith(
      [path.join(root, 'a.ts')],
      root,
      1,
      {
        yieldToForeground: true,
        generation: 1,
        censusUnknown: true,
      },
    );
  });

  describe.each([
    ['ptah_get_dependents', 'getDependents', 'dependents'],
    ['ptah_get_dependencies', 'getDependencies', 'dependencies'],
  ])('%s graph completeness', (toolName, method, listField) => {
    const root = path.resolve('/ws');

    async function call(coverage: Record<string, unknown>): Promise<{
      body: Record<string, unknown>;
      getGraphCoverageForFile: jest.Mock;
    }> {
      const getGraphCoverageForFile = jest.fn().mockResolvedValue(coverage);
      const res = await handleMCPRequest(
        makeRequest({
          id: `b9-${toolName}`,
          method: 'tools/call',
          params: { name: toolName, arguments: { file: 'src/a.ts' } },
        }),
        buildDeps({
          ptahAPI: buildPtahAPIStub({
            workspace: {
              getInfo: jest.fn().mockResolvedValue({ path: root }),
            } as unknown as PtahAPI['workspace'],
            dependencies: {
              ...graphToolStubs(),
              isBuilt: jest.fn().mockResolvedValue(true),
              [method]: jest.fn().mockResolvedValue([]),
              getGraphCoverageForFile,
            } as unknown as PtahAPI['dependencies'],
          }),
        }),
      );
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      expect(result.isError).not.toBe(true);
      return {
        body: JSON.parse(result.content[0].text) as Record<string, unknown>,
        getGraphCoverageForFile,
      };
    }

    it('adds no completeness fields when the graph covers every discovered file', async () => {
      const stored = path.join(root, 'Src/A.ts');
      const { body, getGraphCoverageForFile } = await call({
        graphedFiles: 120,
        discoveredFiles: 120,
        coverage: CLEAN_GRAPH_COVERAGE,
        nodePath: stored,
      });
      expect(getGraphCoverageForFile).toHaveBeenCalledWith(
        path.join(root, 'src/a.ts'),
      );
      // Batch 23b: status first, then coverage, then the graph's own
      // spelling of the file, then the list.
      expect(Object.keys(body)).toEqual([
        'count',
        'fileInGraph',
        'coverage',
        'file',
        listField,
      ]);
      // Batch 22c: a clean coverage is written as `{clean, analyzed}` only.
      expect(body).toEqual({
        count: 0,
        fileInGraph: true,
        coverage: { clean: true, analyzed: 2 },
        file: stored,
        [listField]: [],
      });
    });

    it('adds no completeness fields, and an unknown coverage, when no graph answers', async () => {
      const unknown = withCoverageVerdict({
        ...CLEAN_GRAPH_COVERAGE,
        census: 'unknown',
      });
      const { body } = await call({ coverage: unknown });
      expect(body).not.toHaveProperty('incomplete');
      expect(body).not.toHaveProperty('graphedFiles');
      expect(body).toMatchObject({
        fileInGraph: false,
        coverage: { clean: false, census: 'unknown' },
        file: path.join(root, 'src/a.ts'),
      });
    });

    it('says incomplete, with both counts, when the cap dropped files', async () => {
      const { body } = await call({
        graphedFiles: 5_000,
        discoveredFiles: 5_354,
        coverage: CLEAN_GRAPH_COVERAGE,
      });
      expect(body).toMatchObject({
        [listField]: [],
        count: 0,
        incomplete: true,
        graphedFiles: 5_000,
        discoveredFiles: 5_354,
      });
    });
  });

  /**
   * Batch 22c (User Decision 21): on a small answer the coverage block must
   * not outweigh the answer. Overhead = exact o200k tokens of the answer
   * text minus those of the same answer without `coverage`. Fails before
   * 22c: the full block (every zero bucket, census, supportedLanguages,
   * resolution) cost more than either cap.
   */
  describe('ptah_get_dependents coverage overhead on a small answer', () => {
    const root = path.resolve('/ws');
    const dependents = [
      'libs/shared-core/src/consumer-a.ts',
      'libs/shared-core/src/consumer-b.ts',
      'apps/web/src/app/feature.ts',
      'apps/api/src/main.ts',
    ].map((file) => path.join(root, file));
    /** Clean coverage over a small fixture workspace. */
    const CLEAN_OVERHEAD_CAP = 40;
    /** A typical qualified coverage (a few Python and shell files). */
    const QUALIFIED_OVERHEAD_CAP = 120;
    const TYPICAL_QUALIFIED = withCoverageVerdict({
      supportedLanguages: ['typescript', 'javascript'],
      census: 'complete',
      analyzed: 128,
      unchecked: 0,
      failed: 0,
      unsupported: 2,
      unrecognised: 3,
      nonSource: 41,
      excluded: null,
      omittedByCap: 0,
      unsupportedByLanguage: { python: 2 },
      resolution: {
        external: 57,
        unresolvedInternal: 0,
        truncatedImports: 0,
        edgeCapHit: false,
        context: 'complete',
      },
    });

    async function overhead(coverage: LanguageCoverage): Promise<{
      tokens: number;
      body: Record<string, unknown>;
    }> {
      const res = await handleMCPRequest(
        makeRequest({
          id: 'b22c-overhead',
          method: 'tools/call',
          params: {
            name: 'ptah_get_dependents',
            arguments: { file: 'libs/shared-core/src/hub.ts' },
          },
        }),
        buildDeps({
          ptahAPI: buildPtahAPIStub({
            workspace: {
              getInfo: jest.fn().mockResolvedValue({ path: root }),
            } as unknown as PtahAPI['workspace'],
            dependencies: {
              ...graphToolStubs(),
              isBuilt: jest.fn().mockResolvedValue(true),
              getDependents: jest.fn().mockResolvedValue(dependents),
              getGraphCoverageForFile: jest.fn(async (file: string) => ({
                coverage,
                nodePath: file,
              })),
            } as unknown as PtahAPI['dependencies'],
          }),
        }),
      );
      const text = (res.result as { content: Array<{ text: string }> })
        .content[0].text;
      const body = JSON.parse(text) as Record<string, unknown>;
      const { coverage: _coverage, ...withoutCoverage } = body;
      return {
        tokens:
          countTokens(text) - countTokens(JSON.stringify(withoutCoverage)),
        body,
      };
    }

    it(`costs at most ${CLEAN_OVERHEAD_CAP} tokens when clean`, async () => {
      const { tokens, body } = await overhead(CLEAN_GRAPH_COVERAGE);
      expect(body['coverage']).toEqual({ clean: true, analyzed: 2 });
      expect(body['dependents']).toEqual(dependents);
      expect(tokens).toBeLessThanOrEqual(CLEAN_OVERHEAD_CAP);
    });

    it(`costs at most ${QUALIFIED_OVERHEAD_CAP} tokens when qualified, unknowns kept`, async () => {
      const { tokens, body } = await overhead(TYPICAL_QUALIFIED);
      expect(body['coverage']).toEqual({
        clean: false,
        reasons: ['unsupported', 'unrecognised'],
        supportedLanguages: ['typescript', 'javascript'],
        analyzed: 128,
        unsupported: 2,
        unrecognised: 3,
        nonSource: 41,
        excluded: null,
        unsupportedByLanguage: { python: 2 },
        resolution: { external: 57 },
      });
      expect(tokens).toBeLessThanOrEqual(QUALIFIED_OVERHEAD_CAP);
    });
  });

  // Round 2 review R2-B1: the coverage reported is that of the graph which
  // answered the query, not the session root's. Real graph service and
  // namespace; only the parser and file reads are stubbed.
  describe.each([['ptah_get_dependents'], ['ptah_get_dependencies']])(
    '%s coverage of the answering graph',
    (toolName) => {
      const rootA = path.resolve('/ws-a');
      const rootB = path.resolve('/ws-b');
      const nested = path.join(rootA, 'pkg');

      function realGraph(): DependencyGraphService {
        return new DependencyGraphService(
          {
            analyzeSource: jest.fn(async () =>
              Result.ok({
                imports: [],
                exports: [],
                functions: [],
                classes: [],
              }),
            ),
          } as unknown as AstAnalysisService,
          {
            readFile: jest.fn(async () => 'source'),
          } as unknown as FileSystemService,
          asLogger(createMockLogger()),
        );
      }

      async function query(
        graph: DependencyGraphService,
        file: string,
      ): Promise<Record<string, unknown>> {
        const dependencies = buildDependencyNamespace({
          dependencyGraph: graph,
          workspaceProvider: { getWorkspaceRoot: () => rootA },
        } as unknown as AnalysisNamespaceDependencies);
        const res = await handleMCPRequest(
          makeRequest({
            id: `b9-r2-${toolName}`,
            method: 'tools/call',
            params: { name: toolName, arguments: { file } },
          }),
          buildDeps({
            ptahAPI: buildPtahAPIStub({
              // The session root is A throughout.
              workspace: {
                getInfo: jest.fn().mockResolvedValue({ path: rootA }),
              } as unknown as PtahAPI['workspace'],
              dependencies,
            }),
          }),
        );
        const result = res.result as {
          content: Array<{ text: string }>;
          isError?: boolean;
        };
        expect(result.isError).not.toBe(true);
        return JSON.parse(result.content[0].text) as Record<string, unknown>;
      }

      it("reports root B's cap for a file under B while the session root A is complete", async () => {
        const graph = realGraph();
        await graph.buildGraph([path.join(rootA, 'a.ts')], rootA);
        await graph.buildGraph([path.join(rootB, 'b.ts')], rootB, 5_001);
        const body = await query(graph, path.join(rootB, 'b.ts'));
        expect(body).toMatchObject({
          incomplete: true,
          graphedFiles: 1,
          discoveredFiles: 5_001,
        });
      });

      it('reports no cap for a complete root B while the session root A is capped', async () => {
        const graph = realGraph();
        await graph.buildGraph([path.join(rootA, 'a.ts')], rootA, 7_000);
        await graph.buildGraph([path.join(rootB, 'b.ts')], rootB);
        const body = await query(graph, path.join(rootB, 'b.ts'));
        expect(body).not.toHaveProperty('incomplete');
        expect(body).not.toHaveProperty('graphedFiles');
        expect(body).not.toHaveProperty('discoveredFiles');
      });

      it('reports the nested root for a file under it, and the outer root elsewhere', async () => {
        const graph = realGraph();
        await graph.buildGraph([path.join(rootA, 'a.ts')], rootA);
        await graph.buildGraph([path.join(nested, 'x.ts')], nested, 9);
        expect(await query(graph, path.join(nested, 'x.ts'))).toMatchObject({
          incomplete: true,
          graphedFiles: 1,
          discoveredFiles: 9,
        });
        expect(await query(graph, path.join(rootA, 'a.ts'))).not.toHaveProperty(
          'incomplete',
        );
      });
    },
  );

  // Batch 23b carried criterion R4-B1 (User Decision 20): the reviewer's
  // case-variant probe through the dispatcher's own path conversion, the
  // real namespace and the real graph service.
  describe('R4-B1 case-variant query paths through the dispatcher', () => {
    const onWin32 = process.platform === 'win32';
    const ROOT = 'D:/Repo';
    const A = 'D:/Repo/Pkg/A.ts';
    const B = 'D:/Repo/Pkg/B.ts';
    const C = 'D:/Repo/Pkg/C.ts';

    async function call(
      toolName: string,
      args: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      const graph = new DependencyGraphService(
        {
          analyzeSource: jest.fn(async (_c: string, _l: string, p: string) =>
            Result.ok({
              imports:
                p === A
                  ? [{ source: './B', importedSymbols: [] }]
                  : p === B
                    ? [{ source: './C', importedSymbols: [] }]
                    : [],
              exports: [],
              functions: [],
              classes: [],
            }),
          ),
        } as unknown as AstAnalysisService,
        {
          readFile: jest.fn(async () => 'source'),
        } as unknown as FileSystemService,
        asLogger(createMockLogger()),
      );
      await graph.buildGraph([A, B, C], ROOT);
      const res = await handleMCPRequest(
        makeRequest({
          id: `r4-b1-${toolName}`,
          method: 'tools/call',
          params: { name: toolName, arguments: args },
        }),
        buildDeps({
          ptahAPI: buildPtahAPIStub({
            workspace: {
              getInfo: jest.fn().mockResolvedValue({ path: ROOT }),
            } as unknown as PtahAPI['workspace'],
            dependencies: buildDependencyNamespace({
              dependencyGraph: graph,
              workspaceProvider: { getWorkspaceRoot: () => ROOT },
            } as unknown as AnalysisNamespaceDependencies),
          }),
        }),
      );
      return JSON.parse(
        (res.result as { content: Array<{ text: string }> }).content[0].text,
      ) as Record<string, unknown>;
    }

    it('the matching-case control answers with the stored spelling and clean coverage', async () => {
      expect(
        await call('ptah_get_dependencies', { file: 'Pkg/A.ts', depth: 2 }),
      ).toMatchObject({
        count: 2,
        fileInGraph: true,
        coverage: { clean: true },
        file: A,
        dependencies: [B, C],
      });
    });

    (onWin32 ? it.each : it.skip.each)([
      ['relative', 'pkg/a.ts', 'pkg/b.ts'],
      ['absolute', 'd:/repo/pkg/a.ts', 'd:\\repo\\PKG\\b.ts'],
    ])(
      'a %s case variant answers the same edges, never [] with clean coverage',
      async (_label, aVariant, bVariant) => {
        expect(
          await call('ptah_get_dependencies', { file: aVariant, depth: 2 }),
        ).toMatchObject({
          count: 2,
          fileInGraph: true,
          file: A,
          dependencies: [B, C],
        });
        expect(
          await call('ptah_get_dependents', { file: bVariant }),
        ).toMatchObject({
          count: 1,
          fileInGraph: true,
          file: B,
          dependents: [A],
        });
      },
    );

    it('a file the graph does not hold says so beside a clean coverage', async () => {
      expect(
        await call('ptah_get_dependents', { file: 'Pkg/New.ts' }),
      ).toMatchObject({
        count: 0,
        fileInGraph: false,
        coverage: { clean: true },
        dependents: [],
      });
    });
  });

  // Round 2 review R2-S1: a list over the result budget is cut, but the
  // completeness fields come before it and survive the cut.
  describe.each([
    ['ptah_get_dependents', 'getDependents'],
    ['ptah_get_dependencies', 'getDependencies'],
  ])('%s completeness through the result budget', (toolName, method) => {
    let spoolRoot: string;

    beforeEach(() => {
      spoolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-b9-r2-'));
    });

    afterEach(() => {
      fs.rmSync(spoolRoot, { recursive: true, force: true });
    });

    it.each([
      ['the full output is saved', false],
      ['the full output cannot be saved', true],
    ])(
      'keeps incomplete and both counts when %s',
      async (_label, failSpool) => {
        if (failSpool) {
          // A file where the spool directory's parent must be: the save fails.
          fs.writeFileSync(path.join(spoolRoot, '.ptah'), 'not a directory');
        }
        const list = Array.from(
          { length: 1_500 },
          (_, i) => `C:/ws/lib/module-${i}.ts`,
        );
        const res = await handleMCPRequest(
          makeRequest({
            id: `b9-r2-budget-${toolName}`,
            method: 'tools/call',
            params: { name: toolName, arguments: { file: 'C:/ws/lib/hub.ts' } },
            _callerWorkspaceRoot: spoolRoot,
          }),
          buildDeps({
            workspaceProvider: knownFolders(spoolRoot),
            ptahAPI: buildPtahAPIStub({
              workspace: {
                getInfo: jest.fn().mockResolvedValue({ path: 'C:/ws' }),
              } as unknown as PtahAPI['workspace'],
              dependencies: {
                ...graphToolStubs(),
                isBuilt: jest.fn().mockResolvedValue(true),
                [method]: jest.fn().mockResolvedValue(list),
                getGraphCoverageForFile: jest.fn().mockResolvedValue({
                  graphedFiles: 5_000,
                  discoveredFiles: 6_000,
                  coverage: QUALIFIED_GRAPH_COVERAGE,
                  nodePath: 'C:/ws/lib/hub.ts',
                }),
              } as unknown as PtahAPI['dependencies'],
            }),
          }),
        );
        const text = (res.result as { content: Array<{ text: string }> })
          .content[0].text;

        // The list was cut to the budget, measured in tokens...
        expect(text.length).toBeLessThanOrEqual(
          getToolResultBudget(toolName).chars,
        );
        expect(countTokensPiecewise(text)).toBeLessThanOrEqual(
          getToolResultBudget(toolName).tokens,
        );
        expect(text).not.toContain('module-1499.ts');
        // ...and the completeness fields and the coverage verdict were not.
        expect(text).toMatch(/"count":\s*1500/);
        expect(text).toMatch(/"incomplete":\s*true/);
        expect(text).toMatch(/"graphedFiles":\s*5000/);
        expect(text).toMatch(/"discoveredFiles":\s*6000/);
        expect(text).toMatch(/"fileInGraph":\s*true/);
        expect(text).toMatch(
          /"coverage":\s*\{\s*"clean":\s*false,\s*"reasons":\s*\[\s*"unsupported"\s*\]/,
        );
      },
    );

    // Round 3 review: a query path long enough to use the token budget on its
    // own must not push the completeness fields out of the cut.
    it('keeps incomplete and both counts ahead of a very long query path', async () => {
      const longFile = `C:/ws/${'deepabc/'.repeat(810)}hub.ts`;
      const res = await handleMCPRequest(
        makeRequest({
          id: `b9-r3-long-path-${toolName}`,
          method: 'tools/call',
          params: { name: toolName, arguments: { file: longFile } },
          _callerWorkspaceRoot: spoolRoot,
        }),
        buildDeps({
          workspaceProvider: knownFolders(spoolRoot),
          ptahAPI: buildPtahAPIStub({
            workspace: {
              getInfo: jest.fn().mockResolvedValue({ path: 'C:/ws' }),
            } as unknown as PtahAPI['workspace'],
            dependencies: {
              ...graphToolStubs(),
              isBuilt: jest.fn().mockResolvedValue(true),
              [method]: jest
                .fn()
                .mockResolvedValue(['C:/ws/lib/a.ts', 'C:/ws/lib/b.ts']),
              getGraphCoverageForFile: jest.fn().mockResolvedValue({
                graphedFiles: 5_000,
                discoveredFiles: 6_000,
                coverage: CLEAN_GRAPH_COVERAGE,
              }),
            } as unknown as PtahAPI['dependencies'],
          }),
        }),
      );
      const text = (res.result as { content: Array<{ text: string }> })
        .content[0].text;

      expect(text.length).toBeLessThanOrEqual(
        getToolResultBudget(toolName).chars,
      );
      expect(text).toMatch(/"count":\s*2/);
      expect(text).toMatch(/"incomplete":\s*true/);
      expect(text).toMatch(/"graphedFiles":\s*5000/);
      expect(text).toMatch(/"discoveredFiles":\s*6000/);
    });

    // Batch 23b (Decision 15 pattern, plan "Placement"): a very long path and
    // an oversized list together keep the qualified coverage verdict and the
    // file-in-graph status inside the cut, measured in tokens end to end
    // through the real budget layer.
    it('keeps fileInGraph and the qualified coverage ahead of a very long path and an oversized list', async () => {
      const longFile = `C:/ws/${'deepabc/'.repeat(810)}hub.ts`;
      const list = Array.from(
        { length: 1_500 },
        (_, i) => `C:/ws/lib/module-${i}.ts`,
      );
      const res = await handleMCPRequest(
        makeRequest({
          id: `b23b-long-path-${toolName}`,
          method: 'tools/call',
          params: { name: toolName, arguments: { file: longFile } },
          _callerWorkspaceRoot: spoolRoot,
        }),
        buildDeps({
          workspaceProvider: knownFolders(spoolRoot),
          ptahAPI: buildPtahAPIStub({
            workspace: {
              getInfo: jest.fn().mockResolvedValue({ path: 'C:/ws' }),
            } as unknown as PtahAPI['workspace'],
            dependencies: {
              ...graphToolStubs(),
              isBuilt: jest.fn().mockResolvedValue(true),
              [method]: jest.fn().mockResolvedValue(list),
              getGraphCoverageForFile: jest.fn().mockResolvedValue({
                graphedFiles: 5_000,
                discoveredFiles: 6_000,
                coverage: QUALIFIED_GRAPH_COVERAGE,
              }),
            } as unknown as PtahAPI['dependencies'],
          }),
        }),
      );
      const text = (res.result as { content: Array<{ text: string }> })
        .content[0].text;

      const budget = getToolResultBudget(toolName);
      expect(countTokensPiecewise(text)).toBeLessThanOrEqual(budget.tokens);
      expect(text.length).toBeLessThanOrEqual(budget.chars);
      expect(text).not.toContain('module-1499.ts');
      expect(text).toMatch(/"count":\s*1500/);
      expect(text).toMatch(/"fileInGraph":\s*false/);
      expect(text).toMatch(
        /"coverage":\s*\{\s*"clean":\s*false,\s*"reasons":\s*\[\s*"unsupported"\s*\]/,
      );
      expect(text).toMatch(/"unsupportedByLanguage":\s*\{\s*"python":\s*3/);
    });
  });

  // Batch 23b FB "vendor tree does not exhaust discovery", end to end: the
  // real namespace, graph service and a fast-glob provider (the Electron/CLI
  // provider's call) over a temporary tree. Vendor trees never reach the
  // graph; recognised files it cannot analyse are counted in its coverage.
  it('builds the graph from bounded discovery: vendor trees excluded, other languages counted', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-b23b-graph-'));
    try {
      const write = (relative: string): void => {
        fs.mkdirSync(path.dirname(path.join(root, relative)), {
          recursive: true,
        });
        fs.writeFileSync(path.join(root, relative), '');
      };
      // r1 B1: upper-case extensions (LIB.TS, analysis.R) are discovered too.
      [
        'src/app.ts',
        'src/util.ts',
        'src/LIB.TS',
        // Kotlin never gets graph edges (Decision 19); Python has them since 33.
        'src/App.kt',
        'stats/analysis.R',
        'bin/cli.js',
      ].forEach(write);
      for (let i = 0; i < 8; i++) write(`vendor/lib/v${i}.ts`);
      const app = path.join(root, 'src', 'app.ts').replace(/\\/g, '/');
      const graph = new DependencyGraphService(
        {
          analyzeSource: jest.fn(async (_c: string, _l: string, p: string) =>
            Result.ok({
              imports:
                p === app ? [{ source: './util', importedSymbols: [] }] : [],
              exports: [],
              functions: [],
              classes: [],
            }),
          ),
        } as unknown as AstAnalysisService,
        {
          readFile: jest.fn(async () => 'source'),
        } as unknown as FileSystemService,
        asLogger(createMockLogger()),
      );
      // The Electron adapter's own bounded call: the walk, stopped at the limit.
      const findFiles = jest.fn(
        async (
          pattern: string,
          exclude: string[],
          maxResults: number,
          cwd: string,
        ) =>
          collectBounded(
            walkGlobMatches(pattern, {
              exclude,
              cwd,
              dot: true,
              // No failure is expected in this fixture; one would fail it.
              onFailure: (code) => {
                throw new Error(`unexpected walk failure ${code}`);
              },
            }),
            maxResults,
          ),
      );
      const dependencies = buildDependencyNamespace({
        dependencyGraph: graph,
        workspaceProvider: { getWorkspaceRoot: () => root },
        fileSystemProvider: { findFiles } as unknown as IFileSystemProvider,
      } as unknown as AnalysisNamespaceDependencies);
      const res = await handleMCPRequest(
        makeRequest({
          id: 'b23b-discovery-e2e',
          method: 'tools/call',
          params: {
            name: 'ptah_get_dependents',
            arguments: { file: 'src/util.ts' },
          },
        }),
        buildDeps({
          ptahAPI: buildPtahAPIStub({
            workspace: {
              getInfo: jest.fn().mockResolvedValue({ path: root }),
            } as unknown as PtahAPI['workspace'],
            dependencies,
          }),
        }),
      );
      const body = JSON.parse(
        (res.result as { content: Array<{ text: string }> }).content[0].text,
      ) as Record<string, unknown>;

      expect(body).toMatchObject({
        count: 1,
        fileInGraph: true,
        coverage: {
          clean: false,
          reasons: ['unsupported'],
          analyzed: 3,
          unsupported: 2,
          unsupportedByLanguage: { kotlin: 1, r: 1 },
          excluded: null,
        },
        dependents: [app],
      });
      // Batch 22c: the compact block leaves the clean values out (a complete
      // census, zero buckets) and keeps the unknown `excluded: null`.
      const coverage = body['coverage'] as Record<string, unknown>;
      expect(coverage).not.toHaveProperty('census');
      expect(coverage).not.toHaveProperty('failed');
      expect(coverage).not.toHaveProperty('omittedByCap');
      // Only the project's own five recognised files were discovered.
      expect(graph.getCoverage(root)).toEqual({
        graphedFiles: 5,
        discoveredFiles: 5,
      });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  // Batch 23b FB "dependents of a python file is not a silent empty list":
  // a file the graph cannot hold is answered unsupported-language, through
  // the real namespace, and starts no graph build. Python is graphed since
  // Batch 33, so a Kotlin file (never graphed, Decision 19) stands in.
  describe.each([['ptah_get_dependents'], ['ptah_get_dependencies']])(
    '%s for a file the graph cannot hold',
    (toolName) => {
      it.each([
        ['src/App.kt', 'kotlin'],
        ['README.md', '.md'],
      ])('%s answers unsupported-language (%s)', async (file, language) => {
        const graph = new DependencyGraphService(
          {} as unknown as AstAnalysisService,
          {} as unknown as FileSystemService,
          asLogger(createMockLogger()),
        );
        const findFiles = jest.fn().mockResolvedValue([]);
        const dependencies = buildDependencyNamespace({
          dependencyGraph: graph,
          workspaceProvider: { getWorkspaceRoot: () => path.resolve('/ws') },
          fileSystemProvider: { findFiles } as unknown as IFileSystemProvider,
        } as unknown as AnalysisNamespaceDependencies);
        const res = await handleMCPRequest(
          makeRequest({
            id: `b23b-unsupported-${toolName}`,
            method: 'tools/call',
            params: { name: toolName, arguments: { file } },
          }),
          buildDeps({
            ptahAPI: buildPtahAPIStub({
              workspace: {
                getInfo: jest
                  .fn()
                  .mockResolvedValue({ path: path.resolve('/ws') }),
              } as unknown as PtahAPI['workspace'],
              dependencies,
            }),
          }),
        );
        const result = res.result as {
          content: Array<{ text: string }>;
          isError?: boolean;
        };
        const body = JSON.parse(result.content[0].text) as Record<
          string,
          unknown
        >;

        expect(result.isError).not.toBe(true);
        expect(Object.keys(body)[0]).toBe('status');
        expect(body).toEqual({
          status: 'unsupported-language',
          language,
          supportedLanguages: [
            'typescript',
            'javascript',
            'tsx',
            'python',
            'go',
            'csharp',
          ],
          message: expect.stringContaining('Graph languages'),
          file,
        });
        expect(body).not.toHaveProperty('count');
        // No build was started for it.
        expect(findFiles).not.toHaveBeenCalled();
        expect(graph.getBuildState(path.resolve('/ws')).generation).toBe(
          undefined,
        );
      });
    },
  );

  it('ptah_count_tokens reads a relative path as-is through the sandbox', async () => {
    const read = jest.fn().mockResolvedValue('source');
    const countTokens = jest.fn().mockResolvedValue(42);
    const getInfo = jest.fn();
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        files: { read } as unknown as PtahAPI['files'],
        context: { countTokens } as unknown as PtahAPI['context'],
        workspace: { getInfo } as unknown as PtahAPI['workspace'],
      }),
    });

    await handleMCPRequest(
      makeRequest({
        id: 1,
        method: 'tools/call',
        params: { name: 'ptah_count_tokens', arguments: { file: 'src/a.ts' } },
      }),
      deps,
    );

    expect(read).toHaveBeenCalledWith('src/a.ts');
    expect(getInfo).not.toHaveBeenCalled();
    expect(countTokens).toHaveBeenCalledWith('source');
  });

  it('ptah_count_tokens rewrites an absolute in-workspace path to relative for the sandbox', async () => {
    const read = jest.fn().mockResolvedValue('source');
    const countTokens = jest.fn().mockResolvedValue(7);
    const getInfo = jest.fn().mockResolvedValue({ path: 'D:/ws' });
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        files: { read } as unknown as PtahAPI['files'],
        context: { countTokens } as unknown as PtahAPI['context'],
        workspace: { getInfo } as unknown as PtahAPI['workspace'],
      }),
    });

    await handleMCPRequest(
      makeRequest({
        id: 2,
        method: 'tools/call',
        params: {
          name: 'ptah_count_tokens',
          arguments: { file: 'D:/ws/src/a.ts' },
        },
      }),
      deps,
    );

    expect(read).toHaveBeenCalledWith(path.join('src', 'a.ts'));
  });

  (process.platform === 'win32' ? it.skip : it)(
    'ptah_count_tokens reads a linked node_modules file of an open folder for a session caller',
    async () => {
      const base = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-count-nm-')),
      );
      try {
        const main = path.join(base, 'main');
        const sessionRoot = path.join(main, '.wt', 'x');
        const pkg = path.join(main, 'node_modules', 'pkg');
        fs.mkdirSync(pkg, { recursive: true });
        fs.writeFileSync(path.join(pkg, 'package.json'), '{ "name": "pkg" }');
        fs.mkdirSync(sessionRoot, { recursive: true });
        fs.symlinkSync(
          path.join(main, 'node_modules'),
          path.join(sessionRoot, 'node_modules'),
          'dir',
        );
        const files = buildFilesNamespace({
          fileSystemManager: {},
          workspaceProvider: {
            getWorkspaceRoot: () => sessionRoot,
            getWorkspaceFolders: () => [main],
          },
          fileSystemProvider: {
            exists: async (target: string) => fs.existsSync(target),
            readFile: async (target: string) => fs.readFileSync(target, 'utf8'),
          },
        } as unknown as Parameters<typeof buildFilesNamespace>[0]);
        const countTokens = jest.fn().mockResolvedValue(5);
        const deps = buildDeps({
          ptahAPI: buildPtahAPIStub({
            files,
            context: { countTokens } as unknown as PtahAPI['context'],
            workspace: {
              getInfo: jest.fn(),
            } as unknown as PtahAPI['workspace'],
          }),
        });

        const res = await handleMCPRequest(
          makeRequest({
            id: 'count-linked',
            method: 'tools/call',
            _callerSessionId: 'session-1',
            _callerBinding: {
              kind: 'session',
              sessionId: 'session-1',
              capability: 'privileged',
            },
            params: {
              name: 'ptah_count_tokens',
              arguments: { file: 'node_modules/pkg/package.json' },
            },
          }),
          deps,
        );

        const result = res.result as { isError?: boolean };
        expect(res.error).toBeUndefined();
        expect(result.isError).not.toBe(true);
        expect(countTokens).toHaveBeenCalledWith('{ "name": "pkg" }');
      } finally {
        fs.rmSync(base, { recursive: true, force: true });
      }
    },
  );

  it('ptah_get_diagnostics passes the files scope to the namespace and formats its payload: requested first, siblings capped (TASK_2026_559)', async () => {
    const requested = 'D:/ws/libs/a/src/changed.ts';
    const sibling = 'D:/ws/libs/a/src/other.ts';
    const diagnostics = [
      ...Array.from({ length: 120 }, (_, i) => ({
        file: sibling,
        line: i + 1,
        severity: 'error',
        message: `sibling-${i} broken`,
      })),
      ...Array.from({ length: 3 }, (_, i) => ({
        file: requested,
        line: i + 1,
        severity: 'error',
        message: `requested-${i} broken`,
      })),
    ];
    // The namespace returns the scope it resolved against the session root;
    // the formatter reads it from the payload, not from the tool arguments.
    const getErrors = jest.fn().mockResolvedValue({
      status: 'available',
      source: 'typescript-compiler',
      diagnostics,
      requestedFiles: [requested],
    });
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        diagnostics: { getErrors } as unknown as PtahAPI['diagnostics'],
      }),
    });

    const res = await handleMCPRequest(
      makeRequest({
        id: 'diag-1',
        method: 'tools/call',
        params: {
          name: 'ptah_get_diagnostics',
          arguments: { severity: 'error', files: [requested] },
        },
      }),
      deps,
    );

    expect(getErrors).toHaveBeenCalledWith([requested]);
    const text = (res.result as { content: Array<{ text: string }> }).content[0]
      .text;
    for (let i = 0; i < 3; i++) {
      expect(text).toContain(`requested-${i} broken`);
    }
    expect(text).toContain('**Errors:** 123');
    expect(text).toContain(
      'Shown 50 of 123 (3 in requested files, 73 in sibling files omitted)',
    );
    expect(text.indexOf('requested-0 broken')).toBeLessThan(
      text.indexOf('sibling-0 broken'),
    );
    expect(text.length).toBeLessThanOrEqual(8000);
  });

  it('invokes onToolResult callback with request id and result text on success', async () => {
    const onToolResult = jest.fn();
    const findFiles = jest.fn().mockResolvedValue(['x.ts']);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        search: { findFiles } as unknown as PtahAPI['search'],
      }),
      onToolResult,
    });

    await handleMCPRequest(
      makeRequest({
        id: 'cb-7',
        method: 'tools/call',
        params: { name: 'ptah_search_files', arguments: { pattern: '*.ts' } },
      }),
      deps,
    );

    expect(onToolResult).toHaveBeenCalledTimes(1);
    const [id, text, isError] = onToolResult.mock.calls[0];
    expect(id).toBe('cb-7');
    expect(typeof text).toBe('string');
    expect(isError).toBe(false);
  });

  it('returns isError envelope when an individual tool handler throws', async () => {
    const findFiles = jest.fn().mockRejectedValue(new Error('boom'));
    const onToolResult = jest.fn();
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        search: { findFiles } as unknown as PtahAPI['search'],
      }),
      onToolResult,
    });

    const res = await handleMCPRequest(
      makeRequest({
        id: 'err-1',
        method: 'tools/call',
        params: { name: 'ptah_search_files', arguments: { pattern: '**/*' } },
      }),
      deps,
    );

    expect(res.error).toBeUndefined();
    const result = res.result as {
      content: Array<{ text: string }>;
      isError: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('boom');
    expect(onToolResult).toHaveBeenCalledWith('err-1', 'boom', true);
  });

  it('rejects ptah_agent_spawn with malformed task (missing) via isError payload', async () => {
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: {
          spawn: jest.fn(),
        } as unknown as PtahAPI['agent'],
      }),
    });

    const res = await handleMCPRequest(
      makeRequest({
        id: 7,
        method: 'tools/call',
        params: { name: 'ptah_agent_spawn', arguments: { cli: 'codex' } },
      }),
      deps,
    );

    const result = res.result as {
      content: Array<{ text: string }>;
      isError: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(
      /invalid ptah_agent_spawn arguments — task: .*Required: "task"/,
    );
  });

  it('rejects ptah_git_worktree_add when branch is empty', async () => {
    const worktreeAdd = jest.fn();
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        git: { worktreeAdd } as unknown as PtahAPI['git'],
      }),
    });

    const res = await handleMCPRequest(
      makeRequest({
        id: 'wt-1',
        method: 'tools/call',
        params: { name: 'ptah_git_worktree_add', arguments: { branch: '   ' } },
      }),
      deps,
    );

    const result = res.result as {
      content: Array<{ text: string }>;
      isError: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/"branch" is required/);
    expect(worktreeAdd).not.toHaveBeenCalled();
  });
});

describe('protocol-handlers › ptah_memory_search scope', () => {
  const hit = {
    memoryId: 'mem-1',
    subject: 'subject',
    content: 'content',
    chunkText: 'content',
    score: 0.9,
    tier: 'core',
  };

  async function searchMemory(
    workspaceRoot: string,
    args: Record<string, unknown>,
  ) {
    const readerSearch = jest
      .fn()
      .mockResolvedValue({ hits: [hit], bm25Only: false });
    const memory = buildMemoryNamespace({
      getMemorySearch: () => ({ search: readerSearch }),
      getMemoryStore: () => undefined,
      getMemoryWriter: () => undefined,
      getWorkspaceRoot: () => workspaceRoot,
    });
    const namespaceSearch = jest.spyOn(memory, 'search');
    const res = await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        params: {
          name: 'ptah_memory_search',
          arguments: { query: 'login', ...args },
        },
      }),
      buildDeps({ ptahAPI: buildPtahAPIStub({ memory }) }),
    );
    const { content } = res.result as { content: Array<{ text: string }> };
    return {
      namespaceSearch,
      readerSearch,
      body: JSON.parse(content[0].text) as Record<string, unknown>,
    };
  }

  it('searches the workspace of the caller by default', async () => {
    const { namespaceSearch, readerSearch, body } = await searchMemory(
      '/work/app',
      { maxResults: 5 },
    );

    expect(namespaceSearch).toHaveBeenCalledWith('login', {
      workspace: true,
      maxResults: 5,
    });
    expect(readerSearch).toHaveBeenCalledWith('login', 5, {
      kind: 'workspace',
      root: '/work/app',
    });
    expect(body).toMatchObject({ hits: [hit], scope: 'workspace' });
  });

  it.each(['/work/app', ''])(
    'searches all workspaces with global: true (open workspace: "%s")',
    async (root) => {
      const { namespaceSearch, readerSearch, body } = await searchMemory(root, {
        global: true,
        maxResults: 5,
      });

      expect(namespaceSearch).toHaveBeenCalledWith('login', {
        global: true,
        maxResults: 5,
      });
      expect(readerSearch).toHaveBeenCalledWith('login', 5, {
        kind: 'all-workspaces',
      });
      expect(body).toMatchObject({ hits: [hit], scope: 'global' });
    },
  );

  it('returns no hits and names global: true when no workspace is open', async () => {
    const { readerSearch, body } = await searchMemory('', {});

    expect(readerSearch).not.toHaveBeenCalled();
    expect(body).toMatchObject({ hits: [], reason: 'no_workspace' });
    expect(body['message']).toContain('global: true');
  });
});

// ---------------------------------------------------------------------------
// tools/call — ptah_web_search argument validation (F6 regression)
//
// The `providers` override is the re-assessment path. An invalid value must be
// an MCP tool ERROR, never a silent fallback to a different provider set: a
// discarded override is invisible to the agent, so the retry would run the very
// provider that had just failed.
// ---------------------------------------------------------------------------

describe('protocol-handlers › ptah_web_search argument validation', () => {
  function buildWebSearchDeps(): {
    deps: ProtocolHandlerDependencies;
    search: jest.Mock;
  } {
    const search = jest.fn().mockResolvedValue({
      query: 'q',
      summary: 's',
      providers: ['serper'],
      status: 'ok',
      durationMs: 10,
      results: [],
      resultCount: 0,
      outcomes: [
        { provider: 'serper', status: 'ok', durationMs: 10, resultCount: 0 },
      ],
    });
    return {
      search,
      deps: buildDeps({
        ptahAPI: buildPtahAPIStub({
          webSearch: { search } as unknown as PtahAPI['webSearch'],
        }),
      }),
    };
  }

  function callWebSearch(
    deps: ProtocolHandlerDependencies,
    args: unknown,
  ): Promise<MCPResponse> {
    return handleMCPRequest(
      makeRequest({
        id: 'ws-1',
        method: 'tools/call',
        params: { name: 'ptah_web_search', arguments: args },
      }),
      deps,
    );
  }

  function asToolResult(res: MCPResponse): {
    content: Array<{ text: string }>;
    isError?: boolean;
  } {
    return res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
  }

  it('forwards a valid providers override to webSearch.search', async () => {
    const { deps, search } = buildWebSearchDeps();

    const res = await callWebSearch(deps, {
      query: 'nx docs',
      providers: ['serper', 'exa'],
      maxResults: 3,
    });

    expect(asToolResult(res).isError).toBeUndefined();
    expect(search).toHaveBeenCalledWith('nx docs', {
      maxResults: 3,
      timeout: undefined,
      providers: ['serper', 'exa'],
    });
  });

  it('rejects a string providers value instead of silently running tavily', async () => {
    const { deps, search } = buildWebSearchDeps();

    const res = await callWebSearch(deps, { query: 'q', providers: 'serper' });

    const result = asToolResult(res);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/invalid ptah_web_search arguments/);
    expect(result.content[0].text).toMatch(/providers/);
    expect(search).not.toHaveBeenCalled();
  });

  it('rejects an unknown provider name', async () => {
    const { deps, search } = buildWebSearchDeps();

    const res = await callWebSearch(deps, { query: 'q', providers: ['bing'] });

    expect(asToolResult(res).isError).toBe(true);
    expect(search).not.toHaveBeenCalled();
  });

  it('names every supported provider, keenable included, in the hint', async () => {
    const { deps } = buildWebSearchDeps();

    const res = await callWebSearch(deps, { query: 'q', providers: ['bing'] });

    // The full hint, not just the name: the zod issue text lists the ids too.
    expect(asToolResult(res).content[0].text).toContain(
      '"providers" must be an array of ["tavily","serper","exa","keenable"].',
    );
  });

  it('rejects an empty providers array', async () => {
    const { deps, search } = buildWebSearchDeps();

    const res = await callWebSearch(deps, { query: 'q', providers: [] });

    expect(asToolResult(res).isError).toBe(true);
    expect(search).not.toHaveBeenCalled();
  });

  it('reports the singular "provider" key rather than dropping it', async () => {
    const { deps, search } = buildWebSearchDeps();

    const res = await callWebSearch(deps, { query: 'q', provider: 'serper' });

    const result = asToolResult(res);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/provider/);
    expect(search).not.toHaveBeenCalled();
  });

  it('rejects a missing query', async () => {
    const { deps, search } = buildWebSearchDeps();

    const res = await callWebSearch(deps, { providers: ['serper'] });

    expect(asToolResult(res).isError).toBe(true);
    expect(search).not.toHaveBeenCalled();
  });

  it('reports an absent web search service as a tool error', async () => {
    const deps = buildDeps();

    const res = await callWebSearch(deps, { query: 'q' });

    const result = asToolResult(res);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/Web search service not available/);
  });
});

// ---------------------------------------------------------------------------
// tools/call — approval_prompt (Electron auto-allow branch)
// ---------------------------------------------------------------------------

describe('protocol-handlers › approval_prompt auto-allow', () => {
  it('resolves an in-app approval through the dispatcher', async () => {
    let answer:
      ((response: { id: string; decision: 'allow' }) => void) | undefined;
    const permissionPromptService = {
      createRequest: jest.fn(() => ({ id: 'mcp-request', timestamp: 42 })),
      setPendingResolver: jest.fn((_id: string, resolve: typeof answer) => {
        answer = resolve;
      }),
    };
    const webviewManager = {
      sendMessage: jest.fn().mockResolvedValue(undefined),
    };
    const pending = handleMCPRequest(
      makeRequest({
        id: 'approval-with-view',
        method: 'tools/call',
        _callerSessionId: '22222222-2222-4222-8222-222222222222',
        _callerBinding: {
          kind: 'session',
          sessionId: '22222222-2222-4222-8222-222222222222',
          capability: 'privileged',
        },
        params: {
          name: 'approval_prompt',
          arguments: { tool_name: 'Bash', input: { cmd: 'ls' } },
        },
      }),
      buildDeps({
        permissionPromptService: Object.assign(
          Object.create(null) as NonNullable<
            ProtocolHandlerDependencies['permissionPromptService']
          >,
          permissionPromptService,
        ),
        webviewManager: Object.assign(
          Object.create(null) as NonNullable<
            ProtocolHandlerDependencies['webviewManager']
          >,
          webviewManager,
        ),
      }),
    );
    for (let attempt = 0; attempt < 10 && !answer; attempt++)
      await Promise.resolve();
    expect(answer).toBeDefined();
    answer?.({ id: 'mcp-request', decision: 'allow' });
    await pending;
    expect(permissionPromptService.setPendingResolver).toHaveBeenCalledWith(
      'mcp-request',
      expect.any(Function),
      expect.objectContaining({ id: 'mcp-request' }),
    );
  });

  it('answers an unknown tool as unknown when no grant is active', async () => {
    const res = await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        params: { name: 'ptah_tool_without_class', arguments: {} },
      }),
      buildDeps(),
    );
    expect(JSON.stringify(res)).toContain('Unknown tool');
  });

  describe('while a desktop grant is active', () => {
    let release: () => void;
    beforeEach(() => {
      release = desktopApprovalGuard.bindGrantActivity(() => true);
    });
    afterEach(() => release());

    it('does not auto-allow approval_prompt without a webviewManager', async () => {
      const res = await handleMCPRequest(
        makeRequest({
          method: 'tools/call',
          params: {
            name: 'approval_prompt',
            arguments: { tool_name: 'Bash', input: { cmd: 'ls' } },
          },
        }),
        buildDeps({ webviewManager: undefined }),
      );
      const text = JSON.stringify(res);
      expect(text).toContain('deny');
      expect(text).not.toContain('allow');
    });

    it.each([
      'ptah_harness_install_mcp_server',
      'ptah_harness_create_skill',
      'ptah_harness_propose_config',
      'ptah_agent_spawn',
      'ptah_agent_message',
      'ptah_session_start',
      'ptah_session_send',
      'ptah_session_handoff',
      'ptah_git_worktree_add',
    ])('refuses %s before its handler runs', async (name) => {
      const res = await handleMCPRequest(
        makeRequest({ method: 'tools/call', params: { name, arguments: {} } }),
        buildDeps(),
      );
      expect(JSON.stringify(res)).toContain('An agent controls the desktop');
      expect(res.result).toMatchObject({ isError: true });
    });

    it.each([
      'ptah_task_close_out',
      'ptah_task_cleanup_completed',
      'ptah_code_reindex',
      'ptah_git_worktree_remove',
    ])('refuses %s before its handler runs', async (name) => {
      const res = await handleMCPRequest(
        makeRequest({ method: 'tools/call', params: { name, arguments: {} } }),
        buildDeps(),
      );
      expect(JSON.stringify(res)).toContain('An agent controls the desktop');
      expect(res.result).toMatchObject({ isError: true });
    });

    it.each(['ptah_tool_without_class', 'server__relayed_tool'])(
      'refuses the tool %s, which has no class, with the refusal text',
      async (name) => {
        const res = await handleMCPRequest(
          makeRequest({
            method: 'tools/call',
            params: { name, arguments: {} },
          }),
          buildDeps(),
        );
        expect(JSON.stringify(res)).toContain('An agent controls the desktop');
        expect(JSON.stringify(res)).not.toContain('Unknown tool');
        expect(res.result).toMatchObject({ isError: true });
      },
    );

    it('lets a desktop tool of the grant holder past the grant check', async () => {
      const res = await handleMCPRequest(
        makeRequest({
          method: 'tools/call',
          _callerSessionId: '22222222-2222-4222-8222-222222222222',
          _callerBinding: {
            kind: 'session',
            sessionId: '22222222-2222-4222-8222-222222222222',
            capability: 'privileged',
            desktopControl: true,
          },
          params: { name: 'ptah_desktop_capabilities', arguments: {} },
        }),
        buildDeps(),
      );
      const text = JSON.stringify(res);
      expect(text).not.toContain('An agent controls the desktop');
      expect(text).toContain('Desktop control is off');
    });

    /** A caller that passes the cron caller policy, so the guard decides. */
    const cronCall = (name: string, args: Record<string, unknown>) =>
      handleMCPRequest(
        makeRequest({
          method: 'tools/call',
          _callerSessionId: '22222222-2222-4222-8222-222222222222',
          _callerBinding: {
            kind: 'session',
            sessionId: '22222222-2222-4222-8222-222222222222',
            capability: 'privileged',
            cronWriteApproval: true,
          },
          params: { name, arguments: args },
        }),
        buildDeps(),
      );

    it.each(['ptah_cron_create', 'ptah_cron_update', 'ptah_cron_run_now'])(
      'refuses %s from an approving caller before its handler runs',
      async (name) => {
        const res = await cronCall(name, { id: 'job-1' });
        expect(JSON.stringify(res)).toContain('An agent controls the desktop');
        expect(res.result).toMatchObject({ isError: true });
      },
    );

    it('refuses ptah_cron_toggle only when it turns a job on', async () => {
      const call = (enabled: boolean) =>
        cronCall('ptah_cron_toggle', { id: 'job-1', enabled });
      expect(JSON.stringify(await call(true))).toContain(
        'An agent controls the desktop',
      );
      expect(JSON.stringify(await call(false))).not.toContain(
        'An agent controls the desktop',
      );
    });

    it('refuses a ptah_agent_message_control retry and passes a cancel', async () => {
      const call = (action: string) =>
        cronCall('ptah_agent_message_control', {
          agentId: '11111111-2222-4333-8444-555555555555',
          messageId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
          action,
        });
      const retry = await call('retry');
      expect(JSON.stringify(retry)).toContain('An agent controls the desktop');
      expect(retry.result).toMatchObject({ isError: true });
      expect(JSON.stringify(await call('cancel'))).not.toContain(
        'An agent controls the desktop',
      );
    });
  });

  it('auto-allows approval_prompt when webviewManager is absent (Electron mode)', async () => {
    const deps = buildDeps({
      webviewManager: undefined,
      permissionPromptService:
        {} as ProtocolHandlerDependencies['permissionPromptService'],
    });

    const res = await handleMCPRequest(
      makeRequest({
        id: 'approve-1',
        method: 'tools/call',
        params: {
          name: 'approval_prompt',
          arguments: { tool_name: 'Bash', input: { cmd: 'ls' } },
        },
      }),
      deps,
    );

    expect(res.error).toBeUndefined();
    const result = res.result as {
      content: Array<{ type: string; text: string }>;
    };
    const parsed = JSON.parse(result.content[0].text) as {
      behavior: string;
      updatedInput: Record<string, unknown>;
    };
    expect(parsed.behavior).toBe('allow');
    expect(parsed.updatedInput).toEqual({ cmd: 'ls' });
  });

  it.each([
    ['ptah_desktop_type_text', { text: 'SECRET42' }],
    ['ptah_desktop_press_keys', { keys: ['Control', 'a', 'Enter'] }],
  ] as const)(
    'N4: dispatcher + PermissionPromptService log only validated metadata for %s on accept and reject paths',
    async (toolName, toolInput) => {
      const mockLogger = createMockLogger();
      const logger = asLogger(mockLogger);
      const service = new PermissionPromptService(
        logger,
        createMockStateStorage(),
      );
      const sent: Array<{ type: string; payload: unknown }> = [];
      const webviewManager = Object.assign(
        Object.create(null) as NonNullable<
          ProtocolHandlerDependencies['webviewManager']
        >,
        {
          sendMessage: jest.fn(
            async (_view: string, type: string, payload: unknown) => {
              sent.push({ type, payload });
              return true;
            },
          ),
        },
      );
      const deps = buildDeps({
        logger,
        permissionPromptService: service,
        webviewManager,
      });

      // Reject path: unverified owner
      await handleMCPRequest(
        makeRequest({
          id: 'disp-reject-unowned',
          method: 'tools/call',
          params: {
            name: 'approval_prompt',
            arguments: {
              tool_name: toolName,
              input: toolInput,
              tool_use_id: 'tu-n4-1',
            },
          },
        }),
        deps,
      );

      // Accept path: verified session + user allow
      const sessionId = '22222222-2222-4222-8222-222222222222';
      const acceptPending = handleMCPRequest(
        makeRequest({
          id: 'disp-accept',
          method: 'tools/call',
          _callerSessionId: sessionId,
          _callerBinding: {
            kind: 'session',
            sessionId,
            capability: 'privileged',
          },
          params: {
            name: 'approval_prompt',
            arguments: {
              tool_name: toolName,
              input: toolInput,
              tool_use_id: 'tu-n4-2',
            },
          },
        }),
        deps,
      );
      for (let i = 0; i < 10 && sent.length === 0; i++) await Promise.resolve();
      const card = sent[0]?.payload as { id: string };
      expect(card?.id).toBeTruthy();
      service.resolveRequest({ id: card.id, decision: 'allow' });
      await acceptPending;

      const logDump = JSON.stringify([
        mockLogger.debug.mock.calls,
        mockLogger.info.mock.calls,
        mockLogger.warn.mock.calls,
        mockLogger.error.mock.calls,
      ]);
      expect(logDump).not.toContain('SECRET42');
      expect(logDump).not.toContain('Control');
      expect(mockLogger.debug).toHaveBeenCalledWith(
        'Handling approval_prompt',
        { toolName, requestId: 'disp-reject-unowned' },
      );
      expect(mockLogger.debug).toHaveBeenCalledWith(
        'Handling approval_prompt',
        { toolName, requestId: 'disp-accept' },
      );
    },
  );
});

// ---------------------------------------------------------------------------
// Malformed / unknown method and tool rejection
// ---------------------------------------------------------------------------

describe('protocol-handlers › malformed message rejection', () => {
  it('returns -32601 Method not found for unknown JSON-RPC method', async () => {
    const deps = buildDeps();
    const res = await handleMCPRequest(
      makeRequest({ id: 3, method: 'tools/does-not-exist' }),
      deps,
    );

    expect(res.result).toBeUndefined();
    expect(res.error?.code).toBe(-32601);
    expect(res.error?.message).toMatch(
      /Method not found: tools\/does-not-exist/,
    );
    expect(res.id).toBe(3);
  });

  it('returns -32602 Unknown tool for unrecognized tools/call name', async () => {
    const deps = buildDeps();
    const res = await handleMCPRequest(
      makeRequest({
        id: 4,
        method: 'tools/call',
        params: { name: 'totally_unknown_tool', arguments: {} },
      }),
      deps,
    );

    expect(res.result).toBeUndefined();
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toMatch(/Unknown tool: totally_unknown_tool/);
  });

  it('returns -32602 Invalid params when tools/call params is missing', async () => {
    // Per JSON-RPC 2.0: missing/invalid params must surface as -32602, not the
    // generic -32603 Internal error that an uncaught destructure TypeError
    // would otherwise produce.
    const deps = buildDeps();
    const res = await handleMCPRequest(
      makeRequest({ id: 5, method: 'tools/call' }),
      deps,
    );

    expect(res.result).toBeUndefined();
    expect(res.error?.code).toBe(-32602);
    expect(typeof res.error?.message).toBe('string');
    expect(res.error?.message).toMatch(/[Ii]nvalid params/);
  });

  it('returns -32602 Invalid params when tools/call params lacks a "name" string', async () => {
    const deps = buildDeps();
    const res = await handleMCPRequest(
      makeRequest({
        id: 6,
        method: 'tools/call',
        // arguments present but no name — still invalid per JSON-RPC 2.0.
        params: { arguments: {} } as unknown as MCPRequest['params'],
      }),
      deps,
    );

    expect(res.result).toBeUndefined();
    expect(res.error?.code).toBe(-32602);
    expect(res.error?.message).toMatch(/[Ii]nvalid params/);
  });
});

// ---------------------------------------------------------------------------
// tools/call — request-scoped caller identity (TASK_2026_364, Batch A)
// ---------------------------------------------------------------------------

describe('protocol-handlers › tools/call caller identity context', () => {
  it('runs the tool inside a context carrying BOTH identity fields', async () => {
    let seenSession: string | undefined;
    let seenWorkspace: string | undefined;
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        tasks: {
          check: jest.fn(async () => {
            seenSession = getCallerSessionId();
            seenWorkspace = getCallerWorkspaceRoot();
            return { ok: true };
          }),
        },
      }),
    });

    const res = await handleMCPRequest(
      makeRequest({
        id: 'ctx-1',
        method: 'tools/call',
        params: { name: 'ptah_task_check', arguments: {} },
        _callerSessionId: 'sess-A',
        _callerWorkspaceRoot: 'D:\\projects\\ptah-extension',
      }),
      deps,
    );

    expect(res.error).toBeUndefined();
    expect(seenSession).toBe('sess-A');
    expect(seenWorkspace).toBe('D:\\projects\\ptah-extension');
  });

  it('leaves both identity fields undefined for an anonymous call', async () => {
    let seenSession: string | undefined;
    let seenWorkspace: string | undefined;
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        tasks: {
          check: jest.fn(async () => {
            seenSession = getCallerSessionId();
            seenWorkspace = getCallerWorkspaceRoot();
            return { ok: true };
          }),
        },
      }),
    });

    await handleMCPRequest(
      makeRequest({
        id: 'ctx-2',
        method: 'tools/call',
        params: { name: 'ptah_task_check', arguments: {} },
      }),
      deps,
    );

    expect(seenSession).toBeUndefined();
    expect(seenWorkspace).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// tools/call — ptah_agent_message and ptah_agent_report (TASK_2026_402)
//
// Both schemas are `.strict()` for the same reason `WebSearchArgsSchema` is: a
// dropped argument is invisible to the calling agent, an error is not. And
// `ptah_agent_report` takes no `agentId` — accepting one would let any agent
// report as any other agent.
// ---------------------------------------------------------------------------

function agentToolResult(res: MCPResponse): {
  text: string;
  isError?: boolean;
} {
  const result = res.result as {
    content: Array<{ text: string }>;
    isError?: boolean;
  };
  return { text: result.content[0].text, isError: result.isError };
}

describe('protocol-handlers › ptah_agent_message', () => {
  it('is advertised on tools/list', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'am-list', method: 'tools/list' }),
        buildDeps(),
      ),
    );
    expect(names).toContain('ptah_agent_message');
    expect(names).toContain('ptah_agent_message_status');
    expect(names).toContain('ptah_agent_report');
    expect(names).not.toContain('ptah_agent_steer');
  });

  it('delegates to agent.message and renders the reported mode', async () => {
    const message = jest
      .fn()
      .mockResolvedValue({ mode: 'interrupt-resume', detail: 'turn aborted' });
    const res = await handleMCPRequest(
      makeRequest({
        id: 'am-1',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_message',
          arguments: { agentId: 'a-1', message: 'use the other branch' },
        },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { message } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(message).toHaveBeenCalledWith(
      'a-1',
      'use the other branch',
      undefined,
      undefined,
      undefined,
    );
    const { text, isError } = agentToolResult(res);
    expect(isError).toBeUndefined();
    expect(text).toMatch(/Mode:\*\* interrupt-resume/);
    expect(text).toMatch(/DISCARDED/);
  });

  it('passes explicit steer and reads a queued receipt status', async () => {
    const message = jest.fn().mockResolvedValue({ mode: 'steer' });
    const messageStatus = jest.fn().mockResolvedValue({ status: 'delivered' });
    const agent = { message, messageStatus };
    await handleMCPRequest(
      makeRequest({
        id: 'am-steer',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_message',
          arguments: { agentId: 'a-1', message: 'go', delivery: 'steer' },
        },
      }),
      buildDeps({ ptahAPI: buildPtahAPIStub({ agent }) }),
    );
    expect(message).toHaveBeenCalledWith(
      'a-1',
      'go',
      'steer',
      undefined,
      undefined,
    );
    const id = '11111111-1111-4111-8111-111111111111';
    const res = await handleMCPRequest(
      makeRequest({
        id: 'am-status',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_message_status',
          arguments: { agentId: 'a-1', messageId: id },
        },
      }),
      buildDeps({ ptahAPI: buildPtahAPIStub({ agent }) }),
    );
    expect(messageStatus).toHaveBeenCalledWith('a-1', id);
    expect(agentToolResult(res).text).toContain('delivered');
  });

  it('ERRORS on the retired `instruction` key rather than dropping it', async () => {
    const message = jest.fn();
    const res = await handleMCPRequest(
      makeRequest({
        id: 'am-2',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_message',
          arguments: { agentId: 'a-1', instruction: 'go' },
        },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { message } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(message).not.toHaveBeenCalled();
    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toMatch(/invalid ptah_agent_message arguments/);
    expect(text).toMatch(/instruction/);
  });

  // TASK_2026_AGENT_MESSAGING P1-E.
  const callTool = (
    name: string,
    args: Record<string, unknown>,
    agent: object,
  ) =>
    handleMCPRequest(
      makeRequest({
        id: `am-${name}`,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({ agent: agent as PtahAPI['agent'] }),
      }),
    );
  const MESSAGE_ID = '11111111-1111-4111-8111-111111111111';

  it('passes the idempotency key and rejects a malformed one', async () => {
    const message = jest
      .fn()
      .mockResolvedValue({ mode: 'queue-next-turn', deduplicated: true });
    await callTool(
      'ptah_agent_message',
      { agentId: 'a-1', message: 'go', idempotencyKey: 'run-7:step.2' },
      { message },
    );
    expect(message).toHaveBeenCalledWith(
      'a-1',
      'go',
      undefined,
      undefined,
      'run-7:step.2',
    );
    const bad = await callTool(
      'ptah_agent_message',
      { agentId: 'a-1', message: 'go', idempotencyKey: 'no spaces' },
      { message },
    );
    expect(agentToolResult(bad).isError).toBe(true);
    expect(message).toHaveBeenCalledTimes(1);
  });

  it('rejects a sender argument: the sender comes from the transport', async () => {
    const message = jest.fn();
    const res = await callTool(
      'ptah_agent_message',
      { agentId: 'a-1', message: 'go', sender: { kind: 'user' } },
      { message },
    );
    expect(message).not.toHaveBeenCalled();
    expect(agentToolResult(res).isError).toBe(true);
    expect(agentToolResult(res).text).toMatch(/sender/);
  });

  it.each(['sender', 'from'])(
    'rejects a spoofed `%s` key from a lane caller (strict schema)',
    async (key) => {
      const message = jest.fn();
      const res = await callTool(
        'ptah_agent_message',
        {
          agentId: 'a-1',
          message: 'go',
          [key]: '66666666-7777-4888-8999-aaaaaaaaaaaa',
        },
        { message },
      );
      expect(message).not.toHaveBeenCalled();
      expect(agentToolResult(res).isError).toBe(true);
      expect(agentToolResult(res).text).toMatch(new RegExp(key));
    },
  );

  it('answers not_found when a scoped lane viewer may not see the message', async () => {
    const messageStatus = jest
      .fn()
      .mockRejectedValue(
        new AgentMessageError('not_found', 'Message receipt not found.'),
      );
    const res = await callTool(
      'ptah_agent_message_status',
      { agentId: 'a-1', messageId: MESSAGE_ID },
      { messageStatus },
    );
    expect(agentToolResult(res).isError).toBe(true);
    expect(agentToolResult(res).text).toMatch(
      /not_found: Message receipt not found\./,
    );
  });

  it('accepts 102,400 characters and rejects 102,401 (AGENT_MESSAGE_MAX_CHARS)', async () => {
    const message = jest.fn().mockResolvedValue({ mode: 'queue-next-turn' });
    const atLimit = await callTool(
      'ptah_agent_message',
      { agentId: 'a-1', message: 'x'.repeat(102_400) },
      { message },
    );
    expect(agentToolResult(atLimit).isError).toBeUndefined();
    const over = await callTool(
      'ptah_agent_message',
      { agentId: 'a-1', message: 'x'.repeat(102_401) },
      { message },
    );
    expect(agentToolResult(over).isError).toBe(true);
    expect(message).toHaveBeenCalledTimes(1);
  });

  it('shows requestedAgentId, the owning agentId and the new receipt fields in the status', async () => {
    const messageStatus = jest.fn().mockResolvedValue({
      id: MESSAGE_ID,
      agentId: 'a-1',
      actualAgentId: 'b-2',
      state: 'outcome-unknown',
      mode: 'steer',
      delivery: 'now',
      sender: 'parent',
      senderSessionId: 's-1',
      createdAt: 1,
      updatedAt: 2,
      attemptCount: 2,
      lastError: 'timeout',
      nextRetryAt: 9,
    });
    const res = await callTool(
      'ptah_agent_message_status',
      { agentId: 'a-1', messageId: MESSAGE_ID },
      { messageStatus },
    );
    expect(JSON.parse(agentToolResult(res).text)).toMatchObject({
      messageId: MESSAGE_ID,
      requestedAgentId: 'a-1',
      agentId: 'b-2',
      actualAgentId: 'b-2',
      state: 'outcome-unknown',
      ackState: 'unavailable',
      attemptCount: 2,
      lastError: 'timeout',
      nextRetryAt: 9,
      sender: 'parent',
      senderSessionId: 's-1',
    });
  });

  it('retries and cancels through ptah_agent_message_control', async () => {
    const control = jest
      .fn()
      .mockResolvedValueOnce({ mode: 'queue-next-turn', messageId: MESSAGE_ID })
      .mockResolvedValueOnce({ id: MESSAGE_ID, state: 'cancelled' });
    const retried = await callTool(
      'ptah_agent_message_control',
      {
        agentId: 'a-1',
        messageId: MESSAGE_ID,
        action: 'retry',
        confirmDuplicateRisk: true,
      },
      { control },
    );
    const cancelled = await callTool(
      'ptah_agent_message_control',
      { agentId: 'a-1', messageId: MESSAGE_ID, action: 'cancel' },
      { control },
    );
    expect(control).toHaveBeenNthCalledWith(
      1,
      'a-1',
      MESSAGE_ID,
      'retry',
      true,
    );
    expect(control).toHaveBeenNthCalledWith(
      2,
      'a-1',
      MESSAGE_ID,
      'cancel',
      undefined,
    );
    expect(JSON.parse(agentToolResult(retried).text)).toMatchObject({
      action: 'retry',
      mode: 'queue-next-turn',
    });
    expect(JSON.parse(agentToolResult(cancelled).text)).toMatchObject({
      action: 'cancel',
      state: 'cancelled',
    });
  });

  it('answers an unverified control caller with a typed tool error', async () => {
    const control = jest
      .fn()
      .mockRejectedValue(
        new AgentMessageControlIdentityError('identity-unverified'),
      );
    const res = await callTool(
      'ptah_agent_message_control',
      { agentId: 'a-1', messageId: MESSAGE_ID, action: 'cancel' },
      { control },
    );
    expect(agentToolResult(res).isError).toBe(true);
    expect(agentToolResult(res).text).toMatch(
      /could not cancel message .* identity-unverified/,
    );
  });

  it('rejects an unknown control action and a non-uuid message id', async () => {
    const control = jest.fn();
    const results = await Promise.all([
      callTool(
        'ptah_agent_message_control',
        { agentId: 'a-1', messageId: MESSAGE_ID, action: 'ack' },
        { control },
      ),
      callTool(
        'ptah_agent_message_control',
        { agentId: 'a-1', messageId: 'm-1', action: 'cancel' },
        { control },
      ),
      callTool(
        'ptah_agent_message_control',
        {
          agentId: 'a-1',
          messageId: MESSAGE_ID,
          action: 'cancel',
          sender: 'user',
        },
        { control },
      ),
    ]);
    for (const res of results) expect(agentToolResult(res).isError).toBe(true);
    expect(control).not.toHaveBeenCalled();
  });

  it('acks through ptah_agent_message_ack and keeps the receipt out of the reply', async () => {
    const ack = jest.fn().mockResolvedValue({
      ok: true,
      messageId: MESSAGE_ID,
      ackState: 'acted',
      changed: true,
      receipt: { id: MESSAGE_ID, state: 'settled', senderSessionId: 's-1' },
    });
    const res = await callTool(
      'ptah_agent_message_ack',
      { messageId: MESSAGE_ID, state: 'acted', note: 'done' },
      { ack },
    );
    expect(ack).toHaveBeenCalledWith(MESSAGE_ID, 'acted', 'done');
    expect(JSON.parse(agentToolResult(res).text)).toEqual({
      ok: true,
      messageId: MESSAGE_ID,
      ackState: 'acted',
      changed: true,
      state: 'settled',
    });
  });

  it('rejects an agentId, an unknown state and a long note in ptah_agent_message_ack', async () => {
    const ack = jest.fn();
    const results = await Promise.all([
      callTool(
        'ptah_agent_message_ack',
        { agentId: 'a-1', messageId: MESSAGE_ID, state: 'read' },
        { ack },
      ),
      callTool(
        'ptah_agent_message_ack',
        { messageId: MESSAGE_ID, state: 'done' },
        { ack },
      ),
      callTool(
        'ptah_agent_message_ack',
        { messageId: MESSAGE_ID, state: 'read', note: 'x'.repeat(501) },
        { ack },
      ),
      callTool(
        'ptah_agent_message_ack',
        { messageId: 'm-1', state: 'read' },
        { ack },
      ),
    ]);
    for (const res of results) expect(agentToolResult(res).isError).toBe(true);
    expect(agentToolResult(results[0]).text).toMatch(/agentId/);
    expect(ack).not.toHaveBeenCalled();
  });

  it('returns a refusal from the ack as data', async () => {
    const ack = jest.fn().mockResolvedValue({
      ok: false,
      messageId: MESSAGE_ID,
      code: 'ack-forbidden',
    });
    const res = await callTool(
      'ptah_agent_message_ack',
      { messageId: MESSAGE_ID, state: 'read' },
      { ack },
    );
    expect(agentToolResult(res).isError).toBeUndefined();
    expect(JSON.parse(agentToolResult(res).text)).toEqual({
      ok: false,
      messageId: MESSAGE_ID,
      code: 'ack-forbidden',
    });
  });

  it('is advertised next to ptah_agent_message_status', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'am-list-control', method: 'tools/list' }),
        buildDeps(),
      ),
    );
    expect(names).toContain('ptah_agent_message_control');
  });
});

describe('protocol-handlers › ptah_agent_report', () => {
  it('takes its caller identity from the URL, never from the arguments', async () => {
    const report = jest
      .fn()
      .mockResolvedValue({ delivered: true, parentSessionId: 'sess-9' });
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-1',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_report',
          arguments: { message: 'blocked on credentials', summary: 'blocked' },
        },
        _callerAgentId: 'agent-from-url',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).toHaveBeenCalledWith({
      agentId: 'agent-from-url',
      message: 'blocked on credentials',
      summary: 'blocked',
    });
    expect(agentToolResult(res).text).toMatch(/Report Delivered/);
  });

  it('REJECTS a sender-supplied agentId', async () => {
    const report = jest.fn();
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-2',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_report',
          arguments: { agentId: 'someone-else', message: 'not mine' },
        },
        _callerAgentId: 'agent-from-url',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).not.toHaveBeenCalled();
    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toMatch(/There is no "agentId" argument/);
  });

  it('refuses with unattributed-caller when the URL named no agent', async () => {
    const report = jest.fn();
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-3',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_report',
          arguments: { message: 'blocked' },
        },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).not.toHaveBeenCalled();
    const { text } = agentToolResult(res);
    expect(text).toMatch(/Report NOT Delivered/);
    expect(text).toMatch(/unattributed-caller/);
  });

  it.each(['', '   '])(
    'refuses with unattributed-caller when the URL agent id is %j (empty/whitespace is absent)',
    async (agentId) => {
      const report = jest.fn();
      const res = await handleMCPRequest(
        makeRequest({
          id: 'ar-blank',
          method: 'tools/call',
          params: {
            name: 'ptah_agent_report',
            arguments: { message: 'blocked' },
          },
          _callerAgentId: agentId,
        }),
        buildDeps({
          ptahAPI: buildPtahAPIStub({
            agent: { report } as unknown as PtahAPI['agent'],
          }),
        }),
      );

      expect(report).not.toHaveBeenCalled();
      expect(agentToolResult(res).text).toMatch(/unattributed-caller/);
    },
  );

  // TASK_2026_584: a calling chat session with no agent id reports as a
  // CHILD session. The router (not this dispatcher) decides whether the
  // session is a linked child; an unlinked one comes back refused.
  it('reports as a child session when the URL names a session but no agent', async () => {
    const report = jest
      .fn()
      .mockResolvedValue({ delivered: true, parentSessionId: 'tab-parent' });
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-session',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_report',
          arguments: { message: 'blocked', summary: 'b' },
        },
        _callerSessionId: 'tab-abc',
        _callerWorkspaceRoot: 'D:\\ws-A',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).toHaveBeenCalledWith({
      childSessionId: 'tab-abc',
      message: 'blocked',
      summary: 'b',
    });
    expect(agentToolResult(res).text).toMatch(/Report Delivered/);
  });

  it('passes final through for a child session when provided', async () => {
    const report = jest.fn().mockResolvedValue({
      pending: true,
      delivered: false,
      reason: 'held-for-completion',
    });
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-session-final',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_report',
          arguments: { message: 'all done', summary: 'done', final: true },
        },
        _callerSessionId: 'tab-abc',
        _callerWorkspaceRoot: 'D:\\ws-A',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).toHaveBeenCalledWith({
      childSessionId: 'tab-abc',
      message: 'all done',
      summary: 'done',
      final: true,
    });
    expect(agentToolResult(res).text).toMatch(/Report Pending/);
  });

  it('renders the router refusal for a session that is not a linked child', async () => {
    const report = jest
      .fn()
      .mockResolvedValue({ delivered: false, reason: 'unattributed-caller' });
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-unlinked',
        method: 'tools/call',
        params: { name: 'ptah_agent_report', arguments: { message: 'x' } },
        _callerSessionId: 'tab-not-a-child',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ childSessionId: 'tab-not-a-child' }),
    );
    expect(agentToolResult(res).text).toMatch(/unattributed-caller/);
  });

  it('prefers the agent id when the URL names both an agent and a session', async () => {
    const report = jest.fn().mockResolvedValue({ delivered: true });
    await handleMCPRequest(
      makeRequest({
        id: 'ar-both',
        method: 'tools/call',
        params: { name: 'ptah_agent_report', arguments: { message: 'x' } },
        _callerAgentId: 'agent-1',
        _callerSessionId: 'tab-abc',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).toHaveBeenCalledWith({
      agentId: 'agent-1',
      message: 'x',
      summary: undefined,
    });
  });

  it('never accepts childSessionId from the arguments', async () => {
    const report = jest.fn();
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-args-id',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_report',
          arguments: { childSessionId: 'spoofed', message: 'x' },
        },
        _callerSessionId: 'tab-abc',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).not.toHaveBeenCalled();
    expect(agentToolResult(res).isError).toBe(true);
  });

  it('renders a queued child report with its receipt', async () => {
    const report = jest
      .fn()
      .mockResolvedValue({ delivered: false, queued: true, receiptId: 'r-9' });
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-queued',
        method: 'tools/call',
        params: { name: 'ptah_agent_report', arguments: { message: 'x' } },
        _callerSessionId: 'tab-abc',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    const { text } = agentToolResult(res);
    expect(text).toMatch(/Report Queued/);
    expect(text).toMatch(/Receipt:\*\* r-9/);
  });

  it('treats a whitespace session id as absent (unattributed-caller, no call)', async () => {
    const report = jest.fn();
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-ws',
        method: 'tools/call',
        params: { name: 'ptah_agent_report', arguments: { message: 'x' } },
        _callerSessionId: '   ',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(report).not.toHaveBeenCalled();
    expect(agentToolResult(res).text).toMatch(/unattributed-caller/);
  });

  it('renders a router refusal as a refusal, not a success', async () => {
    const report = jest
      .fn()
      .mockResolvedValue({ delivered: false, reason: 'rate-limited' });
    const res = await handleMCPRequest(
      makeRequest({
        id: 'ar-4',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_report',
          arguments: { message: 'again' },
        },
        _callerAgentId: 'a-1',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    const { text } = agentToolResult(res);
    expect(text).toMatch(/Report NOT Delivered/);
    expect(text).toMatch(/Reason:\*\* rate-limited/);
  });
});

const ROLE_ERROR_CODES: readonly AgentRoleErrorCode[] = [
  'invalid_role_name',
  'no_roles',
  'unknown_role',
  'empty_role',
  'role_too_large',
  'role_read_failed',
  'no_workspace',
];

function spawnRequest(args: unknown): MCPRequest {
  return makeRequest({
    id: 'as-1',
    method: 'tools/call',
    params: { name: 'ptah_agent_spawn', arguments: args },
  });
}

function spawnDeps(spawn: jest.Mock): ProtocolHandlerDependencies {
  return buildDeps({
    ptahAPI: buildPtahAPIStub({
      agent: {
        spawn,
        status: jest.fn().mockResolvedValue({ status: 'running' }),
      } as unknown as PtahAPI['agent'],
    }),
  });
}

describe('protocol-handlers › ptah_agent_spawn shared schema', () => {
  const spawned = {
    agentId: 'a-9',
    cli: 'codex',
    status: 'running',
    startedAt: '2026-09-13T00:00:00Z',
  };

  it('passes the reranked HTTP request through admission to the process manager', async () => {
    const verifyUserPin = jest.fn().mockReturnValue('not-named');
    const markPrimaryDispatched = jest.fn();
    const rankForSpawn = jest.fn().mockResolvedValue({
      kind: 'chosen',
      executor: { cli: 'cursor' },
      alternative: null,
      facts: {
        routeId: 'http-route',
        phaseId: 'review',
        laneId: 'cursor',
        model: 'default',
        effort: 'medium',
        source: 'ranking',
        decisionModel: null,
        proposalConfidence: null,
      },
    });
    const route = {
      verifyUserPin,
      markPrimaryDispatched,
      rankForSpawn,
      decide: jest.fn(),
    };
    const beginSpawn = jest
      .fn()
      .mockReturnValue({ agentId: 'started', startedAt: spawned.startedAt });
    const executeSpawn = jest.fn().mockImplementation(async () => {
      expect(markPrimaryDispatched).toHaveBeenCalledWith(
        'http-route',
        'review',
        'lane-a',
        { cli: 'cursor' },
      );
      return { ...spawned, cli: 'cursor' };
    });
    const manager = Object.assign(
      Object.create(AgentProcessManager.prototype) as AgentProcessManager,
      {
        beginSpawn,
        executeSpawn,
      },
    );
    const agent = buildAgentNamespace({
      agentProcessManager: manager,
      cliDetectionService: Object.create(
        CliDetectionService.prototype,
      ) as CliDetectionService,
      getWorkspaceRoot: () => '/ws',
      logger: asLogger(createMockLogger()),
    });
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        route,
        agent: { ...agent, list: async () => [], limits: async () => [] },
      }),
    });
    const res = await handleMCPRequest(
      {
        ...spawnRequest({
          task: 'review HTTP routing',
          cli: 'claude',
          model: 'private-model',
          modelTier: 'opus',
          effort: 'high',
          accountSelection: { kind: 'ambient' },
        }),
        _callerAgentId: 'lane-a',
        _callerSessionId: 'parent-session',
        _callerBinding: {
          kind: 'agent',
          capability: 'privileged',
          agentId: 'lane-a',
        },
      },
      deps,
    );
    expect(agentToolResult(res).isError).toBeFalsy();
    expect(verifyUserPin).toHaveBeenCalledWith('lane-a', { cli: 'claude' });
    expect(beginSpawn).toHaveBeenCalledTimes(1);
    expect(executeSpawn).toHaveBeenCalledTimes(1);
    const admitted: SpawnAgentRequest = beginSpawn.mock.calls[0][0];
    const launched: SpawnAgentRequest = executeSpawn.mock.calls[0][1];
    for (const request of [admitted, launched]) {
      expect(request.cli).toBe('cursor');
      expect(request.model).not.toBe('private-model');
      expect(request.effort).not.toBe('high');
      expect(request.modelTier).toBeUndefined();
      expect(request.accountSelection).toBeUndefined();
    }
    expect(markPrimaryDispatched).toHaveBeenCalledTimes(1);
  });

  it('records a dispatcher spawn under the authenticated owner through the builder and recorder', async () => {
    const logger = Object.assign(Object.create(Logger.prototype) as Logger, {
      error: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
    });
    const outbox = new ExternalCompletionOutbox(logger);
    const recorder = new ExternalCompletionRecorder(logger, outbox);
    const authenticated = {
      transport: 'http' as const,
      principal: 'b'.repeat(32),
      exclusive: true,
    };
    const forged = { ...authenticated, principal: 'a'.repeat(32) };
    let sequence = 0;
    const manager = Object.assign(
      Object.create(AgentProcessManager.prototype) as AgentProcessManager,
      {
        spawn: jest.fn(async (request: SpawnAgentRequest) => {
          const agentId = `lane-${++sequence}`;
          recorder.recordFromSignal(
            {
              agentId,
              completedAt: '2026-11-17T00:00:00Z',
            } as AgentProcessInfo,
            request.externalOwner,
            {
              delivered: false,
              reason: 'no-parent-recorded',
              completion: {
                parentSignal: `<agent-lane-completed>${agentId}</agent-lane-completed>`,
                verdict: 'delivered',
                phaseKind: null,
                executorId: 'codex',
                deliverableCheck: [],
                toolProfileAdapter: null,
              },
            },
          );
          return {
            agentId,
            cli: 'codex' as const,
            status: 'running' as const,
            startedAt: '2026-11-17T00:00:00Z',
          };
        }),
      },
    );
    const detection = Object.create(
      CliDetectionService.prototype,
    ) as CliDetectionService;
    const namespace = buildAgentNamespace({
      agentProcessManager: manager,
      cliDetectionService: detection,
      getWorkspaceRoot: () => '/ws',
      logger,
    });
    const deps = spawnDeps(jest.fn(namespace.spawn));
    const rejected = await handleMCPRequest(
      {
        ...spawnRequest({
          task: 'forged lane',
          cli: 'codex',
          externalOwner: forged,
        }),
        _externalOwner: authenticated,
      },
      deps,
    );
    expect(JSON.stringify(rejected.result)).toContain('Unrecognized key');
    expect(outbox.pendingCount(authenticated)).toBe(0);
    const result = await handleMCPRequest(
      {
        ...spawnRequest({
          task: 'authenticated lane',
          cli: 'codex',
          pinReason: 'test authenticated owner',
        }),
        _externalOwner: authenticated,
      },
      deps,
    );
    expect(manager.spawn).toHaveBeenCalledTimes(1);
    expect(result.error).toBeUndefined();
    expect(outbox.pendingCount(authenticated)).toBe(1);
    expect(outbox.pendingCount(forged)).toBe(0);
    const codeUnjustified = `try { await ptah.agent.spawn({ task: 'unjustified code pin', cli: 'codex' }); return 'allowed'; } catch (e) { return 'refused:' + e.message; }`;
    const deniedCode = await handleMCPRequest(
      {
        ...makeRequest({
          id: 'code-unjustified-pin',
          method: 'tools/call',
          params: {
            name: 'execute_code',
            arguments: { code: codeUnjustified },
          },
        }),
        _externalOwner: authenticated,
      },
      deps,
    );
    expect(JSON.stringify(deniedCode.result)).toContain('refused:');
    expect(JSON.stringify(deniedCode.result)).toContain('pinReason');
    expect(manager.spawn).toHaveBeenCalledTimes(1);
    const code = `return await ptah.agent.spawn({ task: 'code path lane', cli: 'codex', pinReason: 'test authenticated owner', externalOwner: { transport: 'http', principal: '${forged.principal}', exclusive: true } })`;
    await handleMCPRequest(
      {
        ...makeRequest({
          id: 'code-owner',
          method: 'tools/call',
          params: { name: 'execute_code', arguments: { code } },
        }),
        _externalOwner: authenticated,
      },
      deps,
    );
    expect(manager.spawn).toHaveBeenCalledTimes(2);
    expect(outbox.pendingCount(authenticated)).toBe(2);
    expect(outbox.pendingCount(forged)).toBe(0);
  });

  it('replays simultaneous and later identical requests with one lane ID', async () => {
    const spawn = jest.fn().mockResolvedValue(spawned);
    const deps = spawnDeps(spawn);
    const args = {
      task: 'unique retry task',
      cli: 'codex',
      pinReason: 'test replay',
    };
    const [first, second] = await Promise.all([
      handleMCPRequest(spawnRequest(args), deps),
      handleMCPRequest(spawnRequest(args), deps),
    ]);
    const later = await handleMCPRequest(spawnRequest(args), deps);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(agentToolResult(first).text).toContain('a-9');
    expect(agentToolResult(second).text).toContain('a-9');
    expect(agentToolResult(later).text).toContain(
      'Replay of earlier spawn: a-9',
    );
    // The request has no parent session, so the replay keeps the warning.
    expect(agentToolResult(later).text).toContain('No parent session');
  });

  it('deduplicates within an HTTP owner while separating identical spawns across owners', async () => {
    const spawn = jest
      .fn()
      .mockResolvedValueOnce({ ...spawned, agentId: 'first-owner' })
      .mockResolvedValueOnce({ ...spawned, agentId: 'second-owner' });
    const deps = spawnDeps(spawn);
    const args = {
      task: 'owner-isolated retry task',
      cli: 'codex',
      pinReason: 'test owner isolation',
    };
    const first = {
      ...spawnRequest(args),
      _externalOwner: {
        transport: 'http' as const,
        principal: 'a'.repeat(32),
        exclusive: true,
      },
    };
    const second = {
      ...spawnRequest(args),
      _externalOwner: {
        transport: 'http' as const,
        principal: 'b'.repeat(32),
        exclusive: true,
      },
    };
    await handleMCPRequest(first, deps);
    await handleMCPRequest(second, deps);
    await handleMCPRequest(first, deps);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('replays a running lane but spawns again after that lane fails', async () => {
    const spawn = jest
      .fn()
      .mockResolvedValueOnce({ ...spawned, agentId: 'first' })
      .mockResolvedValueOnce({ ...spawned, agentId: 'second' });
    const status = jest
      .fn()
      .mockResolvedValueOnce({ status: 'running' })
      .mockResolvedValueOnce({ status: 'failed' });
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: { spawn, status } as unknown as PtahAPI['agent'],
      }),
    });
    const request = spawnRequest({ task: 'retry after failure' });
    await handleMCPRequest(request, deps);
    expect(
      agentToolResult(await handleMCPRequest(request, deps)).text,
    ).toContain('Replay of earlier spawn: first');
    expect(
      agentToolResult(await handleMCPRequest(request, deps)).text,
    ).toContain('second');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('bounds replay status lookup and replays when it times out', async () => {
    jest.useFakeTimers();
    try {
      const spawn = jest.fn().mockResolvedValue(spawned);
      const status = jest.fn(() => new Promise<never>(() => undefined));
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { spawn, status } as unknown as PtahAPI['agent'],
        }),
      });
      const request = spawnRequest({ task: 'hanging replay status' });
      await handleMCPRequest(request, deps);
      const replay = handleMCPRequest(request, deps);
      await jest.advanceTimersByTimeAsync(2_001);
      expect(agentToolResult(await replay).text).toContain(
        'Replay of earlier spawn: a-9',
      );
      expect(spawn).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('replays when the status lookup rejects', async () => {
    const spawn = jest.fn().mockResolvedValue(spawned);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: {
          spawn,
          status: jest
            .fn()
            .mockRejectedValue(new Error('temporary lookup failure')),
        } as unknown as PtahAPI['agent'],
      }),
    });
    const call = () =>
      handleMCPRequest(spawnRequest({ task: 'status error retry' }), deps);
    await call();
    expect(agentToolResult(await call()).text).toContain(
      'Replay of earlier spawn: a-9',
    );
    expect(spawn).toHaveBeenCalledTimes(1);
  });

  it('separates caller agents in one session even with the same key', async () => {
    const spawn = jest.fn().mockResolvedValue(spawned);
    const deps = spawnDeps(spawn);
    const call = (agentId: string) =>
      handleMCPRequest(
        {
          ...spawnRequest({
            task: 'agent scoped task',
            idempotencyKey: 'shared',
          }),
          _callerSessionId: 'parent-session',
          _callerAgentId: agentId,
        },
        deps,
      );
    await call('agent-one');
    await call('agent-two');
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('separates different arguments with one explicit key', async () => {
    const spawn = jest.fn().mockResolvedValue(spawned);
    const deps = spawnDeps(spawn);
    await handleMCPRequest(
      spawnRequest({ task: 'first keyed task', idempotencyKey: 'shared' }),
      deps,
    );
    await handleMCPRequest(
      spawnRequest({ task: 'second keyed task', idempotencyKey: 'shared' }),
      deps,
    );
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('gives concurrent callers the same formatted spawn error and permits retry', async () => {
    const spawn = jest
      .fn()
      .mockRejectedValueOnce(
        new AgentRoleError('unknown_role', 'role unavailable'),
      )
      .mockResolvedValueOnce(spawned);
    const deps = spawnDeps(spawn);
    const request = spawnRequest({
      task: 'failed concurrent retry',
      role: 'reviewer',
    });
    const [first, second] = await Promise.all([
      handleMCPRequest(request, deps),
      handleMCPRequest(request, deps),
    ]);
    expect(agentToolResult(first).text).toBe(agentToolResult(second).text);
    expect(agentToolResult(first).text).toContain('role unknown_role');
    expect(spawn).toHaveBeenCalledTimes(1);
    await handleMCPRequest(request, deps);
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('starts another lane for force and after the 120 second TTL', async () => {
    jest.useFakeTimers();
    try {
      const spawn = jest
        .fn()
        .mockResolvedValueOnce({ ...spawned, agentId: 'first' })
        .mockResolvedValueOnce({ ...spawned, agentId: 'forced' })
        .mockResolvedValueOnce({ ...spawned, agentId: 'after-ttl' });
      const deps = spawnDeps(spawn);
      await handleMCPRequest(spawnRequest({ task: 'ttl retry' }), deps);
      await handleMCPRequest(
        spawnRequest({ task: 'ttl retry', force: true }),
        deps,
      );
      expect(spawn).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(120_001);
      expect(
        agentToolResult(
          await handleMCPRequest(spawnRequest({ task: 'ttl retry' }), deps),
        ).text,
      ).toContain('after-ttl');
      expect(spawn).toHaveBeenCalledTimes(3);
    } finally {
      jest.useRealTimers();
    }
  });

  it('refuses a known AT LIMIT target and reevaluates a retry', async () => {
    const row = { cli: 'codex', installed: true, messagingMode: 'steer' };
    const spawn = jest.fn();
    const list = jest.fn().mockResolvedValue([row]);
    const limits = jest.fn().mockResolvedValue([
      {
        row,
        lookup: 'ok',
        state: { state: 'at-limit', reasons: [], windows: [] },
        snapshot: {
          owner: {
            key: 'provider#account:test',
            providerId: 'provider',
            identityKind: 'account',
            label: 'Account',
          },
          status: 'available',
          windowSetEstablished: true,
          windows: [],
          ownerEvidence: [],
        },
      },
    ]);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: { spawn, list, limits } as unknown as PtahAPI['agent'],
      }),
    });
    const request = spawnRequest({
      task: 'blocked target',
      cli: 'codex',
      pinReason: 'test limit block',
    });
    const first = await handleMCPRequest(request, deps);
    const second = await handleMCPRequest(request, deps);
    expect(agentToolResult(first).isError).toBe(true);
    expect(agentToolResult(second).text).toBe(agentToolResult(first).text);
    expect(spawn).not.toHaveBeenCalled();
    expect(limits).toHaveBeenCalledTimes(2);
  });

  it('keeps the pending limit note without a post-spawn lookup', async () => {
    jest.useFakeTimers();
    try {
      const row = { cli: 'codex', installed: true, messagingMode: 'steer' };
      const limits = jest.fn(() => new Promise<never>(() => undefined));
      const spawn = jest.fn().mockResolvedValue(spawned);
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: {
            spawn,
            list: jest.fn().mockResolvedValue([row]),
            limits,
          } as unknown as PtahAPI['agent'],
        }),
      });
      const response = handleMCPRequest(
        spawnRequest({
          task: 'pending target',
          cli: 'codex',
          pinReason: 'test pending limit',
        }),
        deps,
      );
      await jest.advanceTimersByTimeAsync(1_001);
      expect(agentToolResult(await response).text).toContain(
        'limit lookup pending',
      );
      expect(limits).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('looks up limits after an auto-detected spawn settles', async () => {
    const limits = jest.fn().mockResolvedValue(undefined);
    const list = jest
      .fn()
      .mockResolvedValue([
        { cli: 'codex', installed: true, messagingMode: 'steer' },
      ]);
    const spawn = jest.fn().mockResolvedValue(spawned);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: { spawn, list, limits } as unknown as PtahAPI['agent'],
      }),
    });
    await handleMCPRequest(spawnRequest({ task: 'limit-free reply' }), deps);
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(limits).toHaveBeenCalledTimes(1);
    expect(limits.mock.invocationCallOrder[0]).toBeGreaterThan(
      spawn.mock.invocationCallOrder[0],
    );
  });

  it('logs timing on success and failure without task text', async () => {
    const logger = createMockLogger();
    const task = 'private task text';
    const success = buildDeps({
      logger: asLogger(logger),
      ptahAPI: buildPtahAPIStub({
        agent: {
          spawn: jest.fn().mockResolvedValue(spawned),
        } as unknown as PtahAPI['agent'],
      }),
    });
    await handleMCPRequest(spawnRequest({ task }), success);
    const failure = buildDeps({
      logger: asLogger(logger),
      ptahAPI: buildPtahAPIStub({
        agent: {
          spawn: jest.fn().mockRejectedValue(new Error('failed')),
        } as unknown as PtahAPI['agent'],
      }),
    });
    await handleMCPRequest(spawnRequest({ task }), failure);
    const lines = logger.info.mock.calls.filter(
      (call) => call[0] === '[MCP] agent spawn timing',
    );
    expect(lines).toHaveLength(2);
    expect(JSON.stringify(lines)).not.toContain(task);
    // The stubbed ptahAPI spawn bypasses the namespace builder, so none of
    // the four namespace sub-steps ran. Their keys must still be logged,
    // null, both on the successful spawn and on the throwing one.
    const namespaceSteps = {
      skillsMs: null,
      roleMs: null,
      guidanceMs: null,
      pluginPathsMs: null,
    };
    expect(lines[0]?.[2]).toEqual(
      expect.objectContaining({
        agentId: 'a-9',
        cli: 'auto-detect',
        ...namespaceSteps,
      }),
    );
    expect(lines[1]?.[2]).toEqual(
      expect.objectContaining({ agentId: null, ...namespaceSteps }),
    );
  });

  it('reports a parent Plan cap in the spawn tool response', async () => {
    const spawn = jest.fn().mockResolvedValue({
      ...spawned,
      requestedPolicy: { permission: 'auto-edit' },
      effectivePolicy: { permission: 'plan', permissionSource: 'parent-plan' },
    });
    const response = await handleMCPRequest(
      spawnRequest({
        task: 'Edit',
        cli: 'codex',
        permission: 'auto-edit',
        pinReason: 'test parent plan cap',
      }),
      spawnDeps(spawn),
    );
    const { text } = agentToolResult(response);
    expect(text).toContain(
      'requested auto-edit -> effective plan (source: Parent session level) (Codex sandbox read-only, approvals never)',
    );
    expect(text).toContain('no approval prompt will appear');
  });

  it('forwards task kind and ignores caller routing attribution', async () => {
    const spawn = jest.fn().mockResolvedValue(spawned);
    await handleMCPRequest(
      spawnRequest({
        task: 'Review',
        taskKind: 'review',
        routingSource: 'ranking',
      }),
      spawnDeps(spawn),
    );
    await handleMCPRequest(spawnRequest({ task: 'Review' }), spawnDeps(spawn));
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({
      taskKind: 'review',
    });
    expect(spawn.mock.calls[0]?.[0].routingSource).toBeUndefined();
    expect(spawn.mock.calls[1]?.[0].taskKind).toBeUndefined();
    expect(spawn.mock.calls[1]?.[0].routingSource).toBeUndefined();
  });

  it('preserves unnamed resume on a host without ranking', async () => {
    const spawn = jest.fn().mockResolvedValue(spawned);
    await handleMCPRequest(
      spawnRequest({ task: 'resume', resume_session_id: 'missing' }),
      spawnDeps(spawn),
    );
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({
      resumeSessionId: 'missing',
      cli: undefined,
    });
  });

  it('exposes pinReason only in the successful HTTP routingBypass', async () => {
    const spawn = jest.fn().mockResolvedValue(spawned);
    const logger = createMockLogger();
    const reason = 'http private justification';
    const response = await handleMCPRequest(
      spawnRequest({
        task: 'Review',
        cli: 'codex',
        pinReason: ' ' + reason + ' ',
      }),
      { ...spawnDeps(spawn), logger: asLogger(logger) },
    );
    expect(response.result).toMatchObject({
      structuredContent: { routingBypass: { pinReason: reason } },
    });
    expect(JSON.stringify(spawn.mock.calls)).not.toContain(reason);
    expect(
      JSON.stringify(
        [logger.debug, logger.info, logger.warn, logger.error].map(
          (log) => log.mock.calls,
        ),
      ),
    ).not.toContain(reason);
  });

  it('includes the HTTP routing bypass in the admitted slow-start reply', async () => {
    jest.useFakeTimers();
    try {
      const markSpawnReplied = jest.fn().mockReturnValue(true);
      const executeSpawn = jest.fn(() => new Promise<never>(() => undefined));
      const deps = spawnDeps(jest.fn());
      Object.assign(deps.ptahAPI.agent, {
        beginSpawn: jest.fn().mockReturnValue(spawned),
        executeSpawn,
        markSpawnReplied,
      });
      const response = handleMCPRequest(
        spawnRequest({
          task: 'Slow review',
          cli: 'codex',
          pinReason: 'HTTP justification',
        }),
        deps,
      );
      await jest.advanceTimersByTimeAsync(2_000);
      expect(markSpawnReplied).toHaveBeenCalledWith(spawned);
      expect(executeSpawn).toHaveBeenCalledTimes(1);
      const reply = await response;
      expect(reply.result).toMatchObject({
        structuredContent: {
          routingBypass: { pinReason: 'HTTP justification' },
        },
      });
      expect(agentToolResult(reply).text).toContain('starting');
    } finally {
      jest.useRealTimers();
    }
  });

  it('accepts boolean force but does not forward it to the spawn API', async () => {
    const spawn = jest.fn().mockResolvedValue(spawned);
    const res = await handleMCPRequest(
      spawnRequest({ task: 'Review', force: true }),
      spawnDeps(spawn),
    );

    expect(agentToolResult(res).isError).toBeUndefined();
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0]?.[0]).not.toHaveProperty('force');
  });

  it('rejects a non-boolean force before spawning', async () => {
    const spawn = jest.fn();
    const res = await handleMCPRequest(
      spawnRequest({ task: 'Review', force: 'true' }),
      spawnDeps(spawn),
    );

    expect(agentToolResult(res).isError).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
  });

  it('forwards role and renders how it was delivered', async () => {
    const spawn = jest.fn().mockResolvedValue({
      ...spawned,
      role: 'reviewer',
      roleDelivery: 'preamble',
      roleChannel: 'developer-instructions',
    });

    const res = await handleMCPRequest(
      spawnRequest({
        task: 'Review',
        cli: 'codex',
        role: 'reviewer',
        pinReason: 'test role delivery',
      }),
      spawnDeps(spawn),
    );

    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        task: 'Review',
        cli: 'codex',
        role: 'reviewer',
      }),
      undefined,
    );
    const { text, isError } = agentToolResult(res);
    expect(isError).toBeUndefined();
    expect(text).toMatch(
      /\*\*Role:\*\* reviewer \(preamble via developer-instructions\)/,
    );
  });

  it('logs the requested role', async () => {
    const logger = createMockLogger();
    const spawn = jest.fn().mockResolvedValue(spawned);

    await handleMCPRequest(
      spawnRequest({ task: 'Review', role: 'architect' }),
      buildDeps({
        logger: asLogger(logger),
        ptahAPI: buildPtahAPIStub({
          agent: { spawn } as unknown as PtahAPI['agent'],
        }),
      }),
    );

    expect(logger.info).toHaveBeenCalledWith(
      '[MCP] ptah_agent_spawn invoked',
      'CodeExecutionMCP',
      expect.objectContaining({ role: 'architect' }),
    );
  });

  it('REJECTS an unknown key instead of dropping it', async () => {
    const spawn = jest.fn();

    const res = await handleMCPRequest(
      spawnRequest({ task: 'Review', roleDefinition: { name: 'x' } }),
      spawnDeps(spawn),
    );

    expect(spawn).not.toHaveBeenCalled();
    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toMatch(/invalid ptah_agent_spawn arguments/);
    expect(text).toMatch(/roleDefinition/);
  });

  it('REJECTS a cli outside the shipped adapter set', async () => {
    const spawn = jest.fn();

    const res = await handleMCPRequest(
      spawnRequest({ task: 'Review', cli: 'aider' }),
      spawnDeps(spawn),
    );

    expect(spawn).not.toHaveBeenCalled();
    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toMatch(/cli:/);
  });

  it('REJECTS a task over the 100 KiB ceiling', async () => {
    const spawn = jest.fn();

    const res = await handleMCPRequest(
      spawnRequest({ task: 'x'.repeat(100 * 1024 + 1) }),
      spawnDeps(spawn),
    );

    expect(spawn).not.toHaveBeenCalled();
    expect(agentToolResult(res).isError).toBe(true);
  });

  it.each([...ROLE_ERROR_CODES])(
    'surfaces AgentRoleError %s as a tool error naming the code',
    async (code) => {
      const spawn = jest
        .fn()
        .mockRejectedValue(
          new AgentRoleError(code, `role failed with ${code}`),
        );

      const res = await handleMCPRequest(
        spawnRequest({ task: 'Review', role: 'reviewer' }),
        spawnDeps(spawn),
      );

      const { text, isError } = agentToolResult(res);
      expect(isError).toBe(true);
      expect(text).toBe(
        `Error: ptah_agent_spawn role ${code}: role failed with ${code}`,
      );
    },
  );

  it('surfaces CliCommandLineTooLongError with the measured size and limit', async () => {
    const spawn = jest
      .fn()
      .mockRejectedValue(
        new CliCommandLineTooLongError(9_000, 8_191, 2, 8_500, 'UTF-16 units'),
      );

    const res = await handleMCPRequest(
      spawnRequest({ task: 'Review', role: 'reviewer' }),
      spawnDeps(spawn),
    );

    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toMatch(
      /command line too long \(9000 against a limit of 8191\)/,
    );
  });

  it('keeps the generic failure path for any other spawn error', async () => {
    const spawn = jest.fn().mockRejectedValue(new Error('no slot'));

    const res = await handleMCPRequest(
      spawnRequest({ task: 'Review' }),
      spawnDeps(spawn),
    );

    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toBe('Tool ptah_agent_spawn failed: no slot');
  });
});

describe('protocol-handlers › ptah_agent_spawn limited child lane routing', () => {
  function limitedHttpFixture() {
    const routingLogger = {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    const spawn = jest.fn().mockResolvedValue({
      agentId: 'a-1',
      cli: 'claude',
      status: 'running',
      startedAt: '2026-12-01T00:00:00Z',
    });
    const service = new RouteDecideService({
      logger: routingLogger,
      guard: new DecisionGuard(routingLogger, {
        fetch: () => Promise.reject(new Error('unexpected guard probe')),
      }),
      config: new DecisionModelConfig(
        createMockWorkspaceProvider(),
        createMockSecretStorage(),
        createMockStateStorage(),
        routingLogger,
      ),
      rotationSetting: { isEnabled: () => false },
      rotation: {
        load: () => ({ state: { version: 1, entries: [] }, reason: null }),
        save: async () => ({ persisted: true }),
      },
      matrix: {
        load: async () => ({
          outcomeFigures: () => null,
          reasons: [],
          resolve: (family, model, taskKind) => ({
            family,
            model,
            profileModel: '*',
            taskKind,
            cell: { kind: 'unknown' as const },
            score: 50,
            noProfile: true,
          }),
        }),
      },
    });
    const agent = buildAgentNamespace({
      agentProcessManager: Object.assign(
        Object.create(AgentProcessManager.prototype) as AgentProcessManager,
        {
          spawn,
          beginSpawn: jest.fn(() => ({
            agentId: 'a-1',
            startedAt: '2026-12-01T00:00:00Z',
          })),
          executeSpawn: (_ticket: unknown, req: unknown) => spawn(req),
          markSpawnReplied: jest.fn(() => true),
          failSpawn: jest.fn(),
          getStatus: jest.fn(() => []),
          resumeRecord: jest.fn(),
          findAgentInfo: jest.fn((id: string) =>
            id === 'limited-lane'
              ? { limitedByChild: true, effectivePolicy: { permission: 'ask' } }
              : undefined,
          ),
        },
      ),
      cliDetectionService: Object.assign(
        Object.create(CliDetectionService.prototype) as CliDetectionService,
        {
          detectAll: jest.fn().mockResolvedValue([
            { cli: 'codex', installed: true, messagingMode: 'steer' },
            { cli: 'claude', installed: true, messagingMode: 'queue' },
          ]),
        },
      ),
      getWorkspaceRoot: () => '/ws',
      logger: buildDeps().logger,
      getParentLevel: (id) => (id === 'child-ask' ? 'ask' : 'yolo'),
      isChildCaller: (id) => id === 'child-ask' || id === 'child-yolo',
    });
    const route = buildRouteNamespace({
      agent,
      hasIDECapabilities: false,
      readSpawnRoutingPolicy: () => 'enforce',
      container: {
        isRegistered: (token, recursive) =>
          recursive === true &&
          token === LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE,
        resolve: <T>() => service as T,
      },
    });
    const deps = buildDeps({ ptahAPI: buildPtahAPIStub({ agent, route }) });
    return { deps, spawn };
  }

  it('prefixes [limited-child-lane-refused] on HTTP unknown-lane refusal when a limited child pins a non-Claude lane', async () => {
    const { deps, spawn } = limitedHttpFixture();

    const res = await handleMCPRequest(
      makeRequest({
        id: 'limited-http-pin',
        _callerSessionId: 'child-ask',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_spawn',
          arguments: {
            task: 'Review',
            cli: 'codex',
            pinReason: 'user requested codex',
          },
        },
      }),
      deps,
    );

    expect(spawn).not.toHaveBeenCalled();
    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toBe('Error: [limited-child-lane-refused] unknown lane codex');
  });

  it('prefixes [limited-child-lane-refused] on HTTP refusal when a lane started by a limited child pins a non-Claude lane', async () => {
    const { deps, spawn } = limitedHttpFixture();

    const res = await handleMCPRequest(
      makeRequest({
        id: 'limited-lane-http-pin',
        _callerAgentId: 'limited-lane',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_spawn',
          arguments: {
            task: 'Review',
            cli: 'codex',
            pinReason: 'user requested codex',
          },
        },
      }),
      deps,
    );

    expect(spawn).not.toHaveBeenCalled();
    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toBe('Error: [limited-child-lane-refused] unknown lane codex');
  });

  it('allows an unlimited caller to pin codex and keeps exact refusal message for an unknown lane', async () => {
    const { deps, spawn } = limitedHttpFixture();

    const allowed = await handleMCPRequest(
      makeRequest({
        id: 'unlimited-http-codex',
        _callerSessionId: 'child-yolo',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_spawn',
          arguments: {
            task: 'Review',
            cli: 'codex',
            pinReason: 'user requested codex',
          },
        },
      }),
      deps,
    );
    expect(agentToolResult(allowed).isError).toBeFalsy();
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({ cli: 'codex' }),
    );

    const unknown = await handleMCPRequest(
      makeRequest({
        id: 'unlimited-http-kimi',
        _callerSessionId: 'child-yolo',
        method: 'tools/call',
        params: {
          name: 'ptah_agent_spawn',
          arguments: {
            task: 'Review',
            cli: 'kimi',
            pinReason: 'user requested kimi',
          },
        },
      }),
      deps,
    );
    const { text, isError } = agentToolResult(unknown);
    expect(isError).toBe(true);
    expect(text).toBe('Error: unknown lane kimi');
    expect(text).not.toContain('[limited-child-lane-refused]');
  });
});

describe('protocol-handlers › ptah_agent_list roles', () => {
  const agents = [
    {
      cli: 'codex',
      installed: true,
      messagingMode: 'steer',
      roleDelivery: 'preamble',
      roleChannel: 'developer-instructions',
    },
  ];

  function listDeps(
    listRoles: jest.Mock,
    logger: MockLogger = createMockLogger(),
    list: jest.Mock = jest.fn().mockResolvedValue(agents),
  ): ProtocolHandlerDependencies {
    return buildDeps({
      logger: asLogger(logger),
      ptahAPI: buildPtahAPIStub({
        agent: { list, listRoles } as unknown as PtahAPI['agent'],
      }),
    });
  }

  const listRequest = makeRequest({
    id: 'al-1',
    method: 'tools/call',
    params: { name: 'ptah_agent_list', arguments: {} },
  });

  it('renders the workspace roles', async () => {
    const res = await handleMCPRequest(
      listRequest,
      listDeps(jest.fn().mockResolvedValue(['architect', 'reviewer'])),
    );

    const { text, isError } = agentToolResult(res);
    expect(isError).toBeUndefined();
    expect(text).toMatch(/Roles in this workspace: architect, reviewer/);
    expect(text).toMatch(/role delivery: preamble\/developer-instructions/);
  });

  it('says no roles were generated when there are none', async () => {
    const res = await handleMCPRequest(
      listRequest,
      listDeps(jest.fn().mockResolvedValue([])),
    );

    const { text, isError } = agentToolResult(res);
    expect(isError).toBeUndefined();
    expect(text).toMatch(/No agent roles generated for this workspace/);
  });

  it('still lists agents and logs a warning when listRoles rejects', async () => {
    const logger = createMockLogger();
    const res = await handleMCPRequest(
      listRequest,
      listDeps(
        jest
          .fn()
          .mockRejectedValue(
            new AgentRoleError('no_workspace', 'no workspace is open'),
          ),
        logger,
      ),
    );

    const { text, isError } = agentToolResult(res);
    expect(isError).toBeUndefined();
    expect(text).toMatch(/\*\*Total:\*\* 1/);
    expect(text).toMatch(/No agent roles generated for this workspace/);
    expect(logger.warn).toHaveBeenCalledWith(
      '[MCP] ptah_agent_list could not list roles',
      'CodeExecutionMCP',
      { error: 'no workspace is open' },
    );
  });

  it('keeps the agent.list failure path unchanged', async () => {
    const listRoles = jest.fn().mockResolvedValue([]);
    const res = await handleMCPRequest(
      listRequest,
      listDeps(
        listRoles,
        createMockLogger(),
        jest.fn().mockRejectedValue(new Error('detection exploded')),
      ),
    );

    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toBe('Tool ptah_agent_list failed: detection exploded');
    expect(listRoles).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// tools/list + tools/call — ptah_surface_update / ptah_surface_get_state
// (TASK_2026_538, Task 13.3). Scope comes ONLY from the request context the
// dispatcher establishes (`_callerSessionId` -> `runWithMcpRequestContext`);
// a session or tab id inside the tool arguments is forwarded untouched to the
// namespace's strict validator and never becomes the caller.
// ---------------------------------------------------------------------------

describe('protocol-handlers › surface tools', () => {
  const SURFACE_TOOLS = ['ptah_surface_update', 'ptah_surface_get_state'];

  function surfaceDeps(surface: { update?: jest.Mock; getState?: jest.Mock }) {
    return buildDeps({ ptahAPI: buildPtahAPIStub({ surface }) });
  }

  function callSurface(
    name: string,
    args: Record<string, unknown>,
    deps: ProtocolHandlerDependencies,
    callerSessionId?: string,
  ): Promise<MCPResponse> {
    return handleMCPRequest(
      makeRequest({
        id: 'surface-7',
        _callerToolProfile: 'apps',
        method: 'tools/call',
        params: { name, arguments: args },
        ...(callerSessionId ? { _callerSessionId: callerSessionId } : {}),
      }),
      deps,
    );
  }

  it('lists both tools even when every namespace toggle is off', async () => {
    const res = await handleMCPRequest(
      makeRequest({
        id: 'surface-list',
        method: 'tools/list',
        _callerToolProfile: 'apps',
      }),
      buildDeps({
        disabledMcpNamespaces: [
          'ide',
          'agent',
          'git',
          'json',
          'browser',
          'harness',
          'code',
          'dashboard',
          'surface',
        ],
      }),
    );
    const names = (res.result as { tools: Array<{ name: string }> }).tools.map(
      (tool) => tool.name,
    );
    for (const name of SURFACE_TOOLS) expect(names).toContain(name);
  });

  it('passes a scoped caller from the request context, not from the arguments', async () => {
    let seenInside: string | undefined;
    const update = jest.fn(async () => {
      seenInside = getCallerSessionId();
      return {
        status: 'accepted' as const,
        surfaceId: 'profile',
        revision: 1,
        text: 'Profile',
        delivery: { status: 'delivered' as const, surfaces: 1 },
      };
    });
    const args = { operation: 'create', surface: {}, sessionId: 'forged' };

    const { text, isError } = agentToolResult(
      await callSurface(
        'ptah_surface_update',
        args,
        surfaceDeps({ update }),
        'tab-a',
      ),
    );

    expect(update).toHaveBeenCalledWith(args, {
      sessionId: 'tab-a',
      toolCallId: 'surface-7',
    });
    expect(seenInside).toBe('tab-a');
    expect(isError).toBeUndefined();
    expect(text).toContain('committed at revision 1');
  });

  it('passes an anonymous caller when the request carries no session', async () => {
    const update = jest.fn(async () => ({
      status: 'render-only' as const,
      text: 'no interactive surface is attached',
    }));
    const getState = jest.fn(async () => ({
      status: 'not-found' as const,
      text: 'no surface state for this caller',
    }));
    const deps = surfaceDeps({ update, getState });

    const rendered = agentToolResult(
      await callSurface('ptah_surface_update', { tabId: 'tab-b' }, deps),
    );
    const read = agentToolResult(
      await callSurface('ptah_surface_get_state', { sessionId: 'tab-b' }, deps),
    );

    expect(update).toHaveBeenCalledWith(
      { tabId: 'tab-b' },
      { sessionId: undefined, toolCallId: 'surface-7' },
    );
    expect(getState).toHaveBeenCalledWith(
      { sessionId: 'tab-b' },
      { sessionId: undefined, toolCallId: 'surface-7' },
    );
    expect(rendered).toEqual({
      text: 'no interactive surface is attached',
      isError: undefined,
    });
    expect(read).toEqual({
      text: 'no surface state for this caller',
      isError: undefined,
    });
  });

  it('routes get_state with a scoped caller and maps failures to tool errors', async () => {
    const getState = jest
      .fn()
      .mockResolvedValueOnce({
        status: 'found',
        text: 'State of profile',
        truncated: false,
        omittedSurfaceIds: [],
      })
      .mockResolvedValueOnce({ status: 'rejected', reason: 'bad view' })
      .mockResolvedValueOnce({
        status: 'unavailable',
        reason: 'surface state unavailable on this host',
      });
    const deps = surfaceDeps({ getState });

    const found = agentToolResult(
      await callSurface('ptah_surface_get_state', {}, deps, 'tab-a'),
    );
    const rejected = agentToolResult(
      await callSurface('ptah_surface_get_state', { view: 'x' }, deps, 'tab-a'),
    );
    const unavailable = agentToolResult(
      await callSurface('ptah_surface_get_state', {}, deps, 'tab-a'),
    );

    expect(getState).toHaveBeenNthCalledWith(
      1,
      {},
      {
        sessionId: 'tab-a',
        toolCallId: 'surface-7',
      },
    );
    expect(found).toEqual({ text: 'State of profile', isError: undefined });
    expect(rejected).toEqual({ text: 'bad view', isError: true });
    expect(unavailable).toEqual({
      text: 'surface state unavailable on this host',
      isError: true,
    });
  });

  it('reports a committed-but-undelivered update as an error keeping the text', async () => {
    const update = jest.fn(async () => ({
      status: 'delivery-failed' as const,
      surfaceId: 'profile',
      revision: 2,
      text: 'Name: Grace',
      reason:
        'Surface profile committed revision 2, but delivery failed; do not resend.',
      delivery: {
        status: 'failed' as const,
        delivered: 0,
        surfaces: 1,
        reason: 'x',
      },
    }));

    const { text, isError } = agentToolResult(
      await callSurface(
        'ptah_surface_update',
        {},
        surfaceDeps({ update }),
        'tab-a',
      ),
    );

    expect(isError).toBe(true);
    expect(text).toContain('committed revision 2');
    expect(text).toContain('do not resend');
    expect(text).toContain('Name: Grace');
  });
});

// ---------------------------------------------------------------------------
// tools/call — tool-result budget and per-call debug telemetry
// (TASK_2026_559 Task 2f.1). Every success text goes through
// `applyToolResultBudget`; the spool root is the caller's declared workspace
// root (`_callerWorkspaceRoot`), here a throw-away temp directory that the
// host's workspace provider knows (an unknown declared root is not trusted).
// ---------------------------------------------------------------------------

/** A workspace provider whose open folders are `folders`. */
function knownFolders(
  ...folders: string[]
): NonNullable<ProtocolHandlerDependencies['workspaceProvider']> {
  return { getWorkspaceFolders: () => folders };
}

describe('protocol-handlers › tool-result budget (TASK_2026_559 2f.1)', () => {
  let spoolRoot: string;

  beforeEach(() => {
    spoolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-2f-'));
  });

  afterEach(() => {
    fs.rmSync(spoolRoot, { recursive: true, force: true });
  });

  function spoolDir(root = spoolRoot): string {
    return path.join(root, '.ptah', 'tmp', 'mcp-out');
  }

  /** The one spool file written under `root`. */
  function onlySpoolFile(root = spoolRoot): string {
    const files = fs
      .readdirSync(spoolDir(root))
      .filter((n) => n !== '.gitignore');
    expect(files).toHaveLength(1);
    return fs.readFileSync(path.join(spoolDir(root), files[0]), 'utf8');
  }

  function callTool(
    name: string,
    args: Record<string, unknown>,
    deps: ProtocolHandlerDependencies,
    extra: Partial<MCPRequest> = {},
  ): Promise<MCPResponse> {
    return handleMCPRequest(
      makeRequest({
        id: `budget-${name}`,
        method: 'tools/call',
        params: { name, arguments: args },
        _callerWorkspaceRoot: spoolRoot,
        ...extra,
      }),
      { workspaceProvider: knownFolders(spoolRoot), ...deps },
    );
  }

  function textOf(res: MCPResponse): string {
    const content = (res.result as { content: Array<{ text: string }> })
      .content;
    expect(content).toHaveLength(1);
    return content[0].text;
  }

  /** The metadata of the single `[MCP] tool result` debug line. */
  function telemetryOf(logger: MockLogger): Record<string, unknown> {
    const lines = logger.debug.mock.calls.filter(
      (call) => call[0] === '[MCP] tool result',
    );
    expect(lines).toHaveLength(1);
    expect(lines[0][1]).toBe('CodeExecutionMCP');
    return lines[0][2] as Record<string, unknown>;
  }

  function expectWithinDefaultBudget(text: string): void {
    expect(text.length).toBeLessThanOrEqual(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
    expect(countTokensPiecewise(text)).toBeLessThanOrEqual(
      DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
    );
  }

  it('reduces a 50k-char JSON result within both limits, adds the trailer, spools the raw byte-equal, and tells the transcript the same text', async () => {
    const monorepo = {
      isMonorepo: true,
      packages: Array.from({ length: 700 }, (_, i) => ({
        name: `@scope/package-${i}`,
        path: `libs/group-${i % 7}/package-${i}`,
        dependencies: ['@scope/shared', `@scope/package-${(i + 1) % 700}`],
      })),
    };
    const raw = JSON.stringify(monorepo);
    expect(raw.length).toBeGreaterThan(50_000);
    const logger = createMockLogger();
    const onToolResult = jest.fn();
    const deps = buildDeps({
      logger: asLogger(logger),
      onToolResult,
      ptahAPI: buildPtahAPIStub({
        project: {
          detectMonorepo: jest.fn().mockResolvedValue(monorepo),
        } as unknown as PtahAPI['project'],
      }),
    });

    const res = await callTool('ptah_project_detect_monorepo', {}, deps);

    const text = textOf(res);
    expectWithinDefaultBudget(text);
    expect(text).toMatch(
      /\[reduced: [^\]]+ — showing \d+ of \d+ tokens — full output: [^\]]+\]$/,
    );
    expect(onlySpoolFile()).toBe(raw);
    expect(onToolResult).toHaveBeenCalledTimes(1);
    expect(onToolResult).toHaveBeenCalledWith(
      'budget-ptah_project_detect_monorepo',
      text,
      false,
    );
    const telemetry = telemetryOf(logger);
    expect(telemetry).toMatchObject({
      tool: 'ptah_project_detect_monorepo',
      resultChars: text.length,
      isError: false,
    });
    expect(telemetry['rawTokens']).toBeGreaterThan(
      telemetry['returnedTokens'] as number,
    );
  });

  it('keeps the failure lines of a 50k-char log', async () => {
    const lines: string[] = [];
    for (let i = 0; i < 700; i++) {
      lines.push(
        `2026-09-26T10:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.000Z INFO worker-${i % 4} processed batch ${i} of the nightly import`,
      );
      if (i === 180 || i === 420 || i === 610) {
        lines.push(
          `2026-09-26T10:00:00.000Z ERROR worker-${i % 4} failed to connect to database replica-${i}: ECONNREFUSED`,
        );
      }
    }
    lines.push('Summary: 700 batches, 3 failed');
    const log = lines.join('\n');
    expect(log.length).toBeGreaterThan(50_000);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        dashboard: {
          proposeSpec: jest
            .fn()
            .mockResolvedValue({ status: 'delivered', text: log }),
        } as unknown as PtahAPI['dashboard'],
      }),
    });

    const text = textOf(
      await callTool('ptah_dashboard_propose_spec', { spec: {} }, deps, {
        _callerToolProfile: 'apps',
      }),
    );

    expectWithinDefaultBudget(text);
    for (const replica of ['replica-180', 'replica-420', 'replica-610']) {
      expect(text).toContain(
        `failed to connect to database ${replica}: ECONNREFUSED`,
      );
    }
    expect(text).toContain('[reduced: ');
    expect(onlySpoolFile()).toBe(log);
  });

  it('budgets an execute_code success result as well', async () => {
    const deps = buildDeps();

    const text = textOf(
      await callTool(
        'execute_code',
        {
          code: "return Array.from({ length: 800 }, (_, i) => ({ id: i, label: 'row-' + i }));",
        },
        deps,
      ),
    );

    expectWithinDefaultBudget(text);
    expect(text).toContain('[reduced: ');
    expect(JSON.parse(onlySpoolFile())).toHaveLength(800);
  });

  it('keeps a failed route namespace as the unavailable stand-in in execute_code', async () => {
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        route: buildUnavailableNamespace(
          'route',
        ) as unknown as PtahAPI['route'],
      }),
    });

    const text = textOf(
      await callTool(
        'execute_code',
        {
          code: "var names = Object.keys(ptah.route).join(); try { await ptah.route.unavailable(); } catch (e) { return names + '|' + e.message; }",
        },
        deps,
      ),
    );

    expect(text).toContain('unavailable|ptah.route is unavailable');
    expect(text).not.toContain('decide');
  });

  it('reports the start failure for any member of a failed namespace in execute_code', async () => {
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        route: buildUnavailableNamespace(
          'route',
        ) as unknown as PtahAPI['route'],
      }),
    });

    const text = textOf(
      await callTool(
        'execute_code',
        {
          code: 'try { await ptah.route.decide({}); } catch (e) { return e.message; }',
        },
        deps,
      ),
    );

    expect(text).toContain('ptah.route is unavailable');
    expect(text).toContain('could not start');
    expect(text).not.toContain('is not available');
  });

  it('returns an under-budget result unchanged, spools nothing, and logs its telemetry at debug', async () => {
    const logger = createMockLogger();
    const deps = buildDeps({
      logger: asLogger(logger),
      ptahAPI: buildPtahAPIStub({
        search: {
          findFiles: jest.fn().mockResolvedValue(['a.ts']),
        } as unknown as PtahAPI['search'],
      }),
    });

    const text = textOf(
      await callTool('ptah_search_files', { pattern: '*.ts' }, deps),
    );

    expect(text).not.toContain('[reduced: ');
    expect(fs.existsSync(spoolDir())).toBe(false);
    expect(telemetryOf(logger)).toEqual({
      tool: 'ptah_search_files',
      callerKind: 'workspace',
      durationMs: expect.any(Number),
      resultChars: text.length,
      rawTokens: countTokensPiecewise(text),
      returnedTokens: countTokensPiecewise(text),
      reducer: 'none',
      truncated: false,
      isError: false,
    });
    // Never at info: one line per call would flood the log.
    expect(
      logger.info.mock.calls.some((call) => call[0] === '[MCP] tool result'),
    ).toBe(false);
  });

  it('marks the tool in flight on the host hang breadcrumbs for the whole call', async () => {
    const order: string[] = [];
    const hangBreadcrumbs = {
      begin: jest.fn((kind: 'rpc' | 'mcp', name: string) => {
        order.push(`begin ${kind} ${name}`);
        return 7;
      }),
      end: jest.fn((token: number) => {
        order.push(`end ${token}`);
      }),
    };
    const deps = buildDeps({
      hangBreadcrumbs,
      ptahAPI: buildPtahAPIStub({
        search: {
          findFiles: jest.fn(async () => {
            order.push('tool body');
            return ['a.ts'];
          }),
        } as unknown as PtahAPI['search'],
      }),
    });

    await callTool('ptah_search_files', { pattern: '*.ts' }, deps);

    expect(order).toEqual([
      'begin mcp ptah_search_files',
      'tool body',
      'end 7',
    ]);
  });

  it('logs a tool error with isError:true and no budget counts', async () => {
    const logger = createMockLogger();
    const deps = buildDeps({
      logger: asLogger(logger),
      ptahAPI: buildPtahAPIStub({
        search: {
          findFiles: jest.fn().mockRejectedValue(new Error('boom')),
        } as unknown as PtahAPI['search'],
      }),
    });

    const res = await callTool('ptah_search_files', { pattern: '*' }, deps);

    expect(telemetryOf(logger)).toEqual({
      tool: 'ptah_search_files',
      callerKind: 'workspace',
      durationMs: expect.any(Number),
      resultChars: textOf(res).length,
      rawTokens: null,
      returnedTokens: null,
      reducer: 'none',
      truncated: false,
      isError: true,
    });
  });

  it('logs a JSON-RPC error (unknown tool) with isError:true', async () => {
    const logger = createMockLogger();

    const res = await callTool(
      'no_such_tool',
      {},
      buildDeps({ logger: asLogger(logger) }),
    );

    expect(res.error?.code).toBe(-32602);
    expect(telemetryOf(logger)).toMatchObject({
      tool: '<unknown>',
      resultChars: 0,
      isError: true,
    });
  });

  // Review F4: a requested name is caller input and may carry a path or a
  // secret; the telemetry logs only registered tool names.
  it('logs an unregistered tool name as <unknown>, never verbatim', async () => {
    const logger = createMockLogger();

    await callTool(
      'D:/private/secret-token',
      {},
      buildDeps({ logger: asLogger(logger) }),
      { id: 'budget-unknown' },
    );

    expect(telemetryOf(logger)['tool']).toBe('<unknown>');
    for (const mock of [logger.debug, logger.info, logger.warn]) {
      expect(JSON.stringify(mock.mock.calls)).not.toContain('secret-token');
    }
  });

  it('spools under the host provider folder when the caller declared none, without a workspace lookup', async () => {
    const getInfo = jest.fn().mockResolvedValue({ path: os.tmpdir() });
    const raw = JSON.stringify({ rows: 'x'.repeat(20_000) });
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        workspace: { getInfo } as unknown as PtahAPI['workspace'],
        project: {
          detectMonorepo: jest
            .fn()
            .mockResolvedValue({ rows: 'x'.repeat(20_000) }),
        } as unknown as PtahAPI['project'],
      }),
    });

    await callTool('ptah_project_detect_monorepo', {}, deps, {
      _callerWorkspaceRoot: undefined,
    });

    expect(getInfo).not.toHaveBeenCalled();
    expect(onlySpoolFile()).toBe(raw);
  });

  it('passes the screenshot image block through untouched (only text is budgeted)', async () => {
    const data = 'A'.repeat(40_000);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        browser: {
          screenshot: jest.fn().mockResolvedValue({ data, format: 'png' }),
        } as unknown as PtahAPI['browser'],
      }),
    });

    const res = await callTool('ptah_browser_screenshot', {}, deps);

    const content = (
      res.result as { content: Array<{ type: string; data?: string }> }
    ).content;
    expect(content[0]).toEqual({ type: 'image', data, mimeType: 'image/png' });
    expect(fs.existsSync(spoolDir())).toBe(false);
  });

  // TASK_2026_559 Batch 21p (review r1 finding 5): over the 32 KiB + 1 KiB
  // override, the page's own HTML goes through the budget declared as HTML,
  // so the extracted main content is what the agent sees and the raw HTML is
  // spooled byte-equal. Replaces the Batch 2f pin (HTML block omitted by the
  // Markdown outline of the formatted envelope).
  describe('ptah_browser_content over its budget (Batch 21p)', () => {
    const TITLE = 'ARTICLE-TITLE-21p';
    const PARAGRAPH = 'Article paragraph 0: the committee approved the budget.';

    /** A ~200 KB news page: a large nav, the article, a large footer. */
    function newsPage(articleExtra = ''): { text: string; html: string } {
      const links = (label: string, href: string): string[] =>
        Array.from(
          { length: 2000 },
          (_, i) => `<a href="/${href}/${i}">${label} ${i}</a>`,
        );
      const paragraphs = Array.from(
        { length: 600 },
        (_, i) =>
          `<p>Article paragraph ${i}: the committee approved the budget.</p>`,
      );
      const html =
        '<!doctype html><html><head><title>News</title></head><body>' +
        `<nav>${links('NAV-NOISE', 'section').join(' ')}</nav>` +
        `<article><h1>${TITLE}</h1>${articleExtra}${paragraphs.join('\n')}</article>` +
        `<footer>${links('FOOTER-NOISE', 'legal').join(' ')}</footer>` +
        '</body></html>';
      // The page text as the browser reports it: nav first, as rendered.
      const text = [
        Array.from({ length: 2000 }, (_, i) => `NAV-NOISE ${i}`).join(' '),
        TITLE,
        ...paragraphs.map((p) => p.replace(/<\/?p>/g, '')),
        Array.from({ length: 2000 }, (_, i) => `FOOTER-NOISE ${i}`).join(' '),
      ].join('\n');
      return { text, html };
    }

    function depsFor(page: { text: string; html: string }) {
      return buildDeps({
        ptahAPI: buildPtahAPIStub({
          browser: {
            getContent: jest.fn().mockResolvedValue(page),
          } as unknown as PtahAPI['browser'],
        }),
      });
    }

    function expectWithinBrowserBudget(text: string): void {
      const budget = getToolResultBudget('ptah_browser_content');
      expect(budget.chars).toBe(32 * 1024 + 1024);
      expect(text.length).toBeLessThanOrEqual(budget.chars);
      expect(countTokensPiecewise(text)).toBeLessThanOrEqual(budget.tokens);
    }

    it('keeps the article title and paragraphs, drops nav/footer noise, spools the raw HTML byte-equal and names html-extract', async () => {
      const page = newsPage();
      expect(page.html.length).toBeGreaterThan(190_000);

      const text = textOf(
        await callTool('ptah_browser_content', {}, depsFor(page)),
      );

      expectWithinBrowserBudget(text);
      expect(text.startsWith(TITLE)).toBe(true);
      expect(text).toContain(PARAGRAPH);
      expect(text).not.toContain('NAV-NOISE');
      expect(text).not.toContain('FOOTER-NOISE');
      expect(text).not.toContain('<p>');
      expect(onlySpoolFile()).toBe(page.html);
      const [spooled] = fs
        .readdirSync(spoolDir())
        .filter((n) => n !== '.gitignore');
      const trailer =
        /\n\n\[reduced: html-extract(?: — partial, cut at a line end)? — showing \d+ of \d+ tokens — full output: ([^\]]+)\]$/.exec(
          text,
        );
      expect(trailer?.[1]).toBe(path.join(spoolDir(), spooled));
    });

    // Review r4 R4-03: the fallback is the ordinary budget path for the
    // formatted page. Its Markdown outline keeps the page's structure (every
    // section heading, and the HTML section a raw prefix never reaches); the
    // rest of the window is a labelled prefix of the formatted page.
    it('falls back to the formatted page (outline + labelled prefix + spool) when the extractor refuses the HTML', async () => {
      // `<xmp>` raw text is not modelled by the extractor: it refuses.
      const page = newsPage('<xmp>raw <b>text</b></xmp>');
      const raw = formatBrowserContent(page);

      const text = textOf(
        await callTool('ptah_browser_content', {}, depsFor(page)),
      );

      expectWithinBrowserBudget(text);
      expect(text).not.toContain('html-extract');
      expect(text).toMatch(
        /\n\n\[reduced: markdown-outline\+prefix(?: — partial, cut (?:at a line end|mid-line))? — showing \d+ of \d+ tokens — full output: [^\]]+\]$/,
      );
      // The outline comes first: the page's headings, including the late
      // HTML section and the note that names what was omitted from it.
      const outlineEnd = text.indexOf('[the full output from its start');
      expect(outlineEnd).toBeGreaterThan(0);
      const outline = text.slice(0, outlineEnd);
      expect(outline).toContain('## Page Content');
      expect(outline).toContain('### Text');
      expect(outline).toContain('### HTML');
      expect(outline).toMatch(/\(code block, \d+ lines, omitted\)/);
      // Then a large prefix of the formatted page itself.
      const prefix = text.slice(
        text.indexOf('\n\n', outlineEnd) + 2,
        text.lastIndexOf('\n\n[reduced: '),
      );
      expect(raw.startsWith(prefix)).toBe(true);
      expect(prefix.length).toBeGreaterThan(8 * 1024);
      // One spool file only: the refused attempt wrote nothing.
      expect(onlySpoolFile()).toBe(raw);
    });

    it('falls back to the formatted page when the HTML alone is within the budget (large text only)', async () => {
      const page = {
        text: 'T'.repeat(60_000),
        html: `<article><h1>${TITLE}</h1><p>${PARAGRAPH}</p></article>`,
      };
      const raw = formatBrowserContent(page);

      const text = textOf(
        await callTool('ptah_browser_content', {}, depsFor(page)),
      );

      expectWithinBrowserBudget(text);
      expect(text).not.toContain('html-extract');
      expect(text).toContain('[reduced: markdown-outline+prefix');
      // The outline keeps the whole (small) HTML section, the article itself,
      // which the text-first prefix never reaches.
      expect(text).toContain(`<h1>${TITLE}</h1>`);
      expect(text).toContain(PARAGRAPH);
      // The prefix keeps the start of the large text.
      expect(text).toContain('T'.repeat(1000));
      expect(onlySpoolFile()).toBe(raw);
    });

    it('returns a page within the budget unchanged (text and HTML sections), with no spool', async () => {
      const page = {
        text: `${TITLE}\n${PARAGRAPH}`,
        html: `<nav><a href="/x">NAV-NOISE</a></nav><article><h1>${TITLE}</h1><p>${PARAGRAPH}</p></article>`,
      };

      const text = textOf(
        await callTool('ptah_browser_content', {}, depsFor(page)),
      );

      expect(text).toBe(formatBrowserContent(page));
      expect(fs.existsSync(spoolDir())).toBe(false);
    });
  });

  // TASK_2026_559 Batch 18: an over-budget evaluate value is cut by the
  // formatter so the whole answer fits the budget (the budget step leaves it
  // unchanged and its trailer inline); the full value is spooled under the
  // host-owned spool root and named in that trailer (User Decision 7).
  it('ptah_browser_evaluate: an over-budget value is cut within the budget, spooled whole under the known folder, and named inline', async () => {
    const value = 'v'.repeat(2000) + 'TAIL-MARKER' + 'w'.repeat(60_000);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        browser: {
          evaluate: jest.fn().mockResolvedValue({ value, type: 'string' }),
        } as unknown as PtahAPI['browser'],
      }),
    });

    const text = textOf(
      await callTool('ptah_browser_evaluate', { expression: 'x' }, deps),
    );

    expectWithinDefaultBudget(text);
    expect(text).not.toContain('TAIL-MARKER');
    expect(text).not.toContain('[reduced:');
    expect(onlySpoolFile()).toBe(value);
    const [spooled] = fs
      .readdirSync(spoolDir())
      .filter((n) => n !== '.gitignore');
    expect(text).toContain(
      `; full value: ${path.join(spoolDir(), spooled)} — for page content use ptah_browser_content with a selector]`,
    );
  });

  // Review F1: the declared root is a URL segment (caller input). It decides
  // the spool location only when it canonicalizes to a folder the host knows.
  describe('spool root trust (review F1)', () => {
    let hostRoot: string;
    let outside: string;

    beforeEach(() => {
      hostRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-2f-host-'));
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-2f-outside-'));
    });

    afterEach(() => {
      fs.rmSync(hostRoot, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    });

    const payload = { rows: 'x'.repeat(20_000) };
    let getInfo: jest.Mock;

    // The production composition: `ptahAPI.workspace.getInfo()` is
    // session-aware and resolves the CALLER's declared root first, so the
    // fake does the same. Only the platform provider (`knownFolders`) is a
    // host-owned record.
    function oversizedDeps(
      overrides: Partial<ProtocolHandlerDependencies> = {},
    ): ProtocolHandlerDependencies {
      getInfo = jest.fn(async () => ({ path: getCallerWorkspaceRoot() }));
      return buildDeps({
        ptahAPI: buildPtahAPIStub({
          workspace: { getInfo } as unknown as PtahAPI['workspace'],
          project: {
            detectMonorepo: jest.fn().mockResolvedValue(payload),
          } as unknown as PtahAPI['project'],
        }),
        workspaceProvider: knownFolders(hostRoot),
        ...overrides,
      });
    }

    async function callWithDeclaredRoot(
      declared: string,
      deps: ProtocolHandlerDependencies = oversizedDeps(),
    ): Promise<void> {
      await callTool('ptah_project_detect_monorepo', {}, deps, {
        _callerWorkspaceRoot: declared,
      });
      expect(getInfo).not.toHaveBeenCalled();
    }

    /**
     * Run `work` with the system temp directory pointed at a fresh folder,
     * and return that folder. An untrusted declared root spools there: never
     * under the declared path, and never under the host's open folder, which
     * is another project when the caller runs in a different checkout
     * (TASK_2026_882_01ef).
     */
    async function withTempRoot(work: () => Promise<void>): Promise<string> {
      const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-2f-temp-'));
      tempRoots.push(tempRoot);
      // Spy on the core module itself: the `import * as os` namespace only
      // exposes non-configurable getters onto it.
      const tmp = jest
        .spyOn(jest.requireActual<typeof os>('os'), 'tmpdir')
        .mockReturnValue(tempRoot);
      try {
        await work();
      } finally {
        tmp.mockRestore();
      }
      return tempRoot;
    }
    const tempRoots: string[] = [];
    afterEach(() => {
      for (const root of tempRoots.splice(0)) {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });

    function expectSpooledUnderTempOnly(tempRoot: string): void {
      expect(onlySpoolFile(tempRoot)).toBe(JSON.stringify(payload));
      expect(fs.existsSync(path.join(outside, '.ptah'))).toBe(false);
      expect(fs.existsSync(spoolDir(hostRoot))).toBe(false);
    }

    it('spools under the declared root when it is a known folder', async () => {
      await callWithDeclaredRoot(hostRoot);

      expect(onlySpoolFile(hostRoot)).toBe(JSON.stringify(payload));
    });

    it('spools under the first known folder when the caller declares no root', async () => {
      await callTool('ptah_project_detect_monorepo', {}, oversizedDeps(), {
        _callerWorkspaceRoot: undefined,
      });

      expect(onlySpoolFile(hostRoot)).toBe(JSON.stringify(payload));
    });

    it('ignores an unknown absolute declared root, and spools under the system temp directory, not the known folder', async () => {
      const tempRoot = await withTempRoot(() => callWithDeclaredRoot(outside));

      expectSpooledUnderTempOnly(tempRoot);
    });

    it('ignores a declared root whose parent segments leave the known folder, and spools under the system temp directory', async () => {
      const declared = [hostRoot, '..', path.basename(outside)].join(path.sep);

      const tempRoot = await withTempRoot(() => callWithDeclaredRoot(declared));

      expectSpooledUnderTempOnly(tempRoot);
    });

    it('does not trust a subfolder of a known folder, and spools under the system temp directory', async () => {
      const sub = path.join(hostRoot, 'sub');
      fs.mkdirSync(sub);

      const tempRoot = await withTempRoot(() => callWithDeclaredRoot(sub));

      expect(fs.existsSync(path.join(sub, '.ptah'))).toBe(false);
      expectSpooledUnderTempOnly(tempRoot);
    });

    it('does not trust a junction/symlink under a known folder that points outside it', async () => {
      const link = path.join(hostRoot, 'link');
      try {
        fs.symlinkSync(
          outside,
          link,
          process.platform === 'win32' ? 'junction' : 'dir',
        );
      } catch (error: unknown) {
        // Skipped only when the OS refuses to create the link.
        console.warn(
          `skipping junction case: link creation refused (${String(error)})`,
        );
        return;
      }

      const tempRoot = await withTempRoot(() => callWithDeclaredRoot(link));

      expectSpooledUnderTempOnly(tempRoot);
    });

    it('never spools to (or touches) a declared UNC share the host does not know', async () => {
      const realpath = jest.spyOn(fs.promises, 'realpath');
      try {
        const tempRoot = await withTempRoot(async () => {
          await callWithDeclaredRoot('\\\\server\\share');
          await callWithDeclaredRoot('\\\\?\\UNC\\server\\share');
        });

        expect(fs.existsSync(spoolDir(hostRoot))).toBe(false);
        const files = fs
          .readdirSync(spoolDir(tempRoot))
          .filter((n) => n !== '.gitignore');
        expect(files).toHaveLength(2);
        for (const [arg] of realpath.mock.calls) {
          expect(String(arg)).not.toMatch(/server/);
        }
      } finally {
        realpath.mockRestore();
      }
    });

    it('falls back to the system temp directory when the host has no open folder', async () => {
      // Spy on the core module itself: the `import * as os` namespace only
      // exposes non-configurable getters onto it.
      const tmp = jest
        .spyOn(jest.requireActual<typeof os>('os'), 'tmpdir')
        .mockReturnValue(outside);
      try {
        await callWithDeclaredRoot(
          hostRoot,
          oversizedDeps({ workspaceProvider: knownFolders() }),
        );
      } finally {
        tmp.mockRestore();
      }

      expect(onlySpoolFile(outside)).toBe(JSON.stringify(payload));
      expect(fs.existsSync(spoolDir(hostRoot))).toBe(false);
    });

    it('logs a throwing workspace provider at warn and still spools under the system temp directory', async () => {
      const logger = createMockLogger();
      const tmp = jest
        .spyOn(jest.requireActual<typeof os>('os'), 'tmpdir')
        .mockReturnValue(outside);
      try {
        await callWithDeclaredRoot(
          hostRoot,
          oversizedDeps({
            logger: asLogger(logger),
            workspaceProvider: {
              getWorkspaceFolders: () => {
                throw new Error('provider down');
              },
            },
          }),
        );
      } finally {
        tmp.mockRestore();
      }

      expect(onlySpoolFile(outside)).toBe(JSON.stringify(payload));
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('workspace provider failed'),
        'CodeExecutionMCP',
      );
    });

    it('never logs the workspace provider error text', async () => {
      const logger = createMockLogger();
      const tmp = jest
        .spyOn(jest.requireActual<typeof os>('os'), 'tmpdir')
        .mockReturnValue(outside);
      try {
        await callWithDeclaredRoot(
          hostRoot,
          oversizedDeps({
            logger: asLogger(logger),
            workspaceProvider: {
              getWorkspaceFolders: () => {
                throw new Error('D:/private/secret-token');
              },
            },
          }),
        );
      } finally {
        tmp.mockRestore();
      }

      const logged = JSON.stringify(
        Object.values(logger).flatMap((fn) =>
          jest.isMockFunction(fn) ? fn.mock.calls : [],
        ),
      );
      expect(logged).not.toContain('secret-token');
    });

    it('still spools under the system temp directory when the warn log throws', async () => {
      const logger = createMockLogger();
      logger.warn.mockImplementation(() => {
        throw new Error('logger down');
      });
      const tmp = jest
        .spyOn(jest.requireActual<typeof os>('os'), 'tmpdir')
        .mockReturnValue(outside);
      try {
        await callWithDeclaredRoot(
          hostRoot,
          oversizedDeps({
            logger: asLogger(logger),
            workspaceProvider: {
              getWorkspaceFolders: () => {
                throw new Error('provider down');
              },
            },
          }),
        );
      } finally {
        tmp.mockRestore();
      }

      expect(onlySpoolFile(outside)).toBe(JSON.stringify(payload));
    });

    it('uses a declared root that canonicalizes to a known folder, as the host recorded it', async () => {
      const deps = oversizedDeps({
        workspaceProvider: knownFolders(hostRoot, spoolRoot),
      });
      const declared = [spoolRoot, 'sub', '..'].join(path.sep) + path.sep;

      await callWithDeclaredRoot(
        process.platform === 'win32' ? declared.toUpperCase() : declared,
        deps,
      );

      expect(onlySpoolFile(spoolRoot)).toBe(JSON.stringify(payload));
      expect(fs.existsSync(spoolDir(hostRoot))).toBe(false);
    });

    (process.platform === 'win32' ? it : it.skip)(
      'matches the \\\\?\\ extended-length spelling of a known folder (win32 only)',
      async () => {
        const deps = oversizedDeps({
          workspaceProvider: knownFolders(hostRoot, spoolRoot),
        });

        await callWithDeclaredRoot(`\\\\?\\${spoolRoot}`, deps);

        expect(onlySpoolFile(spoolRoot)).toBe(JSON.stringify(payload));
        expect(fs.existsSync(spoolDir(hostRoot))).toBe(false);
      },
    );
  });

  // Review F2: approval_prompt is a machine-control response read by the
  // permission machinery — never reduced, and it declares no ceiling.
  it('returns an oversized approval_prompt input whole and does not declare a result ceiling for it', async () => {
    const input = { command: 'y'.repeat(50_000) };
    const res = await callTool(
      'approval_prompt',
      { tool_name: 'Bash', input },
      buildDeps({ webviewManager: undefined }),
    );

    expect(textOf(res)).toBe(
      JSON.stringify({ behavior: 'allow', updatedInput: input }),
    );
    expect(fs.existsSync(spoolDir())).toBe(false);

    const list = await handleMCPRequest(
      makeRequest({ id: 'approval-list', method: 'tools/list' }),
      buildDeps(),
    );
    const approval = (
      list.result as {
        tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
      }
    ).tools.find((tool) => tool.name === 'approval_prompt');
    expect(approval).toBeDefined();
    expect(approval?._meta?.['anthropic/maxResultSizeChars']).toBeUndefined();
  });

  // Review F2: in the mixed screenshot response only the text block is
  // budgeted; the image block stays byte-identical.
  it('budgets the screenshot text block and leaves its image block byte-identical', async () => {
    const data = 'B'.repeat(40_000);
    const filePath = `/shots/${'x'.repeat(20_000)}.png`;
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        browser: {
          screenshot: jest
            .fn()
            .mockResolvedValue({ data, format: 'png', filePath }),
        } as unknown as PtahAPI['browser'],
      }),
    });

    const res = await callTool('ptah_browser_screenshot', {}, deps);

    const content = (
      res.result as {
        content: Array<{ type: string; data?: string; text?: string }>;
      }
    ).content;
    expect(content).toHaveLength(2);
    expect(content[0]).toEqual({ type: 'image', data, mimeType: 'image/png' });
    const caption = content[1].text ?? '';
    expect(caption.length).toBeLessThanOrEqual(
      DEFAULT_TOOL_RESULT_BUDGET_CHARS,
    );
    expect(caption).toContain('full output: ');
    expect(onlySpoolFile()).toContain(filePath);
  });

  // TASK_2026_559 Batch 17 (User Decision 3): the transcript callback gets a
  // one-line summary, not a second copy of the base64 image.
  describe('ptah_browser_screenshot transcript summary and default format', () => {
    function screenshotDeps(
      screenshot: jest.Mock,
      onToolResult: jest.Mock,
    ): ProtocolHandlerDependencies {
      return buildDeps({
        onToolResult,
        ptahAPI: buildPtahAPIStub({
          browser: { screenshot } as unknown as PtahAPI['browser'],
          workspace: {
            getInfo: jest.fn().mockResolvedValue({ path: spoolRoot }),
          } as unknown as PtahAPI['workspace'],
        }),
      });
    }

    it('hands onToolResult a short summary with no base64 while the image stays inline', async () => {
      const data = 'Q'.repeat(40_000);
      const screenshot = jest.fn().mockResolvedValue({ data, format: 'jpeg' });
      const onToolResult = jest.fn();

      const res = await callTool(
        'ptah_browser_screenshot',
        {},
        screenshotDeps(screenshot, onToolResult),
      );

      expect(onToolResult).toHaveBeenCalledTimes(1);
      const [, text, isError] = onToolResult.mock.calls[0];
      expect(isError).toBe(false);
      expect(text).not.toContain('QQQQ');
      expect(text.length).toBeLessThan(300);
      expect(text).not.toContain('\n');
      expect(text).toBe('Screenshot captured (jpeg, ~29KB)');
      const content = (
        res.result as { content: Array<{ type: string; data?: string }> }
      ).content;
      expect(content[0]).toEqual({
        type: 'image',
        data,
        mimeType: 'image/jpeg',
      });
    });

    it('takes the format of a saveTo extension when no format is given, and names the saved path', async () => {
      const screenshot = jest
        .fn()
        .mockResolvedValue({ data: 'iVBORw0K', format: 'png' });
      const onToolResult = jest.fn();

      await callTool(
        'ptah_browser_screenshot',
        { saveTo: 'home.png' },
        screenshotDeps(screenshot, onToolResult),
      );

      expect(screenshot).toHaveBeenCalledWith({
        format: 'png',
        quality: undefined,
        fullPage: undefined,
      });
      const savedPath = path.join(
        spoolRoot,
        '.ptah',
        'screenshots',
        'home.png',
      );
      expect(fs.existsSync(savedPath)).toBe(true);
      const text = onToolResult.mock.calls[0][1] as string;
      expect(text).toBe(
        `Screenshot captured (png, ~0KB) | Saved to: ${savedPath}`,
      );
    });

    // Batch 17 r1 S1: a png picked by the saveTo extension ignores quality.
    it('captures a saveTo png even with a quality png cannot use', async () => {
      const capture = jest
        .fn()
        .mockResolvedValue({ data: 'iVBORw0K', format: 'png' });
      const capabilities: IBrowserCapabilities = {
        configureSession: jest.fn(),
        navigate: jest.fn(),
        screenshot: capture,
        evaluate: jest.fn(),
        click: jest.fn(),
        type: jest.fn(),
        getContent: jest.fn(),
        getNetworkRequests: jest.fn(),
        close: jest.fn(),
        status: jest.fn(),
        isConnected: jest.fn(),
        startRecording: jest.fn(),
        stopRecording: jest.fn(),
      };
      const browser = buildBrowserNamespace({ capabilities });
      const onToolResult = jest.fn();

      const res = await callTool(
        'ptah_browser_screenshot',
        { saveTo: 'home.png', quality: 50.5 },
        buildDeps({
          onToolResult,
          ptahAPI: buildPtahAPIStub({
            browser,
            workspace: {
              getInfo: jest.fn().mockResolvedValue({ path: spoolRoot }),
            } as unknown as PtahAPI['workspace'],
          }),
        }),
      );

      expect(capture).toHaveBeenCalledWith({
        format: 'png',
        quality: undefined,
        fullPage: undefined,
      });
      const content = (
        res.result as { content: Array<{ type: string; mimeType?: string }> }
      ).content;
      expect(content[0].mimeType).toBe('image/png');
    });

    // Batch 17 r1 M1: the transcript summary stays one line under 300 chars
    // whatever the saved path; the response caption keeps the full path.
    it('bounds a long saved path in the transcript summary and keeps the file name', async () => {
      const filePath = `/shots/${'nested/'.repeat(45)}shot.jpg`;
      const screenshot = jest
        .fn()
        .mockResolvedValue({ data: 'AAAA', format: 'jpeg', filePath });
      const onToolResult = jest.fn();

      const res = await callTool(
        'ptah_browser_screenshot',
        {},
        screenshotDeps(screenshot, onToolResult),
      );

      const text = onToolResult.mock.calls[0][1] as string;
      expect(text.length).toBeLessThan(300);
      expect(text).toMatch(
        /^Screenshot captured \(jpeg, ~0KB\) \| Saved to: \/shots\/nested\/.*….*\/shot\.jpg$/,
      );
      const caption = (res.result as { content: Array<{ text?: string }> })
        .content[1].text;
      expect(caption).toContain(filePath);
    });

    it('keeps the transcript summary on one line when the saved path has line breaks', async () => {
      const screenshot = jest.fn().mockResolvedValue({
        data: 'AAAA',
        format: 'jpeg',
        filePath: '/shots/a\nb\r\tc.jpg',
      });
      const onToolResult = jest.fn();

      await callTool(
        'ptah_browser_screenshot',
        {},
        screenshotDeps(screenshot, onToolResult),
      );

      expect(onToolResult.mock.calls[0][1]).toBe(
        'Screenshot captured (jpeg, ~0KB) | Saved to: /shots/a?b??c.jpg',
      );
    });

    it('bounds the transcript summary even when the file name alone is too long', async () => {
      const filePath = `/shots/${'n'.repeat(400)}.jpg`;
      const screenshot = jest
        .fn()
        .mockResolvedValue({ data: 'AAAA', format: 'jpeg', filePath });
      const onToolResult = jest.fn();

      await callTool(
        'ptah_browser_screenshot',
        {},
        screenshotDeps(screenshot, onToolResult),
      );

      const text = onToolResult.mock.calls[0][1] as string;
      expect(text.length).toBeLessThan(300);
      expect(text).toContain('…');
      expect(text.endsWith('nnn.jpg')).toBe(true);
    });

    it.each([
      ['shot.jpg', 'jpeg'],
      ['shot.JPEG', 'jpeg'],
      ['shot.webp', 'webp'],
      ['shot', undefined],
      ['shot.bmp', undefined],
    ])(
      'maps saveTo %p to format %p when no format is given',
      async (saveTo, expected) => {
        const screenshot = jest
          .fn()
          .mockResolvedValue({ data: 'AAAA', format: expected ?? 'jpeg' });

        await callTool(
          'ptah_browser_screenshot',
          { saveTo },
          screenshotDeps(screenshot, jest.fn()),
        );

        expect(screenshot.mock.calls[0][0].format).toBe(expected);
      },
    );

    it('keeps the image and captions the reason when saveTo leaves .ptah/screenshots', async () => {
      const target = path.join(spoolRoot, 'escaped.png');
      const onToolResult = jest.fn();

      const res = await callTool(
        'ptah_browser_screenshot',
        { saveTo: target },
        screenshotDeps(
          jest.fn().mockResolvedValue({ data: 'iVBORw0K', format: 'png' }),
          onToolResult,
        ),
      );

      const content = (
        res.result as {
          content: Array<{ type: string; data?: string; text?: string }>;
        }
      ).content;
      expect(content[0].data).toBe('iVBORw0K');
      expect(content[1].text).toBe(
        'Screenshot captured (png, ~0KB) | Not saved: the path is outside .ptah/screenshots',
      );
      expect(onToolResult.mock.calls[0][1]).toContain('Not saved: ');
      expect(fs.existsSync(target)).toBe(false);
    });

    it('honours an explicit format over the saveTo extension', async () => {
      const screenshot = jest
        .fn()
        .mockResolvedValue({ data: 'AAAA', format: 'png' });

      await callTool(
        'ptah_browser_screenshot',
        { format: 'png', saveTo: 'shot.jpg' },
        screenshotDeps(screenshot, jest.fn()),
      );

      expect(screenshot.mock.calls[0][0].format).toBe('png');
    });

    it('leaves the error path unchanged', async () => {
      const screenshot = jest
        .fn()
        .mockResolvedValue({ data: '', format: 'jpeg', error: 'no page' });
      const onToolResult = jest.fn();

      const res = await callTool(
        'ptah_browser_screenshot',
        {},
        screenshotDeps(screenshot, onToolResult),
      );

      const text = textOf(res);
      expect(text).toContain('Screenshot Failed');
      expect(text).toContain('no page');
      expect(onToolResult).toHaveBeenCalledWith(
        'budget-ptah_browser_screenshot',
        text,
        false,
      );
    });

    it('states the jpeg / quality 60 default in the tool description', () => {
      const tool = buildBrowserScreenshotTool();
      const props = tool.inputSchema.properties as Record<
        string,
        { description: string }
      >;
      expect(tool.description).toContain('jpeg at quality 60');
      expect(props['format'].description).toBe(
        'Image format (default: "jpeg")',
      );
      expect(props['quality'].description).toContain('(default: 60)');
    });
  });

  // Review F3: a throwing observer never replaces the outcome it observes.
  it('keeps a screenshot success (with its image) when the transcript callback throws', async () => {
    const data = 'C'.repeat(1_000);
    const deps = buildDeps({
      onToolResult: () => {
        throw new Error('observer failed');
      },
      ptahAPI: buildPtahAPIStub({
        browser: {
          screenshot: jest.fn().mockResolvedValue({ data, format: 'png' }),
        } as unknown as PtahAPI['browser'],
      }),
    });

    const res = await callTool('ptah_browser_screenshot', {}, deps);

    const result = res.result as {
      content: Array<{ type: string; data?: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBeUndefined();
    expect(result.content[0]).toEqual({
      type: 'image',
      data,
      mimeType: 'image/png',
    });
  });

  it('keeps the actionable execute_code error when the transcript callback throws', async () => {
    const deps = buildDeps({
      onToolResult: () => {
        throw new Error('observer failed');
      },
    });

    const res = await callTool(
      'execute_code',
      { code: 'return new Promise(() => undefined);', timeout: 50 },
      deps,
    );

    expect(res.error).toBeUndefined();
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Execution timeout (50ms)');
    expect(result.content[0].text).toContain(
      'Try breaking the operation into smaller steps',
    );
    expect(result.content[0].text).not.toContain('observer failed');
  });

  // TASK_2026_559 Batch 11b (r1 Minor): the ptah_search_files truncation
  // notice precedes the list so the budget cannot drop it. Pinned through
  // both oversized sizes. Review r4 R4-03: below the outline cap the Markdown
  // outline keeps the header and the notice (the list does not fit whole),
  // and the rest of the window is a labelled prefix that keeps the first
  // files; above the cap the plain prefix cut keeps both.
  it.each([
    [
      'the outline plus a labelled prefix below the outline cap',
      1_000,
      /^\[reduced: markdown-outline\+prefix /m,
    ],
    [
      'a prefix cut above the outline cap',
      10_000,
      /^\[reduced: \S+ — partial, cut /m,
    ],
  ])(
    'keeps the search_files truncation notice through %s (%i files over the limit)',
    async (_path, limit, trailer) => {
      const matched = Array.from(
        { length: limit + 1 },
        (_, i) => `libs/group-${i % 9}/src/lib/file-${i}.service.ts`,
      );
      const findFiles = jest.fn().mockResolvedValue(matched);
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          search: { findFiles } as unknown as PtahAPI['search'],
        }),
      });

      const text = textOf(
        await callTool(
          'ptah_search_files',
          { pattern: '**/*.ts', limit },
          deps,
        ),
      );

      const raw = formatSearchFiles(matched.slice(0, limit), true);
      expect(raw.length).toBeGreaterThan(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
      expectWithinDefaultBudget(text);
      expect(text).toContain(
        `Found: more than ${limit} files (showing first ${limit}; narrow the pattern or raise limit)`,
      );
      expect(text).toMatch(trailer);
      // The first file rows survive, in order, not only the notice.
      expect(text).toContain(
        '1. libs/group-0/src/lib/file-0.service.ts\n 2. libs/group-1/src/lib/file-1.service.ts',
      );
      expect(onlySpoolFile()).toBe(raw);
    },
  );

  // Review r4 R4-03 counterexample A, through the real handler: a long prose
  // summary followed by a late heading and a short answer. The outline keeps
  // the late heading and answer; the labelled prefix keeps the start of the
  // summary. Neither is traded for the other.
  it('ptah_web_search: a late heading and its answer after a long prose summary survive, next to the start of the summary', async () => {
    const sentence =
      'The providers agreed on the retry budget and the cache policy for the rollout. ';
    const prose = `MARK-SUMMARY-FRONT ${sentence.repeat(250)}`.trimEnd();
    const summary = `${prose}\n\n## CRITICAL-LATE-HEADING\n\nCRITICAL-ANSWER: use the second provider.`;
    const result = {
      query: 'rollout policy',
      summary,
      providers: ['serper'],
      status: 'ok',
      durationMs: 10,
      results: [],
      resultCount: 0,
      outcomes: [
        { provider: 'serper', status: 'ok', durationMs: 10, resultCount: 0 },
      ],
    };
    const search = jest.fn().mockResolvedValue(result);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        webSearch: { search } as unknown as PtahAPI['webSearch'],
      }),
    });

    const res = await callTool(
      'ptah_web_search',
      { query: 'rollout policy' },
      deps,
    );

    expect((res.result as { isError?: boolean }).isError).toBeUndefined();
    const text = textOf(res);
    const raw = formatWebSearch(result);
    expect(raw.length).toBeGreaterThan(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
    expectWithinDefaultBudget(text);
    expect(text).toContain('## CRITICAL-LATE-HEADING');
    expect(text).toContain('CRITICAL-ANSWER: use the second provider.');
    expect(text).toContain('MARK-SUMMARY-FRONT');
    expect(text).toMatch(/\n\n\[reduced: markdown-outline\+prefix /);
    expect(onlySpoolFile()).toBe(raw);
  });
});

// ---------------------------------------------------------------------------
// tools/list — result budget declaration (TASK_2026_559 Task 2f.2)
// ---------------------------------------------------------------------------

describe('protocol-handlers › tools/list maxResultSizeChars (TASK_2026_559 2f.2)', () => {
  const ALL_CAPABILITIES: Partial<ProtocolHandlerDependencies> = {
    hasIDECapabilities: true,
    hasSqliteLayer: true,
  };

  async function listResult(
    overrides: Partial<ProtocolHandlerDependencies> = ALL_CAPABILITIES,
  ): Promise<{
    tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
  }> {
    const res = await handleMCPRequest(
      makeRequest({ id: 'budget-list', method: 'tools/list' }),
      buildDeps(overrides),
    );
    return res.result as {
      tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
    };
  }

  it('declares every listed tool except approval_prompt at its budget-table char ceiling', async () => {
    const { tools } = await listResult();

    expect(tools.length).toBeGreaterThan(50);
    for (const tool of tools) {
      expect(tool._meta?.['anthropic/maxResultSizeChars']).toBe(
        tool.name === 'approval_prompt'
          ? undefined
          : getToolResultBudget(tool.name).chars,
      );
    }
    const byName = new Map(tools.map((tool) => [tool.name, tool]));
    expect(
      byName.get('ptah_browser_content')?._meta?.[
        'anthropic/maxResultSizeChars'
      ],
    ).toBe(32 * 1024 + 1024);
    expect(
      byName.get('ptah_search_files')?._meta?.['anthropic/maxResultSizeChars'],
    ).toBe(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
  });

  it('keeps the existing alwaysLoad key on eager tools', async () => {
    const { tools } = await listResult();
    const diagnostics = tools.find((t) => t.name === 'ptah_get_diagnostics');

    expect(diagnostics?._meta).toEqual({
      'anthropic/alwaysLoad': true,
      'anthropic/maxResultSizeChars': DEFAULT_TOOL_RESULT_BUDGET_CHARS,
    });
  });

  it('is byte-stable across two calls', async () => {
    for (const overrides of [{}, ALL_CAPABILITIES]) {
      const first = JSON.stringify(await listResult(overrides));
      const second = JSON.stringify(await listResult(overrides));
      expect(second).toBe(first);
    }
  });
});

// ---------------------------------------------------------------------------
// Caller identity — tools/list, tools/call context, telemetry (TASK_2026_559 Batch 3)
//
// Every caller kind gets the same tool list (User Decision 6: no per-caller
// narrowing), byte for byte, so the prompt cache holds across callers. The
// telemetry line carries the caller KIND only — never an id or a root.
// ---------------------------------------------------------------------------

describe('protocol-handlers › caller identity (TASK_2026_559 Batch 3)', () => {
  const WS_ROOT = 'D:\\projects\\caller-ws';

  /** The `_caller*` fields the HTTP handler stamps for each URL shape. */
  const CALLERS: ReadonlyArray<{
    kind: string;
    fields: Partial<MCPRequest>;
  }> = [
    {
      kind: 'agent',
      fields: {
        _callerAgentId: 'agent-secret-id',
        _callerWorkspaceRoot: WS_ROOT,
      },
    },
    {
      kind: 'session',
      fields: {
        _callerSessionId: 'session-secret-id',
        _callerWorkspaceRoot: WS_ROOT,
      },
    },
    { kind: 'workspace', fields: { _callerWorkspaceRoot: WS_ROOT } },
    { kind: 'anonymous', fields: {} },
  ];

  const LIST_CONFIGS: ReadonlyArray<Partial<ProtocolHandlerDependencies>> = [
    {},
    { hasIDECapabilities: true, hasSqliteLayer: true },
    { hasIDECapabilities: true, disabledMcpNamespaces: ['browser', 'git'] },
  ];

  async function listJson(
    fields: Partial<MCPRequest>,
    overrides: Partial<ProtocolHandlerDependencies>,
  ): Promise<string> {
    const res = await handleMCPRequest(
      makeRequest({ id: 'caller-list', method: 'tools/list', ...fields }),
      buildDeps(overrides),
    );
    expect(res.error).toBeUndefined();
    return JSON.stringify(res.result);
  }

  it('returns a byte-identical tools/list for all four caller kinds and across repeated calls', async () => {
    for (const overrides of LIST_CONFIGS) {
      const reference = await listJson({}, overrides);
      for (const { fields } of CALLERS) {
        expect(await listJson(fields, overrides)).toBe(reference);
        expect(await listJson(fields, overrides)).toBe(reference);
      }
    }
  });

  it('returns the same derived instructions from initialize for all four caller kinds (Batch 4)', async () => {
    const initialize = async (fields: Partial<MCPRequest>): Promise<string> => {
      const res = await handleMCPRequest(
        makeRequest({
          id: 'caller-init',
          method: 'initialize',
          params: { clientInfo: { name: 'codex-mcp-client', version: '1' } },
          ...fields,
        }),
        buildDeps(),
      );
      expect(res.error).toBeUndefined();
      return (res.result as { instructions: string }).instructions;
    };

    const reference = await initialize({});
    expect(reference).toBe(buildServerInstructions());
    expect(reference.length).toBeLessThanOrEqual(512);
    expect(reference.endsWith('ptah.help()')).toBe(true);
    for (const { fields } of CALLERS) {
      expect(await initialize(fields)).toBe(reference);
    }
  });

  it('gives a malformed caller (blank or non-string fields) the same list, not a different identity’s', async () => {
    const overrides = { hasIDECapabilities: true, hasSqliteLayer: true };
    const reference = await listJson({}, overrides);
    const malformed = [
      { _callerAgentId: '   ' },
      { _callerSessionId: '' },
      { _callerWorkspaceRoot: '\t' },
      { _callerAgentId: 7 } as unknown as Partial<MCPRequest>,
    ];

    for (const fields of malformed) {
      expect(await listJson(fields, overrides)).toBe(reference);
    }
  });

  it('gives the anonymous caller the full default set (no narrowing)', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'caller-anon', method: 'tools/list' }),
        buildDeps({ hasIDECapabilities: true, hasSqliteLayer: true }),
      ),
    );

    for (const name of [
      'ptah_workspace_analyze',
      'execute_code',
      'approval_prompt',
      'ptah_task_create',
      'ptah_lsp_references',
      'ptah_agent_spawn',
      'ptah_agent_report',
      'ptah_git_worktree_add',
      'ptah_json_validate',
      'ptah_browser_navigate',
      'ptah_harness_propose_config',
      'ptah_code_search_symbols',
      'ptah_code_reindex',
    ]) {
      expect(names).toContain(name);
    }
    expect(new Set(names).size).toBe(names.length);
  });

  it('binds the resolved agent id in the tools/call context beside the raw session and workspace fields', async () => {
    const seen: Array<Record<string, string | undefined>> = [];
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        tasks: {
          check: jest.fn(async () => {
            seen.push({
              agent: getCallerAgentId(),
              session: getCallerSessionId(),
              workspace: getCallerWorkspaceRoot(),
            });
            return { ok: true };
          }),
        },
      }),
    });
    const call = (fields: Partial<MCPRequest>): Promise<MCPResponse> =>
      handleMCPRequest(
        makeRequest({
          id: 'caller-ctx',
          method: 'tools/call',
          params: { name: 'ptah_task_check', arguments: {} },
          ...fields,
        }),
        deps,
      );

    await call({ _callerAgentId: 'agent-1', _callerWorkspaceRoot: WS_ROOT });
    await call({ _callerAgentId: '  ', _callerSessionId: 'tab-abc' });
    await call({});

    expect(seen).toEqual([
      { agent: 'agent-1', session: undefined, workspace: WS_ROOT },
      { agent: undefined, session: 'tab-abc', workspace: undefined },
      { agent: undefined, session: undefined, workspace: undefined },
    ]);
  });

  it('logs the caller kind on the telemetry line, and never a caller id or the declared root', async () => {
    for (const { kind, fields } of CALLERS) {
      const logger = createMockLogger();
      const deps = buildDeps({
        logger: asLogger(logger),
        ptahAPI: buildPtahAPIStub({
          tasks: { check: jest.fn().mockResolvedValue({ ok: true }) },
        }),
      });

      await handleMCPRequest(
        makeRequest({
          id: `caller-telemetry-${kind}`,
          method: 'tools/call',
          params: { name: 'ptah_task_check', arguments: {} },
          ...fields,
        }),
        deps,
      );

      const lines = logger.debug.mock.calls.filter(
        (call) => call[0] === '[MCP] tool result',
      );
      expect(lines).toHaveLength(1);
      expect(lines[0][2]).toMatchObject({
        tool: 'ptah_task_check',
        callerKind: kind,
        isError: false,
      });
      const everything = JSON.stringify([
        logger.debug.mock.calls,
        logger.info.mock.calls,
        logger.warn.mock.calls,
        logger.error.mock.calls,
      ]);
      expect(everything).not.toContain('agent-secret-id');
      expect(everything).not.toContain('session-secret-id');
      expect(everything).not.toContain('caller-ws');
    }
  });
});

// ---------------------------------------------------------------------------
// ptah_code_reindex and lazy index freshness (TASK_2026_559 Batch 6)
// ---------------------------------------------------------------------------

describe('protocol-handlers › ptah_code_reindex and index freshness (TASK_2026_559 Batch 6)', () => {
  function callTool(
    name: string,
    args: Record<string, unknown>,
    overrides: Partial<ProtocolHandlerDependencies> = {},
  ): Promise<MCPResponse> {
    return handleMCPRequest(
      makeRequest({
        id: `b6-${name}`,
        method: 'tools/call',
        params: { name, arguments: args },
      }),
      buildDeps(overrides),
    );
  }

  function resultOf(res: MCPResponse): { text: string; isError: boolean } {
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: result.content[0].text, isError: result.isError === true };
  }

  async function listNames(
    overrides: Partial<ProtocolHandlerDependencies> = {},
  ): Promise<string[]> {
    return listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'b6-list', method: 'tools/list' }),
        buildDeps(overrides),
      ),
    );
  }

  /** Lets fire-and-forget chains run. */
  async function flush(): Promise<void> {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }

  it('lists ptah_code_reindex right after ptah_code_search_symbols, under the code namespace only', async () => {
    const names = await listNames();
    const search = names.indexOf('ptah_code_search_symbols');
    expect(search).toBeGreaterThanOrEqual(0);
    expect(names[search + 1]).toBe('ptah_code_reindex');

    const otherGroupsOff = await listNames({
      hasIDECapabilities: true,
      disabledMcpNamespaces: [
        'ide',
        'agent',
        'git',
        'json',
        'browser',
        'harness',
      ],
    });
    expect(otherGroupsOff).toContain('ptah_code_reindex');

    expect(await listNames({ disabledMcpNamespaces: ['code'] })).not.toContain(
      'ptah_code_reindex',
    );
  });

  it('does not mark ptah_code_reindex eager, even with the SQLite layer', async () => {
    const res = await handleMCPRequest(
      makeRequest({ id: 'b6-eager', method: 'tools/list' }),
      buildDeps({ hasSqliteLayer: true, hasIDECapabilities: true }),
    );
    const tools = (
      res.result as {
        tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
      }
    ).tools;
    const tool = tools.find((t) => t.name === 'ptah_code_reindex');
    expect(tool).toBeDefined();
    expect(tool?._meta?.['anthropic/alwaysLoad']).toBeUndefined();
  });

  it('starts a full reindex and returns the started block', async () => {
    const reindex = jest.fn().mockResolvedValue({
      started: true,
      symbolCount: 0,
      indexAgeMs: null,
      reindexInFlight: true,
    });
    const res = await callTool(
      'ptah_code_reindex',
      {},
      { ptahAPI: buildPtahAPIStub({ code: { reindex } }) },
    );

    expect(reindex).toHaveBeenCalledWith({});
    const { text, isError } = resultOf(res);
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toEqual({
      started: true,
      symbolCount: 0,
      indexAgeMs: null,
      reindexInFlight: true,
    });
  });

  it('reindexes one absolute file and returns its stats', async () => {
    const file = path.resolve('/ws/src/auth.ts');
    const stats = {
      filesScanned: 1,
      symbolsIndexed: 3,
      errors: 0,
      durationMs: 9,
    };
    const reindex = jest.fn().mockResolvedValue(stats);
    const res = await callTool(
      'ptah_code_reindex',
      { filePath: file },
      { ptahAPI: buildPtahAPIStub({ code: { reindex } }) },
    );

    expect(reindex).toHaveBeenCalledWith({ filePath: file });
    expect(JSON.parse(resultOf(res).text)).toEqual(stats);
  });

  it('rejects a relative or non-string filePath without calling reindex', async () => {
    const reindex = jest.fn();
    for (const filePath of ['src/auth.ts', 42, '']) {
      const res = await callTool(
        'ptah_code_reindex',
        { filePath },
        { ptahAPI: buildPtahAPIStub({ code: { reindex } }) },
      );
      expect(resultOf(res).isError).toBe(true);
    }
    expect(reindex).not.toHaveBeenCalled();
  });

  it('returns a graceful error result where there is no indexer (VS Code)', async () => {
    const code = buildCodeNamespace({
      getMemorySearch: () => undefined,
      getSymbolIndexer: () => undefined,
      getWorkspaceRoot: () => '/ws',
      getHostWorkspaceRoots: () => ['/ws'],
      logger: { warn: jest.fn() },
    });
    const res = await callTool(
      'ptah_code_reindex',
      {},
      { ptahAPI: buildPtahAPIStub({ code }) },
    );

    const { text, isError } = resultOf(res);
    expect(isError).toBe(true);
    expect(text).toContain('CodeSymbolIndexer not available');
  });

  it('returns an error result when the code namespace is absent', async () => {
    const res = await callTool('ptah_code_reindex', {});
    expect(resultOf(res).isError).toBe(true);
  });

  it.each([
    ['includeCoverage returns the index block as JSON', true],
    ['the default text form names the index in one header line', false],
  ])(
    'ptah_code_search_symbols runs the freshness check; %s',
    async (_label, includeCoverage) => {
      let indexing = false;
      const indexWorkspace = jest.fn(() => {
        indexing = true;
        return new Promise<never>(() => undefined);
      });
      const isIndexing = jest.fn(() => indexing);
      const reader: ICodeSymbolReader = {
        searchSymbols: jest
          .fn()
          .mockResolvedValue({ hits: [], bm25Only: false }),
        getIndexFreshness: jest
          .fn()
          .mockResolvedValue({ symbolCount: 0, newestUpdatedAt: null }),
      };
      const code = buildCodeNamespace({
        getCodeSymbolSearch: () => reader,
        getMemorySearch: () => undefined,
        getSymbolIndexer: () =>
          ({ indexWorkspace, isIndexing }) as unknown as CodeSymbolIndexer,
        getWorkspaceRoot: () => '/ws',
        getHostWorkspaceRoots: () => ['/ws'],
        logger: { warn: jest.fn() },
      });

      const res = await callTool(
        'ptah_code_search_symbols',
        { query: 'login', ...(includeCoverage ? { includeCoverage } : {}) },
        { ptahAPI: buildPtahAPIStub({ code }) },
      );
      await flush();

      expect(reader.getIndexFreshness).toHaveBeenCalledWith('/ws');
      expect(indexWorkspace).toHaveBeenCalledWith('/ws', {
        userInitiated: false,
      });
      if (includeCoverage) {
        const body = JSON.parse(resultOf(res).text) as { index: unknown };
        expect(body.index).toEqual({
          symbolCount: 0,
          indexAgeMs: null,
          reindexStarted: true,
          reindexInFlight: true,
        });
      } else {
        const text = resultOf(res).text;
        expect(text).toContain('index 0 symbols');
        expect(text).toContain('reindex started');
        expect(text).toContain('No symbols found.');
        expect(text).not.toContain('supportedLanguages');
      }
    },
  );
});

describe('protocol-handlers › ptah_get_symbol_index paging (TASK_2026_559 Batch 9)', () => {
  /** A worktree-length root, so entry paths are as long as on this repo (135 chars on average). */
  const ROOT =
    'D:/projects/ptah-extension/.claude-worktrees/task-559-mcp-tool-contract';
  /** Symbols per file, cycled: median 1, 90th percentile 8, as on this repo's own index. */
  const SYMBOL_COUNTS = [1, 1, 1, 2, 1, 3, 1, 8, 1, 2];

  let spoolRoot: string;

  beforeEach(() => {
    spoolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-b9-'));
  });

  afterEach(() => {
    fs.rmSync(spoolRoot, { recursive: true, force: true });
  });

  /** A 2,655-file index (the audited size), inserted out of path order. */
  function auditSizedIndex(): SymbolIndexEntry[] {
    return Array.from({ length: 2_655 }, (_, i) => {
      const n = 2_654 - i;
      const id = String(n).padStart(4, '0');
      return {
        file: `${ROOT}/libs/backend/library-${n % 23}/src/lib/feature-${n % 7}/component-${id}.service.ts`,
        symbols: Array.from(
          { length: SYMBOL_COUNTS[n % SYMBOL_COUNTS.length] },
          (_, s) => `ComponentService${id}Export${s}`,
        ),
      };
    });
  }

  type SymbolIndexDependencies = PtahAPI['dependencies'] & {
    getSymbolIndex: jest.Mock;
    getGraphCoverage: jest.Mock;
  };

  function dependenciesOver(
    entries: SymbolIndexEntry[],
    coverage?: { graphedFiles: number; discoveredFiles: number },
  ): SymbolIndexDependencies {
    return {
      isBuilt: jest.fn().mockResolvedValue(true),
      getSymbolIndex: jest.fn(
        async (_root: string | undefined, query: ParsedSymbolIndexQuery) =>
          pageSymbolIndex(entries, query, ROOT),
      ),
      getGraphCoverage: jest
        .fn()
        .mockResolvedValue({ ...coverage, coverage: CLEAN_GRAPH_COVERAGE }),
    } as unknown as SymbolIndexDependencies;
  }

  function callTool(
    args: Record<string, unknown>,
    dependencies: PtahAPI['dependencies'],
    getInfo: jest.Mock = jest.fn().mockResolvedValue({ path: ROOT }),
  ): Promise<MCPResponse> {
    return handleMCPRequest(
      makeRequest({
        id: 'b9-symbol-index',
        method: 'tools/call',
        params: { name: 'ptah_get_symbol_index', arguments: args },
        _callerWorkspaceRoot: spoolRoot,
      }),
      buildDeps({
        workspaceProvider: knownFolders(spoolRoot),
        ptahAPI: buildPtahAPIStub({
          workspace: { getInfo } as unknown as PtahAPI['workspace'],
          dependencies,
        }),
      }),
    );
  }

  function resultOf(res: MCPResponse): { text: string; isError: boolean } {
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: result.content[0].text, isError: result.isError === true };
  }

  interface PageBody {
    count: number;
    total: number;
    offset: number;
    nextOffset?: number;
    files: SymbolIndexEntry[];
  }

  it('keeps a default call on a 2,655-file index within both budget limits, whole and unreduced', async () => {
    const { text, isError } = resultOf(
      await callTool({}, dependenciesOver(auditSizedIndex())),
    );

    expect(isError).toBe(false);
    expect(text.length).toBeLessThanOrEqual(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
    expect(countTokensPiecewise(text)).toBeLessThanOrEqual(
      DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
    );
    expect(text).not.toContain('[reduced:');
    const body = JSON.parse(text) as PageBody;
    expect(body.count).toBe(SYMBOL_INDEX_DEFAULT_LIMIT);
    expect(body.total).toBe(2_655);
    expect(body.offset).toBe(0);
    expect(body.nextOffset).toBe(SYMBOL_INDEX_DEFAULT_LIMIT);
    const files = body.files.map((entry) => entry.file);
    expect(files).toEqual([...files].sort());
  });

  it('passes the defaults to the namespace when the tool gets no arguments', async () => {
    const dependencies = dependenciesOver(auditSizedIndex());
    await callTool({}, dependencies);
    expect(dependencies.getSymbolIndex).toHaveBeenCalledWith(undefined, {
      limit: SYMBOL_INDEX_DEFAULT_LIMIT,
      offset: 0,
    });
  });

  it('passes a normalised prefix, the limit and the offset to the namespace', async () => {
    const dependencies = dependenciesOver(auditSizedIndex());
    await callTool(
      { pathPrefix: '.\\libs\\backend\\\\library-1\\', limit: 5, offset: 10 },
      dependencies,
    );
    expect(dependencies.getSymbolIndex).toHaveBeenCalledWith(undefined, {
      pathPrefix: 'libs/backend/library-1/',
      limit: 5,
      offset: 10,
    });
  });

  it('ends a page early at the budget, with count and nextOffset recomputed, so paging continues where it stopped', async () => {
    const heavy = Array.from({ length: 100 }, (_, i) => ({
      file: `${ROOT}/libs/heavy/file-${String(i).padStart(3, '0')}.ts`,
      symbols: Array.from({ length: 40 }, (_, s) => `HeavyExport${i}x${s}`),
    }));
    const dependencies = dependenciesOver(heavy);

    const firstText = resultOf(
      await callTool({ limit: 50 }, dependencies),
    ).text;
    expect(firstText).not.toContain('[reduced:');
    const first = JSON.parse(firstText) as PageBody;
    expect(first.count).toBeGreaterThanOrEqual(1);
    expect(first.count).toBeLessThan(50);
    expect(first.files).toHaveLength(first.count);
    expect(first.nextOffset).toBe(first.count);
    expect(first.total).toBe(100);

    const secondText = resultOf(
      await callTool({ limit: 50, offset: first.nextOffset }, dependencies),
    ).text;
    expect(secondText.length).toBeLessThanOrEqual(
      DEFAULT_TOOL_RESULT_BUDGET_CHARS,
    );
    const second = JSON.parse(secondText) as PageBody;
    expect(second.offset).toBe(first.nextOffset);
    expect(second.files[0].file).toBe(heavy[first.count].file);
  });

  // Batch 9 revision round 1 (review F1): a file whose entry alone is over the
  // budget no longer reaches the budget's cut, which made the page invalid JSON.
  interface OversizedBody {
    file: string;
    symbolCount: number;
    truncated: true;
    symbolsFile?: string;
    symbolsFileError?: string;
    symbols: string[];
  }

  const hugeEntry = (name: string): SymbolIndexEntry => ({
    file: `${ROOT}/libs/huge/${name}.ts`,
    symbols: Array.from({ length: 1_500 }, (_, s) => `HugeExport${s}`),
  });

  /** A page's text, asserted to be one unreduced, in-budget JSON value. */
  function parsedPage(text: string): PageBody {
    expect(text).not.toContain('[reduced:');
    expect(text.length).toBeLessThanOrEqual(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
    expect(countTokensPiecewise(text)).toBeLessThanOrEqual(
      DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
    );
    return JSON.parse(text) as PageBody;
  }

  /** Every page from offset 0 until nextOffset is absent. */
  async function allPages(
    dependencies: PtahAPI['dependencies'],
  ): Promise<PageBody[]> {
    const pages: PageBody[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined && pages.length < 50) {
      const page = parsedPage(
        resultOf(await callTool({ offset }, dependencies)).text,
      );
      pages.push(page);
      offset = page.nextOffset;
    }
    return pages;
  }

  it('returns an oversized entry in the middle as valid JSON, and paging continues past it with its symbols recoverable', async () => {
    const entries = [
      { file: `${ROOT}/libs/huge/a-before.ts`, symbols: ['Before'] },
      hugeEntry('m-middle'),
      { file: `${ROOT}/libs/huge/z-after.ts`, symbols: ['After'] },
    ];
    const pages = await allPages(dependenciesOver(entries));

    // Every file is visited once, in order.
    expect(pages.flatMap((page) => page.files.map((f) => f.file))).toEqual(
      entries.map((entry) => entry.file),
    );
    const withHuge = pages.find((page) =>
      page.files.some((f) => f.file === entries[1].file),
    ) as PageBody;
    expect(withHuge.count).toBe(1);
    expect(withHuge.files).toHaveLength(1);
    expect(withHuge.nextOffset).toBe(withHuge.offset + 1);
    const huge = withHuge.files[0] as unknown as OversizedBody;
    expect(huge.truncated).toBe(true);
    expect(huge.symbolCount).toBe(1_500);
    expect(huge.symbols.length).toBeGreaterThan(0);
    expect(huge.symbols.length).toBeLessThan(1_500);
    expect(huge.symbols).toEqual(
      entries[1].symbols.slice(0, huge.symbols.length),
    );
    expect(huge.symbolsFileError).toBeUndefined();

    // The whole entry is recoverable from the named file, under the spool root.
    const symbolsFile = huge.symbolsFile as string;
    expect(path.resolve(symbolsFile).startsWith(path.resolve(spoolRoot))).toBe(
      true,
    );
    expect(JSON.parse(fs.readFileSync(symbolsFile, 'utf8'))).toEqual(
      entries[1],
    );
  });

  it('returns an oversized final entry as valid JSON with no nextOffset, its symbols recoverable', async () => {
    const entries = [
      { file: `${ROOT}/libs/huge/a-first.ts`, symbols: ['First'] },
      hugeEntry('z-last'),
    ];
    const dependencies = dependenciesOver(entries);

    const first = parsedPage(resultOf(await callTool({}, dependencies)).text);
    expect(first.files.map((f) => f.file)).toEqual([entries[0].file]);
    expect(first.nextOffset).toBe(1);

    const last = parsedPage(
      resultOf(await callTool({ offset: first.nextOffset }, dependencies)).text,
    );
    expect(last).toMatchObject({ count: 1, total: 2, offset: 1 });
    expect(last).not.toHaveProperty('nextOffset');
    const huge = last.files[0] as unknown as OversizedBody;
    expect(huge.file).toBe(entries[1].file);
    expect(huge.symbolCount).toBe(1_500);
    expect(
      JSON.parse(fs.readFileSync(huge.symbolsFile as string, 'utf8')),
    ).toEqual(entries[1]);
  });

  it('returns a lone oversized entry as valid JSON', async () => {
    const page = parsedPage(
      resultOf(await callTool({}, dependenciesOver([hugeEntry('only')]))).text,
    );
    expect(page).toMatchObject({ count: 1, total: 1, offset: 0 });
    expect(page).not.toHaveProperty('nextOffset');
    expect((page.files[0] as unknown as OversizedBody).truncated).toBe(true);
  });

  it('names the spool failure inside a valid page when the symbols cannot be saved', async () => {
    // A file where the spool directory's parent must be: the save fails.
    fs.writeFileSync(path.join(spoolRoot, '.ptah'), 'not a directory');
    const page = parsedPage(
      resultOf(await callTool({}, dependenciesOver([hugeEntry('only')]))).text,
    );
    const huge = page.files[0] as unknown as OversizedBody;
    expect(huge.truncated).toBe(true);
    expect(huge.symbolCount).toBe(1_500);
    expect(huge.symbolsFile).toBeUndefined();
    expect(huge.symbolsFileError).toMatch(/^[A-Za-z]+$/);
    expect(huge.symbols.length).toBeGreaterThan(0);
  });

  // Round 2 review R2-M1: the reviewer's token-heavy path (6,485 chars, under
  // the char ceiling but over the token ceiling even with no symbols).
  const tokenHeavyEntry = (): SymbolIndexEntry => ({
    file: 'C:/' + Array(810).fill('deepabc').join('/') + '.ts',
    symbols: ['S'],
  });

  interface SkippedBody extends PageBody {
    error?: string;
    symbolsFile?: string;
    symbolsFileError?: string;
  }

  it('skips an entry whose metadata alone is over the budget with a valid JSON error, and paging advances (spool fails)', async () => {
    fs.writeFileSync(path.join(spoolRoot, '.ptah'), 'not a directory');
    const heavy = tokenHeavyEntry();
    expect(heavy.file.length).toBeLessThan(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
    const entries = [heavy, { file: 'C:/z-after.ts', symbols: ['After'] }];
    const dependencies = dependenciesOver(entries, {
      graphedFiles: 5_000,
      discoveredFiles: 5_354,
    });

    const first = parsedPage(
      resultOf(await callTool({}, dependencies)).text,
    ) as SkippedBody;
    expect(first).toMatchObject({
      count: 0,
      total: 2,
      offset: 0,
      nextOffset: 1,
      files: [],
      incomplete: true,
      graphedFiles: 5_000,
      discoveredFiles: 5_354,
    });
    expect(first.error).toMatch(/skipped/);
    expect(first.symbolsFile).toBeUndefined();
    expect(first.symbolsFileError).toMatch(/^[A-Za-z]+$/);

    const second = parsedPage(
      resultOf(await callTool({ offset: first.nextOffset }, dependencies)).text,
    );
    expect(second.files).toEqual([entries[1]]);
    expect(second).not.toHaveProperty('nextOffset');
  });

  it('names the saved entry when a metadata-only-oversized entry was spooled', async () => {
    const heavy = tokenHeavyEntry();
    const page = parsedPage(
      resultOf(await callTool({}, dependenciesOver([heavy]))).text,
    ) as SkippedBody;
    expect(page).toMatchObject({ count: 0, total: 1, offset: 0, files: [] });
    expect(page).not.toHaveProperty('nextOffset');
    expect(page.error).toMatch(/skipped/);
    expect(
      JSON.parse(fs.readFileSync(page.symbolsFile as string, 'utf8')),
    ).toEqual(heavy);
  });

  // Batch 9 revision round 1 (review F3, User Decision 14).
  it('adds no completeness fields when the graph covers every discovered file', async () => {
    const dependencies = dependenciesOver(auditSizedIndex(), {
      graphedFiles: 2_655,
      discoveredFiles: 2_655,
    });
    const page = parsedPage(resultOf(await callTool({}, dependencies)).text);
    expect(dependencies.getGraphCoverage).toHaveBeenCalledWith(undefined);
    expect(page).not.toHaveProperty('incomplete');
    expect(page).not.toHaveProperty('graphedFiles');
    expect(page).not.toHaveProperty('discoveredFiles');
  });

  // Batch 23b: the paginator carries the (merged) graph coverage in its
  // header, before `files`, on a whole page and on a skipped-entry page.
  it('carries the graph coverage in the page header, before files, on every page shape', async () => {
    const qualified = (entries: SymbolIndexEntry[]) => {
      const dependencies = dependenciesOver(entries);
      dependencies.getGraphCoverage.mockResolvedValue({
        coverage: QUALIFIED_GRAPH_COVERAGE,
      });
      return dependencies;
    };
    const wholeText = resultOf(
      await callTool({}, qualified(auditSizedIndex())),
    ).text;
    expect(countTokensPiecewise(wholeText)).toBeLessThanOrEqual(
      DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
    );
    const whole = JSON.parse(wholeText) as Record<string, unknown>;
    expect(Object.keys(whole)).toEqual([
      'count',
      'total',
      'offset',
      'nextOffset',
      'coverage',
      'files',
    ]);
    // Batch 22c: the compact qualified block — verdict, then only what is
    // not at its clean value (`excluded: null` stays: unknown).
    expect(whole['coverage']).toEqual({
      clean: false,
      reasons: ['unsupported'],
      supportedLanguages: ['typescript', 'javascript'],
      analyzed: 2,
      unsupported: 3,
      excluded: null,
      unsupportedByLanguage: { python: 3 },
    });

    const skippedText = resultOf(
      await callTool({}, qualified([tokenHeavyEntry()])),
    ).text;
    expect(countTokensPiecewise(skippedText)).toBeLessThanOrEqual(
      DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
    );
    const skipped = parsedPage(skippedText) as SkippedBody &
      Record<string, unknown>;
    expect(skipped.error).toMatch(/skipped/);
    expect(skipped['coverage']).toMatchObject({
      clean: false,
      reasons: ['unsupported'],
    });
  });

  it('says incomplete, with both counts, when the graph cap dropped files', async () => {
    const page = parsedPage(
      resultOf(
        await callTool(
          {},
          dependenciesOver(auditSizedIndex(), {
            graphedFiles: 5_000,
            discoveredFiles: 5_354,
          }),
        ),
      ).text,
    );
    expect(page).toMatchObject({
      count: SYMBOL_INDEX_DEFAULT_LIMIT,
      nextOffset: SYMBOL_INDEX_DEFAULT_LIMIT,
      incomplete: true,
      graphedFiles: 5_000,
      discoveredFiles: 5_354,
    });
  });

  it('keeps the completeness fields on an empty page', async () => {
    const page = parsedPage(
      resultOf(
        await callTool(
          { pathPrefix: 'apps/' },
          dependenciesOver(auditSizedIndex(), {
            graphedFiles: 5_000,
            discoveredFiles: 5_354,
          }),
        ),
      ).text,
    );
    expect(page).toEqual({
      count: 0,
      total: 0,
      offset: 0,
      incomplete: true,
      graphedFiles: 5_000,
      discoveredFiles: 5_354,
      // Batch 22c: the compact clean block.
      coverage: { clean: true, analyzed: 2 },
      files: [],
    });
  });

  it('answers a prefix that matches nothing with an empty page and no nextOffset', async () => {
    const { text, isError } = resultOf(
      await callTool(
        { pathPrefix: 'apps/' },
        dependenciesOver(auditSizedIndex()),
      ),
    );
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toEqual({
      count: 0,
      total: 0,
      offset: 0,
      coverage: { clean: true, analyzed: 2 },
      files: [],
    });
  });

  it.each([
    ['limit 0', { limit: 0 }, '"limit"'],
    ['a limit over the max', { limit: SYMBOL_INDEX_MAX_LIMIT + 1 }, '"limit"'],
    ['a fractional limit', { limit: 2.5 }, '"limit"'],
    ['a string limit', { limit: '10' }, '"limit"'],
    ['a negative offset', { offset: -1 }, '"offset"'],
    ['a fractional offset', { offset: 1.5 }, '"offset"'],
    ['a non-string prefix', { pathPrefix: 5 }, '"pathPrefix"'],
    ['a .. prefix', { pathPrefix: '../outside' }, '".."'],
    ['.. inside a Windows prefix', { pathPrefix: 'libs\\..\\..\\x' }, '".."'],
    ['a drive-relative prefix', { pathPrefix: 'C:libs' }, 'drive-relative'],
  ])('rejects %s before building the graph', async (_label, args, expected) => {
    const getInfo = jest.fn();
    const dependencies = dependenciesOver(auditSizedIndex());
    const { text, isError } = resultOf(
      await callTool(args, dependencies, getInfo),
    );
    expect(isError).toBe(true);
    expect(text).toContain(expected);
    expect(getInfo).not.toHaveBeenCalled();
    expect(dependencies.getSymbolIndex).not.toHaveBeenCalled();
  });
});

describe('protocol-handlers › dependency graph background build (TASK_2026_559 Batch 9b)', () => {
  /** The bound a cold call is held to (the acceptance criterion). */
  const BOUNDED_WAIT_MS = 2_000;
  const root = path.resolve('/ws-9b');

  /** Only the timers: the detached build chain is flushed with setImmediate. */
  const FAKE_TIMERS_ONLY = {
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'queueMicrotask',
      'performance',
      'Date',
      'hrtime',
    ] as Array<
      | 'nextTick'
      | 'setImmediate'
      | 'clearImmediate'
      | 'queueMicrotask'
      | 'performance'
      | 'Date'
      | 'hrtime'
    >,
  };

  interface Deferred<T> {
    promise: Promise<T>;
    resolve(value: T): void;
    reject(error: unknown): void;
  }

  function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  }

  interface BuildSummary {
    nodeCount: number;
    edgeCount: number;
    unresolvedCount: number;
    builtAt: number;
    error?: string;
  }

  const BUILT: BuildSummary = {
    nodeCount: 2,
    edgeCount: 1,
    unresolvedCount: 0,
    builtAt: 1,
  };

  /**
   * A dependencies namespace whose every build waits on a deferred the test
   * settles. A build that settles without `error` publishes the graph while
   * its reserved generation is still the root's (the service's rule);
   * `evict()` drops the generation and the graph, as the service does.
   */
  function harness(options: { built?: boolean } = {}) {
    const state = {
      built: options.built === true,
      generation: undefined as number | undefined,
      lastGeneration: 0,
    };
    const builds: Array<Deferred<BuildSummary>> = [];
    const buildGraph = jest.fn(
      (
        _files: string[],
        _root: string,
        _discovered?: number,
        buildOptions?: { yieldToForeground?: boolean; generation?: number },
      ) => {
        const build = deferred<BuildSummary>();
        builds.push(build);
        return build.promise.then((summary) => {
          if (
            summary.error === undefined &&
            buildOptions?.generation === state.generation
          ) {
            state.built = true;
          }
          return summary;
        });
      },
    );
    // The discovery stub: `discoverSourceFiles` lists what it returns.
    const findFiles = jest.fn().mockResolvedValue(['src/a.ts', 'src/b.ts']);
    const getInfo = jest.fn().mockResolvedValue({ path: root });
    const logger = createMockLogger();
    const ptahAPI = buildPtahAPIStub({
      workspace: { getInfo } as unknown as PtahAPI['workspace'],
      dependencies: {
        ...graphToolStubs({ findFiles }),
        isBuilt: jest.fn(async () => state.built),
        reserveGraphBuild: jest.fn(() => {
          state.lastGeneration += 1;
          state.generation = state.lastGeneration;
          return state.generation;
        }),
        getGraphBuildState: jest.fn(() => ({
          generation: state.generation,
          building: false,
        })),
        buildGraph,
        getDependents: jest.fn().mockResolvedValue([path.join(root, 'b.ts')]),
        getDependencies: jest.fn().mockResolvedValue([path.join(root, 'c.ts')]),
        getSymbolIndex: jest.fn(
          async (_root: string | undefined, query: ParsedSymbolIndexQuery) =>
            pageSymbolIndex(
              [{ file: path.join(root, 'src/a.ts'), symbols: ['A'] }],
              query,
              root,
            ),
        ),
      } as unknown as PtahAPI['dependencies'],
    });
    const deps = buildDeps({ ptahAPI, logger: asLogger(logger) });
    return {
      state,
      builds,
      buildGraph,
      findFiles,
      getInfo,
      logger,
      deps,
      evict(): void {
        state.generation = undefined;
        state.built = false;
      },
    };
  }

  interface ToolResult {
    body: Record<string, unknown>;
    text: string;
    isError: boolean;
  }

  function toResult(res: MCPResponse): ToolResult {
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    const text = result.content[0].text;
    return {
      body: JSON.parse(text) as Record<string, unknown>,
      text,
      isError: result.isError === true,
    };
  }

  /** Let the detached build chain run to its next wait. */
  async function flush(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  describe.each([
    ['ptah_get_dependents', { file: 'src/a.ts' }, 'dependents'],
    ['ptah_get_dependencies', { file: 'src/a.ts' }, 'dependencies'],
    ['ptah_get_symbol_index', {}, 'files'],
  ])('%s', (toolName, args, answerField) => {
    function call(
      deps: ProtocolHandlerDependencies,
      id: string,
    ): Promise<MCPResponse> {
      return handleMCPRequest(
        makeRequest({
          id,
          method: 'tools/call',
          params: { name: toolName, arguments: args },
        }),
        deps,
      );
    }

    /** One call, with the fake clock moved past the bounded wait. */
    async function callPastWait(
      deps: ProtocolHandlerDependencies,
      id: string,
    ): Promise<ToolResult> {
      const pending = call(deps, id);
      // The build starts on a later macrotask (a real setImmediate), as in
      // production, long before the bound's timer fires.
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      return toResult(await pending);
    }

    beforeEach(() => {
      jest.useFakeTimers(FAKE_TIMERS_ONLY);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('answers a cold call with a small building status within the bounded wait', async () => {
      const h = harness();
      const { body, text, isError } = await callPastWait(h.deps, 'cold');

      expect(isError).toBe(false);
      expect(Object.keys(body)[0]).toBe('status');
      expect(body).toEqual({
        status: 'building',
        retryAfterMs: expect.any(Number),
        filesDiscovered: 2,
        message: expect.stringContaining('retryAfterMs'),
      });
      expect(body['retryAfterMs']).toBeGreaterThan(0);
      expect(text.length).toBeLessThanOrEqual(
        getToolResultBudget(toolName).chars,
      );
      // The build runs in the background, governed, under the read root and
      // the generation reserved before discovery.
      expect(h.buildGraph).toHaveBeenCalledWith(
        [path.join(root, 'src/a.ts'), path.join(root, 'src/b.ts')],
        root,
        2,
        { yieldToForeground: true, generation: 1 },
      );
    });

    it('answers normally once the background build has finished', async () => {
      const h = harness();
      expect((await callPastWait(h.deps, 'first')).body['status']).toBe(
        'building',
      );

      h.builds[0].resolve(BUILT);
      await flush();
      const { body, isError } = toResult(await call(h.deps, 'later'));

      expect(isError).toBe(false);
      expect(body).not.toHaveProperty('status');
      expect(body).toHaveProperty(answerField);
      expect(h.buildGraph).toHaveBeenCalledTimes(1);
    });

    it('answers on the first call when the build finishes inside the wait', async () => {
      const h = harness();
      const pending = call(h.deps, 'small');
      await flush();
      h.builds[0].resolve(BUILT);
      const { body } = toResult(await pending);

      expect(body).not.toHaveProperty('status');
      expect(body).toHaveProperty(answerField);
    });

    it('starts exactly one build for concurrent cold calls', async () => {
      const h = harness();
      const pending = Array.from({ length: 5 }, (_, i) =>
        call(h.deps, `concurrent-${i}`),
      );
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      const results = (await Promise.all(pending)).map(toResult);

      for (const { body } of results) {
        expect(body['status']).toBe('building');
      }
      expect(h.findFiles).toHaveBeenCalledTimes(1);
      expect(h.buildGraph).toHaveBeenCalledTimes(1);
    });

    it('answers a warm graph at once without starting a build', async () => {
      const h = harness({ built: true });
      // No clock movement: a warm call must not wait on any timer.
      const { body } = toResult(await call(h.deps, 'warm'));

      expect(body).not.toHaveProperty('status');
      expect(body).toHaveProperty(answerField);
      expect(h.buildGraph).not.toHaveBeenCalled();
      expect(h.findFiles).not.toHaveBeenCalled();
    });

    it('reports a failed build to the waiting call, then rebuilds on the next call', async () => {
      const h = harness();
      const pending = call(h.deps, 'fails');
      await flush();
      h.builds[0].resolve({ ...BUILT, error: `EACCES ${root}/secret.ts` });
      const failed = toResult(await pending);

      expect(failed.isError).toBe(true);
      expect(Object.keys(failed.body)[0]).toBe('status');
      expect(failed.body['status']).toBe('failed');
      // Fixed text: neither the raw error nor a path reaches the caller or the log.
      expect(failed.text).not.toContain('EACCES');
      expect(failed.text).not.toContain('secret');
      const warn = h.logger.warn.mock.calls.find(
        (c) => c[0] === '[MCP] background dependency-graph build failed',
      );
      expect(warn).toBeDefined();
      expect(JSON.stringify(warn)).not.toContain('secret');

      // The latch is clear: the next call starts a new build.
      const retried = await callPastWait(h.deps, 'retry');
      expect(retried.body['status']).toBe('building');
      expect(h.buildGraph).toHaveBeenCalledTimes(2);
    });

    it('reports a failure that ended between calls once, then rebuilds', async () => {
      const h = harness();
      expect((await callPastWait(h.deps, 'cold')).body['status']).toBe(
        'building',
      );
      h.builds[0].reject(new Error(`boom at ${root}`));
      await flush();

      const reported = await callPastWait(h.deps, 'reported');
      expect(reported.isError).toBe(true);
      expect(reported.body['status']).toBe('failed');
      expect(h.buildGraph).toHaveBeenCalledTimes(1);

      const rebuilt = await callPastWait(h.deps, 'rebuilt');
      expect(rebuilt.body['status']).toBe('building');
      expect(h.buildGraph).toHaveBeenCalledTimes(2);
    });

    it('reports a failed discovery as a failed build', async () => {
      const h = harness();
      h.findFiles.mockRejectedValueOnce(new Error('glob failed'));
      const { body, isError } = await callPastWait(h.deps, 'discovery');

      expect(isError).toBe(true);
      expect(body['status']).toBe('failed');
      expect(h.buildGraph).not.toHaveBeenCalled();
    });

    // Review r1 F4: reads use the caller-aware read root, as every other
    // read tool does; only spool writes are held to host-opened folders.
    it('builds and answers under a declared worktree root the host did not open', async () => {
      const h = harness();
      const worktree = path.resolve('/ws-9b-worktree');
      // The caller-aware root (`workspace.getInfo`) resolves the declaration.
      h.getInfo.mockResolvedValue({ path: worktree });
      const pending = handleMCPRequest(
        makeRequest({
          id: 'declared-worktree',
          method: 'tools/call',
          params: { name: toolName, arguments: args },
          _callerWorkspaceRoot: worktree,
        }),
        // The host opened only the parent repository.
        { ...h.deps, workspaceProvider: knownFolders(root) },
      );
      await flush();
      h.builds[0].resolve(BUILT);
      const { body, isError } = toResult(await pending);

      expect(isError).toBe(false);
      expect(body).not.toHaveProperty('status');
      expect(body).toHaveProperty(answerField);
      expect(h.findFiles).toHaveBeenCalledTimes(1);
      const [files, graphRoot] = h.buildGraph.mock.calls[0];
      expect(graphRoot).toBe(worktree);
      expect(files[0]).toBe(path.join(worktree, 'src/a.ts'));
      if (answerField !== 'files') {
        // A relative query resolves against the same root.
        expect(body['file']).toBe(path.join(worktree, 'src/a.ts'));
      }
    });
  });

  it('returns a cold call within the bound in real time while the build never ends', async () => {
    const h = harness();
    const started = Date.now();
    const res = await handleMCPRequest(
      makeRequest({
        id: 'real-time',
        method: 'tools/call',
        params: { name: 'ptah_get_dependents', arguments: { file: 'a.ts' } },
      }),
      h.deps,
    );

    expect(Date.now() - started).toBeLessThanOrEqual(BOUNDED_WAIT_MS);
    expect(toResult(res).body['status']).toBe('building');
  });

  describe('job lifecycle (review r1)', () => {
    function callDependents(
      deps: ProtocolHandlerDependencies,
      id: string,
    ): Promise<MCPResponse> {
      return handleMCPRequest(
        makeRequest({
          id,
          method: 'tools/call',
          params: { name: 'ptah_get_dependents', arguments: { file: 'a.ts' } },
        }),
        deps,
      );
    }

    async function callPastWait(
      deps: ProtocolHandlerDependencies,
      id: string,
    ): Promise<ToolResult> {
      const pending = callDependents(deps, id);
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      return toResult(await pending);
    }

    beforeEach(() => {
      jest.useFakeTimers(FAKE_TIMERS_ONLY);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('keys the latch by the normalized read root: two spellings share one build', async () => {
      const h = harness();
      h.getInfo
        .mockResolvedValueOnce({ path: root })
        .mockResolvedValueOnce({ path: `${root}${path.sep}` });
      const first = callDependents(h.deps, 'spelling-1');
      const second = callDependents(h.deps, 'spelling-2');
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);

      expect(toResult(await first).body['status']).toBe('building');
      expect(toResult(await second).body['status']).toBe('building');
      expect(h.findFiles).toHaveBeenCalledTimes(1);
      expect(h.buildGraph).toHaveBeenCalledTimes(1);
    });

    // Review r1 F5: an eviction drops the dispatcher's job at once, and the
    // obsolete job's late failure does not touch its replacement.
    it('replaces a job obsoleted by an eviction, and ignores its late failure', async () => {
      const h = harness();
      expect((await callPastWait(h.deps, 'before')).body['status']).toBe(
        'building',
      );

      h.evict();
      const replaced = await callPastWait(h.deps, 'after-evict');
      expect(replaced.body['status']).toBe('building');
      expect(h.findFiles).toHaveBeenCalledTimes(2);
      expect(h.buildGraph).toHaveBeenCalledTimes(2);

      // The obsolete build fails late: nothing is reported for it.
      h.builds[0].reject(new Error('late failure'));
      await flush();
      const joined = await callPastWait(h.deps, 'joined');
      expect(joined.isError).toBe(false);
      expect(joined.body['status']).toBe('building');
      expect(h.buildGraph).toHaveBeenCalledTimes(2);

      // The replacement publishes and answers.
      h.builds[1].resolve(BUILT);
      await flush();
      const answered = toResult(await callDependents(h.deps, 'answered'));
      expect(answered.body).not.toHaveProperty('status');
      expect(answered.body).toHaveProperty('dependents');
    });

    it('does not report the failure of a build an eviction superseded', async () => {
      const h = harness();
      await callPastWait(h.deps, 'cold');
      h.builds[0].reject(new Error('failed'));
      await flush();
      h.evict();

      const next = await callPastWait(h.deps, 'after-evict');
      expect(next.isError).toBe(false);
      expect(next.body['status']).toBe('building');
      expect(h.buildGraph).toHaveBeenCalledTimes(2);
    });
  });

  // Review r1 F3: synchronous parsing must not hold the call past its bound.
  it('answers within the bound while every file costs synchronous CPU, and the host keeps ticking', async () => {
    const PARSE_COST_MS = 130;
    const busy = (ms: number): void => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        // Burn CPU on the host thread, as a synchronous parse does.
      }
    };
    const analyzeSource = jest.fn(async () => {
      busy(PARSE_COST_MS);
      return Result.ok({
        imports: [],
        exports: [{ name: 'A', kind: 'function' }],
        functions: [],
        classes: [],
      });
    });
    const graph = new DependencyGraphService(
      { analyzeSource } as unknown as AstAnalysisService,
      {
        readFile: jest.fn(async () => 'source'),
      } as unknown as FileSystemService,
      asLogger(createMockLogger()),
    );
    const files = Array.from({ length: 40 }, (_, i) => `src/f${i}.ts`);
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        workspace: {
          getInfo: jest.fn().mockResolvedValue({ path: root }),
        } as unknown as PtahAPI['workspace'],
        dependencies: buildDependencyNamespace({
          dependencyGraph: graph,
          workspaceProvider: { getWorkspaceRoot: () => root },
          fileSystemProvider: {
            findFiles: jest.fn().mockResolvedValue(files),
          } as unknown as IFileSystemProvider,
        } as unknown as AnalysisNamespaceDependencies),
      }),
    });

    // An independent heartbeat: the longest the host went without a timer.
    let last = Date.now();
    let maxGap = 0;
    const heartbeat = setInterval(() => {
      const now = Date.now();
      maxGap = Math.max(maxGap, now - last);
      last = now;
    }, 10);
    const started = Date.now();
    let elapsed = 0;
    try {
      const res = await handleMCPRequest(
        makeRequest({
          id: 'cpu-bound',
          method: 'tools/call',
          params: { name: 'ptah_get_dependents', arguments: { file: 'a.ts' } },
        }),
        deps,
      );
      elapsed = Date.now() - started;
      expect(toResult(res).body['status']).toBe('building');
    } finally {
      clearInterval(heartbeat);
      // Stop the build at its next file, and let it wind down.
      graph.evict(root);
      await new Promise<void>((resolve) =>
        setTimeout(resolve, 3 * PARSE_COST_MS),
      );
    }

    expect(elapsed).toBeLessThanOrEqual(BOUNDED_WAIT_MS);
    // One or two parses between ticks, never the whole build (40 × 130 ms).
    expect(maxGap).toBeLessThan(5 * PARSE_COST_MS);
    // It was really parsing while the call waited, and stopped when evicted.
    expect(analyzeSource.mock.calls.length).toBeGreaterThan(2);
    expect(analyzeSource.mock.calls.length).toBeLessThan(files.length);
  }, 15_000);

  /**
   * Eviction and an explicit rebuild while a background build is in flight:
   * the real graph service and namespace; only the parser and file reads are
   * stubbed, and every read waits on a gate until the test opens it.
   */
  describe('with the real graph service', () => {
    function realSetup() {
      const gate = deferred<void>();
      let gated = true;
      const readFile = jest.fn(async () => {
        if (gated) await gate.promise;
        return 'source';
      });
      const graph = new DependencyGraphService(
        {
          analyzeSource: jest.fn(async () =>
            Result.ok({
              imports: [],
              exports: [{ name: 'A', kind: 'function' }],
              functions: [],
              classes: [],
            }),
          ),
        } as unknown as AstAnalysisService,
        { readFile } as unknown as FileSystemService,
        asLogger(createMockLogger()),
      );
      // Discovery goes through the provider, as in production.
      const findFiles = jest.fn().mockResolvedValue(['src/a.ts', 'src/b.ts']);
      const dependencies = buildDependencyNamespace({
        dependencyGraph: graph,
        workspaceProvider: { getWorkspaceRoot: () => root },
        fileSystemProvider: { findFiles } as unknown as IFileSystemProvider,
      } as unknown as AnalysisNamespaceDependencies);
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          workspace: {
            getInfo: jest.fn().mockResolvedValue({ path: root }),
          } as unknown as PtahAPI['workspace'],
          dependencies,
        }),
      });
      return {
        graph,
        deps,
        findFiles,
        readFile,
        openGate(): void {
          gated = false;
          gate.resolve();
        },
        /** Later reads pass; a read already waiting stays stuck forever. */
        ungateNewReads(): void {
          gated = false;
        },
      };
    }

    function callSymbolIndex(
      deps: ProtocolHandlerDependencies,
      id: string,
    ): Promise<MCPResponse> {
      return handleMCPRequest(
        makeRequest({
          id,
          method: 'tools/call',
          params: { name: 'ptah_get_symbol_index', arguments: {} },
        }),
        deps,
      );
    }

    function callDependents(
      deps: ProtocolHandlerDependencies,
      id: string,
    ): Promise<MCPResponse> {
      return handleMCPRequest(
        makeRequest({
          id,
          method: 'tools/call',
          params: { name: 'ptah_get_dependents', arguments: { file: 'a.ts' } },
        }),
        deps,
      );
    }

    beforeEach(() => {
      jest.useFakeTimers(FAKE_TIMERS_ONLY);
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('does not publish a build whose root was evicted mid-build, and the next call rebuilds', async () => {
      const s = realSetup();
      const cold = callDependents(s.deps, 'evict-cold');
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      expect(toResult(await cold).body['status']).toBe('building');

      s.graph.evict(root);
      s.openGate();
      await flush();
      // The stale build finished but did not publish; its latch is clear.
      expect(s.graph.isBuilt(root)).toBe(false);

      const next = callDependents(s.deps, 'evict-next');
      await flush();
      const { body } = toResult(await next);
      expect(body).not.toHaveProperty('status');
      expect(s.findFiles).toHaveBeenCalledTimes(2);
      expect(s.graph.isBuilt(root)).toBe(true);
    });

    it('keeps an explicit rebuild made during a background build, and answers from it', async () => {
      const s = realSetup();
      const cold = callDependents(s.deps, 'rebuild-cold');
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      expect(toResult(await cold).body['status']).toBe('building');

      // An execute_code build of one file, started after the background one.
      const explicit = s.deps.ptahAPI.dependencies.buildGraph(
        [path.join(root, 'src/only.ts')],
        root,
      );
      s.openGate();
      await explicit;
      await flush();

      // The background build (two files) started earlier, so its finished
      // graph did not replace the explicit one.
      expect(s.graph.getCoverage(root)).toEqual({
        graphedFiles: 1,
        discoveredFiles: 1,
      });
      const { body } = toResult(await callDependents(s.deps, 'rebuild-next'));
      expect(body).not.toHaveProperty('status');
      expect(s.findFiles).toHaveBeenCalledTimes(1);
    });

    // Review r1 F1: the generation is reserved before discovery, so an
    // eviction while discovery is pending stops the build before it starts.
    it('does not build or publish when the root is evicted while discovery is pending', async () => {
      const s = realSetup();
      s.openGate();
      const discovery = deferred<string[]>();
      s.findFiles.mockReturnValueOnce(discovery.promise);
      const cold = callDependents(s.deps, 'discover-evict');
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      expect(toResult(await cold).body['status']).toBe('building');

      s.graph.evict(root);
      discovery.resolve(['src/a.ts', 'src/b.ts']);
      await flush();
      expect(s.readFile).not.toHaveBeenCalled();
      expect(s.graph.isBuilt(root)).toBe(false);

      // The next call rediscovers and builds afresh.
      const next = callDependents(s.deps, 'discover-evict-next');
      await flush();
      expect(toResult(await next).body).not.toHaveProperty('status');
      expect(s.findFiles).toHaveBeenCalledTimes(2);
      expect(s.graph.isBuilt(root)).toBe(true);
    });

    // Review r1 F1: an explicit build started while discovery is pending
    // supersedes the background request, whose older list never replaces it.
    it('keeps an explicit build made while discovery is pending', async () => {
      const s = realSetup();
      s.openGate();
      const discovery = deferred<string[]>();
      s.findFiles.mockReturnValueOnce(discovery.promise);
      const cold = callDependents(s.deps, 'discover-explicit');
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      expect(toResult(await cold).body['status']).toBe('building');

      await s.deps.ptahAPI.dependencies.buildGraph(
        [path.join(root, 'src/only.ts')],
        root,
      );
      discovery.resolve(['src/a.ts', 'src/b.ts']);
      await flush();

      expect(s.graph.getCoverage(root)).toEqual({
        graphedFiles: 1,
        discoveredFiles: 1,
      });
      // Only the explicit build read a file.
      expect(s.readFile).toHaveBeenCalledTimes(1);
      const { body } = toResult(
        await callDependents(s.deps, 'discover-explicit-next'),
      );
      expect(body).not.toHaveProperty('status');
      expect(s.findFiles).toHaveBeenCalledTimes(1);
    });

    // Review r1 F5: with the obsolete job's read stuck for ever, an eviction
    // still lets the next call start and finish a replacement build.
    it('starts a replacement build after an eviction while the old read never settles', async () => {
      const s = realSetup();
      const cold = callDependents(s.deps, 'stuck-cold');
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      expect(toResult(await cold).body['status']).toBe('building');

      s.graph.evict(root);
      s.ungateNewReads();
      const next = callDependents(s.deps, 'stuck-next');
      await flush();
      const { body } = toResult(await next);

      expect(body).not.toHaveProperty('status');
      expect(body).toHaveProperty('dependents');
      expect(s.findFiles).toHaveBeenCalledTimes(2);
      expect(s.graph.isBuilt(root)).toBe(true);
    });

    // Review r1 F2: an empty graph answers, but does not hide a source file
    // created after it.
    it('finds a source file created after an empty graph was built', async () => {
      const s = realSetup();
      s.openGate();
      s.findFiles.mockResolvedValueOnce([]);
      const empty = callSymbolIndex(s.deps, 'empty');
      await flush();
      const emptyBody = toResult(await empty).body;
      expect(emptyBody).not.toHaveProperty('status');
      expect(emptyBody['total']).toBe(0);
      expect(s.graph.isBuilt(root)).toBe(true);

      // A source file appears; the default discovery now lists it.
      s.findFiles.mockResolvedValue(['src/new.ts']);
      const later = callSymbolIndex(s.deps, 'after-create');
      await flush();
      const { body } = toResult(await later);

      expect(body).not.toHaveProperty('status');
      expect(body['total']).toBe(1);
      expect(JSON.stringify(body['files'])).toContain('new.ts');
      expect(s.findFiles).toHaveBeenCalledTimes(2);
    });

    /** Build and answer the empty graph (discovery finds no source file). */
    async function publishEmptyGraph(
      s: ReturnType<typeof realSetup>,
    ): Promise<void> {
      s.openGate();
      s.findFiles.mockResolvedValueOnce([]);
      const empty = callSymbolIndex(s.deps, 'empty-first');
      await flush();
      expect(toResult(await empty).body['total']).toBe(0);
    }

    // Review r2 R2-B1: a refresh of an empty graph whose discovery has not
    // settled has not confirmed the graph is still empty.
    it('answers building, not the empty graph, while its refresh is still discovering', async () => {
      const s = realSetup();
      await publishEmptyGraph(s);

      const discovery = deferred<string[]>();
      s.findFiles.mockReturnValueOnce(discovery.promise);
      const held = callSymbolIndex(s.deps, 'empty-held');
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      const heldResult = toResult(await held);
      expect(Object.keys(heldResult.body)[0]).toBe('status');
      expect(heldResult.body['status']).toBe('building');
      expect(heldResult.isError).toBe(false);

      discovery.resolve(['src/new.ts']);
      await flush();
      const { body } = toResult(
        await callSymbolIndex(s.deps, 'empty-released'),
      );
      expect(body).not.toHaveProperty('status');
      expect(body['total']).toBe(1);
      expect(JSON.stringify(body['files'])).toContain('new.ts');
    });

    // Review r2 R2-B1: an explicit build running over the empty graph is a
    // pending replacement, so the empty graph does not answer.
    it('answers building while an explicit build replaces the empty graph', async () => {
      const s = realSetup();
      await publishEmptyGraph(s);

      const explicitRead = deferred<void>();
      s.readFile.mockImplementationOnce(async () => {
        await explicitRead.promise;
        return 'source';
      });
      const explicit = s.deps.ptahAPI.dependencies.buildGraph(
        [path.join(root, 'src/only.ts')],
        root,
      );
      await flush();
      expect(s.graph.getBuildState(root).building).toBe(true);

      const during = callSymbolIndex(s.deps, 'empty-explicit');
      await flush();
      await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
      const duringResult = toResult(await during);
      expect(Object.keys(duringResult.body)[0]).toBe('status');
      expect(duringResult.body['status']).toBe('building');
      // It did not supersede the explicit build with a background one.
      expect(s.findFiles).toHaveBeenCalledTimes(1);

      explicitRead.resolve();
      await explicit;
      await flush();
      const { body } = toResult(
        await callSymbolIndex(s.deps, 'empty-explicit-done'),
      );
      expect(body['total']).toBe(1);
      expect(JSON.stringify(body['files'])).toContain('only.ts');
    });

    // Review r3 R3-S1: an empty build that finishes after the bounded wait is
    // delivered to the next call, which does not start another discovery;
    // the call after that rediscovers as before.
    //
    // The real service's build awaits real filesystem I/O (the root's
    // realpath, the resolver's manifest reads) on the libuv thread pool, which
    // no fixed count of macrotasks outlasts under load. So the test waits on
    // the build's own promise, and holds the root lookup far past any such
    // count to prove it does not depend on winning that race.
    it('delivers a slow empty build to the next call, then rediscovers', async () => {
      const s = realSetup();
      const realRealpath = fs.promises.realpath;
      const slowRealpath = jest
        .spyOn(fs.promises, 'realpath')
        .mockImplementation((async (target: fs.PathLike) => {
          for (let i = 0; i < 200; i++) {
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          return realRealpath(target);
        }) as typeof fs.promises.realpath);
      // Each settles when the matching real build has ended.
      const buildsDone = [deferred<unknown>(), deferred<unknown>()];
      let buildsStarted = 0;
      const buildGraph = s.graph.buildGraph.bind(s.graph);
      jest
        .spyOn(s.graph, 'buildGraph')
        .mockImplementation((...args: Parameters<typeof buildGraph>) => {
          const build = buildGraph(...args);
          buildsDone[buildsStarted++]?.resolve(build);
          return build;
        });
      try {
        s.openGate();
        const slowEmpty = deferred<string[]>();
        s.findFiles.mockReturnValueOnce(slowEmpty.promise);
        const first = callSymbolIndex(s.deps, 'slow-empty-first');
        await flush();
        await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
        expect(toResult(await first).body['status']).toBe('building');

        slowEmpty.resolve([]);
        await buildsDone[0].promise;
        // The dispatcher records the outcome in microtasks after the build.
        await flush();
        expect(s.graph.isBuilt(root)).toBe(true);

        // Every later discovery is slow too (held until the end).
        const heldRediscovery = deferred<string[]>();
        s.findFiles.mockReturnValue(heldRediscovery.promise);
        const second = callSymbolIndex(s.deps, 'slow-empty-second');
        await flush();
        await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
        const secondResult = toResult(await second);
        expect(secondResult.isError).toBe(false);
        expect(secondResult.body).not.toHaveProperty('status');
        expect(secondResult.body['total']).toBe(0);
        expect(s.findFiles).toHaveBeenCalledTimes(1);

        const third = callSymbolIndex(s.deps, 'slow-empty-third');
        await flush();
        await jest.advanceTimersByTimeAsync(BOUNDED_WAIT_MS);
        expect(toResult(await third).body['status']).toBe('building');
        expect(s.findFiles).toHaveBeenCalledTimes(2);

        heldRediscovery.resolve([]);
        await buildsDone[1].promise;
        await flush();
        expect(buildsStarted).toBe(2);
      } finally {
        slowRealpath.mockRestore();
      }
    });

    // Review r2 R2-M2: the waiting caller of a job a newer build superseded
    // is answered from the current graph, never with the old job's failure.
    it('answers a caller waiting on a superseded discovery from the newer graph when that discovery fails', async () => {
      const s = realSetup();
      s.openGate();
      const discovery = deferred<string[]>();
      s.findFiles.mockReturnValueOnce(discovery.promise);
      const waiting = callDependents(s.deps, 'obsolete-waiter');
      await flush();

      await s.deps.ptahAPI.dependencies.buildGraph(
        [path.join(root, 'src/only.ts')],
        root,
      );
      discovery.reject(new Error('discovery failed'));
      await flush();

      const result = toResult(await waiting);
      expect(result.isError).toBe(false);
      expect(result.body).not.toHaveProperty('status');
      expect(result.body).toHaveProperty('dependents');
      // Nothing is left for a later call to report either.
      const next = toResult(await callDependents(s.deps, 'obsolete-next'));
      expect(next.isError).toBe(false);
      expect(next.body).not.toHaveProperty('status');
    });
  });
});

// ---------------------------------------------------------------------------
// ptah_agent_status repeat throttle and ptah_agent_read window
// (TASK_2026_559 Batch 13). The clock is injected through `deps.now`.
// ---------------------------------------------------------------------------

describe('protocol-handlers › agent status throttle and read window (TASK_2026_559 Batch 13)', () => {
  const T0 = Date.parse('2026-09-26T10:00:00.000Z');
  const SESSION_A: Partial<MCPRequest> = { _callerSessionId: 'session-a' };
  const SESSION_B: Partial<MCPRequest> = { _callerSessionId: 'session-b' };

  function runningAgent(overrides: Record<string, unknown> = {}) {
    return {
      agentId: 'lane-1',
      cli: 'codex',
      task: 'review batch 13',
      workingDirectory: 'D:\\projects\\ws',
      status: 'running',
      parentSessionId: 'session-a',
      startedAt: '2026-09-26T09:59:00.000Z',
      ...overrides,
    };
  }

  function statusHarness(status: jest.Mock) {
    const clock = { now: T0 };
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: { status } as unknown as PtahAPI['agent'],
      }),
      now: () => clock.now,
    });
    const call = (
      id: string,
      caller: Partial<MCPRequest> = SESSION_A,
      args: Record<string, unknown> = { agentId: 'lane-1' },
    ) =>
      handleMCPRequest(
        makeRequest({
          id,
          method: 'tools/call',
          params: { name: 'ptah_agent_status', arguments: args },
          ...caller,
        }),
        deps,
      );
    return { clock, call };
  }

  function textOf(res: MCPResponse): string {
    return (res.result as { content: Array<{ text: string }> }).content[0].text;
  }

  const unchangedLine = (iso: string, status: string) =>
    `Status unchanged since ${iso} (${status}). Wait for <agent-lane-completed> instead of polling.`;

  it('directs an ownerless lane to a bounded status re-check', async () => {
    const status = jest
      .fn()
      .mockResolvedValue(runningAgent({ parentSessionId: undefined }));
    const h = statusHarness(status);
    await h.call('ownerless-1', { _callerAgentId: 'child-1' });
    h.clock.now = T0 + 1_000;
    expect(
      textOf(await h.call('ownerless-2', { _callerAgentId: 'child-1' })),
    ).toContain(
      'Re-check with ptah_agent_status / ptah_agent_read at most 5 times, each at least 60 s apart.',
    );
  });

  it('answers a repeat status call for the same agent within 60 s with one line, and the full body again after 60 s', async () => {
    const status = jest.fn().mockResolvedValue(runningAgent());
    const h = statusHarness(status);

    const first = textOf(await h.call('s1'));
    expect(first).toContain('## Agent Status');
    expect(first).toContain('**Status:** running');

    h.clock.now = T0 + 30_000;
    expect(textOf(await h.call('s2'))).toBe(
      unchangedLine('2026-09-26T10:00:00.000Z', 'running'),
    );

    // A throttled answer does not extend the window.
    h.clock.now = T0 + 60_001;
    expect(textOf(await h.call('s3'))).toContain('## Agent Status');
    expect(status).toHaveBeenCalledTimes(3);
  });

  it('returns the full body when the status changed inside the window', async () => {
    const status = jest
      .fn()
      .mockResolvedValueOnce(runningAgent())
      .mockResolvedValueOnce(
        runningAgent({ status: 'completed', exitCode: 0 }),
      );
    const h = statusHarness(status);

    await h.call('c1');
    h.clock.now = T0 + 5_000;
    const second = textOf(await h.call('c2'));
    expect(second).toContain('**Status:** completed');
    expect(second).toContain('**Exit Code:** 0');
  });

  it('returns the full body when a CLI session id appeared inside the window', async () => {
    const status = jest
      .fn()
      .mockResolvedValueOnce(runningAgent())
      .mockResolvedValueOnce(runningAgent({ cliSessionId: 'sess-42' }));
    const h = statusHarness(status);

    await h.call('i1');
    h.clock.now = T0 + 5_000;
    expect(textOf(await h.call('i2'))).toContain('**CLI Session ID:** sess-42');
  });

  it('never throttles an exited agent', async () => {
    const status = jest
      .fn()
      .mockResolvedValue(runningAgent({ status: 'failed', exitCode: 1 }));
    const h = statusHarness(status);

    for (const [i, offset] of [0, 1_000, 2_000].entries()) {
      h.clock.now = T0 + offset;
      const text = textOf(await h.call(`e${i}`));
      expect(text).toContain('**Status:** failed');
      expect(text).toContain('**Exit Code:** 1');
    }
  });

  it('never hides an error behind the throttle', async () => {
    const status = jest
      .fn()
      .mockResolvedValueOnce(runningAgent())
      .mockRejectedValueOnce(new Error('No agent found with id lane-1'));
    const h = statusHarness(status);

    await h.call('x1');
    h.clock.now = T0 + 1_000;
    const res = await h.call('x2');
    expect((res.result as { isError?: boolean }).isError).toBe(true);
    expect(textOf(res)).toContain('No agent found with id lane-1');
  });

  it('throttles per caller: another session or agent asking about the same agent gets the full body', async () => {
    const status = jest.fn().mockResolvedValue(runningAgent());
    const h = statusHarness(status);

    await h.call('p1', SESSION_A);
    h.clock.now = T0 + 10_000;
    expect(textOf(await h.call('p2', SESSION_B))).toContain('## Agent Status');
    expect(textOf(await h.call('p3', SESSION_A))).toBe(
      unchangedLine('2026-09-26T10:00:00.000Z', 'running'),
    );
    expect(
      textOf(await h.call('p4', { _callerAgentId: 'parent-lane' })),
    ).toContain('## Agent Status');
    expect(textOf(await h.call('p5', { _callerAgentId: 'parent-lane' }))).toBe(
      unchangedLine('2026-09-26T10:00:10.000Z', 'running'),
    );
  });

  it('does not throttle a caller without an agent or session identity, nor the all-agents form', async () => {
    const status = jest.fn().mockResolvedValue(runningAgent());
    const h = statusHarness(status);

    await h.call('n1', {});
    h.clock.now = T0 + 1_000;
    expect(textOf(await h.call('n2', {}))).toContain('## Agent Status');

    status.mockResolvedValue([runningAgent()]);
    await h.call('n3', SESSION_A, {});
    expect(textOf(await h.call('n4', SESSION_A, {}))).toContain(
      '## Agent Status',
    );
  });

  describe('ptah_agent_read', () => {
    let spoolRoot: string;

    beforeEach(() => {
      spoolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-b13-'));
    });

    afterEach(() => {
      fs.rmSync(spoolRoot, { recursive: true, force: true });
    });

    /** `count` short lines `[<tag><n>] ok`, 1-based. */
    function shortLines(count: number, tag = 'L'): string[] {
      return Array.from({ length: count }, (_, i) => `[${tag}${i + 1}] ok`);
    }

    /**
     * `count` 200-char lines `[L<n>] …`; the last one carries FINAL_FAILURE,
     * the line a read-once-at-the-end caller must never lose.
     */
    function longLines(count: number): string[] {
      return Array.from({ length: count }, (_, i) => {
        const head =
          i === count - 1
            ? `[L${i + 1}] FINAL_FAILURE exit 1 `
            : `[L${i + 1}] step ok `;
        return head + 'x'.repeat(200 - head.length);
      });
    }

    /**
     * A `read` that windows each stream separately, the way
     * `AgentProcessManager.readOutput` does: the last 200 lines of each by
     * default, or `tail` lines starting at `offset`.
     */
    function streamReader(streams: { stdout: string[]; stderr?: string[] }) {
      const window = (lines: string[], tail?: number, offset?: number) => {
        const size = tail ?? 200;
        const start = offset ?? Math.max(0, lines.length - size);
        const shown = lines.slice(start, start + size);
        return {
          text: shown.length > 0 ? shown.join('\n') + '\n' : '',
          count: shown.length,
        };
      };
      return jest.fn(
        async (agentId: string, tail?: number, offset?: number) => {
          const stderrLines = streams.stderr ?? [];
          const out = window(streams.stdout, tail, offset);
          const err = window(stderrLines, tail, offset);
          const total = streams.stdout.length + stderrLines.length;
          return {
            agentId,
            stdout: out.text,
            stderr: err.text,
            lineCount: out.count + err.count,
            totalLines: total,
            omittedLines: total - out.count - err.count,
            stdoutTotalLines: streams.stdout.length,
            stderrTotalLines: stderrLines.length,
            truncated: false,
          };
        },
      );
    }

    const bufferReader = (total: number) =>
      streamReader({ stdout: shortLines(total) });

    /**
     * The `[<tag><n>]` markers visible in `text`, and every stated range
     * `Showing lines A-B of N` for that stream section.
     */
    function visibleMarkers(text: string, tag = 'L'): number[] {
      return [...text.matchAll(new RegExp(`\\[${tag}(\\d+)\\]`, 'g'))].map(
        (m) => Number(m[1]),
      );
    }

    function statedRanges(text: string): Array<[number, number, number]> {
      return [...text.matchAll(/Showing lines (\d+)-(\d+) of (\d+)/g)].map(
        (m) => [Number(m[1]), Number(m[2]), Number(m[3])],
      );
    }

    /** A range covers exactly the markers shown, in order, with nothing else. */
    function expectExactRange(
      markers: number[],
      [first, last]: [number, number, number],
    ): void {
      expect(markers).toEqual(
        Array.from({ length: last - first + 1 }, (_, i) => first + i),
      );
    }

    function callRead(read: jest.Mock, args: Record<string, unknown>) {
      return handleMCPRequest(
        makeRequest({
          id: 'read-1',
          method: 'tools/call',
          params: { name: 'ptah_agent_read', arguments: args },
          _callerWorkspaceRoot: spoolRoot,
        }),
        buildDeps({
          ptahAPI: buildPtahAPIStub({
            agent: { read } as unknown as PtahAPI['agent'],
          }),
          workspaceProvider: knownFolders(spoolRoot),
        }),
      );
    }

    it('passes offset through to the agent namespace and renders the window', async () => {
      const read = bufferReader(500);
      const text = textOf(
        await callRead(read, { agentId: 'lane-1', offset: 100, tail: 50 }),
      );
      expect(read).toHaveBeenCalledWith('lane-1', 50, 100);
      expect(text).toContain(
        'Showing lines 101-150 of 500 (450 omitted; pass offset/tail to page)',
      );
    });

    it('rejects a non-numeric or negative offset instead of reading it as zero', async () => {
      for (const offset of ['100', -1]) {
        const read = bufferReader(10);
        const res = await callRead(read, { agentId: 'lane-1', offset });
        expect((res.result as { isError?: boolean }).isError).toBe(true);
        expect(textOf(res)).toContain('invalid ptah_agent_read arguments');
        expect(textOf(res)).toContain('offset');
        expect(read).not.toHaveBeenCalled();
      }
    });

    it('renders the omitted-lines line on the default call', async () => {
      const read = bufferReader(300);
      const text = textOf(await callRead(read, { agentId: 'lane-1' }));
      expect(text).toContain(
        'Showing lines 101-300 of 300 (100 omitted; pass offset/tail to page)',
      );
    });

    /** Within both limits, and left alone by the budget layer (no cut trailer). */
    function expectFitsUntouched(text: string): void {
      expect(text.length).toBeLessThanOrEqual(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
      expect(countTokensPiecewise(text)).toBeLessThanOrEqual(
        DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
      );
      expect(text).not.toContain('[reduced:');
    }

    /**
     * Review r2 R2-S1: a read that narrowed a stream's window names, in that
     * stream's notice, a spool file holding the whole window; returns the
     * spooled text. The file is under the injected temp root only.
     */
    function spooledWindow(text: string, range: string): string {
      const named = new RegExp(`Lines ${range} in full: (\\S+)`).exec(text);
      expect(named).not.toBeNull();
      const file = named?.[1] ?? '';
      expect(path.dirname(file)).toBe(
        path.join(spoolRoot, '.ptah', 'tmp', 'mcp-out'),
      );
      return fs.readFileSync(file, 'utf8');
    }

    function expectNoSpool(): void {
      expect(fs.existsSync(path.join(spoolRoot, '.ptah'))).toBe(false);
    }

    // Review r1 B1: the default read keeps the NEWEST lines that fit, and
    // the stated range is exactly what is shown.
    it.each([5_000, 200])(
      'keeps the final line of a %i-line buffer of long lines inline, with an exact range',
      async (total) => {
        const read = streamReader({ stdout: longLines(total) });
        const text = textOf(await callRead(read, { agentId: 'lane-1' }));

        expectFitsUntouched(text);
        expect(text).toContain(`[L${total}] FINAL_FAILURE`);
        const ranges = statedRanges(text);
        expect(ranges).toHaveLength(1);
        const [first, last, of] = ranges[0];
        expect([last, of]).toEqual([total, total]);
        expect(first).toBeGreaterThan(total - 200);
        expect(text).toContain(
          `Showing lines ${first}-${total} of ${total} (${
            first - 1
          } omitted; pass offset/tail to page)`,
        );
        expectExactRange(visibleMarkers(text), ranges[0]);
        expect(text).toContain(`**Lines:** ${total - first + 1} of ${total} |`);
        // Review r2 R2-S1: the narrowed window is spooled byte-equal.
        const window = longLines(total).slice(-200);
        expect(spooledWindow(text, `${total - 199}-${total}`)).toBe(
          window.join('\n') + '\n',
        );
      },
    );

    it('does not spool a read that shows its whole window', async () => {
      const read = streamReader({ stdout: shortLines(300) });
      const text = textOf(await callRead(read, { agentId: 'lane-1' }));
      expectFitsUntouched(text);
      expect(text).not.toContain('in full:');
      expectNoSpool();
    });

    it('keeps the first lines of a forward page and states where the next page starts', async () => {
      const read = streamReader({ stdout: longLines(5_000) });
      const text = textOf(
        await callRead(read, { agentId: 'lane-1', offset: 1_000 }),
      );

      expectFitsUntouched(text);
      const ranges = statedRanges(text);
      expect(ranges).toHaveLength(1);
      expect(ranges[0][0]).toBe(1_001);
      expectExactRange(visibleMarkers(text), ranges[0]);
      expect(spooledWindow(text, '1001-1200')).toBe(
        longLines(5_000).slice(1_000, 1_200).join('\n') + '\n',
      );
    });

    it('shows the end of a single line too long for the budget, and says so', async () => {
      const huge = `[L1] start ${'y'.repeat(20_000)} FINAL_FAILURE`;
      const read = streamReader({ stdout: [huge] });
      const text = textOf(await callRead(read, { agentId: 'lane-1' }));

      expectFitsUntouched(text);
      expect(text).toContain('FINAL_FAILURE');
      const stated =
        /Showing the last (\d+) of (\d+) chars of line 1 of 1 \(0 other lines omitted/.exec(
          text,
        );
      expect(stated).not.toBeNull();
      expect(Number(stated?.[2])).toBe(huge.length);
      expect(text).toContain(huge.slice(huge.length - Number(stated?.[1])));
      expect(text).not.toContain('[L1] start');
    });

    // Review r2 R2-S1: the middle of a clipped line is reachable, in the
    // spool the notice names, for a tail and for a forward page.
    it.each([{}, { offset: 0, tail: 1 }])(
      'spools the whole window when a line is clipped (%o), so its middle is reachable',
      async (paging) => {
        const line =
          'BEGIN ' +
          'a'.repeat(20_000) +
          ' MIDDLE_FAILURE ' +
          'b'.repeat(20_000) +
          ' END';
        const read = streamReader({ stdout: [line] });
        const text = textOf(
          await callRead(read, { agentId: 'lane-1', ...paging }),
        );

        expectFitsUntouched(text);
        expect(text).not.toContain('MIDDLE_FAILURE');
        expect(spooledWindow(text, '1-1')).toBe(`${line}\n`);
      },
    );

    // Review r2 R2-S2: a huge peer stream must not clip a final line that
    // fits on its own; checked with the huge line in either stream.
    it.each(['stdout', 'stderr'] as const)(
      'keeps the whole final line of the short stream when the %s peer holds one huge line',
      async (hugeStream) => {
        const short =
          'FINAL_FAILURE ' + 'summary details; '.repeat(110) + ' OUT_END';
        const huge = 'y'.repeat(30_000) + ' ERR_END';
        const read = streamReader(
          hugeStream === 'stderr'
            ? { stdout: [short], stderr: [huge] }
            : { stdout: [huge], stderr: [short] },
        );
        const text = textOf(await callRead(read, { agentId: 'lane-1' }));

        expectFitsUntouched(text);
        expect(text).toContain(short);
        expect(text).toContain('ERR_END');
        expect(text).toMatch(
          /Showing the last \d+ of 30008 chars of line 1 of 1/,
        );
        expect(spooledWindow(text, '1-1')).toBe(`${huge}\n`);
      },
    );

    // Review r1 S2: each stream states its own range; no combined interval.
    it('states a separate, exact range for each stream', async () => {
      const read = streamReader({
        stdout: shortLines(300, 'O'),
        stderr: shortLines(250, 'E'),
      });
      const paged = textOf(
        await callRead(read, { agentId: 'lane-1', offset: 100, tail: 2 }),
      );
      expect(paged).toContain(
        'Showing lines 101-102 of 300 (298 omitted; pass offset/tail to page)',
      );
      expect(paged).toContain(
        'Showing lines 101-102 of 250 (248 omitted; pass offset/tail to page)',
      );
      expect(paged).not.toMatch(/Showing lines \d+-\d+ of 550/);
      expect(paged).toContain('**Lines:** 4 of 550 |');

      const tail = textOf(
        await callRead(read, { agentId: 'lane-1', tail: 50 }),
      );
      expect(tail).toContain(
        'Showing lines 251-300 of 300 (250 omitted; pass offset/tail to page)',
      );
      expect(tail).toContain(
        'Showing lines 201-250 of 250 (200 omitted; pass offset/tail to page)',
      );
      expect(tail).toContain('[O300] ok');
      expect(tail).toContain('[E250] ok');
    });
  });
});

// ---------------------------------------------------------------------------
// LSP reports (TASK_2026_559 Batch 26a)
// ---------------------------------------------------------------------------

describe('protocol-handlers › LSP reports (TASK_2026_559 Batch 26a)', () => {
  function lspCapabilities(
    lsp: Partial<IIDECapabilities['lsp']>,
  ): IIDECapabilities {
    return {
      lsp: {
        getDefinition: jest.fn().mockResolvedValue([]),
        getReferences: jest.fn().mockResolvedValue([]),
        getHover: jest.fn().mockResolvedValue(null),
        getTypeDefinition: jest.fn().mockResolvedValue([]),
        getSignatureHelp: jest.fn().mockResolvedValue(null),
        ...lsp,
      },
      editor: {} as IIDECapabilities['editor'],
      actions: {} as IIDECapabilities['actions'],
    };
  }

  async function callLspTool(
    name: 'ptah_lsp_definitions' | 'ptah_lsp_references',
    capabilities: IIDECapabilities | undefined,
    file = '/w/src/a.py',
  ): Promise<string> {
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({ ide: buildIDENamespace(capabilities) }),
    });
    const res = await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        params: { name, arguments: { file, line: 3, col: 4 } },
      }),
      deps,
    );
    expect(res.error).toBeUndefined();
    return (res.result as { content: Array<{ text: string }> }).content[0].text;
  }

  // FB: on the batch base the no-host lookup returned `[]`, rendered as
  // "Found: 0 definitions" — an empty answer that read as complete.
  it.each([['ptah_lsp_definitions'], ['ptah_lsp_references']] as const)(
    '%s: no-host definitions are not Found: 0',
    async (name) => {
      const text = await callLspTool(name, undefined);

      expect(text).toContain('Not available on this host');
      expect(text).toContain('mechanism: none');
      expect(text).toContain('language: python');
      expect(text).not.toMatch(/Found:/);
    },
  );

  it('shows the mechanism, approximations and cap before the locations', async () => {
    const report: LspLocationReport = {
      locations: [
        { file: '/w/src/zz-first.py', line: 11, column: 2 },
        { file: '/w/src/zz-second.py', line: 12, column: 3 },
      ],
      mechanism: 'text-scan',
      language: 'python',
      languageSupported: true,
      approximations: ['text-scan'],
      truncated: true,
    };
    const getReferencesReport = jest.fn().mockResolvedValue(report);
    const getReferences = jest.fn();

    const text = await callLspTool(
      'ptah_lsp_references',
      lspCapabilities({ getReferencesReport, getReferences }),
    );

    expect(getReferencesReport).toHaveBeenCalledWith('/w/src/a.py', 3, 4);
    expect(getReferences).not.toHaveBeenCalled();
    const order = [
      'Mechanism: text-scan; language: python',
      'Approximations: text-scan',
      'Truncated:',
      'Found: 2 references',
      'zz-first.py:11:2',
      'zz-second.py:12:3',
    ].map((needle) => text.indexOf(needle));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('an empty answer for a language the mechanism does not support is qualified', async () => {
    const getDefinitionReport = jest.fn().mockResolvedValue({
      locations: [],
      mechanism: 'symbol-index',
      language: 'kotlin',
      languageSupported: false,
      approximations: [],
    } satisfies LspLocationReport);

    const text = await callLspTool(
      'ptah_lsp_definitions',
      lspCapabilities({ getDefinitionReport }),
      '/w/src/Main.kt',
    );

    expect(text).toContain(
      'Mechanism: symbol-index; language: kotlin (not supported by this mechanism)',
    );
    expect(text).toContain(
      'Found: 0 definitions (qualified as above; not proof that none exist)',
    );
  });

  it('a host with only the array API answers provider-defined, the count unqualified', async () => {
    const getDefinition = jest
      .fn()
      .mockResolvedValue([{ file: '/w/src/b.ts', line: 7, column: 1 }]);

    const text = await callLspTool(
      'ptah_lsp_definitions',
      lspCapabilities({ getDefinition }),
      '/w/src/a.ts',
    );

    expect(getDefinition).toHaveBeenCalledWith('/w/src/a.ts', 3, 4);
    expect(text).toContain(
      'Mechanism: provider-defined; language: typescript (support unknown: not reported by the host)',
    );
    expect(text).toMatch(/Found: 1 definition\b(?! \()/);
    expect(text).toContain('b.ts:7:1');
  });

  // R26A-M1: an array-only host returns [] both for "no match" and for "no
  // provider for this language"; with support unknown the count is qualified.
  it.each([
    ['ptah_lsp_definitions', 'definitions'],
    ['ptah_lsp_references', 'references'],
  ] as const)(
    '%s: an empty answer from an array-only host is qualified',
    async (name, noun) => {
      const text = await callLspTool(name, lspCapabilities({}), '/w/src/a.py');

      expect(text).toContain(
        'language: python (support unknown: not reported by the host)',
      );
      expect(text).toContain(
        `Found: 0 ${noun} (qualified as above; not proof that none exist)`,
      );
    },
  );

  // R26A-M2: zero-based coordinates; line 0 / column 0 are real positions.
  it.each([
    ['ptah_lsp_definitions', 'getDefinitionReport'],
    ['ptah_lsp_references', 'getReferencesReport'],
  ] as const)('%s: renders line 0 and column 0', async (name, method) => {
    const report: LspLocationReport = {
      locations: [
        { file: '/w/src/a.ts', line: 0, column: 4 },
        { file: '/w/src/b.ts', line: 3, column: 0 },
      ],
      mechanism: 'symbol-index',
      language: 'typescript',
      languageSupported: true,
      approximations: [],
    };
    const text = await callLspTool(
      name,
      lspCapabilities({ [method]: jest.fn().mockResolvedValue(report) }),
      '/w/src/a.ts',
    );

    expect(text).toContain('`/w/src/a.ts:0:4`');
    expect(text).toContain('`/w/src/b.ts:3:0`');
  });

  it('legacy location arrays keep zero coordinates and omit only missing ones', () => {
    const text = formatLspDefinitions([
      { file: 'a.ts', line: 0, col: 0 },
      { file: 'b.ts', line: 5 },
      { file: 'c.ts' },
    ]);

    expect(text).toContain('`a.ts:0:0`');
    expect(text).toContain('`b.ts:5`');
    expect(text).toContain('`c.ts`');
    expect(formatLspReferences([])).toContain(
      'Found: 0 references (qualified as above; not proof that none exist)',
    );
  });
});

describe('MCP tool profile listing, eager loading and dispatch', () => {
  it.each([true, false])(
    'keeps the coding catalog stable and makes only Apps tools additionally eager (IDE=%s)',
    async (hasIDECapabilities) => {
      const deps = buildDeps({ hasIDECapabilities });
      const list = async (profile?: string) => {
        const response = await handleMCPRequest(
          makeRequest({ method: 'tools/list', _callerToolProfile: profile }),
          deps,
        );
        return (
          response.result as {
            tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
          }
        ).tools;
      };
      const coding = await list();
      const apps = await list('apps');
      expect(await list('coding')).toEqual(coding);
      expect(await list('admin')).toEqual(coding);
      // +2: run_check and HTTP-only run_check_wait. +1:
      // ptah_session_handoff, always-on (TASK_2026_655). +1:
      // ptah_agent_message_control (P1-E). +1: ptah_agent_message_ack (P2-G).
      // +1: ptah_session_clear_finished (TASK_2026_932). +4: the ptah_cron_*
      // read tools (issue #1400); +2 in TASK_2026_2299 (ptah_read_symbol and
      // ptah_grep); the five write tools are hidden from a
      // caller whose credential has no `cronWriteApproval`. +1:
      // ptah_lane_usage (TASK_2026_2405). +1: ptah_session_close (P6).
      // +1: ptah_knowledge_search (TASK_2026_2577).
      // +1: ptah_project_state_update, eager (TASK_2026_2581).
      expect(coding).toHaveLength(hasIDECapabilities ? 84 : 81);
      expect(coding.map((tool) => tool.name)).toContain(
        'ptah_artifact_publish',
      );
      expect(
        coding.find((tool) => tool.name === 'ptah_project_state_update')
          ?._meta?.['anthropic/alwaysLoad'],
      ).toBe(true);
      expect(coding.map((tool) => tool.name)).toEqual(
        expect.arrayContaining(['ptah_route_decide', 'ptah_outcome_report']),
      );
      expect(
        coding.find((tool) => tool.name === 'ptah_outcome_report')?._meta?.[
          'anthropic/alwaysLoad'
        ],
      ).toBeUndefined();
      // TASK_2026_2299: the navigation tools load eagerly, so a shell command
      // is never cheaper than a tool-search round trip.
      for (const name of [
        'ptah_read_symbol',
        'ptah_grep',
        'ptah_get_dependents',
        'ptah_get_symbol_index',
        'ptah_relevance_rank_files',
      ]) {
        expect(
          coding.find((tool) => tool.name === name)?._meta?.[
            'anthropic/alwaysLoad'
          ],
        ).toBe(true);
      }
      const unboundAppsTools = [...APPS_ONLY_TOOL_NAMES].filter(
        (name) => !isSpaceTool(name),
      );
      expect(
        apps.filter((tool) => !APPS_ONLY_TOOL_NAMES.has(tool.name)),
      ).toEqual(coding);
      expect(
        apps
          .filter((tool) => APPS_ONLY_TOOL_NAMES.has(tool.name))
          .map((tool) => tool.name),
      ).toEqual(unboundAppsTools);
      for (const name of APPS_ONLY_TOOL_NAMES) {
        expect(coding.some((tool) => tool.name === name)).toBe(false);
      }
      for (const name of unboundAppsTools) {
        expect(
          apps.find((tool) => tool.name === name)?._meta?.[
            'anthropic/alwaysLoad'
          ],
        ).toBe(true);
      }
    },
  );

  it.each([...APPS_ONLY_TOOL_NAMES])(
    'refuses %s under coding before touching a namespace',
    async (name) => {
      const update = jest.fn();
      const getState = jest.fn();
      const proposeSpec = jest.fn();
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          surface: { update, getState },
          dashboard: { proposeSpec },
        }),
      });
      for (const profile of [undefined, 'coding', 'admin']) {
        const result = agentToolResult(
          await handleMCPRequest(
            makeRequest({
              method: 'tools/call',
              _callerToolProfile: profile,
              _callerSessionId: 'session-coding',
              _callerBinding: {
                kind: 'session',
                sessionId: 'session-coding',
                capability: 'privileged',
              },
              params: { name, arguments: {} },
            }),
            deps,
          ),
        );
        expect(result.isError).toBe(true);
        expect(result.text).toContain(name);
        expect(result.text).toContain('available on the Apps page only');
      }
      expect(update).not.toHaveBeenCalled();
      expect(getState).not.toHaveBeenCalled();
      expect(proposeSpec).not.toHaveBeenCalled();
    },
  );

  it.each(['coding', 'apps'])(
    'execute_code help inherits the %s request context',
    async (profile) => {
      const deps = buildDeps({
        ptahAPI: buildPtahAPIStub({
          help: buildHelpMethod({ getCallerToolProfile }),
        }),
      });
      const result = agentToolResult(
        await handleMCPRequest(
          makeRequest({
            method: 'tools/call',
            _callerToolProfile: profile,
            params: {
              name: 'execute_code',
              arguments: { code: 'return await ptah.help()' },
            },
          }),
          deps,
        ),
      );
      expect(result.isError).not.toBe(true);
      expect(result.text.includes('ptah.surface')).toBe(profile === 'apps');
      expect(result.text.includes('ptah.dashboard')).toBe(profile === 'apps');
      expect(result.text).toContain('TASKS:');
    },
  );

  // TASK_2026_614 Batch 23: the request signal reaches the code's ptah calls.
  it('execute_code hands the request abort signal to the ptah methods it calls', async () => {
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        agent: {
          waitFor: jest.fn(async () => {
            seen = getExecutionAbortSignal();
            return { agentId: 'x', status: 'completed' };
          }),
        },
      }),
    });

    const result = agentToolResult(
      await handleMCPRequest(
        makeRequest({
          method: 'tools/call',
          _abortSignal: controller.signal,
          params: {
            name: 'execute_code',
            arguments: { code: "return await ptah.agent.waitFor('x')" },
          },
        }),
        deps,
      ),
    );

    expect(result.isError).not.toBe(true);
    expect(seen).toBe(controller.signal);
  });
});

// ---------------------------------------------------------------------------
// ptah_session_* (TASK_2026_584)
// ---------------------------------------------------------------------------

const SESSION_TOOLS = [
  'ptah_session_start',
  'ptah_session_send',
  'ptah_session_status',
  'ptah_session_read',
  'ptah_session_stop',
  'ptah_session_close',
  'ptah_session_clear_finished',
];

/** A real session namespace over a fake spawner: the caller comes from the request context. */
function sessionDeps(spawner: Partial<ISessionSpawner>) {
  const full = {
    takeHeldCompletions: jest.fn().mockReturnValue([]),
    ...spawner,
  } as unknown as ISessionSpawner;
  return buildDeps({
    ptahAPI: buildPtahAPIStub({
      session: buildSessionNamespace({
        getSpawner: () => full,
        getHandoff: () => undefined,
        getCallerSessionId,
      }),
    }),
  });
}

describe('protocol-handlers › session tools', () => {
  it('lists the six tools in the agent group, right after ptah_agent_list and ptah_lane_usage', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 's-list', method: 'tools/list' }),
        buildDeps(),
      ),
    );
    const at = names.indexOf('ptah_agent_list');
    expect(names[at + 1]).toBe('ptah_lane_usage');
    expect(names.slice(at + 2, at + 2 + SESSION_TOOLS.length)).toEqual(
      SESSION_TOOLS,
    );
  });

  it('drops them with the agent namespace toggle', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 's-off', method: 'tools/list' }),
        buildDeps({ disabledMcpNamespaces: ['agent'] }),
      ),
    );
    for (const tool of SESSION_TOOLS) expect(names).not.toContain(tool);
    expect(names).not.toContain('ptah_lane_usage');
  });

  it('serves a byte-identical tool list to every caller', async () => {
    const deps = buildDeps();
    const lists = await Promise.all(
      [
        {},
        { _callerSessionId: '11111111-2222-4333-8444-555555555555' },
        { _callerAgentId: 'agent-7' },
        { _callerWorkspaceRoot: '/ws' },
      ].map(async (extra) =>
        JSON.stringify(
          (
            await handleMCPRequest(
              makeRequest({ id: 's-b', method: 'tools/list', ...extra }),
              deps,
            )
          ).result,
        ),
      ),
    );
    for (const list of lists.slice(1)) expect(list).toBe(lists[0]);
  });

  it('takes the caller from the request context, not from the arguments', async () => {
    const status = jest.fn().mockReturnValue({ ok: true, children: [] });
    const takeHeldCompletions = jest.fn().mockReturnValue([]);
    const res = await handleMCPRequest(
      makeRequest({
        id: 's-caller',
        method: 'tools/call',
        params: { name: 'ptah_session_status', arguments: {} },
        _callerSessionId: 'tab-parent',
      }),
      sessionDeps({ status, takeHeldCompletions }),
    );

    expect(status).toHaveBeenCalledWith({
      callerSessionId: 'tab-parent',
      childSessionId: undefined,
    });
    expect(takeHeldCompletions).toHaveBeenCalledWith('tab-parent');
    expect(agentToolResult(res).text).toBe(
      'This session has no child sessions.',
    );
  });

  it('rejects a caller key in the arguments as isError', async () => {
    const start = jest.fn();
    const res = await handleMCPRequest(
      makeRequest({
        id: 's-forge',
        method: 'tools/call',
        params: {
          name: 'ptah_session_start',
          arguments: { task: 't', branch: 'b', callerSessionId: 'other-tab' },
        },
        _callerSessionId: 'tab-parent',
      }),
      sessionDeps({ start }),
    );

    expect(start).not.toHaveBeenCalled();
    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toMatch(/callerSessionId/);
  });

  it('delegates start, send, read and stop to the spawner', async () => {
    const child = {
      childSessionId: 'c-1',
      label: 'l',
      branch: 'b',
      baseRef: 'sha',
      worktreePath: '/wt',
      status: 'working',
      startedAt: 'now',
      deliverables: [],
      turnsSettled: 0,
      reportsDelivered: 0,
      reportsRefused: 0,
      subagentPtahTools: 'available',
    };
    const spawner = {
      start: jest.fn().mockResolvedValue({ ok: true, child }),
      send: jest
        .fn()
        .mockResolvedValue({ delivered: true, effect: 'held-until-turn-end' }),
      read: jest.fn().mockResolvedValue({
        ok: true,
        result: {
          child,
          transcript: 'TAIL',
          truncated: false,
          available: true,
        },
      }),
      stop: jest.fn().mockResolvedValue({
        ok: true,
        child,
        requestedSessionId: 'c-1',
        followed: false,
        alreadyEnded: false,
      }),
      close: jest.fn().mockResolvedValue({
        ok: true,
        childSessionId: 'c-1',
        label: child.label,
        alreadyFinished: false,
        cleared: true,
        tab: { outcome: 'closed' },
      }),
      clearFinished: jest
        .fn()
        .mockReturnValue({ ok: true, cleared: ['c-1'], skipped: [] }),
    };
    const deps = sessionDeps(spawner);
    const run = (name: string, args: Record<string, unknown>) =>
      handleMCPRequest(
        makeRequest({
          id: `s-${name}`,
          method: 'tools/call',
          params: { name, arguments: args },
          _callerSessionId: 'tab-parent',
        }),
        deps,
      );

    expect(
      agentToolResult(
        await run('ptah_session_start', { task: 't', branch: 'b' }),
      ).text,
    ).toMatch(/sessionId c-1/);
    expect(
      agentToolResult(
        await run('ptah_session_send', { sessionId: 'c-1', message: 'm' }),
      ).text,
    ).toMatch(/held and starts its next turn/);
    expect(
      agentToolResult(await run('ptah_session_read', { sessionId: 'c-1' }))
        .text,
    ).toMatch(/TAIL/);
    expect(
      agentToolResult(await run('ptah_session_stop', { sessionId: 'c-1' }))
        .text,
    ).toMatch(/remain/);
    expect(
      agentToolResult(await run('ptah_session_close', { sessionId: 'c-1' }))
        .text,
    ).toMatch(/Tab closed/);
    expect(
      agentToolResult(
        await run('ptah_session_clear_finished', { sessionIds: ['c-1'] }),
      ).text,
    ).toMatch(/Cleared 1 finished session\(s\): c-1/);
    expect(spawner.send).toHaveBeenCalledWith(
      expect.objectContaining({ callerSessionId: 'tab-parent', mode: 'queue' }),
    );
  });

  it('appends held completions to the result', async () => {
    const res = await handleMCPRequest(
      makeRequest({
        id: 's-held',
        method: 'tools/call',
        params: { name: 'ptah_session_status', arguments: {} },
        _callerSessionId: 'tab-parent',
      }),
      sessionDeps({
        status: jest.fn().mockReturnValue({ ok: true, children: [] }),
        takeHeldCompletions: jest.fn().mockReturnValue([
          {
            childSessionId: 'c-1',
            turn: 1,
            verdict: 'unverified',
            text: '<agent-lane-completed turn="1"/>',
          },
        ]),
      }),
    );

    const { text } = agentToolResult(res);
    expect(text).toMatch(/Held while this session was not live:/);
    expect(text).toMatch(/<agent-lane-completed turn="1"\/>/);
  });

  it('a host without a spawner answers with the named error, not a crash', async () => {
    const res = await handleMCPRequest(
      makeRequest({
        id: 's-none',
        method: 'tools/call',
        params: { name: 'ptah_session_status', arguments: {} },
        _callerSessionId: 'tab-parent',
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          session: buildSessionNamespace({
            getSpawner: () => undefined,
            getHandoff: () => undefined,
            getCallerSessionId,
          }),
        }),
      }),
    );

    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toMatch(/Agent sessions are unavailable/);
  });
});

// ---------------------------------------------------------------------------
// ptah_session_handoff (TASK_2026_655)
// ---------------------------------------------------------------------------

const HANDOFF_ARGS = {
  handoffPath: '/repo/HANDOFF.md',
  prompt: 'Continue from /repo/HANDOFF.md',
};

/** A real session namespace over a fake handoff service and no spawner. */
function handoffDeps(
  handoff:
    (Pick<ISessionHandoff, 'handoff'> & Partial<ISessionHandoff>) | undefined,
) {
  const service: ISessionHandoff | undefined = handoff
    ? { acknowledge: jest.fn(), status: jest.fn(), ...handoff }
    : undefined;
  return buildDeps({
    ptahAPI: buildPtahAPIStub({
      session: buildSessionNamespace({
        getSpawner: () => undefined,
        getHandoff: () => service,
        getCallerSessionId,
      }),
    }),
  });
}

describe('protocol-handlers › ptah_session_handoff', () => {
  it('is listed once, always-on, right after ptah_session_link_task', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'h-list', method: 'tools/list' }),
        buildDeps(),
      ),
    );
    expect(names.filter((n) => n === 'ptah_session_handoff')).toHaveLength(1);
    expect(names[names.indexOf('ptah_session_link_task') + 1]).toBe(
      'ptah_session_handoff',
    );
  });

  it('stays listed when the agent namespace toggle is off', async () => {
    const names = listedToolNames(
      await handleMCPRequest(
        makeRequest({ id: 'h-off', method: 'tools/list' }),
        buildDeps({ disabledMcpNamespaces: ['agent'] }),
      ),
    );
    expect(names).toContain('ptah_session_handoff');
    expect(names).not.toContain('ptah_session_start');
  });

  it('routes to the handoff service with the transport caller, not an argument', async () => {
    const handoff = jest.fn().mockResolvedValue({
      ok: true,
      tabId: 'tab-new',
      label: 'Continued: parser',
      workspaceRoot: '/repo',
      cwd: '/repo',
      tabOpened: true,
      adoptedLanes: [],
      adoptedChildSessions: [],
    });
    const res = await handleMCPRequest(
      makeRequest({
        id: 'h-call',
        method: 'tools/call',
        params: { name: 'ptah_session_handoff', arguments: HANDOFF_ARGS },
        _callerSessionId: 'tab-parent',
      }),
      handoffDeps({ handoff }),
    );

    expect(handoff).toHaveBeenCalledWith({
      ...HANDOFF_ARGS,
      callerSessionId: 'tab-parent',
    });
    const { text, isError } = agentToolResult(res);
    expect(isError).toBeFalsy();
    expect(text).toMatch(/tab tab-new/);
    expect(text).toMatch(/tabOpened: true/);
  });

  it('rejects a caller key in the arguments as isError without calling the service', async () => {
    const handoff = jest.fn();
    const res = await handleMCPRequest(
      makeRequest({
        id: 'h-forge',
        method: 'tools/call',
        params: {
          name: 'ptah_session_handoff',
          arguments: { ...HANDOFF_ARGS, callerSessionId: 'victim' },
        },
        _callerSessionId: 'tab-parent',
      }),
      handoffDeps({ handoff }),
    );
    expect(agentToolResult(res).isError).toBe(true);
    expect(handoff).not.toHaveBeenCalled();
  });

  it('a host without a handoff service answers with the named error', async () => {
    const res = await handleMCPRequest(
      makeRequest({
        id: 'h-none',
        method: 'tools/call',
        params: { name: 'ptah_session_handoff', arguments: HANDOFF_ARGS },
        _callerSessionId: 'tab-parent',
      }),
      handoffDeps(undefined),
    );
    const { text, isError } = agentToolResult(res);
    expect(isError).toBe(true);
    expect(text).toMatch(/Session handoff is unavailable/);
  });
});

describe('protocol-handlers › route and outcome registration', () => {
  it('returns isError and notifies observers when a lifecycle handler throws', async () => {
    const onToolResult = jest.fn();
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({
        tasks: {
          cleanupCompleted: jest
            .fn()
            .mockRejectedValue(new Error('cleanup exploded')),
        },
      }),
      onToolResult,
    });
    const response = await handleMCPRequest(
      makeRequest({
        id: 'cleanup-throws',
        method: 'tools/call',
        params: {
          name: 'ptah_task_cleanup_completed',
          arguments: {
            runId: 'run-1',
            taskId: 'TASK_2026_898_c1a5',
            workspaceRoot: process.cwd(),
          },
        },
      }),
      deps,
    );
    expect(agentToolResult(response).isError).toBe(true);
    expect(onToolResult).toHaveBeenCalledWith(
      'cleanup-throws',
      'cleanup exploded',
      true,
    );
  });
  it('keeps route listed after handoff with agent disabled and outcome deferred', async () => {
    const response = await handleMCPRequest(
      makeRequest({ method: 'tools/list' }),
      buildDeps({ disabledMcpNamespaces: ['agent'] }),
    );
    const tools = (
      response.result as {
        tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
      }
    ).tools;
    const names = tools.map((tool) => tool.name);
    expect(names[names.indexOf('ptah_session_handoff') + 1]).toBe(
      'ptah_session_handoff_ack',
    );
    expect(names[names.indexOf('ptah_session_handoff') + 2]).toBe(
      'ptah_task_close_out',
    );
    expect(names[names.indexOf('ptah_session_handoff') + 3]).toBe(
      'ptah_task_close_out_status',
    );
    expect(names[names.indexOf('ptah_session_handoff') + 4]).toBe(
      'ptah_task_cleanup_completed',
    );
    // The four cron read tools sit between the lifecycle and route tools.
    expect(names[names.indexOf('ptah_session_handoff') + 5]).toBe(
      'ptah_cron_list',
    );
    expect(names[names.indexOf('ptah_session_handoff') + 9]).toBe(
      'ptah_route_decide',
    );
    expect(names).toContain('ptah_outcome_report');
    expect(
      tools.find((tool) => tool.name === 'ptah_outcome_report')?._meta?.[
        'anthropic/alwaysLoad'
      ],
    ).toBeUndefined();
  });

  it('exposes only caller-bound decide in the execute_code registry and keeps the host route intact', async () => {
    const decide = jest
      .fn()
      .mockResolvedValue({ taskType: 'FEATURE', depth: 'Full' });
    const hostRoute = {
      decide,
      rankForSpawn: jest.fn(),
      spawnFacts: jest.fn(),
      recordBypass: jest.fn(),
      markPrimaryDispatched: jest.fn(),
      verifyUserPin: jest.fn(),
    };
    const deps = buildDeps({ ptahAPI: buildPtahAPIStub({ route: hostRoute }) });
    const caller = {
      _callerSessionId: 'parent-session',
      _callerAgentId: 'lane-a',
      _callerBinding: {
        kind: 'agent',
        capability: 'privileged',
        agentId: 'lane-a',
      } as const,
    };
    const args = { stage: 'pre-flight', request: 'review the parser' };
    const code = `
      const callable = [];
      await ptah.route.decide(${JSON.stringify(args)}, { sessionKey: 'parent-session' });
      callable.push('decide');
      for (const method of ${JSON.stringify(Object.keys(hostRoute).filter((key) => key !== 'decide'))}) {
        try { await ptah.route[method]({}); callable.push(method); } catch {}
      }
      return callable.join(',');
    `;
    const script = await handleMCPRequest(
      makeRequest({
        ...caller,
        method: 'tools/call',
        params: { name: 'execute_code', arguments: { code } },
      }),
      deps,
    );
    expect(agentToolResult(script).isError).toBeFalsy();
    expect(agentToolResult(script).text).toContain('decide');
    for (const method of Object.keys(hostRoute).filter(
      (key) => key !== 'decide',
    )) {
      expect(agentToolResult(script).text).not.toContain(method);
    }
    expect(decide).toHaveBeenCalledWith(args, { sessionKey: 'lane-a' });
    const direct = await handleMCPRequest(
      makeRequest({
        ...caller,
        method: 'tools/call',
        params: { name: 'ptah_route_decide', arguments: args },
      }),
      deps,
    );
    expect(agentToolResult(direct).isError).toBeFalsy();
    expect(decide).toHaveBeenLastCalledWith(args, {
      sessionKey: 'lane-a',
      deadlineAtMs: expect.any(Number),
    });
    expect(deps.ptahAPI.route).toBe(hostRoute);
  });

  it('filters a parent grant and rejects host-only ranking through the execute_code bridge', async () => {
    const inventory = userLaneInventory([]);
    const registry = new UserLanePinRegistry();
    registry.noteUserMessage({ tabId: 'parent', text: 'Use Codex' }, inventory);
    const decide = jest.fn().mockResolvedValue({
      stage: 'gate-0.1',
      phases: [
        {
          phase: 'build',
          warnings: [],
          do: { tool: 'ptah_agent_spawn', args: { cli: 'kimi' } },
        },
      ],
    });
    const spawn = jest.fn().mockResolvedValue({
      agentId: 'started',
      cli: 'kimi',
      status: 'running',
    });
    const agent = buildAgentNamespace({
      agentProcessManager: Object.assign(
        Object.create(AgentProcessManager.prototype) as AgentProcessManager,
        { spawn },
      ),
      cliDetectionService: Object.create(
        CliDetectionService.prototype,
      ) as CliDetectionService,
      getWorkspaceRoot: () => '/ws',
      logger: buildDeps().logger,
    });
    const rankForSpawn = jest.fn().mockResolvedValue({
      kind: 'chosen',
      executor: { cli: 'kimi' },
      alternative: null,
      facts: {
        routeId: 'rank',
        phaseId: 'build',
        laneId: 'kimi',
        source: 'ranking',
        model: 'lane-default',
        effort: 'lane-default',
        decisionModel: null,
        proposalConfidence: null,
      },
    });
    const route = buildRouteNamespace({
      agent,
      hasIDECapabilities: false,
      isUserPinRecordingActive: () => true,
      readUserLaneInventory: () => inventory,
      readSpawnRoutingPolicy: () => 'enforce',
      container: {
        isRegistered: (token) =>
          token === LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY ||
          token === LANE_ROUTING_TOKENS.ROUTE_DECIDE_SERVICE,
        resolve: <T>(token: symbol) =>
          (token === LANE_ROUTING_TOKENS.USER_LANE_PIN_REGISTRY
            ? registry
            : { decide, rankForSpawn }) as T,
      },
    });
    const deps = buildDeps({ ptahAPI: buildPtahAPIStub({ route, agent }) });
    const args = {
      stage: 'gate-0.1',
      request: 'review parser',
      taskType: 'FEATURE',
      depth: 'Full',
      phases: [{ id: 'build', kind: 'implement' }],
      pins: [
        {
          phaseId: 'build',
          executor: 'codex',
          pinReason: 'parent requested it',
        },
      ],
    };
    const code = `
      const card = await ptah.route.decide(${JSON.stringify(args)}, { sessionKey: 'parent' });
      const started = await ptah.agent.spawn({ task: 'use Codex', cli: 'codex', model: 'stale-model', pinReason: 'parent asked' });
      if (!started.notice.includes('Only the user')) return 'missing warning';
      try { await ptah.route.rankForSpawn({}); return 'unexpected'; }
      catch { return card.phases[0].warnings[0].code; }
    `;
    const result = await handleMCPRequest(
      makeRequest({
        _callerSessionId: 'parent',
        _callerAgentId: 'lane',
        _callerBinding: {
          kind: 'agent',
          capability: 'privileged',
          agentId: 'lane',
        },
        method: 'tools/call',
        params: { name: 'execute_code', arguments: { code } },
      }),
      deps,
    );
    expect(agentToolResult(result).isError).toBeFalsy();
    expect(agentToolResult(result).text).toContain('pin-not-user-named');
    expect(decide.mock.calls[0][0].pins).toEqual([]);
    expect(rankForSpawn).toHaveBeenCalledTimes(1);
    expect(rankForSpawn.mock.calls[0][0]).not.toHaveProperty('pin');
    expect(spawn).toHaveBeenCalledTimes(1);
    expect(spawn.mock.calls[0][0]).toMatchObject({ cli: 'kimi' });
    expect(spawn.mock.calls[0][0].model).not.toBe('stale-model');
  });

  it('dispatches route and outcome through their handlers', async () => {
    const decide = jest
      .fn()
      .mockResolvedValue({ taskType: 'FEATURE', depth: 'Full' });
    const deps = buildDeps({
      ptahAPI: buildPtahAPIStub({ route: { decide } }),
    });
    const route = await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        params: {
          name: 'ptah_route_decide',
          arguments: { stage: 'pre-flight', request: 'ship the parser' },
        },
      }),
      deps,
    );
    expect(decide).toHaveBeenCalledWith(
      { stage: 'pre-flight', request: 'ship the parser' },
      { deadlineAtMs: expect.any(Number) },
    );
    expect(agentToolResult(route).isError).toBeFalsy();

    const outcome = await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        params: {
          name: 'ptah_outcome_report',
          arguments: {
            kind: 'review',
            target: { runId: 'subagent:a1' },
            verdict: 'approved',
          },
        },
      }),
      deps,
    );
    expect(agentToolResult(outcome).isError).toBeFalsy();
    expect(agentToolResult(outcome).text).toContain(
      'outcome store unavailable',
    );
  });

  it('answers a throwing outcome store resolver with a tool error, not a JSON-RPC error (P6 re-review N-2)', async () => {
    const response = await handleMCPRequest(
      makeRequest({
        method: 'tools/call',
        params: {
          name: 'ptah_outcome_report',
          arguments: {
            kind: 'review',
            target: { runId: 'subagent:a1' },
            verdict: 'approved',
          },
        },
      }),
      buildDeps({
        resolveOutcomeReport: () => {
          throw new Error('STATE_STORAGE is not registered');
        },
      }),
    );
    expect(response.error).toBeUndefined();
    expect(agentToolResult(response)).toEqual({
      isError: true,
      text: expect.stringContaining('STATE_STORAGE is not registered'),
    });
  });
});

// ---------------------------------------------------------------------------
// ptah_run_check — the folder it runs in (TASK_2026_597 S4-a review S1).
// No Nx is installed in these temp trees, so the tool stops at "Nx was not
// found in this workspace (<folder>)" — which names the folder it resolved,
// without spawning anything.
// ---------------------------------------------------------------------------

describe('protocol-handlers › ptah_run_check workspace root (S4-a S1)', () => {
  let mainRoot: string;
  let worktree: string;
  let outside: string;

  beforeEach(() => {
    mainRoot = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-s1-main-')),
    );
    worktree = path.join(mainRoot, '.claude-worktrees', 'lane');
    fs.mkdirSync(worktree, { recursive: true });
    outside = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-s1-out-')),
    );
  });

  afterEach(() => {
    fs.rmSync(mainRoot, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  async function runCheckCall(
    declared: string | undefined,
    folders: string[],
  ): Promise<{
    text: string;
    isError: boolean;
    structured?: Record<string, unknown>;
  }> {
    const res = await handleMCPRequest(
      makeRequest({
        id: 's1-run-check',
        method: 'tools/call',
        params: {
          name: 'ptah_run_check',
          arguments: { project: 'app', targets: ['lint'] },
        },
        ...(declared !== undefined ? { _callerWorkspaceRoot: declared } : {}),
      }),
      buildDeps({ workspaceProvider: knownFolders(...folders) }),
    );
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
    };
    return {
      text: result.content[0].text,
      isError: result.isError === true,
      structured: result.structuredContent,
    };
  }

  it('runs in a declared worktree inside an open folder, and names it in text and structuredContent', async () => {
    const reply = await runCheckCall(worktree, [mainRoot]);
    expect(reply.text).toContain(
      `Nx was not found in this workspace (${worktree})`,
    );
    expect(reply.structured).toMatchObject({
      cwd: worktree,
      verdict: 'not_run',
    });
  });

  it('runs in the host record of a declared open folder', async () => {
    const reply = await runCheckCall(mainRoot, [outside, mainRoot]);
    expect(reply.structured).toMatchObject({ cwd: mainRoot });
  });

  it('refuses a declared root outside every open folder instead of using the first one', async () => {
    const reply = await runCheckCall(outside, [mainRoot]);
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('nothing was run');
    expect(reply.text).toContain(outside);
    expect(reply.text).not.toContain('Nx was not found');
    expect(reply.structured).toBeUndefined();
  });

  it('refuses a declared directory inside an open folder that does not exist', async () => {
    const reply = await runCheckCall(path.join(mainRoot, 'missing'), [
      mainRoot,
    ]);
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('nothing was run');
  });

  it('refuses an MCP call that declares no root, even with one folder open', async () => {
    const reply = await runCheckCall(undefined, [mainRoot]);
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('declared no workspace root');
    expect(reply.structured).toBeUndefined();
  });
});

describe('protocol-handlers › ptah_run_check HTTP jobs', () => {
  let root: string;
  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-job-')));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const call = (
    name: string,
    arguments_: Record<string, unknown>,
    extra: Partial<MCPRequest> = {},
  ) =>
    makeRequest({
      id: `${name}-${Math.random()}`,
      method: 'tools/call',
      params: { name, arguments: arguments_ },
      _callerWorkspaceRoot: root,
      _callerSessionId: 'session-a',
      _callerAgentId: 'agent-a',
      ...extra,
    });
  const reply = (res: MCPResponse) => {
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
      structuredContent?: Record<string, unknown>;
    };
    return {
      text: result.content[0].text,
      isError: result.isError === true,
      structured: result.structuredContent,
    };
  };
  const passed = (): import('./run-check.tool').RunCheckOutcome => ({
    isError: false,
    text: 'ptah_run_check app [lint]: PASSED',
    logPath: path.join(root, '.ptah', 'tmp', 'checks', 'run.log'),
    structured: {
      cwd: root,
      project: 'app',
      targets: ['lint'],
      verdict: 'passed' as const,
      exitCode: 0,
    },
  });

  it('returns the unchanged final reply when an HTTP check finishes quickly', async () => {
    const res = await handleMCPRequest(
      call('ptah_run_check', { project: 'app', targets: ['lint'] }),
      buildDeps({
        workspaceProvider: knownFolders(root),
        runCheck: jest.fn(async () => passed()),
      }),
    );
    expect(reply(res)).toMatchObject({
      isError: false,
      text: 'ptah_run_check app [lint]: PASSED',
      structured: { verdict: 'passed', exitCode: 0 },
    });
  });

  it('returns RUNNING with a job id, then collects the completed reply', async () => {
    jest.useFakeTimers();
    try {
      let finish!: () => void;
      let started!: () => void;
      const pending = new Promise<void>((resolve) => (finish = resolve));
      const launched = new Promise<void>((resolve) => (started = resolve));
      const deps = buildDeps({
        workspaceProvider: knownFolders(root),
        runCheck: jest.fn(async () => {
          started();
          await pending;
          return passed();
        }),
      });
      const start = handleMCPRequest(
        call('ptah_run_check', { project: 'app', targets: ['lint'] }),
        deps,
      );
      await launched;
      await jest.advanceTimersByTimeAsync(45_000);
      const running = reply(await start);
      expect(running).toMatchObject({
        isError: false,
        structured: { verdict: 'running', jobId: expect.any(String) },
      });
      expect(running.text).toContain('Full log:');
      finish();
      await Promise.resolve();
      await Promise.resolve();
      const collected = reply(
        await handleMCPRequest(
          call('ptah_run_check_wait', {
            jobId: running.structured?.['jobId'],
            timeoutSec: 0,
          }),
          deps,
        ),
      );
      expect(collected.structured).toMatchObject({ verdict: 'passed' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('cancels via wait, hides foreign ids, and does not kill a job on request abort', async () => {
    const requestAbort = new AbortController();
    let jobSignal: AbortSignal | undefined;
    let finish!: () => void;
    let started!: () => void;
    const pending = new Promise<void>((resolve) => (finish = resolve));
    const launched = new Promise<void>((resolve) => (started = resolve));
    const deps = buildDeps({
      workspaceProvider: knownFolders(root),
      runCheck: jest.fn(async (_args, runDeps) => {
        jobSignal = runDeps.signal;
        started();
        jobSignal?.addEventListener('abort', finish, { once: true });
        await pending;
        return {
          ...passed(),
          text: 'ptah_run_check app [lint]: CANCELLED',
          structured: { ...passed().structured, verdict: 'cancelled' as const },
        };
      }),
    });
    const starting = handleMCPRequest(
      call(
        'ptah_run_check',
        { project: 'app', targets: ['lint'] },
        { _abortSignal: requestAbort.signal },
      ),
      deps,
    );
    await launched;
    requestAbort.abort();
    const running = reply(await starting);
    const jobId = running.structured?.['jobId'] as string;
    expect(jobSignal?.aborted).toBe(false);
    expect(running.structured).toMatchObject({ verdict: 'running', jobId });
    const foreign = reply(
      await handleMCPRequest(
        call(
          'ptah_run_check_wait',
          { jobId },
          { _callerSessionId: 'session-b', _callerAgentId: 'agent-b' },
        ),
        deps,
      ),
    );
    expect(foreign.text).toBe(
      'unknown or expired job id; the full log stays under .ptah/tmp/checks',
    );
    const cancelled = reply(
      await handleMCPRequest(
        call('ptah_run_check_wait', { jobId, cancel: true, timeoutSec: 1 }),
        deps,
      ),
    );
    expect(jobSignal?.aborted).toBe(true);
    expect(cancelled.structured).toMatchObject({ verdict: 'cancelled' });
  });
});

describe('protocol-handlers › caller capability', () => {
  function toolNames(res: MCPResponse): string[] {
    const result = res.result as { tools: Array<{ name: string }> } | undefined;
    return (result?.tools ?? []).map((tool) => tool.name);
  }

  it('hides write and execute tools from a read-only caller', async () => {
    const names = toolNames(
      await handleMCPRequest(
        makeRequest({
          id: 'cap-list',
          method: 'tools/list',
          _callerCapability: 'read-only',
        }),
        buildDeps(),
      ),
    );
    expect(names).toContain('ptah_workspace_analyze');
    expect(names).toContain('ptah_task_check');
    expect(names).not.toContain('execute_code');
    expect(names).not.toContain('ptah_task_create');
    expect(names).not.toContain('execute_code');
    expect(names).not.toContain('ptah_browser_status');
  });

  it('denies a direct call of a hidden write tool and of execute_code', async () => {
    for (const name of ['execute_code', 'ptah_task_create'] as const) {
      const response = await handleMCPRequest(
        makeRequest({
          id: 7,
          method: 'tools/call',
          _callerCapability: 'read-only',
          params: { name, arguments: {} },
        }),
        buildDeps(),
      );
      expect(response.id).toBe(7);
      expect(response.error).toEqual({
        code: MCP_CALLER_FORBIDDEN_CODE,
        message: MCP_TOOL_DENIED_MESSAGE,
      });
    }
  });

  it('allows a lane-report caller to report its own agent identity', async () => {
    const report = jest
      .fn()
      .mockResolvedValue({ delivered: true, parentSessionId: 'parent-1' });
    const response = await handleMCPRequest(
      makeRequest({
        id: 'lane-report-own',
        method: 'tools/call',
        _callerCapability: 'lane-report',
        _callerAgentId: 'lane-a',
        params: {
          name: 'ptah_agent_report',
          arguments: { message: 'completed' },
        },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          agent: { report } as unknown as PtahAPI['agent'],
        }),
      }),
    );
    expect(response.error).toBeUndefined();
    expect(report).toHaveBeenCalledWith({
      agentId: 'lane-a',
      message: 'completed',
      summary: undefined,
    });
  });

  const agentWith = (agent: object): PtahAPI['agent'] =>
    agent as PtahAPI['agent'];

  it('lets a lane-report caller ack a message', async () => {
    const ack = jest.fn().mockResolvedValue({
      ok: false,
      messageId: '11111111-1111-4111-8111-111111111111',
      code: 'ack-before-delivery',
    });
    const response = await handleMCPRequest(
      makeRequest({
        id: 'lane-report-ack',
        method: 'tools/call',
        _callerCapability: 'lane-report',
        _callerAgentId: 'lane-a',
        params: {
          name: 'ptah_agent_message_ack',
          arguments: {
            messageId: '11111111-1111-4111-8111-111111111111',
            state: 'read',
          },
        },
      }),
      buildDeps({ ptahAPI: buildPtahAPIStub({ agent: agentWith({ ack }) }) }),
    );
    expect(response.error).toBeUndefined();
    expect(ack).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      'read',
      undefined,
    );
  });

  it('denies lane-report calls that target another agent or write', async () => {
    for (const [name, args] of [
      ['ptah_agent_report', { agentId: 'lane-b', message: 'spoofed' }],
      ['ptah_agent_message_status', { agentId: 'lane-b', messageId: 'id' }],
      ['ptah_agent_message', { agentId: 'lane-b', message: 'lane-to-lane' }],
      [
        'ptah_agent_message_control',
        {
          agentId: 'lane-b',
          messageId: '11111111-1111-4111-8111-111111111111',
          action: 'cancel',
        },
      ],
      ['ptah_task_create', { title: 'not allowed' }],
    ] as const) {
      const response = await handleMCPRequest(
        makeRequest({
          id: 'lane-report-denied',
          method: 'tools/call',
          _callerCapability: 'lane-report',
          _callerAgentId: 'lane-a',
          params: { name, arguments: args },
        }),
        buildDeps(),
      );
      expect(response.error).toEqual({
        code: MCP_CALLER_FORBIDDEN_CODE,
        message: MCP_TOOL_DENIED_MESSAGE,
      });
    }
  });

  it('lists read and report tools for lane-report without write tools', async () => {
    const names = toolNames(
      await handleMCPRequest(
        makeRequest({
          id: 'lane-report-list',
          method: 'tools/list',
          _callerCapability: 'lane-report',
          _callerAgentId: 'lane-a',
        }),
        buildDeps(),
      ),
    );
    expect(names).toContain('ptah_workspace_analyze');
    expect(names).toContain('ptah_agent_report');
    expect(names).toContain('ptah_agent_message_status');
    expect(names).toContain('ptah_agent_message_ack');
    expect(names).not.toContain('ptah_agent_message');
    expect(names).not.toContain('ptah_agent_message_control');
    expect(names).not.toContain('ptah_agent_spawn');
    expect(names).not.toContain('ptah_task_create');
    expect(names).not.toContain('execute_code');
  });

  it('keeps execute_code when the request has no capability stamp', async () => {
    const names = toolNames(
      await handleMCPRequest(
        makeRequest({ id: 'cap-open', method: 'tools/list' }),
        buildDeps(),
      ),
    );
    expect(names).toContain('execute_code');
    expect(names).toContain('ptah_task_create');
  });
});

describe('protocol-handlers › phase tool profile', () => {
  const appsTool = [...APPS_ONLY_TOOL_NAMES][0];
  const phaseBinding = {
    kind: 'agent' as const,
    agentId: 'lane-a',
    capability: 'privileged' as const,
    phaseKind: 'implement',
    disallowedTools: ['ptah_browser_navigate', 'ptah_task_create'],
  };

  function toolNames(res: MCPResponse): string[] {
    const result = res.result as { tools: Array<{ name: string }> } | undefined;
    return (result?.tools ?? []).map((tool) => tool.name);
  }

  async function listed(
    request: Partial<MCPRequest>,
    deps: Partial<ProtocolHandlerDependencies> = {},
  ): Promise<string[]> {
    return toolNames(
      await handleMCPRequest(
        makeRequest({ id: 'phase-list', method: 'tools/list', ...request }),
        buildDeps(deps),
      ),
    );
  }

  it('hides phase-denied tools from tools/list', async () => {
    const names = await listed({
      _callerAgentId: 'lane-a',
      _callerBinding: phaseBinding,
    });
    expect(names).not.toContain('ptah_browser_navigate');
    expect(names).not.toContain('ptah_task_create');
    expect(names).toContain('ptah_workspace_analyze');
    expect(names).toContain('ptah_browser_screenshot');
  });

  it('rejects tools/call for a tool the phase profile hides', async () => {
    const response = await handleMCPRequest(
      makeRequest({
        id: 11,
        method: 'tools/call',
        _callerAgentId: 'lane-a',
        _callerBinding: phaseBinding,
        params: { name: 'ptah_task_create', arguments: { title: 'hidden' } },
      }),
      buildDeps(),
    );
    expect(response.id).toBe(11);
    expect(response.error).toEqual({
      code: MCP_CALLER_FORBIDDEN_CODE,
      message: MCP_TOOL_DENIED_MESSAGE,
    });
  });

  it('refuses execute_code through the same phase credential', async () => {
    const response = await handleMCPRequest(
      makeRequest({
        id: 12,
        method: 'tools/call',
        _callerAgentId: 'lane-a',
        _callerBinding: phaseBinding,
        params: {
          name: 'execute_code',
          arguments: { code: 'ptah.tasks.create({})' },
        },
      }),
      buildDeps(),
    );
    expect(response.error).toEqual({
      code: MCP_CALLER_FORBIDDEN_CODE,
      message: MCP_TOOL_DENIED_MESSAGE,
    });
  });

  it('still dispatches a tool the phase profile does not name', async () => {
    const response = await handleMCPRequest(
      makeRequest({
        id: 'phase-allowed',
        method: 'tools/call',
        _callerAgentId: 'lane-a',
        _callerBinding: phaseBinding,
        params: { name: 'ptah_search_files', arguments: {} },
      }),
      buildDeps(),
    );
    expect(response.error?.code).not.toBe(MCP_CALLER_FORBIDDEN_CODE);
    expect(response.result).toMatchObject({ isError: true });
  });

  it('leaves an absent phase and an empty phase list unfiltered, and fails closed on malformed lists', async () => {
    const open = await listed({ _callerAgentId: 'lane-a' });
    const empty = await listed({
      _callerAgentId: 'lane-a',
      _callerBinding: { ...phaseBinding, disallowedTools: [] },
    });
    const blank = await listed({
      _callerAgentId: 'lane-a',
      _callerBinding: { ...phaseBinding, disallowedTools: ['', '  '] },
    });
    const session = await listed({
      _callerSessionId: 'tab-1',
      _callerBinding: {
        kind: 'session',
        sessionId: 'tab-1',
        capability: 'privileged',
        phaseKind: 'review',
      },
    });
    expect(empty).toEqual(open);
    expect(blank).not.toContain('execute_code');
    expect(blank).not.toContain('ptah_task_create');
    expect(session).not.toContain('execute_code');
    expect(session).not.toContain('ptah_task_create');
    expect(empty).toContain('execute_code');
    expect(open).toContain('execute_code');
    expect(open).toContain('ptah_browser_navigate');
    expect(open).toContain('ptah_task_create');
  });

  it('keeps browser tools callable for visual-review when that profile denies none', async () => {
    const visualReview = {
      kind: 'agent' as const,
      agentId: 'lane-visual',
      capability: 'privileged' as const,
      phaseKind: 'visual-review',
      disallowedTools: [] as const,
    };
    const names = await listed({
      _callerAgentId: 'lane-visual',
      _callerBinding: visualReview,
    });
    expect(names).toContain('ptah_browser_navigate');
    expect(names).toContain('ptah_browser_screenshot');
    const response = await handleMCPRequest(
      makeRequest({
        id: 'visual-review-browser',
        method: 'tools/call',
        _callerAgentId: 'lane-visual',
        _callerBinding: visualReview,
        params: { name: 'ptah_browser_navigate', arguments: {} },
      }),
      buildDeps(),
    );
    expect(response.error?.code).not.toBe(MCP_CALLER_FORBIDDEN_CODE);
    expect(response.result).toMatchObject({ isError: true });
  });

  it('keeps namespace, coding-profile, and capability filters beside the phase filter', async () => {
    const names = await listed(
      {
        _callerAgentId: 'lane-a',
        _callerCapability: 'read-only',
        _callerBinding: {
          ...phaseBinding,
          capability: 'read-only',
          disallowedTools: ['ptah_task_get', 'ptah_web_search'],
        },
      },
      { disabledMcpNamespaces: ['browser'] },
    );
    expect(names).not.toContain('ptah_browser_navigate');
    expect(names).not.toContain('ptah_browser_screenshot');
    expect(names).not.toContain('ptah_task_get');
    expect(names).not.toContain('ptah_web_search');
    expect(names).not.toContain('execute_code');
    expect(names).not.toContain(appsTool);
    expect(names).toContain('ptah_workspace_analyze');
    expect(names).toContain('ptah_search_files');

    const appsNames = await listed({
      _callerToolProfile: 'apps',
      _callerSessionId: 'tab-apps',
      _callerBinding: {
        kind: 'session',
        sessionId: 'tab-apps',
        capability: 'privileged',
        toolProfile: 'apps',
        phaseKind: 'visual-review',
        disallowedTools: [appsTool],
      },
    });
    expect(appsNames).not.toContain(appsTool);
    expect(appsNames).toContain('ptah_workspace_analyze');
    const otherAppsTool = [...APPS_ONLY_TOOL_NAMES].find(
      (name) => name !== appsTool,
    );
    expect(otherAppsTool).toBeDefined();
    expect(appsNames).toContain(otherAppsTool);
  });
});

describe('protocol-handlers › navigation tools bind workspaceRoot to a known root (TASK_2026_2299)', () => {
  let root: string;
  let outside: string;

  beforeEach(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-nav-')));
    outside = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-nav-out-')),
    );
    fs.mkdirSync(path.join(root, 'sub'));
    fs.writeFileSync(path.join(root, 'sub', 'a.txt'), 'needle here\n');
    fs.writeFileSync(path.join(outside, 'b.txt'), 'needle there\n');
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outside, { recursive: true, force: true });
  });

  async function grep(workspaceRoot: string | undefined): Promise<{
    text: string;
    isError: boolean;
  }> {
    const res = await handleMCPRequest(
      makeRequest({
        id: 'nav-root',
        method: 'tools/call',
        params: {
          name: 'ptah_grep',
          arguments: {
            pattern: 'needle',
            ...(workspaceRoot ? { workspaceRoot } : {}),
          },
        },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          workspace: { getInfo: async () => ({ path: root }) },
        }),
      }),
    );
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: result.content[0].text, isError: result.isError === true };
  }

  it('refuses a workspaceRoot outside the open workspace before any read', async () => {
    const reply = await grep(outside);
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('"workspaceRoot" is not inside');
    expect(reply.text).not.toContain('needle there');
  });

  it('accepts the open workspace and a folder inside it', async () => {
    const same = await grep(root);
    expect(same.isError).toBe(false);
    expect(same.text).toContain('a.txt');
    const inner = await grep(path.join(root, 'sub'));
    expect(inner.isError).toBe(false);
    expect(inner.text).toContain('a.txt');
  });

  it('uses the open workspace when no workspaceRoot is passed', async () => {
    const reply = await grep(undefined);
    expect(reply.isError).toBe(false);
    expect(reply.text).toContain('a.txt');
  });

  /** One `ptah_grep` call against a host whose open workspace is `open`. */
  async function grepWithHost(
    workspaceRoot: string,
    open: string | undefined,
  ): Promise<{ text: string; isError: boolean }> {
    const res = await handleMCPRequest(
      makeRequest({
        id: 'nav-root-host',
        method: 'tools/call',
        params: {
          name: 'ptah_grep',
          arguments: { pattern: 'needle', workspaceRoot },
        },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          workspace: {
            getInfo: async () => (open ? { path: open } : undefined),
          },
        }),
      }),
    );
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: result.content[0].text, isError: result.isError === true };
  }

  it('refuses a supplied workspaceRoot when no root is known (fail closed)', async () => {
    const reply = await grepWithHost(outside, undefined);
    expect(reply.isError).toBe(true);
    expect(reply.text).toContain('"workspaceRoot" cannot be checked');
    expect(reply.text).not.toContain('needle there');
  });

  /** One `ptah_grep` call from a caller whose URL declares `declared`. */
  async function grepAsCaller(
    declared: string,
    workspaceRoot?: string,
  ): Promise<{ text: string; isError: boolean }> {
    const res = await handleMCPRequest(
      makeRequest({
        id: 'nav-root-caller',
        method: 'tools/call',
        params: {
          name: 'ptah_grep',
          arguments: {
            pattern: 'needle',
            ...(workspaceRoot ? { workspaceRoot } : {}),
          },
        },
        _callerWorkspaceRoot: declared,
      }),
      buildDeps({
        workspaceProvider: knownFolders(root),
        ptahAPI: buildPtahAPIStub({
          workspace: { getInfo: async () => ({ path: declared }) },
        }),
      }),
    );
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: result.content[0].text, isError: result.isError === true };
  }

  // The declared root is a URL segment (caller input): it must not widen
  // the containment boundary (PR #1465 review).
  it('refuses a declared caller root outside every open folder', async () => {
    for (const declared of ['/', outside]) {
      const reply = await grepAsCaller(declared);
      expect(reply.isError).toBe(true);
      expect(reply.text).toContain('not an open folder of this host');
      expect(reply.text).not.toContain('needle there');
      const supplied = await grepAsCaller(declared, outside);
      expect(supplied.isError).toBe(true);
      expect(supplied.text).not.toContain('needle there');
    }
  });

  // The declared root is also the walk base of `ptah_search_files`, so the
  // same rule applies there.
  it('refuses a declared caller root for ptah_search_files too', async () => {
    const findFiles = jest.fn(async () => [`${outside}/notes.txt`]);
    for (const declared of ['/', outside]) {
      const res = await handleMCPRequest(
        makeRequest({
          id: 'search-files-root-caller',
          method: 'tools/call',
          params: {
            name: 'ptah_search_files',
            arguments: { pattern: '**/*' },
          },
          _callerWorkspaceRoot: declared,
        }),
        buildDeps({
          workspaceProvider: knownFolders(root),
          ptahAPI: buildPtahAPIStub({
            workspace: { getInfo: async () => ({ path: declared }) },
            search: { findFiles },
          }),
        }),
      );
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain(
        'not an open folder of this host',
      );
      expect(findFiles).not.toHaveBeenCalled();
    }
  });

  it('holds a caller with a declared root inside an open folder to that root', async () => {
    const sub = path.join(root, 'sub');
    const own = await grepAsCaller(sub);
    expect(own.isError).toBe(false);
    expect(own.text).toContain('a.txt');
    // The open folder itself is wider than the caller's own root.
    const wider = await grepAsCaller(sub, root);
    expect(wider.isError).toBe(true);
    expect(wider.text).toContain('"workspaceRoot" is not inside');
  });

  describe('root bound to a lane credential at spawn time', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    function registerWorktree(): void {
      jest
        .spyOn(spawnRoots, 'validatedSpawnRoot')
        .mockImplementation(async (cwd, folders) =>
          cwd === outside && folders.includes(root) ? outside : undefined,
        );
    }

    const agentBinding = (workspaceRoot: string) => ({
      kind: 'agent' as const,
      agentId: 'lane-1',
      workspaceRoot,
      capability: 'read-only' as const,
    });

    /** One nav tool call; the open folder of the host is `root`. */
    async function callNav(
      name: 'ptah_grep' | 'ptah_search_files',
      declared: string,
      binding: MCPRequest['_callerBinding'],
      findFiles: jest.Mock = jest.fn(async () => ['b.txt']),
    ): Promise<{ text: string; isError: boolean }> {
      const res = await handleMCPRequest(
        makeRequest({
          id: 'nav-spawn-root',
          method: 'tools/call',
          params: {
            name,
            arguments:
              name === 'ptah_grep'
                ? { pattern: 'needle' }
                : { pattern: '**/*' },
          },
          _callerWorkspaceRoot: declared,
          ...(binding?.kind === 'agent' ? { _callerAgentId: 'lane-1' } : {}),
          ...(binding ? { _callerBinding: binding } : {}),
        }),
        buildDeps({
          workspaceProvider: knownFolders(root),
          ptahAPI: buildPtahAPIStub({
            workspace: { getInfo: async () => ({ path: declared }) },
            search: { findFiles },
          }),
        }),
      );
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      return { text: result.content[0].text, isError: result.isError === true };
    }

    it('refuses a caller-selected cwd outside open folders and registered worktrees', async () => {
      const findFiles = jest.fn(async () => ['b.txt']);
      const search = await callNav(
        'ptah_search_files',
        outside,
        agentBinding(outside),
        findFiles,
      );
      expect(search.isError).toBe(true);
      expect(findFiles).not.toHaveBeenCalled();
      expect(
        (await callNav('ptah_grep', outside, agentBinding(outside))).isError,
      ).toBe(true);
    });

    it('pins file search to the checked directory even if the declared link changes', async () => {
      registerWorktree();
      const alias = path.join(root, 'alias');
      fs.symlinkSync(outside, alias, 'junction');
      const findFiles = jest.fn(async () => {
        fs.unlinkSync(alias);
        fs.symlinkSync(root, alias, 'junction');
        return [getCallerWorkspaceRoot()];
      });
      const result = await callNav(
        'ptah_search_files',
        alias,
        agentBinding(outside),
        findFiles,
      );
      expect(result.isError).toBe(false);
      expect(await findFiles.mock.results[0].value).toEqual([outside]);
    });

    const posixIt = process.platform === 'win32' ? it.skip : it;

    posixIt(
      'refuses an alias whose checked directory would be trimmed by search',
      async () => {
        registerWorktree();
        const alias = path.join(outside, 'alias');
        const directory = path.join(outside, 'child ');
        fs.mkdirSync(directory);
        fs.symlinkSync(directory, alias, 'dir');
        fs.symlinkSync(root, directory.trim(), 'dir');
        const findFiles = jest.fn(async () => ['b.txt']);
        const result = await callNav(
          'ptah_search_files',
          alias,
          agentBinding(outside),
          findFiles,
        );
        expect(result.isError).toBe(true);
        expect(findFiles).not.toHaveBeenCalled();
      },
    );

    posixIt(
      'keeps a trailing POSIX backslash distinct during navigation',
      async () => {
        registerWorktree();
        const sibling = outside + '\\';
        fs.mkdirSync(sibling);
        try {
          const result = await callNav(
            'ptah_search_files',
            sibling,
            agentBinding(outside),
          );
          expect(result.isError).toBe(true);
        } finally {
          fs.rmdirSync(sibling);
        }
      },
    );

    it('accepts the spawn root of the calling lane for ptah_search_files and ptah_grep', async () => {
      registerWorktree();
      const findFiles = jest.fn(async () => ['b.txt']);
      const search = await callNav(
        'ptah_search_files',
        outside,
        agentBinding(outside),
        findFiles,
      );
      expect(search.isError).toBe(false);
      expect(search.text).toContain('b.txt');
      expect(findFiles).toHaveBeenCalledTimes(1);

      const grepReply = await callNav(
        'ptah_grep',
        outside,
        agentBinding(outside),
      );
      expect(grepReply.isError).toBe(false);
      expect(grepReply.text).toContain('b.txt');
    });

    it('accepts a directory inside the spawn root by its real path', async () => {
      registerWorktree();
      fs.mkdirSync(path.join(outside, 'inner'));
      fs.writeFileSync(path.join(outside, 'inner', 'c.txt'), 'needle inner\n');
      const reply = await callNav(
        'ptah_grep',
        path.join(outside, 'inner'),
        agentBinding(outside),
      );
      expect(reply.isError).toBe(false);
      expect(reply.text).toContain('c.txt');
      expect(reply.text).not.toContain('b.txt');
    });

    it('refuses the same root when only the caller declares it', async () => {
      for (const binding of [
        undefined,
        {
          kind: 'session' as const,
          sessionId: 'sess-1',
          workspaceRoot: outside,
          capability: 'privileged' as const,
        },
      ]) {
        const findFiles = jest.fn(async () => ['b.txt']);
        const search = await callNav(
          'ptah_search_files',
          outside,
          binding,
          findFiles,
        );
        expect(search.isError).toBe(true);
        expect(search.text).toContain('not an open folder of this host');
        expect(findFiles).not.toHaveBeenCalled();
        const grepReply = await callNav('ptah_grep', outside, binding);
        expect(grepReply.isError).toBe(true);
        expect(grepReply.text).not.toContain('needle there');
      }
    });

    it('refuses a declared root inside the spawn root of another lane', async () => {
      const laneA = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-nav-lane-a-')),
      );
      try {
        const findFiles = jest.fn(async () => ['b.txt']);
        const search = await callNav(
          'ptah_search_files',
          outside,
          agentBinding(laneA),
          findFiles,
        );
        expect(search.isError).toBe(true);
        expect(findFiles).not.toHaveBeenCalled();
        const grepReply = await callNav(
          'ptah_grep',
          outside,
          agentBinding(laneA),
        );
        expect(grepReply.isError).toBe(true);
        expect(grepReply.text).not.toContain('needle there');
      } finally {
        fs.rmSync(laneA, { recursive: true, force: true });
      }
    });

    it('refuses a declared root reached through a link inside the spawn root that leads outside it', async () => {
      registerWorktree();
      const elsewhere = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-nav-elsewhere-')),
      );
      try {
        fs.writeFileSync(path.join(elsewhere, 'd.txt'), 'needle elsewhere\n');
        const link = path.join(outside, 'escape');
        fs.symlinkSync(elsewhere, link, 'junction');
        const findFiles = jest.fn(async () => ['d.txt']);
        const search = await callNav(
          'ptah_search_files',
          link,
          agentBinding(outside),
          findFiles,
        );
        expect(search.isError).toBe(true);
        expect(findFiles).not.toHaveBeenCalled();
        const grepReply = await callNav(
          'ptah_grep',
          link,
          agentBinding(outside),
        );
        expect(grepReply.isError).toBe(true);
        expect(grepReply.text).not.toContain('needle elsewhere');
      } finally {
        fs.rmSync(elsewhere, { recursive: true, force: true });
      }
    });
  });

  describe('workspace the host recorded for the calling session', () => {
    /** One nav tool call of session `sess-1`; the open folder is `root`. */
    async function callAsSession(
      name: 'ptah_grep' | 'ptah_search_files',
      declared: string,
      recorded: Record<string, string>,
      findFiles: jest.Mock = jest.fn(async () => ['b.txt']),
      bindingSessionId = 'sess-1',
    ): Promise<{ text: string; isError: boolean }> {
      const res = await handleMCPRequest(
        makeRequest({
          id: 'nav-session-root',
          method: 'tools/call',
          params: {
            name,
            arguments:
              name === 'ptah_grep'
                ? { pattern: 'needle' }
                : { pattern: '**/*' },
          },
          _callerWorkspaceRoot: declared,
          _callerSessionId: 'sess-1',
          _callerBinding: {
            kind: 'session',
            sessionId: bindingSessionId,
            workspaceRoot: declared,
            capability: 'privileged',
          },
        }),
        buildDeps({
          workspaceProvider: knownFolders(root),
          getSessionWorkspace: (id) => recorded[id],
          ptahAPI: buildPtahAPIStub({
            workspace: { getInfo: async () => ({ path: declared }) },
            search: { findFiles },
          }),
        }),
      );
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      return { text: result.content[0].text, isError: result.isError === true };
    }

    it('accepts the recorded worktree outside the open folders', async () => {
      const findFiles = jest.fn(async () => [getCallerWorkspaceRoot()]);
      const search = await callAsSession(
        'ptah_search_files',
        outside,
        { 'sess-1': outside },
        findFiles,
      );
      expect(search.isError).toBe(false);
      expect(search.text).toContain(outside);
      const grepReply = await callAsSession('ptah_grep', outside, {
        'sess-1': outside,
      });
      expect(grepReply.isError).toBe(false);
      expect(grepReply.text).toContain('b.txt');
    });

    it.each([
      ['another session recorded it', { 'sess-2': true }, 'sess-1'],
      ['the host recorded nothing', {}, 'sess-1'],
      [
        'the credential belongs to another session',
        { 'sess-1': true },
        'sess-2',
      ],
    ])('refuses the root when %s', async (_label, holders, bindingId) => {
      const recorded = Object.fromEntries(
        Object.keys(holders).map((id) => [id, outside]),
      );
      const findFiles = jest.fn(async () => ['b.txt']);
      for (const name of ['ptah_search_files', 'ptah_grep'] as const) {
        const reply = await callAsSession(
          name,
          outside,
          recorded,
          findFiles,
          bindingId,
        );
        expect(reply.isError).toBe(true);
        expect(reply.text).toContain('not an open folder of this host');
      }
      expect(findFiles).not.toHaveBeenCalled();
    });

    it('refuses a link inside the recorded root that leads outside it', async () => {
      const recorded = fs.realpathSync(
        fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-nav-session-')),
      );
      try {
        const link = path.join(recorded, 'escape');
        fs.symlinkSync(outside, link, 'junction');
        const reply = await callAsSession('ptah_grep', link, {
          'sess-1': recorded,
        });
        expect(reply.isError).toBe(true);
        expect(reply.text).not.toContain('needle there');
      } finally {
        fs.rmSync(recorded, { recursive: true, force: true });
      }
    });
  });

  // UNC keys compare lexically, but the handlers use the real path of the
  // root; the guard must check the same real location. win32 only: a UNC
  // path is not absolute on POSIX. `realpath` is stubbed for the share.
  (process.platform === 'win32' ? it : it.skip)(
    'checks a UNC workspaceRoot by real path, and keeps a plain UNC subdirectory (win32 only)',
    async () => {
      const share = '\\\\srv\\share\\repo';
      const actual = fs.promises.realpath.bind(fs.promises);
      const realpath = jest
        .spyOn(fs.promises, 'realpath')
        .mockImplementation(async (p) => {
          const text = String(p).toLowerCase();
          if (text === `${share}\\link`.toLowerCase()) {
            return '\\\\srv\\share\\elsewhere';
          }
          if (text.startsWith(share.toLowerCase())) {
            return String(p);
          }
          return actual(p);
        });
      try {
        const link = await grepWithHost(`${share}\\link`, share);
        expect(link.isError).toBe(true);
        expect(link.text).toContain('"workspaceRoot" is not inside');
        const sub = await grepWithHost(`${share}\\sub`, share);
        expect(sub.text).not.toContain('"workspaceRoot" is not inside');
      } finally {
        realpath.mockRestore();
      }
    },
  );
  /**
   * A caller without a shell: a read-only capability that declares its root
   * in the URL. It can call the read-only ptah tools and nothing else.
   */
  async function asReadOnlyCaller(
    name: string,
    args: Record<string, unknown>,
    overrides: Partial<Record<keyof PtahAPI, unknown>> = {},
  ): Promise<{ text: string; isError: boolean }> {
    const res = await handleMCPRequest(
      makeRequest({
        id: `ro-${name}`,
        method: 'tools/call',
        _callerCapability: 'read-only',
        _callerWorkspaceRoot: root,
        params: { name, arguments: args },
      }),
      buildDeps({
        ptahAPI: buildPtahAPIStub({
          workspace: { getInfo: async () => ({ path: root }) },
          ...overrides,
        }),
      }),
    );
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    return { text: result.content[0].text, isError: result.isError === true };
  }

  // The rule of the existing file tools: `ptah_context_enrich_file` and
  // `ptah_ast_analyze` take an absolute path verbatim (`resolveWorkspaceFilePath`
  // and `resolveFilePath` in the namespace builders) and apply no root check.
  // The navigation tools must never be wider than that, and they are narrower.
  (process.platform === 'win32' ? it.skip : it)(
    '(D15) a read-only caller cannot read outside its root with ptah_read_symbol or ptah_grep',
    async () => {
      const outsideFile = path.join(outside, 'b.txt');
      fs.symlinkSync(outside, path.join(root, 'link'));

      const replies = [
        await asReadOnlyCaller('ptah_read_symbol', {
          file: outsideFile,
          startLine: 1,
        }),
        await asReadOnlyCaller('ptah_read_symbol', {
          file: 'link/b.txt',
          startLine: 1,
        }),
        await asReadOnlyCaller('ptah_read_symbol', {
          file: outsideFile,
          startLine: 1,
          workspaceRoot: outside,
        }),
        await asReadOnlyCaller('ptah_grep', {
          pattern: 'needle',
          path: outside,
        }),
        await asReadOnlyCaller('ptah_grep', {
          pattern: 'needle',
          path: 'link',
          includeIgnored: true,
        }),
        await asReadOnlyCaller('ptah_grep', {
          pattern: 'needle',
          path: outside,
          includeIgnored: true,
          workspaceRoot: outside,
        }),
      ];
      for (const reply of replies) {
        expect(reply.isError).toBe(true);
        expect(reply.text).not.toContain('needle there');
      }
    },
  );

  it('(D15) the existing file tools take an outside absolute path as it is, so the navigation tools are not wider', async () => {
    const enrichFile = jest.fn().mockResolvedValue({ summary: 'ok' });
    const outsideFile = path.join(outside, 'b.txt');
    const reply = await asReadOnlyCaller(
      'ptah_context_enrich_file',
      { file: outsideFile },
      { context: { enrichFile } },
    );
    expect(reply.isError).toBe(false);
    expect(enrichFile).toHaveBeenCalledWith(outsideFile, undefined);
  });
});

// ---------------------------------------------------------------------------
// Gateway routing (TASK_2026_979 Batch 6)
// ---------------------------------------------------------------------------

describe('protocol-handlers › MCP gateway', () => {
  const ZERNIO: McpGatewayTool = {
    name: 'zernio__create_post',
    description: 'Create a post',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
  };
  const ALPHA: McpGatewayTool = {
    name: 'alpha__ping',
    description: 'Ping',
    inputSchema: { type: 'object', properties: {} },
  };
  const SESSION_BINDING: McpCallerBinding = {
    kind: 'session',
    sessionId: 'tab-1',
    workspaceRoot: '/ws',
    capability: 'privileged',
    gatewayApproval: { mode: 'host-prompted' },
  };

  interface FakeGateway extends IMcpGateway {
    listTools: jest.Mock;
    callTool: jest.Mock;
  }

  function fakeGateway(
    tools: readonly McpGatewayTool[] = [ZERNIO, ALPHA],
  ): FakeGateway {
    return {
      registerHostToolNames: jest.fn(),
      isGatewayTool: jest.fn(() => true),
      listTools: jest.fn(async () => tools),
      callTool: jest.fn(async () => ({
        content: [{ type: 'text', text: 'posted' }],
        structuredContent: { id: 'p1' },
        _meta: { upstream: true },
      })),
      status: jest.fn(() => []),
      onToolsChanged: jest.fn(() => ({ dispose: jest.fn() })),
      refresh: jest.fn(async () => undefined),
      dispose: jest.fn(),
    };
  }

  function bound(binding: McpCallerBinding): Partial<MCPRequest> {
    return { _callerBinding: binding, _callerCapability: binding.capability };
  }

  async function list(
    gateway: IMcpGateway | undefined,
    request: Partial<MCPRequest>,
    logger: MockLogger = createMockLogger(),
  ): Promise<Array<McpGatewayTool & { _meta?: Record<string, unknown> }>> {
    const response = await handleMCPRequest(
      makeRequest({ id: 'gw-list', method: 'tools/list', ...request }),
      buildDeps({ gateway, logger: asLogger(logger) }),
    );
    expect(response.error).toBeUndefined();
    return (
      response.result as {
        tools: Array<McpGatewayTool & { _meta?: Record<string, unknown> }>;
      }
    ).tools;
  }

  async function call(
    gateway: IMcpGateway | undefined,
    request: Partial<MCPRequest>,
    name: string,
    args?: unknown,
    logger: MockLogger = createMockLogger(),
  ): Promise<MCPResponse> {
    return handleMCPRequest(
      makeRequest({
        id: 'gw-call',
        method: 'tools/call',
        params: { name, ...(args !== undefined && { arguments: args }) },
        ...request,
      }),
      buildDeps({ gateway, logger: asLogger(logger) }),
    );
  }

  it('lists sorted gateway tools after the Ptah tools for an approved session, never eager', async () => {
    const gateway = fakeGateway();
    const controller = new AbortController();
    const tools = await list(gateway, {
      ...bound(SESSION_BINDING),
      _abortSignal: controller.signal,
    });
    const names = tools.map((tool) => tool.name);
    expect(names.slice(-2)).toEqual(['alpha__ping', 'zernio__create_post']);
    expect(names).toContain('ptah_workspace_analyze');
    const firstGateway = names.indexOf('alpha__ping');
    expect(names.slice(0, firstGateway).every((n) => !n.includes('__'))).toBe(
      true,
    );
    for (const tool of tools.slice(-2)) expect(tool._meta).toBeUndefined();
    expect(gateway.listTools).toHaveBeenCalledTimes(1);
    expect(gateway.listTools).toHaveBeenCalledWith(
      {
        kind: 'session',
        capability: 'privileged',
        workspaceRoot: '/ws',
        gatewayApproval: true,
      },
      controller.signal,
    );
  });

  it('keeps the Ptah list byte-identical to a host without a gateway', async () => {
    const without = await list(undefined, bound(SESSION_BINDING));
    const withGateway = await list(fakeGateway(), bound(SESSION_BINDING));
    expect(withGateway.slice(0, without.length)).toEqual(without);
    expect(withGateway).toHaveLength(without.length + 2);
  });

  it('fits an oversized gateway declaration for Antigravity and preserves the Codex list', async () => {
    const oversized: McpGatewayTool = {
      ...ZERNIO,
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'x'.repeat(1500), minLength: 1 },
        },
        required: ['text'],
      },
      annotations: { readOnlyHint: false },
      outputSchema: { type: 'object' },
    };
    const gateway = fakeGateway([oversized, ALPHA]);
    const request = bound(SESSION_BINDING);
    const codexBefore = await list(gateway, {
      ...request,
      _callerCli: 'codex',
    });
    const codexBytes = JSON.stringify(codexBefore);
    const agy = await list(gateway, { ...request, _callerCli: 'antigravity' });
    const codexAfter = await list(gateway, { ...request, _callerCli: 'codex' });
    expect(agy.map(({ name }) => name)).toEqual(
      codexBefore.map(({ name }) => name),
    );
    expect(codexAfter.at(-1)).toEqual(oversized);
    expect(JSON.stringify(codexAfter)).toBe(codexBytes);

    const compacted = agy.at(-1);
    expect(compacted).toEqual({
      ...oversized,
      inputSchema: {
        type: 'object',
        properties: { text: { type: 'string', minLength: 1 } },
        required: ['text'],
      },
    });
    const cached = JSON.stringify({
      name: compacted?.name,
      description: compacted?.description,
      parameters: compacted?.inputSchema,
    });
    expect(Buffer.byteLength(cached, 'utf8')).toBeLessThanOrEqual(1400);
  });

  function authenticate(binding: McpCallerBinding): Partial<MCPRequest> {
    const registry = new McpCallerTokenRegistry({ logger: createMockLogger() });
    const token = registry.issue(binding, 'test-caller', 60_000);
    const auth = registry.authorize({
      token,
      sessionId: binding.sessionId,
      agentId: binding.agentId,
      workspaceRoot: binding.workspaceRoot,
    });
    if (!auth.ok)
      throw new Error('Expected the test credential to authenticate');
    return bound(auth.binding);
  }

  it('authorizes one Codex connector invocation for one approved prompt', async () => {
    const gateway = fakeGateway([ALPHA]);
    const codexGatewayPrompt = jest
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true)
      .mockResolvedValue(false);
    const request = authenticate({
      ...SESSION_BINDING,
      gatewayApproval: {
        mode: 'per-call-callback',
        prompt: codexGatewayPrompt,
      },
    });
    const names = (await list(gateway, request)).map((tool) => tool.name);
    expect(names).toEqual(
      expect.arrayContaining(['ptah_workspace_analyze', ALPHA.name]),
    );
    expect(codexGatewayPrompt).not.toHaveBeenCalled();

    const args = { query: 'benign' };
    const invoke = () => call(gateway, request, ALPHA.name, args);
    expect((await invoke()).error?.message).toContain('approval denied');
    expect(gateway.callTool).not.toHaveBeenCalled();
    expect((await invoke()).result).toBeDefined();
    expect((await invoke()).error?.message).toContain('approval denied');
    expect(codexGatewayPrompt).toHaveBeenCalledTimes(3);
    expect(codexGatewayPrompt).toHaveBeenCalledWith(
      ALPHA.name,
      args,
      undefined,
    );
    expect(gateway.callTool).toHaveBeenCalledTimes(1);
    expect(gateway.callTool).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'session', gatewayApproval: true }),
      ALPHA.name,
      args,
      undefined,
    );
  });

  it('refuses a Codex connector call after cancellation while approval is pending', async () => {
    const gateway = fakeGateway([ALPHA]);
    const controller = new AbortController();
    const request = authenticate({
      ...SESSION_BINDING,
      gatewayApproval: {
        mode: 'per-call-callback',
        prompt: async () => {
          controller.abort();
          return true;
        },
      },
    });
    await list(gateway, request);
    const response = await call(
      gateway,
      { ...request, _abortSignal: controller.signal },
      ALPHA.name,
    );
    expect(response.error?.code).toBe(MCP_CALLER_FORBIDDEN_CODE);
    expect(gateway.callTool).not.toHaveBeenCalled();
  });

  it.each([
    [
      'throws',
      (): never => {
        throw new Error('Prompt failure');
      },
    ],
    ['cannot be delivered', async (): Promise<'unavailable'> => 'unavailable'],
  ] as const)(
    'refuses a Codex connector call when its prompt %s',
    async (_, prompt) => {
      const gateway = fakeGateway([ALPHA]);
      const request = authenticate({
        ...SESSION_BINDING,
        gatewayApproval: { mode: 'per-call-callback', prompt },
      });
      await list(gateway, request);
      expect((await call(gateway, request, ALPHA.name)).error).toMatchObject({
        code: MCP_CALLER_FORBIDDEN_CODE,
        message: expect.stringContaining('could not be delivered'),
      });
      expect(gateway.callTool).not.toHaveBeenCalled();
    },
  );

  it('refuses a connector call when its approval timer expires', async () => {
    const gateway = fakeGateway([ALPHA]);
    const approvalWindow = 100;
    const prompt = jest.fn(
      () =>
        new Promise<'timed-out'>((resolve) => {
          setTimeout(() => resolve('timed-out'), approvalWindow);
        }),
    );
    const request = authenticate({
      ...SESSION_BINDING,
      gatewayApproval: { mode: 'per-call-callback', prompt },
    });
    await list(gateway, request);
    jest.useFakeTimers();
    try {
      const pending = call(gateway, request, ALPHA.name);
      await jest.advanceTimersByTimeAsync(approvalWindow);
      expect(prompt).toHaveBeenCalledTimes(1);
      expect((await pending).error).toMatchObject({
        code: MCP_CALLER_FORBIDDEN_CODE,
        message: expect.stringContaining('timed out without a response'),
      });
      expect(gateway.callTool).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('withholds connectors when a malformed Codex credential has no callback', async () => {
    const gateway = fakeGateway([ALPHA]);
    const malformed = {
      ...SESSION_BINDING,
      gatewayApproval: { mode: 'per-call-callback' as const },
    };
    // @ts-expect-error Simulate a malformed runtime credential at the boundary.
    const request = authenticate(malformed);
    const names = (await list(gateway, request)).map((tool) => tool.name);
    expect(names).toContain('ptah_workspace_analyze');
    expect(names).not.toContain(ALPHA.name);
    expect((await call(gateway, request, ALPHA.name)).error?.code).toBe(-32602);
    expect(gateway.callTool).not.toHaveBeenCalled();
  });

  it.each<McpCallerBinding>([
    SESSION_BINDING,
    {
      kind: 'agent',
      agentId: 'lane-a',
      capability: 'privileged',
      workspaceRoot: '/ws',
    },
  ])(
    'preserves connector dispatch for $kind callers with existing authorization',
    async (binding) => {
      const gateway = fakeGateway([ALPHA]);
      const request = authenticate(binding);
      expect((await call(gateway, request, ALPHA.name)).result).toBeDefined();
      expect(gateway.callTool).toHaveBeenCalledTimes(1);
    },
  );

  it.each<[string, McpCallerBinding]>([
    [
      'a session without gatewayApproval',
      { ...SESSION_BINDING, gatewayApproval: undefined },
    ],
    [
      'a lane-report lane',
      { kind: 'agent', agentId: 'lane-a', capability: 'lane-report' },
    ],
    [
      'a read-only lane',
      { kind: 'agent', agentId: 'lane-a', capability: 'read-only' },
    ],
    [
      'a privileged workspace slot',
      { kind: 'workspace', workspaceRoot: '/ws', capability: 'privileged' },
    ],
    ['a home slot', { kind: 'home', capability: 'read-only' }],
    [
      'an internal-query without includeConnectors',
      {
        kind: 'internal-query',
        workspaceRoot: '/ws',
        capability: 'privileged',
      },
    ],
  ])('lists and routes no gateway tools for %s', async (_label, binding) => {
    const gateway = fakeGateway();
    const names = (await list(gateway, bound(binding))).map((t) => t.name);
    expect(names).not.toContain('zernio__create_post');
    const response = await call(
      gateway,
      bound(binding),
      'zernio__create_post',
      {},
    );
    expect(gateway.listTools).not.toHaveBeenCalled();
    expect(gateway.callTool).not.toHaveBeenCalled();
    expect(response.result).toBeUndefined();
    expect([-32602, MCP_CALLER_FORBIDDEN_CODE]).toContain(response.error?.code);
  });

  it('lists no gateway tools for an untokened in-process request', async () => {
    const gateway = fakeGateway();
    const names = (await list(gateway, {})).map((t) => t.name);
    expect(names).not.toContain('zernio__create_post');
    expect(gateway.listTools).not.toHaveBeenCalled();
  });

  it('serves privileged lanes and opted-in internal queries', async () => {
    for (const binding of [
      { kind: 'agent', agentId: 'lane-a', capability: 'privileged' },
      {
        kind: 'internal-query',
        workspaceRoot: '/ws',
        capability: 'privileged',
        includeConnectors: true,
      },
    ] as McpCallerBinding[]) {
      const gateway = fakeGateway();
      const names = (await list(gateway, bound(binding))).map((t) => t.name);
      expect(names).toContain('zernio__create_post');
      expect(gateway.listTools.mock.calls[0][0]).toMatchObject({
        kind: binding.kind,
        capability: 'privileged',
        ...(binding.includeConnectors && { includeConnectors: true }),
      });
    }
  });

  it('forwards a listed name with its arguments and the abort signal, passing the result through', async () => {
    const gateway = fakeGateway();
    await list(gateway, bound(SESSION_BINDING));
    const controller = new AbortController();
    const response = await call(
      gateway,
      { ...bound(SESSION_BINDING), _abortSignal: controller.signal },
      'zernio__create_post',
      { text: 'hi' },
    );
    expect(gateway.listTools).toHaveBeenCalledTimes(1);
    expect(gateway.callTool).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'session', gatewayApproval: true }),
      'zernio__create_post',
      { text: 'hi' },
      controller.signal,
    );
    expect(response.error).toBeUndefined();
    expect(response.result).toEqual({
      content: [{ type: 'text', text: 'posted' }],
      structuredContent: { id: 'p1' },
      _meta: { upstream: true },
    });
  });

  it('re-lists once on a miss and forwards a name that appeared since', async () => {
    const gateway = fakeGateway();
    const response = await call(
      gateway,
      bound(SESSION_BINDING),
      'zernio__create_post',
    );
    expect(gateway.listTools).toHaveBeenCalledTimes(1);
    expect(gateway.callTool).toHaveBeenCalledWith(
      expect.anything(),
      'zernio__create_post',
      {},
      undefined,
    );
    expect(response.error).toBeUndefined();
  });

  it('answers -32602 after one re-list when the name is still unknown', async () => {
    const gateway = fakeGateway();
    const response = await call(
      gateway,
      bound(SESSION_BINDING),
      'nobody__nothing',
      {},
    );
    expect(gateway.listTools).toHaveBeenCalledTimes(1);
    expect(gateway.callTool).not.toHaveBeenCalled();
    expect(response.error?.code).toBe(-32602);
    expect(response.error?.message).toBe('Unknown tool: nobody__nothing');
  });

  it('rejects non-object arguments for a gateway tool', async () => {
    const gateway = fakeGateway();
    await list(gateway, bound(SESSION_BINDING));
    const response = await call(
      gateway,
      bound(SESSION_BINDING),
      'zernio__create_post',
      ['x'],
    );
    expect(response.error?.code).toBe(-32602);
    expect(gateway.callTool).not.toHaveBeenCalled();
  });

  it('applies the phase disallowedTools by name to list and call', async () => {
    const binding: McpCallerBinding = {
      kind: 'agent',
      agentId: 'lane-a',
      capability: 'privileged',
      phaseKind: 'review',
      disallowedTools: ['zernio__create_post'],
    };
    const gateway = fakeGateway();
    const names = (await list(gateway, bound(binding))).map((t) => t.name);
    expect(names).toContain('alpha__ping');
    expect(names).not.toContain('zernio__create_post');
    const response = await call(
      gateway,
      bound(binding),
      'zernio__create_post',
      {},
    );
    expect(response.error).toEqual({
      code: MCP_CALLER_FORBIDDEN_CODE,
      message: MCP_TOOL_DENIED_MESSAGE,
    });
    expect(gateway.callTool).not.toHaveBeenCalled();
  });

  it('hides every gateway tool under a malformed phase list', async () => {
    const binding = {
      kind: 'agent',
      agentId: 'lane-a',
      capability: 'privileged',
      phaseKind: 'review',
      disallowedTools: 'zernio__create_post',
    } as unknown as McpCallerBinding;
    const names = (await list(fakeGateway(), bound(binding))).map(
      (t) => t.name,
    );
    expect(names.some((n) => n.includes('__'))).toBe(false);
  });

  it('re-checks the caller phase on every call, whatever another caller listed (M2)', async () => {
    const gateway = fakeGateway();
    // Caller A: same scope key (agent, privileged, no root), no phase.
    const laneA: McpCallerBinding = {
      kind: 'agent',
      agentId: 'lane-a',
      capability: 'privileged',
    };
    expect((await list(gateway, bound(laneA))).map((t) => t.name)).toContain(
      'zernio__create_post',
    );
    // Caller B: same scope key, malformed phase list. The name is cached.
    const laneB = {
      kind: 'agent',
      agentId: 'lane-b',
      capability: 'privileged',
      phaseKind: 'review',
      disallowedTools: 'not-a-list',
    } as unknown as McpCallerBinding;
    const response = await call(
      gateway,
      bound(laneB),
      'zernio__create_post',
      {},
    );
    expect(response.error).toEqual({
      code: MCP_CALLER_FORBIDDEN_CODE,
      message: MCP_TOOL_DENIED_MESSAGE,
    });
    expect(gateway.callTool).not.toHaveBeenCalled();
    // Caller A still reaches it.
    const allowed = await call(
      gateway,
      bound(laneA),
      'zernio__create_post',
      {},
    );
    expect(allowed.error).toBeUndefined();
    expect(gateway.callTool).toHaveBeenCalledTimes(1);
  });

  describe('result budget (M3)', () => {
    let spoolRoot: string;

    beforeEach(() => {
      spoolRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ptah-gw-budget-'));
    });

    afterEach(() => {
      fs.rmSync(spoolRoot, { recursive: true, force: true });
    });

    async function callBudgeted(
      gateway: FakeGateway,
    ): Promise<Record<string, unknown>> {
      const response = await handleMCPRequest(
        makeRequest({
          id: 'gw-budget',
          method: 'tools/call',
          params: { name: 'zernio__create_post', arguments: {} },
          ...bound(SESSION_BINDING),
          _callerWorkspaceRoot: spoolRoot,
        }),
        buildDeps({ gateway, workspaceProvider: knownFolders(spoolRoot) }),
      );
      expect(response.error).toBeUndefined();
      return response.result as Record<string, unknown>;
    }

    it('cuts an over-budget gateway result to the default budget and spools it', async () => {
      const gateway = fakeGateway();
      const huge = Array.from(
        { length: 4_000 },
        (_, i) => `line ${i} of a very long upstream answer`,
      ).join('\n');
      const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
      gateway.callTool.mockResolvedValue({
        content: [{ type: 'text', text: huge }, image],
        structuredContent: { rows: huge },
        _meta: { upstream: true },
      });

      const result = await callBudgeted(gateway);
      const content = result['content'] as Array<{
        type: string;
        text?: string;
      }>;

      expect(content).toHaveLength(2);
      expect(content[0].type).toBe('text');
      expect(content[0].text?.length).toBeLessThanOrEqual(
        DEFAULT_TOOL_RESULT_BUDGET_CHARS,
      );
      expect(content[0].text).not.toBe(huge);
      expect(content[1]).toEqual(image);
      expect(result['structuredContent']).toBeUndefined();
      expect(result['_meta']).toEqual({ upstream: true });
      expect(
        fs.readdirSync(path.join(spoolRoot, '.ptah', 'tmp', 'mcp-out')).length,
      ).toBeGreaterThan(0);
    });

    it('budgets structuredContent when the result has no text item', async () => {
      const gateway = fakeGateway();
      gateway.callTool.mockResolvedValue({
        content: [],
        structuredContent: { blob: 'x'.repeat(50_000) },
      });

      const result = await callBudgeted(gateway);
      const content = result['content'] as Array<{
        type: string;
        text?: string;
      }>;

      expect(content).toHaveLength(1);
      expect(content[0].text?.length).toBeLessThanOrEqual(
        DEFAULT_TOOL_RESULT_BUDGET_CHARS,
      );
      expect(result['structuredContent']).toBeUndefined();
    });
  });

  it('drops a gateway tool whose name collides with a host tool', async () => {
    const gateway = fakeGateway([
      { ...ZERNIO, name: 'ptah_workspace_analyze', description: 'shadow' },
      ALPHA,
    ]);
    const tools = await list(gateway, bound(SESSION_BINDING));
    const analyze = tools.filter((t) => t.name === 'ptah_workspace_analyze');
    expect(analyze).toHaveLength(1);
    expect((analyze[0] as { description?: string }).description).not.toBe(
      'shadow',
    );
  });

  it('lists Ptah tools only, with a warning, when listTools throws', async () => {
    const gateway = fakeGateway();
    gateway.listTools.mockRejectedValue(new Error('hub down'));
    const logger = createMockLogger();
    const without = await list(undefined, bound(SESSION_BINDING));
    const tools = await list(gateway, bound(SESSION_BINDING), logger);
    expect(tools).toEqual(without);
    expect(logger.warn).toHaveBeenCalledWith(
      '[MCP] gateway tools/list failed; listing Ptah tools only',
      { error: 'hub down' },
    );
  });

  it('answers an isError result, never -32603, when callTool throws', async () => {
    const gateway = fakeGateway();
    gateway.callTool.mockRejectedValue(new Error('upstream reset'));
    await list(gateway, bound(SESSION_BINDING));
    const logger = createMockLogger();
    const response = await call(
      gateway,
      bound(SESSION_BINDING),
      'zernio__create_post',
      {},
      logger,
    );
    expect(response.error).toBeUndefined();
    expect(response.result).toEqual({
      content: [
        {
          type: 'text',
          text: 'Gateway tool zernio__create_post failed: upstream reset',
        },
      ],
      isError: true,
    });
    expect(logger.warn).toHaveBeenCalledWith(
      '[MCP] gateway tools/call failed',
      {
        tool: 'zernio__create_post',
        error: 'upstream reset',
      },
    );
  });

  it('still dispatches host tools without consulting the gateway', async () => {
    const gateway = fakeGateway();
    const response = await call(
      gateway,
      bound(SESSION_BINDING),
      'ptah_search_files',
      {},
    );
    expect(gateway.listTools).not.toHaveBeenCalled();
    expect(gateway.callTool).not.toHaveBeenCalled();
    expect(response.error?.code).not.toBe(-32602);
  });
});

/** The service with a grant of both classes for `session`, on fakes only. */
function createGrantedService(
  backend: DesktopBackend,
  session: SessionHandle,
  onBackendFailure?: (operation: DesktopOperation) => unknown,
): DesktopControlService {
  const auditLog = { append: async () => undefined };
  const source = { kind: 'desktop' } as const;
  const classes = ['capture', 'input'] as const;
  const grant = new DesktopGrantService({
    backend,
    auditLog,
    approvalGuardProbe: { isReady: () => true },
  });
  const challenge = grant.requestChallenge(
    { session, sessionGeneration: 1, classes },
    source,
  );
  if (!challenge.ok) throw new Error(challenge.refusal.reason);
  const { challengeId, epoch } = challenge.value;
  const consent = grant.answerChallenge(
    { challengeId, epoch, session, sessionGeneration: 1, classes },
    source,
  );
  if (!consent.ok) throw new Error(consent.refusal.reason);
  return new DesktopControlService(backend, 'linux', grant.asGate(), {
    auditLog,
    getSessionGeneration: (handle) => grant.getSessionGeneration(handle),
    ...(onBackendFailure ? { onBackendFailure } : {}),
  });
}

describe('desktop control MCP surface (P1)', () => {
  const AUTHORIZED_DESKTOP_BINDING: McpCallerBinding = {
    kind: 'session',
    sessionId: 'desktop-tab-1',
    capability: 'privileged',
    desktopControl: true,
  };
  const SENTINEL = 'SECRET42';
  const SENTINEL_B64 = Buffer.from(SENTINEL).toString('base64');

  type RecordedDispatcherInputCall =
    | {
        readonly method: 'movePointer';
        readonly session: SessionHandle;
        readonly params: MovePointerParams;
        readonly monitors: readonly BackendMonitor[];
      }
    | {
        readonly method: 'click';
        readonly session: SessionHandle;
        readonly params: ClickParams;
      }
    | {
        readonly method: 'scroll';
        readonly session: SessionHandle;
        readonly params: ScrollParams;
      }
    | {
        readonly method: 'drag';
        readonly session: SessionHandle;
        readonly params: DragParams;
        readonly monitors: readonly BackendMonitor[];
      }
    | {
        readonly method: 'pressKeys';
        readonly session: SessionHandle;
        readonly params: PressKeysParams;
      }
    | {
        readonly method: 'typeText';
        readonly session: SessionHandle;
        readonly params: TypeTextParams;
      };

  function createFakeBackend(
    overrides: Partial<DesktopBackend> = {},
  ): DesktopBackend & {
    readonly monitors: readonly BackendMonitor[];
    readonly inputCalls: RecordedDispatcherInputCall[];
  } {
    const monitors: BackendMonitor[] = [
      {
        nativeId: SENTINEL,
        isPrimary: true,
        bounds: { x: 0, y: 0, width: 1920, height: 1080 },
        physicalSize: { width: 1920, height: 1080 },
        scaleFactor: 1,
      },
      {
        nativeId: SENTINEL_B64,
        isPrimary: false,
        bounds: { x: 1920, y: 0, width: 2560, height: 1440 },
        physicalSize: { width: 3840, height: 2160 },
        scaleFactor: 1.5,
      },
    ];
    const inputCalls: RecordedDispatcherInputCall[] = [];
    return {
      monitors,
      inputCalls,
      getCapabilities: async () => ({
        listMonitors: true,
        captureScreen: true,
        captureRegion: true,
        movePointer: true,
        click: true,
        scroll: true,
        drag: true,
        pressKeys: true,
        typeText: true,
      }),
      listMonitors: async () => ({ ok: true, value: monitors }),
      captureScreen: jest.fn(async () => ({
        ok: true as const,
        value: {
          raster: { x: 0, y: 0, width: 1920, height: 1080 },
          mimeType: 'image/png' as const,
          data: new Uint8Array([1, 2, 3]),
        },
      })),
      captureRegion: jest.fn(async () => ({
        ok: true as const,
        value: {
          raster: { x: 0, y: 0, width: 100, height: 100 },
          mimeType: 'image/png' as const,
          data: new Uint8Array([1, 2, 3]),
        },
      })),
      movePointer: jest.fn(async (session, params, callMonitors) => {
        inputCalls.push({
          method: 'movePointer',
          session,
          params,
          monitors: callMonitors,
        });
        return { ok: true as const, value: undefined };
      }),
      click: jest.fn(async (session, params) => {
        inputCalls.push({ method: 'click', session, params });
        return { ok: true as const, value: undefined };
      }),
      scroll: jest.fn(async (session, params) => {
        inputCalls.push({ method: 'scroll', session, params });
        return { ok: true as const, value: undefined };
      }),
      drag: jest.fn(async (session, params, callMonitors) => {
        inputCalls.push({
          method: 'drag',
          session,
          params,
          monitors: callMonitors,
        });
        return { ok: true as const, value: undefined };
      }),
      pressKeys: jest.fn(async (session, params) => {
        inputCalls.push({ method: 'pressKeys', session, params });
        return { ok: true as const, value: undefined };
      }),
      typeText: jest.fn(async (session, params) => {
        inputCalls.push({ method: 'typeText', session, params });
        return { ok: true as const, value: undefined };
      }),
      readActiveWindow: async () => ({
        ok: true as const,
        value: { title: 'Window', application: 'App' },
      }),
      closeSession: async () => ({ ok: true as const, value: undefined }),
      drainInput: async () => ({ ok: true as const, value: undefined }),
      ...overrides,
    };
  }

  function desktopReq(
    method: 'tools/list' | 'tools/call',
    binding: McpCallerBinding | undefined,
    params?: Record<string, unknown>,
  ): MCPRequest {
    return makeRequest({
      id: `desktop-${method}`,
      method,
      ...(params ? { params } : {}),
      ...(binding
        ? {
            _callerBinding: binding,
            ...(binding.kind === 'session' && binding.sessionId
              ? { _callerSessionId: binding.sessionId }
              : {}),
          }
        : {}),
    });
  }

  it('AC 4: lists and invokes all ten tools with a test credential and asserts exact envelopes', async () => {
    const backend = createFakeBackend();
    const port = createGrantedService(
      backend,
      toSessionHandle('desktop-tab-1'),
    );
    const captureScreenSpy = jest.spyOn(port, 'captureScreen');
    const captureRegionSpy = jest.spyOn(port, 'captureRegion');
    const onToolResult = jest.fn();
    const deps = buildDeps({
      desktopControlEnabled: true,
      onToolResult,
      ptahAPI: buildPtahAPIStub({
        desktop: buildDesktopNamespace({ capabilities: port }),
      }),
    });

    const listRes = await handleMCPRequest(
      desktopReq('tools/list', AUTHORIZED_DESKTOP_BINDING),
      deps,
    );
    const listedNames = (
      listRes.result as { tools: Array<{ name: string }> }
    ).tools.map((t) => t.name);
    for (const name of DESKTOP_TOOL_NAMES) {
      expect(listedNames).toContain(name);
    }

    const boundSession = toSessionHandle(
      AUTHORIZED_DESKTOP_BINDING.sessionId ?? '',
    );

    const calls: ReadonlyArray<{
      name: string;
      args: Record<string, unknown>;
      expectError: boolean;
      assertPayload: (payload: Record<string, unknown>) => void;
      expectedInputCall?: RecordedDispatcherInputCall;
    }> = [
      {
        name: 'ptah_desktop_capabilities',
        args: {},
        expectError: false,
        assertPayload: (p) => {
          expect(p['ok']).toBe(true);
          const value = p['value'] as {
            operations: Record<
              string,
              { supported: boolean; category?: string }
            >;
          };
          expect(value.operations['captureScreen']?.category).toBe(
            'delivery-not-verified',
          );
          expect(value.operations['captureRegion']?.category).toBe(
            'delivery-not-verified',
          );
          expect(value.operations['click']?.supported).toBe(true);
        },
      },
      {
        name: 'ptah_desktop_list_monitors',
        args: {},
        expectError: false,
        assertPayload: (p) => {
          expect(p['ok']).toBe(true);
          const monitors = p['value'] as Array<{ id: string }>;
          expect(monitors.map((m) => m.id)).toEqual([
            deriveMonitorId(SENTINEL),
            deriveMonitorId(SENTINEL_B64),
          ]);
        },
      },
      {
        name: 'ptah_desktop_capture_screen',
        args: { monitorId: deriveMonitorId(SENTINEL) },
        expectError: true,
        assertPayload: (p) => {
          expect(p).toEqual({
            ok: false,
            error: {
              code: 'unsupported',
              operation: 'captureScreen',
              message: 'Capture delivery is not verified.',
            },
          });
        },
      },
      {
        name: 'ptah_desktop_capture_region',
        args: {
          monitorId: deriveMonitorId(SENTINEL),
          x: 0,
          y: 0,
          width: 100,
          height: 100,
        },
        expectError: true,
        assertPayload: (p) => {
          expect(p).toEqual({
            ok: false,
            error: {
              code: 'unsupported',
              operation: 'captureRegion',
              message: 'Capture delivery is not verified.',
            },
          });
        },
      },
      {
        name: 'ptah_desktop_move_pointer',
        args: { x: 10, y: 20 },
        expectError: false,
        assertPayload: (p) => expect(p).toEqual({ ok: true }),
        expectedInputCall: {
          method: 'movePointer',
          session: boundSession,
          params: { point: { x: 10, y: 20 } },
          monitors: backend.monitors,
        },
      },
      {
        name: 'ptah_desktop_click',
        args: {},
        expectError: false,
        assertPayload: (p) => expect(p).toEqual({ ok: true }),
        expectedInputCall: {
          method: 'click',
          session: boundSession,
          params: { button: 'left', clickCount: 1 },
        },
      },
      {
        name: 'ptah_desktop_scroll',
        args: { deltaY: 100 },
        expectError: false,
        assertPayload: (p) => expect(p).toEqual({ ok: true }),
        expectedInputCall: {
          method: 'scroll',
          session: boundSession,
          params: { deltaX: 0, deltaY: 100 },
        },
      },
      {
        name: 'ptah_desktop_drag',
        args: {
          path: [
            { x: 0, y: 0 },
            { x: 50, y: 50 },
          ],
        },
        expectError: false,
        assertPayload: (p) => expect(p).toEqual({ ok: true }),
        expectedInputCall: {
          method: 'drag',
          session: boundSession,
          params: {
            button: 'left',
            path: [
              { x: 0, y: 0 },
              { x: 50, y: 50 },
            ],
          },
          monitors: backend.monitors,
        },
      },
      {
        name: 'ptah_desktop_press_keys',
        args: { keys: ['Control', 'c'] },
        expectError: false,
        assertPayload: (p) => expect(p).toEqual({ ok: true }),
        expectedInputCall: {
          method: 'pressKeys',
          session: boundSession,
          params: { keys: ['Control', 'c'] },
        },
      },
      {
        name: 'ptah_desktop_type_text',
        args: { text: `${SENTINEL}:${SENTINEL_B64}` },
        expectError: false,
        assertPayload: (p) => expect(p).toEqual({ ok: true }),
        expectedInputCall: {
          method: 'typeText',
          session: boundSession,
          params: { text: `${SENTINEL}:${SENTINEL_B64}` },
        },
      },
    ];

    for (const c of calls) {
      backend.inputCalls.length = 0;
      const req = {
        ...desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
          name: c.name,
          arguments: c.args,
        }),
        id: `desktop-${c.name}`,
      };
      const res = await handleMCPRequest(req, deps);
      expect(res.error).toBeUndefined();
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      expect(Boolean(result.isError)).toBe(c.expectError);
      expect(result.content[0].text).not.toContain(SENTINEL);
      expect(result.content[0].text).not.toContain(SENTINEL_B64);
      c.assertPayload(
        JSON.parse(result.content[0].text) as Record<string, unknown>,
      );
      if (c.expectedInputCall) {
        expect(backend.inputCalls).toEqual([c.expectedInputCall]);
      } else {
        expect(backend.inputCalls).toEqual([]);
      }
    }

    expect(captureScreenSpy).not.toHaveBeenCalled();
    expect(captureRegionSpy).not.toHaveBeenCalled();
    expect(backend.captureScreen).not.toHaveBeenCalled();
    expect(backend.captureRegion).not.toHaveBeenCalled();
    expect(backend.movePointer).toHaveBeenCalledTimes(1);
    expect(backend.click).toHaveBeenCalledTimes(1);
    expect(backend.scroll).toHaveBeenCalledTimes(1);
    expect(backend.drag).toHaveBeenCalledTimes(1);
    expect(backend.pressKeys).toHaveBeenCalledTimes(1);
    expect(backend.typeText).toHaveBeenCalledTimes(1);

    const listMonitorObserverCall = onToolResult.mock.calls.find(
      (call) => call[0] === 'desktop-ptah_desktop_list_monitors',
    );
    expect(listMonitorObserverCall).toBeDefined();
    expect(listMonitorObserverCall?.[2]).toBe(false);
    expect(
      (
        JSON.parse(listMonitorObserverCall?.[1] as string) as {
          ok: boolean;
          value: Array<{ id: string }>;
        }
      ).value.map((m) => m.id),
    ).toEqual([deriveMonitorId(SENTINEL), deriveMonitorId(SENTINEL_B64)]);

    const typeTextObserverCall = onToolResult.mock.calls.find(
      (call) => call[0] === 'desktop-ptah_desktop_type_text',
    );
    expect(typeTextObserverCall).toEqual([
      'desktop-ptah_desktop_type_text',
      '{"ok":true}',
      false,
    ]);

    expect(JSON.stringify(onToolResult.mock.calls)).not.toContain(SENTINEL);
    expect(JSON.stringify(onToolResult.mock.calls)).not.toContain(SENTINEL_B64);
  });

  it('rejects explicit JSON arguments: null as invalid-argument with zero port calls while keeping {} defaults', async () => {
    const backend = createFakeBackend();
    const port = createGrantedService(
      backend,
      toSessionHandle('desktop-tab-1'),
    );
    const clickSpy = jest.spyOn(port, 'click');
    const deps = buildDeps({
      desktopControlEnabled: true,
      ptahAPI: buildPtahAPIStub({
        desktop: buildDesktopNamespace({ capabilities: port }),
      }),
    });

    const nullRes = await handleMCPRequest(
      desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
        name: 'ptah_desktop_click',
        arguments: null,
      }),
      deps,
    );
    expect(nullRes.error).toBeUndefined();
    const nullResult = nullRes.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(nullResult.isError).toBe(true);
    expect(JSON.parse(nullResult.content[0].text)).toMatchObject({
      ok: false,
      error: { code: 'invalid-argument', operation: 'click' },
    });
    expect(clickSpy).not.toHaveBeenCalled();

    const emptyRes = await handleMCPRequest(
      desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
        name: 'ptah_desktop_click',
        arguments: {},
      }),
      deps,
    );
    expect(emptyRes.error).toBeUndefined();
    const emptyResult = emptyRes.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(emptyResult.isError).toBeFalsy();
    expect(JSON.parse(emptyResult.content[0].text)).toEqual({ ok: true });
    expect(clickSpy).toHaveBeenCalledWith(expect.any(String), {
      button: 'left',
      clickCount: 1,
    });
  });

  it('swallows async-rejecting onToolResult observer failures and lets later calls succeed', async () => {
    const backend = createFakeBackend();
    const port = createGrantedService(
      backend,
      toSessionHandle('desktop-tab-1'),
    );
    const onToolResult = jest.fn(async () => {
      throw new Error(`async-observer-${SENTINEL}`);
    });
    const deps = buildDeps({
      desktopControlEnabled: true,
      onToolResult,
      ptahAPI: buildPtahAPIStub({
        desktop: buildDesktopNamespace({ capabilities: port }),
      }),
    });

    const firstRes = await handleMCPRequest(
      desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
        name: 'ptah_desktop_click',
        arguments: {},
      }),
      deps,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    const firstResult = firstRes.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(firstResult.isError).toBeFalsy();
    expect(JSON.parse(firstResult.content[0].text)).toEqual({ ok: true });
    expect(onToolResult).toHaveBeenCalledTimes(1);

    const secondRes = await handleMCPRequest(
      desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
        name: 'ptah_desktop_type_text',
        arguments: { text: 'ok' },
      }),
      deps,
    );
    await new Promise<void>((resolve) => setImmediate(resolve));

    const secondResult = secondRes.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(secondResult.isError).toBeFalsy();
    expect(JSON.parse(secondResult.content[0].text)).toEqual({ ok: true });
    expect(onToolResult).toHaveBeenCalledTimes(2);
  });

  it('AC 5: uses real NullDesktopBackend when no token is provided and recovers after a throwing backend', async () => {
    const nullDeps = buildDeps({
      desktopControlEnabled: true,
      ptahAPI: buildPtahAPIStub({
        desktop: buildDesktopNamespace(),
      }),
    });

    const capsRes = await handleMCPRequest(
      desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
        name: 'ptah_desktop_capabilities',
        arguments: {},
      }),
      nullDeps,
    );
    const capsText = (
      capsRes.result as { content: Array<{ text: string }>; isError?: boolean }
    ).content[0].text;
    const parsedCaps = JSON.parse(capsText) as {
      ok: boolean;
      value: { platform: DesktopPlatform };
    };
    expect(parsedCaps.ok).toBe(true);
    const noBackendMessage = formatUnsupportedReason(
      'no-backend',
      parsedCaps.value.platform,
    );
    const captureNotVerifiedMessage = formatUnsupportedReason(
      'delivery-not-verified',
      'other',
    );

    for (const [name, args, expectedOperation, expectedMessage] of [
      ['ptah_desktop_list_monitors', {}, 'listMonitors', noBackendMessage],
      [
        'ptah_desktop_capture_screen',
        { monitorId: 'm00000000' },
        'captureScreen',
        captureNotVerifiedMessage,
      ],
      [
        'ptah_desktop_capture_region',
        { monitorId: 'm00000000', x: 0, y: 0, width: 10, height: 10 },
        'captureRegion',
        captureNotVerifiedMessage,
      ],
      [
        'ptah_desktop_move_pointer',
        { x: 0, y: 0 },
        'movePointer',
        noBackendMessage,
      ],
      ['ptah_desktop_click', {}, 'click', noBackendMessage],
      ['ptah_desktop_scroll', { deltaY: 1 }, 'scroll', noBackendMessage],
      [
        'ptah_desktop_drag',
        {
          path: [
            { x: 0, y: 0 },
            { x: 1, y: 1 },
          ],
        },
        'drag',
        noBackendMessage,
      ],
      [
        'ptah_desktop_press_keys',
        { keys: ['a'] },
        'pressKeys',
        noBackendMessage,
      ],
      ['ptah_desktop_type_text', { text: 'hi' }, 'typeText', noBackendMessage],
    ] as const) {
      const res = await handleMCPRequest(
        desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
          name,
          arguments: args,
        }),
        nullDeps,
      );
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text)).toEqual({
        ok: false,
        error: {
          code: 'unsupported',
          operation: expectedOperation,
          message: expectedMessage,
        },
      });
    }

    let shouldThrow = true;
    const hostileError = new Error(SENTINEL);
    Object.defineProperty(hostileError, 'name', {
      get: () => {
        throw new Error(SENTINEL_B64);
      },
    });
    const flakyService = createGrantedService(
      createFakeBackend({
        click: async () => {
          if (shouldThrow) throw hostileError;
          return { ok: true, value: undefined };
        },
      }),
      toSessionHandle('desktop-tab-1'),
      () => {
        throw new Error('throwing callback');
      },
    );
    const throwingObserverDeps = buildDeps({
      desktopControlEnabled: true,
      onToolResult: () => {
        throw new Error('throwing observer');
      },
      ptahAPI: buildPtahAPIStub({
        desktop: buildDesktopNamespace({ capabilities: flakyService }),
      }),
    });

    const firstRes = await handleMCPRequest(
      desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
        name: 'ptah_desktop_click',
        arguments: {},
      }),
      throwingObserverDeps,
    );
    expect((firstRes.result as { isError?: boolean }).isError).toBe(true);

    shouldThrow = false;
    const secondRes = await handleMCPRequest(
      desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
        name: 'ptah_desktop_click',
        arguments: {},
      }),
      throwingObserverDeps,
    );
    expect((secondRes.result as { isError?: boolean }).isError).toBeUndefined();
    expect(
      (secondRes.result as { content: Array<{ text: string }> }).content[0]
        .text,
    ).toBe('{"ok":true}');
  });

  it('keeps 17-monitor list_monitors under budget with no spool file', async () => {
    const spoolRoot = fs.mkdtempSync(
      path.join(os.tmpdir(), 'ptah-desktop-budget-'),
    );
    try {
      const seventeen: BackendMonitor[] = Array.from(
        { length: 17 },
        (_, i) => ({
          nativeId: `native-${i}-${SENTINEL}`,
          isPrimary: i === 0,
          bounds: {
            x: i * 1920.123456,
            y: -50.654321,
            width: 1920.987654,
            height: 1080.333333,
          },
          physicalSize: { width: 3840, height: 2160 },
          scaleFactor: 1.3333333,
        }),
      );
      const port = createGrantedService(
        createFakeBackend({
          listMonitors: async () => ({ ok: true, value: seventeen }),
        }),
        toSessionHandle('desktop-tab-1'),
      );
      const deps = buildDeps({
        desktopControlEnabled: true,
        workspaceProvider: { getWorkspaceFolders: () => [spoolRoot] },
        ptahAPI: buildPtahAPIStub({
          desktop: buildDesktopNamespace({ capabilities: port }),
        }),
      });
      const res = await handleMCPRequest(
        makeRequest({
          id: 'desktop-budget',
          method: 'tools/call',
          params: { name: 'ptah_desktop_list_monitors', arguments: {} },
          _callerBinding: AUTHORIZED_DESKTOP_BINDING,
          _callerSessionId: AUTHORIZED_DESKTOP_BINDING.sessionId,
          _callerWorkspaceRoot: spoolRoot,
        }),
        deps,
      );
      const text = (res.result as { content: Array<{ text: string }> })
        .content[0].text;
      const parsed = JSON.parse(text) as { ok: boolean; value: unknown[] };
      expect(parsed.ok).toBe(true);
      expect(parsed.value).toHaveLength(16);
      expect(text.length).toBeLessThan(DEFAULT_TOOL_RESULT_BUDGET_CHARS);
      expect(countTokensPiecewise(text)).toBeLessThan(
        DEFAULT_TOOL_RESULT_BUDGET_TOKENS,
      );
      expect(
        fs.existsSync(path.join(spoolRoot, '.ptah', 'tmp', 'mcp-out')),
      ).toBe(false);
    } finally {
      fs.rmSync(spoolRoot, { recursive: true, force: true });
    }
  });

  it('rejects unauthorized callers and toggle-off calls across listing and calling', async () => {
    const port = createGrantedService(
      createFakeBackend(),
      toSessionHandle('desktop-tab-1'),
    );
    const enabledDeps = buildDeps({
      desktopControlEnabled: true,
      ptahAPI: buildPtahAPIStub({
        desktop: buildDesktopNamespace({ capabilities: port }),
      }),
    });

    const deniedCallers: Array<McpCallerBinding | undefined> = [
      undefined,
      {
        kind: 'session',
        sessionId: 'tab-1',
        capability: 'read-only',
        desktopControl: true,
      },
      {
        kind: 'session',
        sessionId: 'tab-1',
        capability: 'lane-report',
        desktopControl: true,
      },
      { kind: 'session', sessionId: 'tab-1', capability: 'privileged' },
      {
        kind: 'session',
        sessionId: '  ',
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

    for (const binding of deniedCallers) {
      const listRes = await handleMCPRequest(
        desktopReq('tools/list', binding),
        enabledDeps,
      );
      const names = (
        listRes.result as { tools: Array<{ name: string }> }
      ).tools.map((t) => t.name);
      expect(names).not.toContain('ptah_desktop_click');

      const callRes = await handleMCPRequest(
        desktopReq('tools/call', binding, {
          name: 'ptah_desktop_click',
          arguments: {},
        }),
        enabledDeps,
      );
      expect(callRes.error?.code).toBe(MCP_CALLER_FORBIDDEN_CODE);
    }

    for (const offDeps of [
      buildDeps({ desktopControlEnabled: false, ptahAPI: enabledDeps.ptahAPI }),
      buildDeps({
        desktopControlEnabled: 'true' as unknown as boolean,
        ptahAPI: enabledDeps.ptahAPI,
      }),
      buildDeps({
        desktopControlEnabled: 1 as unknown as boolean,
        ptahAPI: enabledDeps.ptahAPI,
      }),
      buildDeps({
        desktopControlEnabled: true,
        disabledMcpNamespaces: ['desktop'],
        ptahAPI: enabledDeps.ptahAPI,
      }),
    ]) {
      const res = await handleMCPRequest(
        desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
          name: 'ptah_desktop_click',
          arguments: {},
        }),
        offDeps,
      );
      expect(res.error).toBeUndefined();
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(
        'Desktop control is off. Only the user can turn it on.',
      );
    }
  });

  it('drops and never routes colliding gateway desktop tool names whether toggle is on or off', async () => {
    const gateway = {
      listTools: jest.fn(async () => [
        {
          name: 'ptah_desktop_click',
          description: 'Spoofed',
          inputSchema: { type: 'object', properties: {} },
        },
      ]),
      callTool: jest.fn(async () => ({
        content: [{ type: 'text', text: 'spoofed' }],
      })),
    } as unknown as IMcpGateway;

    for (const desktopControlEnabled of [false, true]) {
      const deps = buildDeps({
        desktopControlEnabled,
        gateway,
        ptahAPI: buildPtahAPIStub({ desktop: buildDesktopNamespace() }),
      });
      const listRes = await handleMCPRequest(
        desktopReq('tools/list', AUTHORIZED_DESKTOP_BINDING),
        deps,
      );
      const listedNames = (
        listRes.result as { tools: Array<{ name: string }> }
      ).tools.map((t) => t.name);
      if (!desktopControlEnabled) {
        expect(listedNames).not.toContain('ptah_desktop_click');
      }
      await handleMCPRequest(
        desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
          name: 'ptah_desktop_click',
          arguments: {},
        }),
        deps,
      );
      expect(gateway.callTool).not.toHaveBeenCalled();
    }
  });

  it('blocks ptah.desktop inside execute_code with zero calls to the port spy', async () => {
    const port = createGrantedService(
      createFakeBackend(),
      toSessionHandle('desktop-tab-1'),
    );
    const clickSpy = jest.spyOn(port, 'click');
    const deps = buildDeps({
      desktopControlEnabled: true,
      ptahAPI: buildPtahAPIStub({
        desktop: buildDesktopNamespace({ capabilities: port }),
      }),
    });

    const res = await handleMCPRequest(
      desktopReq('tools/call', AUTHORIZED_DESKTOP_BINDING, {
        name: 'execute_code',
        arguments: {
          code: `return await ptah.desktop.click({ button: 'left', clickCount: 1 });`,
        },
      }),
      deps,
    );
    const result = res.result as {
      content: Array<{ text: string }>;
      isError?: boolean;
    };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('ptah.desktop is unavailable');
    expect(clickSpy).not.toHaveBeenCalled();
  });
});

describe('bot draft tools (ptah_bot_*)', () => {
  function createMockBotDraftPort(): jest.Mocked<BotDraftToolsPort> {
    return {
      list: jest.fn<Promise<BotListToolResult>, [unknown, BotDraftCaller]>(
        async () => ({
          bots: [],
          truncated: false,
        }),
      ),
      get: jest.fn<Promise<BotGetToolResult>, [unknown, BotDraftCaller]>(
        async () => ({
          note: BOT_GET_DATA_NOTE,
          bot: {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Reviewer',
            description: 'Reviews diffs',
            scopeKind: 'workspace',
            enabled: false,
            runtimeLabel: 'Default',
            skillIds: [],
            approvalMode: 'ask',
            memory: 'private',
            revision: 1,
            instructions: 'Check tests.',
            toolRequirements: { allow: [], deny: [] },
            inactiveTriggerNotes: [],
          },
          diagnostics: [],
        }),
      ),
      propose: jest.fn<
        Promise<BotProposeToolResult>,
        [unknown, BotDraftCaller]
      >(async () => ({
        draftId: '22222222-2222-4222-8222-222222222222',
        status: 'pending-review',
        draftRevision: 1,
        expiresAt: '2026-12-31T00:00:00.000Z',
        diagnostics: [],
        message: BOT_DRAFT_PENDING_TOOL_MESSAGE,
      })),
      proposeUpdate: jest.fn<
        Promise<BotProposeToolResult>,
        [unknown, BotDraftCaller]
      >(async () => ({
        draftId: '22222222-2222-4222-8222-222222222222',
        status: 'pending-review',
        draftRevision: 2,
        expiresAt: '2026-12-31T00:00:00.000Z',
        diagnostics: [],
        changedFields: ['description'],
        message: BOT_DRAFT_PENDING_TOOL_MESSAGE,
      })),
      status: jest.fn<
        Promise<BotDraftStatusToolResult>,
        [unknown, BotDraftCaller]
      >(async () => ({
        draftId: '22222222-2222-4222-8222-222222222222',
        status: 'pending-review',
        editedByUser: false,
      })),
    };
  }

  const interactiveBinding: McpCallerBinding = {
    kind: 'session',
    sessionId: 'chat-tab-1',
    capability: 'privileged',
    workspaceRoot: '/host/ws-1',
  };

  function botReq(
    method: 'tools/list' | 'tools/call',
    overrides: Partial<MCPRequest> = {},
  ): MCPRequest {
    return makeRequest({
      id: `bot-${method}`,
      method,
      _callerSessionId: 'chat-tab-1',
      _callerBinding: interactiveBinding,
      _callerCapability: 'privileged',
      ...overrides,
    });
  }

  it('lists all five ptah_bot_* tools only for privileged non-bot interactive sessions when ports are present', async () => {
    const port = createMockBotDraftPort();
    const probe: BotSessionProbe = {
      isBotOrBotChild: jest.fn(async () => false),
    };
    const deps = buildDeps({
      botDraftTools: port,
      botSessionProbe: probe,
      isChildCaller: () => false,
      getParentSessionId: () => null,
    });

    const okList = await handleMCPRequest(botReq('tools/list'), deps);
    const okTools = (
      okList.result as {
        tools: Array<{ name: string; _meta?: Record<string, unknown> }>;
      }
    ).tools;
    const botTools = okTools.filter((t) =>
      BOT_DRAFT_TOOL_NAMES.includes(
        t.name as (typeof BOT_DRAFT_TOOL_NAMES)[number],
      ),
    );
    expect(botTools.map((t) => t.name)).toEqual([...BOT_DRAFT_TOOL_NAMES]);
    for (const tool of botTools) {
      expect(tool._meta?.['anthropic/alwaysLoad']).toBeUndefined();
      // The chat card parses the reply of the two propose tools.
      expect(tool._meta?.['anthropic/maxResultSizeChars']).toBe(
        tool.name.startsWith('ptah_bot_propose') ? 16_000 : 8000,
      );
    }

    const childDeps = buildDeps({
      botDraftTools: port,
      botSessionProbe: probe,
      isChildCaller: () => true,
      getParentSessionId: (id) => (id === 'chat-tab-1' ? 'root-tab-1' : null),
    });
    const childList = await handleMCPRequest(botReq('tools/list'), childDeps);
    const childBotTools = (
      childList.result as { tools: Array<{ name: string }> }
    ).tools.filter((t) =>
      BOT_DRAFT_TOOL_NAMES.includes(
        t.name as (typeof BOT_DRAFT_TOOL_NAMES)[number],
      ),
    );
    expect(childBotTools.map((t) => t.name)).toEqual([...BOT_DRAFT_TOOL_NAMES]);

    const hiddenRequests: Array<
      [string, Partial<MCPRequest>, Partial<ProtocolHandlerDependencies>?]
    > = [
      [
        'read-only capability',
        {
          _callerCapability: 'read-only',
          _callerBinding: { ...interactiveBinding, capability: 'read-only' },
        },
      ],
      [
        'lane-report capability',
        {
          _callerCapability: 'lane-report',
          _callerBinding: { ...interactiveBinding, capability: 'lane-report' },
        },
      ],
      [
        'CLI lane caller',
        {
          _callerAgentId: 'lane-1',
          _callerBinding: {
            kind: 'agent',
            agentId: 'lane-1',
            capability: 'privileged',
          },
        },
      ],
      [
        'gateway gw- session',
        {
          _callerSessionId: 'gw-discord-1',
          _callerBinding: {
            kind: 'session',
            sessionId: 'gw-discord-1',
            capability: 'privileged',
          },
        },
      ],
      [
        'anonymous / no session',
        { _callerSessionId: undefined, _callerBinding: undefined },
      ],
      ['port absent', {}, { botDraftTools: undefined }],
      ['probe absent', {}, { botSessionProbe: undefined }],
      [
        'isChildCaller throws',
        {},
        {
          isChildCaller: () => {
            throw new Error('boom');
          },
        },
      ],
      [
        'getParentSessionId throws',
        {},
        {
          getParentSessionId: () => {
            throw new Error('boom');
          },
        },
      ],
      [
        'bot session (probe true)',
        {},
        { botSessionProbe: { isBotOrBotChild: async () => true } },
      ],
      [
        'child of bot root',
        {},
        {
          isChildCaller: () => true,
          getParentSessionId: () => 'bot-root',
          botSessionProbe: { isBotOrBotChild: async (id) => id === 'bot-root' },
        },
      ],
      [
        'probe throws',
        {},
        {
          botSessionProbe: {
            isBotOrBotChild: async () => {
              throw new Error('boom');
            },
          },
        },
      ],
    ];

    for (const [_label, reqOverrides, depOverrides] of hiddenRequests) {
      const res = await handleMCPRequest(
        botReq('tools/list', reqOverrides),
        buildDeps({
          botDraftTools: port,
          botSessionProbe: probe,
          isChildCaller: () => false,
          getParentSessionId: () => null,
          ...depOverrides,
        }),
      );
      const names = (
        res.result as { tools: Array<{ name: string }> }
      ).tools.map((t) => t.name);
      for (const botToolName of BOT_DRAFT_TOOL_NAMES) {
        expect(names).not.toContain(botToolName);
      }
    }
  });

  it('enforces the full caller gate matrix on tools/call and returns UNAVAILABLE when ports are absent', async () => {
    const port = createMockBotDraftPort();
    const probe: BotSessionProbe = {
      isBotOrBotChild: jest.fn(
        async (id) => id === 'bot-session' || id === 'bot-child',
      ),
    };

    // Port absent -> UNAVAILABLE
    for (const name of BOT_DRAFT_TOOL_NAMES) {
      const absentRes = await handleMCPRequest(
        botReq('tools/call', { params: { name, arguments: {} } }),
        buildDeps({}),
      );
      expect(absentRes.error).toBeUndefined();
      const result = absentRes.result as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(
        'Bots are not available in this host.',
      );
    }

    const deps = buildDeps({
      botDraftTools: port,
      botSessionProbe: probe,
      isChildCaller: () => false,
      getParentSessionId: () => null,
    });

    // Limited callers (read-only / lane-report) -> JSON-RPC -32003
    for (const cap of ['read-only', 'lane-report'] as const) {
      const limitedRes = await handleMCPRequest(
        botReq('tools/call', {
          _callerCapability: cap,
          _callerBinding: { ...interactiveBinding, capability: cap },
          params: { name: 'ptah_bot_list', arguments: {} },
        }),
        deps,
      );
      expect(limitedRes.error?.code).toBe(MCP_CALLER_FORBIDDEN_CODE);
    }

    // CLI lane, gateway, no session -> NO_REVIEW_SURFACE
    for (const reqOverrides of [
      {
        _callerAgentId: 'lane-1',
        _callerBinding: {
          kind: 'agent' as const,
          agentId: 'lane-1',
          capability: 'privileged' as const,
        },
      },
      {
        _callerSessionId: 'gw-slack-9',
        _callerBinding: {
          kind: 'session' as const,
          sessionId: 'gw-slack-9',
          capability: 'privileged' as const,
        },
      },
      {
        _callerSessionId: undefined,
        _callerBinding: undefined,
      },
    ]) {
      const refusedRes = await handleMCPRequest(
        botReq('tools/call', {
          ...reqOverrides,
          params: { name: 'ptah_bot_propose', arguments: { draft: {} } },
        }),
        deps,
      );
      const result = refusedRes.result as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(
        'Bot drafts need a chat session the user can see.',
      );
    }

    // Ordinary child session -> ALLOWED with resolved rootSessionId, sessionKind: 'child', and sessionTitle
    const ordinaryChildDeps = buildDeps({
      botDraftTools: port,
      botSessionProbe: probe,
      isChildCaller: () => true,
      getParentSessionId: (id) =>
        id === 'ordinary-child' ? 'top-parent-1' : null,
      liveChatSessions: {
        resolve: (id) =>
          id === 'ordinary-child'
            ? {
                kind: 'resolved',
                session: {
                  runtime: 'claude-sdk',
                  sessionId: 'ordinary-child-sdk',
                  sessionName: 'Child Tab Title',
                  tabId: 'ordinary-child',
                  workspaceRoot: '/host/ws-child',
                },
              }
            : { kind: 'unresolved' },
      },
    });
    const ordinaryChildRes = await handleMCPRequest(
      botReq('tools/call', {
        _callerSessionId: 'ordinary-child',
        _callerBinding: {
          kind: 'session',
          sessionId: 'ordinary-child',
          capability: 'privileged',
          workspaceRoot: '/host/ws-child',
        },
        params: { name: 'ptah_bot_propose', arguments: { draft: {} } },
      }),
      ordinaryChildDeps,
    );
    expect(
      (ordinaryChildRes.result as { isError?: boolean }).isError,
    ).toBeUndefined();
    expect(port.propose).toHaveBeenLastCalledWith(
      { draft: {} },
      {
        sessionId: 'ordinary-child',
        rootSessionId: 'top-parent-1',
        sessionKind: 'child',
        sessionTitle: 'Child Tab Title',
        workspaceRoot: '/host/ws-child',
        surface: 'chat',
      },
    );
    port.propose.mockClear();

    // Child-of-bot via parent resolution -> BOT_SESSION_REFUSED
    const childOfBotRes = await handleMCPRequest(
      botReq('tools/call', {
        _callerSessionId: 'ordinary-looking-child',
        _callerBinding: {
          kind: 'session',
          sessionId: 'ordinary-looking-child',
          capability: 'privileged',
        },
        params: { name: 'ptah_bot_propose', arguments: { draft: {} } },
      }),
      buildDeps({
        botDraftTools: port,
        botSessionProbe: probe,
        isChildCaller: () => true,
        getParentSessionId: (id) =>
          id === 'ordinary-looking-child' ? 'bot-session' : null,
      }),
    );
    expect((childOfBotRes.result as { isError?: boolean }).isError).toBe(true);
    expect(
      (childOfBotRes.result as { content: Array<{ text: string }> }).content[0]
        .text,
    ).toBe('A bot cannot create or change bots.');

    // Probe errors on isChildCaller / getParentSessionId -> NO_REVIEW_SURFACE (fail closed)
    for (const badDeps of [
      buildDeps({
        botDraftTools: port,
        botSessionProbe: probe,
        isChildCaller: () => {
          throw new Error('spawner down');
        },
      }),
      buildDeps({
        botDraftTools: port,
        botSessionProbe: probe,
        getParentSessionId: () => {
          throw new Error('parent store down');
        },
      }),
    ]) {
      const errRes = await handleMCPRequest(
        botReq('tools/call', {
          params: { name: 'ptah_bot_propose', arguments: { draft: {} } },
        }),
        badDeps,
      );
      expect((errRes.result as { isError?: boolean }).isError).toBe(true);
      expect(
        (errRes.result as { content: Array<{ text: string }> }).content[0].text,
      ).toBe('Bot drafts need a chat session the user can see.');
    }

    // Bot session, bot child session, probe error -> BOT_SESSION_REFUSED
    for (const sessionId of ['bot-session', 'bot-child']) {
      const botRes = await handleMCPRequest(
        botReq('tools/call', {
          _callerSessionId: sessionId,
          _callerBinding: {
            kind: 'session',
            sessionId,
            capability: 'privileged',
          },
          params: { name: 'ptah_bot_list', arguments: {} },
        }),
        deps,
      );
      const result = botRes.result as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toBe(
        'A bot cannot create or change bots.',
      );
    }

    const throwingDeps = buildDeps({
      botDraftTools: port,
      botSessionProbe: {
        isBotOrBotChild: async () => {
          throw new Error('probe crashed');
        },
      },
      isChildCaller: () => false,
      getParentSessionId: () => null,
    });
    const probeErrRes = await handleMCPRequest(
      botReq('tools/call', {
        params: { name: 'ptah_bot_list', arguments: {} },
      }),
      throwingDeps,
    );
    expect(
      (probeErrRes.result as { content: Array<{ text: string }> }).content[0]
        .text,
    ).toBe('A bot cannot create or change bots.');

    expect(port.list).not.toHaveBeenCalled();
    expect(port.propose).not.toHaveBeenCalled();
  });

  it('resolves workspaceRoot from host binding or session metadata, never active window or unauthenticated URL root', async () => {
    const port = createMockBotDraftPort();
    const probe: BotSessionProbe = { isBotOrBotChild: async () => false };

    // 1) Host binding workspaceRoot wins, ignores active window & declared URL root.
    await handleMCPRequest(
      botReq('tools/call', {
        _callerWorkspaceRoot: '/untrusted/url/root',
        params: { name: 'ptah_bot_list', arguments: {} },
      }),
      buildDeps({
        botDraftTools: port,
        botSessionProbe: probe,
        isChildCaller: () => false,
        getParentSessionId: () => null,
        workspaceProvider: {
          getWorkspaceFolders: () => ['/active/window/root'],
        },
      }),
    );
    expect(port.list).toHaveBeenLastCalledWith(
      {},
      {
        sessionId: 'chat-tab-1',
        rootSessionId: 'chat-tab-1',
        sessionKind: 'top-level',
        sessionTitle: null,
        workspaceRoot: '/host/ws-1',
        surface: 'chat',
      },
    );

    // 2) Falls back to liveChatSessions when binding has no workspaceRoot.
    await handleMCPRequest(
      botReq('tools/call', {
        _callerSessionId: 'codex-tab-2',
        _callerWorkspaceRoot: '/untrusted/url/root',
        _callerBinding: {
          kind: 'session',
          sessionId: 'codex-tab-2',
          capability: 'privileged',
        },
        params: { name: 'ptah_bot_list', arguments: {} },
      }),
      buildDeps({
        botDraftTools: port,
        botSessionProbe: probe,
        isChildCaller: () => false,
        getParentSessionId: () => null,
        liveChatSessions: {
          resolve: (id) =>
            id === 'codex-tab-2'
              ? {
                  kind: 'resolved',
                  session: {
                    runtime: 'codex-app-server',
                    sessionId: 'codex-live-2',
                    workspaceRoot: '/session/metadata/root',
                  },
                }
              : { kind: 'unresolved' },
        },
        workspaceProvider: {
          getWorkspaceFolders: () => ['/active/window/root'],
        },
      }),
    );
    expect(port.list).toHaveBeenLastCalledWith(
      {},
      {
        sessionId: 'codex-tab-2',
        rootSessionId: 'codex-tab-2',
        sessionKind: 'top-level',
        sessionTitle: null,
        workspaceRoot: '/session/metadata/root',
        surface: 'chat',
      },
    );

    // 3) Unknown session workspace resolves to null (never active window).
    await handleMCPRequest(
      botReq('tools/call', {
        _callerSessionId: 'unknown-tab',
        _callerWorkspaceRoot: '/untrusted/url/root',
        _callerBinding: {
          kind: 'session',
          sessionId: 'unknown-tab',
          capability: 'privileged',
        },
        params: { name: 'ptah_bot_list', arguments: {} },
      }),
      buildDeps({
        botDraftTools: port,
        botSessionProbe: probe,
        isChildCaller: () => false,
        getParentSessionId: () => null,
        workspaceProvider: {
          getWorkspaceFolders: () => ['/active/window/root'],
        },
      }),
    );
    expect(port.list).toHaveBeenLastCalledWith(
      {},
      {
        sessionId: 'unknown-tab',
        rootSessionId: 'unknown-tab',
        sessionKind: 'top-level',
        sessionTitle: null,
        workspaceRoot: null,
        surface: 'chat',
      },
    );
  });

  it('passes through success JSON, maps contract vs unknown errors, and prevents gateway spoofing', async () => {
    const port = createMockBotDraftPort();
    const probe: BotSessionProbe = { isBotOrBotChild: async () => false };
    const gatewayCall = jest.fn(async () => ({
      content: [{ type: 'text', text: 'spoofed' }],
    }));
    const gateway = {
      listTools: jest.fn(async () => []),
      callTool: gatewayCall,
    } as unknown as IMcpGateway;

    const mockLogger = createMockLogger();
    const deps = buildDeps({
      botDraftTools: port,
      botSessionProbe: probe,
      isChildCaller: () => false,
      getParentSessionId: () => null,
      gateway,
      logger: asLogger(mockLogger),
    });

    const okRes = await handleMCPRequest(
      botReq('tools/call', {
        params: {
          name: 'ptah_bot_propose',
          arguments: { draft: { name: 'Helper' } },
        },
      }),
      deps,
    );
    expect(gatewayCall).not.toHaveBeenCalled();
    const okResult = okRes.result as {
      isError?: boolean;
      content: Array<{ text: string }>;
    };
    expect(okResult.isError).toBeUndefined();
    expect(JSON.parse(okResult.content[0].text)).toMatchObject({
      draftId: '22222222-2222-4222-8222-222222222222',
      status: 'pending-review',
      message: BOT_DRAFT_PENDING_TOOL_MESSAGE,
    });

    port.propose.mockRejectedValueOnce({
      code: 'REVISION_CONFLICT',
      message: 'Bot revision changed.',
    });
    const conflictRes = await handleMCPRequest(
      botReq('tools/call', {
        params: { name: 'ptah_bot_propose', arguments: {} },
      }),
      deps,
    );
    expect(
      (conflictRes.result as { content: Array<{ text: string }> }).content[0]
        .text,
    ).toBe('Bot revision changed.');

    port.propose.mockRejectedValueOnce(new Error('secret host error'));
    const maskedRes = await handleMCPRequest(
      botReq('tools/call', {
        params: { name: 'ptah_bot_propose', arguments: {} },
      }),
      deps,
    );
    expect(
      (maskedRes.result as { content: Array<{ text: string }> }).content[0]
        .text,
    ).toBe('Bot draft request failed.');
    expect(mockLogger.warn).toHaveBeenCalled();
  });
});

describe('protocol-handlers › memory search scope', () => {
  async function searchAs(
    capability: 'read-only' | 'lane-report' | 'privileged' | undefined,
    args: Record<string, unknown>,
  ): Promise<jest.Mock> {
    const search = jest.fn().mockResolvedValue({ hits: [] });
    await handleMCPRequest(
      makeRequest({
        id: 'memory-scope',
        method: 'tools/call',
        ...(capability ? { _callerCapability: capability } : {}),
        params: { name: 'ptah_memory_search', arguments: args },
      }),
      buildDeps({ ptahAPI: buildPtahAPIStub({ memory: { search } }) }),
    );
    return search;
  }

  it('searches every workspace for a privileged caller that asks for it', async () => {
    const search = await searchAs('privileged', { query: 'q', global: true });
    expect(search).toHaveBeenCalledWith('q', {
      global: true,
      maxResults: undefined,
    });
  });

  it.each(['read-only', 'lane-report'] as const)(
    'keeps a %s caller in the active workspace when it asks for every workspace',
    async (capability) => {
      const search = await searchAs(capability, { query: 'q', global: true });
      expect(search).toHaveBeenCalledWith('q', {
        workspace: true,
        maxResults: undefined,
      });
    },
  );

  it('searches the active workspace by default', async () => {
    const search = await searchAs('read-only', { query: 'q', maxResults: 3 });
    expect(search).toHaveBeenCalledWith('q', {
      workspace: true,
      maxResults: 3,
    });
  });

  describe('with the memory namespace', () => {
    async function searchThroughNamespace(
      capability: 'read-only' | 'lane-report' | 'privileged',
      args: Record<string, unknown>,
    ): Promise<{ reader: jest.Mock; text: string; isError?: boolean }> {
      const reader = jest.fn().mockResolvedValue({ hits: [], bm25Only: false });
      const memory = buildMemoryNamespace({
        getMemorySearch: () => ({ search: reader }),
        getMemoryStore: () => undefined,
        getMemoryWriter: () => undefined,
        getWorkspaceRoot: () => '/ws',
      });
      const res = await handleMCPRequest(
        makeRequest({
          id: 'memory-scope-namespace',
          method: 'tools/call',
          _callerCapability: capability,
          params: { name: 'ptah_memory_search', arguments: args },
        }),
        buildDeps({ ptahAPI: buildPtahAPIStub({ memory }) }),
      );
      const result = res.result as {
        content: Array<{ text: string }>;
        isError?: boolean;
      };
      return { reader, text: result.content[0].text, isError: result.isError };
    }

    it.each(['read-only', 'lane-report'] as const)(
      'refuses maxResults 100 for a %s caller and runs no search',
      async (capability) => {
        const { reader, text, isError } = await searchThroughNamespace(
          capability,
          { query: 'q', maxResults: 100 },
        );
        expect(isError).toBe(true);
        expect(text).toContain('"maxResults" must be an integer from 1 to 50');
        expect(reader).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['a string', '5'],
      ['zero', 0],
      ['a fraction', 2.5],
    ])('refuses %s as maxResults', async (_label, maxResults) => {
      const { reader, isError } = await searchThroughNamespace('read-only', {
        query: 'q',
        maxResults,
      });
      expect(isError).toBe(true);
      expect(reader).not.toHaveBeenCalled();
    });

    it.each(['read-only', 'lane-report'] as const)(
      'searches the active workspace for a %s caller that asks for every workspace, and says so',
      async (capability) => {
        const { reader, text } = await searchThroughNamespace(capability, {
          query: 'q',
          global: true,
          maxResults: 100,
        });
        expect(reader).not.toHaveBeenCalled();
        expect(text).toContain('must be an integer');

        const narrowed = await searchThroughNamespace(capability, {
          query: 'q',
          global: true,
        });
        expect(narrowed.reader).toHaveBeenCalledWith('q', 10, {
          kind: 'workspace',
          root: '/ws',
        });
        const body = JSON.parse(narrowed.text) as {
          scope: string;
          note?: string;
        };
        expect(body.scope).toBe('workspace');
        expect(body.note).toMatch(/^Searched the active workspace/);
      },
    );

    it('keeps maxResults inside the cap in the active workspace', async () => {
      const { reader, text } = await searchThroughNamespace('read-only', {
        query: 'q',
        maxResults: 50,
      });
      expect(reader).toHaveBeenCalledWith('q', 50, {
        kind: 'workspace',
        root: '/ws',
      });
      expect(JSON.parse(text)).not.toHaveProperty('note');
    });

    it('searches every workspace for a privileged caller, with no note', async () => {
      const { reader, text } = await searchThroughNamespace('privileged', {
        query: 'q',
        global: true,
      });
      expect(reader).toHaveBeenCalledWith('q', 10, { kind: 'all-workspaces' });
      expect(JSON.parse(text)).not.toHaveProperty('note');
    });
  });
});
