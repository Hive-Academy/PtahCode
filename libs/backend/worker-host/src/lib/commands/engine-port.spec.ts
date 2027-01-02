import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Agent from '@ptah-extension/agent-sdk';
import type {
  ProcessHost,
  RemoteEngineHandle,
  RemoteEnginePort,
  RemoteQueryBinding,
} from '@ptah-extension/agent-sdk';
import { SessionId, TabId, type AISessionConfig } from '@ptah-extension/shared';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type {
  Card,
  Effort,
  Id,
  Mode,
  Picked,
} from '@ptah-extension/worker-protocol';
import type {
  Admission,
  Answer,
  EngineHandle,
  EngineItem,
  EnginePort,
  ProfileContext,
  RecoveryOwner,
  Respondent,
  WorkerPaths,
} from '@ptah-extension/worker-runtime';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Test-only: the real option builder selects the approval gates.
import { fakeProviderEnvResolver } from '../../../../agent-sdk/src/lib/auth/testing/fake-provider-env-resolver';
// eslint-disable-next-line @nx/enforce-module-boundaries -- Test-only, as above.
import { SdkQueryOptionsBuilder } from '../../../../agent-sdk/src/lib/helpers/sdk-query-options-builder';
import {
  buildRemoteEngine,
  createRemoteEngine,
  type RemoteEngineDeps,
  type WorkerTurnOpener,
} from './engine-port';

// agent-sdk cannot import the runtime, so it copies the port. Both directions
// must stay assignable; this spec fails to compile when one of them changes.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const samePort: Same<RemoteEnginePort, EnginePort> = true;
const sameHandle: Same<RemoteEngineHandle, EngineHandle> = true;
// The parameters of a method compare in both directions, so the port hides a
// new required field in them. Compare the data types directly as well.
const sameData: [
  Same<Agent.RemoteEngineAdmission, Admission>,
  Same<Agent.RemoteEngineAnswer, Answer>,
  Same<Agent.RemoteEngineItem, EngineItem>,
  Same<Agent.RemoteEngineRecoveryOwner, RecoveryOwner>,
  Same<Agent.RemoteEngineRespondent, Respondent>,
] = [true, true, true, true, true];

type HookOutput = Awaited<
  ReturnType<Agent.HookCallbackMatcher['hooks'][number]>
>;

let agent: typeof Agent;
let id: (value: string) => Id;
beforeAll(async () => {
  await import('@ptah-extension/platform-core');
  agent = await import('@ptah-extension/agent-sdk');
  const { IdSchema } = await import('@ptah-extension/worker-protocol');
  id = (value) => IdSchema.parse(value);
}, 180_000);

const MODES: Mode[] = ['ask', 'auto-edit', 'plan', 'yolo'];
const SESSION = '22222222-2222-4222-8222-222222222222';
const TABS = [
  '11111111-1111-4111-8111-111111111111',
  '33333333-3333-4333-8333-333333333333',
];
const EFFORTS: Effort[] = ['low', 'high', 'max'];
const CATALOG = {
  defaultModel: 'claude-opus-5-6',
  models: [
    {
      id: 'claude-opus-5-6',
      label: 'Opus',
      efforts: EFFORTS,
      defaultEffort: 'high',
    },
  ],
};
const picked = (over: Partial<Picked> = {}): Picked => ({
  mode: 'ask',
  model: 'claude-opus-5-6',
  effort: 'max',
  catalogRevision: 7,
  ...over,
});
const admission = (over: Partial<Admission> = {}): Admission => ({
  ref: { workspaceId: id('ws'), workId: id('work'), generation: 1 },
  containerName: 'ptah-work-work-g1-abc.scope',
  tabId: id(TABS[0]),
  sessionId: null,
  wait: { questionMs: null, hookMs: 3_570_000 },
  profile: 2,
  settings: picked(),
  ...over,
});
const by = (): Respondent => ({
  operationId: id('op'),
  actorKey: id('actor'),
  displayName: 'Laptop',
});
const isCard = (item: EngineItem): item is Card =>
  'kind' in item && (item.kind === 'permission' || item.kind === 'question');
const settle = async (turns = 60) => {
  for (let i = 0; i < turns; i++)
    await new Promise((resolve) => setImmediate(resolve));
};
const sdkMessage = (value: object) =>
  ({ session_id: SESSION, ...value }) as unknown as Parameters<
    RemoteQueryBinding['observe']
  >[0];

