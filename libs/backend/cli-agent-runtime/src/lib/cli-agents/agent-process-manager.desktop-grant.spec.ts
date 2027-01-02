/**
 * AgentProcessManager — the desktop grant check at lane launch.
 *
 * The spawn tools check the grant when a spawn is requested. A spawn can wait
 * after that (limit gate, memory queue, handle setup), so the launch asks the
 * same guard again: an accepted spawn does not start while a grant is active,
 * and with no grant it starts as before. The grant state is a fake bound to
 * the real guard; the launch (`doSpawn`) and the memory queue are fakes, so
 * no process starts.
 */
import 'reflect-metadata';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type {
  SpawnAgentRequest,
  SpawnAgentResult,
} from '@ptah-extension/shared';
import {
  desktopApprovalGuard,
  RpcUserError,
} from '@ptah-extension/vscode-core';
import { AgentProcessManager } from './agent-process-manager.service';
import { AgentMessageRouter } from './agent-message-router.service';
import { AgentSpawnEnvironment } from './agent-spawn-environment.service';
import { AgentOutputBuffer } from './agent-output-buffer.service';
import type { SpawnAdmission } from './agent-spawn-admission';

const ROOT = '/workspace/root';
const REFUSAL =
  'An agent controls the desktop, so Ptah refused this. Ask again after Stop.';

interface Harness {
  readonly manager: AgentProcessManager;
  readonly environment: AgentSpawnEnvironment;
  /** Fake lane credentials; records each revoked subject. */
  readonly credentials: { readonly revokeSubject: jest.Mock };
  /** Fake launch: the private `doSpawn` that starts the lane. */
  readonly launch: jest.SpyInstance | undefined;
  /** Resolves the fake memory queue of the next `executeSpawn`. */
  readonly releaseQueue: () => void;
}

interface HarnessOptions {
  /** Workspace root; a real folder when the real `doSpawn` validates it. */
  readonly root?: string;
  /** Adapter the fake CLI detection returns. */
  readonly adapter?: object;
  /** False runs the real `doSpawn` against the fake adapter. */
  readonly fakeLaunch?: boolean;
}

function makeHarness({
  root = ROOT,
  adapter,
  fakeLaunch = true,
}: HarnessOptions = {}): Harness {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  };
  const workspaceProvider = {
    getWorkspaceRoot: jest.fn().mockReturnValue(root),
    getWorkspaceFolders: jest.fn().mockReturnValue([root]),
    getConfiguration: jest.fn(
      (_section: string, _key: string, dflt?: unknown) => dflt,
    ),
    setConfiguration: jest.fn(),
    onDidChangeConfiguration: jest.fn(),
    onDidChangeWorkspaceFolders: jest.fn(),
  } as unknown as IWorkspaceProvider;

  type Args = ConstructorParameters<typeof AgentProcessManager>;
  type EnvironmentArgs = ConstructorParameters<typeof AgentSpawnEnvironment>;
  const cliDetection = {
    getAdapter: jest.fn(() => adapter),
    getDetection: jest.fn(async () => ({
      cli: 'codex',
      installed: true,
      path: '/usr/local/bin/codex',
      version: '1.0.0',
      messagingMode: 'queue',
    })),
    nativeEfforts: jest.fn(() => ({ provenance: 'unknown' })),
    dropDetection: jest.fn(),
  } as unknown as Args[1];
  const credentials = { revokeSubject: jest.fn() };
  const sentryService = { captureException: jest.fn() };
  const environment = new AgentSpawnEnvironment(
    logger as unknown as Args[0],
    cliDetection,
    workspaceProvider,
    { effort: { get: jest.fn(() => '') } } as unknown as EnvironmentArgs[3],
    sentryService as unknown as EnvironmentArgs[4],
    null,
    null,
    null,
  );
  const manager = new AgentProcessManager(
    logger as unknown as Args[0],
    cliDetection,
    {
      getRunningBySession: jest.fn().mockReturnValue([]),
    } as unknown as Args[2],
    sentryService as unknown as Args[3],
    new AgentMessageRouter(logger as unknown as Args[0], cliDetection),
    environment,
    new AgentOutputBuffer(logger as unknown as Args[0]),
    {
      signal: jest.fn(),
      notifyActionNotice: jest.fn().mockResolvedValue('queued'),
    } as unknown as Args[7],
    { evaluate: jest.fn() } as unknown as Args[8],
    { ownerForLane: jest.fn(() => undefined) } as unknown as Args[9],
    {
      recordWindowEvidence: jest.fn(),
      recordOwnerEvidence: jest.fn(),
      recordSuccess: jest.fn(),
    } as unknown as Args[10],
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    credentials as unknown as Args[16],
  );

  let releaseQueue: () => void = () => undefined;
  const internals = manager as unknown as {
    memoryGate: { wait: () => Promise<void> };
    doSpawn: (
      request: SpawnAgentRequest,
      ticket: SpawnAdmission,
    ) => Promise<SpawnAgentResult>;
  };
  jest.spyOn(internals.memoryGate, 'wait').mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        releaseQueue = resolve;
      }),
  );
  const launch = fakeLaunch
    ? jest
        .spyOn(internals, 'doSpawn')
        .mockImplementation(async (request, ticket) => ({
          agentId: ticket.agentId,
          cli: request.cli ?? 'codex',
          status: 'running',
          startedAt: ticket.startedAt,
        }))
    : undefined;
  return {
    manager,
    environment,
    credentials,
    launch,
    releaseQueue: () => releaseQueue(),
  };
}

