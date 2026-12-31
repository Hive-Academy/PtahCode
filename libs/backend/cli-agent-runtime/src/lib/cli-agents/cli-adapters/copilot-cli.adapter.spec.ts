import type { AcpSpawnOptions } from '@ptah-extension/acp-runtime';
import {
  createFakeAcpAgent,
  createFakeAcpTransport,
  type FakeAcpAgent,
} from '@ptah-extension/acp-runtime/testing';
import type { CliOutputSegment } from '@ptah-extension/shared';
import { probeCliVersionDetailed, resolveCliPath } from './cli-adapter.utils';
import type { SdkHandle } from './cli-adapter.interface';
import { desktopApprovalGuard } from '@ptah-extension/vscode-core';
import type { IProcessSpawner } from '@ptah-extension/platform-core';
import { CopilotCliAdapter } from './copilot-cli.adapter';

jest.mock('./cli-adapter.utils', () => ({
  ...jest.requireActual<typeof import('./cli-adapter.utils')>(
    './cli-adapter.utils',
  ),
  resolveCliPath: jest.fn(),
  probeCliVersionDetailed: jest.fn(),
}));

const options = { workingDirectory: process.cwd(), task: 'Synthetic task' };
const configOptions = [
  {
    type: 'select',
    category: 'model',
    id: 'model-choice',
    name: 'Model',
    currentValue: 'test-model',
    options: [{ value: 'test-model', name: 'Test model' }],
  },
  {
    type: 'select',
    category: 'thought_level',
    id: 'effort-choice',
    name: 'Effort',
    currentValue: 'high',
    options: [{ value: 'high', name: 'High' }],
  },
];

function laneRig(agent = createFakeAcpAgent({ configOptions })) {
  const spawns: AcpSpawnOptions[] = [];
  agent.handle('session/prompt', async (params, fake) => {
    await fake.sessionUpdate(String(params['sessionId']), {
      sessionUpdate: 'usage_update',
      used: 2,
      size: 100,
    });
    return {
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 1, outputTokens: 1 },
      },
    };
  });
  const adapter = new CopilotCliAdapter(undefined, undefined, (spawn) => {
    spawns.push(spawn);
    return createFakeAcpTransport(agent);
  });
  return { adapter, agent, spawns };
}