interface Opened {
  params: Parameters<WorkerTurnOpener['openWorkerTurn']>[0];
  applied: { effort: Effort | null };
}

/** The complete composition. Only the CLI, the OS and the chat launch are fake. */
async function fixture({ scoped = false }: { scoped?: boolean } = {}) {
  const table = new Map<
    number,
    Awaited<ReturnType<ProcessHost['processes']>>[number]
  >();
  const immortal = new Set<number>();
  const units = new Set<string>();
  const stuck = { unit: false };
  let pid = 100;
  const host: ProcessHost = {
    processes: async () => [...table.values()],
    signal: (target) => {
      if (!immortal.has(target)) table.delete(target);
    },
    wait: async () => undefined,
    scopes: scoped
      ? {
          available: async () => true,
          wrap: (options, unit) => {
            units.add(unit);
            return options;
          },
          state: async (unit) => (units.has(unit) ? 'active' : 'gone'),
          signal: async (unit) => {
            if (!stuck.unit) units.delete(unit);
          },
        }
      : null,
  };
  const opened = new Map<string, Opened>();
  const defaults = {
    level: 'yolo' as Mode,
    catalog: CATALOG as { defaultModel: string | null; models: unknown },
    effort: undefined as Effort | null | undefined,
  };
  const permissions = new agent.SdkPermissionHandler(
    createMockLogger() as never,
    { getToolCallIdByAgentId: () => 'call', get: () => undefined } as never,
    { sendMessage: jest.fn(async () => true) } as never,
    new agent.UnattendedSessionPolicyRegistry(),
  );
  const setLevel = jest.fn(async (_tab: string, _mode: Mode) => undefined);
  const sdk = {
    sendMessageToSession: jest.fn(async () => undefined),
    setLevel,
    // As SessionControl does: the level changes behind the edit fence.
    setSessionPermissionLevel: jest.fn(async (tab: string, mode: Mode) =>
      opened
        .get(tab)
        ?.params.binding.changeLevel(mode, () => setLevel(tab, mode)),
    ),
    interruptSession: jest.fn(async () => undefined),
  };
  const chat = {
    openWorkerTurn: jest.fn(
      async (params: Parameters<WorkerTurnOpener['openWorkerTurn']>[0]) => {
        const applied = {
          effort:
            defaults.effort === undefined
              ? params.settings.effort
              : defaults.effort,
        };
        opened.set(params.tabId, { params, applied });
        params.binding.spawn({} as never);
        params.binding.attachQuery({
          interrupt: async () => undefined,
          getSettings: async () => ({ applied }),
        } as never);
      },
    ),
  };
  const spawn = jest.fn(() => {
    const child = ++pid;
    table.set(child, { pid: child, parentPid: 1, startedAt: child * 10 });
    return {
      pid: child,
      exitObserved: false,
      windowsJob: 'none',
      kill: () => true,
    } as never;
  });
  const workspaces = [{ workspaceId: 'ws', path: '/work/project' }];
  const log = jest.fn();
  const deps: RemoteEngineDeps = {
    chat,
    defaults: {
      workerTurnCatalog: jest.fn(async () => defaults.catalog),
      effectivePermissionLevel: () => defaults.level,
    },
    sdk: sdk as unknown as RemoteEngineDeps['sdk'],
    permissions,
    spawner: { spawn },
    registry: { list: () => workspaces } as RemoteEngineDeps['registry'],
    log,
    host,
  };
  const engine = await buildRemoteEngine(deps);
  const start = (
    over: Partial<Admission> = {},
    onItem: (item: EngineItem) => void = () => undefined,
  ) => {
    const input = admission(over);
    const items: EngineItem[] = [];
    const handle = engine.port.prepare(input, async (item) => {
      items.push(item);
      onItem(item);
    });
    handle.ready.catch(() => undefined);
    const cards = () => items.filter(isCard);
    const tab = input.tabId;
    return {
      input,
      handle,
      items,
      cards,
      ask: (tool: string, args = {}) =>
        callback(tab)(tool, args, {
          signal: new AbortController().signal,
          toolUseID: 'tool',
          requestId: 'request',
        }),
      binding: () => {
        const binding = opened.get(tab)?.params.binding;
        if (!binding) throw new Error('Not open');
        return binding;
      },
    };
  };
  const callback = (tab: string) =>
    permissions.createCallback(
      SessionId.safeParse(tab) ?? undefined,
      undefined,
      TabId.safeParse(tab) ?? undefined,
      () => 'ask',
      tab,
      () => undefined,
    );
  return {
    engine,
    start,
    callback,
    chat,
    sdk,
    permissions,
    defaults,
    opened,
    table,
    immortal,
    units,
    stuck,
    spawn,
    log,
    host,
  };
}