/** The tracked record of `agentId`, read from the manager's private map. */
function trackedOf(
  manager: AgentProcessManager,
  agentId: string,
): { admissionTimer?: NodeJS.Timeout } | undefined {
  return (
    manager as unknown as {
      agents: Map<string, { admissionTimer?: NodeJS.Timeout }>;
    }
  ).agents.get(agentId);
}

/** A Codex-shaped adapter whose `runSdk` is the given fake. */
function fakeAdapter(runSdk: jest.Mock): object {
  return {
    name: 'codex',
    displayName: 'Codex CLI',
    roleChannel: 'developer-instructions',
    capabilities: () => ({
      messaging: {
        steer: { state: 'unsupported' },
        interrupt: { state: 'unsupported' },
        continuation: { state: 'supported' },
        resume: { state: 'supported' },
      },
      roleChannel: 'developer-instructions',
      permissionModes: {
        plan: {
          state: 'supported',
          nativeMode: 'plan',
          networkModes: ['allow'],
        },
      },
      networkModes: {
        allow: { state: 'supported' },
        deny: { state: 'unsupported' },
      },
      limitReader: { state: 'no-reliable-source' },
      mcp: { state: 'supported' },
    }),
    parseOutput: (raw: string) => raw,
    runSdk,
  };
}

/** A fake SDK handle whose run settles when it is aborted. */
function fakeHandle(): {
  abort: AbortController;
  done: Promise<number>;
  onOutput: jest.Mock;
} {
  const abort = new AbortController();
  const done = new Promise<number>((resolve) => {
    abort.signal.addEventListener('abort', () => resolve(1), { once: true });
  });
  return { abort, done, onOutput: jest.fn() };
}

const request: SpawnAgentRequest = {
  task: 'work',
  cli: 'codex',
  workingDirectory: ROOT,
};

