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

  it('stores the lower level again after a failed write', async () => {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.metadataStore.narrowChildLevel.mockRejectedValueOnce(new Error('disk full'));
    h.changeParent('ask');
    await flush();
    expect(h.metadataStore.narrowChildLevel).toHaveBeenCalledTimes(2);
    expect(h.live.get(id)).toBe('ask');
    expect(resumeAfterRestart(h)?.level).toBe('ask');
    h.spawner.dispose();
  });

  it('still lowers the child when the store keeps failing, after one retry', async () => {
    const h = followHarness('claude', 'yolo');
    const id = await h.startBound();
    h.metadataStore.narrowChildLevel.mockRejectedValue(new Error('disk full'));
    h.changeParent('ask');
    await flush();
    await flush();
    expect(h.metadataStore.narrowChildLevel).toHaveBeenCalledTimes(2);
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

  it('keeps the limit when a newer lower waits behind the raise', async () => {
    const h = followHarness('claude', 'ask');
    const id = await h.startBound();
    let raised: () => void = () => undefined;
    h.setLevel.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (raised = resolve));
      h.live.set(id, 'yolo');
    });
    h.changeParent('yolo');
    await flush();
    // The lower step stops at its store write, before it calls `limit()`.
    let stored: () => void = () => undefined;
    h.metadataStore.narrowChildLevel.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => (stored = resolve));
      return 'kept';
    });
    h.changeParent('ask');
    raised();
    await flush();

    expect(h.metadataStore.narrowChildLevel).toHaveBeenCalledTimes(1);
    expect(h.live.get(id)).toBe('yolo');
    expect(h.policies.get(id)?.limitedByChild).toBe(true);

    stored();
    await flush();
    expect(h.live.get(id)).toBe('ask');
    expect(h.policies.get(id)?.limitedByChild).toBe(true);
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