type Turn = ReturnType<Awaited<ReturnType<typeof fixture>>['start']>;

it('keeps the port copy of agent-sdk equal to the runtime port', () => {
  expect([samePort, sameHandle, ...sameData]).not.toContain(false);
});

describe('settings of a turn', () => {
  it.each(MODES)('opens at the picked %s, whatever is saved', async (mode) => {
    const f = await fixture();
    const work = f.start({ settings: picked({ mode }) });
    const live = await work.handle.ready;
    expect(live.confirmed).toEqual(picked({ mode }));
    expect(live.planning).toBe(mode === 'plan');
    expect(f.chat.openWorkerTurn).toHaveBeenCalledWith(
      expect.objectContaining({
        tabId: TABS[0],
        sessionId: null,
        workspacePath: '/work/project',
        settings: picked({ mode }),
      }),
    );
    expect(f.sdk.sendMessageToSession).not.toHaveBeenCalled();
    await work.handle.submit('hello');
    expect(f.sdk.sendMessageToSession).toHaveBeenCalledWith(TABS[0], 'hello', {
      admission: 'require-idle',
    });
    await work.handle.stop();
  });

  it('refuses a new client that names no settings', async () => {
    const f = await fixture();
    const work = f.start({ settings: null });
    await expect(work.handle.ready).rejects.toThrow('must name its settings');
    expect(f.chat.openWorkerTurn).not.toHaveBeenCalled();
    expect(f.spawn).not.toHaveBeenCalled();
  });

  it('reads the saved level again for each turn of an old client', async () => {
    const f = await fixture();
    const first = f.start({ profile: 1, settings: null });
    expect((await first.handle.ready).confirmed).toEqual(
      picked({
        mode: 'yolo',
        effort: 'high',
        catalogRevision: (await f.engine.catalog(id('ws'))).revision,
      }),
    );
    await first.handle.stop();
    f.defaults.level = 'ask';
    const second = f.start({
      profile: 1,
      settings: null,
      tabId: id(TABS[1]),
      ref: { ...admission().ref, generation: 2 },
    });
    expect((await second.handle.ready).confirmed.mode).toBe('ask');
    await second.handle.stop();
  });

  it.each<[string, Effort | null]>([
    ['a lower tier', 'high'],
    ['no tier', null],
  ])('sends no input when %s applies', async (_name, effort) => {
    const f = await fixture();
    f.defaults.effort = effort;
    const work = f.start();
    await expect(work.handle.ready).rejects.toThrow('max was requested');
    await expect(work.handle.submit('hello')).rejects.toThrow();
    expect(f.sdk.sendMessageToSession).not.toHaveBeenCalled();
    expect(await work.handle.stop()).toBe('ended');
    expect(f.table.size).toBe(0);
  });

  it('accepts no effort only when none applies', async () => {
    const f = await fixture();
    const work = f.start({ settings: picked({ effort: null }) });
    expect((await work.handle.ready).confirmed.effort).toBeNull();
    await work.handle.stop();
  });

  it('serves a parsed catalog and refuses a missing default or folder', async () => {
    const f = await fixture();
    const catalog = await f.engine.catalog(id('ws'));
    expect(catalog).toEqual({ ...CATALOG, revision: expect.any(Number) });
    expect(Number.isSafeInteger(catalog.revision)).toBe(true);
    // The same content keeps its revision in a new process.
    const again = await (await fixture()).engine.catalog(id('ws'));
    expect(again.revision).toBe(catalog.revision);
    await expect(f.engine.catalog(id('gone'))).rejects.toThrow(
      'Unknown workspace',
    );
    f.defaults.catalog = { ...CATALOG, defaultModel: null };
    await expect(f.engine.legacySettings(id('ws'))).rejects.toThrow(
      'no usable default',
    );
    expect((await f.engine.catalog(id('ws'))).revision).not.toBe(
      catalog.revision,
    );
    f.defaults.catalog = { ...CATALOG, models: [{ id: '' }] };
    await expect(f.engine.catalog(id('ws'))).rejects.toThrow();
  });
});

