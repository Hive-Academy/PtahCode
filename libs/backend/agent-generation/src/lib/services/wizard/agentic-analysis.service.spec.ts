import 'reflect-metadata';
import { BackgroundRunError } from '@ptah-extension/agent-sdk';
import type { BackgroundRunRequest, BackgroundRunTarget } from '@ptah-extension/agent-sdk';
import { AgenticAnalysisService } from './agentic-analysis.service';
import { buildAnalysisJsonSchema } from './analysis-schema';

const mockProcess = jest.fn();
jest.mock('@ptah-extension/agent-sdk', () => ({
  ...jest.requireActual('../../../../../agent-sdk/src/lib/background-run/background-run.errors'),
  SDK_TOKENS: {
    SDK_INTERNAL_QUERY_SERVICE: Symbol('InternalQueryService'),
    SDK_WORKSPACE_LLM_RESOLVER: Symbol('WorkspaceLlmResolver'),
    SDK_BACKGROUND_MODEL_RUNNER: Symbol('BackgroundModelRunner'),
    SDK_BACKGROUND_TARGET_RESOLVER: Symbol('BackgroundTargetResolver'),
  },
  SdkStreamProcessor: class {
    process(stream: unknown) {
      return mockProcess(stream);
    }
  },
}));

jest.mock('@ptah-extension/vscode-core', () => ({
  TOKENS: { LOGGER: Symbol('Logger'), WEBVIEW_MANAGER: Symbol('WebviewManager') },
  Logger: class {},
}));
jest.mock('@ptah-extension/workspace-intelligence', () =>
  jest.requireActual('../../../../../workspace-intelligence/src/types/workspace.types'),
);

const root = '/test/workspace';
const nativeTarget: BackgroundRunTarget = Object.freeze({
  runtime: 'provider-session',
  providerId: 'kimi-cli',
  model: 'native-model',
  modelSource: 'workspace',
  authSource: 'inherited-workspace',
  scope: 'mainAgent',
});
const snapshot = { providerId: 'anthropic', model: 'sdk-model', auth: { env: {} } };
const sdkTarget: BackgroundRunTarget = Object.freeze({
  ...nativeTarget,
  runtime: 'claude-sdk',
  providerId: snapshot.providerId,
  model: snapshot.model,
});
const analysis = { projectType: 'node.js' };
const mcp = { mcpServerRunning: true, mcpPort: 3333 };

function harness(withBackground = true) {
  const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
  const webview = { broadcastMessage: jest.fn() };
  const stream = (async function* () { /* empty SDK stream */ })();
  const close = jest.fn();
  const execute = jest.fn().mockResolvedValue({ stream, close });
  const resolveForPath = jest.fn().mockResolvedValue(snapshot);
  const runResolved = jest.fn();
  const resolveWorkspaceTarget = jest.fn();
  const assertTargetDispatchable = jest.fn().mockResolvedValue(undefined);
  const service = new AgenticAnalysisService(...([
    logger,
    webview,
    { execute },
    { resolveForPath },
    withBackground ? { runResolved } : undefined,
    withBackground ? { resolveWorkspaceTarget, assertTargetDispatchable } : undefined,
  ] as unknown as ConstructorParameters<typeof AgenticAnalysisService>));
  return { service, logger, webview, stream, close, execute, resolveForPath, runResolved, resolveWorkspaceTarget, assertTargetDispatchable };
}