describe.each(['claude', 'codex', 'provider-session'] as const)(
  'the user level of a %s child wins over a follow that runs',
  (kind) => {
    type Harness = ReturnType<typeof followHarness>;

    /** The runtime applied a change in the tab of the child and stored it. */
    function userSets(h: Harness, id: string, level: PermissionLevel) {
      h.live.set(id, level);
      h.policies.notifyLevelChange(id, level, 'user');
      h.setUserLevel(CHILD_SDK, level);
    }

    /** Holds the next follow call; it applies its level when it is released. */
    function holdNextCall(h: Harness) {
      let land: () => void = () => undefined;
      let fail: (error: Error) => void = () => undefined;
      const apply = h.setLevel.getMockImplementation();
      h.setLevel.mockImplementationOnce(async (...args) => {
        await new Promise<void>((resolve, reject) => {
          land = resolve;
          fail = reject;
        });
        await apply?.(...args);
      });
      return { land: () => land(), fail: (error: Error) => fail(error) };
    }

    it.each(['plan', 'ask'] as const)(
      'ends at %s with its limit when the user lowers during a raise',
      async (userLevel) => {
        const h = followHarness(kind, 'ask');
        const id = await h.startBound();
        const call = holdNextCall(h);
        h.changeParent('yolo');
        await flush();
        expect(h.setLevel).toHaveBeenCalledTimes(1);

        userSets(h, id, userLevel);
        await flush();
        call.land();
        await flush();

        expect(h.live.get(id)).toBe(userLevel);
        expect(h.policies.get(id)?.limitedByChild).toBe(true);
        expect(h.active.has(id)).toBe(true);
        expect(h.setLevel.mock.calls.map((args) => args[2])).toEqual([
          'parent-follow',
          'parent-follow',
        ]);
        expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
        h.spawner.dispose();
      },
    );

    it('finds a user level that is only in the store when the raise ends', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      const call = holdNextCall(h);
      h.changeParent('yolo');
      await flush();
      h.setUserLevel(CHILD_SDK, 'plan');
      call.land();
      await flush();
      expect(h.live.get(id)).toBe('plan');
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('does not raise when the user lowers before the check', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      h.metadataStore.get.mockImplementationOnce(async (key: string) => {
        const before = h.records.get(key) ?? null;
        userSets(h, id, 'plan');
        return before;
      });
      h.changeParent('yolo');
      await flush();
      expect(h.setLevel).not.toHaveBeenCalled();
      expect(h.live.get(id)).toBe('plan');
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('gets its limit back when the user level is announced after the raise', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      h.changeParent('yolo');
      await flush();
      expect(h.policies.get(id)).toBeUndefined();

      userSets(h, id, 'auto-edit');
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      await flush();
      expect(h.live.get(id)).toBe('auto-edit');
      expect(h.steps.at(-1)).toBe('set auto-edit with a policy');

      userSets(h, id, 'yolo');
      await flush();
      expect(h.live.get(id)).toBe('yolo');
      expect(h.policies.get(id)).toBeUndefined();
      h.spawner.dispose();
    });

    it('ends at yolo when the user raises during a lower', async () => {
      const h = followHarness(kind, 'yolo');
      const id = await h.startBound();
      const call = holdNextCall(h);
      h.changeParent('plan');
      await flush();
      expect(h.policies.get(id)?.limitedByChild).toBe(true);

      userSets(h, id, 'yolo');
      await flush();
      call.land();
      await flush();

      expect(h.live.get(id)).toBe('yolo');
      expect(h.policies.get(id)).toBeUndefined();
      expect(h.metadataStore.setChildUserLevel).not.toHaveBeenCalled();
      h.spawner.dispose();
    });

    it('ends at the last level when the user changes again during the restore', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      const raise = holdNextCall(h);
      h.changeParent('yolo');
      await flush();
      userSets(h, id, 'auto-edit');
      const restore = holdNextCall(h);
      raise.land();
      await flush();
      userSets(h, id, 'plan');
      restore.land();
      await flush();
      expect(h.live.get(id)).toBe('plan');
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('ends the child when the lower user level cannot be restored', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      const call = holdNextCall(h);
      h.changeParent('yolo');
      await flush();
      userSets(h, id, 'plan');
      h.setLevel.mockRejectedValueOnce(new Error('runtime offline'));
      call.land();
      await flush();
      expect(h.active.has(id)).toBe(false);
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('ends the child when a lower fails and the user level cannot be set either', async () => {
      const h = followHarness(kind, 'yolo');
      const id = await h.startBound();
      const call = holdNextCall(h);
      h.changeParent('plan');
      await flush();
      // The runtime is down: the notice arrives, but the live level stays yolo.
      h.policies.notifyLevelChange(id, 'auto-edit', 'user');
      h.setUserLevel(CHILD_SDK, 'auto-edit');
      h.setLevel.mockRejectedValueOnce(new Error('runtime offline'));
      call.fail(new Error('runtime offline'));
      await flush();
      expect(h.setLevel).toHaveBeenCalledTimes(2);
      expect(h.live.get(id)).toBe('yolo');
      expect(h.active.has(id)).toBe(false);
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('ends the child when its level cannot be set again with the limit', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      h.changeParent('yolo');
      await flush();
      h.setLevel.mockRejectedValueOnce(new Error('runtime offline'));
      userSets(h, id, 'auto-edit');
      await flush();
      expect(h.active.has(id)).toBe(false);
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('keeps the child, stricter, when the yolo of the user cannot be restored', async () => {
      const h = followHarness(kind, 'yolo');
      const id = await h.startBound();
      const call = holdNextCall(h);
      h.changeParent('plan');
      await flush();
      userSets(h, id, 'yolo');
      h.setLevel.mockRejectedValueOnce(new Error('runtime offline'));
      call.land();
      await flush();
      expect(h.active.has(id)).toBe(true);
      expect(h.live.get(id)).toBe('plan');
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });

    it('keeps the user level when the raise fails', async () => {
      const h = followHarness(kind, 'ask');
      const id = await h.startBound();
      const call = holdNextCall(h);
      h.changeParent('yolo');
      await flush();
      userSets(h, id, 'plan');
      call.fail(new Error('runtime offline'));
      await flush();
      expect(h.live.get(id)).toBe('plan');
      expect(h.policies.get(id)?.limitedByChild).toBe(true);
      h.spawner.dispose();
    });
  },
);

describe('a rollback undoes only the change before it', () => {
  it('keeps the user level when a live-only change is rolled back', async () => {
    const h = followHarness('claude', 'ask');
    // No SDK id yet: the user level is only in memory.
    const id = (await h.startChild()).childSessionId;
    h.live.set(id, 'plan');
    h.policies.notifyLevelChange(id, 'plan', 'user');
    h.live.set(id, 'auto-edit');
    h.policies.notifyLevelChange(id, 'auto-edit', 'live-only');
    h.live.set(id, 'plan');
    h.policies.notifyLevelChange(id, 'plan', 'rollback');
    h.changeParent('yolo');
    await flush();
    expect(h.setLevel).not.toHaveBeenCalled();
    expect(h.live.get(id)).toBe('plan');
    expect(h.policies.get(id)?.limitedByChild).toBe(true);
    h.spawner.dispose();
  });

  it('returns to the earlier user level when a newer one is rolled back', async () => {
    const h = followHarness('claude', 'ask');
    const id = (await h.startChild()).childSessionId;
    for (const [level, source] of [
      ['plan', 'user'],
      ['yolo', 'user'],
      ['plan', 'rollback'],
    ] as const) {
      h.live.set(id, level);
      h.policies.notifyLevelChange(id, level, source);
    }
    h.changeParent('yolo');
    await flush();
    expect(h.live.get(id)).toBe('plan');
    h.spawner.dispose();
  });
});