describe('controls', () => {
  it('changes an idle and a background turn, and commits after the SDK', async () => {
    const f = await fixture();
    const work = f.start();
    await work.handle.ready;
    expect((await work.handle.change('plan', id('op-1'))).confirmed.mode).toBe(
      'plan',
    );
    await work.handle.submit('hello');
    // The turn ended and a background task sleeps.
    work.binding().observe(
      sdkMessage({
        type: 'system',
        subtype: 'background_tasks_changed',
        tasks: [{ task_id: 'task', task_type: 'local_agent' }],
      }),
    );
    work.binding().observe(sdkMessage({ type: 'result', subtype: 'success' }));
    await settle();
    expect(
      (await work.handle.change('auto-edit', id('op-2'))).confirmed.mode,
    ).toBe('auto-edit');
    f.sdk.setLevel.mockRejectedValueOnce(new Error('refused'));
    await expect(work.handle.change('yolo', id('op-3'))).rejects.toThrow(
      'refused',
    );
    expect(await work.handle.stop()).toBe('ended');
  });

  it('answers a prompt before the session has an ID', async () => {
    const f = await fixture();
    const work = f.start();
    await work.handle.ready;
    await work.handle.submit('hello');
    const call = work.ask('Bash', { command: 'ls' });
    await settle();
    expect(work.items.some((i) => 'kind' in i && i.kind === 'session')).toBe(
      false,
    );
    await work.handle.answer(
      work.cards()[0].requestId,
      { decision: 'allow' },
      by(),
    );
    await expect(call).resolves.toMatchObject({ behavior: 'allow' });
    work.binding().observe(sdkMessage({ type: 'system', subtype: 'init' }));
    await settle();
    expect(work.items).toContainEqual({ kind: 'session', sessionId: SESSION });
    await work.handle.stop();
  });

  it('settles a sibling prompt by an "Always" rule of the same work only', async () => {
    const f = await fixture();
    const work = f.start();
    const other = f.start({
      tabId: id(TABS[1]),
      ref: { ...admission().ref, workId: id('other') },
    });
    await Promise.all([work.handle.ready, other.handle.ready]);
    const calls = [
      work.ask('Bash', { command: 'a' }),
      work.ask('Bash', { command: 'b' }),
    ];
    const foreign = other.ask('Bash', { command: 'c' });
    await settle();
    await work.handle.answer(
      work.cards()[0].requestId,
      { decision: 'always' },
      by(),
    );
    for (const call of calls)
      await expect(call).resolves.toMatchObject({ behavior: 'allow' });
    expect(work.cards().at(-1)?.outcome).toMatchObject({ source: 'rule' });
    expect(other.cards()).toHaveLength(1);
    await work.handle.stop();
    // The end of one work item leaves the prompt of the other open.
    expect(other.cards()).toHaveLength(1);
    await other.handle.stop();
    await expect(foreign).resolves.toMatchObject({ behavior: 'deny' });
  });

  it('denies a card that the host cannot hold, and ignores ended work', async () => {
    const f = await fixture();
    const work = f.start();
    await work.handle.ready;
    const call = work.ask('Bash', { command: 'ls' });
    await settle();
    f.engine.denyOverflow(work.input, work.cards()[0]);
    await expect(call).resolves.toMatchObject({ behavior: 'deny' });
    await work.handle.stop();
    f.engine.denyOverflow(work.input, work.cards()[0]);
    await settle();
    expect(f.log).not.toHaveBeenCalled();
  });

  describe('a question that the host cannot hold', () => {
    const question = (text: string) => ({
      questions: [
        {
          question: text,
          header: 'Pick',
          multiSelect: false,
          options: [
            { label: 'A', description: 'a' },
            { label: 'B', description: 'b' },
          ],
        },
      ],
    });
    /** As the worker does: it refuses the card while it receives it. */
    const refusing = async (over: Partial<Admission> = {}) => {
      const f = await fixture();
      const work: Turn = f.start(over, (item) => {
        if (
          isCard(item) &&
          !item.outcome &&
          JSON.stringify(item).includes('overflow?')
        )
          f.engine.denyOverflow(work.input, item);
      });
      await work.handle.ready;
      return work;
    };

    it.each<[string, Partial<Admission>]>([
      ['a client that can answer it', {}],
      ['an old client', { profile: 1, settings: null }],
    ])('is closed for %s', async (_client, over) => {
      const work = await refusing(over);
      const call = work.ask('AskUserQuestion', question('overflow?'));
      await settle();
      expect(work.cards()).toMatchObject([
        { kind: 'question', outcome: null },
        { kind: 'question', outcome: { kind: 'cancelled' } },
      ]);
      await expect(call).resolves.toMatchObject({ behavior: 'deny' });
      await work.handle.stop();
    });

    it('leaves the other prompts of the turn open', async () => {
      const work = await refusing();
      const before = [
        work.ask('Bash', { command: 'ls' }),
        work.ask('AskUserQuestion', question('kept?')),
      ];
      await settle();
      const [permission, kept] = work.cards();
      void work.ask('AskUserQuestion', question('overflow?'));
      await settle();
      const after = work.ask('Bash', { command: 'pwd' });
      await settle();
      const later = work.cards().at(-1) as Card;
      expect(later).toMatchObject({ kind: 'permission', outcome: null });

      for (const { requestId } of [permission, later])
        await work.handle.answer(requestId, { decision: 'allow' }, by());
      await work.handle.answer(
        kept.requestId,
        { answers: { 'kept?': 'B' } },
        by(),
      );
      for (const call of [...before, after])
        await expect(call).resolves.toMatchObject({ behavior: 'allow' });
      await work.handle.stop();
    });
  });

  describe('the prompts of an ended turn', () => {
    /** Ends a turn as the CLI does: a result, then the idle state. */
    const endNaturally = async (work: Turn) => {
      await work.handle.submit('hello');
      work
        .binding()
        .observe(sdkMessage({ type: 'result', subtype: 'success' }));
      work.binding().observe(
        sdkMessage({
          type: 'system',
          subtype: 'session_state_changed',
          state: 'idle',
        }),
      );
      await settle();
      expect(work.items).toContainEqual({ kind: 'ended', reason: 'Completed' });
    };
    const cardOf = async (work: Turn) => {
      const call = work.ask('Bash', { command: 'ls' });
      await settle();
      const [card] = work.cards();
      return { call, card };
    };

    it('are released after each of 50 natural ends', async () => {
      const f = await fixture();
      const openPrompts = jest.spyOn(f.permissions, 'openRemotePrompts');
      const reached = jest.fn();
      for (let n = 0; n < 50; n++) {
        const work = f.start({
          tabId: id(randomUUID()),
          ref: { ...admission().ref, workId: id(`work-${n}`) },
        });
        await work.handle.ready;
        const { call, card } = await cardOf(work);
        await work.handle.answer(card.requestId, { decision: 'allow' }, by());
        await call;
        await endNaturally(work);
        const prompts = openPrompts.mock.results[n].value;
        jest.spyOn(prompts, 'answer').mockImplementation(async () => {
          reached(n);
          return card;
        });
        f.engine.denyOverflow(work.input, card);
      }
      expect(openPrompts).toHaveBeenCalledTimes(50);
      expect(reached).not.toHaveBeenCalled();
    });

    it('do not take a later turn on the same tab with them', async () => {
      const f = await fixture();
      let finishTeardown = (): void => undefined;
      f.sdk.interruptSession.mockImplementationOnce(
        () =>
          new Promise((resolve) => (finishTeardown = () => resolve(undefined))),
      );
      const first = f.start();
      await first.handle.ready;
      await endNaturally(first);
      // The query closes its prompts, and the teardown still waits.
      f.permissions.cleanupPendingPermissions(TABS[0]);
      const openPrompts = jest.spyOn(f.permissions, 'openRemotePrompts');
      const second = f.start({ ref: { ...admission().ref, generation: 2 } });
      await second.handle.ready;
      const { call, card } = await cardOf(second);
      finishTeardown();
      await settle();
      expect(f.permissions.hasRemotePrompts(TABS[0])).toBe(true);
      await second.handle.answer(card.requestId, { decision: 'allow' }, by());
      await expect(call).resolves.toMatchObject({ behavior: 'allow' });
      const answer = jest.spyOn(openPrompts.mock.results[0].value, 'answer');
      f.engine.denyOverflow(second.input, card);
      expect(answer).toHaveBeenCalledTimes(1);
      await second.handle.stop();
    });
  });

  it('closes the prompts when the SDK teardown fails, and logs no message', async () => {
    const f = await fixture();
    f.sdk.interruptSession.mockRejectedValue(new Error('secret-path'));
    const cleanup = jest.spyOn(f.permissions, 'cleanupPendingPermissions');
    const work = f.start();
    await work.handle.ready;
    const call = work.ask('Bash', { command: 'ls' });
    await settle();
    expect(await work.handle.stop()).toBe('ended');
    await expect(call).resolves.toMatchObject({ behavior: 'deny' });
    expect(cleanup).toHaveBeenCalledWith(TABS[0]);
    expect(f.permissions.hasRemotePrompts(TABS[0])).toBe(false);
    expect(JSON.stringify(f.log.mock.calls)).not.toContain('secret-path');
  });
});

