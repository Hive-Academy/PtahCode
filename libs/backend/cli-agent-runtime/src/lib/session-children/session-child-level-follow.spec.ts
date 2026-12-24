import {
  narrowerChildLevel,
  resolveChildResume,
  UnattendedSessionPolicyRegistry,
  type SessionChildLimit,
  type UnattendedSessionPolicy,
} from '@ptah-extension/agent-sdk';
import type { PermissionLevel } from '@ptah-extension/shared';
import {
  CHILD_LEVEL_SET_TIMEOUT_MS,
  CHILD_LEVEL_STORE_TIMEOUT_MS,
} from './session-child-level-follow';
import { makeHarness, PARENT } from './session-spawner.service.spec';

const CHILD_SDK = '66666666-6666-4777-8888-999999999999';
const RESUMED_SDK = '77777777-6666-4777-8888-999999999999';
const GRANDCHILD = '88888888-6666-4777-8888-999999999999';

const flush = async (): Promise<void> => {
  for (let i = 0; i < 100; i++) await Promise.resolve();
};

/**
 * One fake chat runtime behind the routing adapter. `claude` keeps its live
 * level on the SDK lifecycle record. The native runtimes report it through
 * `getPermissionLevel` and give their notices with the session id. A Codex
 * session reports the level of its running turn, not the latest one.
 */
type RuntimeKind = 'claude' | 'codex' | 'provider-session';

function followHarness(kind: RuntimeKind, parentStart: PermissionLevel) {
  const records = new Map<string, unknown>();
  const metadataStore = {
    get: jest.fn(async (id: string) => records.get(id) ?? null),
    setChildLimit: jest.fn(async (id: string, childLimit: unknown) => {
      if (records.has(id)) return 'kept';
      records.set(id, { childLimit });
      return 'written';
    }),
    setChildUserLevel: jest.fn().mockResolvedValue('written'),
    // The rule of the real store: only a narrower level is written.
    narrowChildLevel: jest.fn(async (id: string, level: PermissionLevel) => {
      const row = records.get(id) as { childLimit: SessionChildLimit } | undefined;
      if (!row) return 'missing';
      const { childLimit } = row;
      const stored = childLimit.level === 'unlimited' ? 'yolo' : childLimit.level;
      if (narrowerChildLevel(stored, level) === stored) return 'kept';
      records.set(id, { childLimit: { ...childLimit, level } });
      steps.push(`store ${level}`);
      return 'written';
    }),
  };
  const steps: string[] = [];
  const h = makeHarness({ metadataStore });
  /** Live level by tab id for Claude, by session id for a native runtime. */
  const live = new Map<string, PermissionLevel>([[PARENT, parentStart]]);
  let childId = '';
  const keyOf = (id: string) => h.registry.get(id)?.childSessionId ?? id;
  const find = h.lifecycle.find.getMockImplementation();
  h.lifecycle.find.mockImplementation((id: string) => {
    if (kind !== 'claude') return undefined;
    const record = find?.(id);
    const level = live.get(keyOf(id));
    return record && level
      ? Object.assign(record, { permissionLevel: level })
      : record;
  });
  h.adapter.getPermissionLevel.mockImplementation((id: string) =>
    kind === 'claude' ? undefined : live.get(keyOf(id)),
  );
  if (kind !== 'claude') h.nativeIds.add(PARENT);

  const setLevel = jest.fn(
    async (id: string, level: PermissionLevel, source?: string) => {
      const tabId = keyOf(id);
      steps.push(
        `set ${level} with ${h.policies.get(tabId) ? 'a policy' : 'no policy'}`,
      );
      live.set(tabId, level);
      h.policies.notifyLevelChange(id, level, source as 'parent-follow');
    },
  );
  Object.assign(h.adapter, { setSessionPermissionLevel: setLevel });
  const startHost = h.host.startChildSession.getMockImplementation();
  h.host.startChildSession.mockImplementation(async (input) => {
    const outcome = await startHost?.(input);
    if (!outcome) throw new Error('no host');
    live.set(input.tabId, input.permissionLevel ?? 'ask');
    return outcome;
  });

  const bind = async (tabId: string, sessionId = CHILD_SDK) => {
    h.idResolved.notifyAll({ tabId, realSessionId: sessionId, timestamp: 1 });
    await flush();
  };
  return {
    ...h,
    live,
    steps,
    setLevel,
    records,
    metadataStore,
    bind,
    async startBound() {
      const child = await h.startChild();
      childId = child.childSessionId;
      await bind(childId);
      return childId;
    },
    /** A change in the parent tab: the live level, then the notice. */
    changeParent(
      level: PermissionLevel,
      source: 'user' | 'rollback' | 'live-only' = 'user',
      turnRuns = false,
    ) {
      if (!turnRuns) live.set(PARENT, level);
      h.policies.notifyLevelChange(PARENT, level, source);
    },
    setUserLevel(sessionId: string, userLevel: PermissionLevel) {
      const record = records.get(sessionId) as { childLimit: object };
      records.set(sessionId, { childLimit: { ...record.childLimit, userLevel } });
    },
  };
}

