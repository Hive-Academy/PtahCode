import {
  AgentId,
  type AgentProcessInfo,
  type CliSessionReference,
} from '@ptah-extension/shared';
import { restoreLaneIdentity, restoreLaneLifecycle } from '../lane-restore';
import { AgentLaneResumeService } from './agent-lane-resume.service';

const AGENT_ID = AgentId.from('aaaaaaaa-bbbb-4ccc-8ddd-000000000401');
const RESTORED_AT = '2026-11-07T00:02:00.000Z';

function savedRef(overrides: Partial<CliSessionReference> = {}): CliSessionReference {
  return {
    cliSessionId: 'cli-session',
    cli: 'claude',
    agentId: AGENT_ID,
    task: 'work',
    startedAt: '2026-11-07T00:00:00.000Z',
    status: 'completed',
    completedAt: '2026-11-07T00:01:00.000Z',
    limitedByChild: true,
    effectivePolicy: { permission: 'ask' },
    ...overrides,
  };
}

/** Rebuild the in-memory record the way the manager restores a saved reference. */
function restore(ref: CliSessionReference): AgentProcessInfo {
  return {
    ...restoreLaneLifecycle(ref, RESTORED_AT),
    ...restoreLaneIdentity(ref, 'parent-session'),
    agentId: ref.agentId,
    cli: ref.cli,
    task: ref.task,
    workingDirectory: '/workspace/root/child',
    startedAt: ref.startedAt,
    ...(ref.effectivePolicy ? { effectivePolicy: ref.effectivePolicy } : {}),
    ...(ref.cliSessionId ? { cliSessionId: ref.cliSessionId } : {}),
  } as AgentProcessInfo;
}

/** A fresh manager stub: it knows only what the restore gave it. */
function freshService(restored: AgentProcessInfo) {
  const spawn = jest.fn().mockResolvedValue({ agentId: AGENT_ID });
  const manager = {
    spawn,
    releaseIdleForResume: jest.fn(),
    prepareSdkHandleSpawn: jest.fn(),
    findAgentInfo: (id: string) => (id === String(restored.agentId) ? restored : undefined),
    resumeRecord: (sessionId: string) =>
      sessionId === restored.cliSessionId
        ? {
            cli: restored.cli,
            routeFacts: null,
            ...(restored.limitedByChild ? { limitedByChild: true as const } : {}),
          }
        : null,
  };
  const service = new AgentLaneResumeService(manager, {
    resume: jest.fn(),
    resumePtahCli: jest.fn(),
  });
  return { service, spawn };
}

describe('restart round trip of a limited lane', () => {
  it.each(['ask', 'auto-edit', 'plan'] as const)(
    'cold resume keeps the limit and the stored level %s',
    async (permission) => {
      const restored = restore(savedRef({ effectivePolicy: { permission } }));
      expect(restored.limitedByChild).toBe(true);
      const { service, spawn } = freshService(restored);
      await service.resume(restored, 'next');
      expect(spawn).toHaveBeenCalledTimes(1);
      expect(spawn.mock.calls[0][0]).toMatchObject({
        limitedByChild: true,
        permission,
        resumePolicy: { permission },
        resumedFromAgentId: AGENT_ID,
      });
    },
  );

  it.each([undefined, { permission: 'yolo' as const }])(
    'cold resume never resumes a limited lane at yolo (stored %p)',
    async (effectivePolicy) => {
      const restored = restore(savedRef({ effectivePolicy }));
      const { service, spawn } = freshService(restored);
      await service.resume(restored, 'next');
      expect(spawn.mock.calls[0][0]).toMatchObject({
        limitedByChild: true,
        permission: 'plan',
      });
    },
  );

  it('request resume with resumedFromAgentId keeps the limit and the stored level', async () => {
    const restored = restore(savedRef());
    const { service, spawn } = freshService(restored);
    await service.resumeRequest({
      cli: 'claude',
      task: 'next',
      resumeSessionId: 'cli-session',
      resumedFromAgentId: AGENT_ID,
    });
    expect(spawn.mock.calls[0][0]).toMatchObject({
      limitedByChild: true,
      permission: 'ask',
    });
  });

  it('request resume without resumedFromAgentId stays limited and at or below the stored level', async () => {
    const restored = restore(savedRef());
    const { service, spawn } = freshService(restored);
    await service.resumeRequest({
      cli: 'claude',
      task: 'next',
      resumeSessionId: 'cli-session',
    });
    const request = spawn.mock.calls[0][0];
    expect(request.limitedByChild).toBe(true);
    expect(['plan', 'ask']).toContain(request.permission);
    expect(request.permission).not.toBe('yolo');
  });

  it('a caller cannot raise a limited lane to yolo on request resume', async () => {
    const restored = restore(savedRef());
    const { service, spawn } = freshService(restored);
    await service.resumeRequest({
      cli: 'claude',
      task: 'next',
      resumeSessionId: 'cli-session',
      resumedFromAgentId: AGENT_ID,
      permission: 'yolo',
      resumePolicy: { permission: 'yolo' },
    });
    expect(spawn.mock.calls[0][0]).toMatchObject({
      limitedByChild: true,
      permission: 'ask',
    });
  });

  it.each([
    ['plan', 'auto-edit', 'plan'],
    ['ask', 'auto-edit', 'ask'],
    ['auto-edit', 'plan', 'plan'],
    ['ask', 'ask', 'ask'],
  ] as const)(
    'stored %s with a caller level %s resumes at %s',
    async (stored, asked, expected) => {
      const restored = restore(savedRef({ effectivePolicy: { permission: stored } }));
      const { service, spawn } = freshService(restored);
      await service.resumeRequest({
        cli: 'claude',
        task: 'next',
        resumeSessionId: 'cli-session',
        resumedFromAgentId: AGENT_ID,
        resumePolicy: { permission: asked },
      });
      expect(spawn.mock.calls[0][0]).toMatchObject({
        limitedByChild: true,
        permission: expected,
        resumePolicy: { permission: expected },
      });
    },
  );

  it('a caller level never raises a limited lane without a stored level', async () => {
    const restored = restore(savedRef());
    const { service, spawn } = freshService(restored);
    await service.resumeRequest({
      cli: 'claude',
      task: 'next',
      resumeSessionId: 'cli-session',
      resumePolicy: { permission: 'auto-edit' },
    });
    expect(spawn.mock.calls[0][0]).toMatchObject({
      limitedByChild: true,
      permission: 'plan',
    });
  });

  it('an unmarked saved lane stays unlimited', async () => {
    const restored = restore(
      savedRef({ limitedByChild: undefined, effectivePolicy: { permission: 'yolo' } }),
    );
    const { service, spawn } = freshService(restored);
    await service.resume(restored, 'next');
    expect(spawn.mock.calls[0][0].limitedByChild).toBeUndefined();
    expect(spawn.mock.calls[0][0].permission).toBe('yolo');
  });
});
