import 'reflect-metadata';
import { createFlatStreamProjector } from '@ptah-extension/provider-session-contracts';
import { SessionTurnStateRegistry } from '../helpers/session-turn-state.registry';
import {
  streamProviderSessionTurn,
  type ProviderSessionChatSession,
  type ProviderSessionTurnDependencies,
} from './provider-session-turn-stream';

function fixture() {
  const prompt = jest.fn();
  const detach = jest.fn();
  let changed: () => void = () => {
    throw new Error('Missing subscription');
  };
  const live = {
    onCommandsUpdated: (listener: () => void) => {
      changed = listener;
      return detach;
    },
    prompt,
    events: () => ({
      [Symbol.asyncIterator]: () => ({ next: async () => ({ done: true }) }),
    }),
    prepareSlashTurn: jest.fn(async () => ({
      kind: 'native-compact',
      resolvedSnapshotVersion: 1,
      dispatchText: '/compact',
    })),
  };
  const session = {
    live,
    prepared: { seed: { profile: 'antigravity' } },
    approvals: { cancelAll: jest.fn() },
  } as unknown as ProviderSessionChatSession;
  const admission = { accepted: jest.fn(), rejected: jest.fn() };
  const coordinator = {
    admitManualCompact: jest.fn(() => ({
      decision: { action: 'send' },
      reservationId: '1',
    })),
    releaseManualReservation: jest.fn(),
  };
  const deps = {
    manualCompactAdmission: coordinator,
    current: () => session.live,
    live: async () => live,
    waitForLowerPermission: async () => undefined,
    onIdle: jest.fn(),
    failure: (e: unknown) => e,
  } as unknown as ProviderSessionTurnDependencies;
  const send = () =>
    streamProviderSessionTurn(
      session,
      { text: '/compact', userTypedSlash: true },
      deps,
      { admission },
    ).next();
  return {
    notify: () => changed(),
    detach,
    live,
    prompt,
    session,
    admission,
    coordinator,
    deps,
    send,
  };
}
it('refuses replacement after lookup before admission, echo or reservation', async () => {
  const h = fixture();
  h.deps.waitForLowerPermission = async () => {
    h.session.live = undefined;
  };
  await expect(h.send()).rejects.toThrow();
  expect(h.prompt).not.toHaveBeenCalled();
  expect(h.admission.accepted).not.toHaveBeenCalled();
  expect(h.coordinator.admitManualCompact).not.toHaveBeenCalled();
});
it('rejects a new advertisement during the last permission wait before coalescing', async () => {
  const h = fixture();
  h.deps.waitForLowerPermission = async () => h.notify();
  await expect(h.send()).rejects.toMatchObject({
    errorCode: 'PROVIDER_SESSION_UNSUPPORTED_OPTION',
  });
  expect(h.coordinator.admitManualCompact).not.toHaveBeenCalled();
  expect(h.prompt).not.toHaveBeenCalled();
  expect(h.admission.accepted).not.toHaveBeenCalled();
  expect(h.detach).toHaveBeenCalledTimes(1);
});

it('settles a coalesced native compact before admission', async () => {
  const h = fixture();
  h.coordinator.admitManualCompact.mockReturnValue({
    decision: { action: 'coalesced' },
    reservationId: '1',
  });
  await expect(h.send()).rejects.toThrow();
  expect(h.prompt).not.toHaveBeenCalled();
  expect(h.admission.accepted).not.toHaveBeenCalled();
});
it('releases native reservation on final runtime refusal', async () => {
  const h = fixture();
  h.prompt.mockRejectedValue(new Error('declined'));
  await expect(h.send()).rejects.toThrow('declined');
  expect(h.coordinator.releaseManualReservation).toHaveBeenCalledTimes(1);
  expect(h.admission.accepted).not.toHaveBeenCalled();
});