describe('AgentProcessManager desktop grant check at launch', () => {
  let grantActive = false;
  let releaseGrant: () => void = () => undefined;

  beforeEach(() => {
    jest.useFakeTimers();
    grantActive = false;
    releaseGrant = desktopApprovalGuard.bindGrantActivity(() => grantActive);
  });

  afterEach(() => {
    releaseGrant();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('starts an accepted spawn when no grant is active at launch', async () => {
    const { manager, launch, releaseQueue } = makeHarness();
    const ticket = manager.beginSpawn(request);
    manager.markSpawnReplied(ticket);

    const pending = manager.executeSpawn(ticket, request);
    await Promise.resolve();
    releaseQueue();

    await expect(pending).resolves.toMatchObject({
      agentId: ticket.agentId,
      status: 'running',
    });
    expect(launch).toHaveBeenCalledTimes(1);
  });

  it('refuses the launch when a grant became active after the spawn was accepted', async () => {
    const { manager, credentials, launch, releaseQueue } = makeHarness();
    const ticket = manager.beginSpawn(request);
    manager.markSpawnReplied(ticket);
    const admissionTimer = trackedOf(manager, ticket.agentId)?.admissionTimer;
    expect(admissionTimer).toBeDefined();
    const clearTimer = jest.spyOn(global, 'clearTimeout');

    const pending = manager.executeSpawn(ticket, request);
    pending.catch(() => undefined);
    await Promise.resolve();
    grantActive = true;
    releaseQueue();

    await expect(pending).rejects.toBeInstanceOf(RpcUserError);
    await expect(pending).rejects.toMatchObject({
      message: REFUSAL,
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    expect(launch).not.toHaveBeenCalled();
    expect(manager.findAgentInfo(ticket.agentId)).toMatchObject({
      status: 'failed',
    });
    expect(credentials.revokeSubject).toHaveBeenCalledWith(ticket.agentId);
    expect(clearTimer).toHaveBeenCalledWith(admissionTimer);
  });

  it('refuses a message to a lane while a grant is active, before the lane is read', async () => {
    const { manager } = makeHarness();
    const route = jest.spyOn(AgentMessageRouter.prototype, 'route');
    grantActive = true;

    for (const delivery of ['queue', 'now', 'steer'] as const) {
      await expect(
        manager.sendToAgent('any-lane', 'hello', delivery),
      ).rejects.toMatchObject({
        message: REFUSAL,
        errorCode: 'DESKTOP_GRANT_ACTIVE',
      });
    }
    // An unknown lane would answer `not_found`: the refusal came first.
    expect(route).not.toHaveBeenCalled();
    route.mockRestore();
  });

  it('refuses a new turn or a queued message flush while a grant is active', async () => {
    const { manager } = makeHarness();
    grantActive = true;

    await expect(
      manager.continueConversation('any-lane', 'queued text'),
    ).rejects.toMatchObject({
      message: REFUSAL,
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
  });

  it('answers a message to an unknown lane as before when no grant is active', async () => {
    const { manager } = makeHarness();

    await expect(
      manager.sendToAgent('any-lane', 'hello'),
    ).rejects.toMatchObject({ code: 'not_found' });
    await expect(
      manager.continueConversation('any-lane', 'hello'),
    ).rejects.toMatchObject({ code: 'not_found' });
  });

  it('drains the queue of an idle lane when the grant ends, and leaves a running lane to its own settle', () => {
    const { manager } = makeHarness();
    const ticket = manager.beginSpawn(request);
    const tracked = (
      manager as unknown as {
        agents: Map<
          string,
          { info: { status: string }; pendingMessages: unknown[] }
        >;
      }
    ).agents.get(ticket.agentId);
    if (!tracked) throw new Error('the lane is not tracked');
    tracked.pendingMessages = [{ messageId: 'queued-1', text: 'queued text' }];
    const flush = jest
      .spyOn(AgentMessageRouter.prototype, 'flushPending')
      .mockResolvedValue(undefined);

    tracked.info.status = 'running';
    desktopApprovalGuard.notifyGrantEnded();
    expect(flush).not.toHaveBeenCalled();

    tracked.info.status = 'completed';
    desktopApprovalGuard.notifyGrantEnded();
    expect(flush).toHaveBeenCalledTimes(1);
    expect(flush.mock.calls[0]?.[0]).toBe(ticket.agentId);

    tracked.pendingMessages = [];
    desktopApprovalGuard.notifyGrantEnded();
    expect(flush).toHaveBeenCalledTimes(1);
    flush.mockRestore();
  });

  it('keeps a queued message pending when a grant refuses its turn after the turn started', async () => {
    const { manager } = makeHarness();
    const ticket = manager.beginSpawn(request);
    const internals = manager as unknown as {
      agents: Map<
        string,
        {
          info: Record<string, unknown>;
          sdkHandle?: object;
          sdkAbortController?: AbortController;
          pendingMessages: Array<Record<string, unknown>>;
        }
      >;
      messageRouter: AgentMessageRouter;
    };
    const tracked = internals.agents.get(ticket.agentId);
    if (!tracked) throw new Error('the lane is not tracked');

    // The lane is idle and live: its first turn is over and it continues.
    const turns: Array<(error: unknown) => void> = [];
    const next = jest.fn(async () => ({
      done: new Promise<number>((resolve, reject) => {
        turns.push((error) => (error ? reject(error) : resolve(0)));
      }),
    }));
    const handle = {
      abort: new AbortController(),
      done: new Promise<number>(() => undefined),
      onOutput: jest.fn(),
      supportsContinuation: () => true,
      continue: next,
    };
    Object.assign(tracked.info, { status: 'completed', cliSessionId: 's1' });
    tracked.sdkHandle = handle;
    tracked.pendingMessages = [
      { messageId: 'held-1', cliSessionId: 's1', text: 'held text' },
    ];

    // The continuation is accepted, so the router reports the message as sent.
    await internals.messageRouter.flushPending(
      ticket.agentId,
      tracked as never,
      manager,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(tracked.pendingMessages).toHaveLength(0);

    // A grant starts, and the lane refuses the turn it had accepted.
    grantActive = true;
    const refusal = Object.assign(new Error(REFUSAL), {
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    turns[0]?.(refusal);
    await Promise.resolve();
    await Promise.resolve();

    expect(tracked.pendingMessages).toMatchObject([
      { messageId: 'held-1', text: 'held text' },
    ]);
    expect(manager.getAgentMessageStatus(ticket.agentId, 'held-1')).toEqual({
      status: 'pending',
    });
    expect(tracked.info['status']).toBe('completed');
    expect(handle.abort.signal.aborted).toBe(false);

    // Nothing is sent again while the grant holds the desktop.
    await internals.messageRouter.flushPending(
      ticket.agentId,
      tracked as never,
      manager,
    );
    expect(next).toHaveBeenCalledTimes(1);

    // When the grant ends the lane takes the message once.
    grantActive = false;
    desktopApprovalGuard.notifyGrantEnded();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(next).toHaveBeenCalledTimes(2);
    expect(next).toHaveBeenLastCalledWith('held text');
    expect(tracked.pendingMessages).toHaveLength(0);
  });

  /** An idle, live lane whose continuations the test settles by hand. */
  function idleLane() {
    const harness = makeHarness({ adapter: fakeAdapter(jest.fn()) });
    const { manager } = harness;
    const ticket = manager.beginSpawn(request);
    const internals = manager as unknown as {
      agents: Map<
        string,
        {
          info: Record<string, unknown>;
          sdkHandle?: object;
          sdkAbortController?: AbortController;
          subprocessReleased?: boolean;
          stopInProgress?: boolean;
          pendingMessages: Array<Record<string, unknown>>;
        }
      >;
      messageRouter: AgentMessageRouter;
      signalLaneCompletion: (tracked: unknown) => void;
    };
    const tracked = internals.agents.get(ticket.agentId);
    if (!tracked) throw new Error('the lane is not tracked');
    const turns: Array<(error?: unknown) => void> = [];
    const next = jest.fn(async () => ({
      done: new Promise<number>((resolve, reject) => {
        turns.push((error) => (error ? reject(error) : resolve(0)));
      }),
    }));
    const handle = {
      abort: new AbortController(),
      done: new Promise<number>(() => undefined),
      onOutput: jest.fn(),
      supportsContinuation: () => true,
      continue: next,
    };
    Object.assign(tracked.info, { status: 'completed', cliSessionId: 's1' });
    tracked.sdkHandle = handle;
    const settled = jest.fn();
    manager.events.on('agent:turn-settled', settled);
    const completion = jest.spyOn(internals, 'signalLaneCompletion');
    const refusal = Object.assign(new Error(REFUSAL), {
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    const microtasks = async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    };
    return {
      manager,
      ticket,
      internals,
      tracked,
      next,
      turns,
      handle,
      settled,
      completion,
      refusal,
      microtasks,
    };
  }

  it('keeps a message sent directly to an idle lane pending when a grant refuses its turn', async () => {
    const lane = idleLane();
    const outcome = await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      'direct text',
      lane.manager,
      'queue',
    );
    expect(outcome).toMatchObject({ mode: 'start-turn' });
    expect(lane.next).toHaveBeenCalledTimes(1);
    expect(lane.tracked.pendingMessages).toHaveLength(0);

    grantActive = true;
    lane.turns[0]?.(lane.refusal);
    await lane.microtasks();

    expect(lane.tracked.pendingMessages).toMatchObject([
      { text: 'direct text', cliSessionId: 's1' },
    ]);
    const id = String(lane.tracked.pendingMessages[0]?.['messageId']);
    expect(lane.manager.getAgentMessageStatus(lane.ticket.agentId, id)).toEqual(
      {
        status: 'pending',
      },
    );
    expect(lane.tracked.info['status']).toBe('completed');
  });

  it('does not settle or complete a turn that a grant held', async () => {
    const lane = idleLane();
    lane.tracked.pendingMessages = [
      { messageId: 'held-2', cliSessionId: 's1', text: 'held text' },
    ];
    await lane.internals.messageRouter.flushPending(
      lane.ticket.agentId,
      lane.tracked as never,
      lane.manager,
    );
    grantActive = true;
    lane.turns[0]?.(lane.refusal);
    await lane.microtasks();

    expect(lane.manager.isTurnHeld(lane.ticket.agentId, 'held-2')).toBe(true);
    expect(lane.settled).not.toHaveBeenCalled();
    expect(lane.completion).not.toHaveBeenCalled();
    expect(lane.tracked.info['status']).toBe('completed');
  });

  it('redispatches a held message once per grant change when the lane keeps refusing', async () => {
    const lane = idleLane();
    lane.tracked.pendingMessages = [
      { messageId: 'held-3', cliSessionId: 's1', text: 'held text' },
    ];
    await lane.internals.messageRouter.flushPending(
      lane.ticket.agentId,
      lane.tracked as never,
      lane.manager,
    );
    // Every continuation is refused, and no grant is active when it fails.
    for (let turn = 0; turn < 6; turn++) {
      lane.turns[turn]?.(lane.refusal);
      await lane.microtasks();
    }
    // The first send plus one redispatch; the loop stops there.
    expect(lane.next).toHaveBeenCalledTimes(2);
    expect(lane.tracked.pendingMessages).toHaveLength(1);

    // A grant starts and ends: the message gets one more attempt.
    desktopApprovalGuard.notifyGrantEnded();
    await lane.microtasks();
    expect(lane.next).toHaveBeenCalledTimes(3);
  });

  it('holds a message whose continuation a grant refused, instead of failing the lane', async () => {
    const lane = idleLane();
    // The grant starts after the launch check, and `continue()` itself is
    // refused, as for a skill lookup that needs a reopen: not the turn it
    // returns.
    lane.next.mockImplementationOnce(async () => {
      grantActive = true;
      throw lane.refusal;
    });
    const outcome = await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      '/skill do it',
      lane.manager,
      'queue',
    );
    await lane.microtasks();

    expect(outcome.mode).not.toBe('unsupported');
    expect(lane.tracked.pendingMessages).toMatchObject([
      { text: '/skill do it', cliSessionId: 's1' },
    ]);
    const id = String(lane.tracked.pendingMessages[0]?.['messageId']);
    expect(lane.manager.getAgentMessageStatus(lane.ticket.agentId, id)).toEqual(
      { status: 'pending' },
    );
    expect(lane.tracked.info['status']).toBe('completed');
    expect(lane.handle.abort.signal.aborted).toBe(false);
    expect(lane.settled).not.toHaveBeenCalled();
    expect(lane.manager.isTurnHeld(lane.ticket.agentId, id)).toBe(true);
  });

  it('keeps the new owner of a lane that a session adopted while its turn was held', async () => {
    const lane = idleLane();
    lane.tracked.info['parentSessionId'] = 'old-tab';
    lane.next.mockImplementationOnce(async () => {
      grantActive = true;
      // The lane is running here, so a session can adopt it.
      expect(lane.manager.adoptLanes(['old-tab'], 'new-tab')).toEqual([
        lane.ticket.agentId,
      ]);
      throw lane.refusal;
    });
    await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      'hello',
      lane.manager,
      'queue',
    );
    await lane.microtasks();

    expect(lane.tracked.info['status']).toBe('completed');
    expect(lane.tracked.info['parentSessionId']).toBe('new-tab');
  });

  it('keeps a held message alive past the idle release and delivers it when the grant ends', async () => {
    const lane = idleLane();
    lane.tracked.sdkAbortController = new AbortController();
    const outcome = await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      'direct text',
      lane.manager,
      'queue',
    );
    expect(outcome).toMatchObject({ mode: 'start-turn' });
    grantActive = true;
    lane.turns[0]?.(lane.refusal);
    await lane.microtasks();
    expect(lane.tracked.pendingMessages).toHaveLength(1);

    // The idle window passes while the grant is still active.
    await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(lane.tracked.subprocessReleased).toBeFalsy();
    expect(lane.tracked.pendingMessages).toHaveLength(1);
    expect(lane.handle.abort.signal.aborted).toBe(false);

    // The grant ends: the held message goes out on the same live lane.
    grantActive = false;
    desktopApprovalGuard.notifyGrantEnded();
    await lane.microtasks();
    expect(lane.next).toHaveBeenCalledTimes(2);
  });

  it('keeps a message that a flush left queued during a grant past the idle release', async () => {
    const lane = idleLane();
    lane.tracked.sdkAbortController = new AbortController();
    lane.tracked.pendingMessages = [
      { messageId: 'wait-1', cliSessionId: 's1', text: 'wait for the grant' },
    ];
    grantActive = true;
    await lane.internals.messageRouter.flushPending(
      lane.ticket.agentId,
      lane.tracked as never,
      lane.manager,
    );
    expect(lane.next).not.toHaveBeenCalled();
    (
      lane.internals as unknown as {
        scheduleIdleRelease: (agentId: string) => void;
      }
    ).scheduleIdleRelease(lane.ticket.agentId);
    await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(lane.tracked.subprocessReleased).toBeFalsy();
    expect(lane.tracked.pendingMessages).toHaveLength(1);
  });

  it('offers a message again after the idle window when its hold lost the redispatch', async () => {
    const lane = idleLane();
    lane.tracked.sdkAbortController = new AbortController();
    lane.tracked.pendingMessages = [
      { messageId: 'lost-1', cliSessionId: 's1', text: 'held text' },
    ];
    // The grant refuses `continue()` and ends while the flush still runs, so
    // the flush of the hold finds the lane in `flushing` and does nothing.
    lane.next.mockImplementationOnce(async () => {
      desktopApprovalGuard.notifyGrantEnded();
      throw lane.refusal;
    });
    await lane.internals.messageRouter.flushPending(
      lane.ticket.agentId,
      lane.tracked as never,
      lane.manager,
    );
    await lane.microtasks();
    expect(lane.next).toHaveBeenCalledTimes(1);
    expect(lane.tracked.pendingMessages).toHaveLength(1);

    // The idle window offers the held message again.
    await jest.advanceTimersByTimeAsync(6 * 60 * 1000);
    expect(lane.next).toHaveBeenCalledTimes(2);
  });

  it.each([
    [
      'being stopped',
      (tracked: { stopInProgress?: boolean }) => {
        tracked.stopInProgress = true;
      },
    ],
    [
      'released',
      (tracked: { subprocessReleased?: boolean }) => {
        tracked.subprocessReleased = true;
      },
    ],
    [
      'no longer running',
      (tracked: { info: Record<string, unknown> }) => {
        tracked.info['status'] = 'stopped';
      },
    ],
  ])(
    'does not hold a refusal that arrives while the lane is %s',
    async (_state, apply) => {
      const lane = idleLane();
      await lane.internals.messageRouter.route(
        lane.ticket.agentId,
        lane.tracked as never,
        'direct text',
        lane.manager,
        'queue',
      );
      apply(lane.tracked as never);
      grantActive = true;
      lane.turns[0]?.(lane.refusal);
      await lane.microtasks();

      expect(lane.tracked.pendingMessages).toHaveLength(0);
    },
  );

  it.each(['direct', 'flush'] as const)(
    'LUXSF Stop ends a router-only %s hold instead of offering cold delivery',
    async (delivery) => {
      const lane = idleLane();
      const prepareContinuation = jest.fn(async () => {
        grantActive = true;
        throw lane.refusal;
      });
      lane.tracked.sdkHandle = { ...lane.handle, prepareContinuation };
      if (delivery === 'direct') {
        await lane.internals.messageRouter.route(
          lane.ticket.agentId,
          lane.tracked as never,
          'held body',
          lane.manager,
          'queue',
          'router-held',
        );
      } else {
        lane.tracked.pendingMessages = [
          {
            messageId: 'router-held',
            cliSessionId: 's1',
            text: 'held body',
          },
        ];
        await lane.internals.messageRouter.flushPending(
          lane.ticket.agentId,
          lane.tracked as never,
          lane.manager,
        );
      }
      expect(lane.manager.isTurnHeld(lane.ticket.agentId, 'router-held')).toBe(
        false,
      );
      expect(lane.tracked.pendingMessages).toMatchObject([
        { heldByGrant: true },
      ]);
      const failures: Array<{ messageId: string; reason: string }> = [];
      lane.manager.events.on(
        'agent:queue-updated',
        (update: { failures?: typeof failures }) =>
          failures.push(...(update.failures ?? [])),
      );
      await lane.manager.stop(lane.ticket.agentId);
      expect(failures).toContainEqual(
        expect.objectContaining({
          messageId: 'router-held',
          reason: 'held_stopped',
        }),
      );
      expect(failures).not.toContainEqual(
        expect.objectContaining({
          messageId: 'router-held',
          reason: 'subprocess_released',
        }),
      );
      grantActive = false;
      desktopApprovalGuard.notifyGrantEnded();
      await lane.microtasks();
      expect(lane.next).not.toHaveBeenCalled();
      expect(lane.tracked.pendingMessages).toEqual([]);
    },
  );

  it('LUXR- keeps a router-only hold alive when no grant remains at idle release', async () => {
    const lane = idleLane();
    lane.tracked.sdkAbortController = new AbortController();
    lane.tracked.sdkHandle = {
      ...lane.handle,
      prepareContinuation: jest.fn(async () => {
        grantActive = true;
        throw lane.refusal;
      }),
    };
    await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      'held body',
      lane.manager,
      'queue',
      'router-idle',
    );
    expect(lane.manager.isTurnHeld(lane.ticket.agentId, 'router-idle')).toBe(
      false,
    );
    grantActive = false;
    // Keep the retry pending to observe the idle decision independently.
    jest
      .spyOn(lane.internals.messageRouter, 'flushPending')
      .mockResolvedValue(undefined);
    (
      lane.internals as unknown as {
        scheduleIdleRelease: (agentId: string) => void;
      }
    ).scheduleIdleRelease(lane.ticket.agentId);
    await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(lane.tracked.subprocessReleased).toBeFalsy();
    expect(lane.handle.abort.signal.aborted).toBe(false);
    expect(lane.tracked.pendingMessages).toHaveLength(1);
  });

  it('ends a message that a grant held when the lane is stopped, and keeps the others recoverable', async () => {
    const lane = idleLane();
    await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      'direct text',
      lane.manager,
      'queue',
    );
    grantActive = true;
    lane.turns[0]?.(lane.refusal);
    await lane.microtasks();
    const heldId = String(lane.tracked.pendingMessages[0]?.['messageId']);
    lane.tracked.pendingMessages.push({
      messageId: 'plain-1',
      cliSessionId: 's1',
      text: 'queued text',
    });
    const failures: Array<{ messageId: string; reason: string }> = [];
    lane.manager.events.on(
      'agent:queue-updated',
      (update: { failures?: typeof failures }) =>
        failures.push(...(update.failures ?? [])),
    );

    await lane.manager.stop(lane.ticket.agentId);

    expect(failures).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ messageId: heldId, reason: 'held_stopped' }),
        expect.objectContaining({
          messageId: 'plain-1',
          reason: 'subprocess_released',
        }),
      ]),
    );
  });

  it('keeps a held message recoverable when only the idle release drops it', async () => {
    const lane = idleLane();
    await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      'direct text',
      lane.manager,
      'queue',
    );
    grantActive = true;
    lane.turns[0]?.(lane.refusal);
    await lane.microtasks();
    const heldId = String(lane.tracked.pendingMessages[0]?.['messageId']);
    const failures: Array<{ messageId: string; reason: string }> = [];
    lane.manager.events.on(
      'agent:queue-updated',
      (update: { failures?: typeof failures }) =>
        failures.push(...(update.failures ?? [])),
    );

    await (
      lane.internals as unknown as {
        releaseSubprocess: (
          agentId: string,
          tracked: unknown,
          reason: string,
        ) => Promise<void>;
      }
    ).releaseSubprocess(lane.ticket.agentId, lane.tracked, 'idle');

    expect(failures).toEqual([
      expect.objectContaining({
        messageId: heldId,
        reason: 'subprocess_released',
      }),
    ]);
  });

  it('holds a direct message when a grant began during the turn pre-flight', async () => {
    const lane = idleLane();
    Object.assign(lane.handle, {
      prepareContinuation: async () => {
        // The pre-flight awaits, and a grant starts meanwhile.
        grantActive = true;
        return () => ({ done: new Promise<number>(() => undefined) });
      },
    });
    const outcome = await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      'direct text',
      lane.manager,
      'queue',
    );

    expect(outcome).toMatchObject({ mode: 'queue-next-turn' });
    expect(outcome.detail).toContain(REFUSAL);
    expect(lane.tracked.pendingMessages).toHaveLength(1);
    expect(lane.next).not.toHaveBeenCalled();
    expect(lane.tracked.info['status']).toBe('completed');
  });

  it('forgets a held message id when its queued entry is cancelled', async () => {
    const lane = idleLane();
    await lane.internals.messageRouter.route(
      lane.ticket.agentId,
      lane.tracked as never,
      'direct text',
      lane.manager,
      'queue',
    );
    grantActive = true;
    lane.turns[0]?.(lane.refusal);
    await lane.microtasks();
    const id = String(lane.tracked.pendingMessages[0]?.['messageId']);
    expect(lane.manager.isTurnHeld(lane.ticket.agentId, id)).toBe(true);

    expect(
      lane.manager.cancelPendingAgentMessage(lane.ticket.agentId, id),
    ).toBe(true);
    expect(lane.manager.isTurnHeld(lane.ticket.agentId, id)).toBe(false);
  });

  it('lets a handle launch pass with no grant active', () => {
    const { manager } = makeHarness();
    const ticket = manager.beginSpawn(request);

    expect(() => manager.assertSpawnActive(ticket)).not.toThrow();
  });

  it('refuses a handle launch while a grant is active', () => {
    const { manager } = makeHarness();
    const ticket = manager.beginSpawn(request);
    grantActive = true;

    expect(() => manager.assertSpawnActive(ticket)).toThrow(REFUSAL);
    expect(manager.findAgentInfo(ticket.agentId)).toMatchObject({
      status: 'starting',
    });
  });

  it('keeps the stopped-spawn refusal for a ticket that no longer waits', () => {
    const { manager } = makeHarness();
    const stale: SpawnAdmission = {
      agentId: manager.reserveAgentId(),
      startedAt: new Date(0).toISOString(),
    };
    grantActive = true;

    expect(() => manager.assertSpawnActive(stale)).toThrow(
      `Spawn stopped before launch: ${stale.agentId}`,
    );
  });

  it('refuses the adapter launch when a grant starts while doSpawn awaits its setup', async () => {
    const root = realpathSync(tmpdir());
    const runSdk = jest.fn();
    const adapter = fakeAdapter(runSdk);
    const { manager, environment, credentials, releaseQueue } = makeHarness({
      root,
      adapter,
      fakeLaunch: false,
    });
    let releasePreflight: () => void = () => undefined;
    let preflightStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      preflightStarted = resolve;
    });
    jest.spyOn(environment, 'runHarnessPreflight').mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          releasePreflight = resolve;
          preflightStarted();
        }),
    );
    const launchRequest: SpawnAgentRequest = {
      ...request,
      workingDirectory: root,
    };
    const ticket = manager.beginSpawn(launchRequest);
    manager.markSpawnReplied(ticket);

    const pending = manager.executeSpawn(ticket, launchRequest);
    pending.catch(() => undefined);
    await Promise.resolve();
    releaseQueue();
    await started;
    grantActive = true;
    releasePreflight();

    await expect(pending).rejects.toMatchObject({
      message: REFUSAL,
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    expect(runSdk).not.toHaveBeenCalled();
    expect(manager.findAgentInfo(ticket.agentId)).toMatchObject({
      status: 'failed',
    });
    expect(credentials.revokeSubject).toHaveBeenCalledWith(ticket.agentId);
  });
  /**
   * Runs a spawn through the real `doSpawn` into `runSdk`, which waits on
   * `adapterSetup` like an adapter that awaits before its start. The grant
   * becomes active while the adapter waits.
   */
  async function spawnWithGrantDuringAdapterSetup(
    adapterRun: (options: { checkLaunch?: () => void }) => object,
  ) {
    const root = realpathSync(tmpdir());
    let releaseSetup: () => void = () => undefined;
    let setupStarted: () => void = () => undefined;
    const started = new Promise<void>((resolve) => {
      setupStarted = resolve;
    });
    const runSdk = jest.fn(async (options: { checkLaunch?: () => void }) => {
      await new Promise<void>((resolve) => {
        releaseSetup = resolve;
        setupStarted();
      });
      return adapterRun(options);
    });
    const harness = makeHarness({
      root,
      adapter: fakeAdapter(runSdk),
      fakeLaunch: false,
    });
    jest
      .spyOn(harness.environment, 'runHarnessPreflight')
      .mockResolvedValue(undefined);
    const launchRequest: SpawnAgentRequest = {
      ...request,
      workingDirectory: root,
    };
    const ticket = harness.manager.beginSpawn(launchRequest);
    harness.manager.markSpawnReplied(ticket);

    const pending = harness.manager.executeSpawn(ticket, launchRequest);
    pending.catch(() => undefined);
    await Promise.resolve();
    harness.releaseQueue();
    await started;
    grantActive = true;
    releaseSetup();
    return { ...harness, ticket, pending, runSdk };
  }

  it('refuses the adapter start when the adapter calls checkLaunch after its own await', async () => {
    const start = jest.fn();
    const { manager, credentials, ticket, pending, runSdk } =
      await spawnWithGrantDuringAdapterSetup((options) => {
        options.checkLaunch?.();
        start();
        return fakeHandle();
      });

    await expect(pending).rejects.toMatchObject({
      message: REFUSAL,
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    expect(runSdk).toHaveBeenCalledTimes(1);
    expect(runSdk.mock.calls[0][0].checkLaunch).toEqual(expect.any(Function));
    expect(start).not.toHaveBeenCalled();
    expect(manager.findAgentInfo(ticket.agentId)).toMatchObject({
      status: 'failed',
    });
    expect(credentials.revokeSubject).toHaveBeenCalledWith(ticket.agentId);
  });

  it('aborts the returned handle when the adapter ignores checkLaunch and a grant started during runSdk', async () => {
    const start = jest.fn();
    const handle = fakeHandle();
    const { manager, credentials, ticket, pending } =
      await spawnWithGrantDuringAdapterSetup(() => {
        start();
        return handle;
      });

    await expect(pending).rejects.toMatchObject({
      message: REFUSAL,
      errorCode: 'DESKTOP_GRANT_ACTIVE',
    });
    expect(start).toHaveBeenCalledTimes(1);
    expect(handle.abort.signal.aborted).toBe(true);
    expect(manager.findAgentInfo(ticket.agentId)).toMatchObject({
      status: 'failed',
    });
    expect(credentials.revokeSubject).toHaveBeenCalledWith(ticket.agentId);
  });

  it('leaves the token of an id that has a record when revoking a reserved id token', () => {
    const { manager, credentials } = makeHarness();
    const ticket = manager.beginSpawn(request);

    manager.revokeReservedAgentToken(ticket.agentId);
    expect(credentials.revokeSubject).not.toHaveBeenCalled();

    const reserved = manager.reserveAgentId();
    manager.revokeReservedAgentToken(reserved);
    expect(credentials.revokeSubject).toHaveBeenCalledWith(reserved);
    expect(credentials.revokeSubject).toHaveBeenCalledTimes(1);
  });
});
