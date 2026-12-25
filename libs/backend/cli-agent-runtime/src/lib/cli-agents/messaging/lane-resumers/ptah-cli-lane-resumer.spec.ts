import 'reflect-metadata';
import type { SessionMetadataStore } from '@ptah-extension/agent-sdk';
import {
  AgentId,
  type AgentProcessInfo,
  type SpawnAgentResult,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SdkHandle } from '../../cli-adapters';
import type { PtahCliRegistry } from '../../../ptah-cli/ptah-cli-registry';
import { manifestFixture } from '../../testing/manifest.fixture';
import { AgentLaneResumeService } from '../agent-lane-resume.service';
import { isLimitedParent } from '../parent-lane-level';
import { LaneResumeError } from './lane-resumer.port';
import {
  PtahCliLaneResumer,
  type PtahCliLaneResumerManager,
} from './ptah-cli-lane-resumer';

const OLD_AGENT_ID = AgentId.from('aaaaaaaa-bbbb-4ccc-8ddd-000000000201');
const NEW_AGENT_ID = AgentId.from('aaaaaaaa-bbbb-4ccc-8ddd-000000000202');
const info: AgentProcessInfo = {
  agentId: OLD_AGENT_ID,
  cli: 'ptah-cli',
  task: 'original',
  workingDirectory: '/worktree',
  status: 'completed',
  startedAt: '2026-11-07T00:00:00.000Z',
  cliSessionId: 'cli-session',
  parentSessionId: 'parent-session',
  ptahCliId: 'ptah-config',
};

function harness(
  parentLevel?: (id: string | undefined) => 'plan' | undefined,
  limitedParent?: (id: string | undefined) => boolean,
) {
  const onSessionResolved = jest.fn();
  const handle: SdkHandle = {
    abort: new AbortController(),
    done: new Promise<number>(() => undefined),
    onOutput: jest.fn(),
    onSessionResolved,
  };
  const spawned: SpawnAgentResult = {
    agentId: NEW_AGENT_ID,
    cli: 'ptah-cli',
    status: 'running',
    startedAt: '2026-11-07T00:01:00.000Z',
    cliSessionId: 'cli-session',
  };
  const laneToolGate = jest.fn(() => undefined);
  const manager: PtahCliLaneResumerManager = {
    prepareSdkHandleSpawn: jest.fn(async () => ({
      task: 'prepared task',
      resumeSessionId: 'cli-session',
    })),
    reserveAgentId: jest.fn(() => NEW_AGENT_ID),
    laneToolGateFor: jest.fn(() => laneToolGate),
    spawnFromSdkHandle: jest.fn(async () => spawned),
  };
  const setAgentId = jest.fn();
  const registry: Pick<PtahCliRegistry, 'spawnAgent' | 'getMcpPort'> = {
    spawnAgent: jest.fn(async () => ({
      handle,
      agentName: 'Researcher',
      setAgentId,
      potentialCapabilities: manifestFixture(),
      effectivePolicy: {},
    })),
    getMcpPort: jest.fn(() => 4321),
  };
  const sessionMetadata = {
    createChild: jest.fn(
      () =>
        new Promise<Awaited<ReturnType<SessionMetadataStore['createChild']>>>(
          () => undefined,
        ),
    ),
  } as Pick<SessionMetadataStore, 'createChild'>;
  const logger: Pick<Logger, 'warn'> = {
    warn: jest.fn(),
  };
  const resumer = new PtahCliLaneResumer(
    manager,
    registry,
    sessionMetadata,
    logger,
    parentLevel,
    limitedParent,
  );
  return { handle, laneToolGate, onSessionResolved, manager, registry, sessionMetadata, setAgentId, resumer, spawned };
}

