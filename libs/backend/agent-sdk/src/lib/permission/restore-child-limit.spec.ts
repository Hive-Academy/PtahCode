import 'reflect-metadata';
import { UnattendedSessionPolicyRegistry } from './unattended-session-policy.registry';
import { restoreChildLimit, type ChildLimitMetadataReader } from './restore-child-limit';

const limit = (level: string) => ({
  version: 1,
  level,
  writableRoot: '/work/tree',
  parentRoutingId: 'tab-parent',
  childLabel: 'child one',
  bashAllowlist: ['git status'],
  denyWindowMs: 0,
});

const storeOf = (row: unknown): ChildLimitMetadataReader => ({
  get: jest.fn(async () => row as never),
});

describe('restoreChildLimit (app restart)', () => {
  it.each(['ask', 'auto-edit', 'plan'])(
    'registers the stored %s limit of a resumed child under its tab id',
    async (level) => {
      const registry = new UnattendedSessionPolicyRegistry();
      expect(registry.get('tab-c')).toBeUndefined(); // the registry is empty after a restart

      const restored = await restoreChildLimit({
        store: storeOf({ childLimit: limit(level), workingDirectory: '/work/tree' }),
        registry,
        sessionId: 'sess-c',
        routingId: 'tab-c',
      });

      expect(registry.get('tab-c')).toEqual(
        expect.objectContaining({
          limitedByChild: true,
          writableRoot: '/work/tree',
          parentRoutingId: 'tab-parent',
          bashAllowlist: ['git status'],
        }),
      );
      expect(restored?.level).toBe(level);
      restored?.release?.();
      expect(registry.get('tab-c')).toBeUndefined();
    },
  );

  it('registers nothing for an older session or a missing row', async () => {
    const registry = new UnattendedSessionPolicyRegistry();
    for (const row of [{}, null, undefined]) {
      expect(
        await restoreChildLimit({ store: storeOf(row), registry, sessionId: 's', routingId: 'tab-c' }),
      ).toBeUndefined();
    }
    expect(registry.get('tab-c')).toBeUndefined();
  });

  it('gives a damaged record the most restricted policy, rooted in its own directory', async () => {
    const registry = new UnattendedSessionPolicyRegistry();
    const restored = await restoreChildLimit({
      store: storeOf({ childLimit: { version: 99 }, workingDirectory: '/work/tree' }),
      registry,
      sessionId: 's',
      routingId: 'tab-c',
    });
    expect(restored?.level).toBe('ask');
    expect(registry.get('tab-c')).toEqual(
      expect.objectContaining({ limitedByChild: true, bashAllowlist: [], writableRoot: '/work/tree' }),
    );
  });

  it('keeps a policy that the spawner registered in this run', async () => {
    const registry = new UnattendedSessionPolicyRegistry();
    registry.register('tab-c', {
      bashAllowlist: [],
      writableRoot: '/other',
      denyWindowMs: 0,
      ownerLabel: 'o',
      childLabel: 'live',
      limitedByChild: true,
    });
    const restored = await restoreChildLimit({
      store: storeOf({ childLimit: limit('plan') }),
      registry,
      sessionId: 's',
      routingId: 'tab-c',
    });
    // The spawner keeps the policy, but the stored level still applies.
    expect(restored?.release).toBeUndefined();
    expect(restored?.level).toBe('plan');
    expect(registry.get('tab-c')?.childLabel).toBe('live');
  });

  it('fails closed when the store cannot be read', async () => {
    await expect(
      restoreChildLimit({
        store: { get: jest.fn(async () => { throw new Error('read'); }) },
        registry: new UnattendedSessionPolicyRegistry(),
        sessionId: 's',
        routingId: 'tab-c',
      }),
    ).rejects.toThrow('read');
  });

  it('fails closed for a limited child when the host has no registry', async () => {
    await expect(
      restoreChildLimit({
        store: storeOf({ childLimit: limit('ask') }),
        registry: undefined,
        sessionId: 's',
        routingId: 'tab-c',
      }),
    ).rejects.toThrow(/registry/);
  });

  it('needs no registry for a session that has no limit', async () => {
    expect(
      await restoreChildLimit({ store: storeOf({}), registry: undefined, sessionId: 's', routingId: 'tab-c' }),
    ).toBeUndefined();
  });

  describe('level rule', () => {
    const yoloRow = { childLimit: limit('unlimited'), workingDirectory: '/work/tree' };

    it('resumes a yolo child at yolo with no policy', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      const restored = await restoreChildLimit({
        store: storeOf(yoloRow),
        registry,
        sessionId: 's',
        routingId: 'tab-c',
      });
      expect(restored).toEqual({ release: undefined, level: 'yolo' });
      expect(registry.get('tab-c')).toBeUndefined();
    });

    it('follows a yolo parent: a limited child resumes at yolo with no policy', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.setParentLevelResolver((id) => (id === 'tab-parent' ? 'yolo' : undefined));
      const restored = await restoreChildLimit({
        store: storeOf({ childLimit: limit('plan'), workingDirectory: '/work/tree' }),
        registry,
        sessionId: 's',
        routingId: 'tab-c',
      });
      expect(restored).toEqual({ release: undefined, level: 'yolo' });
      expect(registry.get('tab-c')).toBeUndefined();
    });

    it('limits a yolo child at the level of a parent that is limited now', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.setParentLevelResolver(() => 'plan');
      const restored = await restoreChildLimit({
        store: storeOf(yoloRow),
        registry,
        sessionId: 's',
        routingId: 'tab-c',
      });
      expect(restored?.level).toBe('plan');
      expect(registry.get('tab-c')).toEqual(
        expect.objectContaining({ limitedByChild: true, writableRoot: '/work/tree' }),
      );
      restored?.release?.();
      expect(registry.get('tab-c')).toBeUndefined();
    });

    it('uses the stored level when the parent is not available', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.setParentLevelResolver(() => undefined);
      const restored = await restoreChildLimit({
        store: storeOf({ childLimit: limit('auto-edit') }),
        registry,
        sessionId: 's',
        routingId: 'tab-c',
      });
      expect(restored?.level).toBe('auto-edit');
    });

    it('keeps the level that the user set over the parent level', async () => {
      const registry = new UnattendedSessionPolicyRegistry();
      registry.setParentLevelResolver(() => 'yolo');
      const restored = await restoreChildLimit({
        store: storeOf({ childLimit: { ...limit('unlimited'), userLevel: 'plan' }, workingDirectory: '/work/tree' }),
        registry,
        sessionId: 's',
        routingId: 'tab-c',
      });
      expect(restored?.level).toBe('plan');
      expect(registry.get('tab-c')?.limitedByChild).toBe(true);
    });

    it('needs no registry for a yolo child', async () => {
      const restored = await restoreChildLimit({
        store: storeOf(yoloRow),
        registry: undefined,
        sessionId: 's',
        routingId: 'tab-c',
      });
      expect(restored).toEqual({ release: undefined, level: 'yolo' });
    });
  });
});