describe('AgenticAnalysisService', () => {
  beforeEach(() => {
    mockProcess.mockReset().mockResolvedValue({ structuredOutput: analysis });
  });

  it.each(['legacy', 'workspace', 'launch'] as const)('preserves SDK execution through the %s route', async (route) => {
    const h = harness(route !== 'legacy');
    h.resolveWorkspaceTarget.mockResolvedValue({ kind: 'ready-sdk', target: sdkTarget, snapshot });
    const result = await h.service.analyzeWorkspace(root, route === 'launch' ? {
      ...mcp,
      setupLaunch: { kind: 'sdk', snapshot, target: sdkTarget },
      setupSnapshot: { providerId: 'ignored', model: 'ignored' },
    } : mcp);
    expect(result.isOk()).toBe(true);
    expect(h.execute).toHaveBeenCalledWith({
      cwd: root, model: snapshot.model, auth: snapshot.auth,
      prompt: 'Analyze this workspace thoroughly. Inspect the project structure, frameworks, architecture patterns, code health, and test coverage using the available tools.',
      systemPromptAppend: expect.stringContaining('ptah.workspace.analyze()'),
      ...mcp, maxTurns: 25, abortController: expect.any(AbortController),
      outputFormat: { type: 'json_schema', schema: buildAnalysisJsonSchema() },
    });
    expect(mockProcess).toHaveBeenCalledWith(h.stream);
    expect(h.close).toHaveBeenCalledTimes(1);
    expect(h.resolveForPath).toHaveBeenCalledTimes(route === 'legacy' ? 1 : 0);
    expect(h.resolveWorkspaceTarget).toHaveBeenCalledTimes(route === 'workspace' ? 1 : 0);
    expect(h.assertTargetDispatchable).toHaveBeenCalledTimes(route === 'launch' ? 1 : 0);
    expect(h.runResolved).not.toHaveBeenCalled();
  });

  it.each(['workspace', 'launch'] as const)('dispatches the frozen native target from %s and emits progress', async (route) => {
    const h = harness();
    h.resolveWorkspaceTarget.mockResolvedValue({ kind: 'ready-native', target: nativeTarget });
    h.runResolved.mockImplementation(async (request: BackgroundRunRequest) => {
      expect(request.decode?.(analysis)).toEqual({ ok: true, value: analysis });
      request.onEvent?.({ type: 'text-delta', text: 'Inspecting workspace' });
      request.onEvent?.({ type: 'tool-start', name: 'ptah' });
      request.onEvent?.({ type: 'tool-end', name: 'ptah' });
      return { json: analysis, text: JSON.stringify(analysis), jobId: 'analysis-job', toolCalls: [{ name: 'ptah' }] };
    });
    const result = await h.service.analyzeWorkspace(root, route === 'launch' ? {
      ...mcp, setupSnapshot: snapshot,
      setupLaunch: { kind: 'native', target: nativeTarget },
    } : mcp);
    expect(result.isOk()).toBe(true);
    expect(h.runResolved.mock.calls[0][1]).toBe(nativeTarget);
    expect(h.runResolved).toHaveBeenCalledWith(expect.objectContaining({
      role: 'setup', toolPolicy: 'default', ptahMcp: 'required',
      maxCorrections: 1, maxTurns: 25, signal: expect.any(AbortSignal),
      mcp: { running: true, port: 3333 },
    }), nativeTarget);
    expect(h.resolveWorkspaceTarget).toHaveBeenCalledTimes(route === 'workspace' ? 1 : 0);
    expect(h.webview.broadcastMessage).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ kind: 'tool_result' }));
    expect(h.logger.debug).toHaveBeenCalledWith(expect.any(String), { jobId: 'analysis-job', toolCallCount: 1 });
    expect(h.resolveForPath).not.toHaveBeenCalled();
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('does not dispatch when the required MCP server is down', async () => {
    const h = harness();
    const result = await h.service.analyzeWorkspace(root, { setupLaunch: { kind: 'native', target: nativeTarget } });
    expect(result.error).toMatchObject({ cause: 'unreachable', code: 'ptah-mcp-unavailable' });
    expect(h.runResolved).not.toHaveBeenCalled();
    expect(h.execute).not.toHaveBeenCalled();
  });

  it('propagates the required attachment refusal from the runtime', async () => {
    const h = harness();
    const sendPrompt = jest.fn();
    const attachment = null;
    const failure = new BackgroundRunError('unreachable', {
      providerId: nativeTarget.providerId, jobId: 'analysis-job', code: 'ptah-mcp-unavailable',
    });
    h.runResolved.mockImplementation(async (request: BackgroundRunRequest) => {
      if (!attachment && request.ptahMcp === 'required') throw failure;
      return sendPrompt();
    });
    const result = await h.service.analyzeWorkspace(root, { ...mcp, setupLaunch: { kind: 'native', target: nativeTarget } });
    expect(result.error).toBe(failure);
    expect(sendPrompt).not.toHaveBeenCalled();
  });

  it('blocks SDK dispatch during cooldown', async () => {
    const h = harness();
    h.assertTargetDispatchable.mockRejectedValue(Object.assign(new Error('raw quota error'), {
      name: 'ProviderQuotaError', retryAfterMs: 2500,
    }));
    const result = await h.service.analyzeWorkspace(root, { ...mcp, setupLaunch: { kind: 'sdk', snapshot, target: sdkTarget } });
    expect(result.error).toMatchObject({ cause: 'quota', retryAfterMs: 2500 });
    expect(h.execute).not.toHaveBeenCalled();
    expect(h.logger.error).not.toHaveBeenCalled();
  });

  it.each([
    ['invalid', { projectType: {} }],
    ['oversize', { projectType: 'é'.repeat(550_000) }],
  ])('rejects %s native analysis on the host', async (_label, json) => {
    const h = harness();
    h.runResolved.mockResolvedValue({ json, text: '', jobId: 'analysis-job', toolCalls: [] });
    const result = await h.service.analyzeWorkspace(root, { ...mcp, setupLaunch: { kind: 'native', target: nativeTarget } });
    expect(result.error).toMatchObject({ cause: 'bad-output', jobId: 'analysis-job' });
  });
});
