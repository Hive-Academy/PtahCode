import {
  AgentId,
  type AgentProcessInfo,
  type SpawnAgentRequest,
} from '@ptah-extension/shared';
import { LaneResumeError } from './lane-resumer.port';
import { isLimitedParent } from '../parent-lane-level';
import { SystemCliLaneResumer } from './system-cli-lane-resumer';
import { LaneSpawnPolicyError } from '../../lane-spawn-policy';

const AGENT_ID = AgentId.from('aaaaaaaa-bbbb-4ccc-8ddd-000000000101');
const NEW_AGENT_ID = AgentId.from('aaaaaaaa-bbbb-4ccc-8ddd-000000000102');
const info: AgentProcessInfo = {
  agentId: AGENT_ID,
  cli: 'codex',
  task: 'original',
  workingDirectory: '/worktree',
  status: 'completed',
  startedAt: '2026-11-07T00:00:00.000Z',
  cliSessionId: 'cli-session',
  parentSessionId: 'parent-session',
  effectivePolicy: { permission: 'plan', network: 'deny' },
};

describe('SystemCliLaneResumer', () => {
  it('forwards the floor exclusion when a cold resume has no saved model', async () => {
    const routeFacts = {
      routeId: 'r',
      phaseId: 'review',
      laneId: 'antigravity',
      source: 'ranking',
      model: 'lane-default',
      belowFloorModel: 'gemini-4-hydrogen-low',
      effort: 'high',
      decisionModel: null,
      proposalConfidence: null,
    } as const;
    const spawn = jest.fn(async () => ({
      agentId: NEW_AGENT_ID,
      cli: 'antigravity' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const resumer = new SystemCliLaneResumer({
      spawn,
      releaseIdleForResume: jest.fn(async () => undefined),
    });
    await resumer.resume(
      { ...info, cli: 'antigravity', routeFacts },
      'continue',
    );
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        routeFacts,
        resumeSessionId: info.cliSessionId,
      }),
    );
  });

  it('passes the turn images to the spawn as turnImages', async () => {
    const spawn = jest.fn(async () => ({
      agentId: NEW_AGENT_ID,
      cli: 'claude' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const resumer = new SystemCliLaneResumer({
      spawn,
      releaseIdleForResume: jest.fn(async () => undefined),
    });
    const images = [{ data: 'iVBORw0KGgo=', mediaType: 'image/png' }];
    await resumer.resume({ ...info, cli: 'claude' }, 'look', undefined, images);
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({ turnImages: images }),
    );
  });

  it('turns a lane policy refusal into a non-retryable policy-refused error (L12)', async () => {
    const spawn = jest.fn(async () => {
      throw new LaneSpawnPolicyError({
        code: 'UNSUPPORTED_LANE_POLICY',
        field: 'permission',
        cli: 'grok',
        requested: { permission: 'plan' },
        reason:
          'Parent session level permission: Grok exposes no native read-only plan flag.',
      });
    });
    const resumer = new SystemCliLaneResumer({
      spawn,
      releaseIdleForResume: jest.fn(async () => undefined),
    });
    await expect(
      resumer.resume({ ...info, cli: 'grok' }, 'continue'),
    ).rejects.toMatchObject({
      code: 'policy-refused',
      message:
        'Parent session level permission: Grok exposes no native read-only plan flag.',
    });
  });

  it('uses the current parent level on cold resume', async () => {
    const spawn = jest.fn(async () => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const resumer = new SystemCliLaneResumer(
      { spawn, releaseIdleForResume: jest.fn(async () => undefined) },
      (id) => (id === 'parent-session' ? 'plan' : undefined),
    );
    await resumer.resume(
      { ...info, effectivePolicy: { permission: 'yolo', network: 'allow' } },
      'continue',
    );
    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({ parentLevel: 'plan' }),
    );
  });
  it('keeps the limit of a lane that a limited child started', async () => {
    const spawn = jest.fn(async (_request: SpawnAgentRequest) => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const resumer = new SystemCliLaneResumer({
      spawn,
      releaseIdleForResume: jest.fn(async () => undefined),
    });
    await resumer.resume({ ...info, limitedByChild: true }, 'continue');
    await resumer.resume(info, 'continue');
    expect(spawn.mock.calls[0][0]).toMatchObject({ limitedByChild: true });
    expect(spawn.mock.calls[1][0]).not.toHaveProperty('limitedByChild');
  });
  it('limits a resume of an unmarked lane when the parent is a limited child', async () => {
    const spawn = jest.fn(async (_request: SpawnAgentRequest) => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const limitedParent = jest.fn(
      (id: string | undefined) => id === 'parent-session',
    );
    const resumer = new SystemCliLaneResumer(
      { spawn, releaseIdleForResume: jest.fn(async () => undefined) },
      undefined,
      limitedParent,
    );
    await resumer.resume(info, 'continue');
    await resumer.resume(
      { ...info, parentSessionId: 'other-parent' },
      'continue',
    );
    expect(spawn.mock.calls[0][0]).toMatchObject({ limitedByChild: true });
    expect(spawn.mock.calls[1][0]).not.toHaveProperty('limitedByChild');
  });
  it('keeps no limit for an unrestricted child after a restart, and carries the mark', async () => {
    const spawn = jest.fn(async (_request: SpawnAgentRequest) => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    // Restart: the level of the parent is unknown, so only the stored mark decides.
    const limitedParent = (id: string | undefined, stored?: boolean) =>
      isLimitedParent(id === 'parent-session', undefined, stored);
    const resumer = new SystemCliLaneResumer(
      { spawn, releaseIdleForResume: jest.fn(async () => undefined) },
      undefined,
      limitedParent,
    );
    await resumer.resume({ ...info, unrestrictedByChild: true }, 'continue');
    await resumer.resume(info, 'continue');
    expect(spawn.mock.calls[0][0]).not.toHaveProperty('limitedByChild');
    expect(spawn.mock.calls[0][0]).toMatchObject({ unrestrictedByChild: true });
    expect(spawn.mock.calls[1][0]).toMatchObject({ limitedByChild: true });
  });
  it.each([
    ['no stored level', undefined, 'plan'],
    ['a stored yolo', { permission: 'yolo' as const }, 'plan'],
    ['a stored auto-edit', { permission: 'auto-edit' as const }, 'auto-edit'],
  ])('resumes a marked lane with %s at %s', async (_name, policy, expected) => {
    const spawn = jest.fn(async (_request: SpawnAgentRequest) => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const resumer = new SystemCliLaneResumer({
      spawn,
      releaseIdleForResume: jest.fn(async () => undefined),
    });
    await resumer.resume(
      { ...info, limitedByChild: true, effectivePolicy: policy },
      'continue',
    );
    expect(spawn.mock.calls[0][0]).toMatchObject({ permission: expected });
  });
  it('resumes an unmarked lane at plan when its parent is limited and no level is stored', async () => {
    const spawn = jest.fn(async (_request: SpawnAgentRequest) => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const resumer = new SystemCliLaneResumer(
      { spawn, releaseIdleForResume: jest.fn(async () => undefined) },
      undefined,
      () => true,
    );
    await resumer.resume(
      { ...info, effectivePolicy: { permission: 'yolo' } },
      'continue',
    );
    expect(spawn.mock.calls[0][0]).toMatchObject({ permission: 'plan' });
  });
  it('leaves the stored level of an unmarked lane as it is', async () => {
    const spawn = jest.fn(async (_request: SpawnAgentRequest) => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const resumer = new SystemCliLaneResumer({
      spawn,
      releaseIdleForResume: jest.fn(async () => undefined),
    });
    await resumer.resume(
      { ...info, effectivePolicy: { permission: 'yolo' } },
      'continue',
    );
    expect(spawn.mock.calls[0][0]).toMatchObject({ permission: 'yolo' });
  });
  it('keeps the parent and marks the previous agent on resume', async () => {
    const releaseIdleForResume = jest.fn(async () => undefined);
    const spawn = jest.fn(async () => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: '2026-11-07T00:01:00.000Z',
      cliSessionId: 'cli-session',
    }));
    const resumer = new SystemCliLaneResumer({ spawn, releaseIdleForResume });

    await expect(resumer.resume(info, 'continue')).resolves.toMatchObject({
      agentId: NEW_AGENT_ID,
      cliSessionId: 'cli-session',
    });
    expect(releaseIdleForResume).toHaveBeenCalledWith(AGENT_ID);
    expect(spawn).toHaveBeenCalledWith({
      cli: 'codex',
      task: 'continue',
      workingDirectory: '/worktree',
      resumeSessionId: 'cli-session',
      parentSessionId: 'parent-session',
      ptahCliId: undefined,
      resumedFromAgentId: AGENT_ID,
      permission: 'plan',
      network: 'deny',
      resumePolicy: { permission: 'plan', network: 'deny' },
    });
  });

  it('passes a restored plan snapshot through even when the requested policy was yolo', async () => {
    const spawn = jest.fn(async () => ({
      agentId: NEW_AGENT_ID,
      cli: 'codex' as const,
      status: 'running' as const,
      startedAt: 'now',
    }));
    const resumer = new SystemCliLaneResumer({
      spawn,
      releaseIdleForResume: jest.fn(async () => undefined),
    });

    await resumer.resume(
      {
        ...info,
        effectivePolicy: { permission: 'plan' },
        requestedPolicy: { permission: 'yolo' },
      },
      'continue',
    );

    expect(spawn).toHaveBeenCalledWith(
      expect.objectContaining({
        permission: 'plan',
        resumePolicy: { permission: 'plan' },
      }),
    );
  });

  it('raises LaneResumeError when the spawn fails', async () => {
    const resumer = new SystemCliLaneResumer({
      releaseIdleForResume: jest.fn(async () => undefined),
      spawn: jest.fn(async () => {
        throw new Error('provider unavailable');
      }),
    });

    const failure = resumer.resume(info, 'continue');
    await expect(failure).rejects.toBeInstanceOf(LaneResumeError);
    await expect(failure).rejects.toMatchObject({
      code: 'spawn-failed',
      message: 'provider unavailable',
    });
  });

  it('passes the refusal of a desktop grant through, not as a failed spawn', async () => {
    const refusal = Object.assign(new Error('An agent controls the desktop.'), {
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    const resumer = new SystemCliLaneResumer({
      releaseIdleForResume: jest.fn(async () => undefined),
      spawn: jest.fn(async () => {
        throw refusal;
      }),
    });

    await expect(resumer.resume(info, 'continue')).rejects.toBe(refusal);
  });

  it('raises a no-session LaneResumeError before release or spawn', async () => {
    const releaseIdleForResume = jest.fn(async () => undefined);
    const spawn = jest.fn();
    const resumer = new SystemCliLaneResumer({ spawn, releaseIdleForResume });

    await expect(
      resumer.resume({ ...info, cliSessionId: undefined }, 'continue'),
    ).rejects.toMatchObject({ code: 'no-session' });
    expect(releaseIdleForResume).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });
});