describe('PtahCliLaneResumer', () => {
  it('refuses the public resume route for a limited child, with or without a stored marker', async () => {
    const params = {
      cliSessionId: 'cli-session',
      cli: 'ptah-cli' as const,
      task: 'continue',
      parentSessionId: 'parent-session',
      ptahCliId: 'ptah-config',
    };
    const marked = harness();
    await expect(marked.resumer.resumePtahCli({ ...params, limitedByChild: true }, '/worktree')).rejects.toThrow('limited child session');
    expect(marked.registry.spawnAgent).not.toHaveBeenCalled();
    const unmarked = harness(undefined, (id) => id === 'parent-session');
    await expect(unmarked.resumer.resumePtahCli(params, '/worktree')).rejects.toThrow('limited child session');
    expect(unmarked.registry.spawnAgent).not.toHaveBeenCalled();
  });

  it('resumes a Ptah CLI lane of an unrestricted child after a restart and keeps the mark', async () => {
    const limitedParent = (id: string | undefined, stored?: boolean) => isLimitedParent(id === 'parent-session', undefined, stored);
    const h = harness(undefined, limitedParent);
    await h.resumer.resume({ ...info, unrestrictedByChild: true }, 'continue');
    expect(h.registry.spawnAgent).toHaveBeenCalledTimes(1);
    expect(h.manager.spawnFromSdkHandle).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ unrestrictedByChild: true }));
    const unmarked = harness(undefined, limitedParent);
    await expect(async () => unmarked.resumer.resume(info, 'continue')).rejects.toThrow('limited child session');
  });

  it('does not refuse a resume when the parent is not a limited child', async () => {
    const h = harness(undefined, () => false);
    await h.resumer.resume(info, 'continue');
    expect(h.registry.spawnAgent).toHaveBeenCalled();
  });

  it('refuses a resume of a lane that a limited child started', async () => {
    const h = harness();
    await expect(async () => h.resumer.resume({ ...info, limitedByChild: true }, 'continue')).rejects.toThrow(
      'limited child session',
    );
    expect(h.registry.spawnAgent).not.toHaveBeenCalled();
    expect(h.manager.spawnFromSdkHandle).not.toHaveBeenCalled();
  });
  it('hands the lane tool gate for the reserved agent id to the registry', async () => {
    const h = harness();
    await h.resumer.resume(info, 'continue');
    expect(h.manager.laneToolGateFor).toHaveBeenCalledWith(NEW_AGENT_ID);
    expect(h.registry.spawnAgent).toHaveBeenCalledWith('ptah-config', 'prepared task',
      expect.objectContaining({ laneToolGate: h.laneToolGate }));
  });
  it('forwards a launch-time resume owner check even when the registry is starting a fresh handoff', async () => {
    const h = harness();
    const checkResumeOwner = jest.fn(() => { throw new Error('Ptah watchdog paused new work.'); });
    jest.mocked(h.manager.prepareSdkHandleSpawn).mockResolvedValueOnce({ task: 'fresh handoff', checkResumeOwner });
    jest.mocked(h.registry.spawnAgent).mockImplementationOnce(async (_id, _task, options) => {
      options?.checkResumeOwner?.();
      throw new Error('Expected a paused owner refusal');
    });

    await expect(h.resumer.resume(info, 'continue')).rejects.toThrow('Ptah watchdog paused new work.');
    expect(checkResumeOwner).toHaveBeenCalledTimes(1);
    expect(h.manager.spawnFromSdkHandle).not.toHaveBeenCalled();
  });

  it('uses the live parent level for a registry resume', async () => {
    const h = harness((id) => id === 'parent-session' ? 'plan' : undefined);
    await h.resumer.resume({ ...info, effectivePolicy: { permission: 'yolo', network: 'allow' } }, 'continue');
    expect(h.registry.spawnAgent).toHaveBeenCalledWith('ptah-config', 'prepared task',
      expect.objectContaining({ parentLevel: 'plan' }));
  });
  it('carries the saved permission and network policy and stores it on the new record', async () => {
    const h = harness();
    const policy = { permission: 'plan' as const, network: 'deny' as const };
    jest.mocked(h.registry.spawnAgent).mockResolvedValueOnce({
      handle: h.handle,
      agentName: 'Researcher',
      setAgentId: h.setAgentId,
      potentialCapabilities: manifestFixture(),
      effectivePolicy: policy,
    });

    await h.resumer.resume({ ...info, effectivePolicy: policy }, 'continue');

    expect(h.registry.spawnAgent).toHaveBeenCalledWith(
      'ptah-config',
      'prepared task',
      expect.objectContaining({ permission: 'plan', network: 'deny' }),
    );
    expect(h.manager.spawnFromSdkHandle).toHaveBeenCalledWith(
      h.handle,
      expect.objectContaining({ effectivePolicy: policy }),
    );
  });

  it('runs the registry resume sequence with parent and previous agent identity', async () => {
    const h = harness();

    await expect(h.resumer.resume(info, 'continue')).resolves.toBe(h.spawned);
    expect(h.manager.prepareSdkHandleSpawn).toHaveBeenCalledWith({
      cli: 'ptah-cli',
      task: 'continue',
      resumeSessionId: 'cli-session',
    });
    expect(h.registry.spawnAgent).toHaveBeenCalledWith(
      'ptah-config',
      'prepared task',
      {
        workingDirectory: '/worktree',
        resumeSessionId: 'cli-session',
        parentSessionId: 'parent-session',
        agentId: NEW_AGENT_ID,
        laneToolGate: h.laneToolGate,
      },
    );
    expect(h.manager.spawnFromSdkHandle).toHaveBeenCalledWith(
      h.handle,
      expect.objectContaining({
        parentSessionId: 'parent-session',
        resumedFromAgentId: OLD_AGENT_ID,
        ptahCliId: 'ptah-config',
        agentId: NEW_AGENT_ID,
        mcpPort: 4321,
        expectsMcp: true,
      }),
    );
    expect(h.setAgentId).toHaveBeenCalledWith(NEW_AGENT_ID);
  });

  it('keeps child metadata creation on session resolution', async () => {
    const h = harness();
    await h.resumer.resume(info, 'continue');
    const callback = h.onSessionResolved.mock.calls[0]?.[0] as
      | ((sessionId: string) => void)
      | undefined;
    if (!callback) throw new Error('session callback not registered');

    callback('resolved-sdk-session');
    expect(h.sessionMetadata.createChild).toHaveBeenCalledWith(
      'resolved-sdk-session',
      '/worktree',
      'Researcher',
    );
  });

  it('carries the turn effort into the resumed query (S4)', async () => {
    const h = harness();
    await h.resumer.resume({ ...info, model: 'claude-opus-4', reasoningEffort: 'high' }, 'continue');
    expect(h.registry.spawnAgent).toHaveBeenCalledWith('ptah-config', 'prepared task',
      expect.objectContaining({ model: 'claude-opus-4', reasoningEffort: 'high' }));
  });

  it('checks the resumed model before launch and keeps model and effort on the new record', async () => {
    const h = harness();
    await h.resumer.resume({ ...info, model: 'claude-opus-4', reasoningEffort: 'high' }, 'continue');
    expect(h.manager.prepareSdkHandleSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'claude-opus-4' }));
    expect(h.manager.spawnFromSdkHandle).toHaveBeenCalledWith(h.handle,
      expect.objectContaining({ model: 'claude-opus-4', reasoningEffort: 'high' }));
  });

  it('does not launch when the blocked-model check refuses the resumed model', async () => {
    const h = harness();
    jest.mocked(h.manager.prepareSdkHandleSpawn).mockRejectedValueOnce(new Error('Model blocked'));
    await expect(h.resumer.resume({ ...info, model: 'blocked-model' }, 'continue'))
      .rejects.toMatchObject({ code: 'spawn-failed' });
    expect(h.registry.spawnAgent).not.toHaveBeenCalled();
  });

  it('refuses an effort Ptah CLI has no level for before any spawn', async () => {
    const h = harness();
    // Thrown before any await, like the other pre-spawn refusals of `resume`.
    const failure = (async () => h.resumer.resume({ ...info, reasoningEffort: 'turbo' }, 'continue'))();
    await expect(failure).rejects.toMatchObject({
      code: 'turn-settings-refused', message: 'Ptah CLI has no effort level "turbo".',
    });
    expect(h.manager.prepareSdkHandleSpawn).not.toHaveBeenCalled();
    expect(h.registry.spawnAgent).not.toHaveBeenCalled();
  });

  it('raises LaneResumeError for a registry refusal', async () => {
    const h = harness();
    h.registry.spawnAgent = jest.fn(async () => ({
      status: 'disabled' as const,
      message: 'agent disabled',
    }));

    const failure = h.resumer.resume(info, 'continue');
    await expect(failure).rejects.toBeInstanceOf(LaneResumeError);
    await expect(failure).rejects.toMatchObject({
      code: 'spawn-failed',
      message: 'Ptah CLI agent resume failed: agent disabled',
    });
    expect(h.manager.spawnFromSdkHandle).not.toHaveBeenCalled();
  });

  it('routes service resumes and explicit RPC resumes through this resumer', async () => {
    const h = harness();
    const service = new AgentLaneResumeService(
      {
        spawn: jest.fn(),
        prepareSdkHandleSpawn: h.manager.prepareSdkHandleSpawn,
        findAgentInfo: jest.fn(),
        releaseIdleForResume: jest.fn(async () => undefined),
      },
      h.resumer,
    );

    await expect(service.resume(info, 'continue')).resolves.toBe(h.spawned);
    await expect(
      service.resumePtahCli(
        {
          cliSessionId: 'cli-session',
          cli: 'ptah-cli',
          task: 'RPC continue',
          parentSessionId: 'parent-session',
          ptahCliId: 'ptah-config',
          previousAgentId: OLD_AGENT_ID,
        },
        '/worktree',
      ),
    ).resolves.toBe(h.spawned);
    expect(h.registry.spawnAgent).toHaveBeenCalledTimes(2);
  });
});
