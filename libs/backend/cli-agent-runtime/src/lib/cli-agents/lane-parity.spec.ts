import 'reflect-metadata';
import { createFakeAcpAgent, createFakeAcpTransport } from '@ptah-extension/acp-runtime/testing';
import { unverifiedCapabilityPolicy } from '@ptah-extension/agent-sdk';
import type { IMcpCallerCredentials } from '@ptah-extension/platform-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import type { ClaudeSdkLaneRunContext } from '../claude/claude-sdk-lane-runner';
import { PtahCliSpawnOptions } from '../ptah-cli/helpers/ptah-cli-spawn-options.service';
import { ClaudeCliAdapter } from './cli-adapters/claude-cli.adapter';
import { AntigravityCliAdapter } from './cli-adapters/antigravity-cli.adapter';
import { CopilotCliAdapter } from './cli-adapters/copilot-cli.adapter';
import { GrokCliAdapter } from './cli-adapters/grok-cli.adapter';
import { KimiCliAdapter } from './cli-adapters/kimi-cli.adapter';
import type { SdkHandle } from './cli-adapters/cli-adapter.interface';
import { PTAH_LANE_POLICY } from './cli-adapters/cli-adapter.utils';
import * as providerSession from './cli-adapters/provider-session/provider-session-lane-handle';
import { laneMcpTokenCapability, laneMcpUsesSdkAssembly } from './lane-mcp-token-rule';

jest.mock('@ptah-extension/agent-generation', () => ({
  AGENT_GENERATION_TOKENS: {
    ENHANCED_PROMPTS_SERVICE: Symbol.for('EnhancedPromptsService'),
  },
}));

jest.mock('@ptah-extension/auth-providers', () => ({
  ...jest.requireActual<typeof import('@ptah-extension/auth-providers')>('@ptah-extension/auth-providers'),
  prewarmAntigravityCliUsage: jest.fn(),
}));

const workingDirectory = process.cwd();
const agentId = 'claude-parity-lane';
const port = 51821;
const token = 'a'.repeat(43);
const task = 'Write the parity report.';

function occurrences(text: string, block: string) {
  return text.split(block).length - 1;
}

describe('ACP lane parity', () => {
  const adapters = [
    ['antigravity', () => new AntigravityCliAdapter(undefined, undefined, { probe: async () => true })],
    ['copilot', () => new CopilotCliAdapter()],
    ['grok', () => new GrokCliAdapter()],
    ['kimi', () => new KimiCliAdapter()],
  ] as const;

  describe.each(adapters)('%s', (cli, makeAdapter) => {
    it.each([false, true])('offers one authenticated MCP server and one copy of each instruction (resume=%s)', async (resume) => {
      const adapter = makeAdapter();
      expect(adapter.supportsMcp).toBe(true);
      expect(laneMcpTokenCapability(cli)).toBe('privileged');
      const agent = createFakeAcpAgent({
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { resume: {} },
          mcpCapabilities: { http: true },
        },
      });
      const createHandle = providerSession.createProviderSessionLaneHandle;
      const seam = jest.spyOn(providerSession, 'createProviderSessionLaneHandle')
        .mockImplementation((config) => createHandle({
          ...config,
          transportFactory: () => createFakeAcpTransport(agent),
        }));
      let handle: SdkHandle | undefined;
      const resumeSessionId = resume ? 'restored-acp-thread' : undefined;
      const displayName = cli === 'antigravity' ? 'ptah_lane' : 'ptah';
      try {
        handle = await adapter.runSdk({
          task, workingDirectory, agentId, binaryPath: cli, mcpPort: port, mcpToken: token,
          attachmentProbe: {
            get: () => undefined,
            waitFor: async () => ({ agentId, port, method: 'initialize', time: 1 }),
          },
          resumeSessionId, projectGuidance: 'Fresh context fixture',
        });
        expect(await handle.done).toBe(0);
        const setups = agent.received.filter(({ method }) =>
          method === 'session/new' || method === 'session/resume' || method === 'session/load',
        );
        expect(setups).toHaveLength(1);
        const setup = setups[0];
        if (resume) {
          expect(['session/resume', 'session/load']).toContain(setup.method);
          expect(setup.params).toMatchObject({ sessionId: resumeSessionId });
        } else {
          expect(setup.method).toBe('session/new');
        }
        expect(setup.params).toMatchObject({
          mcpServers: [{
            name: displayName,
            headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
          }],
        });
        const prompts = agent.received.filter(({ method }) => method === 'session/prompt');
        expect(prompts).toHaveLength(1);
        const prompt = JSON.stringify(prompts[0].params);
        expect(occurrences(prompt, 'Lane policy id:')).toBe(1);
        expect(occurrences(prompt, `The host attaches the Ptah MCP server as \`${displayName}\`.`)).toBe(1);
        expect(occurrences(prompt, '## Before you exit')).toBe(1);
        expect(prompt.includes('Fresh context fixture')).toBe(!resume);
      } finally {
        seam.mockRestore();
        handle?.abort.abort();
        await agent.close();
      }
    });
  });
});