describe.each(['claude', 'codex', 'provider-session'] as const)(
  'a live %s child follows its parent',
  (kind) => {
    it('goes to yolo with its parent and loses its limit afterwards', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      expect(h.policies.get(id)?.limitedByChild).toBe(true);

      h.changeParent('yolo');
      await flush();

      expect(h.steps).toEqual(['set yolo with a policy']);
      expect(h.live.get(id)).toBe('yolo');
      expect(h.policies.get(id)).toBeUndefined();
      expect(h.setLevel.mock.calls[0]?.[2]).toBe('parent-follow');
      expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
      h.spawner.dispose();
    });

    it('gets its limit before the lower level', async () => {
      const h = followHarness(kind, 'yolo');
      const id = await h.startBound();
      expect(h.policies.get(id)).toBeUndefined();

      h.changeParent('plan');
      await flush();

      expect(h.steps).toEqual(['store plan', 'set plan with a policy']);
      expect(h.live.get(id)).toBe('plan');
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
      h.spawner.dispose();
    });

    it.each(['stored', 'announced only'])(
      'does not move with a level of the user (%s)',
      async (known) => {
        const h = followHarness(kind, 'ask');
        const id = await h.startBound();
        if (known === 'stored') h.setUserLevel(CHILD_SDK, 'ask');
        else h.policies.notifyLevelChange(CHILD_SDK, 'ask', 'user');

        h.changeParent('yolo');
        h.changeParent('plan');
        await flush();

        expect(h.setLevel).not.toHaveBeenCalled();
        expect(h.policies.get(id)?.limitedByChild).toBe(true);
        h.spawner.dispose();
      },
    );

    it('ends the child and tells the parent when a lower level fails', async () => {
      const h = followHarness(kind, 'yolo');
      const id = await h.startBound();
      h.setLevel.mockRejectedValueOnce(new Error('runtime offline'));

      h.changeParent('plan');
      await flush();

      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      expect(h.active.has(id)).toBe(false);
      const notice = h.adapter.sendMessageToSession.mock.calls.at(-1);
      expect(notice?.[0]).toBe(PARENT);
      expect(notice?.[1]).toContain('was stopped');
      expect(notice?.[1]).toContain('runtime offline');
      h.spawner.dispose();
    });

    it('keeps the old limit when a raise fails', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      h.setLevel.mockRejectedValueOnce(new Error('runtime offline'));

      h.changeParent('yolo');
      await flush();

      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      expect(h.live.get(id)).toBe('ask');
      expect(h.active.has(id)).toBe(true);
      h.spawner.dispose();
    });

    it('applies only the last of two quick changes', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();

      h.changeParent('yolo');
      h.changeParent('plan');
      await flush();

      expect(h.steps).toEqual(['store plan', 'set plan with a policy']);
      expect(h.live.get(id)).toBe('plan');
      h.spawner.dispose();
    });

    it('lets a newer raise decide when a running lower fails', async () => {
      const h = followHarness(kind, 'yolo');
      const id = await h.startBound();
      let fail: (error: Error) => void = () => undefined;
      h.setLevel.mockImplementationOnce(
        () => new Promise<void>((_resolve, reject) => (fail = reject)),
      );
      h.changeParent('plan');
      await flush();
      h.changeParent('yolo');
      await flush();
      expect(h.setLevel).toHaveBeenCalledTimes(1);

      fail(new Error('runtime offline'));
      await flush();

      expect(h.active.has(id)).toBe(true);
      expect(h.live.get(id)).toBe('yolo');
      expect(h.policies.get(id)).toBeUndefined();
      h.spawner.dispose();
    });

    it.each([
      ['yolo', 'plan'],
      ['ask', 'yolo'],
    ] as const)(
      'ends at the new level when the parent goes from %s to %s during a start',
      async (before, after) => {
        const h = followHarness(kind, before);
        const start = h.host.startChildSession.getMockImplementation();
        h.host.startChildSession.mockImplementationOnce(async (input) => {
          h.changeParent(after);
          await flush();
          expect(h.setLevel).not.toHaveBeenCalled();
          if (!start) throw new Error('no host');
          return start(input);
        });

        const id = await h.startBound();

        expect(h.live.get(id)).toBe(after);
        expect(h.policies.get(id)?.limitedByChild).toBe(
          after === 'yolo' ? undefined : true,
        );
        h.spawner.dispose();
      },
    );

    it('ends at the new level when the parent changes during a resume', async () => {
      const h = followHarness(kind, 'yolo');
      const id = await h.startBound();
      h.active.delete(id);
      h.changeParent('plan');
      await flush();
      expect(h.setLevel).not.toHaveBeenCalled();

      // The runtime read the level of the parent before the change.
      h.active.add(id);
      await h.bind(id, RESUMED_SDK);

      expect(h.live.get(id)).toBe('plan');
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('moves a grandchild after its parent followed', async () => {
      const h = followHarness(kind, 'yolo');
      const id = await h.startBound();
      const child = h.registry.get(id);
      if (!child) throw new Error('no child');
      // Depth is limited to one at the start, so the second level is built here.
      const second = await h.startChild({ branch: 'feat/child-2' });
      h.registry.reparent(second.childSessionId, id, CHILD_SDK);
      await h.bind(second.childSessionId, GRANDCHILD);
      h.setLevel.mockClear();

      h.changeParent('plan');
      await flush();

      expect(h.setLevel).toHaveBeenCalledTimes(2);
      expect(h.live.get(second.childSessionId)).toBe('plan');
      expect(h.policies.get(second.childSessionId)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('stops when the parent records of two children form a cycle', async () => {
      const h = followHarness(kind, 'yolo');
      const first = await h.startBound();
      const second = (await h.startChild({ branch: 'feat/child-2' }))
        .childSessionId;
      await h.bind(second, GRANDCHILD);
      h.registry.reparent(second, first, CHILD_SDK);
      h.registry.reparent(first, second, GRANDCHILD);
      await flush();
      expect(h.registry.get(first)?.parentSessionId).toBe(second);
      expect(h.registry.get(second)?.parentSessionId).toBe(first);
      // An endless loop here never yields to the Jest timeout, so the fake
      // runtime goes silent after ten calls and the count below fails instead.
      const setLevel = h.setLevel.getMockImplementation();
      h.setLevel.mockClear();
      h.setLevel.mockImplementation(async (...args) => {
        if (h.setLevel.mock.calls.length <= 10) await setLevel?.(...args);
      });

      // Not a `user` change: that one would pin the first child to its level.
      h.live.set(first, 'plan');
      h.policies.notifyLevelChange(first, 'plan', 'live-only');
      for (let i = 0; i < 10; i++) await flush();

      // Only the second child moves; the first one is at the level already.
      expect(h.setLevel).toHaveBeenCalledTimes(1);
      for (const id of [first, second]) {
        expect(h.live.get(id)).toBe('plan');
        expect(h.policies.get(id)?.limitedByChild).toBe(true);
      }
      h.spawner.dispose();
    });
  },
);

describe('a child follows its parent: edge cases', () => {
  it('uses the announced level while a Codex parent turn keeps the old one', async () => {
    const h = followHarness('codex', 'yolo');
    const id = await h.startBound();
    h.changeParent('plan', 'user', true);
    await flush();
    expect(h.live.get(id)).toBe('plan');
    expect(h.live.get(PARENT)).toBe('yolo');

    // A resume inside the same parent turn must not go back to yolo.
    await h.bind(id, RESUMED_SDK);
    expect(h.live.get(id)).toBe('plan');
    expect(h.policies.parentLevelOf(PARENT)).toBe('plan');

    // The parent opens again: its own level is current.
    await h.bind(PARENT, PARENT);
    expect(h.policies.parentLevelOf(PARENT)).toBe('yolo');
    h.spawner.dispose();
  });

  it.each(['rollback', 'live-only'] as const)(
    'follows a %s of its parent',
    async (source) => {
      const h = followHarness('claude', 'yolo');
      const id = await h.startBound();
      h.changeParent('ask', source);
      await flush();
      expect(h.live.get(id)).toBe('ask');
      h.spawner.dispose();
    },
  );

  it('follows again after a change by the user was rolled back', async () => {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.live.set(id, 'yolo');
    h.policies.notifyLevelChange(id, 'yolo', 'user');
    h.changeParent('plan');
    await flush();
    expect(h.setLevel).not.toHaveBeenCalled();

    h.policies.notifyLevelChange(id, 'yolo', 'rollback');
    await flush();
    expect(h.live.get(id)).toBe('plan');
    h.spawner.dispose();
  });

  it.each([
    ['damaged', async () => ({ childLimit: { version: 99 } })],
    [
      'unreadable',
      async () => {
        throw new Error('store offline');
      },
    ],
  ])('never widens a child with a %s record, but lowers it', async (_n, get) => {
    const h = followHarness('claude', 'ask');
    const id = await h.startBound();
    h.metadataStore.get.mockImplementation(get as never);
    h.changeParent('yolo');
    await flush();
    expect(h.setLevel).not.toHaveBeenCalled();
    h.changeParent('plan');
    await flush();
    expect(h.live.get(id)).toBe('plan');
    h.spawner.dispose();
  });

  it('ends a child whose runtime does not answer a lower level', async () => {
    const h = followHarness('codex', 'yolo');
    const id = await h.startBound();
    h.setLevel.mockImplementationOnce(() => new Promise<void>(() => undefined));
    h.changeParent('plan');
    await flush();
    expect(h.active.has(id)).toBe(true);
    jest.advanceTimersByTime(CHILD_LEVEL_SET_TIMEOUT_MS);
    await flush();
    expect(h.active.has(id)).toBe(false);
    h.spawner.dispose();
  });

  it('leaves the child of another parent alone and stops at dispose', async () => {
    const h = followHarness('claude', 'ask');
    await h.startBound();
    h.policies.notifyLevelChange(GRANDCHILD, 'yolo', 'user');
    await flush();
    h.spawner.dispose();
    h.changeParent('yolo');
    await flush();
    expect(h.setLevel).not.toHaveBeenCalled();
  });
});

/** The level and policy of a resume after a restart: no parent is live. */
function resumeAfterRestart(h: ReturnType<typeof followHarness>, id = CHILD_SDK) {
  return resolveChildResume({
    stored: h.records.get(id) as { childLimit?: unknown } | undefined,
    registry: new UnattendedSessionPolicyRegistry(),
    routingId: 'tab-after-restart',
  });
}

describe('a lowered child is stored at the lower level', () => {
  it('resumes at the lower level with a limit when no parent can be read', async () => {
    const h = followHarness('claude', 'yolo');
    await h.startBound();
    expect(resumeAfterRestart(h)?.level).toBe('yolo');

    h.changeParent('ask');
    await flush();

    expect(h.steps).toEqual(['store ask', 'set ask with a policy']);
    expect(resumeAfterRestart(h)).toMatchObject({
      level: 'ask',
      policy: { limitedByChild: true },
    });
    expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
    h.spawner.dispose();
  });

  it('keeps the stored level on a raise', async () => {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.changeParent('plan');
    await flush();
    h.metadataStore.narrowChildLevel.mockClear();

    for (const level of ['ask', 'yolo'] as const) {
      h.changeParent(level);
      await flush();
      expect(h.live.get(id)).toBe(level);
    }

    expect(h.metadataStore.narrowChildLevel).not.toHaveBeenCalled();
    expect(resumeAfterRestart(h)?.level).toBe('plan');
    expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
    h.spawner.dispose();
  });

  it('stores the lower level of a child that ends because it cannot be lowered', async () => {
    const h = followHarness('codex', 'yolo');
    const id = await h.startBound();
    h.setLevel.mockRejectedValueOnce(new Error('runtime offline'));
    h.changeParent('ask');
    await flush();
    expect(h.active.has(id)).toBe(false);
    expect(resumeAfterRestart(h)?.level).toBe('ask');
    h.spawner.dispose();
  });

  it('still lowers the child when the store fails', async () => {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.metadataStore.narrowChildLevel.mockRejectedValueOnce(new Error('disk full'));
    h.changeParent('ask');
    await flush();
    expect(h.metadataStore.narrowChildLevel).toHaveBeenCalledTimes(1);
    expect(h.live.get(id)).toBe('ask');
    expect(h.policies.get(id)?.limitedByChild).toBe(true);
    h.spawner.dispose();
  });

  it('still lowers the child when the store does not answer', async () => {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.metadataStore.narrowChildLevel.mockImplementationOnce(
      () => new Promise<never>(() => undefined),
    );
    h.changeParent('ask');
    await flush();
    jest.advanceTimersByTime(CHILD_LEVEL_STORE_TIMEOUT_MS);
    await flush();
    expect(h.live.get(id)).toBe('ask');
    h.spawner.dispose();
  });

  it('stores the level when the record appears while the child is lowered', async () => {
    const h = followHarness('claude', 'yolo');
    const child = await h.startChild();
    const id = child.childSessionId;
    let done: () => void = () => undefined;
    h.setLevel.mockImplementationOnce(
      () => new Promise<void>((resolve) => (done = resolve)),
    );
    h.changeParent('ask');
    await flush();
    await h.bind(id);
    h.live.set(id, 'ask');
    done();
    await flush();
    expect(resumeAfterRestart(h)?.level).toBe('ask');
    h.spawner.dispose();
  });

  it('leaves the child to a user level set while the level is stored', async () => {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.metadataStore.narrowChildLevel.mockImplementationOnce(async () => {
      h.policies.notifyLevelChange(id, 'yolo', 'user');
      return 'written';
    });
    h.changeParent('plan');
    await flush();
    expect(h.setLevel).not.toHaveBeenCalled();
    expect(h.policies.get(id)).toBeUndefined();
    h.spawner.dispose();
  });
});

describe('a raise to yolo releases a policy that the runtime registered', () => {
  const adapterPolicy: UnattendedSessionPolicy = {
    bashAllowlist: [],
    writableRoot: '/work/tree',
    denyWindowMs: 0,
    ownerLabel: 'restored limit',
    childLabel: 'child',
    limitedByChild: true,
  };

  /** A live child at `ask` whose policy the runtime registered at its resume. */
  async function resumedAtAsk() {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.policies.register(id, adapterPolicy);
    h.changeParent('ask');
    await flush();
    expect(h.policies.get(id)?.ownerLabel).toBe('restored limit');
    return { h, id };
  }

  it('releases it after the level changed', async () => {
    const { h, id } = await resumedAtAsk();
    h.steps.length = 0;
    h.changeParent('yolo');
    await flush();
    expect(h.steps).toEqual(['set yolo with a policy']);
    expect(h.policies.get(id)).toBeUndefined();
    h.spawner.dispose();
  });

  it('keeps it when the raise fails', async () => {
    const { h, id } = await resumedAtAsk();
    h.setLevel.mockRejectedValueOnce(new Error('runtime offline'));
    h.changeParent('yolo');
    await flush();
    expect(h.policies.get(id)?.ownerLabel).toBe('restored limit');
    h.spawner.dispose();
  });

  it('does not release a policy that a newer start registered', async () => {
    const { h, id } = await resumedAtAsk();
    h.setLevel.mockImplementationOnce(async () => {
      h.live.set(id, 'yolo');
      h.policies.register(id, { ...adapterPolicy, ownerLabel: 'newer start' });
    });
    h.changeParent('yolo');
    await flush();
    expect(h.policies.get(id)?.ownerLabel).toBe('newer start');
    h.spawner.dispose();
  });

  it('releases a policy that a child at yolo still has when it is compared', async () => {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.policies.register(id, adapterPolicy);
    await h.bind(id, RESUMED_SDK);
    expect(h.setLevel).not.toHaveBeenCalled();
    expect(h.policies.get(id)).toBeUndefined();
    h.spawner.dispose();
  });
});