describe('recovery', () => {
  const owner = (over: object): RecoveryOwner =>
    ({
      ref: admission().ref,
      containerName: admission().containerName,
      ...over,
    }) as RecoveryOwner;

  it('ends exactly the recorded processes of a tree', async () => {
    const f = await fixture();
    f.table.set(10, { pid: 10, parentPid: 1, startedAt: 5 });
    f.table.set(11, { pid: 11, parentPid: 1, startedAt: 6 });
    const records = [{ pid: 10, startedAt: 5 }];
    expect(await f.engine.port.recover(owner({ form: 'tree', records }))).toBe(
      'ended',
    );
    expect([...f.table.keys()]).toEqual([11]);
    f.table.set(10, { pid: 10, parentPid: 1, startedAt: 5 });
    f.immortal.add(10);
    expect(await f.engine.port.recover(owner({ form: 'tree', records }))).toBe(
      'unknown',
    );
  });

  it('owns a turn as a systemd scope and recovers it by its unit', async () => {
    const f = await fixture({ scoped: true });
    const work = f.start();
    await work.handle.ready;
    expect(work.items).toContainEqual({ kind: 'ownership', form: 'systemd' });
    f.stuck.unit = true;
    const recorded = owner({ form: 'systemd', records: [] });
    // A second process has no live work: only the journal names the unit.
    const later = await fixture({ scoped: true });
    later.units.add(work.input.containerName);
    later.stuck.unit = true;
    expect(await later.engine.port.recover(recorded)).toBe('unknown');
    later.stuck.unit = false;
    expect(await later.engine.port.recover(recorded)).toBe('ended');
    f.stuck.unit = false;
    expect(await work.handle.stop()).toBe('ended');
  });

  it('proves nothing without records or without the systemd manager', async () => {
    const f = await fixture();
    expect(
      await f.engine.port.recover(owner({ form: null, records: [] })),
    ).toBe('unknown');
    expect(
      await f.engine.port.recover(owner({ form: 'systemd', records: [] })),
    ).toBe('unknown');
  });
});