function claudeFixture(cliVersion?: string) {
  const logger = createMockLogger() as unknown as Logger;
  const credentials: jest.Mocked<IMcpCallerCredentials> = {
    issue: jest.fn<string, Parameters<IMcpCallerCredentials['issue']>>().mockReturnValue(token),
    revokeSubject: jest.fn(),
  };
  type AssemblyArgs = ConstructorParameters<typeof PtahCliSpawnOptions>;
  const assembly = new PtahCliSpawnOptions(
    logger,
    { createHooks: jest.fn(() => ({})) } as unknown as AssemblyArgs[1],
    { createHooks: jest.fn(() => ({})) } as unknown as AssemblyArgs[2],
    { getConfig: jest.fn(() => ({ enabled: false })) } as unknown as AssemblyArgs[3],
    { getProjectGuidanceContent: jest.fn(async () => undefined) } as unknown as AssemblyArgs[4],
    { getPort: () => port },
    undefined,
    undefined,
    credentials,
  );
  const sdkHandle: SdkHandle = {
    abort: new AbortController(),
    done: Promise.resolve(0),
    onOutput: jest.fn(),
  };
  const run = jest.fn((_context: ClaudeSdkLaneRunContext) => ({ handle: sdkHandle, setAgentId: jest.fn() }));
  const adapter = new ClaudeCliAdapter(logger, {
    loader: {
      getCliJsPath: async () => '/fixture/claude/cli.js',
      getQueryFunction: async () => jest.fn(),
      cachedCliVersionFor: () => cliVersion,
    },
    assembly,
    runner: { run },
    permissionHandler: {
      getPermissionLevel: () => 'ask',
      createCallback: () => async () => ({ behavior: 'deny', message: 'fixture' }),
    },
    processSpawner: { spawn: jest.fn() },
    models: { getNativeClaudeModels: async () => [] },
    policy: async () => unverifiedCapabilityPolicy(workingDirectory, 'test fixture'),
    syncHarness: async () => undefined,
    planLimits: () => ({
      attach: jest.fn(),
      onSystemInit: jest.fn(),
      onSignal: jest.fn(),
      end: jest.fn(),
      settled: Promise.resolve(),
    }),
    admission: () => null,
    defaults: () => ({ model: 'fixture-model' }),
  });
  return { adapter, run, credentials };
}

describe('SDK lane parity', () => {
  it('sends the authenticated Ptah server over stdin to a Claude Code that reads it there', async () => {
    const { adapter, run } = claudeFixture('2.1.333');
    await adapter.runSdk({ task, workingDirectory, agentId, mcpPort: port });

    const [context] = run.mock.calls[0];
    expect(context.options.mcpServersDelivery).toBe('initialize');
    expect(context.options.mcpServers?.['ptah']).toEqual({
      type: 'http',
      url: `http://localhost:${port}/agent/${agentId}/workspace/${encodeURIComponent(workingDirectory)}`,
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(context.options.env?.['PTAH_MCP_HEADER_0']).toBeUndefined();
  });

  it.each(['claude', 'ptah-cli'] as const)('reserves %s credentials for SDK assembly', (cli) => {
    expect(laneMcpTokenCapability(cli)).toBeNull();
    expect(laneMcpUsesSdkAssembly(cli)).toBe(true);
  });

  it.each([undefined, 'restored-claude-thread'])('delivers one authenticated Ptah server and each instruction to native Claude (%s)', async (resumeSessionId) => {
    const { adapter, run, credentials } = claudeFixture();
    expect(adapter.supportsMcp).toBe(true);
    await adapter.runSdk({ task, workingDirectory, agentId, mcpPort: port, resumeSessionId });

    const [context] = run.mock.calls[0];
    expect(context.options.resume).toBe(resumeSessionId);
    expect(credentials.issue).toHaveBeenCalledTimes(1);
    expect(credentials.issue).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'agent', agentId, capability: 'privileged' }),
      agentId,
      expect.any(Number),
    );
    // The fixture Claude Code has no known version: the bearer token leaves
    // argv for the child env, and argv carries only a reference (TASK_2026_2392).
    expect(context.options.mcpServersDelivery).toBe('argv');
    expect(context.options.mcpServers).toEqual({
      ptah: {
        type: 'http',
        url: `http://localhost:${port}/agent/${agentId}/workspace/${encodeURIComponent(workingDirectory)}`,
        headers: { Authorization: '${PTAH_MCP_HEADER_0}' },
      },
    });
    expect(JSON.stringify(context.options.mcpServers)).not.toContain(token);
    expect(context.options.env?.['PTAH_MCP_HEADER_0'] === `Bearer ${token}`).toBe(true);

    const firstTurn = await context.mailbox.prompt.next();
    expect(firstTurn.done).toBe(false);
    const message = firstTurn.value?.message.content;
    const system = context.options.systemPrompt;
    const systemText = typeof system === 'object' && !Array.isArray(system) && system.type === 'preset'
      ? system.append ?? ''
      : JSON.stringify(system);
    const instructions = `${systemText}\n${typeof message === 'string' ? message : ''}`;

    expect(instructions).toContain(task);
    expect(occurrences(instructions, PTAH_LANE_POLICY)).toBe(1);
    expect({
      reporting: occurrences(instructions, 'The host attaches the Ptah MCP server as `ptah`.'),
      completion: occurrences(instructions, '## Before you exit'),
    }).toEqual({ reporting: 1, completion: 1 });
  });
});
