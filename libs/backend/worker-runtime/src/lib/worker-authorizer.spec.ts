import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IdSchema } from '@ptah-extension/worker-protocol';
import { workerPaths } from './paths';
import { WorkRegistry } from './work-registry';
import { ProfileAccess, WorkerAuthorizer } from './worker-authorizer';
import { WorkerSessionIndex } from './worker-session-index';

const id = (value: string) => IdSchema.parse(value);

it('uses identical refusal for excluded and missing sessions', async () => {
  const index = new WorkerSessionIndex(async (workspaceId) =>
    workspaceId === 'inside' ? ['inside-session'] : ['outside-session'],
  );
  const authorizer = new WorkerAuthorizer('machine', index);
  const grant = { machineId: 'machine', workspaceIds: ['inside'] };
  expect(
    await authorizer.check(grant, [
      { kind: 'session', sessionId: 'inside-session' },
    ]),
  ).toBeUndefined();
  const outside = await authorizer.check(grant, [
    { kind: 'session', sessionId: 'outside-session' },
  ]);
  const missing = await authorizer.check(grant, [
    { kind: 'session', sessionId: 'missing-session' },
  ]);
  expect(outside).toEqual(missing);
  expect(outside?.code).toBe('NOT_FOUND_OR_FORBIDDEN');
});

describe('ProfileAccess', () => {
  it('fails closed when hasWorkspace is omitted or returns false, while allowing local admin', async () => {
    const home = await mkdtemp(join(tmpdir(), 'authz-'));
    const registry = await WorkRegistry.open(workerPaths(home), {
      journal: { workerId: 'm' },
    });
    try {
      const workspaceId = id('ws-1');
      const sessionId = id('sess-1');
      const index = new WorkerSessionIndex(async (w) =>
        w === workspaceId ? [sessionId] : [],
      );
      const grant = { machineId: 'm', workspaceIds: [workspaceId] };

      const reserved = await registry.reserveWork({
        command: { controllerId: id('c'), operationId: id('op-1') },
        scope: { workspaceId },
        sessionId,
        fingerprint: 'fp',
      });
      if (reserved.status !== 'reserved')
        throw new Error('Expected reservation');
      const ref = {
        workspaceId,
        workId: reserved.work.workId,
        generation: reserved.work.generation,
      };

      const failClosed = new ProfileAccess(
        index,
        registry,
        grant,
        'actor',
        () => true,
      );
      expect(failClosed.allows(workspaceId)).toBe(false);
      expect(await failClosed.session({ workspaceId, sessionId })).toBe(false);
      expect(await failClosed.permits('work.get', ref)).toBe(false);
      expect(await failClosed.work(ref)).toBeUndefined();
      expect(
        await failClosed.receipt(
          {
            state: 'refused',
            operationId: id('op-1'),
            error: { code: 'STALE', reason: 'STALE' },
          },
          workspaceId,
        ),
      ).toBeUndefined();

      const live = new Set<string>([workspaceId]);
      const access = new ProfileAccess(
        index,
        registry,
        grant,
        'actor',
        () => true,
        undefined,
        (w) => live.has(w),
      );
      expect(access.allows(workspaceId)).toBe(true);
      expect(access.hasLiveWorkspace()).toBe(true);
      expect(
        await access.permits('capacity.set', {
          controllerId: id('c'),
          operationId: id('op-cap'),
          limit: 2,
        }),
      ).toBe(true);
      expect(await access.session({ workspaceId, sessionId })).toBe(true);
      expect(await access.permits('work.get', ref)).toBe(true);
      expect(await access.work(ref)).toBeDefined();

      live.delete(workspaceId);
      expect(access.allows(workspaceId)).toBe(false);
      expect(access.hasLiveWorkspace()).toBe(false);
      expect(
        await access.permits('capacity.set', {
          controllerId: id('c'),
          operationId: id('op-cap-2'),
          limit: 2,
        }),
      ).toBe(false);
      expect(await access.session({ workspaceId, sessionId })).toBe(false);
      expect(await access.permits('work.get', ref)).toBe(false);
      expect(await access.work(ref)).toBeUndefined();
      expect(
        await access.receipt(
          {
            state: 'refused',
            operationId: id('op-1'),
            error: { code: 'STALE', reason: 'STALE' },
          },
          workspaceId,
        ),
      ).toBeUndefined();

      const admin = new ProfileAccess(
        index,
        registry,
        null,
        null,
        () => true,
        undefined,
        (w) => live.has(w),
      );
      expect(admin.allows(workspaceId)).toBe(true);
      expect(admin.hasLiveWorkspace()).toBe(true);
      expect(
        await admin.permits('admin.work.stop', {
          ...ref,
          controllerId: id('c'),
          operationId: id('op-2'),
        }),
      ).toBe(true);
    } finally {
      await registry.close();
      await rm(home, { recursive: true, force: true });
    }
  });
});