describe('an unproved end in the worker', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'engine-port-'));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  it('keeps its slot and its session, and leaves the spare slot to others', async () => {
    const runtime = await import('@ptah-extension/worker-runtime');
    const f = await fixture();
    const paths: WorkerPaths = runtime.workerPaths(home);
    const sessions = ['s-1', 's-2', 's-3'];
    const writer = {
      log: { replayCanonical: () => [] },
      enqueue2: async () => undefined,
    };
    const host = await runtime.EngineAdmission.open(paths, {
      journal: { workerId: 'worker' },
      capacity: { cliLimit: 2 },
      sessions: new runtime.WorkerSessionIndex(async () => sessions),
      openSession: async () => writer as never,
      validate: async () => undefined,
      onError: () => undefined,
      engine: f.engine.port,
    });
    const context: ProfileContext = {
      actorKey: id('actor'),
      check: async () => undefined,
    } as unknown as ProfileContext;
    const turn = (sessionId: string, operationId: string) =>
      host.admit(
        {
          workspaceId: id('ws'),
          sessionId: id(sessionId),
          operationId: id(operationId),
          controllerId: id('pc'),
          prompt: 'hello',
          settings: picked(),
          wait: { questionMs: null, hookMs: 1000 },
        },
        context,
      );
    const waitFor = async (check: () => boolean) => {
      for (let i = 0; i < 400 && !check(); i++)
        await new Promise((resolve) => setTimeout(resolve, 5));
      expect(check()).toBe(true);
    };
    try {
      await turn('s-1', 'op-1');
      await waitFor(() => f.sdk.sendMessageToSession.mock.calls.length === 1);
      for (const pid of f.table.keys()) f.immortal.add(pid);
      const [work] = host.registry.listWorks();
      const handlers = host.profile({} as never).handlers;
      const stopped = await handlers['work.stop'](
        {
          workspaceId: work.workspaceId,
          workId: work.workId,
          generation: work.generation,
          controllerId: id('pc'),
          operationId: id('stop'),
        },
        context,
      );
      expect(stopped).toMatchObject({ state: 'unknown' });
      expect(await turn('s-1', 'op-2')).toMatchObject({ state: 'refused' });
      expect(await turn('s-2', 'op-3')).not.toMatchObject({ state: 'refused' });
      await waitFor(() => f.sdk.sendMessageToSession.mock.calls.length === 2);
      expect(await turn('s-3', 'op-4')).toMatchObject({
        state: 'refused',
        error: { code: 'FULL' },
      });
      f.immortal.clear();
    } finally {
      await host.close();
    }
  }, 60_000);
});