describe('Antigravity chat background state and generator cleanup (B4b)', () => {
  function agyFixture(profile: 'antigravity' | 'claude' = 'antigravity') {
    const queue: Array<{ done: boolean; value?: unknown }> = [];
    const waiters: Array<(res: { done: boolean; value?: unknown }) => void> =
      [];
    const nextEvent = () => {
      const queued = queue.shift();
      if (queued) return Promise.resolve(queued);
      return new Promise<{ done: boolean; value?: unknown }>((resolve) => {
        waiters.push(resolve);
      });
    };
    const pushEvent = (value: unknown) => {
      const waiter = waiters.shift();
      if (waiter) waiter({ done: false, value });
      else queue.push({ done: false, value });
    };
    const endEvents = () => {
      for (const waiter of waiters.splice(0)) waiter({ done: true });
      queue.push({ done: true });
    };

    const turnState = new SessionTurnStateRegistry();

    const live = {
      ownerKey: 'owner-1',
      capabilities: () => ({ images: true }),
      prompt: jest.fn(async () => ({ turnId: 'turn-1' })),
      events: () => ({
        [Symbol.asyncIterator]: () => ({
          next: nextEvent,
          return: jest.fn(async () => ({ done: true, value: undefined })),
        }),
      }),
    };
    const session = {
      id: 'sess-agy',
      nativeSessionId: 'native-agy',
      live,
      projector: createFlatStreamProjector({ sessionId: 'sess-agy' }),
      prepared: {
        seed: {
          profile,
          providerId:
            profile === 'antigravity' ? 'antigravity-cli' : 'claude-sdk',
          workspacePath: '/repo',
        },
      },
      settings: {},
      approvals: { cancelAll: jest.fn() },
    } as unknown as ProviderSessionChatSession;

    const deps = {
      current: () => session.live,
      live: async () => live,
      turnState,
      waitForLowerPermission: async () => undefined,
      stats: jest.fn(),
      liveStats: jest.fn(),
      onIdle: jest.fn(),
      broken: jest.fn(),
      bindTab: jest.fn(),
      restoreTab: jest.fn(),
      realpath: async (p: string) => p,
      logger: {
        info: jest.fn(),
        warn: jest.fn(),
        error: jest.fn(),
        debug: jest.fn(),
      },
      failure: (e: unknown) => e,
    } as unknown as ProviderSessionTurnDependencies;

    return { session, deps, turnState, pushEvent, endEvents };
  }

  it('emits generating turn_state with generatingTasks: [] at admission before awaiting first chunk', async () => {
    const h = agyFixture('antigravity');
    const gen = streamProviderSessionTurn(
      h.session,
      { text: 'hello' },
      h.deps,
      { clientMessageId: 'cm-1' },
    );

    // 1: user echo, 2: generating turn_state (neither awaits live.events().next())
    const first = await gen.next();
    const second = await gen.next();
    expect(first.value).toMatchObject({
      eventType: 'message_start',
      role: 'user',
    });
    expect(second.value).toMatchObject({
      eventType: 'turn_state',
      phase: 'generating',
      generatingTasks: [],
    });

    // Clean early return must not yield from finally and must clean up unconditionally
    const returned = await gen.return(undefined);
    expect(returned).toEqual({ done: true, value: undefined });
    expect(h.session.busy).toBe(false);
    expect(h.deps.onIdle).toHaveBeenCalledTimes(1);
    expect(h.turnState.get('sess-agy')?.phase).toBe('idle');
  });

  it('emits background_tasks_snapshot and updates turnState on backgroundActivity and turnStalled, clearing before ordinary settlement', async () => {
    const h = agyFixture('antigravity');
    const gen = streamProviderSessionTurn(h.session, { text: 'run' }, h.deps);

    const admissionState = await gen.next();
    expect(admissionState.value).toMatchObject({
      eventType: 'turn_state',
      phase: 'generating',
      generatingTasks: [],
    });

    h.pushEvent({
      contextId: 'sess-agy',
      processGeneration: 1,
      sessionId: 'sess-agy',
      turnId: 'turn-1',
      sequence: 1,
      type: 'backgroundActivity',
      active: true,
      tasks: [
        {
          taskId: 'sh-1',
          taskType: 'local_bash',
          description: 'Sleep',
          command: 'sleep 10',
        },
      ],
    });
    const snap = await gen.next();
    const bgTurnState = await gen.next();
    expect(snap.value).toMatchObject({
      eventType: 'background_tasks_snapshot',
      sessionId: 'sess-agy',
      tasks: [
        {
          taskId: 'sh-1',
          taskType: 'local_bash',
          description: 'Sleep',
          command: 'sleep 10',
          status: 'running',
        },
      ],
    });
    expect(bgTurnState.value).toMatchObject({
      eventType: 'turn_state',
      phase: 'generating',
      backgroundWorking: true,
      generatingTasks: [{ taskId: 'sh-1', status: 'running' }],
    });

    h.pushEvent({
      contextId: 'sess-agy',
      processGeneration: 1,
      sessionId: 'sess-agy',
      turnId: 'turn-1',
      sequence: 2,
      type: 'turnStalled',
      active: true,
      reason: 'reply-unsettled',
      silentMs: 30_000,
    });
    const stalledState = await gen.next();
    expect(stalledState.value).toMatchObject({
      eventType: 'turn_state',
      phase: 'generating',
      stallNotice: { reason: 'reply-unsettled', silentMs: 30_000 },
    });
    // The command still runs, so `canSendFollowUp` must stay false and a
    // provider switch is refused as busy.
    expect(h.session.busy).toBe(true);

    // Terminal without prior empty backgroundActivity still emits empty snapshot before terminal turn_state
    h.pushEvent({
      contextId: 'sess-agy',
      processGeneration: 1,
      sessionId: 'sess-agy',
      turnId: 'turn-1',
      sequence: 3,
      type: 'terminal',
      status: 'completed',
      disposition: 'reusable',
    });
    const emptySnap = await gen.next();
    const settled = await gen.next();
    expect(emptySnap.value).toMatchObject({
      eventType: 'background_tasks_snapshot',
      tasks: [],
    });
    expect(settled.value).toMatchObject({
      eventType: 'turn_state',
      phase: 'idle',
    });
    expect('generatingTasks' in (settled.value as object)).toBe(false);
    expect('backgroundWorking' in (settled.value as object)).toBe(false);
    expect('stallNotice' in (settled.value as object)).toBe(false);
    expect((await gen.next()).done).toBe(true);
    expect(h.session.busy).toBe(false);
  });

  it('does not emit markGenerating at admission for non-Antigravity profiles', async () => {
    const h = agyFixture('claude');
    const gen = streamProviderSessionTurn(h.session, { text: 'hi' }, h.deps);
    h.pushEvent({
      contextId: 'sess-claude',
      processGeneration: 1,
      sessionId: 'sess-agy',
      turnId: 'turn-1',
      sequence: 1,
      type: 'textDelta',
      itemId: 'm1',
      delta: 'hello',
    });
    const first = await gen.next();
    expect(first.value).toMatchObject({
      eventType: 'turn_state',
      phase: 'generating',
    });
    expect('generatingTasks' in (first.value as object)).toBe(false);
    await gen.return(undefined);
  });
});
