import 'reflect-metadata';
import { tmpdir } from 'node:os';
import type { SessionMetadataStore } from '@ptah-extension/agent-sdk';
import {
  AgentId,
  isLiveAgentStatus,
  type AgentProcessInfo,
  type SpawnAgentResult,
} from '@ptah-extension/shared';
import { desktopApprovalGuard, type Logger } from '@ptah-extension/vscode-core';
import { LaneTurnInputRefusal } from '../../cli-adapters/cli-adapter.interface';
import type { SdkHandle } from '../../cli-adapters';
import type { PtahCliRegistry } from '../../../ptah-cli/ptah-cli-registry';
import { manifestFixture } from '../../testing/manifest.fixture';
import { AgentMessageRouter } from '../../agent-message-router.service';
import { AgentOutputBuffer } from '../../agent-output-buffer.service';
import { AgentProcessManager } from '../../agent-process-manager.service';
import { AgentSpawnEnvironment } from '../../agent-spawn-environment.service';
import { LaneAccountResumeError } from '../../lane-resume-gate';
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
    beginSpawn: jest.fn(() => ({
      agentId: NEW_AGENT_ID,
      startedAt: spawned.startedAt,
    })),
    assertSpawnActive: jest.fn(),
    assertSpawnNotStopped: jest.fn(),
    failSpawn: jest.fn(),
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
  return {
    handle,
    laneToolGate,
    onSessionResolved,
    manager,
    registry,
    sessionMetadata,
    setAgentId,
    resumer,
    spawned,
  };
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
    await expect(
      marked.resumer.resumePtahCli(
        { ...params, limitedByChild: true },
        '/worktree',
      ),
    ).rejects.toThrow('limited child session');
    expect(marked.registry.spawnAgent).not.toHaveBeenCalled();
    const unmarked = harness(undefined, (id) => id === 'parent-session');
    await expect(
      unmarked.resumer.resumePtahCli(params, '/worktree'),
    ).rejects.toThrow('limited child session');
    expect(unmarked.registry.spawnAgent).not.toHaveBeenCalled();
  });

  it('resumes a Ptah CLI lane of an unrestricted child after a restart and keeps the mark', async () => {
    const limitedParent = (id: string | undefined, stored?: boolean) =>
      isLimitedParent(id === 'parent-session', undefined, stored);
    const h = harness(undefined, limitedParent);
    await h.resumer.resume({ ...info, unrestrictedByChild: true }, 'continue');
    expect(h.registry.spawnAgent).toHaveBeenCalledTimes(1);
    expect(h.manager.spawnFromSdkHandle).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ unrestrictedByChild: true }),
    );
    const unmarked = harness(undefined, limitedParent);
    await expect(async () =>
      unmarked.resumer.resume(info, 'continue'),
    ).rejects.toThrow('limited child session');
  });

  it('does not refuse a resume when the parent is not a limited child', async () => {
    const h = harness(undefined, () => false);
    await h.resumer.resume(info, 'continue');
    expect(h.registry.spawnAgent).toHaveBeenCalled();
  });

  it('refuses a resume of a lane that a limited child started', async () => {
    const h = harness();
    await expect(async () =>
      h.resumer.resume({ ...info, limitedByChild: true }, 'continue'),
    ).rejects.toThrow('limited child session');
    expect(h.registry.spawnAgent).not.toHaveBeenCalled();
    expect(h.manager.spawnFromSdkHandle).not.toHaveBeenCalled();
  });

  it('hands the lane tool gate for the admitted agent id to the registry', async () => {
    const h = harness();
    await h.resumer.resume(info, 'continue');
    expect(h.manager.laneToolGateFor).toHaveBeenCalledWith(NEW_AGENT_ID);
    expect(h.registry.spawnAgent).toHaveBeenCalledWith(
      'ptah-config',
      'prepared task',
      expect.objectContaining({ laneToolGate: h.laneToolGate }),
    );
  });
  it('forwards a launch-time resume owner check even when the registry is starting a fresh handoff', async () => {
    const h = harness();
    const checkResumeOwner = jest.fn(() => {
      throw new Error('Ptah watchdog paused new work.');
    });
    jest
      .mocked(h.manager.prepareSdkHandleSpawn)
      .mockResolvedValueOnce({ task: 'fresh handoff', checkResumeOwner });
    jest
      .mocked(h.registry.spawnAgent)
      .mockImplementationOnce(async (_id, _task, options) => {
        options?.checkResumeOwner?.();
        throw new Error('Expected a paused owner refusal');
      });

    await expect(h.resumer.resume(info, 'continue')).rejects.toThrow(
      'Ptah watchdog paused new work.',
    );
    expect(checkResumeOwner).toHaveBeenCalledTimes(1);
    expect(h.manager.spawnFromSdkHandle).not.toHaveBeenCalled();
  });

  it('uses the live parent level for a registry resume', async () => {
    const h = harness((id) => (id === 'parent-session' ? 'plan' : undefined));
    await h.resumer.resume(
      { ...info, effectivePolicy: { permission: 'yolo', network: 'allow' } },
      'continue',
    );
    expect(h.registry.spawnAgent).toHaveBeenCalledWith(
      'ptah-config',
      'prepared task',
      expect.objectContaining({ parentLevel: 'plan' }),
    );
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
        checkSpawnActive: expect.any(Function),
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
      ((sessionId: string) => void) | undefined;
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
    await h.resumer.resume(
      { ...info, model: 'claude-opus-4', reasoningEffort: 'high' },
      'continue',
    );
    expect(h.registry.spawnAgent).toHaveBeenCalledWith(
      'ptah-config',
      'prepared task',
      expect.objectContaining({
        model: 'claude-opus-4',
        reasoningEffort: 'high',
      }),
    );
  });

  it('checks the resumed model before launch and keeps model and effort on the new record', async () => {
    const h = harness();
    await h.resumer.resume(
      { ...info, model: 'claude-opus-4', reasoningEffort: 'high' },
      'continue',
    );
    expect(h.manager.prepareSdkHandleSpawn).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'claude-opus-4' }),
    );
    expect(h.manager.spawnFromSdkHandle).toHaveBeenCalledWith(
      h.handle,
      expect.objectContaining({
        model: 'claude-opus-4',
        reasoningEffort: 'high',
      }),
    );
  });

  it('does not launch when the blocked-model check refuses the resumed model', async () => {
    const h = harness();
    jest
      .mocked(h.manager.prepareSdkHandleSpawn)
      .mockRejectedValueOnce(new Error('Model blocked'));
    await expect(
      h.resumer.resume({ ...info, model: 'blocked-model' }, 'continue'),
    ).rejects.toMatchObject({ code: 'spawn-failed' });
    expect(h.registry.spawnAgent).not.toHaveBeenCalled();
  });

  it('refuses an effort Ptah CLI has no level for before any spawn', async () => {
    const h = harness();
    // Thrown before any await, like the other pre-spawn refusals of `resume`.
    const failure = (async () =>
      h.resumer.resume({ ...info, reasoningEffort: 'turbo' }, 'continue'))();
    await expect(failure).rejects.toMatchObject({
      code: 'turn-settings-refused',
      message: 'Ptah CLI has no effort level "turbo".',
    });
    expect(h.manager.prepareSdkHandleSpawn).not.toHaveBeenCalled();
    expect(h.registry.spawnAgent).not.toHaveBeenCalled();
  });

  it('passes the refusal of a desktop grant through, not as a failed spawn', async () => {
    const h = harness();
    const refusal = Object.assign(new Error('An agent controls the desktop.'), {
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    jest.mocked(h.manager.prepareSdkHandleSpawn).mockRejectedValueOnce(refusal);

    await expect(h.resumer.resume(info, 'continue')).rejects.toBe(refusal);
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

type ManagerArgs = ConstructorParameters<typeof AgentProcessManager>;
type EnvironmentArgs = ConstructorParameters<typeof AgentSpawnEnvironment>;
type RegistrySpawnOptions = Parameters<PtahCliRegistry['spawnAgent']>[2];

/** A real manager behind the resumer; only its host collaborators are fakes. */
function realManagerHarness(maxConcurrentAgents = 3) {
  const root = tmpdir();
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  const cliDetection = { getAdapter: jest.fn() } as unknown as ManagerArgs[1];
  const sentry = { captureException: jest.fn() };
  const gate = {
    evaluate: jest.fn(async () => ({
      decision: 'resume',
      reason: 'within limits',
    })),
  };
  const credentials = { revokeSubject: jest.fn() };
  const environment = new AgentSpawnEnvironment(
    logger as unknown as ManagerArgs[0],
    cliDetection,
    {
      getWorkspaceRoot: () => root,
      getWorkspaceFolders: () => [root],
      getConfiguration: (_section: string, _key: string, fallback?: unknown) =>
        fallback,
      onDidChangeConfiguration: jest.fn(),
    } as unknown as EnvironmentArgs[2],
    { effort: { get: () => '' } } as unknown as EnvironmentArgs[3],
    sentry as unknown as EnvironmentArgs[4],
    null,
    null,
    null,
  );
  jest
    .spyOn(environment, 'maxConcurrentAgents')
    .mockReturnValue(maxConcurrentAgents);
  const manager = new AgentProcessManager(
    logger as unknown as ManagerArgs[0],
    cliDetection,
    { getRunningBySession: () => [] } as unknown as ManagerArgs[2],
    sentry as unknown as ManagerArgs[3],
    new AgentMessageRouter(logger as unknown as ManagerArgs[0], cliDetection),
    environment,
    new AgentOutputBuffer(logger as unknown as ManagerArgs[0]),
    {
      signal: jest.fn(async () => ({ delivered: false })),
    } as unknown as ManagerArgs[7],
    gate as unknown as ManagerArgs[8],
    { ownerForLane: () => undefined } as unknown as ManagerArgs[9],
    {
      recordWindowEvidence: jest.fn(),
      recordOwnerEvidence: jest.fn(),
      recordSuccess: jest.fn(),
    } as unknown as ManagerArgs[10],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    credentials as unknown as ManagerArgs[16],
  );

  const abort = new AbortController();
  const sendQuery = jest.fn();
  /** The registry's asynchronous setup, before its check and the SDK query. */
  const setup = jest.fn(async (): Promise<void> => undefined);
  const spawnAgent = jest.fn(
    async (_id: string, _task: string, options?: RegistrySpawnOptions) => {
      await setup();
      options?.checkSpawnActive?.();
      sendQuery();
      return {
        handle: {
          abort,
          done: new Promise<number>((resolve) =>
            abort.signal.addEventListener('abort', () => resolve(1)),
          ),
          onOutput: jest.fn(),
        } satisfies SdkHandle,
        agentName: 'Researcher',
        setAgentId: jest.fn(),
        potentialCapabilities: manifestFixture(),
        effectivePolicy: options?.resumePolicy ?? {},
      };
    },
  );
  const resumer = new PtahCliLaneResumer(
    manager,
    { spawnAgent, getMcpPort: () => 4321 },
    { createChild: jest.fn() },
    logger,
  );
  /** What a parent teardown does: stop each live lane the parent owns. */
  const stopParentLanes = async (): Promise<void> => {
    for (const lane of manager.listTrackedAgents()) {
      if (
        isLiveAgentStatus(lane.status) &&
        lane.parentSessionId === 'parent-session'
      )
        await manager.stop(lane.agentId);
    }
  };
  const lane: AgentProcessInfo = { ...info, workingDirectory: root };
  return {
    manager,
    gate,
    credentials,
    abort,
    sendQuery,
    setup,
    spawnAgent,
    resumer,
    stopParentLanes,
    lane,
  };
}

describe('PtahCliLaneResumer with a real process manager', () => {
  let h: ReturnType<typeof realManagerHarness>;
  const live = () =>
    h.manager
      .listTrackedAgents()
      .filter((lane) => isLiveAgentStatus(lane.status));

  beforeEach(() => {
    h = realManagerHarness();
  });
  afterEach(() => h.manager.disposeAll());

  it('never sends the SDK query after the parent stops its lanes during registry setup', async () => {
    h.setup.mockImplementationOnce(h.stopParentLanes);

    await expect(h.resumer.resume(h.lane, 'continue')).rejects.toMatchObject({
      name: 'LaneResumeError',
      code: 'spawn-failed',
    });

    expect(h.setup).toHaveBeenCalledTimes(1);
    expect(h.sendQuery).not.toHaveBeenCalled();
    expect(live()).toEqual([]);
  });

  it('never sends the SDK query after the parent stops its lanes during the resume gate', async () => {
    h.gate.evaluate.mockImplementationOnce(async () => {
      await h.stopParentLanes();
      return { decision: 'resume', reason: 'within limits' };
    });

    await expect(h.resumer.resume(h.lane, 'continue')).rejects.toMatchObject({
      code: 'spawn-failed',
    });

    expect(h.sendQuery).not.toHaveBeenCalled();
    expect(live()).toEqual([]);
  });

  it('never sends the SDK query after the host disposes the manager during setup', async () => {
    h.setup.mockImplementationOnce(() => h.manager.disposeAll());

    await expect(h.resumer.resume(h.lane, 'continue')).rejects.toMatchObject({
      code: 'spawn-failed',
    });

    expect(h.sendQuery).not.toHaveBeenCalled();
    expect(live()).toEqual([]);
  });

  it('revokes a credential that setup issued after the stop, when setup then fails', async () => {
    h.setup.mockImplementationOnce(async () => {
      await h.stopParentLanes();
      // Only a revocation after this point covers a token issued here.
      h.credentials.revokeSubject.mockClear();
      throw new Error('SDK module missing');
    });

    await expect(h.resumer.resume(h.lane, 'continue')).rejects.toMatchObject({
      code: 'spawn-failed',
    });

    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(
      h.spawnAgent.mock.calls[0]?.[2]?.agentId,
    );
  });

  it('leaves no record and no credential when setup fails, and frees the slot', async () => {
    h.setup.mockRejectedValueOnce(new Error('SDK module missing'));

    await expect(h.resumer.resume(h.lane, 'continue')).rejects.toMatchObject({
      code: 'spawn-failed',
      message: 'SDK module missing',
    });

    expect(h.manager.listTrackedAgents()).toEqual([]);
    expect(h.credentials.revokeSubject).toHaveBeenCalledWith(
      h.spawnAgent.mock.calls[0]?.[2]?.agentId,
    );
  });

  describe('while a desktop grant is active', () => {
    let releaseGrant: () => void = () => undefined;
    beforeEach(() => {
      releaseGrant = desktopApprovalGuard.bindGrantActivity(() => true);
    });
    afterEach(() => releaseGrant());

    it('reports a turn input refusal of setup, not the grant refusal', async () => {
      h.setup.mockRejectedValueOnce(
        new LaneTurnInputRefusal('Images are not supported'),
      );

      await expect(h.resumer.resume(h.lane, 'continue')).rejects.toMatchObject({
        name: 'LaneResumeError',
        code: 'turn-input-refused',
      });
      expect(h.sendQuery).not.toHaveBeenCalled();
      expect(live()).toEqual([]);
    });

    it('refuses the SDK query at launch when setup succeeds, with the grant refusal as it is', async () => {
      await expect(h.resumer.resume(h.lane, 'continue')).rejects.toMatchObject({
        name: 'RpcUserError',
        errorCode: 'DESKTOP_GRANT_ACTIVE',
      });
      expect(h.sendQuery).not.toHaveBeenCalled();
      expect(live()).toEqual([]);
    });
  });

  it('keeps an account refusal of the resume gate typed and leaves no record', async () => {
    h.gate.evaluate.mockRejectedValueOnce(
      new LaneAccountResumeError('conflict'),
    );

    await expect(h.resumer.resume(h.lane, 'continue')).rejects.toBeInstanceOf(
      LaneAccountResumeError,
    );

    expect(h.spawnAgent).not.toHaveBeenCalled();
    expect(h.manager.listTrackedAgents()).toEqual([]);
  });

  it('refuses at the lane limit before any setup', async () => {
    h = realManagerHarness(0);

    await expect(h.resumer.resume(h.lane, 'continue')).rejects.toMatchObject({
      code: 'spawn-failed',
      message: expect.stringContaining(
        'Maximum concurrent agent limit reached (0)',
      ),
    });

    expect(h.sendQuery).not.toHaveBeenCalled();
    expect(h.manager.listTrackedAgents()).toEqual([]);
  });

  it('registers a normal resume once, linked to the old lane with its settings', async () => {
    const effectivePolicy = {
      permission: 'plan' as const,
      network: 'deny' as const,
    };
    const result = await h.resumer.resume(
      {
        ...h.lane,
        model: 'claude-opus-4',
        reasoningEffort: 'high',
        effectivePolicy,
      },
      'continue',
    );

    expect(h.sendQuery).toHaveBeenCalledTimes(1);
    expect(h.spawnAgent.mock.calls[0]?.[2]?.agentId).toBe(result.agentId);
    expect(h.manager.listTrackedAgents()).toEqual([
      expect.objectContaining({
        agentId: result.agentId,
        status: 'running',
        cliSessionId: 'cli-session',
        parentSessionId: 'parent-session',
        resumedFromAgentId: OLD_AGENT_ID,
        ptahCliId: 'ptah-config',
        model: 'claude-opus-4',
        reasoningEffort: 'high',
        effectivePolicy,
      }),
    ]);
  });
});