const CRON = 'mcp__ptah__ptah_cron_create';
const GATEWAY = 'mcp__ptah__files__write';

/** The decision order of the tested CLIs for one call, without a process. */
async function fakeCli(
  options: Agent.Options,
  tool: string,
  { override }: { override?: () => Promise<unknown> } = {},
): Promise<{ ran: number; hooks: number; prompts: number }> {
  const seen = { ran: 0, hooks: 0, prompts: 0 };
  const signal = new AbortController().signal;
  const decisions: unknown[] = [];
  for (const matcher of options.hooks?.PreToolUse ?? []) {
    if (!matcher.matcher || !new RegExp(`^(${matcher.matcher})$`).test(tool))
      continue;
    seen.hooks++;
    try {
      const output = (await (override
        ? override()
        : matcher.hooks[0](
            {
              hook_event_name: 'PreToolUse',
              tool_name: tool,
              tool_input: {},
              tool_use_id: 'tool',
            } as never,
            'tool',
            { signal },
          ))) as HookOutput;
      if (typeof output !== 'object' || output === null)
        throw new Error('Invalid output');
      const specific =
        'hookSpecificOutput' in output ? output.hookSpecificOutput : undefined;
      if (specific?.hookEventName === 'PreToolUse')
        decisions.push(specific.permissionDecision);
    } catch {
      if (matcher.onFailure === 'block') return seen;
    }
  }
  if (decisions.includes('deny')) return seen;
  // A project allow rule matches every tool of this spec.
  if (!decisions.includes('ask')) return { ...seen, ran: 1 };
  seen.prompts++;
  const result = await options.canUseTool?.(
    tool,
    {},
    {
      signal,
      toolUseID: 'tool',
      requestId: 'request',
    },
  );
  if (result?.behavior === 'allow') seen.ran = 1;
  return seen;
}

/** The real options of a composed turn, for the selected CLI version. */
async function gateOptions(
  f: Awaited<ReturnType<typeof fixture>>,
  tab: string,
  version: string | undefined,
): Promise<Agent.Options> {
  const none = { createHooks: () => ({}) };
  const args: unknown[] = [
    createMockLogger(),
    f.permissions,
    none,
    { getConfig: () => ({ enabled: true, contextTokenThreshold: null }) },
    none,
    none,
    fakeProviderEnvResolver({}),
    {
      resolveModelId: (model: string) => model,
      hasCachedModels: jest.fn(),
      getSupportedModels: jest.fn(),
    },
    {
      buildBlock: async () => '',
      buildSessionStartBlock: async () => '',
      buildCorpusBlock: async () => '',
    },
    ...Array.from({ length: 10 }, () => none),
  ];
  args[23] = 'electron';
  args[24] = { issue: () => 'test-token', revokeSubject: jest.fn() };
  args[25] = {
    isGatewayTool: (name: string) => name === GATEWAY,
    subject: () => undefined,
  };
  // runtimeState sits before delegateFirst, callerCapProvider and botRunAttendance.
  args[SdkQueryOptionsBuilder.length - 4] = {
    getCliJsPath: () => '/opt/claude',
    getCliVersion: () => version,
  };
  args[SdkQueryOptionsBuilder.length - 1] = undefined;
  const Builder = SdkQueryOptionsBuilder as unknown as new (
    ...values: unknown[]
  ) => SdkQueryOptionsBuilder;
  const binding = f.opened.get(tab)?.params.binding;
  if (!binding) throw new Error('Not open');
  const { options } = await new Builder(...args).build({
    userMessageStream: (async function* () {
      // No message is needed to build the options.
    })(),
    abortController: new AbortController(),
    sessionConfig: agent.withRemoteQuery(
      {
        tabId: tab,
        model: 'claude-opus-5-6',
        projectPath: '/nonexistent/engine-port',
      } as AISessionConfig,
      binding,
    ),
    sessionId: tab,
    permissionLevelResolver: () => 'ask',
    pathToClaudeCodeExecutable: '/opt/claude',
  } as never);
  return options as Agent.Options;
}