describe('CopilotCliAdapter', () => {
  const agents: FakeAcpAgent[] = [];
  const handles: SdkHandle[] = [];

  function rig(agent?: FakeAcpAgent) {
    const result = laneRig(agent);
    agents.push(result.agent);
    return result;
  }

  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(resolveCliPath).mockResolvedValue('copilot-on-path');
    jest.mocked(probeCliVersionDetailed).mockResolvedValue({
      version: '1.0.0',
      exitCode: 0,
    });
  });

  afterEach(async () => {
    for (const handle of handles.splice(0)) handle.abort.abort();
    await Promise.all(agents.splice(0).map((agent) => agent.close()));
  });

  it('detects the binary and starts ACP stdio with the resolved executable', async () => {
    const { adapter, spawns } = rig();
    expect(await adapter.detect()).toMatchObject({
      cli: 'copilot',
      path: 'copilot-on-path',
      installed: true,
      version: '1.0.0',
    });
    expect(resolveCliPath).toHaveBeenCalledWith('copilot');
    const handle = await adapter.runSdk(options);
    handles.push(handle);
    expect(await handle.done).toBe(0);
    expect(spawns).toEqual([
      expect.objectContaining({
        command: 'copilot-on-path',
        args: ['--acp'],
        cwd: options.workingDirectory,
      }),
    ]);
  });

  it('uses the executable override without a PATH lookup', async () => {
    const { adapter, spawns } = rig();
    const handle = await adapter.runSdk({
      ...options,
      binaryPath: 'custom-copilot',
    });
    handles.push(handle);
    expect(await handle.done).toBe(0);
    expect(resolveCliPath).not.toHaveBeenCalled();
    expect(spawns[0]?.command).toBe('custom-copilot');
  });

  it('reads advertised models and efforts without prompting', async () => {
    const { adapter, agent } = rig();
    expect(await adapter.stoppedLaneCatalog(options.workingDirectory)).toEqual({
      models: [{ id: 'test-model', name: 'Test model', isDefault: true }],
      efforts: ['high'],
    });
    expect(agent.received.map((message) => message.method)).toEqual([
      'initialize',
      'session/new',
    ]);
  });

  describe('the catalog read while a desktop grant is active', () => {
    function catalogRig() {
      const baseSpawn = jest.fn();
      const spawner = { spawnProcess: baseSpawn } as unknown as IProcessSpawner;
      const seen: AcpSpawnOptions[] = [];
      const agent = createFakeAcpAgent({ configOptions });
      agents.push(agent);
      const adapter = new CopilotCliAdapter(spawner, undefined, (spawn) => {
        seen.push(spawn);
        return createFakeAcpTransport(agent);
      });
      return { adapter, baseSpawn, seen };
    }

    it('refuses the process start of the catalog and starts no child', async () => {
      const { adapter, baseSpawn, seen } = catalogRig();
      let active = true;
      const release = desktopApprovalGuard.bindGrantActivity(() => active);
      try {
        await adapter
          .stoppedLaneCatalog(options.workingDirectory)
          .catch(() => undefined);
        const spawner = seen[0]?.spawner;
        expect(() => spawner?.spawnProcess({} as never)).toThrow();
        expect(baseSpawn).not.toHaveBeenCalled();
        active = false;
        spawner?.spawnProcess({} as never);
        expect(baseSpawn).toHaveBeenCalledTimes(1);
      } finally {
        release();
      }
    });
  });

  it('rejects a selected effort outside the advertised values before prompting', async () => {
    const { adapter, agent } = rig();
    const handle = await adapter.runSdk({
      ...options,
      reasoningEffort: 'unsupported',
    });
    handles.push(handle);
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    expect(await handle.done).toBe(1);
    expect(
      segments.some(
        (segment) =>
          segment.type === 'error' && segment.content.includes('unsupported'),
      ),
    ).toBe(true);
    expect(agent.received.map((message) => message.method)).not.toContain(
      'session/prompt',
    );
  });

  it('offers no effort choices when the running agent advertised none', async () => {
    const { adapter } = rig(createFakeAcpAgent());
    const handle = await adapter.runSdk(options);
    handles.push(handle);
    expect(await handle.done).toBe(0);
    expect(await handle.listTurnOptions?.()).toMatchObject({ efforts: [] });
  });

  it('continues on one process and attaches to the native session on a new process', async () => {
    const first = rig();
    const handle = await first.adapter.runSdk(options);
    handles.push(handle);
    expect(await handle.done).toBe(0);
    const continuation = await handle.continue?.('Another turn');
    expect(await continuation?.done).toBe(0);
    expect(first.spawns).toHaveLength(1);
    expect(
      first.agent.received.filter(
        (message) => message.method === 'session/prompt',
      ),
    ).toHaveLength(2);
    const next = rig();
    const rebound = await next.adapter.runSdk({
      ...options,
      resumeSessionId: handle.getSessionId?.(),
    });
    handles.push(rebound);
    expect(await rebound.done).toBe(0);
    expect(next.agent.received).toContainEqual(
      expect.objectContaining({
        method: 'session/resume',
        params: expect.objectContaining({ sessionId: 'fake-session-1' }),
      }),
    );
  });

  it('answers scoped ACP permissions and retires the process on cancellation', async () => {
    const { adapter, agent } = rig();
    let completePermissions: (answers: unknown[]) => void = () => undefined;
    const permissions = new Promise<unknown[]>((resolve) => {
      completePermissions = resolve;
    });
    agent.handle('session/prompt', async (params, fake) => {
      const answers = [];
      for (const kind of ['edit', 'execute']) {
        const reply = await fake.request('session/request_permission', {
          sessionId: params['sessionId'],
          toolCall: { toolCallId: kind, kind, title: kind },
          options: [
            { optionId: 'allow', kind: 'allow_once', name: 'Allow' },
            { optionId: 'deny', kind: 'reject_once', name: 'Deny' },
          ],
        });
        answers.push(reply.result);
      }
      completePermissions(answers);
      return { hold: true };
    });
    const handle = await adapter.runSdk({
      ...options,
      permission: 'auto-edit',
    });
    handles.push(handle);
    expect(await permissions).toEqual([
      { outcome: { outcome: 'selected', optionId: 'allow' } },
      { outcome: { outcome: 'selected', optionId: 'deny' } },
    ]);
    handle.abort.abort();
    expect(
      await agent.next((message) => message.method === 'session/cancel'),
    ).toMatchObject({
      params: { sessionId: 'fake-session-1' },
    });
    await handle.done;
    expect(handle.supportsContinuation?.()).toBe(false);
    expect(handle.getPromptError?.()).toBeUndefined();
  });

  it('emits one usage total for each prompt and forwards only structured prompt errors', async () => {
    const { adapter, agent } = rig();
    agent.handle('session/prompt', async (params, fake) => {
      await fake.sessionUpdate(String(params['sessionId']), {
        sessionUpdate: 'usage_update',
        used: 900,
        size: 1000,
      });
      return {
        result: {
          stopReason: 'end_turn',
          usage: {
            inputTokens: 7,
            outputTokens: 2,
            cachedReadTokens: 5,
            totalTokens: 14,
          },
        },
      };
    });
    const handle = await adapter.runSdk(options);
    handles.push(handle);
    const segments: CliOutputSegment[] = [];
    handle.onSegment?.((segment) => segments.push(segment));
    const evidence: unknown[] = [];
    handle.onSessionUsage?.((snapshot) => evidence.push(snapshot));
    expect(await handle.done).toBe(0);
    await agent.sessionUpdate('fake-session-1', {
      sessionUpdate: 'usage_update',
      used: 950,
      size: 1000,
      cost: { amount: 0.39, currency: 'USD' },
    });
    expect(evidence.at(-1)).toMatchObject({
      sessionId: 'fake-session-1',
      usage: {
        contextTokens: 950,
        contextWindow: 1000,
        cost: { amount: 0.39, currency: 'USD' },
      },
    });
    expect(await (await handle.continue?.('Another turn'))?.done).toBe(0);
    expect(evidence.at(-1)).toMatchObject({
      usage: {
        contextTokens: 900,
        contextWindow: 1000,
        cost: { amount: 0.39, currency: 'USD' },
      },
    });
    expect(evidence.at(-1)).not.toHaveProperty('turnId');
    expect(handle.usageScope).toBe('turn');
    const usage = segments.filter(
      (segment) => segment.turnTelemetry && segment.usage,
    );
    expect(usage).toHaveLength(2);
    const turnIds: string[] = [];
    for (const segment of usage) {
      expect(segment.usage).toMatchObject({
        inputTokens: 7,
        outputTokens: 2,
        cacheReadTokens: 5,
      });
      expect(segment.usage).not.toHaveProperty('cacheWriteTokens');
      expect(segment.usage).not.toHaveProperty('contextTokens');
      expect(segment.usage).not.toHaveProperty('costUsd');
      if (segment.turnTelemetry?.status === 'reported')
        turnIds.push(segment.turnTelemetry.usage.turnId);
    }
    expect(new Set(turnIds).size).toBe(2);
    expect(handle.getPromptError?.()).toBeUndefined();
    const error = {
      code: -32000,
      message: 'Synthetic 429',
      data: { status: 429 },
    };
    agent.handle('session/prompt', () => ({ error }));
    expect(await (await handle.continue?.('Fail this turn'))?.done).toBe(1);
    expect(handle.getPromptError?.()).toEqual(error);
  });
});