describe.each([
  ['cron', CRON],
  ['gateway', GATEWAY],
])('the %s approval gate of a composed turn', (_gate, tool) => {
  async function gated(version: string | undefined, hookMs = 3_570_000) {
    const f = await fixture();
    const work = f.start({ wait: { questionMs: null, hookMs } });
    await work.handle.ready;
    return { f, work, options: await gateOptions(f, TABS[0], version) };
  }

  it.each([
    ['2.1.355', true],
    ['2.1.340', false],
    [undefined, false],
  ])('CLI %p gets the failure option: %p', async (version, blocks) => {
    const { work, options } = await gated(version);
    const gates = (options.hooks?.PreToolUse ?? []).filter(
      (item) => item.timeout === 3600,
    );
    expect(gates).toHaveLength(2);
    for (const gate of gates)
      expect(gate.onFailure).toBe(blocks ? 'block' : undefined);
    await work.handle.stop();
  });

  it.each([
    ['allow', 1],
    ['deny', 0],
  ] as const)(
    'runs once at most after "%s", despite an allow rule',
    async (decision, ran) => {
      const { work, options } = await gated('2.1.355');
      const call = fakeCli(options, tool);
      await settle();
      expect(work.cards()).toHaveLength(1);
      expect(work.cards()[0]).toMatchObject({ cause: 'hook', tool });
      await work.handle.answer(work.cards()[0].requestId, { decision }, by());
      // The hook asked and decided, so nothing asks a second time.
      expect(await call).toMatchObject({ ran, prompts: 0 });
      expect(work.cards().filter((card) => !card.outcome)).toHaveLength(1);
      await work.handle.stop();
    },
  );

  it('runs nothing after the deadline', async () => {
    const { work, options } = await gated('2.1.355', 30);
    expect((await fakeCli(options, tool)).ran).toBe(0);
    expect(work.cards().at(-1)?.outcome).toMatchObject({ kind: 'expired' });
    await work.handle.stop();
  });

  it.each([
    ['throws', () => Promise.reject(new Error('hook'))],
    ['returns invalid output', () => Promise.resolve('allow')],
  ])(
    'runs nothing when the hook %s on a verified CLI',
    async (_name, override) => {
      const { work, options } = await gated('2.1.355');
      expect(await fakeCli(options, tool, { override })).toMatchObject({
        ran: 0,
        prompts: 0,
      });
      await work.handle.stop();
    },
  );
});

it('resolves every service of a worker container', async () => {
  const { SDK_TOKENS } = agent;
  const { CHAT_TOKENS, ConfigRpcHandlers } =
    await import('@ptah-extension/rpc-handlers');
  const resolve = jest.fn((token: unknown) =>
    token === ConfigRpcHandlers
      ? {
          workerTurnCatalog: async () => CATALOG,
          effectivePermissionLevel: () => 'auto-edit',
        }
      : { spawn: jest.fn() },
  );
  const engine = await createRemoteEngine({
    container: { resolve } as never,
    registry: { list: () => [{ workspaceId: 'ws', path: '/work' }] } as never,
    log: jest.fn(),
  });
  expect(resolve.mock.calls.map(([token]) => token)).toEqual([
    CHAT_TOKENS.SESSION,
    ConfigRpcHandlers,
    SDK_TOKENS.SDK_AGENT_ADAPTER,
    SDK_TOKENS.SDK_PERMISSION_HANDLER,
    SDK_TOKENS.SDK_PROCESS_SPAWNER,
  ]);
  expect(await engine.legacySettings(id('ws'))).toEqual(
    picked({
      mode: 'auto-edit',
      effort: 'high',
      catalogRevision: expect.any(Number),
    }),
  );
}, 180_000);
